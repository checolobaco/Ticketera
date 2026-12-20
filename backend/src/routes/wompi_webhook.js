const express = require('express')
const crypto = require('crypto')
const db = require('../db')
const { v4: uuidv4 } = require('uuid')
const { signTicketPayload, decrypt } = require('../services/cryptoService')
const { createTicketBenefitClaims } = require('../services/promoBenefitsService')

const router = express.Router()

function sha256Hex(s) {
  return crypto.createHash('sha256').update(s).digest('hex')
}

function computeWebhookChecksum({ body, secret }) {
  const props = body?.signature?.properties || []
  const tx = body?.data?.transaction
  const ts = body?.timestamp

  if (!tx || !Array.isArray(props) || props.length === 0) return null
  if (typeof ts !== 'number' && typeof ts !== 'string') return null

  const values = props.map((p) => {
    const key = p.replace('transaction.', '')
    const v = tx[key]
    return v == null ? '' : String(v)
  })

  const raw = values.join('') + String(ts) + secret
  return sha256Hex(raw)
}

async function getEventIdByOrderId(client, orderId) {
  const { rows } = await client.query(
    `
    SELECT tt.event_id
    FROM order_items oi
    INNER JOIN ticket_types tt ON tt.id = oi.ticket_type_id
    WHERE oi.order_id = $1
    LIMIT 1
    `,
    [orderId]
  )

  return rows[0]?.event_id || null
}

async function getEventWompiConfig(client, eventId) {
  if (!eventId) return null

  const { rows } = await client.query(
    `
    SELECT
      event_id,
      environment,
      wompi_public_key,
      wompi_integrity_secret_enc,
      wompi_integrity_secret_iv,
      wompi_private_key_enc,
      wompi_private_key_iv,
      wompi_events_secret_enc,
      wompi_events_secret_iv,
      is_active,
      enable_wompi
    FROM event_payment_config
    WHERE event_id = $1
    LIMIT 1
    `,
    [eventId]
  )

  if (!rows.length) return null

  const row = rows[0]

  return {
    event_id: row.event_id,
    environment: row.environment,
    wompi_public_key: row.wompi_public_key,
    wompi_integrity_secret:
      row.wompi_integrity_secret_enc && row.wompi_integrity_secret_iv
        ? decrypt(row.wompi_integrity_secret_enc, row.wompi_integrity_secret_iv)
        : null,
    wompi_private_key:
      row.wompi_private_key_enc && row.wompi_private_key_iv
        ? decrypt(row.wompi_private_key_enc, row.wompi_private_key_iv)
        : null,
    wompi_events_secret:
      row.wompi_events_secret_enc && row.wompi_events_secret_iv
        ? decrypt(row.wompi_events_secret_enc, row.wompi_events_secret_iv)
        : null,
    is_active: !!row.is_active,
    enable_wompi: !!row.enable_wompi
  }
}

router.post('/', async (req, res) => {
  try {
    const rawBody = req.body
    const body = Buffer.isBuffer(rawBody)
      ? JSON.parse(rawBody.toString('utf8'))
      : rawBody

    const tx = body?.data?.transaction
    const checksum = body?.signature?.checksum

    if (!tx || !checksum) {
      return res.status(400).json({ error: 'INVALID_WEBHOOK_BODY' })
    }

    const reference = tx.reference
    if (!reference) {
      return res.status(400).json({ error: 'MISSING_REFERENCE' })
    }

    const client = await db.getClient()

    try {
      await client.query('BEGIN')

      // 1) Buscar orden por referencia
      const { rows: orderRows } = await client.query(
        `SELECT * FROM orders WHERE payment_reference = $1 FOR UPDATE`,
        [reference]
      )

      if (!orderRows.length) {
        await client.query('ROLLBACK')
        return res.status(404).json({ error: 'ORDER_NOT_FOUND', reference })
      }

      const order = orderRows[0]

      // 2) Obtener event_id desde order_items -> ticket_types
      const eventId = await getEventIdByOrderId(client, order.id)

      // 3) Cargar config WOMPI por evento
      const eventConfig = eventId
        ? await getEventWompiConfig(client, eventId)
        : null

      // 4) Secret para webhook: DB primero, ENV fallback
      const eventsSecret =
        eventConfig?.is_active &&
        eventConfig?.enable_wompi &&
        eventConfig?.wompi_events_secret
          ? eventConfig.wompi_events_secret
          : process.env.WOMPI_EVENTS_SECRET

      if (!eventsSecret) {
        await client.query('ROLLBACK')
        return res.status(500).json({ error: 'WOMPI_EVENTS_SECRET_MISSING' })
      }

      const expected = computeWebhookChecksum({ body, secret: eventsSecret })

      if (!expected) {
        await client.query('ROLLBACK')
        return res.status(400).json({ error: 'INVALID_SIGNATURE_DATA' })
      }

      if (expected !== checksum) {
        await client.query('ROLLBACK')
        return res.status(401).json({ error: 'INVALID_SIGNATURE' })
      }

      // Guardar info de transacción siempre
      await client.query(
        `
        UPDATE orders
        SET payment_provider = 'WOMPI',
            payment_status = $2,
            wompi_transaction_id = $3,
            payment_amount_cents = $4,
            payment_currency = COALESCE($5, payment_currency)
        WHERE id = $1
        `,
        [order.id, tx.status, tx.id, tx.amount_in_cents, tx.currency]
      )

      // ── FL5: Idempotencia ─────────────────────────────────────────────────
      // Si el mismo wompi_transaction_id ya fue procesado (webhook duplicado),
      // respondemos 200 sin volver a generar tickets.
      if (tx.status === 'APPROVED' && tx.id) {
        const { rowCount } = await client.query(
          `INSERT INTO processed_webhooks (wompi_transaction_id, order_id, status)
           VALUES ($1, $2, $3)
           ON CONFLICT (wompi_transaction_id) DO NOTHING`,
          [String(tx.id), order.id, tx.status]
        )

        if (rowCount === 0) {
          // Ya fue procesado anteriormente — responder OK sin duplicar tickets
          await client.query('COMMIT')
          console.log(`[WEBHOOK] TX ${tx.id} ya procesada anteriormente (idempotencia). Ignorando.`)
          return res.status(200).json({
            ok: true,
            duplicate: true,
            message: 'Webhook ya procesado anteriormente'
          })
        }
      }
      // ─────────────────────────────────────────────────────────────────────

      // Si no está aprobada, terminamos
      if (tx.status !== 'APPROVED') {
        await client.query('COMMIT')
        return res.status(200).json({
          ok: true,
          status: tx.status,
          source: eventConfig?.is_active && eventConfig?.enable_wompi ? 'EVENT_CONFIG' : 'ENV'
        })
      }

      // Si ya está pagada, no duplicar tickets
      if (order.status === 'PAID') {
        await client.query(
          `UPDATE orders SET paid_at = COALESCE(paid_at, NOW()) WHERE id = $1`,
          [order.id]
        )

        await client.query('COMMIT')

        return res.status(200).json({
          ok: true,
          alreadyPaid: true,
          source: eventConfig?.is_active && eventConfig?.enable_wompi ? 'EVENT_CONFIG' : 'ENV'
        })
      }

      // Si es compra por abonos / cuotas
      if (order.is_installment_payment) {
        const paidNowCents = Number(tx.amount_in_cents || order.payment_amount_cents || order.total_cents || 0)
        const newPaidCents = Number(order.total_paid_cents || 0) + paidNowCents
        const newBalanceCents = Math.max(0, Number(order.total_cents || 0) - newPaidCents)
        const isCompleted = newBalanceCents <= 0

        await client.query(
          `INSERT INTO order_installments (order_id, amount_cents, payment_method, status)
           VALUES ($1, $2, 'WOMPI', 'APPROVED')`,
          [order.id, paidNowCents]
        )

        if (!isCompleted) {
          await client.query(
            `UPDATE orders
                SET status = 'WAITING_PAYMENT',
                    payment_status = 'PARTIAL',
                    total_paid_cents = $2,
                    remaining_balance_cents = $3,
                    installment_status = 'IN_PROGRESS'
              WHERE id = $1`,
            [order.id, newPaidCents, newBalanceCents]
          )

          const { rows: evNameRows } = await client.query(
            `SELECT e.name
               FROM order_items oi
               JOIN ticket_types tt ON tt.id = oi.ticket_type_id
               JOIN events e ON e.id = tt.event_id
              WHERE oi.order_id = $1
              LIMIT 1`,
            [order.id]
          )
          const eventName = evNameRows[0]?.name || 'Evento'

          await client.query('COMMIT')

          const { sendInstallmentReceiptEmail } = require('../services/emailService')
          const { sendInstallmentApprovedWhatsApp } = require('../services/whatsappService')
          if (order.buyer_email) {
            sendInstallmentReceiptEmail(
              order.buyer_email,
              order.buyer_name || 'Cliente',
              eventName,
              paidNowCents,
              newBalanceCents,
              'WOMPI',
              order.id
            ).catch(e => console.error('❌ INSTALLMENT EMAIL ERROR (Wompi)', e))
          }
          if (order.buyer_phone) {
            sendInstallmentApprovedWhatsApp({
              to: order.buyer_phone,
              buyerName: order.buyer_name || 'Cliente',
              eventName,
              orderId: order.id,
              amountPaidCents: paidNowCents,
              remainingBalanceCents: newBalanceCents
            }).catch(e => console.error('❌ INSTALLMENT WHATSAPP ERROR (Wompi)', e.message))
          }

          return res.status(200).json({
            ok: true,
            installment: true,
            remaining_balance_cents: newBalanceCents,
            createdTickets: 0,
            source: eventConfig?.is_active && eventConfig?.enable_wompi ? 'EVENT_CONFIG' : 'ENV'
          })
        }

        // Si completó el pago total con este abono: actualizar montos y continuar para generar tickets
        await client.query(
          `UPDATE orders
              SET total_paid_cents = $2,
                  remaining_balance_cents = 0,
                  installment_status = 'COMPLETED'
            WHERE id = $1`,
          [order.id, newPaidCents]
        )
      }

      // Marcar orden pagada
      await client.query(
        `
        UPDATE orders
        SET status = 'PAID',
            paid_at = NOW()
        WHERE id = $1
        `,
        [order.id]
      )

      // Leer items de la orden
      const { rows: items } = await client.query(
        `SELECT ticket_type_id, quantity FROM order_items WHERE order_id = $1`,
        [order.id]
      )

      let created = 0

      if (items.length) {
        // P1: Batch fetch todos los ticket_types de una sola consulta (0 consultas N+1)
        const typeIds = items.map(i => Number(i.ticket_type_id)).filter(Boolean)
        const { rows: typeRows } = await client.query(
          `SELECT id, event_id, entries_per_ticket FROM ticket_types WHERE id = ANY($1::int[])`,
          [typeIds]
        )
        const typeMap = new Map(typeRows.map(t => [Number(t.id), t]))

        for (const it of items) {
          const qty = Number(it.quantity || 0)
          if (qty <= 0) continue

          const type = typeMap.get(Number(it.ticket_type_id))
          if (!type) continue

          const allowedEntries = Number(type.entries_per_ticket || 1)
          for (let i = 0; i < qty; i++) {
          const tid = uuidv4()
          const exp = null
          const sig = signTicketPayload({ tid, eid: type.event_id, exp })

          const payloadObj = { t: 'TICKET', tid, eid: type.event_id, exp, sig }
          const qrPayload = JSON.stringify(payloadObj)

          const { rows: insertedRows } = await client.query(
            `
            INSERT INTO tickets
            (
              order_id,
              ticket_type_id,
              unique_code,
              qr_payload,
              status,
              allowed_entries,
              used_entries,
              holder_name,
              holder_email,
              holder_phone,
              holder_cc,
              created_by_user_id,
              owner_user_id
            )
            VALUES ($1,$2,$3,$4,'ACTIVE',$5,0,$6,$7,$8,$9,$10,$11)
            RETURNING id
            `,
            [
              order.id,
              type.id,
              tid,
              qrPayload,
              allowedEntries,
              order.buyer_name,
              order.buyer_email,
              order.buyer_phone,
              order.buyer_cc ? String(order.buyer_cc).substring(0, 20) : null,
              order.created_by_user_id || order.user_id || null,
              order.user_id || null
            ]
          )

          if (order.promo_code_id && insertedRows[0]?.id) {
            await createTicketBenefitClaims({
              client,
              ticketId: insertedRows[0].id,
              promoCodeId: order.promo_code_id
            })
          }

          created += 1
        }
      }
    }

      const { sendTicketsEmailForOrder } = require('../services/emailService')
      const { sendTicketsWhatsAppForOrder } = require('../services/whatsappService')

      await client.query('COMMIT')

      // Gatillos Automáticos: Correo y WhatsApp para Pago Wompi Aprobado
      sendTicketsEmailForOrder(order.id)
        .then(r => console.log('✅ EMAIL_RESULT (Wompi)', r))
        .catch(e => console.error('❌ EMAIL_ERROR (Wompi)', e))

      sendTicketsWhatsAppForOrder(order.id)
        .then(r => console.log('✅ WHATSAPP_RESULT (Wompi)', r))
        .catch(e => console.error('❌ WHATSAPP_ERROR (Wompi)', e.message))

      return res.status(200).json({
        ok: true,
        createdTickets: created,
        source: eventConfig?.is_active && eventConfig?.enable_wompi ? 'EVENT_CONFIG' : 'ENV'
      })
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      console.error('WEBHOOK_DB_ERROR', e)
      return res.status(500).json({ error: 'DB_ERROR', message: e.message })
    } finally {
      client.release()
    }
  } catch (e) {
    console.error('WEBHOOK_FATAL_ERROR')
    console.error(e)
    console.error(e?.stack)
    return res.status(500).json({
      error: 'WEBHOOK_ERROR',
      message: e.message
    })
  }
})

module.exports = router
