const express = require('express');
const router = express.Router();
const db = require('../db');
const auth = require('../middleware/auth');

async function canViewEventReports(req, eventId) {
  const user = req.user;

  if (!user) return false;
  if (user.role === 'ADMIN') return true;

  const ownerCheck = await db.query(
    `
    SELECT id
    FROM events
    WHERE id = $1
      AND created_by_user_id = $2
    LIMIT 1
    `,
    [eventId, user.id]
  );

  if (ownerCheck.rows.length) return true;

  const staffCheck = await db.query(
    `
    SELECT 1
    FROM event_staff
    WHERE event_id = $1
      AND user_id = $2
    LIMIT 1
    `,
    [eventId, user.id]
  );

  return staffCheck.rows.length > 0;
}

router.get(
  '/events/:eventId/sales-by-ticket-type',
  auth(['ADMIN', 'STAFF']),
  async (req, res) => {
    try {
      const eventId = Number(req.params.eventId);
      if (!eventId) {
        return res.status(400).json({ message: 'eventId inválido' });
      }

      const allowed = await canViewEventReports(req, eventId);
      if (!allowed) {
        return res.status(403).json({ message: 'No autorizado' });
      }

      const result = await db.query(
        `
        SELECT
          event_id,
          ticket_type_id,
          ticket_name,
          status,
          stock_total,
          price_pesos,
          sales_start_at,
          sales_end_at,
          cantidad_vendida,
          stock_restante,
          recaudado_por_tipo
        FROM view_report_sales_by_ticket_type
        WHERE event_id = $1
        ORDER BY ticket_name ASC
        `,
        [eventId]
      );

      res.json(result.rows);
    } catch (error) {
      console.error('GET /reports/events/:eventId/sales-by-ticket-type', error);
      res.status(500).json({ message: 'Error interno del servidor' });
    }
  }
);

router.get(
  '/events/:eventId/sales-funnel',
  auth(['ADMIN', 'STAFF']),
  async (req, res) => {
    try {
      const eventId = Number(req.params.eventId);
      if (!eventId) {
        return res.status(400).json({ message: 'eventId inválido' });
      }

      const allowed = await canViewEventReports(req, eventId);
      if (!allowed) {
        return res.status(403).json({ message: 'No autorizado' });
      }

      const result = await db.query(
        `
        SELECT
          event_id,
          order_status,
          total_orders
        FROM view_report_sales_funnel
        WHERE event_id = $1
        ORDER BY order_status ASC
        `,
        [eventId]
      );

      res.json(result.rows);
    } catch (error) {
      console.error('GET /reports/events/:eventId/sales-funnel', error);
      res.status(500).json({ message: 'Error interno del servidor' });
    }
  }
);

router.get(
  '/events/:eventId/ticket-status-balance',
  auth(['ADMIN', 'STAFF']),
  async (req, res) => {
    try {
      const eventId = Number(req.params.eventId);
      if (!eventId) {
        return res.status(400).json({ message: 'eventId inválido' });
      }

      const allowed = await canViewEventReports(req, eventId);
      if (!allowed) {
        return res.status(403).json({ message: 'No autorizado' });
      }

      const result = await db.query(
        `
        SELECT
          event_id,
          ticket_status,
          SUM(total_count)::int AS total_count
        FROM view_report_ticket_status_balance
        WHERE event_id = $1
        GROUP BY event_id, ticket_status
        ORDER BY ticket_status ASC
        `,
        [eventId]
      );

      res.json(result.rows);
    } catch (error) {
      console.error('GET /reports/events/:eventId/ticket-status-balance', error);
      res.status(500).json({ message: 'Error interno del servidor' });
    }
  }
);

// ── P2: Caché en memoria de 30s para resúmenes de reportes pesados ─────────
const summaryCache = new Map();
const CACHE_TTL_MS = 30 * 1000; // 30 segundos

function getCachedSummary(eventId) {
  const item = summaryCache.get(eventId);
  if (!item) return null;
  if (Date.now() - item.timestamp > CACHE_TTL_MS) {
    summaryCache.delete(eventId);
    return null;
  }
  return item.data;
}

function setCachedSummary(eventId, data) {
  summaryCache.set(eventId, {
    timestamp: Date.now(),
    data
  });
}
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  '/events/:eventId/summary',
  auth(['ADMIN', 'STAFF']),
  async (req, res) => {
    try {
      const eventId = Number(req.params.eventId);
      if (!eventId) {
        return res.status(400).json({ message: 'eventId inválido' });
      }

      const allowed = await canViewEventReports(req, eventId);
      if (!allowed) {
        return res.status(403).json({ message: 'No autorizado' });
      }

      // P2: Retornar respuesta en caché si existe y no ha expirado
      const cachedData = getCachedSummary(eventId);
      if (cachedData) {
        return res.json(cachedData);
      }

      const [salesByType, funnel, balance, promoSummary, promoUsage, benefitUsage, lateSummaryRes, lateListRes, entriesByTypeRes] = await Promise.all([
        db.query(
          `
          SELECT *
          FROM view_report_sales_by_ticket_type
          WHERE event_id = $1
          `,
          [eventId]
        ),
        db.query(
          `
          SELECT *
          FROM view_report_sales_funnel
          WHERE event_id = $1
          `,
          [eventId]
        ),
        db.query(
          `
          SELECT
            event_id,
            ticket_status,
            SUM(total_count)::int AS total_count
          FROM view_report_ticket_status_balance
          WHERE event_id = $1
          GROUP BY event_id, ticket_status
          ORDER BY ticket_status ASC
          `,
          [eventId]
        ),
        db.query(
          `
          WITH event_orders AS (
            SELECT DISTINCT
              o.id,
              o.status,
              o.promo_code_id,
              o.promo_code,
              COALESCE(o.promo_discount_cents, 0) AS promo_discount_cents
            FROM orders o
            JOIN order_items oi ON oi.order_id = o.id
            JOIN ticket_types tt ON tt.id = oi.ticket_type_id
            WHERE tt.event_id = $1
          ),
          event_tickets AS (
            SELECT
              t.id,
              o.promo_code_id
            FROM tickets t
            JOIN orders o ON o.id = t.order_id
            JOIN ticket_types tt ON tt.id = t.ticket_type_id
            WHERE tt.event_id = $1
          ),
          benefit_claims AS (
            SELECT
              bc.id,
              bc.ticket_id,
              bc.total_quantity,
              bc.redeemed_quantity
            FROM ticket_benefit_claims bc
            JOIN event_tickets et ON et.id = bc.ticket_id
          )
          SELECT
            (SELECT COUNT(*) FROM event_orders WHERE promo_code_id IS NOT NULL) AS promo_orders_count,
            (SELECT COUNT(DISTINCT promo_code_id) FROM event_orders WHERE promo_code_id IS NOT NULL) AS promo_codes_used_count,
            (SELECT COALESCE(SUM(promo_discount_cents), 0) FROM event_orders WHERE promo_code_id IS NOT NULL) AS promo_discount_cents_total,
            (SELECT COUNT(DISTINCT ticket_id) FROM benefit_claims) AS benefit_tickets_count,
            (SELECT COUNT(*) FROM benefit_claims) AS benefit_claims_count,
            (SELECT COALESCE(SUM(total_quantity), 0) FROM benefit_claims) AS benefit_units_total,
            (SELECT COALESCE(SUM(redeemed_quantity), 0) FROM benefit_claims) AS benefit_units_redeemed,
            (SELECT COALESCE(SUM(GREATEST(0, total_quantity - redeemed_quantity)), 0) FROM benefit_claims) AS benefit_units_pending
          `,
          [eventId]
        ),
        db.query(
          `
          WITH event_orders AS (
            SELECT DISTINCT
              o.id,
              o.status,
              o.promo_code_id,
              o.promo_code,
              COALESCE(o.promo_discount_cents, 0) AS promo_discount_cents
            FROM orders o
            JOIN order_items oi ON oi.order_id = o.id
            JOIN ticket_types tt ON tt.id = oi.ticket_type_id
            WHERE tt.event_id = $1
              AND o.promo_code_id IS NOT NULL
          ),
          ticket_benefit_totals AS (
            SELECT
              o.promo_code_id,
              COUNT(DISTINCT t.id) AS benefit_tickets_count,
              COALESCE(SUM(bc.total_quantity), 0) AS benefit_units_total,
              COALESCE(SUM(bc.redeemed_quantity), 0) AS benefit_units_redeemed
            FROM tickets t
            JOIN orders o ON o.id = t.order_id
            JOIN ticket_types tt ON tt.id = t.ticket_type_id
            LEFT JOIN ticket_benefit_claims bc ON bc.ticket_id = t.id
            WHERE tt.event_id = $1
              AND o.promo_code_id IS NOT NULL
            GROUP BY o.promo_code_id
          )
          SELECT
            epc.id AS promo_code_id,
            epc.code,
            epc.discount_type,
            epc.discount_value,
            epc.discount_cents,
            epc.max_discount_cents,
            epc.used_count,
            COUNT(DISTINCT eo.id) AS orders_count,
            COUNT(DISTINCT eo.id) FILTER (WHERE eo.status = 'PAID') AS paid_orders_count,
            COUNT(DISTINCT eo.id) FILTER (WHERE eo.status = 'PENDING_APPROVAL') AS pending_approval_orders_count,
            COUNT(DISTINCT eo.id) FILTER (WHERE eo.status = 'PENDING') AS pending_orders_count,
            COUNT(DISTINCT eo.id) FILTER (WHERE eo.status = 'CANCELLED') AS cancelled_orders_count,
            COALESCE(SUM(eo.promo_discount_cents), 0) AS total_discount_cents,
            COALESCE(tbt.benefit_tickets_count, 0) AS benefit_tickets_count,
            COALESCE(tbt.benefit_units_total, 0) AS benefit_units_total,
            COALESCE(tbt.benefit_units_redeemed, 0) AS benefit_units_redeemed,
            GREATEST(0, COALESCE(tbt.benefit_units_total, 0) - COALESCE(tbt.benefit_units_redeemed, 0)) AS benefit_units_pending
          FROM event_promo_codes epc
          LEFT JOIN event_orders eo ON eo.promo_code_id = epc.id
          LEFT JOIN ticket_benefit_totals tbt ON tbt.promo_code_id = epc.id
          WHERE epc.event_id = $1
          GROUP BY
            epc.id,
            epc.code,
            epc.discount_type,
            epc.discount_value,
            epc.discount_cents,
            epc.max_discount_cents,
            epc.used_count,
            tbt.benefit_tickets_count,
            tbt.benefit_units_total,
            tbt.benefit_units_redeemed
          ORDER BY COUNT(DISTINCT eo.id) DESC, epc.code ASC
          `,
          [eventId]
        ),
        db.query(
          `
          WITH event_tickets AS (
            SELECT
              t.id,
              o.promo_code_id
            FROM tickets t
            JOIN orders o ON o.id = t.order_id
            JOIN ticket_types tt ON tt.id = t.ticket_type_id
            WHERE tt.event_id = $1
          )
          SELECT
            epc.id AS promo_code_id,
            epc.code AS promo_code,
            pcb.id AS benefit_id,
            pcb.benefit_name,
            pcb.benefit_description,
            pcb.quantity_per_ticket,
            pcb.active,
            COUNT(DISTINCT t.id) AS tickets_with_benefit,
            COALESCE(SUM(tbc.total_quantity), 0) AS total_units,
            COALESCE(SUM(tbc.redeemed_quantity), 0) AS redeemed_units,
            GREATEST(
              0,
              COALESCE(SUM(tbc.total_quantity), 0) - COALESCE(SUM(tbc.redeemed_quantity), 0)
            ) AS pending_units
          FROM event_promo_codes epc
          JOIN promo_code_benefits pcb
            ON pcb.promo_code_id = epc.id
          LEFT JOIN event_tickets t
            ON t.promo_code_id = epc.id
          LEFT JOIN ticket_benefit_claims tbc
            ON tbc.ticket_id = t.id
           AND tbc.promo_code_benefit_id = pcb.id
          WHERE epc.event_id = $1
          GROUP BY
            epc.id,
            epc.code,
            pcb.id,
            pcb.benefit_name,
            pcb.benefit_description,
            pcb.quantity_per_ticket,
            pcb.active
          ORDER BY epc.code ASC, pcb.benefit_name ASC
          `,
          [eventId]
        ),
        // ── Reporte de Ingresos Extemporáneos y Multas ──
        db.query(
          `
          SELECT
            COUNT(t.id) FILTER (WHERE COALESCE(t.late_entry_surcharge_paid, 0) > 0 OR t.late_entry_notes IS NOT NULL) AS late_entries_count,
            COUNT(t.id) FILTER (WHERE COALESCE(t.late_entry_surcharge_paid, 0) > 0) AS late_entries_with_fee_count,
            COUNT(t.id) FILTER (WHERE t.late_entry_notes IS NOT NULL AND COALESCE(t.late_entry_surcharge_paid, 0) = 0) AS late_entries_admin_override_count,
            COALESCE(SUM(t.late_entry_surcharge_paid), 0) AS late_surcharges_total
          FROM tickets t
          JOIN ticket_types tt ON tt.id = t.ticket_type_id
          WHERE tt.event_id = $1
          `,
          [eventId]
        ),
        db.query(
          `
          SELECT
            t.id AS ticket_id,
            t.unique_code,
            t.holder_name,
            t.holder_email,
            tt.name AS ticket_type_name,
            tt.entry_deadline_time,
            t.used_at,
            t.late_entry_surcharge_paid,
            t.late_entry_notes,
            u.name AS approved_by_name
          FROM tickets t
          JOIN ticket_types tt ON tt.id = t.ticket_type_id
          LEFT JOIN users u ON u.id = t.late_entry_approved_by
          WHERE tt.event_id = $1
            AND (COALESCE(t.late_entry_surcharge_paid, 0) > 0 OR t.late_entry_notes IS NOT NULL)
          ORDER BY t.used_at DESC
          LIMIT 50
          `,
          [eventId]
        ),
        // ── Reporte de Ingresos por Tipo de Ticket (Asistencia) ──
        db.query(
          `
          SELECT 
            tt.id AS ticket_type_id,
            tt.name AS ticket_name,
            tt.price_pesos,
            COUNT(t.id) FILTER (WHERE t.used_at IS NOT NULL OR t.status = 'USED' OR t.used_entries > 0) AS cantidad_ingresada,
            COUNT(t.id) FILTER (WHERE (t.used_at IS NULL AND t.status != 'USED' AND COALESCE(t.used_entries, 0) = 0) AND t.status != 'CANCELLED') AS cantidad_no_ingresada,
            COUNT(t.id) FILTER (WHERE t.status != 'CANCELLED') AS total_tickets,
            (COUNT(t.id) FILTER (WHERE t.used_at IS NOT NULL OR t.status = 'USED' OR t.used_entries > 0) * tt.price_pesos) AS total_valor_ingresado
          FROM ticket_types tt
          LEFT JOIN tickets t ON t.ticket_type_id = tt.id
          WHERE tt.event_id = $1
          GROUP BY tt.id, tt.name, tt.price_pesos
          ORDER BY tt.id ASC
          `,
          [eventId]
        )
      ]);

      const totalTicketsSold = salesByType.rows.reduce(
        (acc, row) => acc + Number(row.cantidad_vendida || 0),
        0
      );

      const totalCollected = salesByType.rows.reduce(
        (acc, row) => acc + Number(row.recaudado_por_tipo || 0),
        0
      );

      const totalAvailableStock = salesByType.rows.reduce(
        (acc, row) => acc + Number(row.stock_total || 0),
        0
      );

      const totalRemainingStock = salesByType.rows.reduce(
        (acc, row) => acc + Number(row.stock_restante || 0),
        0
      );

      const promoSummaryRow = promoSummary.rows[0] || {};
      const lateSummaryRow = lateSummaryRes.rows[0] || {};

      const responseData = {
        summary: {
          totalTicketsSold,
          totalCollected,
          totalAvailableStock,
          totalRemainingStock,
          promoOrdersCount: Number(promoSummaryRow.promo_orders_count || 0),
          promoCodesUsedCount: Number(promoSummaryRow.promo_codes_used_count || 0),
          promoDiscountTotal: Math.round(Number(promoSummaryRow.promo_discount_cents_total || 0) / 100),
          benefitTicketsCount: Number(promoSummaryRow.benefit_tickets_count || 0),
          benefitClaimsCount: Number(promoSummaryRow.benefit_claims_count || 0),
          benefitUnitsTotal: Number(promoSummaryRow.benefit_units_total || 0),
          benefitUnitsRedeemed: Number(promoSummaryRow.benefit_units_redeemed || 0),
          benefitUnitsPending: Number(promoSummaryRow.benefit_units_pending || 0),
          // ── Datos de Ingreso Extemporáneo / Multas ──
          lateEntriesCount: Number(lateSummaryRow.late_entries_count || 0),
          lateEntriesWithFeeCount: Number(lateSummaryRow.late_entries_with_fee_count || 0),
          lateEntriesAdminOverrideCount: Number(lateSummaryRow.late_entries_admin_override_count || 0),
          lateSurchargesTotal: Number(lateSummaryRow.late_surcharges_total || 0)
        },
        salesByTicketType: salesByType.rows,
        salesFunnel: funnel.rows,
        ticketStatusBalance: balance.rows,
        promoCodeUsage: promoUsage.rows,
        benefitUsage: benefitUsage.rows,
        lateEntriesList: lateListRes.rows,
        entriesByTicketType: entriesByTypeRes.rows
      };

      setCachedSummary(eventId, responseData);
      res.json(responseData);
    } catch (error) {
      console.error('GET /reports/events/:eventId/summary', error);
      res.status(500).json({ message: 'Error interno del servidor' });
    }
  }
);

router.get(
  '/events/:eventId/entries-by-ticket-type',
  auth(['ADMIN', 'STAFF']),
  async (req, res) => {
    try {
      const eventId = Number(req.params.eventId);
      if (!eventId) {
        return res.status(400).json({ message: 'eventId inválido' });
      }

      const allowed = await canViewEventReports(req, eventId);
      if (!allowed) {
        return res.status(403).json({ message: 'No autorizado' });
      }

      const result = await db.query(
        `
        SELECT 
          tt.id AS ticket_type_id,
          tt.name AS ticket_name,
          tt.price_pesos,
          COUNT(t.id) FILTER (WHERE t.used_at IS NOT NULL OR t.status = 'USED' OR t.used_entries > 0) AS cantidad_ingresada,
          COUNT(t.id) FILTER (WHERE (t.used_at IS NULL AND t.status != 'USED' AND COALESCE(t.used_entries, 0) = 0) AND t.status != 'CANCELLED') AS cantidad_no_ingresada,
          COUNT(t.id) FILTER (WHERE t.status != 'CANCELLED') AS total_tickets,
          (COUNT(t.id) FILTER (WHERE t.used_at IS NOT NULL OR t.status = 'USED' OR t.used_entries > 0) * tt.price_pesos) AS total_valor_ingresado
        FROM ticket_types tt
        LEFT JOIN tickets t ON t.ticket_type_id = tt.id
        WHERE tt.event_id = $1
        GROUP BY tt.id, tt.name, tt.price_pesos
        ORDER BY tt.id ASC
        `,
        [eventId]
      );

      res.json(result.rows);
    } catch (error) {
      console.error('GET /reports/events/:eventId/entries-by-ticket-type', error);
      res.status(500).json({ message: 'Error interno del servidor' });
    }
  }
);

router.get(
  '/events/:eventId/installments-summary',
  auth(['ADMIN', 'STAFF']),
  async (req, res) => {
    try {
      const eventId = Number(req.params.eventId);
      if (!eventId) return res.status(400).json({ message: 'eventId inválido' });

      const allowed = await canViewEventReports(req, eventId);
      if (!allowed) return res.status(403).json({ message: 'No autorizado' });

      // Cuentas por cobrar y Recaudado
      const carteraRes = await db.query(
        `SELECT 
           COALESCE(SUM(o.total_paid_cents), 0) AS total_recaudado,
           COALESCE(SUM(CASE WHEN o.installment_status = 'IN_PROGRESS' THEN o.remaining_balance_cents ELSE 0 END), 0) AS total_cartera,
           COUNT(*) FILTER (WHERE o.installment_status = 'IN_PROGRESS') AS orders_in_progress,
           COUNT(*) FILTER (WHERE o.installment_status = 'COMPLETED') AS orders_completed
         FROM orders o
         WHERE o.is_installment_payment = true
           AND o.status != 'CANCELLED'
           AND (
             EXISTS (
               SELECT 1
               FROM order_items oi
               JOIN ticket_types tt ON tt.id = oi.ticket_type_id
               WHERE oi.order_id = o.id AND tt.event_id = $1
             )
             OR EXISTS (
               SELECT 1
               FROM event_seats s
               WHERE s.id = o.seat_id AND s.event_id = $1
             )
           )`,
        [eventId]
      );

      // Listado de ordenes en abono
      const ordersRes = await db.query(
        `SELECT 
           o.id AS order_id,
           o.status AS order_status,
           o.buyer_name,
           o.buyer_email,
           o.buyer_phone,
           o.group_custom_name,
           s.code AS seat_code,
           o.total_cents,
           o.total_paid_cents,
           o.remaining_balance_cents,
           o.installment_status,
           COALESCE(
             (SELECT string_agg(tt.name || ' (x' || oi.quantity || ')', ', ')
              FROM order_items oi
              JOIN ticket_types tt ON tt.id = oi.ticket_type_id
              WHERE oi.order_id = o.id),
             'Ticket'
           ) AS ticket_name
         FROM orders o
         LEFT JOIN event_seats s ON o.seat_id = s.id
         WHERE o.is_installment_payment = true
           AND o.status != 'CANCELLED'
           AND (
             EXISTS (
               SELECT 1
               FROM order_items oi
               JOIN ticket_types tt ON tt.id = oi.ticket_type_id
               WHERE oi.order_id = o.id AND tt.event_id = $1
             )
             OR s.event_id = $1
           )
         ORDER BY o.created_at DESC`,
        [eventId]
      );

      // Flujo de caja por metodo
      const methodsRes = await db.query(
        `SELECT 
           i.payment_method,
           SUM(i.amount_cents) AS total_cents,
           COUNT(i.id) AS count
         FROM order_installments i
         JOIN orders o ON i.order_id = o.id
         WHERE i.status = 'APPROVED'
           AND o.status != 'CANCELLED'
           AND (
             EXISTS (
               SELECT 1
               FROM order_items oi
               JOIN ticket_types tt ON tt.id = oi.ticket_type_id
               WHERE oi.order_id = o.id AND tt.event_id = $1
             )
             OR EXISTS (
               SELECT 1
               FROM event_seats s
               WHERE s.id = o.seat_id AND s.event_id = $1
             )
           )
         GROUP BY i.payment_method`,
        [eventId]
      );

      res.json({
        cartera: carteraRes.rows[0],
        orders: ordersRes.rows,
        methods: methodsRes.rows
      });
    } catch (error) {
      console.error('GET /reports/events/:eventId/installments-summary', error);
      res.status(500).json({ message: 'Error interno del servidor' });
    }
  }
);

module.exports = router;
