const express = require('express');
const router = express.Router();
const multer = require('multer');
const db = require('../db');
const posAuth = require('../middleware/posAuth');
const { generateProductsTemplate, importProductsFromExcel } = require('../services/posExcelService');
const { sendTemplateWhatsApp } = require('../services/whatsappService');
const jwt = require('jsonwebtoken');
const { jwtSecret } = require('../config');

// Configuración de multer en memoria para carga de Excel
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 } // 10 MB máx
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. PLANTILLAS Y IMPORTACIÓN EXCEL
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/pos/template/:eventId
 * Descargar plantilla de Excel pre-cargada con ejemplos o datos reales del evento
 */
router.get('/template/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { eventId } = req.params;
    const workbook = await generateProductsTemplate({ eventId: Number(eventId) });

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="Plantilla_POS_Evento_${eventId}.xlsx"`
    );
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');

    await workbook.xlsx.write(res);
    res.end();
  } catch (err) {
    console.error('Error generando plantilla POS:', err);
    res.status(500).json({ ok: false, error: 'TEMPLATE_ERROR', message: err.message });
  }
});

/**
 * POST /api/pos/import/:eventId
 * Importar masivamente productos, recetas, insumos y múltiples listas de precios desde Excel
 */
router.post('/import/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), upload.single('file'), async (req, res) => {
  try {
    const { eventId } = req.params;
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ ok: false, error: 'NO_FILE', message: 'Debe subir un archivo Excel (.xlsx).' });
    }

    const report = await importProductsFromExcel({
      eventId: Number(eventId),
      buffer: req.file.buffer
    });

    res.json({
      ok: true,
      message: 'Importación procesada exitosamente.',
      data: report
    });
  } catch (err) {
    console.error('Error importando Excel POS:', err);
    res.status(500).json({ ok: false, error: 'IMPORT_ERROR', message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. PRODUCTOS Y CÓDIGO DE BARRAS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/pos/products/:eventId
 * Obtener catálogo de productos del evento con sus precios en listas de precios
 */
router.get('/products/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const { eventId } = req.params;
    const { listId, search, category, warehouseId } = req.query;
    const whId = warehouseId && Number(warehouseId) > 0 ? Number(warehouseId) : null;

    let query;
    let params;
    if (whId) {
      query = `
        SELECT p.id, p.event_id, p.name, p.category, p.barcode, p.price_cents,
               COALESCE(ws.stock_current, 0) AS stock_current,
               p.stock_current AS global_stock_current,
               COALESCE(ws.stock_minimum_alert, p.stock_minimum_alert) AS stock_minimum_alert,
               p.is_recipe, p.is_active, p.image_url,
               COALESCE(pli.price_override_cents, p.price_cents) as effective_price_cents
        FROM pos_products p
        LEFT JOIN pos_price_list_items pli
          ON p.id = pli.product_id AND pli.price_list_id = $2
        LEFT JOIN pos_warehouse_stock ws
          ON ws.product_id = p.id AND ws.warehouse_id = $3
        WHERE p.event_id = $1 AND p.is_active = true
      `;
      params = [Number(eventId), listId ? Number(listId) : null, whId];
    } else {
      query = `
        SELECT p.id, p.event_id, p.name, p.category, p.barcode, p.price_cents,
               p.stock_current, p.stock_minimum_alert, p.is_recipe, p.is_active, p.image_url,
               COALESCE(pli.price_override_cents, p.price_cents) as effective_price_cents
        FROM pos_products p
        LEFT JOIN pos_price_list_items pli
          ON p.id = pli.product_id AND pli.price_list_id = $2
        WHERE p.event_id = $1 AND p.is_active = true
      `;
      params = [Number(eventId), listId ? Number(listId) : null];
    }

    if (category) {
      params.push(category);
      query += ` AND p.category = $${params.length}`;
    }

    if (search) {
      params.push(`%${search.trim()}%`);
      query += ` AND (p.name ILIKE $${params.length} OR p.barcode ILIKE $${params.length})`;
    }

    query += ` ORDER BY p.category ASC, p.name ASC`;

    const prods = await db.query(query, params);

    // Obtener todas las listas de precios activas del evento para selección rápida
    const [lists, settingsRes] = await Promise.all([
      db.query(
        'SELECT id, name FROM pos_price_lists WHERE event_id = $1 AND is_active = true ORDER BY name ASC',
        [Number(eventId)]
      ),
      db.query(
        'SELECT * FROM pos_settings WHERE event_id = $1',
        [Number(eventId)]
      )
    ]);

    res.json({
      ok: true,
      products: prods.rows,
      priceLists: lists.rows,
      allowNegativeStock: Boolean(settingsRes.rows[0]?.allow_negative_stock)
    });
  } catch (err) {
    console.error('Error obteniendo productos POS:', err);
    res.status(500).json({ ok: false, error: 'PRODUCTS_ERROR', message: err.message });
  }
});

/**
 * GET /api/pos/products/barcode/:barcode
 * Búsqueda instantánea de producto por código de barras (Lector USB o Cámara)
 */
router.get('/products/barcode/:barcode', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const { barcode } = req.params;
    const { eventId, listId } = req.query;

    if (!eventId) {
      return res.status(400).json({ ok: false, error: 'NO_EVENT_ID', message: 'eventId es requerido.' });
    }

    const cleanBarcode = String(barcode).trim();

    const query = `
      SELECT p.id, p.event_id, p.name, p.category, p.barcode, p.price_cents, 
             p.stock_current, p.stock_minimum_alert, p.is_recipe, p.is_active,
             COALESCE(pli.price_override_cents, p.price_cents) as effective_price_cents
      FROM pos_products p
      LEFT JOIN pos_price_list_items pli 
        ON p.id = pli.product_id AND pli.price_list_id = $3
      WHERE p.event_id = $1 AND p.barcode = $2 AND p.is_active = true
      LIMIT 1
    `;

    const result = await db.query(query, [Number(eventId), cleanBarcode, listId ? Number(listId) : null]);

    if (!result.rows.length) {
      return res.status(404).json({
        ok: false,
        error: 'PRODUCT_NOT_FOUND',
        message: `No se encontró ningún producto con el código de barras '${cleanBarcode}'.`
      });
    }

    res.json({
      ok: true,
      product: result.rows[0]
    });
  } catch (err) {
    console.error('Error buscando código de barras:', err);
    res.status(500).json({ ok: false, error: 'BARCODE_ERROR', message: err.message });
  }
});

/**
 * POST /api/pos/products
 * Crear producto individualmente con sus listas de precios asociadas
 */
router.post('/products', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const {
      eventId,
      name,
      category,
      barcode,
      priceCop,
      stockInitial,
      stockMinimumAlert,
      isRecipe,
      priceListOverrides // Array de { priceListId, priceCop }
    } = req.body;

    if (!eventId || !name || priceCop === undefined) {
      return res.status(400).json({ ok: false, message: 'eventId, name y priceCop son requeridos.' });
    }

    const priceCents = Math.round(Number(priceCop) * 100);

    const result = await db.withTransaction(async (client) => {
      const ins = await client.query(`
        INSERT INTO pos_products (event_id, name, category, barcode, price_cents, stock_current, stock_minimum_alert, is_recipe)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
      `, [
        Number(eventId),
        name.trim(),
        category ? category.trim() : 'General',
        barcode ? barcode.trim() : null,
        priceCents,
        Number(stockInitial || 0),
        Number(stockMinimumAlert || 5),
        Boolean(isRecipe)
      ]);

      const prod = ins.rows[0];

      // Si se suministraron precios para listas de precios
      if (Array.isArray(priceListOverrides)) {
        for (const override of priceListOverrides) {
          if (override.priceListId && override.priceCop !== undefined) {
            await client.query(`
              INSERT INTO pos_price_list_items (price_list_id, product_id, price_override_cents)
              VALUES ($1, $2, $3)
              ON CONFLICT (price_list_id, product_id)
              DO UPDATE SET price_override_cents = EXCLUDED.price_override_cents
            `, [Number(override.priceListId), prod.id, Math.round(Number(override.priceCop) * 100)]);
          }
        }
      }

      return prod;
    });

    res.json({ ok: true, product: result });
  } catch (err) {
    console.error('Error creando producto POS:', err);
    res.status(500).json({ ok: false, error: 'CREATE_PRODUCT_ERROR', message: err.message });
  }
});

/**
 * PUT /api/pos/products/:id
 * Actualizar producto y sus precios por listas
 */
router.put('/products/:id', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { id } = req.params;
    const {
      name,
      category,
      barcode,
      priceCop,
      stockCurrent,
      stockMinimumAlert,
      isRecipe,
      isActive,
      priceListOverrides
    } = req.body;

    const result = await db.withTransaction(async (client) => {
      const fields = [];
      const values = [];

      if (name !== undefined) { values.push(name.trim()); fields.push(`name = $${values.length}`); }
      if (category !== undefined) { values.push(category.trim()); fields.push(`category = $${values.length}`); }
      if (barcode !== undefined) { values.push(barcode ? barcode.trim() : null); fields.push(`barcode = $${values.length}`); }
      if (priceCop !== undefined) { values.push(Math.round(Number(priceCop) * 100)); fields.push(`price_cents = $${values.length}`); }
      if (stockCurrent !== undefined) { values.push(Number(stockCurrent)); fields.push(`stock_current = $${values.length}`); }
      if (stockMinimumAlert !== undefined) { values.push(Number(stockMinimumAlert)); fields.push(`stock_minimum_alert = $${values.length}`); }
      if (isRecipe !== undefined) { values.push(Boolean(isRecipe)); fields.push(`is_recipe = $${values.length}`); }
      if (isActive !== undefined) { values.push(Boolean(isActive)); fields.push(`is_active = $${values.length}`); }

      fields.push(`updated_at = NOW()`);
      values.push(Number(id));

      const up = await client.query(`
        UPDATE pos_products
        SET ${fields.join(', ')}
        WHERE id = $${values.length}
        RETURNING *
      `, values);

      if (Array.isArray(priceListOverrides)) {
        for (const override of priceListOverrides) {
          if (override.priceListId) {
            if (override.priceCop !== undefined && override.priceCop !== null && override.priceCop !== '') {
              await client.query(`
                INSERT INTO pos_price_list_items (price_list_id, product_id, price_override_cents)
                VALUES ($1, $2, $3)
                ON CONFLICT (price_list_id, product_id)
                DO UPDATE SET price_override_cents = EXCLUDED.price_override_cents
              `, [Number(override.priceListId), Number(id), Math.round(Number(override.priceCop) * 100)]);
            } else {
              // Si se pasó vacío o null, eliminar el override
              await client.query(`
                DELETE FROM pos_price_list_items
                WHERE price_list_id = $1 AND product_id = $2
              `, [Number(override.priceListId), Number(id)]);
            }
          }
        }
      }

      return up.rows[0];
    });

    res.json({ ok: true, product: result });
  } catch (err) {
    console.error('Error actualizando producto POS:', err);
    res.status(500).json({ ok: false, error: 'UPDATE_PRODUCT_ERROR', message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. LISTAS DE PRECIOS (CATÁLOGOS)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/pos/price-lists/:eventId
 * Obtener todas las listas de precios de un evento
 */
router.get('/price-lists/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const { eventId } = req.params;
    const lists = await db.query(`
      SELECT pl.*, 
             COUNT(pli.id) as total_items
      FROM pos_price_lists pl
      LEFT JOIN pos_price_list_items pli ON pl.id = pli.price_list_id
      WHERE pl.event_id = $1
      GROUP BY pl.id
      ORDER BY pl.id ASC
    `, [Number(eventId)]);

    res.json({ ok: true, priceLists: lists.rows });
  } catch (err) {
    console.error('Error obteniendo listas de precios:', err);
    res.status(500).json({ ok: false, error: 'LISTS_ERROR', message: err.message });
  }
});

/**
 * POST /api/pos/price-lists
 * Crear nueva lista de precios
 */
function normalizeColombiaTimestamp(val) {
  if (!val) return null;
  const str = String(val).trim();
  if (!str) return null;
  if (/Z|[+-]\d{2}:?\d{2}$/i.test(str)) return str;
  const m = str.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?/);
  if (m) return `${m[1]}T${m[2]}:${m[3] || '00'}-05:00`;
  return str.replace(' ', 'T') + '-05:00';
}

router.post('/price-lists', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { eventId, name, validFrom, validUntil, isActive } = req.body;
    if (!eventId || !name) {
      return res.status(400).json({ ok: false, message: 'eventId y name son requeridos.' });
    }

    const ins = await db.query(`
      INSERT INTO pos_price_lists (event_id, name, valid_from, valid_until, is_active)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
    `, [
      Number(eventId),
      name.trim(),
      normalizeColombiaTimestamp(validFrom),
      normalizeColombiaTimestamp(validUntil),
      isActive !== undefined ? Boolean(isActive) : true
    ]);

    res.json({ ok: true, priceList: ins.rows[0] });
  } catch (err) {
    console.error('Error creando lista de precios:', err);
    res.status(500).json({ ok: false, error: 'CREATE_LIST_ERROR', message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. INSUMOS Y RECETAS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/pos/ingredients/:eventId
 * Consultar insumos y materias primas del evento
 */
router.get('/ingredients/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { eventId } = req.params;
    const ings = await db.query(`
      SELECT * FROM pos_ingredients 
      WHERE event_id = $1 
      ORDER BY name ASC
    `, [Number(eventId)]);

    res.json({ ok: true, ingredients: ings.rows });
  } catch (err) {
    console.error('Error obteniendo insumos:', err);
    res.status(500).json({ ok: false, error: 'INGREDIENTS_ERROR', message: err.message });
  }
});

/**
 * GET /api/pos/recipes/:productId
 * Consultar receta de un producto
 */
router.get('/recipes/:productId', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { productId } = req.params;
    const recs = await db.query(`
      SELECT r.id, r.product_id, r.ingredient_id, r.quantity, r.unit,
             i.name as ingredient_name, i.stock_current as ingredient_stock
      FROM pos_recipes r
      JOIN pos_ingredients i ON r.ingredient_id = i.id
      WHERE r.product_id = $1
    `, [Number(productId)]);

    res.json({ ok: true, recipe: recs.rows });
  } catch (err) {
    console.error('Error obteniendo receta:', err);
    res.status(500).json({ ok: false, error: 'RECIPE_ERROR', message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. CAJAS REGISTRADORAS, SESIONES Y CIERRES PREVENTIVOS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/pos/my-terminals
 * Lista los eventos que el usuario (ej. BAR_STAFF) tiene asignados para operar en Terminal Barra
 */
router.get('/my-terminals', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const userId = Number(req.user.id);
    const userRole = String(req.user.role || '').toUpperCase();

    if (userRole === 'ADMIN') {
      const { rows } = await db.query(`
        SELECT e.id, e.name, e.start_datetime, v.name AS venue_name
        FROM events e
        LEFT JOIN venues v ON e.venue_id = v.id
        ORDER BY e.start_datetime DESC
      `);
      return res.json({ ok: true, events: rows });
    }

    const { rows: uRows } = await db.query(
      `SELECT event_id FROM users WHERE id = $1 LIMIT 1`,
      [userId]
    );
    const csvEventIds = String(uRows[0]?.event_id || '')
      .split(',')
      .map(s => Number(s.trim()))
      .filter(n => Number.isInteger(n) && n > 0);

    const { rows } = await db.query(
      `SELECT DISTINCT e.id, e.name, e.start_datetime, v.name AS venue_name
       FROM events e
       LEFT JOIN venues v ON e.venue_id = v.id
       LEFT JOIN event_staff es ON es.event_id = e.id AND es.user_id = $1
       LEFT JOIN pos_cash_registers cr ON cr.event_id = e.id
       LEFT JOIN pos_cash_register_users cru ON cru.cash_register_id = cr.id AND cru.user_id = $1
       WHERE e.created_by_user_id = $1
          OR es.user_id IS NOT NULL
          OR cru.user_id IS NOT NULL
          OR e.id = ANY($2::int[])
       ORDER BY e.start_datetime DESC`,
      [userId, csvEventIds]
    );

    res.json({ ok: true, events: rows });
  } catch (err) {
    console.error('Error listando terminales POS:', err);
    res.status(500).json({ ok: false, message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4B. BODEGAS E INVENTARIO POR BODEGA
// ─────────────────────────────────────────────────────────────────────────────

router.get('/warehouses/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const whRes = await db.query(`
      SELECT *
      FROM pos_warehouses
      WHERE event_id = $1
      ORDER BY id ASC
    `, [eventId]);

    const whIds = whRes.rows.map(w => w.id);
    const itemsByWh = new Map();

    if (whIds.length) {
      const stockRes = await db.query(`
        SELECT ws.warehouse_id, ws.product_id, ws.stock_current, ws.stock_minimum_alert, ws.updated_at,
               p.name AS product_name, p.category, p.barcode, p.is_recipe
        FROM pos_warehouse_stock ws
        JOIN pos_products p ON p.id = ws.product_id
        WHERE ws.warehouse_id = ANY($1::int[])
        ORDER BY p.category ASC, p.name ASC
      `, [whIds]);

      for (const row of stockRes.rows) {
        if (!itemsByWh.has(row.warehouse_id)) itemsByWh.set(row.warehouse_id, []);
        itemsByWh.get(row.warehouse_id).push(row);
      }
    }

    const warehouses = whRes.rows.map(w => {
      const items = itemsByWh.get(w.id) || [];
      const totalUnits = items.reduce((acc, it) => acc + Number(it.stock_current || 0), 0);
      return {
        ...w,
        items,
        total_units: totalUnits
      };
    });

    res.json({ ok: true, warehouses });
  } catch (err) {
    console.error('Error obteniendo bodegas:', err);
    res.status(500).json({ ok: false, error: 'WAREHOUSES_ERROR', message: err.message });
  }
});

router.post('/warehouses', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { eventId, name, location } = req.body;
    if (!eventId || !name || !String(name).trim()) {
      return res.status(400).json({ ok: false, message: 'eventId y name son requeridos.' });
    }

    const ins = await db.query(`
      INSERT INTO pos_warehouses (event_id, name, location, is_active)
      VALUES ($1, $2, $3, true)
      RETURNING *
    `, [Number(eventId), String(name).trim(), location ? String(location).trim() : null]);

    res.json({ ok: true, warehouse: ins.rows[0] });
  } catch (err) {
    console.error('Error creando bodega:', err);
    const status = err.code === '23505' ? 409 : 500;
    const msg = err.code === '23505' ? 'Ya existe una bodega con ese nombre en este evento.' : err.message;
    res.status(status).json({ ok: false, error: 'CREATE_WAREHOUSE_ERROR', message: msg });
  }
});

router.put('/warehouses/:warehouseId/stock', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const warehouseId = Number(req.params.warehouseId);
    const { productId, stockCurrent, stockMinimumAlert, items } = req.body;

    const list = Array.isArray(items) && items.length > 0
      ? items
      : (productId ? [{ productId, stockCurrent, stockMinimumAlert }] : []);

    if (!list.length) {
      return res.status(400).json({ ok: false, message: 'Debes indicar al menos un producto y su stock.' });
    }

    await db.withTransaction(async (client) => {
      const whRes = await client.query('SELECT id, event_id FROM pos_warehouses WHERE id = $1 LIMIT 1', [warehouseId]);
      if (!whRes.rows.length) {
        const err = new Error('Bodega no encontrada.');
        err.status = 404;
        throw err;
      }

      for (const it of list) {
        const pId = Number(it.productId);
        const qty = Math.floor(Number(it.stockCurrent ?? 0));
        const alertQty = it.stockMinimumAlert !== undefined && it.stockMinimumAlert !== '' && it.stockMinimumAlert !== null
          ? Math.floor(Number(it.stockMinimumAlert))
          : 5;

        await client.query(`
          INSERT INTO pos_warehouse_stock (warehouse_id, product_id, stock_current, stock_minimum_alert, updated_at)
          VALUES ($1, $2, $3, $4, NOW())
          ON CONFLICT (warehouse_id, product_id)
          DO UPDATE SET stock_current = EXCLUDED.stock_current,
                        stock_minimum_alert = COALESCE($4, pos_warehouse_stock.stock_minimum_alert),
                        updated_at = NOW()
        `, [warehouseId, pId, qty, alertQty]);

        await client.query(`
          UPDATE pos_products
          SET stock_current = (
                SELECT COALESCE(SUM(stock_current), 0)
                FROM pos_warehouse_stock
                WHERE product_id = $1
              ),
              updated_at = NOW()
          WHERE id = $1
        `, [pId]);
      }
    });

    res.json({ ok: true });
  } catch (err) {
    console.error('Error actualizando stock de bodega:', err);
    res.status(err.status || 500).json({ ok: false, error: 'WAREHOUSE_STOCK_ERROR', message: err.message });
  }
});

/**
 * GET /api/pos/cash-registers/:eventId
 * Listar cajas del evento y su estado actual
 */
async function assertRegisterAccess(client, cashRegisterId, user) {
  if (!cashRegisterId) return;
  const regId = Number(cashRegisterId);
  const { rows: regRows } = await client.query(
    `SELECT cr.id, cr.event_id, e.created_by_user_id
       FROM pos_cash_registers cr
       JOIN events e ON e.id = cr.event_id
      WHERE cr.id = $1
      LIMIT 1`,
    [regId]
  );
  if (!regRows.length) {
    const err = new Error('Caja no encontrada.');
    err.status = 404;
    throw err;
  }

  const userRole = String(user?.role || '').toUpperCase();
  if (userRole === 'ADMIN' || Number(regRows[0].created_by_user_id) === Number(user?.id)) {
    return;
  }

  const { rows: assignedRows } = await client.query(
    `SELECT user_id FROM pos_cash_register_users WHERE cash_register_id = $1`,
    [regId]
  );

  if (assignedRows.length > 0 && !assignedRows.some(r => Number(r.user_id) === Number(user?.id))) {
    const err = new Error('No estás autorizado como responsable de esta caja.');
    err.status = 403;
    throw err;
  }
}

router.get('/cash-registers/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const { eventId } = req.params;
    const { rows: evRows } = await db.query(
      `SELECT created_by_user_id FROM events WHERE id = $1 LIMIT 1`,
      [Number(eventId)]
    );
    const eventOwnerId = evRows[0]?.created_by_user_id || null;

    const registers = await db.query(`
      SELECT cr.*, 
             u_open.email as opened_by_email,
             u_close.email as closed_by_email,
             w.name as warehouse_name
      FROM pos_cash_registers cr
      LEFT JOIN users u_open ON cr.opened_by = u_open.id
      LEFT JOIN users u_close ON cr.closed_by = u_close.id
      LEFT JOIN pos_warehouses w ON cr.warehouse_id = w.id
      WHERE cr.event_id = $1
      ORDER BY cr.id ASC
    `, [Number(eventId)]);

    const regIds = registers.rows.map(r => r.id);
    const usersByReg = new Map();
    const shiftMethodsByReg = new Map();
    const shiftTotalsByReg = new Map();

    if (regIds.length) {
      const { rows: ruRows } = await db.query(`
        SELECT cru.cash_register_id, cru.user_id, u.name, u.email
          FROM pos_cash_register_users cru
          JOIN users u ON u.id = cru.user_id
         WHERE cru.cash_register_id = ANY($1::int[])
         ORDER BY cru.created_at ASC
      `, [regIds]);
      for (const row of ruRows) {
        if (!usersByReg.has(row.cash_register_id)) usersByReg.set(row.cash_register_id, []);
        usersByReg.get(row.cash_register_id).push({
          user_id: row.user_id,
          name: row.name,
          email: row.email
        });
      }

      const { rows: smRows } = await db.query(`
        SELECT cr.id AS cash_register_id,
               COALESCE(sp.payment_method, s.payment_method) AS payment_method,
               COUNT(DISTINCT s.id)::int AS tx_count,
               COALESCE(SUM(COALESCE(sp.amount_cents, s.total_cents)), 0)::bigint AS total_cents
          FROM pos_cash_registers cr
          JOIN pos_sales s
            ON s.cash_register_id = cr.id
           AND s.status = 'COMPLETED'
           AND s.created_at >= COALESCE(cr.opened_at, cr.created_at)
          LEFT JOIN pos_sale_payments sp ON sp.sale_id = s.id
         WHERE cr.event_id = $1
         GROUP BY cr.id, COALESCE(sp.payment_method, s.payment_method)
      `, [Number(eventId)]);
      for (const row of smRows) {
        if (!shiftMethodsByReg.has(row.cash_register_id)) shiftMethodsByReg.set(row.cash_register_id, {});
        const totalCents = Number(row.total_cents || 0);
        shiftMethodsByReg.get(row.cash_register_id)[row.payment_method] = {
          totalCents,
          totalCop: Math.round(totalCents / 100),
          txCount: Number(row.tx_count || 0)
        };
      }

      const { rows: stRows } = await db.query(`
        SELECT cr.id AS cash_register_id,
               COUNT(s.id)::int AS tx_count,
               COALESCE(SUM(s.total_cents), 0)::bigint AS total_cents
          FROM pos_cash_registers cr
          JOIN pos_sales s
            ON s.cash_register_id = cr.id
           AND s.status = 'COMPLETED'
           AND s.created_at >= COALESCE(cr.opened_at, cr.created_at)
         WHERE cr.event_id = $1
         GROUP BY cr.id
      `, [Number(eventId)]);
      for (const row of stRows) {
        shiftTotalsByReg.set(row.cash_register_id, {
          totalCents: Number(row.total_cents || 0),
          txCount: Number(row.tx_count || 0)
        });
      }
    }

    const userRole = String(req.user?.role || '').toUpperCase();
    const isAdminOrOwner = userRole === 'ADMIN' || (eventOwnerId && Number(eventOwnerId) === Number(req.user?.id));

    const enriched = registers.rows.map(r => {
      const assignedUsers = usersByReg.get(r.id) || [];
      const isAuthorized = isAdminOrOwner || assignedUsers.length === 0 || assignedUsers.some(u => Number(u.user_id) === Number(req.user?.id));
      const totals = shiftTotalsByReg.get(r.id) || { totalCents: 0, txCount: 0 };
      return {
        ...r,
        assigned_users: assignedUsers,
        is_authorized: isAuthorized,
        shift_sales_by_method: shiftMethodsByReg.get(r.id) || {},
        shift_total_sales_cents: totals.totalCents,
        shift_transactions_count: totals.txCount
      };
    });

    res.json({ ok: true, cashRegisters: enriched });
  } catch (err) {
    console.error('Error obteniendo cajas:', err);
    res.status(500).json({ ok: false, error: 'REGISTERS_ERROR', message: err.message });
  }
});

/**
 * POST /api/pos/cash-registers/:id/users
 * Asociar un usuario responsable a una caja registradora
 */
router.post('/cash-registers/:id/users', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const regId = Number(req.params.id);
    const { email, userId } = req.body;

    const { rows: regRows } = await db.query(
      `SELECT cr.id, e.created_by_user_id
         FROM pos_cash_registers cr
         JOIN events e ON e.id = cr.event_id
        WHERE cr.id = $1
        LIMIT 1`,
      [regId]
    );
    if (!regRows.length) return res.status(404).json({ ok: false, message: 'Caja no encontrada.' });

    const userRole = String(req.user?.role || '').toUpperCase();
    if (userRole !== 'ADMIN' && userRole !== 'SUPERVISOR' && Number(regRows[0].created_by_user_id) !== Number(req.user?.id)) {
      return res.status(403).json({ ok: false, message: 'Solo el dueño del evento o administrador puede asignar responsables.' });
    }

    let targetUser = null;
    if (userId) {
      const uRes = await db.query(`SELECT id, name, email FROM users WHERE id = $1 LIMIT 1`, [Number(userId)]);
      targetUser = uRes.rows[0] || null;
    } else if (email && String(email).trim()) {
      const uRes = await db.query(`SELECT id, name, email FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`, [String(email).trim()]);
      targetUser = uRes.rows[0] || null;
    }

    if (!targetUser) {
      return res.status(404).json({ ok: false, message: 'Usuario no encontrado. Verifica el correo.' });
    }

    await db.query(
      `INSERT INTO pos_cash_register_users (cash_register_id, user_id)
       VALUES ($1, $2)
       ON CONFLICT (cash_register_id, user_id) DO NOTHING`,
      [regId, targetUser.id]
    );

    res.json({ ok: true, user: { user_id: targetUser.id, name: targetUser.name, email: targetUser.email } });
  } catch (err) {
    console.error('Error asociando responsable a caja:', err);
    res.status(500).json({ ok: false, message: err.message });
  }
});

/**
 * DELETE /api/pos/cash-registers/:id/users/:userId
 * Desasociar un usuario responsable de una caja registradora
 */
router.delete('/cash-registers/:id/users/:userId', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const regId = Number(req.params.id);
    const targetUserId = Number(req.params.userId);

    const { rows: regRows } = await db.query(
      `SELECT cr.id, e.created_by_user_id
         FROM pos_cash_registers cr
         JOIN events e ON e.id = cr.event_id
        WHERE cr.id = $1
        LIMIT 1`,
      [regId]
    );
    if (!regRows.length) return res.status(404).json({ ok: false, message: 'Caja no encontrada.' });

    const userRole = String(req.user?.role || '').toUpperCase();
    if (userRole !== 'ADMIN' && userRole !== 'SUPERVISOR' && Number(regRows[0].created_by_user_id) !== Number(req.user?.id)) {
      return res.status(403).json({ ok: false, message: 'Solo el dueño del evento o administrador puede quitar responsables.' });
    }

    await db.query(
      `DELETE FROM pos_cash_register_users WHERE cash_register_id = $1 AND user_id = $2`,
      [regId, targetUserId]
    );

    res.json({ ok: true });
  } catch (err) {
    console.error('Error quitando responsable de caja:', err);
    res.status(500).json({ ok: false, message: err.message });
  }
});

/**
 * POST /api/pos/cash-registers
 * Crear una nueva caja registradora en barra
 */
router.post('/cash-registers', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { eventId, name, location, warehouseId } = req.body;
    if (!eventId || !name) {
      return res.status(400).json({ ok: false, message: 'eventId y name son requeridos.' });
    }

    const whId = warehouseId && Number(warehouseId) > 0 ? Number(warehouseId) : null;
    if (whId) {
      const whRes = await db.query('SELECT id FROM pos_warehouses WHERE id = $1 AND event_id = $2 LIMIT 1', [whId, Number(eventId)]);
      if (!whRes.rows.length) {
        return res.status(400).json({ ok: false, message: 'La bodega seleccionada no pertenece a este evento.' });
      }
    }

    const ins = await db.query(`
      INSERT INTO pos_cash_registers (event_id, name, location, warehouse_id, is_open)
      VALUES ($1, $2, $3, $4, false)
      RETURNING *
    `, [Number(eventId), name.trim(), location ? location.trim() : null, whId]);

    res.json({ ok: true, cashRegister: ins.rows[0] });
  } catch (err) {
    console.error('Error creando caja:', err);
    res.status(500).json({ ok: false, error: 'CREATE_REGISTER_ERROR', message: err.message });
  }
});

/**
 * PATCH /api/pos/cash-registers/:id/warehouse
 * Asociar o cambiar la bodega de inventario de una caja registradora
 */
router.patch('/cash-registers/:id/warehouse', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const regId = Number(req.params.id);
    const { warehouseId } = req.body;
    const whId = warehouseId && Number(warehouseId) > 0 ? Number(warehouseId) : null;

    const regRes = await db.query('SELECT id, event_id FROM pos_cash_registers WHERE id = $1 LIMIT 1', [regId]);
    if (!regRes.rows.length) {
      return res.status(404).json({ ok: false, message: 'Caja no encontrada.' });
    }

    if (whId) {
      const whRes = await db.query(
        'SELECT id FROM pos_warehouses WHERE id = $1 AND event_id = $2 LIMIT 1',
        [whId, Number(regRes.rows[0].event_id)]
      );
      if (!whRes.rows.length) {
        return res.status(400).json({ ok: false, message: 'La bodega seleccionada no pertenece a este evento.' });
      }
    }

    const up = await db.query(
      'UPDATE pos_cash_registers SET warehouse_id = $1 WHERE id = $2 RETURNING *',
      [whId, regId]
    );

    res.json({ ok: true, cashRegister: up.rows[0] });
  } catch (err) {
    console.error('Error asignando bodega a caja:', err);
    res.status(500).json({ ok: false, error: 'ASSIGN_WAREHOUSE_ERROR', message: err.message });
  }
});

/**
 * POST /api/pos/cash-registers/open
 * Apertura de caja con base inicial en efectivo
 */
router.post('/cash-registers/open', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const { cashRegisterId, openingBalanceCop } = req.body;
    const userId = req.user.id;

    if (!cashRegisterId) {
      return res.status(400).json({ ok: false, message: 'cashRegisterId es requerido.' });
    }

    const balanceCents = Math.round(Number(openingBalanceCop || 0) * 100);

    const result = await db.withTransaction(async (client) => {
      await assertRegisterAccess(client, cashRegisterId, req.user);

      const up = await client.query(`
        UPDATE pos_cash_registers
        SET is_open = true,
            opening_balance_cents = $1,
            current_balance_cents = $1,
            opened_by = $2,
            opened_at = NOW(),
            closed_by = NULL,
            closed_at = NULL
        WHERE id = $3
        RETURNING *
      `, [balanceCents, userId, Number(cashRegisterId)]);

      if (!up.rows.length) throw new Error('Caja no encontrada.');

      // Registrar movimiento de apertura
      await client.query(`
        INSERT INTO pos_cash_movements (cash_register_id, user_id, movement_type, amount_cents, reason)
        VALUES ($1, $2, 'OPENING', $3, 'Apertura de turno con base en efectivo')
      `, [Number(cashRegisterId), userId, balanceCents]);

      return up.rows[0];
    });

    res.json({ ok: true, cashRegister: result });
  } catch (err) {
    console.error('Error abriendo caja:', err);
    res.status(500).json({ ok: false, error: 'OPEN_REGISTER_ERROR', message: err.message });
  }
});

/**
 * POST /api/pos/cash-registers/movement
 * Movimiento manual de efectivo: ingreso o retiro parcial/arqueo
 */
router.post('/cash-registers/movement', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const { cashRegisterId, movementType, amountCop, reason } = req.body;
    const userId = req.user.id;

    if (!cashRegisterId || !movementType || !amountCop) {
      return res.status(400).json({ ok: false, message: 'cashRegisterId, movementType y amountCop son requeridos.' });
    }

    const amountCents = Math.round(Number(amountCop) * 100);
    const multiplier = movementType === 'CASH_OUT' ? -1 : 1;

    const result = await db.withTransaction(async (client) => {
      await assertRegisterAccess(client, cashRegisterId, req.user);

      const regRes = await client.query('SELECT * FROM pos_cash_registers WHERE id = $1 FOR UPDATE', [Number(cashRegisterId)]);
      if (!regRes.rows.length) throw new Error('Caja no encontrada.');

      const reg = regRes.rows[0];
      const newBalance = reg.current_balance_cents + (amountCents * multiplier);

      if (newBalance < 0 && movementType === 'CASH_OUT') {
        throw new Error('El monto del retiro supera el saldo disponible en caja.');
      }

      await client.query(`
        UPDATE pos_cash_registers
        SET current_balance_cents = $1
        WHERE id = $2
      `, [newBalance, Number(cashRegisterId)]);

      const mov = await client.query(`
        INSERT INTO pos_cash_movements (cash_register_id, user_id, movement_type, amount_cents, reason)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING *
      `, [Number(cashRegisterId), userId, movementType, amountCents, reason || 'Movimiento de efectivo']);

      return { movement: mov.rows[0], newBalanceCents: newBalance };
    });

    res.json({ ok: true, data: result });
  } catch (err) {
    console.error('Error en movimiento de efectivo:', err);
    res.status(500).json({ ok: false, error: 'MOVEMENT_ERROR', message: err.message });
  }
});

/**
 * POST /api/pos/session/heartbeat
 * Latido de sesión activa: verifica vigencia, emite refresh silencioso si < 30 min
 */
router.post('/session/heartbeat', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'PARKING_STAFF', 'STAFF']), async (req, res) => {
  try {
    const remainingMin = req.tokenRemainingMinutes || 60;
    let refreshedToken = null;

    // Si quedan menos de 30 minutos, renovar el token automáticamente
    if (remainingMin <= 30) {
      const user = req.user;
      refreshedToken = jwt.sign(
        {
          id: user.id,
          role: user.role,
          email: user.email,
          eventId: user.eventId
        },
        jwtSecret,
        { expiresIn: '4h' }
      );
    }

    res.json({
      ok: true,
      remainingMinutes: remainingMin,
      needsRefresh: remainingMin <= 30,
      refreshedToken
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'HEARTBEAT_ERROR', message: err.message });
  }
});

/**
 * POST /api/pos/session/close
 * Cierre preventivo / de turno de caja y sesión
 */
/**
 * Handler compartido para cierre formal o arqueo preventivo de caja.
 * Montado en POST /api/pos/session/close y POST /api/pos/cash-registers/close
 */
async function handleCloseOrAuditRegister(req, res) {
  try {
    const {
      cashRegisterId,
      physicalCashReportedCop,
      reportedCashCop,
      notes,
      isPreventive
    } = req.body;
    const userId = req.user.id;

    if (!cashRegisterId) {
      return res.status(400).json({ ok: false, message: 'cashRegisterId es requerido.' });
    }

    const reportedInput = physicalCashReportedCop ?? reportedCashCop ?? 0;
    const reportedNum = Number(reportedInput);
    if (!Number.isFinite(reportedNum) || reportedNum < 0) {
      return res.status(400).json({ ok: false, message: 'El monto de efectivo reportado no es válido.' });
    }
    const reportedCents = Math.round(reportedNum * 100);
    const preventiveFlag = Boolean(isPreventive);

    const summary = await db.withTransaction(async (client) => {
      await assertRegisterAccess(client, cashRegisterId, req.user);

      const regRes = await client.query(
        'SELECT * FROM pos_cash_registers WHERE id = $1 FOR UPDATE',
        [Number(cashRegisterId)]
      );
      if (!regRes.rows.length) {
        const err = new Error('Caja no encontrada.');
        err.status = 404;
        throw err;
      }
      const reg = regRes.rows[0];
      const shiftStart = reg.opened_at || reg.created_at;

      // Ventas totales de esta caja durante el turno abierto (soporta pagos mixtos)
      const salesTotalRes = await client.query(`
        SELECT COUNT(id)::int AS tx_count,
               COALESCE(SUM(total_cents), 0)::bigint AS total_cents
        FROM pos_sales
        WHERE cash_register_id = $1
          AND created_at >= $2
          AND status = 'COMPLETED'
      `, [Number(cashRegisterId), shiftStart]);

      const salesRes = await client.query(`
        SELECT COALESCE(sp.payment_method, s.payment_method) AS payment_method,
               COUNT(DISTINCT s.id)::int AS tx_count,
               COALESCE(SUM(COALESCE(sp.amount_cents, s.total_cents)), 0)::bigint AS total_cents
        FROM pos_sales s
        LEFT JOIN pos_sale_payments sp ON sp.sale_id = s.id
        WHERE s.cash_register_id = $1
          AND s.created_at >= $2
          AND s.status = 'COMPLETED'
        GROUP BY COALESCE(sp.payment_method, s.payment_method)
      `, [Number(cashRegisterId), shiftStart]);

      // Movimientos manuales de efectivo durante el turno
      const movRes = await client.query(`
        SELECT movement_type,
               COALESCE(SUM(amount_cents), 0)::bigint AS total_cents
        FROM pos_cash_movements
        WHERE cash_register_id = $1
          AND created_at >= $2
          AND movement_type IN ('CASH_IN', 'CASH_OUT')
        GROUP BY movement_type
      `, [Number(cashRegisterId), shiftStart]);

      let manualCashInCents = 0;
      let manualCashOutCents = 0;
      movRes.rows.forEach(m => {
        if (m.movement_type === 'CASH_IN') manualCashInCents = Number(m.total_cents || 0);
        if (m.movement_type === 'CASH_OUT') manualCashOutCents = Number(m.total_cents || 0);
      });

      const salesByMethod = {};
      const totalSalesCents = Number(salesTotalRes.rows[0]?.total_cents || 0);
      const transactionsCount = Number(salesTotalRes.rows[0]?.tx_count || 0);
      let cashSalesCents = 0;

      salesRes.rows.forEach(r => {
        const methodTotalCents = Number(r.total_cents || 0);
        const methodTxCount = Number(r.tx_count || 0);
        salesByMethod[r.payment_method] = {
          totalCents: methodTotalCents,
          totalCop: Math.round(methodTotalCents / 100),
          txCount: methodTxCount
        };
        if (r.payment_method === 'EFECTIVO') {
          cashSalesCents += methodTotalCents;
        }
      });

      const expectedCashCents = Number(reg.current_balance_cents || 0);
      const differenceCents = reportedCents - expectedCashCents;
      const closingStatus = differenceCents === 0 ? 'CUADRADO' : (differenceCents > 0 ? 'SOBRANTE' : 'FALTANTE');

      // Guardar registro general de cierre / arqueo
      const insClosing = await client.query(`
        INSERT INTO pos_cash_closings (
          event_id,
          cash_register_id,
          register_name,
          closed_by_user_id,
          opened_by_user_id,
          opened_at,
          closed_at,
          is_preventive,
          opening_balance_cents,
          total_sales_cents,
          transactions_count,
          sales_by_method,
          cash_sales_cents,
          manual_cash_in_cents,
          manual_cash_out_cents,
          expected_cash_cents,
          reported_cash_cents,
          difference_cents,
          status,
          notes
        )
        VALUES ($1,$2,$3,$4,$5,$6,NOW(),$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19)
        RETURNING id, closed_at
      `, [
        reg.event_id,
        reg.id,
        reg.name,
        userId,
        reg.opened_by || null,
        reg.opened_at || null,
        preventiveFlag,
        Number(reg.opening_balance_cents || 0),
        totalSalesCents,
        transactionsCount,
        JSON.stringify(salesByMethod),
        cashSalesCents,
        manualCashInCents,
        manualCashOutCents,
        expectedCashCents,
        reportedCents,
        differenceCents,
        closingStatus,
        notes || null
      ]);

      const closingRow = insClosing.rows[0];

      // Si no es solo auditoría preventiva, cerrar formalmente la caja
      if (!preventiveFlag) {
        await client.query(`
          UPDATE pos_cash_registers
          SET is_open = false,
              closed_by = $1,
              closed_at = NOW()
          WHERE id = $2
        `, [userId, Number(cashRegisterId)]);

        await client.query(`
          INSERT INTO pos_cash_movements (cash_register_id, user_id, movement_type, amount_cents, reason)
          VALUES ($1, $2, 'CLOSING', $3, $4)
        `, [
          Number(cashRegisterId),
          userId,
          reportedCents,
          `Cierre de caja #${closingRow.id} (${closingStatus}). Diferencia: $${Math.round(differenceCents / 100)}. Notas: ${notes || 'Ninguna'}`
        ]);
      }

      return {
        closingId: Number(closingRow.id),
        registerId: reg.id,
        registerName: reg.name,
        openedAt: reg.opened_at || null,
        closedAt: closingRow.closed_at,
        openingBalanceCop: Math.round(Number(reg.opening_balance_cents || 0) / 100),
        totalSalesCop: Math.round(totalSalesCents / 100),
        transactionsCount,
        salesByMethod,
        cashSalesCop: Math.round(cashSalesCents / 100),
        manualCashInCop: Math.round(manualCashInCents / 100),
        manualCashOutCop: Math.round(manualCashOutCents / 100),
        expectedCashCop: Math.round(expectedCashCents / 100),
        reportedCashCop: Math.round(reportedCents / 100),
        differenceCop: Math.round(differenceCents / 100),
        status: closingStatus,
        notes: notes || null,
        isPreventive: preventiveFlag
      };
    });

    res.json({ ok: true, closingId: summary.closingId, summary });
  } catch (err) {
    console.error('Error cerrando caja:', err);
    res.status(err.status || 500).json({ ok: false, error: 'CLOSE_REGISTER_ERROR', message: err.message });
  }
}

router.post('/session/close', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), handleCloseOrAuditRegister);
router.post('/cash-registers/close', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), handleCloseOrAuditRegister);

/**
 * GET /api/pos/cash-closings/:eventId
 * Historial de cierres y arqueos registrados para el evento
 */
router.get('/cash-closings/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const { rows } = await db.query(`
      SELECT c.*,
             u_closed.name AS closed_by_name,
             u_closed.email AS closed_by_email,
             u_opened.name AS opened_by_name
        FROM pos_cash_closings c
        LEFT JOIN users u_closed ON u_closed.id = c.closed_by_user_id
        LEFT JOIN users u_opened ON u_opened.id = c.opened_by_user_id
       WHERE c.event_id = $1
       ORDER BY c.closed_at DESC
       LIMIT 100
    `, [eventId]);

    res.json({ ok: true, closings: rows });
  } catch (err) {
    console.error('Error obteniendo historial de cierres:', err);
    res.status(500).json({ ok: false, error: 'CLOSINGS_ERROR', message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. REGISTRO DE VENTAS Y SINCRONIZACIÓN OFFLINE-FIRST
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Función auxiliar para procesar una venta y descontar inventario atómicamente
 */
async function processSaleAtomic(client, saleData, userId, userObj = null) {
  const {
    offlineUuid,
    eventId,
    cashRegisterId,
    paymentMethod,
    items, // [{ productId, quantity, unitPriceCop }]
    totalCop,
    receivedAmountCop,
    notes,
    rfidUid,
    waiterId
  } = saleData;

  if (!cashRegisterId) {
    const err = new Error('Debes seleccionar una caja abierta para registrar ventas.');
    err.status = 400;
    throw err;
  }

  if (userObj) {
    await assertRegisterAccess(client, cashRegisterId, userObj);
  }

  const regCheck = await client.query(
    'SELECT id, is_open, name, warehouse_id FROM pos_cash_registers WHERE id = $1 FOR UPDATE',
    [Number(cashRegisterId)]
  );
  if (!regCheck.rows.length) {
    const err = new Error('Caja no encontrada.');
    err.status = 404;
    throw err;
  }
  if (!regCheck.rows[0].is_open) {
    const err = new Error('La caja seleccionada está cerrada. Debes abrirla antes de registrar ventas.');
    err.status = 400;
    throw err;
  }
  const saleWarehouseId = regCheck.rows[0].warehouse_id ? Number(regCheck.rows[0].warehouse_id) : null;

  // Configuración del evento (mesero obligatorio, permitir stock negativo)
  const settingsRes = await client.query(
    'SELECT * FROM pos_settings WHERE event_id = $1',
    [Number(eventId)]
  );
  const requireWaiter = Boolean(settingsRes.rows[0]?.require_waiter_on_sale);
  const allowNegativeStock = Boolean(settingsRes.rows[0]?.allow_negative_stock);
  const saleWaiterId = (waiterId !== undefined && waiterId !== null && String(waiterId).trim() !== '')
    ? Number(waiterId)
    : null;

  if (requireWaiter && (!saleWaiterId || !Number.isFinite(saleWaiterId))) {
    const err = new Error('Debes seleccionar un mesero para registrar esta venta.');
    err.status = 400;
    throw err;
  }

  if (saleWaiterId !== null) {
    if (!Number.isFinite(saleWaiterId)) {
      const err = new Error('El identificador del mesero no es válido.');
      err.status = 400;
      throw err;
    }
    const wRes = await client.query(
      'SELECT id, is_active FROM pos_waiters WHERE id = $1 AND event_id = $2',
      [saleWaiterId, Number(eventId)]
    );
    if (!wRes.rows.length || !wRes.rows[0].is_active) {
      const err = new Error('El mesero seleccionado no existe o está inactivo.');
      err.status = 400;
      throw err;
    }
  }

  const totalCents = Math.round(Number(totalCop) * 100);
  const receivedCents = Math.round(Number(receivedAmountCop || totalCop) * 100);

  // Normalizar formas de pago (una o varias)
  const ALLOWED_METHODS = new Set(['EFECTIVO', 'TARJETA', 'TRANSFERENCIA', 'RFID_CASHLESS']);
  let normalizedPayments = [];
  let salePaymentMethod = 'EFECTIVO';

  if (Array.isArray(saleData.payments) && saleData.payments.length > 0) {
    const methodTotals = new Map();
    for (const p of saleData.payments) {
      const m = String(p?.method || '').toUpperCase().trim();
      const amountCents = Math.round(Number(p?.amountCop || 0) * 100);
      if (amountCents <= 0) continue;
      if (!ALLOWED_METHODS.has(m)) {
        const err = new Error(`Forma de pago inválida: ${m}`);
        err.status = 400;
        throw err;
      }
      methodTotals.set(m, (methodTotals.get(m) || 0) + amountCents);
    }

    normalizedPayments = Array.from(methodTotals.entries()).map(([method, amountCents]) => ({ method, amountCents }));
    const paymentsSum = normalizedPayments.reduce((acc, p) => acc + p.amountCents, 0);

    if (!normalizedPayments.length || paymentsSum !== totalCents) {
      const err = new Error('La suma de las formas de pago debe ser igual al total de la venta.');
      err.status = 400;
      throw err;
    }

    salePaymentMethod = normalizedPayments.length > 1 ? 'MIXTO' : normalizedPayments[0].method;
  } else {
    const singleMethod = String(paymentMethod || 'EFECTIVO').toUpperCase().trim();
    if (!ALLOWED_METHODS.has(singleMethod)) {
      const err = new Error(`Forma de pago inválida: ${singleMethod}`);
      err.status = 400;
      throw err;
    }
    normalizedPayments = [{ method: singleMethod, amountCents: totalCents }];
    salePaymentMethod = singleMethod;
  }

  const rfidAmountCents = normalizedPayments
    .filter(p => p.method === 'RFID_CASHLESS')
    .reduce((acc, p) => acc + p.amountCents, 0);
  const cashAmountCents = normalizedPayments
    .filter(p => p.method === 'EFECTIVO')
    .reduce((acc, p) => acc + p.amountCents, 0);

  const saleReceivedCents = salePaymentMethod === 'EFECTIVO' ? receivedCents : totalCents;
  const changeCents = salePaymentMethod === 'EFECTIVO' && cashAmountCents > 0
    ? Math.max(0, receivedCents - cashAmountCents)
    : 0;

  // 1. Si hay pago con RFID Cashless, validar y debitar solo la porción RFID
  let rfidWalletId = null;
  if (rfidAmountCents > 0) {
    if (!rfidUid || !String(rfidUid).trim()) {
      const err = new Error('Debes indicar la pulsera RFID para cobrar con saldo Cashless.');
      err.status = 400;
      throw err;
    }

    const walletRes = await client.query(`
      SELECT * FROM pos_rfid_wallets 
      WHERE event_id = $1 AND rfid_uid = $2 AND is_active = true 
      FOR UPDATE
    `, [Number(eventId), String(rfidUid).trim()]);

    if (!walletRes.rows.length) {
      const err = new Error(`Pulsera RFID (${rfidUid}) no registrada o inactiva.`);
      err.status = 400;
      throw err;
    }

    const wallet = walletRes.rows[0];
    if (wallet.balance_cents < rfidAmountCents) {
      const err = new Error(`Saldo insuficiente en pulsera RFID. Saldo actual: $${Math.round(wallet.balance_cents / 100)}, Requerido: $${Math.round(rfidAmountCents / 100)}`);
      err.status = 400;
      throw err;
    }

    rfidWalletId = wallet.id;
    const newBal = wallet.balance_cents - rfidAmountCents;

    await client.query(`
      UPDATE pos_rfid_wallets SET balance_cents = $1 WHERE id = $2
    `, [newBal, wallet.id]);

    await client.query(`
      INSERT INTO pos_rfid_transactions (wallet_id, type, amount_cents, balance_before_cents, balance_after_cents, created_by)
      VALUES ($1, 'DEBIT', $2, $3, $4, $5)
    `, [wallet.id, rfidAmountCents, wallet.balance_cents, newBal, userId]);
  }

  // 2. Insertar venta
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const safeOfflineUuid = offlineUuid && uuidRegex.test(String(offlineUuid)) ? String(offlineUuid) : null;

  const insSale = await client.query(`
    INSERT INTO pos_sales (
      offline_uuid, event_id, cashier_id, cash_register_id, warehouse_id, waiter_id, payment_method,
      total_cents, received_amount_cents, change_amount_cents, status, synced, notes
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'COMPLETED', true, $11)
    ON CONFLICT (offline_uuid) DO NOTHING
    RETURNING id
  `, [
    safeOfflineUuid,
    Number(eventId),
    userId,
    Number(cashRegisterId),
    saleWarehouseId,
    saleWaiterId,
    salePaymentMethod,
    totalCents,
    saleReceivedCents,
    changeCents,
    notes || null
  ]);

  // Si fue un duplicado offline, retornar
  if (!insSale.rows.length) {
    return { duplicate: true, offlineUuid };
  }

  const saleId = insSale.rows[0].id;

  // 2.1 Insertar desglose de formas de pago
  for (const p of normalizedPayments) {
    await client.query(`
      INSERT INTO pos_sale_payments (sale_id, payment_method, amount_cents)
      VALUES ($1, $2, $3)
    `, [saleId, p.method, p.amountCents]);
  }

  // 3. Procesar ítems y descontar inventario
  const soldProductIds = [];
  for (const item of items) {
    const itemSubtotalCents = Math.round(Number(item.quantity) * Number(item.unitPriceCop) * 100);

    // Obtener datos del producto
    const pRes = await client.query('SELECT * FROM pos_products WHERE id = $1 FOR UPDATE', [Number(item.productId)]);
    if (!pRes.rows.length) continue;
    const prod = pRes.rows[0];

    await client.query(`
      INSERT INTO pos_sale_items (sale_id, product_id, product_name, quantity, unit_price_cents, subtotal_cents)
      VALUES ($1, $2, $3, $4, $5, $6)
    `, [
      saleId,
      prod.id,
      prod.name,
      Number(item.quantity),
      Math.round(Number(item.unitPriceCop) * 100),
      itemSubtotalCents
    ]);

    // Descuento de inventario
    if (prod.is_recipe) {
      // Descontar insumos de la receta
      const recs = await client.query('SELECT * FROM pos_recipes WHERE product_id = $1', [prod.id]);
      for (const rec of recs.rows) {
        const requiredQty = Number(rec.quantity) * Number(item.quantity);
        await client.query(`
          UPDATE pos_ingredients
          SET stock_current = stock_current - $1
          WHERE id = $2
        `, [requiredQty, rec.ingredient_id]);
      }
    } else {
      // Validar disponibilidad de stock antes de descontar si no se permite stock negativo
      if (!allowNegativeStock) {
        if (saleWarehouseId) {
          const wsCheck = await client.query(
            `SELECT stock_current FROM pos_warehouse_stock WHERE warehouse_id = $1 AND product_id = $2 FOR UPDATE`,
            [saleWarehouseId, prod.id]
          );
          const available = Number(wsCheck.rows[0]?.stock_current ?? 0);
          if (available < Number(item.quantity)) {
            const err = new Error(`Stock insuficiente en bodega para "${prod.name}". Disponible: ${available} und, solicitado: ${Number(item.quantity)} und.`);
            err.status = 400;
            throw err;
          }
        } else {
          const available = Number(prod.stock_current ?? 0);
          if (available < Number(item.quantity)) {
            const err = new Error(`Stock insuficiente para "${prod.name}". Disponible: ${available} und, solicitado: ${Number(item.quantity)} und.`);
            err.status = 400;
            throw err;
          }
        }
      }

      // Descontar de la bodega asociada a la caja (si existe) y del stock global del producto
      if (saleWarehouseId) {
        await client.query(`
          INSERT INTO pos_warehouse_stock (warehouse_id, product_id, stock_current, stock_minimum_alert, updated_at)
          VALUES ($1, $2, -($3::integer), $4, NOW())
          ON CONFLICT (warehouse_id, product_id)
          DO UPDATE SET stock_current = pos_warehouse_stock.stock_current - ($3::integer), updated_at = NOW()
        `, [saleWarehouseId, prod.id, Number(item.quantity), Number(prod.stock_minimum_alert || 5)]);
      }

      await client.query(`
        UPDATE pos_products
        SET stock_current = stock_current - $1, updated_at = NOW()
        WHERE id = $2
      `, [Number(item.quantity), prod.id]);

      soldProductIds.push(prod.id);
    }
  }

  // 4. Si hubo porción en efectivo, sumar únicamente esa porción al saldo actual de la caja
  if (cashAmountCents > 0 && cashRegisterId) {
    await client.query(`
      UPDATE pos_cash_registers
      SET current_balance_cents = current_balance_cents + $1
      WHERE id = $2
    `, [cashAmountCents, Number(cashRegisterId)]);
  }

  return {
    saleId,
    totalCents,
    changeCents,
    paymentMethod: salePaymentMethod,
    payments: normalizedPayments,
    waiterId: saleWaiterId,
    warehouseId: saleWarehouseId,
    soldProductIds: Array.from(new Set(soldProductIds))
  };
}

/**
 * Normaliza uno o varios teléfonos (string separado por comas/espacios/saltos o array)
 * devolviendo un arreglo único de dígitos con al menos 10 caracteres.
 */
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
  return list.length > 0 ? list.join(',') : null;
}

/**
 * Envío automático de alertas de stock bajo (por bodega o global) con cooldown de 30 minutos.
 * Nunca debe lanzar errores ni afectar la respuesta de una venta.
 */
async function triggerAutoLowStockAlerts({ eventId, warehouseId = null, soldProductIds = [] }) {
  try {
    const eid = Number(eventId);
    const uniqueProductIds = Array.from(new Set((soldProductIds || []).map(Number).filter(Number.isFinite)));
    if (!eid || !uniqueProductIds.length) return;

    const [eventRes, settingsRes] = await Promise.all([
      db.query('SELECT name FROM events WHERE id = $1', [eid]),
      db.query('SELECT * FROM pos_settings WHERE event_id = $1', [eid])
    ]);

    const settings = settingsRes.rows[0];
    if (!settings || settings.auto_stock_alerts === false) return;

    const stockRecipients = parsePhoneList(settings.whatsapp_stock_phone);
    const recipients = stockRecipients.length > 0
      ? stockRecipients
      : parsePhoneList(settings.whatsapp_general_phone);
    if (!recipients.length) return;

    const eventName = eventRes.rows[0]?.name || 'CloudTickets Evento';
    const whIdNum = warehouseId ? Number(warehouseId) : null;
    const whKey = whIdNum ? String(whIdNum) : '';

    for (const prodId of uniqueProductIds) {
      let alertRow = null;
      if (whIdNum) {
        const wsRes = await db.query(
          `SELECT ws.warehouse_id, w.name AS warehouse_name, p.id AS product_id, p.name AS product_name,
                  ws.stock_current, ws.stock_minimum_alert
             FROM pos_warehouse_stock ws
             JOIN pos_warehouses w ON w.id = ws.warehouse_id
             JOIN pos_products p ON p.id = ws.product_id
            WHERE ws.warehouse_id = $1
              AND ws.product_id = $2
              AND w.event_id = $3
              AND w.is_active = true
              AND p.is_active = true
              AND p.is_recipe = false
              AND ws.stock_current <= ws.stock_minimum_alert
            LIMIT 1`,
          [whIdNum, prodId, eid]
        );
        alertRow = wsRes.rows[0] || null;
      } else {
        const pRes = await db.query(
          `SELECT NULL::integer AS warehouse_id, NULL::varchar AS warehouse_name, p.id AS product_id, p.name AS product_name,
                  p.stock_current, p.stock_minimum_alert
             FROM pos_products p
            WHERE p.id = $1
              AND p.event_id = $2
              AND p.is_active = true
              AND p.is_recipe = false
              AND p.stock_current <= p.stock_minimum_alert
            LIMIT 1`,
          [prodId, eid]
        );
        alertRow = pRes.rows[0] || null;
      }

      if (!alertRow) continue;

      // Cooldown de 30 min por (evento, producto, bodega)
      const recentRes = await db.query(
        `SELECT id
           FROM pos_whatsapp_alerts
          WHERE event_id = $1
            AND template_name = 'pos_stock_low_alert'
            AND sent_at >= NOW() - INTERVAL '30 minutes'
            AND (payload->>'productId') = $2
            AND COALESCE(payload->>'warehouseId', '') = $3
          LIMIT 1`,
        [eid, String(prodId), whKey]
      );
      if (recentRes.rows.length > 0) continue;

      const pred = await calculateNextHourStockPrediction(db, {
        eventId: eid,
        productId: prodId,
        warehouseId: whIdNum,
        currentStock: alertRow.stock_current,
        minAlert: alertRow.stock_minimum_alert
      });

      const productDisplayName = alertRow.warehouse_name
        ? `${alertRow.product_name} (${alertRow.warehouse_name})`
        : alertRow.product_name;

      const finalParams = [
        eventName,
        productDisplayName,
        String(alertRow.stock_current),
        String(alertRow.stock_minimum_alert),
        String(pred.hourlyRunRate),
        String(pred.suggestedNextHourStock)
      ];

      const sendResults = await Promise.allSettled(
        recipients.map(phone =>
          sendTemplateWhatsApp({
            to: phone,
            templateName: 'pos_stock_low_alert',
            templateLanguage: 'es',
            bodyParameters: finalParams
          })
        )
      );

      const sentTo = [];
      sendResults.forEach((r, idx) => {
        if (r.status === 'fulfilled') {
          sentTo.push(recipients[idx]);
        } else {
          console.warn(`Error enviando alerta automática a ${recipients[idx]}:`, r.reason?.response?.data || r.reason?.message);
        }
      });

      if (sentTo.length > 0) {
        await db.query(
          `INSERT INTO pos_whatsapp_alerts (event_id, alert_type, template_name, recipients, payload, status)
           VALUES ($1, 'pos_stock_low_alert', 'pos_stock_low_alert', $2, $3, 'SENT')`,
          [
            eid,
            JSON.stringify(sentTo),
            JSON.stringify({
              bodyParameters: finalParams,
              productId: String(prodId),
              warehouseId: whKey,
              warehouseName: alertRow.warehouse_name || null,
              auto: true
            })
          ]
        );
      }
    }
  } catch (err) {
    console.warn('Error en alerta automática de stock bajo:', err.response?.data || err.message);
  }
}

/**
 * POST /api/pos/sales
 * Registrar una venta en vivo desde el POS
 */
router.post('/sales', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const saleData = req.body;
    const userId = req.user.id;

    if (!saleData.eventId || !saleData.items || !saleData.items.length) {
      return res.status(400).json({ ok: false, message: 'Datos de venta incompletos.' });
    }

    const result = await db.withTransaction(async (client) => {
      return await processSaleAtomic(client, saleData, userId, req.user);
    });

    if (result && !result.duplicate && result.soldProductIds?.length) {
      triggerAutoLowStockAlerts({
        eventId: saleData.eventId,
        warehouseId: result.warehouseId,
        soldProductIds: result.soldProductIds
      });
    }

    res.json({ ok: true, data: result });
  } catch (err) {
    console.error('Error registrando venta POS:', err);
    res.status(err.status || 500).json({ ok: false, error: 'SALE_ERROR', message: err.message });
  }
});

/**
 * POST /api/pos/sync
 * Sincronización batch de ventas acumuladas offline
 */
router.post('/sync', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const { sales } = req.body; // Array de objetos de venta
    const userId = req.user.id;

    if (!Array.isArray(sales) || !sales.length) {
      return res.json({ ok: true, syncedCount: 0, duplicatesCount: 0, errors: [] });
    }

    const results = {
      syncedCount: 0,
      duplicatesCount: 0,
      errors: []
    };

    for (const sale of sales) {
      try {
        let syncOutcome = null;
        await db.withTransaction(async (client) => {
          syncOutcome = await processSaleAtomic(client, sale, userId, req.user);
          if (syncOutcome.duplicate) {
            results.duplicatesCount++;
          } else {
            results.syncedCount++;
          }
        });

        if (syncOutcome && !syncOutcome.duplicate && syncOutcome.soldProductIds?.length) {
          triggerAutoLowStockAlerts({
            eventId: sale.eventId,
            warehouseId: syncOutcome.warehouseId,
            soldProductIds: syncOutcome.soldProductIds
          });
        }
      } catch (saleErr) {
        results.errors.push({
          offlineUuid: sale.offlineUuid,
          error: saleErr.message
        });
      }
    }

    res.json({ ok: true, data: results });
  } catch (err) {
    console.error('Error en sync batch POS:', err);
    res.status(500).json({ ok: false, error: 'SYNC_ERROR', message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. CASHLESS / RFID
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/pos/rfid/:uid
 * Consultar saldo y estado de una pulsera RFID
 */
router.get('/rfid/:uid', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const { uid } = req.params;
    const { eventId } = req.query;

    const query = `
      SELECT id, rfid_uid, event_id, balance_cents, is_active, customer_name, customer_phone
      FROM pos_rfid_wallets
      WHERE event_id = $1 AND rfid_uid = $2
    `;
    const resWallet = await db.query(query, [Number(eventId), String(uid).trim()]);

    if (!resWallet.rows.length) {
      return res.status(404).json({
        ok: false,
        error: 'WALLET_NOT_FOUND',
        message: 'Pulsera RFID no vinculada o no registrada para este evento.'
      });
    }

    const wallet = resWallet.rows[0];
    res.json({
      ok: true,
      wallet: {
        ...wallet,
        balanceCop: Math.round(wallet.balance_cents / 100)
      }
    });
  } catch (err) {
    console.error('Error consultando RFID:', err);
    res.status(500).json({ ok: false, error: 'RFID_ERROR', message: err.message });
  }
});

/**
 * POST /api/pos/rfid/topup
 * Recarga de saldo a pulsera RFID (Punto de recarga Cashless)
 */
router.post('/rfid/topup', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { eventId, rfidUid, amountCop, customerName, customerPhone } = req.body;
    const userId = req.user.id;

    if (!eventId || !rfidUid || !amountCop) {
      return res.status(400).json({ ok: false, message: 'eventId, rfidUid y amountCop son requeridos.' });
    }

    const topupCents = Math.round(Number(amountCop) * 100);

    const result = await db.withTransaction(async (client) => {
      // Buscar o crear wallet
      let walletRes = await client.query(`
        SELECT * FROM pos_rfid_wallets 
        WHERE event_id = $1 AND rfid_uid = $2
        FOR UPDATE
      `, [Number(eventId), String(rfidUid).trim()]);

      let wallet = null;

      if (!walletRes.rows.length) {
        const ins = await client.query(`
          INSERT INTO pos_rfid_wallets (event_id, rfid_uid, balance_cents, customer_name, customer_phone, is_active)
          VALUES ($1, $2, $3, $4, $5, true)
          RETURNING *
        `, [Number(eventId), String(rfidUid).trim(), topupCents, customerName || null, customerPhone || null]);
        wallet = ins.rows[0];

        await client.query(`
          INSERT INTO pos_rfid_transactions (wallet_id, type, amount_cents, balance_before_cents, balance_after_cents, created_by)
          VALUES ($1, 'TOPUP', $2, 0, $2, $3)
        `, [wallet.id, topupCents, userId]);
      } else {
        wallet = walletRes.rows[0];
        const newBalance = wallet.balance_cents + topupCents;

        await client.query(`
          UPDATE pos_rfid_wallets 
          SET balance_cents = $1, 
              customer_name = COALESCE($2, customer_name), 
              customer_phone = COALESCE($3, customer_phone)
          WHERE id = $4
        `, [newBalance, customerName || null, customerPhone || null, wallet.id]);

        await client.query(`
          INSERT INTO pos_rfid_transactions (wallet_id, type, amount_cents, balance_before_cents, balance_after_cents, created_by)
          VALUES ($1, 'TOPUP', $2, $3, $4, $5)
        `, [wallet.id, topupCents, wallet.balance_cents, newBalance, userId]);

        wallet.balance_cents = newBalance;
      }

      return wallet;
    });

    res.json({
      ok: true,
      wallet: {
        ...result,
        balanceCop: Math.round(result.balance_cents / 100)
      }
    });
  } catch (err) {
    console.error('Error recargando RFID:', err);
    res.status(500).json({ ok: false, error: 'TOPUP_ERROR', message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 8. RESUMEN, REPORTES Y PREDICCIÓN DE DEMANDA EN TIEMPO REAL
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Calcula la velocidad de ventas y la predicción de stock requerido para la próxima hora
 * basándose en las ventas registradas hasta el momento.
 */
async function calculateNextHourStockPrediction(client, { eventId, productId, warehouseId = null, currentStock = 0, minAlert = 10 }) {
  const whIdNum = (warehouseId !== undefined && warehouseId !== null && String(warehouseId).trim() !== '')
    ? Number(warehouseId)
    : null;
  const params = [Number(eventId), Number(productId)];
  let warehouseFilter = '';
  if (whIdNum && Number.isFinite(whIdNum)) {
    params.push(whIdNum);
    warehouseFilter = ` AND s.warehouse_id = $${params.length}`;
  }

  const statsRes = await client.query(`
    SELECT 
      MIN(s.created_at) as first_sale_at,
      COALESCE(SUM(si.quantity), 0) as total_units_sold,
      COALESCE(SUM(CASE WHEN s.created_at >= NOW() - INTERVAL '1 hour' THEN si.quantity ELSE 0 END), 0) as last_hour_units_sold
    FROM pos_sale_items si
    JOIN pos_sales s ON si.sale_id = s.id
    WHERE s.event_id = $1 AND si.product_id = $2 AND s.status = 'COMPLETED'${warehouseFilter}
  `, params);

  const stats = statsRes.rows[0] || {};
  const totalSold = Number(stats.total_units_sold || 0);
  const lastHourSold = Number(stats.last_hour_units_sold || 0);
  const firstSaleAt = stats.first_sale_at ? new Date(stats.first_sale_at) : new Date();

  // Tiempo transcurrido en horas (mínimo 0.5 horas / 30 minutos para evitar picos distorsionados al inicio)
  const elapsedMillis = Math.max(1000, Date.now() - firstSaleAt.getTime());
  const elapsedHours = Math.max(0.5, elapsedMillis / (1000 * 60 * 60));

  // Velocidad de venta: Máximo entre el promedio horario de todo el evento y la última hora
  const averageHourlyRate = totalSold / elapsedHours;
  const peakHourlyRate = Math.max(averageHourlyRate, lastHourSold);

  // Proyección con buffer de seguridad de barra (+25% de contingencia en picos de evento)
  let suggestedNextHour = 0;
  if (peakHourlyRate > 0) {
    suggestedNextHour = Math.ceil(peakHourlyRate * 1.25);
  } else {
    // Si aún no hay ventas, sugerir al menos el umbral mínimo de seguridad de barra
    suggestedNextHour = Math.max(Number(minAlert) || 10, 10);
  }

  // Cantidad neta que la bodega debe suministrar a la barra
  const suggestedReplenishment = Math.max(0, suggestedNextHour - Number(currentStock));

  return {
    totalSold,
    lastHourSold,
    elapsedHours: Number(elapsedHours.toFixed(2)),
    hourlyRunRate: Math.round(peakHourlyRate),
    suggestedNextHourStock: suggestedNextHour,
    suggestedReplenishment
  };
}

/**
 * GET /api/pos/products/:productId/prediction
 * Consulta la predicción y ritmo de ventas para un producto en específico
 */
router.get('/products/:productId/prediction', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { productId } = req.params;
    const { eventId } = req.query;

    if (!eventId) {
      return res.status(400).json({ ok: false, message: 'eventId es requerido.' });
    }

    const pRes = await db.query('SELECT * FROM pos_products WHERE id = $1 AND event_id = $2', [Number(productId), Number(eventId)]);
    if (!pRes.rows.length) {
      return res.status(404).json({ ok: false, message: 'Producto no encontrado.' });
    }

    const prod = pRes.rows[0];
    const prediction = await calculateNextHourStockPrediction(db, {
      eventId: Number(eventId),
      productId: prod.id,
      currentStock: prod.stock_current,
      minAlert: prod.stock_minimum_alert
    });

    res.json({
      ok: true,
      productId: prod.id,
      productName: prod.name,
      currentStock: prod.stock_current,
      minimumAlert: prod.stock_minimum_alert,
      prediction
    });
  } catch (err) {
    console.error('Error calculando predicción de stock:', err);
    res.status(500).json({ ok: false, error: 'PREDICTION_ERROR', message: err.message });
  }
});

/**
 * GET /api/pos/reports/summary/:eventId
 * Resumen de ventas, desglose por forma de pago e inventario bajo con predicción horaria
 */
router.get('/reports/summary/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { eventId } = req.params;

    // Ventas totales reales (contando cada venta una sola vez aunque sea mixta)
    const totalsRes = await db.query(`
      SELECT COUNT(id)::int AS tx_count,
             COALESCE(SUM(total_cents), 0)::bigint AS total_cents
      FROM pos_sales
      WHERE event_id = $1 AND status = 'COMPLETED'
    `, [Number(eventId)]);

    const totalRevenueCents = Number(totalsRes.rows[0]?.total_cents || 0);
    const totalTransactions = Number(totalsRes.rows[0]?.tx_count || 0);

    // Desglose por forma de pago (soporta pagos mixtos)
    const salesRes = await db.query(`
      SELECT COALESCE(sp.payment_method, s.payment_method) AS payment_method,
             COUNT(DISTINCT s.id)::int AS tx_count,
             COALESCE(SUM(COALESCE(sp.amount_cents, s.total_cents)), 0)::bigint AS total_cents
      FROM pos_sales s
      LEFT JOIN pos_sale_payments sp ON sp.sale_id = s.id
      WHERE s.event_id = $1 AND s.status = 'COMPLETED'
      GROUP BY COALESCE(sp.payment_method, s.payment_method)
    `, [Number(eventId)]);

    const paymentBreakdown = {};
    salesRes.rows.forEach(r => {
      paymentBreakdown[r.payment_method] = {
        txCount: Number(r.tx_count),
        totalCop: Math.round(Number(r.total_cents) / 100)
      };
    });

    // Productos más vendidos
    const topProducts = await db.query(`
      SELECT si.product_name, 
             SUM(si.quantity) as total_units_sold,
             SUM(si.subtotal_cents) as total_revenue_cents
      FROM pos_sale_items si
      JOIN pos_sales s ON si.sale_id = s.id
      WHERE s.event_id = $1 AND s.status = 'COMPLETED'
      GROUP BY si.product_name
      ORDER BY total_units_sold DESC
      LIMIT 10
    `, [Number(eventId)]);

    // Alertas de stock bajo por bodega + fallback global para productos sin bodega asignada
    const [whLowStockRes, globalLowStockRes] = await Promise.all([
      db.query(`
        SELECT ws.warehouse_id,
               w.name AS warehouse_name,
               p.id,
               p.name,
               p.category,
               ws.stock_current,
               ws.stock_minimum_alert,
               p.stock_current AS global_stock_current
          FROM pos_warehouse_stock ws
          JOIN pos_warehouses w ON w.id = ws.warehouse_id
          JOIN pos_products p ON p.id = ws.product_id
         WHERE w.event_id = $1
           AND w.is_active = true
           AND p.event_id = $1
           AND p.is_active = true
           AND p.is_recipe = false
           AND ws.stock_current <= ws.stock_minimum_alert
         ORDER BY ws.stock_current ASC, w.name ASC, p.name ASC
      `, [Number(eventId)]),
      db.query(`
        SELECT NULL::integer AS warehouse_id,
               NULL::varchar AS warehouse_name,
               p.id,
               p.name,
               p.category,
               p.stock_current,
               p.stock_minimum_alert,
               p.stock_current AS global_stock_current
          FROM pos_products p
         WHERE p.event_id = $1
           AND p.is_active = true
           AND p.is_recipe = false
           AND p.stock_current <= p.stock_minimum_alert
           AND NOT EXISTS (
             SELECT 1
               FROM pos_warehouse_stock ws
               JOIN pos_warehouses w ON w.id = ws.warehouse_id
              WHERE ws.product_id = p.id
                AND w.event_id = $1
                AND w.is_active = true
           )
         ORDER BY p.stock_current ASC, p.name ASC
      `, [Number(eventId)])
    ]);

    const combinedLowStock = [...whLowStockRes.rows, ...globalLowStockRes.rows]
      .sort((a, b) => Number(a.stock_current) - Number(b.stock_current));

    const enrichedLowStockProds = await Promise.all(combinedLowStock.map(async (prod) => {
      const pred = await calculateNextHourStockPrediction(db, {
        eventId: Number(eventId),
        productId: prod.id,
        warehouseId: prod.warehouse_id,
        currentStock: prod.stock_current,
        minAlert: prod.stock_minimum_alert
      });
      return {
        ...prod,
        alert_key: prod.warehouse_id ? `wh_${prod.warehouse_id}_prod_${prod.id}` : `global_prod_${prod.id}`,
        scope: prod.warehouse_id ? 'WAREHOUSE' : 'GLOBAL',
        prediction: pred
      };
    }));

    const lowStockIngs = await db.query(`
      SELECT id, name, unit, stock_current, stock_minimum_alert
      FROM pos_ingredients
      WHERE event_id = $1 AND stock_current <= stock_minimum_alert
      ORDER BY stock_current ASC
    `, [Number(eventId)]);

    res.json({
      ok: true,
      summary: {
        totalRevenueCop: Math.round(totalRevenueCents / 100),
        totalTransactions,
        paymentBreakdown,
        topProducts: topProducts.rows.map(tp => ({
          name: tp.product_name,
          unitsSold: Number(tp.total_units_sold),
          revenueCop: Math.round(Number(tp.total_revenue_cents) / 100)
        })),
        lowStockAlerts: {
          products: enrichedLowStockProds,
          ingredients: lowStockIngs.rows
        }
      }
    });
  } catch (err) {
    console.error('Error generando resumen POS:', err);
    res.status(500).json({ ok: false, error: 'REPORT_ERROR', message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 9. ENVÍO Y PRUEBA DE ALERTAS WHATSAPP
// ─────────────────────────────────────────────────────────────────────────────

/**
 * POST /api/pos/alerts/send-test
 * Probar envío de plantilla WhatsApp para el módulo POS
 * Si no se pasa 'to', busca automáticamente el número configurado en pos_settings para ese tipo de alerta.
 */
router.post('/alerts/send-test', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { to, templateName, eventId, productId, warehouseId, bodyParameters } = req.body;
    if (!templateName) {
      return res.status(400).json({ ok: false, message: 'templateName es requerido.' });
    }

    let recipients = parsePhoneList(to);

    // Si no se proporcionó teléfono explícito, buscar los destinatarios configurados en pos_settings
    let eventName = 'CloudTickets Evento';
    if (eventId) {
      const eRes = await db.query('SELECT name FROM events WHERE id = $1', [Number(eventId)]);
      if (eRes.rows.length) eventName = eRes.rows[0].name;

      if (!recipients.length) {
        const sRes = await db.query('SELECT * FROM pos_settings WHERE event_id = $1', [Number(eventId)]);
        if (sRes.rows.length) {
          const s = sRes.rows[0];
          let rawField = null;
          if (templateName === 'pos_stock_low_alert' || templateName === 'pos_ingredient_low_alert') {
            rawField = parsePhoneList(s.whatsapp_stock_phone).length ? s.whatsapp_stock_phone : s.whatsapp_general_phone;
          } else if (templateName === 'pos_cash_high_alert') {
            rawField = parsePhoneList(s.whatsapp_cash_phone).length ? s.whatsapp_cash_phone : s.whatsapp_general_phone;
          } else if (templateName === 'pos_shift_close_alert') {
            rawField = parsePhoneList(s.whatsapp_closing_phone).length ? s.whatsapp_closing_phone : s.whatsapp_general_phone;
          } else if (templateName === 'pos_sales_summary_hour') {
            rawField = parsePhoneList(s.whatsapp_reports_phone).length ? s.whatsapp_reports_phone : s.whatsapp_general_phone;
          } else {
            rawField = s.whatsapp_general_phone;
          }
          recipients = parsePhoneList(rawField);
        }
      }
    }

    if (!recipients.length) {
      return res.status(400).json({
        ok: false,
        error: 'NO_PHONE_CONFIGURED',
        message: 'No se especificó un número de teléfono válido ni hay números guardados en la configuración de alertas para este evento.'
      });
    }

    let finalParams = Array.isArray(bodyParameters) ? [...bodyParameters] : [];
    let resolvedWarehouseName = null;

    // Auto-cálculo inteligente si es pos_stock_low_alert
    if (templateName === 'pos_stock_low_alert' && finalParams.length === 0) {
      if (productId && eventId && warehouseId) {
        const wsRes = await db.query(
          `SELECT ws.warehouse_id, w.name AS warehouse_name, p.id AS product_id, p.name AS product_name,
                  ws.stock_current, ws.stock_minimum_alert
             FROM pos_warehouse_stock ws
             JOIN pos_warehouses w ON w.id = ws.warehouse_id
             JOIN pos_products p ON p.id = ws.product_id
            WHERE ws.warehouse_id = $1 AND ws.product_id = $2 AND w.event_id = $3
            LIMIT 1`,
          [Number(warehouseId), Number(productId), Number(eventId)]
        );
        if (wsRes.rows.length) {
          const row = wsRes.rows[0];
          resolvedWarehouseName = row.warehouse_name;
          const pred = await calculateNextHourStockPrediction(db, {
            eventId: Number(eventId),
            productId: row.product_id,
            warehouseId: row.warehouse_id,
            currentStock: row.stock_current,
            minAlert: row.stock_minimum_alert
          });

          const productDisplayName = `${row.product_name} (${row.warehouse_name})`;
          // 6 Parámetros: [Evento, Producto (Bodega), Stock Actual, Umbral, Ritmo por Hora, Sugerido Próxima Hora]
          finalParams = [
            eventName,
            productDisplayName,
            String(row.stock_current),
            String(row.stock_minimum_alert),
            String(pred.hourlyRunRate),
            String(pred.suggestedNextHourStock)
          ];
        }
      } else if (productId && eventId) {
        const pRes = await db.query('SELECT * FROM pos_products WHERE id = $1 AND event_id = $2', [Number(productId), Number(eventId)]);
        if (pRes.rows.length) {
          const prod = pRes.rows[0];
          const pred = await calculateNextHourStockPrediction(db, {
            eventId: Number(eventId),
            productId: prod.id,
            currentStock: prod.stock_current,
            minAlert: prod.stock_minimum_alert
          });

          // 6 Parámetros: [Evento, Producto, Stock Actual, Umbral, Ritmo por Hora, Sugerido Próxima Hora]
          finalParams = [
            eventName,
            prod.name,
            String(prod.stock_current),
            String(prod.stock_minimum_alert),
            String(pred.hourlyRunRate),
            String(pred.suggestedNextHourStock)
          ];
        }
      }
      
      // Fallback para pruebas si no hay producto específico seleccionado
      if (finalParams.length === 0) {
        finalParams = [eventName, 'Aguardiente Antioqueño 750ml', '3', '15', '20', '25'];
      }
    } else if (templateName === 'pos_cash_high_alert' && finalParams.length === 0) {
      finalParams = [eventName, 'Barra Principal 01', 'Cajero Demo', '2.500.000'];
    } else if (templateName === 'pos_shift_close_alert' && finalParams.length === 0) {
      finalParams = [eventName, 'Barra Principal 01', 'Cajero Demo', '4.200.000', '4.200.000', '4.200.000', '0', 'CUADRADO'];
    } else if (templateName === 'pos_sales_summary_hour' && finalParams.length === 0) {
      finalParams = [eventName, '11:00 PM', '14.800.000', '210', '6.500.000', '8.300.000', 'Cerveza Corona', '165'];
    }

    const sendResults = await Promise.allSettled(
      recipients.map(phone =>
        sendTemplateWhatsApp({
          to: phone,
          templateName,
          templateLanguage: 'es',
          bodyParameters: finalParams
        })
      )
    );

    const sentTo = [];
    const failedTo = [];
    let firstResult = null;
    sendResults.forEach((r, idx) => {
      const phone = recipients[idx];
      if (r.status === 'fulfilled') {
        sentTo.push(phone);
        if (!firstResult) firstResult = r.value;
      } else {
        failedTo.push({
          phone,
          error: r.reason?.response?.data || r.reason?.message || 'Error desconocido'
        });
      }
    });

    if (sentTo.length === 0) {
      return res.status(500).json({
        ok: false,
        error: 'WHATSAPP_ERROR',
        message: 'No se pudo enviar el mensaje a ninguno de los destinatarios.',
        recipientsFailed: failedTo,
        details: failedTo[0]?.error
      });
    }

    // Registrar en auditoría de alertas
    if (eventId) {
      await db.query(`
        INSERT INTO pos_whatsapp_alerts (event_id, alert_type, template_name, recipients, payload, status)
        VALUES ($1, $2, $3, $4, $5, 'SENT')
      `, [
        Number(eventId),
        templateName,
        templateName,
        JSON.stringify(sentTo),
        JSON.stringify({
          bodyParameters: finalParams,
          productId: productId ? String(productId) : null,
          warehouseId: warehouseId ? String(warehouseId) : '',
          warehouseName: resolvedWarehouseName
        })
      ]).catch(e => console.warn('No se pudo registrar pos_whatsapp_alerts:', e.message));
    }

    res.json({
      ok: true,
      message: failedTo.length
        ? `Enviado a ${sentTo.length} destinatario(s), falló en ${failedTo.length}.`
        : `Mensaje de WhatsApp enviado exitosamente a ${sentTo.length} destinatario(s).`,
      recipientPhone: sentTo.join(', '),
      recipientsSent: sentTo,
      recipientsFailed: failedTo,
      parametersSent: finalParams,
      result: firstResult
    });
  } catch (err) {
    console.error('Error enviando WhatsApp POS:', err.response?.data || err.message);
    res.status(500).json({
      ok: false,
      error: 'WHATSAPP_ERROR',
      details: err.response?.data || err.message
    });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 10. CONFIGURACIÓN DEL POS Y NÚMEROS DE ALERTAS WHATSAPP
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/pos/settings/:eventId
 * Consultar la configuración del POS y teléfonos asignados por rol/tipo de alerta
 */
router.get('/settings/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { eventId } = req.params;
    let sRes = await db.query('SELECT * FROM pos_settings WHERE event_id = $1', [Number(eventId)]);
    if (!sRes.rows.length) {
      const ins = await db.query(`
        INSERT INTO pos_settings (event_id)
        VALUES ($1)
        ON CONFLICT (event_id) DO UPDATE SET updated_at = NOW()
        RETURNING *
      `, [Number(eventId)]);
      return res.json({ ok: true, settings: ins.rows[0] });
    }
    res.json({ ok: true, settings: sRes.rows[0] });
  } catch (err) {
    console.error('Error obteniendo pos_settings:', err);
    res.status(500).json({ ok: false, error: 'SETTINGS_ERROR', message: err.message });
  }
});

/**
 * PUT /api/pos/settings/:eventId
 * Guardar o actualizar números de WhatsApp y umbrales de alerta
 */
router.put('/settings/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { eventId } = req.params;
    const {
      whatsappGeneralPhone,
      whatsappStockPhone,
      whatsappCashPhone,
      whatsappClosingPhone,
      whatsappReportsPhone,
      cashAlertThresholdCop,
      autoStockAlerts,
      autoCashAlerts,
      autoClosingAlerts,
      requireWaiterOnSale,
      allowNegativeStock
    } = req.body;

    const reqWaiterParam = requireWaiterOnSale !== undefined ? Boolean(requireWaiterOnSale) : null;
    const allowNegParam = allowNegativeStock !== undefined ? Boolean(allowNegativeStock) : null;

    const up = await db.query(`
      INSERT INTO pos_settings (
        event_id,
        whatsapp_general_phone,
        whatsapp_stock_phone,
        whatsapp_cash_phone,
        whatsapp_closing_phone,
        whatsapp_reports_phone,
        cash_alert_threshold_cop,
        auto_stock_alerts,
        auto_cash_alerts,
        auto_closing_alerts,
        require_waiter_on_sale,
        allow_negative_stock,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11, false), COALESCE($12, false), NOW())
      ON CONFLICT (event_id) DO UPDATE SET
        whatsapp_general_phone = EXCLUDED.whatsapp_general_phone,
        whatsapp_stock_phone = EXCLUDED.whatsapp_stock_phone,
        whatsapp_cash_phone = EXCLUDED.whatsapp_cash_phone,
        whatsapp_closing_phone = EXCLUDED.whatsapp_closing_phone,
        whatsapp_reports_phone = EXCLUDED.whatsapp_reports_phone,
        cash_alert_threshold_cop = EXCLUDED.cash_alert_threshold_cop,
        auto_stock_alerts = EXCLUDED.auto_stock_alerts,
        auto_cash_alerts = EXCLUDED.auto_cash_alerts,
        auto_closing_alerts = EXCLUDED.auto_closing_alerts,
        require_waiter_on_sale = COALESCE($11, pos_settings.require_waiter_on_sale),
        allow_negative_stock = COALESCE($12, pos_settings.allow_negative_stock),
        updated_at = NOW()
      RETURNING *
    `, [
      Number(eventId),
      formatPhoneListForDb(whatsappGeneralPhone),
      formatPhoneListForDb(whatsappStockPhone),
      formatPhoneListForDb(whatsappCashPhone),
      formatPhoneListForDb(whatsappClosingPhone),
      formatPhoneListForDb(whatsappReportsPhone),
      Number(cashAlertThresholdCop) || 2000000,
      autoStockAlerts !== undefined ? Boolean(autoStockAlerts) : true,
      autoCashAlerts !== undefined ? Boolean(autoCashAlerts) : true,
      autoClosingAlerts !== undefined ? Boolean(autoClosingAlerts) : true,
      reqWaiterParam,
      allowNegParam
    ]);

    res.json({
      ok: true,
      settings: up.rows[0],
      message: 'Configuración de destinatarios de alertas guardada exitosamente.'
    });
  } catch (err) {
    console.error('Error actualizando pos_settings:', err);
    res.status(500).json({ ok: false, error: 'SETTINGS_UPDATE_ERROR', message: err.message });
  }
});

/**
 * PATCH /api/pos/settings/:eventId/require-waiter
 * Activar/desactivar sin sobrescribir teléfonos de WhatsApp
 */
router.patch('/settings/:eventId/require-waiter', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const requireWaiterOnSale = Boolean(req.body?.requireWaiterOnSale);

    const up = await db.query(`
      INSERT INTO pos_settings (event_id, require_waiter_on_sale, updated_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (event_id) DO UPDATE SET
        require_waiter_on_sale = EXCLUDED.require_waiter_on_sale,
        updated_at = NOW()
      RETURNING *
    `, [eventId, requireWaiterOnSale]);

    res.json({
      ok: true,
      requireWaiterOnSale: Boolean(up.rows[0].require_waiter_on_sale),
      settings: up.rows[0]
    });
  } catch (err) {
    console.error('Error actualizando require_waiter_on_sale:', err);
    res.status(500).json({ ok: false, error: 'SETTINGS_REQUIRE_WAITER_ERROR', message: err.message });
  }
});

/**
 * PATCH /api/pos/settings/:eventId/allow-negative-stock
 * Activar/desactivar permiso de ventas sin stock sin sobrescribir otros parámetros
 */
router.patch('/settings/:eventId/allow-negative-stock', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const allowNegativeStock = Boolean(req.body?.allowNegativeStock);

    const up = await db.query(`
      INSERT INTO pos_settings (event_id, allow_negative_stock, updated_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (event_id) DO UPDATE SET
        allow_negative_stock = EXCLUDED.allow_negative_stock,
        updated_at = NOW()
      RETURNING *
    `, [eventId, allowNegativeStock]);

    res.json({
      ok: true,
      allowNegativeStock: Boolean(up.rows[0].allow_negative_stock),
      settings: up.rows[0]
    });
  } catch (err) {
    console.error('Error actualizando allow_negative_stock:', err);
    res.status(500).json({ ok: false, error: 'SETTINGS_NEGATIVE_STOCK_ERROR', message: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// MESEROS (WAITERS) Y REPORTES DE VENTAS POR MESERO
// ─────────────────────────────────────────────────────────────────────────────

/**
 * GET /api/pos/waiters/:eventId
 * Listar meseros del evento + bandera requireWaiterOnSale (accesible también para BAR_STAFF)
 */
router.get('/waiters/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'BAR_STAFF', 'STAFF']), async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const [waitersRes, settingsRes] = await Promise.all([
      db.query(
        `SELECT id, event_id, name, code, phone, is_active, created_at
           FROM pos_waiters
          WHERE event_id = $1
          ORDER BY is_active DESC, name ASC`,
        [eventId]
      ),
      db.query(
        `SELECT require_waiter_on_sale
           FROM pos_settings
          WHERE event_id = $1`,
        [eventId]
      )
    ]);

    res.json({
      ok: true,
      waiters: waitersRes.rows,
      requireWaiterOnSale: Boolean(settingsRes.rows[0]?.require_waiter_on_sale)
    });
  } catch (err) {
    console.error('Error listando meseros:', err);
    res.status(500).json({ ok: false, error: 'WAITERS_LIST_ERROR', message: err.message });
  }
});

/**
 * POST /api/pos/waiters
 * Crear un nuevo mesero
 */
router.post('/waiters', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const { eventId, name, code, phone } = req.body;
    const cleanName = String(name || '').trim();
    if (!eventId || !cleanName) {
      return res.status(400).json({ ok: false, message: 'eventId y nombre del mesero son requeridos.' });
    }

    const ins = await db.query(
      `INSERT INTO pos_waiters (event_id, name, code, phone, is_active)
       VALUES ($1, $2, $3, $4, true)
       RETURNING id, event_id, name, code, phone, is_active, created_at`,
      [
        Number(eventId),
        cleanName,
        code ? String(code).trim() : null,
        phone ? String(phone).trim() : null
      ]
    );

    res.status(201).json({ ok: true, waiter: ins.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ ok: false, message: 'Ya existe un mesero con ese nombre en este evento.' });
    }
    console.error('Error creando mesero:', err);
    res.status(500).json({ ok: false, error: 'WAITER_CREATE_ERROR', message: err.message });
  }
});

/**
 * PATCH /api/pos/waiters/:id
 * Editar datos o estado activo de un mesero
 */
router.patch('/waiters/:id', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { name, code, phone, isActive } = req.body;

    const currentRes = await db.query('SELECT * FROM pos_waiters WHERE id = $1', [id]);
    if (!currentRes.rows.length) {
      return res.status(404).json({ ok: false, message: 'Mesero no encontrado.' });
    }
    const cur = currentRes.rows[0];

    const newName = name !== undefined ? String(name).trim() : cur.name;
    if (!newName) {
      return res.status(400).json({ ok: false, message: 'El nombre del mesero no puede estar vacío.' });
    }
    const newCode = code !== undefined ? (String(code).trim() || null) : cur.code;
    const newPhone = phone !== undefined ? (String(phone).trim() || null) : cur.phone;
    const newActive = isActive !== undefined ? Boolean(isActive) : cur.is_active;

    const up = await db.query(
      `UPDATE pos_waiters
          SET name = $1, code = $2, phone = $3, is_active = $4
        WHERE id = $5
        RETURNING id, event_id, name, code, phone, is_active, created_at`,
      [newName, newCode, newPhone, newActive, id]
    );

    res.json({ ok: true, waiter: up.rows[0] });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(400).json({ ok: false, message: 'Ya existe otro mesero con ese nombre en este evento.' });
    }
    console.error('Error actualizando mesero:', err);
    res.status(500).json({ ok: false, error: 'WAITER_UPDATE_ERROR', message: err.message });
  }
});

/**
 * DELETE /api/pos/waiters/:id
 * Eliminar mesero (las ventas históricas conservan waiter_id = NULL)
 */
router.delete('/waiters/:id', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const del = await db.query('DELETE FROM pos_waiters WHERE id = $1 RETURNING id', [id]);
    if (!del.rows.length) {
      return res.status(404).json({ ok: false, message: 'Mesero no encontrado.' });
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Error eliminando mesero:', err);
    res.status(500).json({ ok: false, error: 'WAITER_DELETE_ERROR', message: err.message });
  }
});

/**
 * GET /api/pos/reports/waiters/:eventId
 * Informe General y Detallado de ventas por mesero (soporta pagos mixtos)
 * Query opcional: ?waiterId=<id|unassigned>
 */
router.get('/reports/waiters/:eventId', posAuth(['ADMIN', 'SUPERVISOR', 'STAFF']), async (req, res) => {
  try {
    const eventId = Number(req.params.eventId);
    const waiterFilter = String(req.query.waiterId || '').trim();

    const [waitersRes, salesAggRes, unitsAggRes, methodsAggRes] = await Promise.all([
      db.query(
        `SELECT id, name, code, phone, is_active
           FROM pos_waiters
          WHERE event_id = $1
          ORDER BY name ASC`,
        [eventId]
      ),
      db.query(
        `SELECT s.waiter_id,
                COUNT(s.id)::int AS transactions_count,
                COALESCE(SUM(s.total_cents), 0)::bigint AS total_sales_cents
           FROM pos_sales s
          WHERE s.event_id = $1 AND s.status = 'COMPLETED'
          GROUP BY s.waiter_id`,
        [eventId]
      ),
      db.query(
        `SELECT s.waiter_id,
                COALESCE(SUM(si.quantity), 0)::int AS total_units
           FROM pos_sales s
           JOIN pos_sale_items si ON si.sale_id = s.id
          WHERE s.event_id = $1 AND s.status = 'COMPLETED'
          GROUP BY s.waiter_id`,
        [eventId]
      ),
      db.query(
        `SELECT s.waiter_id,
                COALESCE(sp.payment_method, s.payment_method) AS payment_method,
                COALESCE(SUM(COALESCE(sp.amount_cents, s.total_cents)), 0)::bigint AS total_cents
           FROM pos_sales s
           LEFT JOIN pos_sale_payments sp ON sp.sale_id = s.id
          WHERE s.event_id = $1 AND s.status = 'COMPLETED'
          GROUP BY s.waiter_id, COALESCE(sp.payment_method, s.payment_method)`,
        [eventId]
      )
    ]);

    const keyOf = (wid) => (wid === null || wid === undefined ? '__null__' : String(wid));
    const salesMap = {};
    salesAggRes.rows.forEach(r => {
      salesMap[keyOf(r.waiter_id)] = {
        transactions_count: Number(r.transactions_count || 0),
        total_sales_cents: Number(r.total_sales_cents || 0)
      };
    });

    const unitsMap = {};
    unitsAggRes.rows.forEach(r => {
      unitsMap[keyOf(r.waiter_id)] = Number(r.total_units || 0);
    });

    const methodsMap = {};
    methodsAggRes.rows.forEach(r => {
      const k = keyOf(r.waiter_id);
      if (!methodsMap[k]) methodsMap[k] = {};
      methodsMap[k][r.payment_method] = Math.round(Number(r.total_cents || 0) / 100);
    });

    const general = waitersRes.rows.map(w => {
      const k = keyOf(w.id);
      const sAgg = salesMap[k] || { transactions_count: 0, total_sales_cents: 0 };
      return {
        waiter_id: w.id,
        waiter_name: w.name,
        waiter_code: w.code,
        is_active: w.is_active,
        transactions_count: sAgg.transactions_count,
        total_units: unitsMap[k] || 0,
        total_sales_cents: sAgg.total_sales_cents,
        total_sales_cop: Math.round(sAgg.total_sales_cents / 100),
        sales_by_method: methodsMap[k] || {}
      };
    });

    general.sort((a, b) => {
      if (b.total_sales_cents !== a.total_sales_cents) return b.total_sales_cents - a.total_sales_cents;
      return a.waiter_name.localeCompare(b.waiter_name, 'es');
    });

    // Incluir cubeta de ventas sin mesero asignado si existen
    if (salesMap.__null__ && salesMap.__null__.transactions_count > 0) {
      general.push({
        waiter_id: null,
        waiter_name: 'Sin mesero asignado',
        waiter_code: null,
        is_active: true,
        transactions_count: salesMap.__null__.transactions_count,
        total_units: unitsMap.__null__ || 0,
        total_sales_cents: salesMap.__null__.total_sales_cents,
        total_sales_cop: Math.round(salesMap.__null__.total_sales_cents / 100),
        sales_by_method: methodsMap.__null__ || {}
      });
    }

    const totals = general.reduce(
      (acc, row) => ({
        transactionsCount: acc.transactionsCount + row.transactions_count,
        totalUnits: acc.totalUnits + row.total_units,
        totalSalesCop: acc.totalSalesCop + row.total_sales_cop
      }),
      { transactionsCount: 0, totalUnits: 0, totalSalesCop: 0 }
    );

    // Informe Detallado (últimas 300 ventas)
    const detailParams = [eventId];
    let detailFilterSql = '';
    if (waiterFilter === 'unassigned') {
      detailFilterSql = ' AND s.waiter_id IS NULL';
    } else if (waiterFilter && /^\d+$/.test(waiterFilter)) {
      detailParams.push(Number(waiterFilter));
      detailFilterSql = ` AND s.waiter_id = $${detailParams.length}`;
    }

    const detailRes = await db.query(
      `SELECT s.id AS sale_id,
              s.created_at,
              s.total_cents,
              s.payment_method,
              s.waiter_id,
              s.notes,
              w.name AS waiter_name,
              w.code AS waiter_code,
              r.name AS register_name,
              u.name AS cashier_name
         FROM pos_sales s
         LEFT JOIN pos_waiters w ON w.id = s.waiter_id
         LEFT JOIN pos_cash_registers r ON r.id = s.cash_register_id
         LEFT JOIN users u ON u.id = s.cashier_id
        WHERE s.event_id = $1 AND s.status = 'COMPLETED'${detailFilterSql}
        ORDER BY s.created_at DESC
        LIMIT 300`,
      detailParams
    );

    const saleIds = detailRes.rows.map(r => r.sale_id);
    const itemsBySale = {};
    const paymentsBySale = {};

    if (saleIds.length > 0) {
      const [itemsRes, paymentsRes] = await Promise.all([
        db.query(
          `SELECT sale_id, product_name, quantity, unit_price_cents, subtotal_cents
             FROM pos_sale_items
            WHERE sale_id = ANY($1::bigint[])
            ORDER BY id ASC`,
          [saleIds]
        ),
        db.query(
          `SELECT sale_id, payment_method, amount_cents
             FROM pos_sale_payments
            WHERE sale_id = ANY($1::bigint[])
            ORDER BY id ASC`,
          [saleIds]
        )
      ]);

      itemsRes.rows.forEach(it => {
        if (!itemsBySale[it.sale_id]) itemsBySale[it.sale_id] = [];
        itemsBySale[it.sale_id].push({
          product_name: it.product_name,
          quantity: Number(it.quantity || 0),
          unit_price_cop: Math.round(Number(it.unit_price_cents || 0) / 100),
          subtotal_cop: Math.round(Number(it.subtotal_cents || 0) / 100)
        });
      });

      paymentsRes.rows.forEach(p => {
        if (!paymentsBySale[p.sale_id]) paymentsBySale[p.sale_id] = [];
        paymentsBySale[p.sale_id].push({
          payment_method: p.payment_method,
          amount_cop: Math.round(Number(p.amount_cents || 0) / 100)
        });
      });
    }

    const detailed = detailRes.rows.map(s => {
      const totalCop = Math.round(Number(s.total_cents || 0) / 100);
      const payments = paymentsBySale[s.sale_id]?.length
        ? paymentsBySale[s.sale_id]
        : [{ payment_method: s.payment_method, amount_cop: totalCop }];
      return {
        sale_id: s.sale_id,
        created_at: s.created_at,
        waiter_id: s.waiter_id,
        waiter_name: s.waiter_name || 'Sin mesero asignado',
        waiter_code: s.waiter_code || null,
        register_name: s.register_name || '-',
        cashier_name: s.cashier_name || '-',
        payment_method: s.payment_method,
        payments,
        items: itemsBySale[s.sale_id] || [],
        total_cents: Number(s.total_cents || 0),
        total_cop: totalCop,
        notes: s.notes || null
      };
    });

    res.json({
      ok: true,
      report: {
        totals,
        general,
        detailed
      }
    });
  } catch (err) {
    console.error('Error generando reporte de meseros:', err);
    res.status(500).json({ ok: false, error: 'WAITERS_REPORT_ERROR', message: err.message });
  }
});

module.exports = router;
