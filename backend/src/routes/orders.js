const express = require('express');
const router = express.Router();
const db = require('../db');
const { withTransaction } = require('../db');
const auth = require('../middleware/auth');
const { optionalAuth } = require('../middleware/auth');
const { findOrCreateGuestUser } = require('./auth');
const { signTicketPayload } = require('../services/cryptoService');
const { v4: uuidv4 } = require('uuid');
const axios = require('axios');
const { sendTicketsEmailForOrder, sendAdminNotification, sendOrderCancelledEmail, sendReceiptReceivedEmail, sendInstallmentReceiptEmail } = require('../services/emailService');
const { createTicketBenefitClaims } = require('../services/promoBenefitsService');
const { verifyAdminOrderActionToken } = require('../services/adminOrderActionService');
const { resolvePromoDiscount } = require('../services/promoService');
const { logAdminAction } = require('../services/auditService');
const multer = require('multer');
const { S3Client, PutObjectCommand } = require('@aws-sdk/client-s3');
const nodeCrypto = require('crypto');
const { sendTicketsWhatsAppForOrder, sendInstallmentApprovedWhatsApp, sendTemplateWhatsApp } = require('../services/whatsappService');
const { checkEventAccess, getOrderEventId } = require('../services/eventAccessService');



async function approveOrderWithinTransaction({ client, orderId, approvedByUserId = null }) {
  const { rows: [order] } = await client.query(
    `SELECT id, status, user_id, created_by_user_id,
            buyer_name, buyer_email, buyer_phone, buyer_cc,
            promo_code_id,
            is_installment_payment, total_cents, payment_amount_cents,
            total_paid_cents, remaining_balance_cents, installment_status,
            payment_receipt_url, payment_provider
       FROM orders
      WHERE id = $1
      FOR UPDATE`,
    [orderId]
  );

  if (!order) throw new Error('ORDEN_NO_ENCONTRADA');

  if (order.status === 'PAID') {
    return { orderId, alreadyPaid: true };
  }

  if (order.status !== 'PENDING_APPROVAL') {
    throw new Error(`No se puede aprobar en status=${order.status}`);
  }

  if (order.is_installment_payment && !(order.installment_status === 'COMPLETED' && Number(order.remaining_balance_cents) <= 0)) {
    const abonoCents = Number(order.payment_amount_cents || order.total_cents || 0);
    const newPaidCents = Number(order.total_paid_cents || 0) + abonoCents;
    const newBalanceCents = Math.max(0, Number(order.total_cents || 0) - newPaidCents);
    const paymentMethod = order.payment_provider || 'COMPROBANTE';

    await client.query(
      `INSERT INTO order_installments (order_id, amount_cents, payment_method, payment_receipt_url, created_by_user_id, status)
       VALUES ($1, $2, $3, $4, $5, 'APPROVED')`,
      [orderId, abonoCents, paymentMethod, order.payment_receipt_url || null, approvedByUserId || order.created_by_user_id || null]
    );

    if (newBalanceCents > 0) {
      await client.query(
        `UPDATE orders
            SET status = 'WAITING_PAYMENT',
                payment_status = 'PARTIAL',
                total_paid_cents = $2,
                remaining_balance_cents = $3,
                installment_status = 'IN_PROGRESS'
          WHERE id = $1`,
        [orderId, newPaidCents, newBalanceCents]
      );

      await logAdminAction({
        userId: approvedByUserId,
        action: 'APPROVE_INSTALLMENT',
        entityType: 'ORDER',
        entityId: orderId,
        details: { abonoCents, newPaidCents, newBalanceCents, buyerEmail: order.buyer_email },
        client
      });

      const { rows: evRows } = await client.query(
        `SELECT e.name
           FROM order_items oi
           JOIN ticket_types tt ON tt.id = oi.ticket_type_id
           JOIN events e ON e.id = tt.event_id
          WHERE oi.order_id = $1
          LIMIT 1`,
        [orderId]
      );

      return {
        orderId,
        alreadyPaid: false,
        isPartialInstallment: true,
        abonoCents,
        remainingBalanceCents: newBalanceCents,
        buyerEmail: order.buyer_email,
        buyerPhone: order.buyer_phone,
        buyerName: order.buyer_name || 'Cliente',
        eventName: evRows[0]?.name || 'Evento',
        paymentMethod
      };
    }

    await client.query(
      `UPDATE orders
          SET total_paid_cents = $2,
              remaining_balance_cents = 0,
              installment_status = 'COMPLETED'
        WHERE id = $1`,
      [orderId, newPaidCents]
    );
  }

  const reference = `CT-${Date.now()}-${String(order.user_id).padStart(4, '0')}`;

  await client.query(
    `UPDATE orders
        SET status = 'PAID',
            paid_at = NOW(),
            payment_reference = $2,
            payment_status = 'APPROVED'
      WHERE id = $1`,
    [orderId, reference]
  );

  // FL4: Registro de auditoría administrativa
  await logAdminAction({
    userId: approvedByUserId,
    action: 'APPROVE_ORDER',
    entityType: 'ORDER',
    entityId: orderId,
    details: { previousStatus: order.status, buyerEmail: order.buyer_email },
    client
  });

  const { rows: existingTickets } = await client.query(
    `SELECT id FROM tickets WHERE order_id = $1 LIMIT 1`,
    [orderId]
  );

  if (existingTickets.length > 0) {
    console.warn(`[WARNING] La orden ${orderId} ya tiene tickets generados. Saltando generación para evitar duplicados.`);
    return { orderId, generatedTickets: 0, alreadyPaid: false };
  }

  const { rows: items } = await client.query(
    `SELECT ticket_type_id, quantity
       FROM order_items
      WHERE order_id = $1`,
    [orderId]
  );

  if (!items.length) throw new Error('ORDEN_SIN_ITEMS');

  const typeIds = items.map(i => Number(i.ticket_type_id));
  const { rows: typeRows } = await client.query(
    `SELECT id AS ticket_type_id, event_id, entries_per_ticket
       FROM ticket_types
      WHERE id = ANY($1::int[])`,
    [typeIds]
  );

  const eventMap = new Map(typeRows.map(r => [Number(r.ticket_type_id), Number(r.event_id)]));
  const entriesMap = new Map(typeRows.map(r => [Number(r.ticket_type_id), Number(r.entries_per_ticket || 1)]));

  const holder_name = order.buyer_name || 'Cliente';
  const holder_email = order.buyer_email || null;
  const holder_phone = order.buyer_phone || null;
  const holder_cc = order.buyer_cc ? String(order.buyer_cc).substring(0, 20) : null;
  const ticket_status = 'ACTIVE';
  const created_by_user_id = approvedByUserId || order.created_by_user_id || null;
  const owner_user_id = order.user_id || null;

  for (const it of items) {
    const ticketTypeId = Number(it.ticket_type_id);
    const eid = eventMap.get(ticketTypeId);
    const allowedEntries = entriesMap.get(ticketTypeId) || 1;

    if (!eid) throw new Error(`EVENT_ID_NO_ENCONTRADO_PARA_TICKET_TYPE ${ticketTypeId}`);

    const qty = Number(it.quantity);

    for (let i = 0; i < qty; i++) {
      const tid = uuidv4();
      const exp = null;
      const sig = signTicketPayload({ tid, eid, exp });

      const payloadObj = {
        t: 'TICKET',
        tid,
        eid,
        exp,
        hn: holder_name,
        he: holder_email,
        hp: holder_phone || null,
        sig
      };

      const qr_payload = JSON.stringify(payloadObj);
      const unique_code = tid;

      const { rows: insertedRows } = await client.query(
        `INSERT INTO tickets (
          order_id,
          ticket_type_id,
          unique_code,
          qr_payload,
          status,
          allowed_entries,
          used_entries,
          created_by_user_id,
          owner_user_id,
          holder_name,
          holder_email,
          holder_phone,
          holder_cc
        ) VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [
          orderId,
          ticketTypeId,
          unique_code,
          qr_payload,
          ticket_status,
          allowedEntries,
          created_by_user_id,
          owner_user_id,
          holder_name,
          holder_email,
          holder_phone,
          holder_cc
        ]
      );

      if (order.promo_code_id) {
        await createTicketBenefitClaims({
          client,
          ticketId: insertedRows[0].id,
          promoCodeId: order.promo_code_id
        });
      }
    }
  }

  return { orderId, alreadyPaid: false };
}

async function cancelOrderWithinTransaction({ client, orderId }) {
  const { rows: [order] } = await client.query(
    `SELECT id, status, promo_code_id
       FROM orders
      WHERE id = $1
      FOR UPDATE`,
    [orderId]
  );

  if (!order) throw new Error('ORDEN_NO_ENCONTRADA');

  if (order.status === 'PAID') {
    throw new Error('NO_SE_PUEDE_CANCELAR_ORDEN_PAGADA');
  }

  if (!['WAITING_PAYMENT', 'PENDING_APPROVAL'].includes(order.status)) {
    throw new Error(`No se puede cancelar en status=${order.status}`);
  }

  await client.query(
    `UPDATE orders
        SET status = 'CANCELLED',
            payment_status = 'REJECTED'
      WHERE id = $1`,
    [orderId]
  );

  if (order.promo_code_id) {
    await client.query(
      `
      UPDATE event_promo_codes
      SET used_count = GREATEST(used_count - 1, 0),
          updated_at = now()
      WHERE id = $1
      `,
      [order.promo_code_id]
    );
  }

  return { orderId, cancelled: true };
}

// ===== Multer (memory) para recibir imagen sin guardar en disco =====
const uploadReceipt = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 6 * 1024 * 1024 }, // 6MB
  fileFilter: (req, file, cb) => {
    const ok = ['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype);
    if (!ok) return cb(new Error('Solo PNG/JPG/WEBP'));
    cb(null, true);
  }
});

// ===== Cloudflare R2 (S3 compatible) =====
const r2 = new S3Client({
  region: 'auto',
  endpoint: process.env.R2_ENDPOINT, // ej: https://<accountid>.r2.cloudflarestorage.com
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
  }
});

function slugifyFolderName(name) {
  return String(name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'evento';
}



// Sube el comprobante a R2 y devuelve URL pública (o URL base + key)
async function uploadReceiptToR2({ client, orderId, file }) {
  const bucket = process.env.R2_BUCKET;
  const publicBase = process.env.R2_PUBLIC_BASE_URL;

  if (!bucket) throw new Error('R2_BUCKET missing');
  if (!publicBase) throw new Error('R2_PUBLIC_BASE_URL missing');

  // 1) Obtener evento(s) asociados a la orden
  const { rows } = await client.query(
    `SELECT DISTINCT e.id AS event_id, e.name AS event_name
       FROM order_items oi
       JOIN ticket_types tt ON tt.id = oi.ticket_type_id
       JOIN events e ON e.id = tt.event_id
      WHERE oi.order_id = $1`,
    [orderId]
  );

  if (rows.length === 0) throw new Error('ORDEN_SIN_EVENTO');

  // 2) Carpeta según cantidad de eventos
  let folder = 'multi_event';
  if (rows.length === 1) {
    const { event_id, event_name } = rows[0];
    folder = `${slugifyFolderName(event_name)}-${event_id}`;
  }

  // 3) Extensión segura
  const ext =
    file.mimetype === 'image/png' ? 'png' :
    file.mimetype === 'image/webp' ? 'webp' : 'jpg';

  // 4) Key final
  const random = nodeCrypto.randomBytes(4).toString('hex');
  const key = `${folder}/order_${orderId}_${Date.now()}_${random}.${ext}`;


  await r2.send(new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: file.buffer,
    ContentType: file.mimetype
  }));

  return { key, url: `${publicBase}/${key}` };
}



// POST /api/orders
// Crea una orden "PAID" y genera tickets asociados (Soporta usuario autenticado e invitado)
// Si los tickets permiten abonos y se envía un monto parcial, registra el abono inicial,
// envía recibo/WhatsApp y NO genera QR hasta completar el 100%.
router.post('/', optionalAuth, async (req, res) => {
  const {
    customer,
    items,
    promoCode,
    abonoAmountPesos,
    abono_amount_pesos,
    abonoAmountCents,
    abono_amount_cents
  } = req.body;

  // Validar datos básicos del cliente
  if (!customer || !customer.name || !customer.email || !customer.cc) {
    return res.status(400).json({ error: 'Faltan datos del cliente (name, email, cc)' });
  }

  let userId = req.user?.id;
  
  const client = await db.getClient();
  try {
    await client.query('BEGIN');

    const typeIds = items.map(i => i.ticketTypeId);
    const { rows: typeRows } = await client.query(
      `SELECT * FROM ticket_types WHERE id = ANY($1::int[])`,
      [typeIds]
    );

    if (typeRows.length !== typeIds.length) {
      throw new Error('TICKET_TYPE_NOT_FOUND');
    }

    const typeById = {};
    typeRows.forEach(t => {
      typeById[t.id] = t;
    });

    const eventIds = [...new Set(typeRows.map(t => Number(t.event_id)))];
    if (eventIds.length !== 1) throw new Error('MULTI_EVENT_CHECKOUT_NOT_ALLOWED');
    const eventId = eventIds[0];

    if (!userId) {
      const guestUser = await findOrCreateGuestUser({
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        cc: customer.cc,
        eventId: eventId
      });
      userId = guestUser.id;
    }

    const createdBy = req.user?.id || userId;
    const ownerUserId = userId;

    // Calcular subtotal
    let subtotalCents = 0;

    items.forEach(item => {
      const type = typeById[item.ticketTypeId];
      if (!type) throw new Error('TICKET_TYPE_NOT_FOUND');
      const qty = Number(item.quantity) || 0;
      if (qty <= 0) throw new Error('INVALID_QUANTITY');
      subtotalCents += Number(type.price_cents || 0) * qty;
    });

    const promo = await resolvePromoDiscount({
      client,
      eventId,
      promoCode,
      subtotalCents
    });

    const discountCents = Number(promo.discountCents || 0);
    const totalCents = Math.max(0, subtotalCents - discountCents);
    const totalPesos = Math.round(totalCents / 100);

    const rawAbonoCents = abonoAmountCents ?? abono_amount_cents;
    const rawAbonoPesos = abonoAmountPesos ?? abono_amount_pesos;
    const hasExplicitAbono =
      (rawAbonoCents !== undefined && rawAbonoCents !== null && rawAbonoCents !== '') ||
      (rawAbonoPesos !== undefined && rawAbonoPesos !== null && rawAbonoPesos !== '');

    let requestedAbonoCents = totalCents;
    if (rawAbonoCents !== undefined && rawAbonoCents !== null && rawAbonoCents !== '') {
      requestedAbonoCents = Math.round(Number(rawAbonoCents));
    } else if (rawAbonoPesos !== undefined && rawAbonoPesos !== null && rawAbonoPesos !== '') {
      requestedAbonoCents = Math.round(Number(rawAbonoPesos) * 100);
    }

    if (
      hasExplicitAbono &&
      (!Number.isFinite(requestedAbonoCents) || requestedAbonoCents <= 0 || requestedAbonoCents > totalCents)
    ) {
      throw new Error('INVALID_ABONO_AMOUNT');
    }

    const isInstallment = Number.isFinite(requestedAbonoCents) && requestedAbonoCents < totalCents;
    if (isInstallment) {
      if (!typeRows.every(t => Boolean(t.allow_installments))) {
        throw new Error('INSTALLMENTS_NOT_ALLOWED');
      }
      const minInitialCents = Math.max(0, ...typeRows.map(t => Number(t.min_initial_abono_cents || 0)));
      if (requestedAbonoCents < minInitialCents) {
        throw new Error('INVALID_ABONO_AMOUNT');
      }
    }

    const reference = `CT-${Date.now()}-${String(userId).padStart(4, '0')}`;

    // Flujo de ABONOS (pago parcial): registrar orden en WAITING_PAYMENT / PARTIAL y NO generar QR
    if (isInstallment) {
      let buyerUserId = ownerUserId;
      if (req.user?.id) {
        const buyerUser = await findOrCreateGuestUser({
          name: customer.name,
          email: customer.email,
          phone: customer.phone,
          cc: customer.cc,
          eventId
        });
        buyerUserId = buyerUser.id;
      }

      const remainingBalanceCents = Math.max(0, totalCents - requestedAbonoCents);

      const { rows: [order] } = await client.query(
        `INSERT INTO orders
        (
          user_id,
          status,
          total_cents,
          total_pesos,
          created_by_user_id,
          payment_provider,
          payment_reference,
          payment_status,
          payment_amount_cents,
          payment_currency,
          buyer_name,
          buyer_email,
          buyer_phone,
          buyer_cc,
          promo_code_id,
          promo_code,
          promo_discount_cents,
          is_guest_checkout,
          is_installment_payment,
          total_paid_cents,
          remaining_balance_cents,
          installment_status
        )
        VALUES
        (
          $1, 'WAITING_PAYMENT',
          $2, $3, $4,
          'MANUAL', $5, 'PARTIAL',
          $6::int, 'COP',
          $7, $8, $9, $10,
          $11, $12, $13, $14,
          true, $15::numeric, $16::numeric, 'IN_PROGRESS'
        )
        RETURNING *`,
        [
          buyerUserId,
          totalCents,
          totalPesos,
          createdBy,
          reference,
          requestedAbonoCents,
          customer.name,
          customer.email,
          customer.phone || null,
          customer.cc || null,
          promo.promoId || null,
          promo.normalizedCode || null,
          discountCents,
          !req.user?.id,
          requestedAbonoCents,
          remainingBalanceCents
        ]
      );

      for (const item of items) {
        const qty = Number(item.quantity) || 0;
        await client.query(
          `INSERT INTO order_items (order_id, ticket_type_id, quantity)
           VALUES ($1, $2, $3)`,
          [order.id, item.ticketTypeId, qty]
        );
      }

      if (promo.reservesUsage && promo.promoId) {
        await client.query(
          `
          UPDATE event_promo_codes
          SET used_count = used_count + 1,
              updated_at = now()
          WHERE id = $1
          `,
          [promo.promoId]
        );
      }

      await client.query(
        `INSERT INTO order_installments (order_id, amount_cents, payment_method, created_by_user_id, status)
         VALUES ($1, $2, 'MANUAL', $3, 'APPROVED')`,
        [order.id, requestedAbonoCents, createdBy]
      );

      if (req.user?.id) {
        await logAdminAction({
          userId: req.user.id,
          action: 'APPROVE_INSTALLMENT',
          entityType: 'ORDER',
          entityId: order.id,
          details: {
            abonoCents: requestedAbonoCents,
            newPaidCents: requestedAbonoCents,
            remainingBalanceCents,
            buyerEmail: customer.email,
            source: 'MANUAL_CONFIRM'
          },
          client
        });
      }

      const evRes = await client.query(
        `SELECT name FROM events WHERE id = $1 LIMIT 1`,
        [eventId]
      );
      const eventName = evRes.rows[0]?.name || 'Evento';

      await client.query('COMMIT');

      setImmediate(() => {
        if (customer.email) {
          sendInstallmentReceiptEmail(
            customer.email,
            customer.name || 'Cliente',
            eventName,
            requestedAbonoCents,
            remainingBalanceCents,
            'MANUAL',
            order.id
          ).catch(mailErr => {
            console.error(`⚠️ Abono manual orden ${order.id}: falló recibo por correo:`, mailErr.message);
          });
        }
        if (customer.phone) {
          sendInstallmentApprovedWhatsApp({
            to: customer.phone,
            buyerName: customer.name || 'Cliente',
            eventName,
            orderId: order.id,
            amountPaidCents: requestedAbonoCents,
            remainingBalanceCents
          }).catch(waErr => {
            console.error(`⚠️ Abono manual orden ${order.id}: falló WhatsApp:`, waErr.message);
          });
        }
      });

      return res.status(201).json({
        order,
        tickets: [],
        isPartialInstallment: true,
        abonoCents: requestedAbonoCents,
        remainingBalanceCents
      });
    }

    // Crear orden (pago total -> PAID)
    const orderResult = await client.query(
      `INSERT INTO orders
      (
        user_id,
        status,
        total_cents,
        total_pesos,
        created_by_user_id,
        payment_provider,
        paid_at,
        payment_reference,
        payment_status,
        payment_amount_cents,
        payment_currency,
        buyer_name,
        buyer_email,
        buyer_phone,
        buyer_cc,
        promo_code_id,
        promo_code,
        promo_discount_cents,
        is_guest_checkout
      )
      VALUES
      (
        $1, 'PAID',
        $2, $3, $1,
        'MANUAL', now(), $4, 'APPROVED',
        $2, 'COP',
        $5, $6, $7, $8,
        $9, $10, $11, $12
      )
      RETURNING *`,
      [
        userId,
        totalCents,
        totalPesos,
        reference,
        customer.name,
        customer.email,
        customer.phone || null,
        customer.cc || null,
        promo.promoId || null,
        promo.normalizedCode || null,
        discountCents,
        !req.user?.id
      ]
    );
    const order = orderResult.rows[0];

// ✅ Guardar los items de la orden en order_items
    for (const item of items) {
      const qty = Number(item.quantity) || 0;

      await client.query(
        `INSERT INTO order_items (order_id, ticket_type_id, quantity)
         VALUES ($1, $2, $3)`,
        [order.id, item.ticketTypeId, qty]
      );
    }

    if (promo.reservesUsage && promo.promoId) {
      await client.query(
        `
        UPDATE event_promo_codes
        SET used_count = used_count + 1,
            updated_at = now()
        WHERE id = $1
        `,
        [promo.promoId]
      );
    }

    const createdTickets = [];


    // Generar tickets
    for (const item of items) {
      const type = typeById[item.ticketTypeId];
      const qty = Number(item.quantity);

      for (let i = 0; i < qty; i++) {
        const tid = uuidv4();          // identificador único del ticket
        const exp = null;              // si quieres, aquí puedes poner timestamp de expiración
        const sig = signTicketPayload({
          tid,
          eid: type.event_id,
          exp
        });

        // Payload que irá dentro del QR (y que también puede ir en NFC)
        const payloadObj = {
          t: 'TICKET',
          tid,                         // usamos la variable tid
          eid: type.event_id,          // id del evento
          exp,                         // expiración (null si no se usa)
          // 👤 datos básicos del titular
          hn: customer.name,           // holder name
          he: customer.email,          // holder email
          hp: customer.phone || null,  // holder phone
          sig                           // firma del payload
        };

        const qrPayload = JSON.stringify(payloadObj);
        const allowedEntries = Number(type.entries_per_ticket || 1);

        const ticketResult = await client.query(
          `INSERT INTO tickets
            (
              order_id,
              ticket_type_id,
              unique_code,
              qr_payload,
              status,
              allowed_entries,
              used_entries,
              created_by_user_id,
              owner_user_id,
              holder_name,
              holder_email,
              holder_phone,
              holder_cc
            )
          VALUES ($1,$2,$3,$4,'ACTIVE',$5,0,$6,$7,$8,$9,$10,$11)
          RETURNING *`,
          [
            order.id,
            type.id,
            tid,
            qrPayload,
            allowedEntries,
            createdBy,
            ownerUserId,
            customer.name,
            customer.email,
            customer.phone || null,
            customer.cc || null
          ]
        );
        const createdTicket = ticketResult.rows[0];

        if (promo.promoId) {
          await createTicketBenefitClaims({
            client,
            ticketId: createdTicket.id,
            promoCodeId: promo.promoId
          });
        }

        createdTickets.push(createdTicket);
      }
    }

    await client.query('COMMIT');

try {
      await sendTicketsEmailForOrder(order.id); 
      sendTicketsWhatsAppForOrder(order.id).catch(waErr => console.error(`⚠️ Error WhatsApp manual (Orden ${order.id}):`, waErr.message));
      console.log(`✅ Envío automático de correo y WhatsApp iniciado para orden manual: ${order.id}`);
    } catch (mailErr) {
      console.error(`⚠️ Error en envío automático (Orden ${order.id}):`, mailErr.message);
    }
    // ----------------------------------

    res.status(201).json({
      order,
      tickets: createdTickets
    });
  } catch (err) {
    console.error(err);
    await client.query('ROLLBACK').catch(() => {});
    if (err.message === 'TICKET_TYPE_NOT_FOUND') {
      return res.status(400).json({ error: 'TICKET_TYPE_NOT_FOUND' });
    }
    if (err.message === 'INVALID_QUANTITY') {
      return res.status(400).json({ error: 'INVALID_QUANTITY' });
    }
    if ([
      'MULTI_EVENT_CHECKOUT_NOT_ALLOWED',
      'INSTALLMENTS_NOT_ALLOWED',
      'INVALID_ABONO_AMOUNT',
      'PROMO_CODE_NOT_FOUND',
      'PROMO_CODE_INACTIVE',
      'PROMO_CODE_NOT_STARTED',
      'PROMO_CODE_EXPIRED',
      'PROMO_CODE_MIN_ORDER_NOT_MET',
      'PROMO_CODE_EXHAUSTED',
      'PROMO_CODE_INVALID_CONFIG'
    ].includes(err.message)) {
      return res.status(400).json({ error: err.message });
    }
    res.status(500).json({ error: 'SERVER_ERROR' });
  } finally {
    client.release();
  }
});

// GET /api/orders (simple listado del usuario autenticado)
router.get('/', auth(['ADMIN','STAFF','CLIENT']), async (req, res) => {
  const userId = req.user.id;

  try {
    const { rows } = await db.query(
      `SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId]
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

router.post('/checkout', auth(['CLIENT']), async (req, res) => {
  const userId = req.user.id
  const { customer, items } = req.body

  const client = await db.getClient()
  try {
    await client.query('BEGIN')

    // 1) calcular total
    const typeIds = items.map(i => i.ticketTypeId)
    const { rows: types } = await client.query(
      `SELECT * FROM ticket_types WHERE id = ANY($1::int[])`,
      [typeIds]
    )

    let totalCents = 0
    items.forEach(i => {
      const t = types.find(x => x.id === i.ticketTypeId)
      totalCents += t.price_cents * i.quantity
    })

    // 2) crear orden PENDING
    const orderRes = await client.query(
      `INSERT INTO orders
        (user_id, created_by_user_id, status, total_cents, payment_provider)
       VALUES ($1,$2,'PENDING',$3,'WOMPI')
       RETURNING *`,
      [userId, userId, totalCents]
    )

    const order = orderRes.rows[0]

    // 3) crear checkout en Wompi
    const wompiRes = await axios.post(
      'https://production.wompi.co/v1/transactions',
      {
        amount_in_cents: totalCents,
        currency: 'COP',
        customer_email: customer.email,
        reference: `ORDER-${order.id}`,
        redirect_url: `${process.env.FRONTEND_URL}/payment-result`
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.WOMPI_PUBLIC_KEY}`
        }
      }
    )

    const paymentRef = wompiRes.data.data.reference

    await client.query(
      `UPDATE orders SET payment_ref = $1 WHERE id = $2`,
      [paymentRef, order.id]
    )

    await client.query('COMMIT')

    res.json({
      checkoutUrl: wompiRes.data.data.payment_method?.url,
      orderId: order.id
    })

  } catch (err) {
    await client.query('ROLLBACK')
    console.error(err)
    res.status(500).json({ error: 'CHECKOUT_FAILED' })
  } finally {
    client.release()
  }
})

// GET /api/orders/by-reference/tickets?ref=...
router.get('/by-reference/tickets', async (req, res) => {
  const ref = (req.query.ref || '').trim()
  if (!ref) return res.status(400).json({ error: 'MISSING_REF' })

  try {
    // 1) Buscar orden por reference
    const { rows: orderRows } = await db.query(
      `SELECT id, user_id, status, payment_status, payment_reference
       FROM orders
       WHERE payment_reference = $1
       LIMIT 1`,
      [ref]
    )
    if (!orderRows.length) return res.status(404).json({ error: 'NOT_FOUND' })

    const order = orderRows[0]

    if (req.user && req.user.role === 'CLIENT' && Number(order.user_id) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'FORBIDDEN' })
    }

    // 2) Si aún no está pagada, no devolvemos tickets
    if (order.status !== 'PAID') {
      return res.status(202).json({ status: order.status, payment_status: order.payment_status })
    }

    // 3) Traer tickets de ESA orden
    const { rows: tickets } = await db.query(
      `SELECT id, ticket_type_id, unique_code, qr_payload, status, created_at
       FROM tickets
       WHERE order_id = $1
       ORDER BY created_at ASC`,
      [order.id]
    )

    return res.json({ order, tickets })
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: 'SERVER_ERROR' })
  }
})

router.get('/by-reference', async (req, res) => {
  const ref = (req.query.ref || '').trim()
  if (!ref) return res.status(400).json({ error: 'MISSING_REF' })

  try {
    const { rows } = await db.query(
      `SELECT id, user_id, status, payment_status, payment_reference, total_cents, total_pesos,
              is_installment_payment, installment_status, total_paid_cents, remaining_balance_cents,
              created_at
       FROM orders
       WHERE payment_reference = $1
       LIMIT 1`,
      [ref]
    )
    if (!rows.length) return res.status(404).json({ error: 'NOT_FOUND' })

    const order = rows[0]
    return res.json(order)
  } catch (e) {
    console.error(e)
    return res.status(500).json({ error: 'SERVER_ERROR' })
  }
})

// --- 🆕 NUEVOS SERVICIOS PARA PREVIEW Y REENVÍO ---

// POST /api/orders/:id/resend-email
// Fuerza el reenvío del correo de tickets
/*
router.post('/:id/resend-email', async (req, res) => {
  try {
    const orderId = req.params.id;
    
    // Forzamos el estado a PENDING para que la función de email lo procese
    await db.query(
      `UPDATE orders SET email_status = 'PENDING', email_sent_at = NULL WHERE id = $1`,
      [orderId]
    );

    const result = await sendTicketsEmailForOrder(orderId);
    res.json({ success: true, result });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'No se pudo reenviar el correo' });
  }
});
*/
router.post('/:id/resend-email', async (req, res) => {
  try {
    const orderId = req.params.id;
    const { toEmail } = req.body; // <--- CAPTURAMOS EL CORREO DEL FRONTEND

    // Forzamos el estado a PENDING
    await db.query(
      `UPDATE orders SET email_status = 'PENDING', email_sent_at = NULL WHERE id = $1`,
      [orderId]
    );

    // Pasamos el orderId Y el toEmail (si existe)
    const result = await sendTicketsEmailForOrder(orderId, toEmail); 
    
    res.json({ success: true, result });
  } catch (err) {
    console.error("Error en resend-email order:", err);
    res.status(500).json({ error: 'No se pudo reenviar el correo' });
  }
});

router.post('/manual-reserve', optionalAuth, async (req, res) => {
  const { buyer_name, buyer_email, buyer_phone, buyer_cc, items, promoCode, abonoAmountPesos, abono_amount_pesos, abonoAmountCents, abono_amount_cents } = req.body;

  if (!buyer_phone || !buyer_cc || !buyer_email || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'buyer_phone, buyer_cc, buyer_email e items son requeridos' });
  }

  try {
    let userId = req.user?.id;
    
    const order = await withTransaction(async (client) => {
      const ids = items.map(i => Number(i.ticket_type_id));

      const { rows: types } = await client.query(
        `SELECT id, price_cents, event_id, allow_installments, min_initial_abono_cents
           FROM ticket_types
          WHERE id = ANY($1::int[])`,
        [ids]
      );

      if (types.length !== ids.length) throw new Error('ticket_type_id inválido');

      const priceMap = new Map(types.map(t => [t.id, Number(t.price_cents)]));

      const eventIds = [...new Set(types.map(t => Number(t.event_id)))];
      if (eventIds.length !== 1) throw new Error('MULTI_EVENT_CHECKOUT_NOT_ALLOWED');
      const eventId = eventIds[0];

      let isNewGuest = false;
      if (!userId) {
        const guestUser = await findOrCreateGuestUser({
          name: buyer_name,
          email: buyer_email,
          phone: buyer_phone,
          cc: buyer_cc,
          eventId: eventId
        });
        userId = guestUser.id;
        isNewGuest = guestUser.isNew === true;
      }

      const subtotal_cents = items.reduce((acc, it) => {
        const unit = priceMap.get(Number(it.ticket_type_id));
        return acc + unit * Number(it.quantity);
      }, 0);

      const promo = await resolvePromoDiscount({
        client,
        eventId,
        promoCode,
        subtotalCents: subtotal_cents
      });

      const discount_cents = Number(promo.discountCents || 0);
      const total_cents = Math.max(0, subtotal_cents - discount_cents);
      const total_pesos = Math.round(total_cents / 100); // si manejas centavos; si no, cambia esto.

      const rawAbonoCents = abonoAmountCents ?? abono_amount_cents;
      const rawAbonoPesos = abonoAmountPesos ?? abono_amount_pesos;
      let requestedAbonoCents = total_cents;
      if (rawAbonoCents !== undefined && rawAbonoCents !== null && rawAbonoCents !== '') {
        requestedAbonoCents = Math.round(Number(rawAbonoCents));
      } else if (rawAbonoPesos !== undefined && rawAbonoPesos !== null && rawAbonoPesos !== '') {
        requestedAbonoCents = Math.round(Number(rawAbonoPesos) * 100);
      }

      const isInstallment = Number.isFinite(requestedAbonoCents) && requestedAbonoCents < total_cents;
      if (isInstallment) {
        if (!types.every(t => Boolean(t.allow_installments))) {
          throw new Error('INSTALLMENTS_NOT_ALLOWED');
        }
        const minInitialCents = Math.max(0, ...types.map(t => Number(t.min_initial_abono_cents || 0)));
        if (!Number.isFinite(requestedAbonoCents) || requestedAbonoCents <= 0 || requestedAbonoCents < minInitialCents) {
          throw new Error('INVALID_ABONO_AMOUNT');
        }
      }

      const payment_amount_cents = isInstallment ? requestedAbonoCents : total_cents;

      const { rows: [newOrder] } = await client.query(
        `INSERT INTO orders (status, user_id, created_by_user_id, payment_provider, buyer_name
        , buyer_email, buyer_phone, buyer_cc, payment_amount_cents, total_cents, total_pesos, payment_currency
        , promo_code_id, promo_code, promo_discount_cents, is_guest_checkout
        , is_installment_payment, total_paid_cents, remaining_balance_cents, installment_status)
         VALUES ('WAITING_PAYMENT', $1, $2, 'COMPROBANTE', $3, $4, $5, $6, $7, $8, $9, 'COP', $10, $11, $12, $13, $14, 0, $15, $16)
         RETURNING id, status, total_cents, total_pesos, payment_amount_cents, is_installment_payment, remaining_balance_cents, created_at`,
        [
          userId,
          userId,
          buyer_name || null,
          buyer_email,
          buyer_phone || null,
          buyer_cc || null,
          payment_amount_cents,
          total_cents,
          total_pesos,
          promo.promoId || null,
          promo.normalizedCode || null,
          discount_cents,
          isNewGuest,
          isInstallment,
          isInstallment ? total_cents : 0,
          isInstallment ? 'IN_PROGRESS' : 'COMPLETED'
        ]
      );

      for (const it of items) {
        await client.query(
          `INSERT INTO order_items (order_id, ticket_type_id, quantity)
           VALUES ($1, $2, $3)`,
          [newOrder.id, Number(it.ticket_type_id), Number(it.quantity)]
        );
      }

      if (promo.reservesUsage && promo.promoId) {
        await client.query(
          `
          UPDATE event_promo_codes
          SET used_count = used_count + 1,
              updated_at = now()
          WHERE id = $1
          `,
          [promo.promoId]
        );
      }

      return newOrder;
    });

    return res.status(201).json({ ok: true, order });
  } catch (err) {
    if ([
      'MULTI_EVENT_CHECKOUT_NOT_ALLOWED',
      'INSTALLMENTS_NOT_ALLOWED',
      'INVALID_ABONO_AMOUNT',
      'PROMO_CODE_NOT_FOUND',
      'PROMO_CODE_INACTIVE',
      'PROMO_CODE_NOT_STARTED',
      'PROMO_CODE_EXPIRED',
      'PROMO_CODE_MIN_ORDER_NOT_MET',
      'PROMO_CODE_EXHAUSTED',
      'PROMO_CODE_INVALID_CONFIG'
    ].includes(err.message)) {
      return res.status(400).json({ error: err.message });
    }
    return res.status(500).json({ error: err.message });
  }
});

//router.patch('/upload-receipt/:id', uploadReceipt.single('receipt'), 
//  async (req,res)=>{
router.patch('/upload-receipt/:id', optionalAuth, uploadReceipt.single('receipt'),
  async (req, res) => {
    const orderId = Number(req.params.id);

//    console.log('✅ HIT upload-receipt route', req.params.id);

    if (!req.file) return res.status(400).json({ error: 'Falta archivo receipt' });

    try {
      const result = await withTransaction(async (client) => {
        const { rows: [order] } = await client.query(
          `SELECT id, status FROM orders WHERE id = $1 FOR UPDATE`,
          [orderId]
        );
        if (!order) throw new Error('ORDEN_NO_ENCONTRADA');

        // No permitir re-subida una vez ya pasó a revisión o pagado/cancelado
        if (order.status !== 'WAITING_PAYMENT') {
          const err = new Error('COMPROBANTE_YA_ENVIADO');
          err.httpStatus = 400;
          throw err;
        }

        // ✅ AQUÍ sí existe "client"
        const { url: receiptUrl } = await uploadReceiptToR2({ client, orderId, file: req.file });
        //const receiptUrl = 'https://proof.cloud-tickets.com/test.jpg';


        const { rows: [saved] } = await client.query(
          `UPDATE orders
              SET payment_receipt_url = $1,
                  status = 'PENDING_APPROVAL'
            WHERE id = $2
            RETURNING id, status, payment_receipt_url`,
          [receiptUrl, orderId]
        );

        const { rows: admins } = await client.query(
          `SELECT DISTINCT epc.email_adm
             FROM order_items oi
             JOIN ticket_types tt ON tt.id = oi.ticket_type_id
             JOIN events e ON e.id = tt.event_id
             JOIN event_payment_config epc ON epc.event_id = e.id
            WHERE oi.order_id = $1
              AND epc.email_adm IS NOT NULL
              AND epc.email_adm <> ''`,
          [orderId]
        );

        return { saved, adminEmails: admins.map(r => r.email_adm), receiptUrl, buyerEmail: order.buyer_email, buyerName: order.buyer_name };
      });

      // email admin y comprador fuera de tx (no bloquea la respuesta al cliente)
      try {
        await sendAdminNotification({
          adminEmails: result.adminEmails,
          orderId,
          receiptUrl: result.receiptUrl
        });

        // FL2: Correo de confirmación de recepción de comprobante enviado al comprador
        await sendReceiptReceivedEmail({
          orderId,
          buyerEmail: result.buyerEmail,
          buyerName: result.buyerName
        });
      } catch (emailErr) {
        console.error('sendAdminNotification/sendReceiptReceivedEmail failed (non-fatal):', emailErr.message);
      }

      return res.json({ ok: true, order: result.saved });

    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }
);

router.get('/:eventId/pending', auth(['ADMIN','STAFF']), async (req,res)=>{

  const { eventId } = req.params
  const access = await checkEventAccess(req.user, eventId);
  if (!access.ok) return res.status(access.status).json({ error: access.error });

  const result = await db.query(`
  
    SELECT
      o.id,
      o.status,
      o.buyer_name,
      o.buyer_email,
      o.buyer_phone,
      o.payment_receipt_url,
      o.created_at

    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    JOIN ticket_types tt ON tt.id = oi.ticket_type_id

    WHERE
      tt.event_id = $1
      AND o.status = 'PENDING_APPROVAL'

    GROUP BY o.id

    ORDER BY o.created_at DESC

  `,[eventId])

  res.json(result.rows)

})

router.get('/:eventId', auth(['ADMIN','STAFF']), async (req,res)=>{

  const { eventId } = req.params
  const access = await checkEventAccess(req.user, eventId);
  if (!access.ok) return res.status(access.status).json({ error: access.error });

  const result = await db.query(`
  
    SELECT
      o.id,
      o.status,
      o.buyer_name,
      o.buyer_email,
      o.buyer_phone,
      o.payment_receipt_url,
      o.created_at,
      string_agg(tt.name || ' (x' || oi.quantity || ')', ', ') AS ticket_details
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    JOIN ticket_types tt ON tt.id = oi.ticket_type_id
    WHERE tt.event_id = $1
    GROUP BY o.id
    ORDER BY o.created_at DESC
  `,[eventId])

  res.json(result.rows)

})

router.post('/approve-order/:id', auth(['ADMIN' , 'STAFF']), async (req, res) => {
  const orderId = Number(req.params.id);

  try {
    const orderEventId = await getOrderEventId(orderId);
    if (!orderEventId) {
      return res.status(404).json({ error: 'ORDEN_NO_ENCONTRADA' });
    }
    const access = await checkEventAccess(req.user, orderEventId);
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }

    const tx = await withTransaction(async (client) => {
      return approveOrderWithinTransaction({
        client,
        orderId,
        approvedByUserId: req.user?.id || null
      });
    });

    if (tx.isPartialInstallment) {
      setImmediate(() => {
        if (tx.buyerEmail) {
          sendInstallmentReceiptEmail(
            tx.buyerEmail,
            tx.buyerName,
            tx.eventName,
            tx.abonoCents,
            tx.remainingBalanceCents,
            tx.paymentMethod,
            orderId
          ).catch(mailErr => {
            console.error(`⚠️ Abono de orden ${orderId} aprobado, pero falló el envío de recibo:`, mailErr.message);
          });
        }
        if (tx.buyerPhone) {
          sendInstallmentApprovedWhatsApp({
            to: tx.buyerPhone,
            buyerName: tx.buyerName,
            eventName: tx.eventName,
            orderId,
            amountPaidCents: tx.abonoCents,
            remainingBalanceCents: tx.remainingBalanceCents
          }).catch(waErr => {
            console.error(`⚠️ Abono de orden ${orderId} aprobado, pero falló el WhatsApp:`, waErr.message);
          });
        }
      });
    } else if (!tx.alreadyPaid) {
      setImmediate(() => {
        sendTicketsEmailForOrder(orderId).catch(mailErr => {
          console.error(`⚠️ Orden ${orderId} aprobada en BD, pero falló el envío de correo:`, mailErr.message);
        });

        sendTicketsWhatsAppForOrder(orderId).catch(waErr => {
          console.error(`⚠️ Orden ${orderId} aprobada en BD, pero falló el envío de WhatsApp:`, waErr.message);
        });
      });
    }

    return res.json({
      ok: true,
      ...tx,
      emailTriggered: !tx.alreadyPaid && !tx.isPartialInstallment,
      whatsAppTriggered: !tx.alreadyPaid && !tx.isPartialInstallment,
      installmentReceiptTriggered: !!tx.isPartialInstallment
    });
  } catch (err) {
    console.error('Error aprobando orden:', err);
    return res.status(500).json({ error: err.message });
  }
});

router.get('/email-action-preview/:id', async (req, res) => {
  const orderId = Number(req.params.id);
  const token = String(req.query.token || '').trim();

  if (!orderId || !token) {
    return res.status(400).json({ ok: false, error: 'INVALID_REQUEST' });
  }

  try {
    const payload = verifyAdminOrderActionToken(token);

    if (Number(payload.orderId) !== orderId) {
      return res.status(401).json({ ok: false, error: 'INVALID_ACTION_TOKEN' });
    }

    const { rows } = await db.query(
      `SELECT id, status, buyer_name, buyer_email, created_at
         FROM orders
        WHERE id = $1
        LIMIT 1`,
      [orderId]
    );

    if (!rows.length) {
      return res.status(404).json({ ok: false, error: 'ORDEN_NO_ENCONTRADA' });
    }

    return res.json({
      ok: true,
      order: rows[0],
      action: payload.action
    });
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ ok: false, error: 'ACTION_TOKEN_EXPIRED' });
    }

    if (err.name === 'JsonWebTokenError') {
      return res.status(401).json({ ok: false, error: 'INVALID_ACTION_TOKEN' });
    }

    return res.status(500).json({ ok: false, error: err.message || 'SERVER_ERROR' });
  }
});

router.post('/email-action/:id', async (req, res) => {
  const orderId = Number(req.params.id);
  const token = String(req.body?.token || '').trim();

  if (!orderId || !token) {
    return res.status(400).json({ ok: false, error: 'INVALID_REQUEST' });
  }

  try {
    const payload = verifyAdminOrderActionToken(token);

    if (Number(payload.orderId) !== orderId) {
      return res.status(401).json({ ok: false, error: 'INVALID_ACTION_TOKEN' });
    }

    let tx;

    if (payload.action === 'APPROVE_ORDER') {
      tx = await withTransaction(async (client) => {
        return approveOrderWithinTransaction({
          client,
          orderId,
          approvedByUserId: null
        });
      });

      if (tx.isPartialInstallment) {
        setImmediate(() => {
          if (tx.buyerEmail) {
            sendInstallmentReceiptEmail(
              tx.buyerEmail,
              tx.buyerName,
              tx.eventName,
              tx.abonoCents,
              tx.remainingBalanceCents,
              tx.paymentMethod,
              orderId
            ).catch(mailErr => {
              console.error(`⚠️ Abono ${orderId} aprobado por email token, pero falló el correo:`, mailErr.message);
            });
          }
          if (tx.buyerPhone) {
            sendInstallmentApprovedWhatsApp({
              to: tx.buyerPhone,
              buyerName: tx.buyerName,
              eventName: tx.eventName,
              orderId,
              amountPaidCents: tx.abonoCents,
              remainingBalanceCents: tx.remainingBalanceCents
            }).catch(waErr => {
              console.error(`⚠️ Abono ${orderId} aprobado por email token, pero falló el WhatsApp:`, waErr.message);
            });
          }
        });
      } else if (!tx.alreadyPaid) {
        setImmediate(() => {
          sendTicketsEmailForOrder(orderId).catch(mailErr => {
            console.error(`⚠️ Orden ${orderId} aprobada por email token, pero falló el envío de correo:`, mailErr.message);
          });

          sendTicketsWhatsAppForOrder(orderId).catch(waErr => {
            console.error(`⚠️ Orden ${orderId} aprobada por email token, pero falló el envío de WhatsApp:`, waErr.message);
          });
        });
      }

      return res.json({
        ok: true,
        action: payload.action,
        ...tx,
        emailTriggered: !tx.alreadyPaid && !tx.isPartialInstallment,
        whatsAppTriggered: !tx.alreadyPaid && !tx.isPartialInstallment,
        installmentReceiptTriggered: !!tx.isPartialInstallment
      });
    }

    if (payload.action === 'REJECT_ORDER') {
      tx = await withTransaction(async (client) => {
        return cancelOrderWithinTransaction({
          client,
          orderId
        });
      });

      let emailTriggered = false;
      let emailError = null;

      if (tx.cancelled) {
        try {
          await sendOrderCancelledEmail(orderId);
          emailTriggered = true;
        } catch (e) {
          console.error('Error sending cancellation email:', e);
          emailError = e.message;
        }
      }

      return res.json({
        ok: true,
        action: payload.action,
        ...tx,
        emailTriggered,
        emailError
      });
    }

    return res.status(400).json({ ok: false, error: 'UNSUPPORTED_ACTION' });
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return res.status(401).json({ ok: false, error: 'ACTION_TOKEN_EXPIRED' });
    }

    if (err.name === 'JsonWebTokenError') {
      return res.status(401).json({ ok: false, error: 'INVALID_ACTION_TOKEN' });
    }

    return res.status(500).json({ ok: false, error: err.message || 'SERVER_ERROR' });
  }
});

router.post('/cancel-order/:id', auth(['ADMIN', 'STAFF']), async (req, res) => {
  const orderId = Number(req.params.id);

  try {
    const orderEventId = await getOrderEventId(orderId);
    if (!orderEventId) {
      return res.status(404).json({ error: 'ORDEN_NO_ENCONTRADA' });
    }
    const access = await checkEventAccess(req.user, orderEventId);
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }

    const tx = await withTransaction(async (client) => {
      return cancelOrderWithinTransaction({ client, orderId });
    });

    let emailTriggered = false;
    let emailError = null;

    if (tx.cancelled) {
      try {
        await sendOrderCancelledEmail(orderId);
        emailTriggered = true;
      } catch (e) {
        console.error('Error sending cancellation email:', e);
        emailError = e.message;
      }
    }

    return res.json({ ok: true, ...tx, emailTriggered, emailError });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// BOX OFFICE: eventos habilitados para el usuario actual (Taquilla / TAQUILLA_STAFF)
router.get('/boxoffice/my-events', auth(['ADMIN', 'STAFF', 'TAQUILLA_STAFF']), async (req, res) => {
  try {
    const role = req.user.role;
    const userId = Number(req.user.id);

    let q;
    let params;
    if (role === 'ADMIN') {
      q = `
        SELECT e.id, e.name, e.start_datetime, e.end_datetime, e.image_url,
               COALESCE(e.is_boxoffice_enabled, true) AS is_boxoffice_enabled,
               v.name AS venue_name
          FROM events e
          LEFT JOIN venues v ON v.id = e.venue_id
         ORDER BY e.start_datetime DESC NULLS LAST, e.id DESC
      `;
      params = [];
    } else {
      q = `
        SELECT DISTINCT e.id, e.name, e.start_datetime, e.end_datetime, e.image_url,
               COALESCE(e.is_boxoffice_enabled, true) AS is_boxoffice_enabled,
               v.name AS venue_name
          FROM events e
          LEFT JOIN venues v ON v.id = e.venue_id
          LEFT JOIN event_staff es ON es.event_id = e.id AND es.user_id = $1
         WHERE e.created_by_user_id = $1
            OR (es.user_id = $1 AND COALESCE(es.can_access_taquilla, true) = true)
         ORDER BY e.start_datetime DESC NULLS LAST, e.id DESC
      `;
      params = [userId];
    }

    const { rows } = await db.query(q, params);
    return res.json({ ok: true, events: rows });
  } catch (err) {
    console.error('Error GET /boxoffice/my-events:', err);
    return res.status(500).json({ ok: false, error: 'BOXOFFICE_EVENTS_ERROR', message: err.message });
  }
});

// BOX OFFICE POS
router.post('/boxoffice', auth(['ADMIN', 'STAFF', 'TAQUILLA_STAFF']), async (req, res) => {
  const { items, customerPhone, customerEmail, paymentMethod, autoCheckin, amountReceived, eventId } = req.body;
  const userId = req.user.id;

  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'Faltan items' });
  }

  try {
    const result = await withTransaction(async (client) => {
      // 0. Verificar si la Taquilla del evento está habilitada y si el usuario tiene permiso
      const { rows: evRows } = await client.query(
        `SELECT is_boxoffice_enabled, created_by_user_id FROM events WHERE id = $1`,
        [eventId]
      );
      if (!evRows.length) throw new Error('EVENT_NOT_FOUND');
      if (evRows[0].is_boxoffice_enabled === false) {
        const err = new Error('La Taquilla para este evento se encuentra deshabilitada.');
        err.status = 403;
        throw err;
      }

      const isAdmin = req.user.role === 'ADMIN';
      const isOwner = Number(evRows[0].created_by_user_id) === Number(userId);

      if (!isAdmin && !isOwner) {
        const { rows: staffRows } = await client.query(
          `SELECT can_access_taquilla FROM event_staff WHERE event_id = $1 AND user_id = $2`,
          [eventId, userId]
        );
        if (!staffRows.length || staffRows[0].can_access_taquilla === false) {
          const err = new Error('No tienes permiso de acceso a la Taquilla de este evento.');
          err.status = 403;
          throw err;
        }
      }

      // 1. Obtener los tipos de ticket y precios
      const ids = items.map(i => Number(i.ticket_type_id));
      const { rows: types } = await client.query(
        `SELECT id, price_cents, event_id, entries_per_ticket, allow_installments FROM ticket_types WHERE id = ANY($1::int[])`,
        [ids]
      );

      if (types.length !== ids.length) throw new Error('ticket_type_id inválido');
      if (types.some(t => Boolean(t.allow_installments))) {
        const err = new Error('Los tickets habilitados para pago por abonos no están disponibles para venta directa en Taquilla.');
        err.status = 400;
        throw err;
      }
      if (!isAdmin && !isOwner && types.some(t => Number(t.price_cents) <= 0)) {
        const err = new Error('Solo el dueño del evento o un administrador puede generar tickets con valor cero.');
        err.status = 403;
        throw err;
      }
      const priceMap = new Map(types.map(t => [t.id, Number(t.price_cents)]));
      const entriesMap = new Map(types.map(t => [t.id, Number(t.entries_per_ticket || 1)]));

      // 2. Calcular totales
      const subtotal_cents = items.reduce((acc, it) => {
        const unit = priceMap.get(Number(it.ticket_type_id));
        return acc + unit * Number(it.quantity);
      }, 0);

      const total_pesos = Math.round(subtotal_cents / 100);

      // 3. Crear o buscar usuario para la Venta de Taquilla
      let guestUserId = null;
      const cleanEmail = (customerEmail && customerEmail.trim()) ? customerEmail.trim().toLowerCase() : null;
      const genericEmail = cleanEmail || `taquilla_${Date.now()}_${Math.floor(Math.random() * 10000)}@cloud-tickets.com`;
      const genericName = 'Venta Taquilla';

      const existingUser = await client.query(
        `SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`,
        [genericEmail]
      );

      if (existingUser.rows.length > 0) {
        guestUserId = existingUser.rows[0].id;
        if (customerPhone) {
          await client.query(
            `UPDATE users SET telefon = COALESCE(NULLIF(telefon, ''), $2) WHERE id = $1`,
            [guestUserId, customerPhone.trim()]
          );
        }
      } else {
        const guestRes = await client.query(
          `INSERT INTO users (role, name, email, password_hash, telefon, must_change_password)
           VALUES ('CLIENT', $1, $2, 'NO_PASSWORD', $3, false)
           RETURNING id`,
          [genericName, genericEmail, customerPhone ? customerPhone.trim() : null]
        );
        guestUserId = guestRes.rows[0].id;
      }

      // 4. Crear la orden
      const dbPaymentProvider = paymentMethod || 'CASH'; // 'CASH', 'DATAFONO', 'TRANSFERENCIA'
      
      const { rows: [newOrder] } = await client.query(
        `INSERT INTO orders (
          status, user_id, created_by_user_id, payment_provider, 
          buyer_name, buyer_email, buyer_phone, buyer_cc, 
          payment_amount_cents, total_cents, total_pesos, payment_currency, 
          is_guest_checkout
        ) VALUES (
          'PAID', $1, $2, $3, 
          $4, $5, $6, '00000', 
          $7, $8, $9, 'COP', 
          true
        ) RETURNING id, created_at`,
        [
          guestUserId, userId, dbPaymentProvider,
          genericName, genericEmail, customerPhone ? customerPhone.trim() : null,
          subtotal_cents, subtotal_cents, total_pesos
        ]
      );

      const orderId = newOrder.id;

      // 5. Insertar order_items
      for (const it of items) {
        await client.query(
          `INSERT INTO order_items (order_id, ticket_type_id, quantity) VALUES ($1, $2, $3)`,
          [orderId, it.ticket_type_id, it.quantity]
        );
      }

      // 6. Generar tickets y checkins si es autoCheckin
      let createdTicketsCount = 0;
      for (const it of items) {
        const qty = Number(it.quantity);
        const tId = Number(it.ticket_type_id);
        const allowedEntries = entriesMap.get(tId);

        for (let i = 0; i < qty; i++) {
          const tid = uuidv4();
          const exp = null;
          const sig = signTicketPayload({ tid, eid: eventId, exp });
          const payloadObj = { t: 'TICKET', tid, eid: eventId, exp, hn: genericName, he: genericEmail, hp: customerPhone ? customerPhone.trim() : null, sig };
          const qr_payload = JSON.stringify(payloadObj);
          
          const ticketStatus = autoCheckin ? 'USED' : 'ACTIVE';
          const usedEntries = autoCheckin ? allowedEntries : 0;

          const { rows: [insertedTicket] } = await client.query(
            `INSERT INTO tickets (
              order_id, ticket_type_id, unique_code, qr_payload, status, 
              allowed_entries, used_entries, created_by_user_id, owner_user_id, 
              holder_name, holder_email, holder_phone, holder_cc
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
            [
              orderId, tId, tid, qr_payload, ticketStatus, 
              allowedEntries, usedEntries, userId, guestUserId, 
              genericName, genericEmail, customerPhone ? customerPhone.trim() : null, '00000'
            ]
          );

          if (autoCheckin) {
            await client.query(
              `INSERT INTO checkins (ticket_id, device_id, result, reason, raw_payload)
               VALUES ($1, null, 'VALID', 'BOXOFFICE_AUTO', null)`,
              [insertedTicket.id]
            );
          }
          createdTicketsCount++;
        }
      }

      return { orderId, total_pesos, createdTicketsCount };
    });

    // 7. Enviar WhatsApp y/o Email si no fue auto-checkin
    let whatsappSent = false;
    let whatsappError = null;
    let emailSent = false;
    let emailError = null;

    if (!autoCheckin) {
      if (customerPhone) {
        try {
          await sendTicketsWhatsAppForOrder(result.orderId, customerPhone);
          whatsappSent = true;
        } catch (err) {
          console.error('Error enviando WhatsApp POS:', err);
          whatsappError = err.message;
        }
      }

      if (customerEmail && customerEmail.trim()) {
        try {
          await sendTicketsEmailForOrder(result.orderId);
          emailSent = true;
        } catch (err) {
          console.error('Error enviando Email POS:', err);
          emailError = err.message;
        }
      }
    }

    if (paymentMethod === 'CASH') {
      triggerAutoBoxOfficeCashAlert({
        eventId: Number(eventId),
        cashierUserId: Number(userId),
        cashierName: req.user?.name || req.user?.email || 'Taquillero'
      });
    }

    res.json({ success: true, ...result, whatsappSent, whatsappError, emailSent, emailError });
  } catch (err) {
    console.error('Error POS BoxOffice:', err);
    res.status(err.status || 500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// CUADRES, RECOGIDAS DE EFECTIVO Y ALERTAS WHATSAPP DE TAQUILLA
// (Reutiliza la plantilla aprobada `pos_cash_high_alert` con configuración INDEPENDIENTE en `pos_settings`)
// ─────────────────────────────────────────────────────────────────────────────

function parsePhoneList(raw) {
  if (!raw) return [];
  const parts = Array.isArray(raw) ? raw : String(raw).split(/[,;\n\r]+/);
  const seen = new Set();
  const list = [];
  for (const part of parts) {
    const digits = String(part || '').replace(/\D/g, '');
    if (digits.length >= 10 && !seen.has(digits)) {
      seen.add(digits);
      list.push(digits);
    }
  }
  return list;
}

function formatPhoneListForDb(raw) {
  const list = parsePhoneList(raw);
  return list.length ? list.join(',') : null;
}

async function getBoxOfficeCashSummary(runner, eventId, { onlyCashierUserId = null } = {}) {
  const eid = Number(eventId);
  const filterUid = onlyCashierUserId ? Number(onlyCashierUserId) : null;

  const salesParams = filterUid ? [eid, filterUid] : [eid];
  const salesUserFilter = filterUid ? ' AND o.created_by_user_id = $2' : '';

  const [salesRes, abonosRes, pickupsAggRes, pickupsListRes, settingsRes] = await Promise.all([
    // Ventas de taquilla pagadas del evento
    runner.query(
      `SELECT o.created_by_user_id AS user_id,
              u.name AS user_name,
              u.email AS user_email,
              o.payment_provider,
              COUNT(DISTINCT o.id)::int AS orders_count,
              COALESCE(SUM(o.total_cents), 0)::bigint AS total_cents
         FROM orders o
         LEFT JOIN users u ON u.id = o.created_by_user_id
        WHERE o.status = 'PAID'
          AND o.payment_provider IN ('CASH', 'DATAFONO', 'TRANSFERENCIA')
          AND EXISTS (
            SELECT 1
              FROM order_items oi
              JOIN ticket_types tt ON tt.id = oi.ticket_type_id
             WHERE oi.order_id = o.id AND tt.event_id = $1
          )${salesUserFilter}
        GROUP BY o.created_by_user_id, u.name, u.email, o.payment_provider`,
      salesParams
    ),
    // Abonos en efectivo recibidos en taquilla para este evento
    runner.query(
      `SELECT oi_inst.created_by_user_id AS user_id,
              u.name AS user_name,
              u.email AS user_email,
              COUNT(DISTINCT oi_inst.id)::int AS abonos_count,
              COALESCE(SUM(oi_inst.amount_cents), 0)::bigint AS total_cents
         FROM order_installments oi_inst
         JOIN orders o ON o.id = oi_inst.order_id
         LEFT JOIN users u ON u.id = oi_inst.created_by_user_id
        WHERE oi_inst.status = 'APPROVED'
          AND oi_inst.payment_method = 'EFECTIVO_TAQUILLA'
          AND (
            EXISTS (
              SELECT 1
                FROM order_items oi
                JOIN ticket_types tt ON tt.id = oi.ticket_type_id
               WHERE oi.order_id = o.id AND tt.event_id = $1
            )
            OR EXISTS (
              SELECT 1
                FROM event_seats es
               WHERE es.id = o.seat_id AND es.event_id = $1
            )
          )${filterUid ? ' AND oi_inst.created_by_user_id = $2' : ''}
        GROUP BY oi_inst.created_by_user_id, u.name, u.email`,
      salesParams
    ),
    // Totales de recogidas y diferencias por taquillero
    runner.query(
      `SELECT p.cashier_user_id AS user_id,
              u.name AS user_name,
              u.email AS user_email,
              COALESCE(SUM(p.pickup_amount_cents), 0)::bigint AS picked_up_cents,
              COALESCE(SUM(p.difference_cents), 0)::bigint AS difference_cents
         FROM boxoffice_cash_pickups p
         LEFT JOIN users u ON u.id = p.cashier_user_id
        WHERE p.event_id = $1${filterUid ? ' AND p.cashier_user_id = $2' : ''}
        GROUP BY p.cashier_user_id, u.name, u.email`,
      salesParams
    ),
    // Historial reciente de recogidas y cuadres
    runner.query(
      `SELECT p.*,
              u_cash.name AS cashier_name,
              u_cash.email AS cashier_email,
              u_rec.name AS recorded_by_name,
              u_rec.email AS recorded_by_email
         FROM boxoffice_cash_pickups p
         LEFT JOIN users u_cash ON u_cash.id = p.cashier_user_id
         LEFT JOIN users u_rec ON u_rec.id = p.recorded_by_user_id
        WHERE p.event_id = $1${filterUid ? ' AND p.cashier_user_id = $2' : ''}
        ORDER BY p.created_at DESC
        LIMIT 100`,
      salesParams
    ),
    runner.query(
      `SELECT whatsapp_boxoffice_cash_phone, boxoffice_cash_alert_threshold_cop, auto_boxoffice_cash_alerts
         FROM pos_settings
        WHERE event_id = $1
        LIMIT 1`,
      [eid]
    )
  ]);

  const byCashierMap = new Map();
  const ensureCashier = (uid, name, email) => {
    const key = uid === null || uid === undefined ? 'general' : String(uid);
    if (!byCashierMap.has(key)) {
      byCashierMap.set(key, {
        user_id: uid === null || uid === undefined ? null : Number(uid),
        user_name: name || email || (uid ? `Usuario #${uid}` : 'Taquilla General'),
        user_email: email || null,
        cash_sales_cents: 0,
        cash_abonos_cents: 0,
        datafono_sales_cents: 0,
        transfer_sales_cents: 0,
        orders_count: 0,
        abonos_count: 0,
        picked_up_cents: 0,
        difference_cents: 0
      });
    }
    return byCashierMap.get(key);
  };

  let totalCashSalesCents = 0;
  let totalCashAbonosCents = 0;
  let totalDatafonoCents = 0;
  let totalTransferCents = 0;
  let totalPickedUpCents = 0;
  let totalDifferenceCents = 0;

  for (const r of salesRes.rows) {
    const c = ensureCashier(r.user_id, r.user_name, r.user_email);
    const amt = Number(r.total_cents || 0);
    c.orders_count += Number(r.orders_count || 0);
    if (r.payment_provider === 'CASH') {
      c.cash_sales_cents += amt;
      totalCashSalesCents += amt;
    } else if (r.payment_provider === 'DATAFONO') {
      c.datafono_sales_cents += amt;
      totalDatafonoCents += amt;
    } else if (r.payment_provider === 'TRANSFERENCIA') {
      c.transfer_sales_cents += amt;
      totalTransferCents += amt;
    }
  }

  for (const r of abonosRes.rows) {
    const c = ensureCashier(r.user_id, r.user_name, r.user_email);
    const amt = Number(r.total_cents || 0);
    c.cash_abonos_cents += amt;
    c.abonos_count += Number(r.abonos_count || 0);
    totalCashAbonosCents += amt;
  }

  for (const r of pickupsAggRes.rows) {
    const picked = Number(r.picked_up_cents || 0);
    const diff = Number(r.difference_cents || 0);
    totalPickedUpCents += picked;
    totalDifferenceCents += diff;
    if (r.user_id !== null && r.user_id !== undefined) {
      const c = ensureCashier(r.user_id, r.user_name, r.user_email);
      c.picked_up_cents += picked;
      c.difference_cents += diff;
    }
  }

  const byCashier = Array.from(byCashierMap.values()).map(c => {
    const grossCashCents = c.cash_sales_cents + c.cash_abonos_cents;
    const settledCents = c.picked_up_cents - c.difference_cents;
    const onHandCents = grossCashCents - settledCents;
    return {
      ...c,
      gross_cash_cop: Math.round(grossCashCents / 100),
      cash_sales_cop: Math.round(c.cash_sales_cents / 100),
      cash_abonos_cop: Math.round(c.cash_abonos_cents / 100),
      datafono_sales_cop: Math.round(c.datafono_sales_cents / 100),
      transfer_sales_cop: Math.round(c.transfer_sales_cents / 100),
      picked_up_cop: Math.round(c.picked_up_cents / 100),
      difference_cop: Math.round(c.difference_cents / 100),
      cash_on_hand_cents: onHandCents,
      cash_on_hand_cop: Math.round(onHandCents / 100)
    };
  }).sort((a, b) => b.cash_on_hand_cents - a.cash_on_hand_cents);

  const grossCashCents = totalCashSalesCents + totalCashAbonosCents;
  const totalSettledCents = totalPickedUpCents - totalDifferenceCents;
  const cashOnHandCents = grossCashCents - totalSettledCents;

  const settings = settingsRes.rows[0] || {};
  const recipients = parsePhoneList(settings.whatsapp_boxoffice_cash_phone);

  return {
    totals: {
      cash_sales_cents: totalCashSalesCents,
      cash_sales_cop: Math.round(totalCashSalesCents / 100),
      cash_abonos_cents: totalCashAbonosCents,
      cash_abonos_cop: Math.round(totalCashAbonosCents / 100),
      gross_cash_cents: grossCashCents,
      gross_cash_cop: Math.round(grossCashCents / 100),
      datafono_sales_cop: Math.round(totalDatafonoCents / 100),
      transfer_sales_cop: Math.round(totalTransferCents / 100),
      picked_up_cents: totalPickedUpCents,
      picked_up_cop: Math.round(totalPickedUpCents / 100),
      difference_cents: totalDifferenceCents,
      difference_cop: Math.round(totalDifferenceCents / 100),
      cash_on_hand_cents: cashOnHandCents,
      cash_on_hand_cop: Math.round(cashOnHandCents / 100)
    },
    byCashier,
    pickups: pickupsListRes.rows.map(p => ({
      ...p,
      expected_cash_cop: Math.round(Number(p.expected_cash_cents || 0) / 100),
      counted_cash_cop: Math.round(Number(p.counted_cash_cents || 0) / 100),
      pickup_amount_cop: Math.round(Number(p.pickup_amount_cents || 0) / 100),
      difference_cop: Math.round(Number(p.difference_cents || 0) / 100)
    })),
    whatsapp: {
      recipients,
      whatsapp_boxoffice_cash_phone: settings.whatsapp_boxoffice_cash_phone || '',
      threshold_cop: Number(settings.boxoffice_cash_alert_threshold_cop ?? 2000000),
      auto_cash_alerts: settings.auto_boxoffice_cash_alerts !== false
    }
  };
}

async function sendBoxOfficeCashWhatsApp({
  eventId,
  pointLabel,
  cashierName,
  amountCop,
  explicitTo = null,
  alertType = 'boxoffice_cash_pickup_alert',
  isAuto = false
}) {
  const eid = Number(eventId);
  const [evRes, settingsRes] = await Promise.all([
    db.query('SELECT name FROM events WHERE id = $1 LIMIT 1', [eid]),
    db.query('SELECT whatsapp_boxoffice_cash_phone FROM pos_settings WHERE event_id = $1 LIMIT 1', [eid])
  ]);

  const eventName = evRes.rows[0]?.name || `Evento #${eid}`;
  const settings = settingsRes.rows[0] || {};

  let recipients = parsePhoneList(explicitTo);
  if (!recipients.length) {
    recipients = parsePhoneList(settings.whatsapp_boxoffice_cash_phone);
  }

  if (!recipients.length) {
    const err = new Error('No hay números de WhatsApp configurados para alertas de Taquilla. Configúralos en la sección "Alertas WhatsApp de Taquilla".');
    err.status = 400;
    err.code = 'NO_PHONE_CONFIGURED';
    throw err;
  }

  // Reutiliza la plantilla aprobada del terminal POS: pos_cash_high_alert
  // 4 parámetros: [Evento, Punto/Caja, Cajero/Responsable, Monto COP]
  const formattedAmount = Math.round(Number(amountCop || 0)).toLocaleString('es-CO');
  const bodyParameters = [
    eventName,
    pointLabel || 'Taquilla Principal',
    cashierName || 'Taquillero',
    formattedAmount
  ];

  const sendResults = await Promise.allSettled(
    recipients.map(phone =>
      sendTemplateWhatsApp({
        to: phone,
        templateName: 'pos_cash_high_alert',
        templateLanguage: 'es',
        bodyParameters
      })
    )
  );

  const sentTo = [];
  const failedTo = [];
  sendResults.forEach((r, idx) => {
    const phone = recipients[idx];
    if (r.status === 'fulfilled') {
      sentTo.push(phone);
    } else {
      failedTo.push({
        phone,
        error: r.reason?.response?.data || r.reason?.message || 'Error desconocido'
      });
    }
  });

  if (sentTo.length > 0) {
    await db.query(
      `INSERT INTO pos_whatsapp_alerts (event_id, alert_type, template_name, recipients, payload, status)
       VALUES ($1, $2, 'pos_cash_high_alert', $3, $4, 'SENT')`,
      [
        eid,
        alertType,
        JSON.stringify(sentTo),
        JSON.stringify({ bodyParameters, pointLabel, cashierName, auto: isAuto })
      ]
    ).catch(e => console.warn('No se pudo registrar pos_whatsapp_alerts (taquilla):', e.message));
  }

  return { sentTo, failedTo, bodyParameters };
}

async function triggerAutoBoxOfficeCashAlert({ eventId, cashierUserId, cashierName }) {
  try {
    const summary = await getBoxOfficeCashSummary(db, eventId, { onlyCashierUserId: null });
    const { auto_cash_alerts, threshold_cop, recipients } = summary.whatsapp;
    if (!auto_cash_alerts || !recipients.length || !threshold_cop || threshold_cop <= 0) return;

    const currentCashCop = summary.totals.cash_on_hand_cop;
    if (currentCashCop < threshold_cop) return;

    // Cooldown de 30 minutos para no repetir alerta automática
    const recent = await db.query(
      `SELECT id
         FROM pos_whatsapp_alerts
        WHERE event_id = $1
          AND alert_type = 'boxoffice_cash_high_auto'
          AND sent_at >= NOW() - INTERVAL '30 minutes'
        LIMIT 1`,
      [Number(eventId)]
    );
    if (recent.rows.length > 0) return;

    await sendBoxOfficeCashWhatsApp({
      eventId,
      pointLabel: 'Taquilla (Recogida Sugerida)',
      cashierName: cashierName || `Taquillero #${cashierUserId || ''}`,
      amountCop: currentCashCop,
      alertType: 'boxoffice_cash_high_auto',
      isAuto: true
    });
  } catch (err) {
    console.warn('Error en alerta automática de efectivo Taquilla:', err.message);
  }
}

/**
 * GET /api/orders/boxoffice/:eventId/cash-summary
 * Resumen de efectivo, otros medios, desglose por taquillero e historial de recogidas/cuadres.
 */
router.get('/boxoffice/:eventId/cash-summary', auth(['ADMIN', 'STAFF', 'TAQUILLA_STAFF']), async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const access = await checkEventAccess(req.user, eventId, 'can_access_taquilla');
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }

    const canViewAll = Boolean(access.isAdmin || access.isOwner);
    const summary = await getBoxOfficeCashSummary(db, eventId, {
      onlyCashierUserId: canViewAll ? null : Number(req.user.id)
    });

    res.json({ ok: true, canViewAll, summary });
  } catch (err) {
    console.error('Error GET /boxoffice/:eventId/cash-summary:', err);
    res.status(500).json({ error: err.message });
  }
});

/**
 * PUT /api/orders/boxoffice/:eventId/cash-settings
 * Guarda configuración independiente de alertas WhatsApp para Taquilla (solo ADMIN o dueño del evento).
 */
router.put('/boxoffice/:eventId/cash-settings', auth(['ADMIN', 'STAFF']), async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const access = await checkEventAccess(req.user, eventId);
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }
    if (!access.isAdmin && !access.isOwner) {
      return res.status(403).json({ error: 'Solo el administrador o el dueño del evento puede configurar las alertas de Taquilla.' });
    }

    const phoneFormatted = formatPhoneListForDb(req.body?.whatsappBoxofficeCashPhone);
    const rawThreshold = req.body?.boxofficeCashAlertThresholdCop;
    const threshold = (rawThreshold !== undefined && rawThreshold !== null && String(rawThreshold).trim() !== '')
      ? Number(rawThreshold)
      : 2000000;
    if (!Number.isFinite(threshold) || threshold < 0) {
      return res.status(400).json({ error: 'El umbral de alerta debe ser un valor numérico mayor o igual a 0.' });
    }
    const autoAlerts = req.body?.autoBoxofficeCashAlerts !== undefined
      ? Boolean(req.body.autoBoxofficeCashAlerts)
      : true;

    const { rows } = await db.query(
      `INSERT INTO pos_settings (
         event_id,
         whatsapp_boxoffice_cash_phone,
         boxoffice_cash_alert_threshold_cop,
         auto_boxoffice_cash_alerts,
         updated_at
       )
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (event_id) DO UPDATE SET
         whatsapp_boxoffice_cash_phone = EXCLUDED.whatsapp_boxoffice_cash_phone,
         boxoffice_cash_alert_threshold_cop = EXCLUDED.boxoffice_cash_alert_threshold_cop,
         auto_boxoffice_cash_alerts = EXCLUDED.auto_boxoffice_cash_alerts,
         updated_at = NOW()
       RETURNING whatsapp_boxoffice_cash_phone, boxoffice_cash_alert_threshold_cop, auto_boxoffice_cash_alerts`,
      [eventId, phoneFormatted, Math.round(threshold), autoAlerts]
    );

    const row = rows[0] || {};
    return res.json({
      ok: true,
      whatsapp: {
        recipients: parsePhoneList(row.whatsapp_boxoffice_cash_phone),
        whatsapp_boxoffice_cash_phone: row.whatsapp_boxoffice_cash_phone || '',
        threshold_cop: Number(row.boxoffice_cash_alert_threshold_cop ?? 2000000),
        auto_cash_alerts: row.auto_boxoffice_cash_alerts !== false
      }
    });
  } catch (err) {
    console.error('Error PUT /boxoffice/:eventId/cash-settings:', err);
    return res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/orders/boxoffice/:eventId/cash-pickup
 * Registra una recogida de efectivo o cuadre completo de Taquilla y opcionalmente envía alerta WhatsApp.
 */
router.post('/boxoffice/:eventId/cash-pickup', auth(['ADMIN', 'STAFF', 'TAQUILLA_STAFF']), async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const access = await checkEventAccess(req.user, eventId, 'can_access_taquilla');
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }

    const canViewAll = Boolean(access.isAdmin || access.isOwner);
    const requestedCashierId = req.body?.cashierUserId ? Number(req.body.cashierUserId) : null;
    const cashierUserId = canViewAll ? requestedCashierId : Number(req.user.id);

    const pickupCopRaw = req.body?.pickupAmountCop;
    const pickupCop = Number(pickupCopRaw);
    if (!Number.isFinite(pickupCop) || pickupCop < 0) {
      return res.status(400).json({ error: 'El monto a recoger no es válido.' });
    }

    const hasCounted = req.body?.countedCashCop !== undefined &&
      req.body?.countedCashCop !== null &&
      String(req.body.countedCashCop).trim() !== '';
    const countedCop = hasCounted ? Number(req.body.countedCashCop) : null;
    if (hasCounted && (!Number.isFinite(countedCop) || countedCop < 0)) {
      return res.status(400).json({ error: 'El efectivo contado no es válido.' });
    }

    if (pickupCop === 0 && !hasCounted) {
      return res.status(400).json({ error: 'Debes indicar un monto a recoger mayor a 0 o el efectivo contado para realizar el cuadre.' });
    }

    const notes = req.body?.notes ? String(req.body.notes).trim() : null;
    const notifyWhatsApp = Boolean(req.body?.notifyWhatsApp);

    const saved = await withTransaction(async (client) => {
      const currentSummary = await getBoxOfficeCashSummary(client, eventId, {
        onlyCashierUserId: cashierUserId
      });
      const expectedCashCents = Number(currentSummary.totals.cash_on_hand_cents || 0);
      const pickupAmountCents = Math.round(pickupCop * 100);
      const countedCashCents = hasCounted ? Math.round(countedCop * 100) : expectedCashCents;
      const differenceCents = hasCounted ? (countedCashCents - expectedCashCents) : 0;

      let status = 'RECOGIDA';
      if (hasCounted) {
        if (differenceCents === 0) status = 'CUADRADO';
        else if (differenceCents > 0) status = 'SOBRANTE';
        else status = 'FALTANTE';
      }

      let cashierName = 'Taquilla General';
      if (cashierUserId) {
        const uRes = await client.query('SELECT name, email FROM users WHERE id = $1 LIMIT 1', [cashierUserId]);
        cashierName = uRes.rows[0]?.name || uRes.rows[0]?.email || `Usuario #${cashierUserId}`;
      }

      const ins = await client.query(
        `INSERT INTO boxoffice_cash_pickups (
           event_id,
           cashier_user_id,
           recorded_by_user_id,
           expected_cash_cents,
           counted_cash_cents,
           pickup_amount_cents,
           difference_cents,
           status,
           notes,
           whatsapp_notified
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false)
         RETURNING *`,
        [
          eventId,
          cashierUserId,
          Number(req.user.id),
          expectedCashCents,
          countedCashCents,
          pickupAmountCents,
          differenceCents,
          status,
          notes
        ]
      );

      return { row: ins.rows[0], cashierName, status };
    });

    let whatsappResult = null;
    let whatsappError = null;

    if (notifyWhatsApp) {
      try {
        const pointLabel = saved.status === 'RECOGIDA'
          ? 'Taquilla (Recogida Registrada)'
          : `Taquilla (Cuadre ${saved.status})`;
        const amountToReport = pickupCop > 0 ? pickupCop : Math.round(Number(saved.row.counted_cash_cents || 0) / 100);
        whatsappResult = await sendBoxOfficeCashWhatsApp({
          eventId,
          pointLabel,
          cashierName: saved.cashierName,
          amountCop: amountToReport,
          explicitTo: req.body?.to || null,
          alertType: 'boxoffice_cash_pickup_recorded'
        });

        if (whatsappResult.sentTo.length > 0) {
          await db.query('UPDATE boxoffice_cash_pickups SET whatsapp_notified = true WHERE id = $1', [saved.row.id]);
          saved.row.whatsapp_notified = true;
        }
      } catch (wErr) {
        whatsappError = wErr.message;
      }
    }

    res.status(201).json({
      ok: true,
      pickup: {
        ...saved.row,
        expected_cash_cop: Math.round(Number(saved.row.expected_cash_cents || 0) / 100),
        counted_cash_cop: Math.round(Number(saved.row.counted_cash_cents || 0) / 100),
        pickup_amount_cop: Math.round(Number(saved.row.pickup_amount_cents || 0) / 100),
        difference_cop: Math.round(Number(saved.row.difference_cents || 0) / 100)
      },
      whatsappResult,
      whatsappError
    });
  } catch (err) {
    console.error('Error POST /boxoffice/:eventId/cash-pickup:', err);
    res.status(err.status || 500).json({ error: err.message });
  }
});

/**
 * POST /api/orders/boxoffice/:eventId/cash-alert
 * Envía alerta manual de recogida de efectivo por WhatsApp reutilizando `pos_cash_high_alert`.
 */
router.post('/boxoffice/:eventId/cash-alert', auth(['ADMIN', 'STAFF', 'TAQUILLA_STAFF']), async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const access = await checkEventAccess(req.user, eventId, 'can_access_taquilla');
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }

    const canViewAll = Boolean(access.isAdmin || access.isOwner);
    const requestedCashierId = req.body?.cashierUserId ? Number(req.body.cashierUserId) : null;
    const cashierUserId = canViewAll ? requestedCashierId : Number(req.user.id);

    const summary = await getBoxOfficeCashSummary(db, eventId, {
      onlyCashierUserId: cashierUserId
    });

    const explicitAmt = req.body?.amountCop !== undefined && String(req.body.amountCop).trim() !== ''
      ? Number(req.body.amountCop)
      : null;
    const amountCop = (explicitAmt !== null && Number.isFinite(explicitAmt) && explicitAmt >= 0)
      ? explicitAmt
      : summary.totals.cash_on_hand_cop;

    let cashierName = req.user?.name || req.user?.email || 'Taquilla';
    if (cashierUserId) {
      const uRes = await db.query('SELECT name, email FROM users WHERE id = $1 LIMIT 1', [cashierUserId]);
      cashierName = uRes.rows[0]?.name || uRes.rows[0]?.email || cashierName;
    }

    const waResult = await sendBoxOfficeCashWhatsApp({
      eventId,
      pointLabel: 'Taquilla (Recogida de Efectivo)',
      cashierName,
      amountCop,
      explicitTo: req.body?.to || null,
      alertType: 'boxoffice_cash_pickup_alert'
    });

    if (!waResult.sentTo.length) {
      return res.status(500).json({
        ok: false,
        error: 'No se pudo enviar la alerta a ninguno de los destinatarios.',
        recipientsFailed: waResult.failedTo
      });
    }

    res.json({
      ok: true,
      message: `Alerta de recogida enviada a ${waResult.sentTo.length} destinatario(s).`,
      amountCop,
      recipientsSent: waResult.sentTo,
      recipientsFailed: waResult.failedTo,
      parametersSent: waResult.bodyParameters
    });
  } catch (err) {
    console.error('Error POST /boxoffice/:eventId/cash-alert:', err);
    res.status(err.status || 500).json({ error: err.message, code: err.code });
  }
});

module.exports = router;
module.exports.approveOrderWithinTransaction = approveOrderWithinTransaction;
module.exports.uploadReceiptToR2 = uploadReceiptToR2;
