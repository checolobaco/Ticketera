const express = require('express');
const router = express.Router();
const multer = require('multer');
const db = require('../db');
const auth = require('../middleware/auth');
const { checkEventAccess, getOrderEventId } = require('../services/eventAccessService');
const { approveOrderWithinTransaction, uploadReceiptToR2 } = require('./orders');
const { getEventWompiConfig, integritySig } = require('./checkout');
const { sendTicketsEmailForOrder, sendInstallmentReceiptEmail, sendAdminNotification, sendReceiptReceivedEmail } = require('../services/emailService');
const { sendTicketsWhatsAppForOrder, sendInstallmentApprovedWhatsApp, sendInstallmentReminderWhatsApp } = require('../services/whatsappService');

const uploadReceipt = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 6 * 1024 * 1024 }
});

// GET layout config and seats for an event
router.get('/events/:eventId/grid', async (req, res) => {
    try {
        const { eventId } = req.params;

        const layoutRes = await db.query(
            `SELECT * FROM event_layout_config WHERE event_id = $1`,
            [eventId]
        );

        const seatsRes = await db.query(
            `SELECT s.*, t.name as ticket_name, t.price_cents as ticket_price, t.min_initial_abono_cents, t.allow_installments
             FROM event_seats s
             JOIN ticket_types t ON s.ticket_type_id = t.id
             WHERE s.event_id = $1`,
            [eventId]
        );

        res.json({
            layout: layoutRes.rows[0] || null,
            seats: seatsRes.rows
        });
    } catch (err) {
        console.error('Error fetching grid:', err);
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

// POST layout config and generate/update seats
router.post('/events/:eventId/grid', auth(['ADMIN', 'STAFF']), async (req, res) => {
    try {
        const { eventId } = req.params;
        const access = await checkEventAccess(req.user, eventId);
        if (!access.ok) return res.status(access.status).json({ error: access.error });

        const { grid_rows, grid_cols, stage_config, seats } = req.body;

        await db.query('BEGIN');

        // Upsert layout config
        await db.query(
            `INSERT INTO event_layout_config (event_id, grid_rows, grid_cols, stage_config)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (event_id) DO UPDATE 
             SET grid_rows = EXCLUDED.grid_rows, grid_cols = EXCLUDED.grid_cols, stage_config = EXCLUDED.stage_config`,
            [eventId, grid_rows, grid_cols, stage_config]
        );

        // For simplicity: clear existing available seats that aren't sold/reserved? 
        // Actually, let's just do upsert by ID or code. But to be safe, if frontend sends full list:
        for (const seat of seats) {
            if (seat.id) {
                await db.query(
                    `UPDATE event_seats 
                     SET grid_row = $1, grid_col = $2, capacity = $3, price_cents = $4, code = $5, status = $6
                     WHERE id = $7`,
                    [seat.grid_row, seat.grid_col, seat.capacity, seat.price_cents, seat.code, seat.status || 'AVAILABLE', seat.id]
                );
            } else {
                await db.query(
                    `INSERT INTO event_seats (event_id, ticket_type_id, code, capacity, grid_row, grid_col, price_cents, status)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                    [eventId, seat.ticket_type_id, seat.code, seat.capacity, seat.grid_row, seat.grid_col, seat.price_cents, 'AVAILABLE']
                );
            }
        }

        await db.query('COMMIT');
        res.json({ success: true });
    } catch (err) {
        await db.query('ROLLBACK');
        console.error('Error saving grid:', err);
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

// Manual release of a palco (cancel order and free the seat)
router.post('/orders/:orderId/release', auth(['ADMIN', 'STAFF']), async (req, res) => {
    try {
        const { orderId } = req.params;
        const orderEventId = await getOrderEventId(orderId);
        if (!orderEventId) {
            return res.status(404).json({ error: 'ORDER_NOT_FOUND' });
        }
        const access = await checkEventAccess(req.user, orderEventId);
        if (!access.ok) return res.status(access.status).json({ error: access.error });

        await db.query('BEGIN');

        const orderRes = await db.query('SELECT seat_id, status FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
        if (orderRes.rows.length === 0) {
            await db.query('ROLLBACK');
            return res.status(404).json({ error: 'ORDER_NOT_FOUND' });
        }

        const order = orderRes.rows[0];
        if (order.seat_id) {
            await db.query("UPDATE event_seats SET status = 'AVAILABLE' WHERE id = $1", [order.seat_id]);
        }

        await db.query(
            "UPDATE orders SET installment_status = 'CANCELLED_RELEASED', status = 'CANCELLED' WHERE id = $1",
            [orderId]
        );

        await db.query('COMMIT');
        res.json({ success: true });
    } catch (err) {
        await db.query('ROLLBACK');
        console.error('Error releasing palco:', err);
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

// Add a new installment payment to an order (Taquilla / Admin)
router.post('/orders/:orderId/installments', auth(['ADMIN', 'STAFF', 'TAQUILLA_STAFF']), async (req, res) => {
    try {
        const orderId = Number(String(req.params.orderId || '').trim());
        if (!Number.isInteger(orderId) || orderId <= 0) {
            return res.status(400).json({ error: 'INVALID_ORDER_ID' });
        }

        const orderEventId = await getOrderEventId(orderId);
        if (!orderEventId) {
            return res.status(404).json({ error: 'ORDER_NOT_FOUND' });
        }
        const access = await checkEventAccess(
            req.user,
            orderEventId,
            req.user.role === 'TAQUILLA_STAFF' ? 'can_access_taquilla' : null
        );
        if (!access.ok) return res.status(access.status).json({ error: access.error });

        const { amount_cents, payment_method } = req.body;
        const amountCentsNum = Math.round(Number(amount_cents || 0));
        if (!Number.isFinite(amountCentsNum) || amountCentsNum <= 0) {
            return res.status(400).json({ error: 'INVALID_AMOUNT' });
        }
        
        let newStatusGlobal = null;
        let finalBalanceCents = 0;
        let orderInfo = null;

        await db.withTransaction(async (client) => {
            const orderRes = await client.query(
                `SELECT o.*,
                        COALESCE(
                          (SELECT e.name
                             FROM order_items oi
                             JOIN ticket_types tt ON tt.id = oi.ticket_type_id
                             JOIN events e ON e.id = tt.event_id
                            WHERE oi.order_id = o.id
                            LIMIT 1),
                          (SELECT e.name
                             FROM event_seats es
                             JOIN events e ON e.id = es.event_id
                            WHERE es.id = o.seat_id
                            LIMIT 1),
                          'Evento'
                        ) AS event_name
                   FROM orders o
                  WHERE o.id = $1
                  FOR UPDATE`,
                [orderId]
            );
            if (orderRes.rows.length === 0) {
                throw new Error('ORDER_NOT_FOUND');
            }
            
            const order = orderRes.rows[0];
            orderInfo = order;

            // Insert installment
            await client.query(
                `INSERT INTO order_installments (order_id, amount_cents, payment_method, created_by_user_id, status)
                 VALUES ($1, $2, $3, $4, $5)`,
                [orderId, amountCentsNum, payment_method || 'EFECTIVO_TAQUILLA', req.user.id, 'APPROVED']
            );

            const currentPaid = Number(order.total_paid_cents || 0);
            const currentRemaining = order.remaining_balance_cents != null && Number(order.remaining_balance_cents) > 0
                ? Number(order.remaining_balance_cents)
                : Math.max(0, Number(order.total_cents || 0) - currentPaid);

            const newPaidCents = currentPaid + amountCentsNum;
            const newBalanceCents = Math.max(0, currentRemaining - amountCentsNum);
            const newStatus = newBalanceCents <= 0 ? 'COMPLETED' : 'IN_PROGRESS';
            
            newStatusGlobal = newStatus;
            finalBalanceCents = newBalanceCents;

            await client.query(
                `UPDATE orders 
                 SET total_paid_cents = $1,
                     remaining_balance_cents = $2,
                     installment_status = $3::varchar,
                     is_installment_payment = true,
                     status = CASE WHEN $3::text = 'IN_PROGRESS' THEN 'WAITING_PAYMENT' ELSE status END,
                     payment_status = CASE WHEN $3::text = 'IN_PROGRESS' THEN 'PARTIAL' ELSE payment_status END
                 WHERE id = $4`,
                [newPaidCents, newBalanceCents, newStatus, orderId]
            );

            if (newStatus === 'COMPLETED') {
                await client.query(`UPDATE orders SET status = 'PENDING_APPROVAL' WHERE id = $1`, [orderId]);
                await approveOrderWithinTransaction({ client, orderId, approvedByUserId: req.user.id });
            }
            
            // Email receipt
            if (order.buyer_email) {
                sendInstallmentReceiptEmail(
                    order.buyer_email,
                    order.buyer_name || 'Cliente',
                    order.event_name,
                    amountCentsNum,
                    newBalanceCents,
                    payment_method || 'EFECTIVO_TAQUILLA',
                    orderId
                ).catch(e => console.error('Error sending installment email', e));
            }
        });
        
        if (newStatusGlobal === 'COMPLETED') {
            sendTicketsEmailForOrder(orderId).catch(e => console.error('Error sending final tickets', e));
            sendTicketsWhatsAppForOrder(orderId).catch(e => console.error('Error sending final tickets WA', e.message));
        } else if (orderInfo?.buyer_phone) {
            sendInstallmentApprovedWhatsApp({
                to: orderInfo.buyer_phone,
                buyerName: orderInfo.buyer_name || 'Cliente',
                eventName: orderInfo.event_name || 'Evento',
                orderId,
                amountPaidCents: amountCentsNum,
                remainingBalanceCents: finalBalanceCents
            }).catch(e => console.error('Error sending installment WA', e.message));
        }

        res.json({ success: true, remaining_balance_cents: finalBalanceCents, status: newStatusGlobal });
    } catch (err) {
        console.error('Error adding installment:', err);
        res.status(err.message === 'ORDER_NOT_FOUND' ? 404 : 500).json({ error: err.message || 'SERVER_ERROR' });
    }
});

// Enviar recordatorio de saldo pendiente por plantilla de WhatsApp
router.post('/orders/:orderId/send-reminder', auth(['ADMIN', 'STAFF']), async (req, res) => {
    try {
        const orderId = Number(String(req.params.orderId || '').trim());
        if (!Number.isInteger(orderId) || orderId <= 0) {
            return res.status(400).json({ error: 'INVALID_ORDER_ID' });
        }

        const orderEventId = await getOrderEventId(orderId);
        if (!orderEventId) {
            return res.status(404).json({ error: 'ORDER_NOT_FOUND' });
        }
        const access = await checkEventAccess(req.user, orderEventId);
        if (!access.ok) return res.status(access.status).json({ error: access.error });

        const { rows } = await db.query(
            `SELECT o.id, o.buyer_name, o.buyer_phone, o.total_paid_cents, o.remaining_balance_cents,
                    COALESCE(
                      (SELECT e.name
                         FROM order_items oi
                         JOIN ticket_types tt ON tt.id = oi.ticket_type_id
                         JOIN events e ON e.id = tt.event_id
                        WHERE oi.order_id = o.id
                        LIMIT 1),
                      (SELECT e.name
                         FROM event_seats es
                         JOIN events e ON e.id = es.event_id
                        WHERE es.id = o.seat_id
                        LIMIT 1),
                      'Evento'
                    ) AS event_name
               FROM orders o
              WHERE o.id = $1
              LIMIT 1`,
            [orderId]
        );

        if (!rows.length) return res.status(404).json({ error: 'ORDER_NOT_FOUND' });
        const order = rows[0];

        if (!order.buyer_phone) {
            return res.status(400).json({ error: 'El comprador no tiene teléfono registrado.' });
        }
        if (Number(order.remaining_balance_cents || 0) <= 0) {
            return res.status(400).json({ error: 'Esta orden no tiene saldo pendiente.' });
        }

        await sendInstallmentReminderWhatsApp({
            to: order.buyer_phone,
            buyerName: order.buyer_name || 'Cliente',
            eventName: order.event_name || 'Evento',
            orderId: order.id,
            totalPaidCents: order.total_paid_cents,
            remainingBalanceCents: order.remaining_balance_cents
        });

        res.json({ ok: true });
    } catch (err) {
        console.error('Error sending installment reminder:', err);
        res.status(500).json({ error: err?.response?.data?.error?.message || err.message || 'SERVER_ERROR' });
    }
});

// ============================================================================
// PANEL DEL CLIENTE: MIS ABONOS Y SALDOS PENDIENTES
// ============================================================================

router.get('/my-installments', auth(['CLIENT', 'ADMIN', 'STAFF']), async (req, res) => {
    try {
        const userId = req.user.id;
        const { rows: orders } = await db.query(
            `SELECT o.id, o.status, o.payment_status, o.total_cents, o.total_pesos,
                    o.total_paid_cents, o.remaining_balance_cents, o.installment_status,
                    o.payment_amount_cents, o.payment_reference, o.created_at,
                    COALESCE(
                      (SELECT tt.event_id FROM order_items oi JOIN ticket_types tt ON tt.id = oi.ticket_type_id WHERE oi.order_id = o.id LIMIT 1),
                      (SELECT es.event_id FROM event_seats es WHERE es.id = o.seat_id LIMIT 1)
                    ) AS event_id,
                    COALESCE(
                      (SELECT e.name FROM order_items oi JOIN ticket_types tt ON tt.id = oi.ticket_type_id JOIN events e ON e.id = tt.event_id WHERE oi.order_id = o.id LIMIT 1),
                      (SELECT e.name FROM event_seats es JOIN events e ON e.id = es.event_id WHERE es.id = o.seat_id LIMIT 1),
                      'Evento'
                    ) AS event_name,
                    (SELECT string_agg(tt.name || ' (x' || oi.quantity || ')', ', ')
                       FROM order_items oi
                       JOIN ticket_types tt ON tt.id = oi.ticket_type_id
                      WHERE oi.order_id = o.id) AS ticket_details
               FROM orders o
              WHERE o.user_id = $1
                AND o.is_installment_payment = true
                AND o.status <> 'CANCELLED'
              ORDER BY o.created_at DESC`,
            [userId]
        );

        const orderIds = orders.map(o => o.id);
        let installmentsByOrder = new Map();
        if (orderIds.length) {
            const { rows: instRows } = await db.query(
                `SELECT id, order_id, amount_cents, payment_method, status, created_at
                   FROM order_installments
                  WHERE order_id = ANY($1::int[])
                  ORDER BY created_at DESC`,
                [orderIds]
            );
            for (const row of instRows) {
                if (!installmentsByOrder.has(row.order_id)) installmentsByOrder.set(row.order_id, []);
                installmentsByOrder.get(row.order_id).push(row);
            }
        }

        const eventIds = [...new Set(orders.map(o => Number(o.event_id)).filter(Boolean))];
        let configByEvent = new Map();
        if (eventIds.length) {
            const { rows: cfgRows } = await db.query(
                `SELECT event_id, enable_wompi, enable_receipt, is_active, bank_account, bank_account_2, note
                   FROM event_payment_config
                  WHERE event_id = ANY($1::int[])`,
                [eventIds]
            );
            for (const cfg of cfgRows) {
                configByEvent.set(Number(cfg.event_id), cfg);
            }
        }

        const result = orders.map(o => {
            const cfg = configByEvent.get(Number(o.event_id)) || {};
            return {
                ...o,
                installments: installmentsByOrder.get(o.id) || [],
                payment_config: {
                    enable_wompi: cfg.enable_wompi ?? true,
                    enable_receipt: Boolean(cfg.enable_receipt),
                    is_active: cfg.is_active ?? true,
                    bank_account: cfg.bank_account || '',
                    bank_account_2: cfg.bank_account_2 || '',
                    note: cfg.note || ''
                }
            };
        });

        res.json(result);
    } catch (err) {
        console.error('Error fetching my installments:', err);
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.post('/my-installments/:orderId/wompi', auth(['CLIENT', 'ADMIN', 'STAFF']), async (req, res) => {
    try {
        const orderId = Number(req.params.orderId);
        const { amountPesos, amountCents } = req.body;
        const chargeCents = amountCents != null ? Math.round(Number(amountCents)) : Math.round(Number(amountPesos || 0) * 100);

        if (!Number.isFinite(chargeCents) || chargeCents <= 0) {
            return res.status(400).json({ error: 'INVALID_ABONO_AMOUNT' });
        }

        const { rows } = await db.query(
            `SELECT o.id, o.user_id, o.status, o.total_cents, o.total_paid_cents, o.remaining_balance_cents, o.is_installment_payment
               FROM orders o
              WHERE o.id = $1
              LIMIT 1`,
            [orderId]
        );
        if (!rows.length) return res.status(404).json({ error: 'ORDER_NOT_FOUND' });
        const order = rows[0];

        if (req.user.role !== 'ADMIN' && Number(order.user_id) !== Number(req.user.id)) {
            return res.status(403).json({ error: 'FORBIDDEN' });
        }

        const remaining = Number(order.remaining_balance_cents || 0);
        if (remaining <= 0 || order.status === 'PAID') {
            return res.status(400).json({ error: 'ORDER_ALREADY_PAID' });
        }
        if (chargeCents > remaining) {
            return res.status(400).json({ error: 'AMOUNT_EXCEEDS_BALANCE' });
        }

        const eventId = await getOrderEventId(orderId);
        const eventConfig = await getEventWompiConfig(eventId);

        const publicKey =
            eventConfig?.is_active && eventConfig?.enable_wompi && eventConfig?.wompi_public_key
                ? eventConfig.wompi_public_key
                : process.env.WOMPI_PUBLIC_KEY;

        const secret =
            eventConfig?.is_active && eventConfig?.enable_wompi && eventConfig?.wompi_integrity_secret
                ? eventConfig.wompi_integrity_secret
                : process.env.WOMPI_INTEGRITY_SECRET;

        const redirectUrl = process.env.WOMPI_REDIRECT_URL;
        if (!publicKey || !secret || !redirectUrl) {
            return res.status(500).json({ error: 'WOMPI_CONFIG_MISSING' });
        }

        const reference = `CT-ABONO-${orderId}-${Date.now()}`;
        const currency = 'COP';

        await db.query(
            `UPDATE orders
                SET payment_reference = $2,
                    payment_amount_cents = $3,
                    payment_provider = 'WOMPI'
              WHERE id = $1`,
            [orderId, reference, chargeCents]
        );

        const signature = integritySig({
            reference,
            amountInCents: chargeCents,
            currency,
            secret
        });

        res.json({
            orderId,
            checkout: {
                publicKey,
                currency,
                amountInCents: chargeCents,
                reference,
                signature,
                redirectUrl
            }
        });
    } catch (err) {
        console.error('Error starting installment Wompi payment:', err);
        res.status(500).json({ error: err.message || 'SERVER_ERROR' });
    }
});

router.post('/my-installments/:orderId/receipt', auth(['CLIENT', 'ADMIN', 'STAFF']), uploadReceipt.single('receipt'), async (req, res) => {
    const orderId = Number(req.params.orderId);
    if (!req.file) return res.status(400).json({ error: 'Falta archivo receipt' });

    const rawPesos = req.body?.amountPesos;
    const rawCents = req.body?.amountCents;
    const abonoCents = rawCents != null && rawCents !== ''
        ? Math.round(Number(rawCents))
        : Math.round(Number(rawPesos || 0) * 100);

    if (!Number.isFinite(abonoCents) || abonoCents <= 0) {
        return res.status(400).json({ error: 'INVALID_ABONO_AMOUNT' });
    }

    try {
        const result = await db.withTransaction(async (client) => {
            const { rows: [order] } = await client.query(
                `SELECT id, user_id, status, remaining_balance_cents, buyer_email, buyer_name
                   FROM orders
                  WHERE id = $1
                  FOR UPDATE`,
                [orderId]
            );
            if (!order) throw new Error('ORDER_NOT_FOUND');
            if (req.user.role !== 'ADMIN' && Number(order.user_id) !== Number(req.user.id)) {
                const err = new Error('FORBIDDEN');
                err.httpStatus = 403;
                throw err;
            }
            if (order.status === 'PENDING_APPROVAL') {
                const err = new Error('Tienes un comprobante pendiente de aprobación para esta orden.');
                err.httpStatus = 400;
                throw err;
            }
            const remaining = Number(order.remaining_balance_cents || 0);
            if (remaining <= 0 || order.status === 'PAID') {
                const err = new Error('Esta orden ya fue pagada en su totalidad.');
                err.httpStatus = 400;
                throw err;
            }
            if (abonoCents > remaining) {
                const err = new Error('El monto del abono supera el saldo pendiente.');
                err.httpStatus = 400;
                throw err;
            }

            const { url: receiptUrl } = await uploadReceiptToR2({ client, orderId, file: req.file });

            await client.query(
                `UPDATE orders
                    SET payment_receipt_url = $2,
                        payment_amount_cents = $3,
                        payment_provider = 'COMPROBANTE',
                        status = 'PENDING_APPROVAL'
                  WHERE id = $1`,
                [orderId, receiptUrl, abonoCents]
            );

            const { rows: admins } = await client.query(
                `SELECT DISTINCT epc.email_adm
                   FROM order_items oi
                   JOIN ticket_types tt ON tt.id = oi.ticket_type_id
                   JOIN event_payment_config epc ON epc.event_id = tt.event_id
                  WHERE oi.order_id = $1
                    AND epc.email_adm IS NOT NULL
                    AND epc.email_adm <> ''`,
                [orderId]
            );

            return {
                receiptUrl,
                adminEmails: admins.map(r => r.email_adm),
                buyerEmail: order.buyer_email,
                buyerName: order.buyer_name
            };
        });

        try {
            await sendAdminNotification({
                adminEmails: result.adminEmails,
                orderId,
                receiptUrl: result.receiptUrl
            });
            if (result.buyerEmail) {
                await sendReceiptReceivedEmail({
                    orderId,
                    buyerEmail: result.buyerEmail,
                    buyerName: result.buyerName
                });
            }
        } catch (emailErr) {
            console.error('Error sending installment receipt notification:', emailErr.message);
        }

        res.json({ ok: true, receiptUrl: result.receiptUrl });
    } catch (err) {
        console.error('Error uploading installment receipt:', err);
        res.status(err.httpStatus || (err.message === 'ORDER_NOT_FOUND' ? 404 : 500)).json({ error: err.message || 'SERVER_ERROR' });
    }
});

module.exports = router;
