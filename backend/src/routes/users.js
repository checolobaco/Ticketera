const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const auth = require('../middleware/auth');

const ALLOWED_ROLES = [
  'ADMIN',
  'STAFF',
  'CLIENT',
  'BAR_STAFF',
  'SUPERVISOR',
  'PARKING_STAFF',
  'TAQUILLA_STAFF'
];

// Todas las rutas de gestión de usuarios requieren rol ADMIN
router.use(auth(['ADMIN']));

/**
 * GET /api/users
 * Lista paginada con búsqueda y filtro por rol
 */
router.get('/', async (req, res) => {
  try {
    const search = String(req.query.search || '').trim();
    const roleFilter = String(req.query.role || '').trim().toUpperCase();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const offset = (page - 1) * limit;

    const conditions = [];
    const params = [];

    if (search) {
      params.push(`%${search}%`);
      const pIdx = params.length;
      conditions.push(`(
        name ILIKE $${pIdx}
        OR email ILIKE $${pIdx}
        OR COALESCE(telefon, '') ILIKE $${pIdx}
        OR COALESCE(cedula, '') ILIKE $${pIdx}
        OR CAST(id AS TEXT) ILIKE $${pIdx}
      )`);
    }

    if (roleFilter && ALLOWED_ROLES.includes(roleFilter)) {
      params.push(roleFilter);
      conditions.push(`role = $${params.length}`);
    }

    const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const [countRes, listRes, roleCountsRes] = await Promise.all([
      db.query(`SELECT COUNT(*)::int AS total FROM users ${whereSql}`, params),
      db.query(
        `SELECT id, name, email, role, telefon, cedula, must_change_password, auth_provider, created_at,
                (SELECT COUNT(*)::int FROM event_staff es WHERE es.user_id = users.id) AS staff_events_count,
                (SELECT COUNT(*)::int FROM events ev WHERE ev.created_by_user_id = users.id) AS owned_events_count
           FROM users
          ${whereSql}
          ORDER BY id DESC
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      ),
      db.query(`SELECT role, COUNT(*)::int AS count FROM users GROUP BY role ORDER BY role`)
    ]);

    const roleCounts = {};
    roleCountsRes.rows.forEach(r => {
      roleCounts[r.role] = r.count;
    });

    res.json({
      ok: true,
      users: listRes.rows,
      total: countRes.rows[0]?.total || 0,
      page,
      limit,
      roleCounts,
      allowedRoles: ALLOWED_ROLES
    });
  } catch (err) {
    console.error('Error GET /api/users:', err);
    res.status(500).json({ ok: false, error: 'USERS_LIST_ERROR', message: err.message });
  }
});

/**
 * POST /api/users
 * Crear un nuevo usuario
 */
router.post('/', async (req, res) => {
  try {
    const cleanName = String(req.body?.name || '').trim();
    const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
    const role = String(req.body?.role || 'CLIENT').trim().toUpperCase();
    const password = String(req.body?.password || '');
    const telefon = req.body?.telefon ? String(req.body.telefon).trim() : null;
    const cedula = req.body?.cedula ? String(req.body.cedula).trim() : null;
    const mustChangePassword = Boolean(req.body?.mustChangePassword);

    if (!cleanName || !cleanEmail) {
      return res.status(400).json({ ok: false, message: 'Nombre y correo son obligatorios.' });
    }
    if (!ALLOWED_ROLES.includes(role)) {
      return res.status(400).json({ ok: false, message: `Rol inválido: ${role}` });
    }
    if (password.length < 6) {
      return res.status(400).json({ ok: false, message: 'La contraseña debe tener al menos 6 caracteres.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const ins = await db.query(
      `INSERT INTO users (name, email, password_hash, role, telefon, cedula, must_change_password, auth_provider)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'email')
       RETURNING id, name, email, role, telefon, cedula, must_change_password, auth_provider, created_at`,
      [cleanName, cleanEmail, passwordHash, role, telefon, cedula, mustChangePassword]
    );

    res.status(201).json({ ok: true, user: ins.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ ok: false, message: 'Ya existe un usuario registrado con ese correo.' });
    }
    console.error('Error POST /api/users:', err);
    res.status(500).json({ ok: false, error: 'USER_CREATE_ERROR', message: err.message });
  }
});

/**
 * PATCH /api/users/:id
 * Editar datos, rol o contraseña de un usuario
 */
router.patch('/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, message: 'ID de usuario inválido.' });
    }

    const currentRes = await db.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [id]);
    if (!currentRes.rows.length) {
      return res.status(404).json({ ok: false, message: 'Usuario no encontrado.' });
    }
    const cur = currentRes.rows[0];

    const newName = req.body?.name !== undefined ? String(req.body.name).trim() : cur.name;
    const newEmail = req.body?.email !== undefined ? String(req.body.email).trim().toLowerCase() : cur.email;
    const newRole = req.body?.role !== undefined ? String(req.body.role).trim().toUpperCase() : cur.role;
    const newTelefon = req.body?.telefon !== undefined ? (String(req.body.telefon || '').trim() || null) : cur.telefon;
    const newCedula = req.body?.cedula !== undefined ? (String(req.body.cedula || '').trim() || null) : cur.cedula;
    const newMustChange = req.body?.mustChangePassword !== undefined
      ? Boolean(req.body.mustChangePassword)
      : Boolean(cur.must_change_password);
    const rawPassword = req.body?.password !== undefined ? String(req.body.password) : '';

    if (!newName || !newEmail) {
      return res.status(400).json({ ok: false, message: 'Nombre y correo no pueden estar vacíos.' });
    }
    if (!ALLOWED_ROLES.includes(newRole)) {
      return res.status(400).json({ ok: false, message: `Rol inválido: ${newRole}` });
    }
    if (Number(req.user.id) === id && newRole !== 'ADMIN') {
      return res.status(400).json({ ok: false, message: 'No puedes quitarte a ti mismo el rol de ADMIN.' });
    }

    let passwordHash = cur.password_hash;
    if (rawPassword) {
      if (rawPassword.length < 6) {
        return res.status(400).json({ ok: false, message: 'La nueva contraseña debe tener al menos 6 caracteres.' });
      }
      passwordHash = await bcrypt.hash(rawPassword, 10);
    }

    const up = await db.query(
      `UPDATE users
          SET name = $1,
              email = $2,
              role = $3,
              telefon = $4,
              cedula = $5,
              must_change_password = $6,
              password_hash = $7
        WHERE id = $8
        RETURNING id, name, email, role, telefon, cedula, must_change_password, auth_provider, created_at`,
      [newName, newEmail, newRole, newTelefon, newCedula, newMustChange, passwordHash, id]
    );

    res.json({ ok: true, user: up.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ ok: false, message: 'Ya existe otro usuario con ese correo.' });
    }
    console.error('Error PATCH /api/users/:id:', err);
    res.status(500).json({ ok: false, error: 'USER_UPDATE_ERROR', message: err.message });
  }
});

/**
 * DELETE /api/users/:id
 * Eliminar un usuario (impide auto-eliminación)
 */
router.delete('/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, message: 'ID de usuario inválido.' });
    }
    if (Number(req.user.id) === id) {
      return res.status(400).json({ ok: false, message: 'No puedes eliminar tu propio usuario administrador.' });
    }

    const del = await db.query('DELETE FROM users WHERE id = $1 RETURNING id', [id]);
    if (!del.rows.length) {
      return res.status(404).json({ ok: false, message: 'Usuario no encontrado.' });
    }

    res.json({ ok: true, deletedId: id });
  } catch (err) {
    if (err.code === '23503') {
      return res.status(400).json({
        ok: false,
        message: 'No se puede eliminar este usuario porque tiene registros asociados (eventos, órdenes o ventas). Cambia su rol en su lugar.'
      });
    }
    console.error('Error DELETE /api/users/:id:', err);
    res.status(500).json({ ok: false, error: 'USER_DELETE_ERROR', message: err.message });
  }
});

/**
 * GET /api/users/:id/staff-events
 * Lista todos los eventos del sistema junto con el acceso/permisos STAFF del usuario.
 */
router.get('/:id/staff-events', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, message: 'ID de usuario inválido.' });
    }

    const userRes = await db.query(
      'SELECT id, name, email, role FROM users WHERE id = $1 LIMIT 1',
      [id]
    );
    if (!userRes.rows.length) {
      return res.status(404).json({ ok: false, message: 'Usuario no encontrado.' });
    }

    const evRes = await db.query(
      `SELECT e.id,
              e.name,
              e.start_datetime,
              e.created_by_user_id,
              es.role AS staff_role,
              COALESCE(es.can_edit_event, false) AS can_edit_event,
              COALESCE(es.can_manage_ticket_types, false) AS can_manage_ticket_types,
              COALESCE(es.can_manage_wompi, false) AS can_manage_wompi,
              COALESCE(es.can_access_taquilla, true) AS can_access_taquilla
         FROM events e
         LEFT JOIN event_staff es ON es.event_id = e.id AND es.user_id = $1
        ORDER BY e.start_datetime DESC NULLS LAST, e.id DESC`,
      [id]
    );

    const events = evRes.rows.map(row => ({
      id: row.id,
      name: row.name,
      start_datetime: row.start_datetime,
      created_by_user_id: row.created_by_user_id,
      is_owner: Number(row.created_by_user_id) === id,
      has_staff_access: Boolean(row.staff_role),
      staff_role: row.staff_role || null,
      can_edit_event: Boolean(row.can_edit_event),
      can_manage_ticket_types: Boolean(row.can_manage_ticket_types),
      can_manage_wompi: Boolean(row.can_manage_wompi),
      can_access_taquilla: Boolean(row.can_access_taquilla)
    }));

    res.json({
      ok: true,
      user: userRes.rows[0],
      events
    });
  } catch (err) {
    console.error('Error GET /api/users/:id/staff-events:', err);
    res.status(500).json({ ok: false, error: 'USER_STAFF_EVENTS_LIST_ERROR', message: err.message });
  }
});

/**
 * PUT /api/users/:id/staff-events
 * Reemplaza las asignaciones STAFF del usuario en event_staff dentro de una transacción.
 */
router.put('/:id/staff-events', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ ok: false, message: 'ID de usuario inválido.' });
    }

    const rawAssignments = Array.isArray(req.body?.assignments) ? req.body.assignments : [];

    // Normalizar y deduplicar por eventId entero positivo
    const assignmentMap = new Map();
    for (const item of rawAssignments) {
      const eventId = Number(item?.eventId ?? item?.event_id);
      if (!Number.isInteger(eventId) || eventId <= 0) continue;
      assignmentMap.set(eventId, {
        eventId,
        canEditEvent: Boolean(item?.canEditEvent ?? item?.can_edit_event),
        canManageTicketTypes: Boolean(item?.canManageTicketTypes ?? item?.can_manage_ticket_types),
        canManageWompi: Boolean(item?.canManageWompi ?? item?.can_manage_wompi),
        canAccessTaquilla: item?.canAccessTaquilla !== undefined
          ? Boolean(item.canAccessTaquilla)
          : (item?.can_access_taquilla !== undefined ? Boolean(item.can_access_taquilla) : true)
      });
    }
    const assignments = Array.from(assignmentMap.values());
    const selectedEventIds = assignments.map(a => a.eventId);

    const outcome = await db.withTransaction(async (client) => {
      const userRes = await client.query('SELECT id FROM users WHERE id = $1 LIMIT 1', [id]);
      if (!userRes.rows.length) {
        const err = new Error('Usuario no encontrado.');
        err.status = 404;
        throw err;
      }

      if (selectedEventIds.length === 0) {
        await client.query('DELETE FROM event_staff WHERE user_id = $1', [id]);
      } else {
        await client.query(
          'DELETE FROM event_staff WHERE user_id = $1 AND NOT (event_id = ANY($2::int[]))',
          [id, selectedEventIds]
        );
      }

      for (const a of assignments) {
        await client.query(
          `INSERT INTO event_staff (
             event_id,
             user_id,
             role,
             can_edit_event,
             can_manage_ticket_types,
             can_manage_wompi,
             can_access_taquilla
           )
           VALUES ($1, $2, 'STAFF', $3, $4, $5, $6)
           ON CONFLICT (event_id, user_id)
           DO UPDATE SET
             role = 'STAFF',
             can_edit_event = EXCLUDED.can_edit_event,
             can_manage_ticket_types = EXCLUDED.can_manage_ticket_types,
             can_manage_wompi = EXCLUDED.can_manage_wompi,
             can_access_taquilla = EXCLUDED.can_access_taquilla`,
          [
            a.eventId,
            id,
            a.canEditEvent,
            a.canManageTicketTypes,
            a.canManageWompi,
            a.canAccessTaquilla
          ]
        );
      }

      return { assignedCount: assignments.length };
    });

    res.json({ ok: true, assignedCount: outcome.assignedCount });
  } catch (err) {
    console.error('Error PUT /api/users/:id/staff-events:', err);
    res.status(err.status || 500).json({ ok: false, error: 'USER_STAFF_EVENTS_SAVE_ERROR', message: err.message });
  }
});

module.exports = router;
