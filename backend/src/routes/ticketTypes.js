const express = require('express');
const router = express.Router();
const db = require('../db');
const auth = require('../middleware/auth');
const { checkEventAccess } = require('../services/eventAccessService');

function normalizeColombiaTimestamp(val) {
  if (!val) return null;
  const str = String(val).trim();
  if (!str) return null;
  if (/Z|[+-]\d{2}:?\d{2}$/i.test(str)) {
    return str;
  }
  return str.replace(' ', 'T') + '-05:00';
}

// GET /api/ticket-types?eventId=1
router.get('/', async (req, res) => {
  const { eventId } = req.query;

  try {
    let query = 'SELECT * FROM ticket_types';
    const params = [];

    if (eventId) {
      query += ' WHERE event_id = $1';
      params.push(eventId);
    }

    query += ' ORDER BY id ASC';

    const { rows } = await db.query(query, params);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

// POST /api/ticket-types (ADMIN)
router.post('/', auth(['ADMIN', 'STAFF']), async (req, res) => {
  const {
    event_id,
    name,
    price_cents,
    price_pesos,
    stock_total,
    entries_per_ticket,
    sales_start_at,
    sales_end_at,
    status,
    entry_deadline_time,
    lateness_surcharge_fee,
    requires_admin_approval_if_late,
    ticket_class,
    allow_installments,
    min_initial_abono_cents
  } = req.body;

  try {
    const access = await checkEventAccess(req.user, event_id, 'can_manage_ticket_types');
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }

    const entriesPerTicket = Number(entries_per_ticket ?? 1);

    if (!Number.isInteger(entriesPerTicket) || entriesPerTicket < 1) {
      return res.status(400).json({ error: 'entries_per_ticket inválido' });
    }

    const { rows } = await db.query(
      `INSERT INTO ticket_types (
        event_id,
        name,
        price_cents,
        price_pesos,
        stock_total,
        entries_per_ticket,
        sales_start_at,
        sales_end_at,
        status,
        entry_deadline_time,
        lateness_surcharge_fee,
        requires_admin_approval_if_late,
        ticket_class,
        allow_installments,
        min_initial_abono_cents
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
      RETURNING *`,
      [
        Number(event_id),
        name,
        Number(price_cents || 0),
        Number(price_pesos || 0),
        Number(stock_total || 0),
        entriesPerTicket,
        normalizeColombiaTimestamp(sales_start_at),
        normalizeColombiaTimestamp(sales_end_at),
        status || 'ACTIVE',
        entry_deadline_time || null,
        Number(lateness_surcharge_fee || 0),
        Boolean(requires_admin_approval_if_late),
        ticket_class || 'INDIVIDUAL',
        Boolean(allow_installments),
        Number(min_initial_abono_cents || 0)
      ]
    );

    res.status(201).json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

router.patch('/:id', auth(['ADMIN', 'STAFF']), async (req, res) => {
  const { id } = req.params;
  const {
    name,
    price_cents,
    price_pesos,
    stock_total,
    entries_per_ticket,
    sales_start_at,
    sales_end_at,
    status,
    entry_deadline_time,
    lateness_surcharge_fee,
    requires_admin_approval_if_late,
    ticket_class,
    allow_installments,
    min_initial_abono_cents
  } = req.body;

  try {
    const { rows: ttRows } = await db.query(
      `SELECT event_id FROM ticket_types WHERE id = $1 LIMIT 1`,
      [id]
    );
    if (!ttRows.length) return res.sendStatus(404);

    const access = await checkEventAccess(req.user, ttRows[0].event_id, 'can_manage_ticket_types');
    if (!access.ok) {
      return res.status(access.status).json({ error: access.error });
    }

    const entriesPerTicket = Number(entries_per_ticket ?? 1);

    if (!Number.isInteger(entriesPerTicket) || entriesPerTicket < 1) {
      return res.status(400).json({ error: 'entries_per_ticket inválido' });
    }

    const { rows } = await db.query(
      `UPDATE ticket_types
       SET
         name = $1,
         price_cents = $2,
         price_pesos = $3,
         stock_total = $4,
         entries_per_ticket = $5,
         sales_start_at = $6,
         sales_end_at = $7,
         status = $8,
         entry_deadline_time = $9,
         lateness_surcharge_fee = $10,
         requires_admin_approval_if_late = $11,
         ticket_class = $12,
         allow_installments = $13,
         min_initial_abono_cents = $14,
         updated_at = now()
       WHERE id = $15
       RETURNING *`,
      [
        name,
        Number(price_cents || 0),
        Number(price_pesos || 0),
        Number(stock_total || 0),
        entriesPerTicket,
        normalizeColombiaTimestamp(sales_start_at),
        normalizeColombiaTimestamp(sales_end_at),
        status || 'ACTIVE',
        entry_deadline_time || null,
        Number(lateness_surcharge_fee || 0),
        Boolean(requires_admin_approval_if_late),
        ticket_class || 'INDIVIDUAL',
        Boolean(allow_installments),
        Number(min_initial_abono_cents || 0),
        id
      ]
    );

    if (!rows.length) return res.sendStatus(404);

    res.json(rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'SERVER_ERROR' });
  }
});

module.exports = router;