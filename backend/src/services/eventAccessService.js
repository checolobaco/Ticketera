const db = require('../db');

/**
 * Checks whether `user` is allowed to perform admin/staff actions on `eventId`.
 * - ADMIN: always allowed
 * - Event owner (events.created_by_user_id === user.id): always allowed
 * - Event staff (row in event_staff for eventId + user.id): allowed if
 *   `requiredPermission` is null, or if `staff[requiredPermission] === true`.
 *
 * @param {object} user - req.user ({ id, role })
 * @param {number|string} eventId
 * @param {string|null} [requiredPermission] - optional column in event_staff, e.g. 'can_manage_ticket_types'
 * @param {import('pg').PoolClient} [client] - optional pg client for transactions
 * @returns {Promise<{ ok: boolean, status?: number, error?: string, isAdmin?: boolean, isOwner?: boolean }>}
 */
async function checkEventAccess(user, eventId, requiredPermission = null, client = db) {
  if (!user || !user.id) {
    return { ok: false, status: 401, error: 'NO_TOKEN' };
  }

  const eid = Number(eventId);
  if (!Number.isInteger(eid) || eid <= 0) {
    return { ok: false, status: 400, error: 'INVALID_EVENT_ID' };
  }

  const { rows: evRows } = await client.query(
    `SELECT id, created_by_user_id FROM events WHERE id = $1 LIMIT 1`,
    [eid]
  );

  if (!evRows.length) {
    return { ok: false, status: 404, error: 'EVENT_NOT_FOUND' };
  }

  if (user.role === 'ADMIN') {
    return { ok: true, isAdmin: true, isOwner: false };
  }

  const isOwner = Number(evRows[0].created_by_user_id) === Number(user.id);
  if (isOwner) {
    return { ok: true, isAdmin: false, isOwner: true };
  }

  const { rows: staffRows } = await client.query(
    `SELECT role, can_edit_event, can_manage_ticket_types, can_manage_wompi, can_access_taquilla
       FROM event_staff
      WHERE event_id = $1 AND user_id = $2
      LIMIT 1`,
    [eid, Number(user.id)]
  );

  if (!staffRows.length) {
    return { ok: false, status: 403, error: 'FORBIDDEN_EVENT_ACCESS' };
  }

  if (requiredPermission && staffRows[0][requiredPermission] !== true) {
    return { ok: false, status: 403, error: `FORBIDDEN_${requiredPermission.toUpperCase()}` };
  }

  return { ok: true, isAdmin: false, isOwner: false, staff: staffRows[0] };
}

/**
 * Resolves the event_id associated with an order (via order_items -> ticket_types,
 * or event_seats if present).
 */
async function getOrderEventId(orderId, client = db) {
  const oid = Number(orderId);
  if (!Number.isInteger(oid) || oid <= 0) return null;

  const { rows } = await client.query(
    `SELECT COALESCE(
       (SELECT tt.event_id
          FROM order_items oi
          JOIN ticket_types tt ON tt.id = oi.ticket_type_id
         WHERE oi.order_id = o.id
         LIMIT 1),
       (SELECT es.event_id
          FROM event_seats es
         WHERE es.id = o.seat_id
         LIMIT 1)
     ) AS event_id
       FROM orders o
      WHERE o.id = $1
      LIMIT 1`,
    [oid]
  );

  return rows[0]?.event_id ? Number(rows[0].event_id) : null;
}

module.exports = {
  checkEventAccess,
  getOrderEventId
};
