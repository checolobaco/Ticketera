const ExcelJS = require('exceljs');
const db = require('../db');

/**
 * Servicio integral para generar plantillas de Excel y procesar importaciones masivas del POS
 */

/**
 * Normaliza textos para comparación segura
 */
function normalizeStr(str) {
  if (!str) return '';
  return String(str).trim();
}

/**
 * Convierte un valor de celda a número limpio
 */
function parseNumber(val, defaultVal = 0) {
  if (val === null || val === undefined || val === '') return defaultVal;
  if (typeof val === 'number') return isNaN(val) ? defaultVal : val;
  if (typeof val === 'object' && val.result !== undefined) {
    return parseNumber(val.result, defaultVal);
  }
  const clean = String(val).replace(/[^0-9.-]+/g, '');
  const parsed = parseFloat(clean);
  return isNaN(parsed) ? defaultVal : parsed;
}

/**
 * Convierte valor Sí/No a booleano
 */
function parseBool(val, defaultVal = true) {
  if (val === null || val === undefined || val === '') return defaultVal;
  const s = String(val).trim().toLowerCase();
  if (['si', 'sí', 'yes', 'true', '1', 's'].includes(s)) return true;
  if (['no', 'false', '0', 'n'].includes(s)) return false;
  return defaultVal;
}

/**
 * Genera la plantilla de Excel pre-cargada con ejemplos o datos reales del evento
 */
async function generateProductsTemplate({ eventId }) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'CloudTickets POS v2.2.0';
  workbook.created = new Date();

  // Consultar información del evento, sus listas de precios, bodegas y meseros existentes
  let existingLists = [];
  let existingProducts = [];
  let existingWarehouses = [];
  let existingWaiters = [];
  let eventName = 'Evento';

  if (eventId) {
    const evRes = await db.query('SELECT name FROM events WHERE id = $1', [eventId]);
    if (evRes.rows.length) eventName = evRes.rows[0].name;

    const listRes = await db.query(
      'SELECT id, name FROM pos_price_lists WHERE event_id = $1 ORDER BY id ASC',
      [eventId]
    );
    existingLists = listRes.rows;

    const whRes = await db.query(
      'SELECT id, name, location, is_active FROM pos_warehouses WHERE event_id = $1 ORDER BY id ASC',
      [eventId]
    );
    existingWarehouses = whRes.rows;

    const wtRes = await db.query(
      'SELECT id, name, code, phone, is_active FROM pos_waiters WHERE event_id = $1 ORDER BY id ASC',
      [eventId]
    );
    existingWaiters = wtRes.rows;

    const prodRes = await db.query(`
      SELECT p.id, p.name, p.category, p.barcode, p.price_cents, p.stock_current, 
             p.stock_minimum_alert, p.is_recipe, p.is_active
      FROM pos_products p
      WHERE p.event_id = $1
      ORDER BY p.id ASC
    `, [eventId]);
    existingProducts = prodRes.rows;
  }

  // Si no hay listas existentes, sugerir listas típicas de un evento masivo
  const listColumns = existingLists.length > 0 
    ? existingLists.map(l => ({ id: l.id, name: l.name, colHeader: `lista:${l.name}` }))
    : [
        { id: null, name: 'General', colHeader: 'lista:General' },
        { id: null, name: 'VIP', colHeader: 'lista:VIP' },
        { id: null, name: 'Palcos', colHeader: 'lista:Palcos' },
        { id: null, name: 'HappyHour', colHeader: 'lista:HappyHour' }
      ];

  // Si no hay bodegas existentes, sugerir 2 bodegas de ejemplo
  const warehouseColumns = existingWarehouses.length > 0
    ? existingWarehouses.map(w => ({ id: w.id, name: w.name, colHeader: `bodega:${w.name}` }))
    : [
        { id: null, name: 'Bodega Principal', colHeader: 'bodega:Bodega Principal' },
        { id: null, name: 'Barra VIP', colHeader: 'bodega:Barra VIP' }
      ];

  // ─────────────────────────────────────────────────────────────────────────────
  // HOJA 1: Productos (Incluye Precios Base y Catálogos de Precios)
  // ─────────────────────────────────────────────────────────────────────────────
  const wsProd = workbook.addWorksheet('Productos', {
    views: [{ state: 'frozen', ySplit: 1 }]
  });

  const baseHeaders = [
    { header: 'codigo_barras', key: 'barcode', width: 20 },
    { header: 'nombre', key: 'name', width: 35 },
    { header: 'categoria', key: 'category', width: 18 },
    { header: 'precio_base_cop', key: 'price_base_cop', width: 18 },
    { header: 'stock_inicial', key: 'stock', width: 15 },
    { header: 'stock_minimo_alerta', key: 'stock_alert', width: 20 },
    { header: 'es_receta', key: 'is_recipe', width: 12 },
    { header: 'activo', key: 'is_active', width: 10 }
  ];

  const dynamicHeaders = listColumns.map(lc => ({
    header: lc.colHeader,
    key: `price_list_${lc.name}`,
    width: 20
  }));

  const warehouseHeaders = warehouseColumns.map(wc => ({
    header: wc.colHeader,
    key: `warehouse_${wc.name}`,
    width: 22
  }));

  wsProd.columns = [...baseHeaders, ...dynamicHeaders, ...warehouseHeaders];

  // Estilo cabecera
  const headerRow = wsProd.getRow(1);
  headerRow.eachCell((cell, colNumber) => {
    cell.font = { bold: true, color: { argb: 'FFFFFF' }, size: 11 };
    if (colNumber <= baseHeaders.length) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '1A49C7' } }; // Azul oscuro base
    } else if (colNumber <= baseHeaders.length + dynamicHeaders.length) {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '2E7D32' } }; // Verde para catálogos de precios
    } else {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '4527A0' } }; // Índigo para bodegas
    }
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = {
      top: { style: 'thin' },
      left: { style: 'thin' },
      bottom: { style: 'medium' },
      right: { style: 'thin' }
    };
  });
  headerRow.height = 28;

  // Llenar datos: Si ya existen productos, precargarlos con sus precios y stock por bodega
  if (existingProducts.length > 0) {
    // Consultar precios por lista existentes
    const priceMap = {};
    if (existingLists.length > 0) {
      const pItemsRes = await db.query(`
        SELECT pli.product_id, pl.name as list_name, pli.price_override_cents
        FROM pos_price_list_items pli
        JOIN pos_price_lists pl ON pli.price_list_id = pl.id
        WHERE pl.event_id = $1
      `, [eventId]);
      pItemsRes.rows.forEach(r => {
        if (!priceMap[r.product_id]) priceMap[r.product_id] = {};
        priceMap[r.product_id][r.list_name] = r.price_override_cents / 100;
      });
    }

    const whStockMap = {};
    if (existingWarehouses.length > 0) {
      const wsRes = await db.query(`
        SELECT ws.product_id, w.name as wh_name, ws.stock_current
        FROM pos_warehouse_stock ws
        JOIN pos_warehouses w ON ws.warehouse_id = w.id
        WHERE w.event_id = $1
      `, [eventId]);
      wsRes.rows.forEach(r => {
        if (!whStockMap[r.product_id]) whStockMap[r.product_id] = {};
        whStockMap[r.product_id][r.wh_name] = r.stock_current;
      });
    }

    existingProducts.forEach(p => {
      const rowData = {
        barcode: p.barcode || '',
        name: p.name,
        category: p.category || 'General',
        price_base_cop: Math.round(p.price_cents / 100),
        stock: p.stock_current,
        stock_alert: p.stock_minimum_alert,
        is_recipe: p.is_recipe ? 'Sí' : 'No',
        is_active: p.is_active ? 'Sí' : 'No'
      };
      listColumns.forEach(lc => {
        const val = priceMap[p.id]?.[lc.name];
        rowData[`price_list_${lc.name}`] = val !== undefined ? val : '';
      });
      warehouseColumns.forEach(wc => {
        const val = whStockMap[p.id]?.[wc.name];
        rowData[`warehouse_${wc.name}`] = val !== undefined ? val : '';
      });
      wsProd.addRow(rowData);
    });
  } else {
    // Filas de ejemplo realistas para evento nocturno masivo
    const sampleRows = [
      {
        barcode: '7702049082344',
        name: 'Aguardiente Antioqueño 750ml',
        category: 'Licores',
        price_base_cop: 130000,
        stock: 120,
        stock_alert: 15,
        is_recipe: 'No',
        is_active: 'Sí',
        'price_list_General': 130000,
        'price_list_VIP': 150000,
        'price_list_Palcos': 160000,
        'price_list_HappyHour': 110000
      },
      {
        barcode: '7702535001221',
        name: 'Ron Medellín Añejo 750ml',
        category: 'Licores',
        price_base_cop: 140000,
        stock: 90,
        stock_alert: 10,
        is_recipe: 'No',
        is_active: 'Sí',
        'price_list_General': 140000,
        'price_list_VIP': 160000,
        'price_list_Palcos': 175000,
        'price_list_HappyHour': 125000
      },
      {
        barcode: '7702111000108',
        name: 'Cerveza Club Colombia Dorada 330ml',
        category: 'Cervezas',
        price_base_cop: 12000,
        stock: 600,
        stock_alert: 50,
        is_recipe: 'No',
        is_active: 'Sí',
        'price_list_General': 12000,
        'price_list_VIP': 15000,
        'price_list_Palcos': 15000,
        'price_list_HappyHour': 10000
      },
      {
        barcode: '',
        name: 'Mojito Cubano Clásico',
        category: 'Cócteles',
        price_base_cop: 25000,
        stock: 0,
        stock_alert: 5,
        is_recipe: 'Sí',
        is_active: 'Sí',
        'price_list_General': 25000,
        'price_list_VIP': 30000,
        'price_list_Palcos': 35000,
        'price_list_HappyHour': 20000
      },
      {
        barcode: '7702090000014',
        name: 'Agua Cristal Sin Gas 600ml',
        category: 'Bebidas',
        price_base_cop: 7000,
        stock: 400,
        stock_alert: 40,
        is_recipe: 'No',
        is_active: 'Sí',
        'price_list_General': 7000,
        'price_list_VIP': 9000,
        'price_list_Palcos': 10000,
        'price_list_HappyHour': 7000
      },
      {
        barcode: '9002490100070',
        name: 'Red Bull Energy Drink 250ml',
        category: 'Bebidas',
        price_base_cop: 18000,
        stock: 250,
        stock_alert: 25,
        is_recipe: 'No',
        is_active: 'Sí',
        'price_list_General': 18000,
        'price_list_VIP': 22000,
        'price_list_Palcos': 25000,
        'price_list_HappyHour': 16000,
        'warehouse_Bodega Principal': 150,
        'warehouse_Barra VIP': 100
      }
    ];

    sampleRows.forEach(r => {
      if (r.stock > 0 && r['warehouse_Bodega Principal'] === undefined) {
        const mainStock = Math.round(r.stock * 0.6);
        r['warehouse_Bodega Principal'] = mainStock;
        r['warehouse_Barra VIP'] = r.stock - mainStock;
      }
      wsProd.addRow(r);
    });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // HOJA 2: Recetas (Insumos que componen un producto)
  // ─────────────────────────────────────────────────────────────────────────────
  const wsRec = workbook.addWorksheet('Recetas', {
    views: [{ state: 'frozen', ySplit: 1 }]
  });

  wsRec.columns = [
    { header: 'producto_nombre', key: 'product_name', width: 35 },
    { header: 'ingrediente_nombre', key: 'ingredient_name', width: 30 },
    { header: 'cantidad', key: 'quantity', width: 15 },
    { header: 'unidad', key: 'unit', width: 15 },
    { header: 'notas', key: 'notes', width: 30 }
  ];

  const recHeader = wsRec.getRow(1);
  recHeader.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '8E24AA' } }; // Morado
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  recHeader.height = 25;

  wsRec.addRow({
    product_name: 'Mojito Cubano Clásico',
    ingredient_name: 'Ron Blanco Medellín',
    quantity: 0.06,
    unit: 'litros',
    notes: '60ml por copa'
  });
  wsRec.addRow({
    product_name: 'Mojito Cubano Clásico',
    ingredient_name: 'Zumo de Limón Natural',
    quantity: 0.03,
    unit: 'litros',
    notes: '30ml por copa'
  });
  wsRec.addRow({
    product_name: 'Mojito Cubano Clásico',
    ingredient_name: 'Soda Club',
    quantity: 0.15,
    unit: 'litros',
    notes: 'Completar vaso'
  });
  wsRec.addRow({
    product_name: 'Mojito Cubano Clásico',
    ingredient_name: 'Vaso Cóctel 14oz',
    quantity: 1,
    unit: 'und',
    notes: 'Vaso desechable resistente'
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // HOJA 3: Insumos (Materia prima / Inventario de barra)
  // ─────────────────────────────────────────────────────────────────────────────
  const wsIng = workbook.addWorksheet('Insumos', {
    views: [{ state: 'frozen', ySplit: 1 }]
  });

  wsIng.columns = [
    { header: 'nombre', key: 'name', width: 30 },
    { header: 'unidad', key: 'unit', width: 15 },
    { header: 'stock_actual', key: 'stock', width: 18 },
    { header: 'stock_minimo_alerta', key: 'alert', width: 22 },
    { header: 'costo_cop', key: 'cost', width: 18 }
  ];

  const ingHeader = wsIng.getRow(1);
  ingHeader.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'D84315' } }; // Naranja oscuro
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  ingHeader.height = 25;

  wsIng.addRow({
    name: 'Ron Blanco Medellín',
    unit: 'litros',
    stock: 25.0,
    alert: 5.0,
    cost: 45000
  });
  wsIng.addRow({
    name: 'Zumo de Limón Natural',
    unit: 'litros',
    stock: 15.0,
    alert: 3.0,
    cost: 12000
  });
  wsIng.addRow({
    name: 'Soda Club',
    unit: 'litros',
    stock: 60.0,
    alert: 10.0,
    cost: 4000
  });
  wsIng.addRow({
    name: 'Vaso Cóctel 14oz',
    unit: 'und',
    stock: 500,
    alert: 80,
    cost: 450
  });
  wsIng.addRow({
    name: 'Hielo Granulado',
    unit: 'bolsas',
    stock: 40,
    alert: 10,
    cost: 8000
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // HOJA 4: Listas_Precios (Metadatos de catálogos)
  // ─────────────────────────────────────────────────────────────────────────────
  const wsLists = workbook.addWorksheet('Listas_Precios', {
    views: [{ state: 'frozen', ySplit: 1 }]
  });

  wsLists.columns = [
    { header: 'nombre_lista', key: 'name', width: 25 },
    { header: 'activo', key: 'active', width: 12 },
    { header: 'vigente_desde', key: 'from', width: 25 },
    { header: 'vigente_hasta', key: 'until', width: 25 },
    { header: 'descripcion', key: 'desc', width: 35 }
  ];

  const listHeader = wsLists.getRow(1);
  listHeader.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '00695C' } }; // Teal
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  listHeader.height = 25;

  wsLists.addRow({
    name: 'General',
    active: 'Sí',
    from: '',
    until: '',
    desc: 'Tarifa general de todas las barras'
  });
  wsLists.addRow({
    name: 'VIP',
    active: 'Sí',
    from: '',
    until: '',
    desc: 'Tarifa para zona VIP y palcos laterales'
  });
  wsLists.addRow({
    name: 'Palcos',
    active: 'Sí',
    from: '',
    until: '',
    desc: 'Atención exclusiva de meseros en palcos diamante'
  });
  wsLists.addRow({
    name: 'HappyHour',
    active: 'Sí',
    from: '2026-11-07 20:00',
    until: '2026-11-07 22:30',
    desc: 'Precios promocionales primeras horas del evento'
  });

  // ─────────────────────────────────────────────────────────────────────────────
  // HOJA 5: Bodegas (Creación de bodegas de inventario)
  // ─────────────────────────────────────────────────────────────────────────────
  const wsWh = workbook.addWorksheet('Bodegas', {
    views: [{ state: 'frozen', ySplit: 1 }]
  });

  wsWh.columns = [
    { header: 'nombre_bodega', key: 'name', width: 28 },
    { header: 'ubicacion', key: 'location', width: 32 },
    { header: 'activo', key: 'active', width: 12 }
  ];

  const whHeader = wsWh.getRow(1);
  whHeader.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '3949AB' } }; // Índigo
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  whHeader.height = 25;

  if (existingWarehouses.length > 0) {
    existingWarehouses.forEach(w => {
      wsWh.addRow({
        name: w.name,
        location: w.location || '',
        active: w.is_active ? 'Sí' : 'No'
      });
    });
  } else {
    wsWh.addRow({ name: 'Bodega Principal', location: 'Zona Central / Backstage', active: 'Sí' });
    wsWh.addRow({ name: 'Barra VIP', location: 'Zona VIP Norte', active: 'Sí' });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // HOJA 6: Meseros (Creación y actualización masiva de meseros)
  // ─────────────────────────────────────────────────────────────────────────────
  const wsWaiters = workbook.addWorksheet('Meseros', {
    views: [{ state: 'frozen', ySplit: 1 }]
  });

  wsWaiters.columns = [
    { header: 'nombre', key: 'name', width: 30 },
    { header: 'codigo', key: 'code', width: 16 },
    { header: 'telefono', key: 'phone', width: 20 },
    { header: 'activo', key: 'active', width: 12 }
  ];

  const waiterHeader = wsWaiters.getRow(1);
  waiterHeader.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '6A1B9A' } }; // Morado
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
  });
  waiterHeader.height = 25;

  if (existingWaiters.length > 0) {
    existingWaiters.forEach(w => {
      wsWaiters.addRow({
        name: w.name,
        code: w.code || '',
        phone: w.phone || '',
        active: w.is_active ? 'Sí' : 'No'
      });
    });
  } else {
    wsWaiters.addRow({ name: 'Carlos Pérez', code: 'M01', phone: '3001234567', active: 'Sí' });
    wsWaiters.addRow({ name: 'Laura Gómez', code: 'M02', phone: '3009876543', active: 'Sí' });
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // HOJA 7: Instrucciones
  // ─────────────────────────────────────────────────────────────────────────────
  const wsInst = workbook.addWorksheet('Instrucciones');
  wsInst.columns = [{ width: 100 }];

  const guideLines = [
    '📌 GUÍA DE USO — PLANTILLA OFICIAL POS CLOUDTICKETS v2.2.0',
    '',
    '1. MULTI-CATÁLOGOS Y LISTAS DE PRECIOS EN LA MISMA HOJA "Productos":',
    '   - Puede definir el precio estándar en la columna "precio_base_cop".',
    '   - Para asignar precios a catálogos o listas de precios (ej: VIP, Palcos, Happy Hour),',
    '     utilice columnas con el encabezado "lista:NombreDeLaLista" (ej: lista:VIP, lista:Barra_Playa).',
    '   - El sistema creará automáticamente cualquier lista que no exista en el evento y asignará el precio.',
    '   - Un mismo producto puede estar en tantas listas como necesite.',
    '',
    '2. LECTURA DE CÓDIGOS DE BARRAS:',
    '   - La columna "codigo_barras" acepta códigos EAN-13, UPC-A, Code128 o códigos alfanuméricos internos.',
    '   - En la barra, al escanear con el lector USB o la cámara, el sistema buscará instantáneamente el producto.',
    '',
    '3. PRODUCTOS ELABORADOS / RECETAS:',
    '   - Si "es_receta" es "Sí", el inventario no se descuenta del producto terminado, sino de sus insumos.',
    '   - Complete la hoja "Recetas" indicando los insumos que componen dicho cóctel o trago.',
    '   - Complete la hoja "Insumos" con el stock total que ingresa a la bodega de la barra.',
    '',
    '4. FORMATO DE NÚMEROS Y VALORES:',
    '   - Ingrese precios en pesos colombianos enteros (sin puntos, sin signos $): ej. 130000.',
    '   - Campos "es_receta" y "activo" aceptan "Sí" o "No".',
    '',
    '5. BODEGAS E INVENTARIO POR BODEGA:',
    '   - En la hoja "Bodegas" puedes definir todas las bodegas del evento (se crean automáticamente).',
    '   - En la hoja "Productos", usa columnas "bodega:NombreBodega" (ej: bodega:Bodega Principal, bodega:Barra VIP)',
    '     para asignar el stock de cada producto en cada bodega. También puedes usar una columna simple "bodega".',
    '   - El stock total del producto se recalcula automáticamente como la suma de sus bodegas.',
    '',
    '6. MESEROS:',
    '   - En la hoja "Meseros" puedes crear o actualizar masivamente los meseros del evento.',
    '   - Columnas: "nombre" (obligatorio), "codigo" (opcional, ej: M01), "telefono" (opcional) y "activo" (Sí/No).',
    '',
    '7. SUBIDA E IMPORTACIÓN:',
    '   - Guarde este archivo y súbalo desde el Panel Web en: Evento > Menú POS > Importar Excel.',
    '   - El sistema validará fila por fila y le mostrará un resumen antes de aplicar los cambios.'
  ];

  guideLines.forEach((line, idx) => {
    const row = wsInst.addRow([line]);
    if (idx === 0) {
      row.getCell(1).font = { bold: true, size: 14, color: { argb: '1A49C7' } };
    } else if (/^[1-7]\./.test(line)) {
      row.getCell(1).font = { bold: true, size: 11, color: { argb: '0B1220' } };
    }
  });

  return workbook;
}

/**
 * Procesa la importación masiva de Excel
 */
async function importProductsFromExcel({ eventId, buffer }) {
  if (!eventId) throw new Error('El ID de evento (eventId) es obligatorio.');
  if (!buffer) throw new Error('El archivo Excel no fue suministrado.');

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);

  return await db.withTransaction(async (client) => {
    const results = {
      listsCreated: 0,
      listsFound: 0,
      warehousesCreated: 0,
      warehouseStocksSaved: 0,
      waitersCreated: 0,
      waitersUpdated: 0,
      ingredientsProcessed: 0,
      productsCreated: 0,
      productsUpdated: 0,
      priceOverridesSaved: 0,
      recipesSaved: 0,
      errors: []
    };

    // ─────────────────────────────────────────────────────────────────────────
    // 0. Procesar Hoja Bodegas (si existe) y cargar bodegas existentes
    // ─────────────────────────────────────────────────────────────────────────
    const warehouseMap = {}; // name.toLowerCase() -> id
    const dbWarehouses = await client.query(
      'SELECT id, name FROM pos_warehouses WHERE event_id = $1',
      [eventId]
    );
    dbWarehouses.rows.forEach(w => {
      warehouseMap[w.name.trim().toLowerCase()] = w.id;
    });

    const ensureWarehouse = async (rawName, location = null, active = true) => {
      const cleanName = normalizeStr(rawName);
      if (!cleanName) return null;
      const key = cleanName.toLowerCase();
      if (warehouseMap[key]) return warehouseMap[key];

      const ins = await client.query(`
        INSERT INTO pos_warehouses (event_id, name, location, is_active)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (event_id, name) DO NOTHING
        RETURNING id
      `, [eventId, cleanName, location ? normalizeStr(location) : null, active]);

      if (ins.rows.length) {
        warehouseMap[key] = ins.rows[0].id;
        results.warehousesCreated++;
        return ins.rows[0].id;
      }

      const existing = await client.query(
        'SELECT id FROM pos_warehouses WHERE event_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1',
        [eventId, cleanName]
      );
      if (existing.rows.length) {
        warehouseMap[key] = existing.rows[0].id;
        return existing.rows[0].id;
      }
      return null;
    };

    const wsWh = workbook.getWorksheet('Bodegas');
    if (wsWh) {
      for (let r = 2; r <= wsWh.rowCount; r++) {
        const row = wsWh.getRow(r);
        const whName = normalizeStr(row.getCell(1).value);
        if (!whName) continue;
        const whLoc = normalizeStr(row.getCell(2).value) || null;
        const whActive = parseBool(row.getCell(3).value, true);
        await ensureWarehouse(whName, whLoc, whActive);
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 1. Procesar Hoja Listas_Precios (si existe)
    // ─────────────────────────────────────────────────────────────────────────
    const wsLists = workbook.getWorksheet('Listas_Precios');
    const priceListMap = {}; // name.toLowerCase() -> id

    // Cargar listas ya existentes en BD para este evento
    const dbLists = await client.query(
      'SELECT id, name FROM pos_price_lists WHERE event_id = $1',
      [eventId]
    );
    dbLists.rows.forEach(l => {
      priceListMap[l.name.trim().toLowerCase()] = l.id;
    });

    if (wsLists) {
      wsLists.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return; // Saltear cabecera
        const name = normalizeStr(row.getCell(1).value);
        if (!name) return;

        const active = parseBool(row.getCell(2).value, true);
        const parseColombiaDateCell = (cellVal) => {
          if (!cellVal) return null;
          if (cellVal instanceof Date) return Number.isNaN(cellVal.getTime()) ? null : cellVal;
          const str = String(cellVal).trim();
          if (!str) return null;
          const normalized = /Z|[+-]\d{2}:?\d{2}$/i.test(str)
            ? str
            : (() => {
                const m = str.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?/);
                return m ? `${m[1]}T${m[2]}:${m[3] || '00'}-05:00` : `${str.replace(' ', 'T')}-05:00`;
              })();
          const d = new Date(normalized);
          return Number.isNaN(d.getTime()) ? null : d;
        };

        const validFrom = parseColombiaDateCell(row.getCell(3).value);
        const validUntil = parseColombiaDateCell(row.getCell(4).value);

        const key = name.toLowerCase();
        if (!priceListMap[key]) {
          // Marcar para inserción
          priceListMap[key] = { name, active, validFrom, validUntil, pendingInsert: true };
        }
      });

      for (const key of Object.keys(priceListMap)) {
        const item = priceListMap[key];
        if (item && item.pendingInsert) {
          const ins = await client.query(`
            INSERT INTO pos_price_lists (event_id, name, valid_from, valid_until, is_active)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING id
          `, [eventId, item.name, item.validFrom, item.validUntil, item.active]);
          priceListMap[key] = ins.rows[0].id;
          results.listsCreated++;
        }
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 2. Procesar Hoja Insumos (si existe)
    // ─────────────────────────────────────────────────────────────────────────
    const wsIng = workbook.getWorksheet('Insumos');
    const ingredientMap = {}; // name.toLowerCase() -> id

    // Cargar ingredientes existentes
    const dbIngs = await client.query(
      'SELECT id, name FROM pos_ingredients WHERE event_id = $1',
      [eventId]
    );
    dbIngs.rows.forEach(i => {
      ingredientMap[i.name.trim().toLowerCase()] = i.id;
    });

    if (wsIng) {
      for (let r = 2; r <= wsIng.rowCount; r++) {
        const row = wsIng.getRow(r);
        const name = normalizeStr(row.getCell(1).value);
        if (!name) continue;

        const unit = normalizeStr(row.getCell(2).value) || 'und';
        const stock = parseNumber(row.getCell(3).value, 0);
        const alert = parseNumber(row.getCell(4).value, 1);
        const costCents = Math.round(parseNumber(row.getCell(5).value, 0) * 100);

        const key = name.toLowerCase();
        if (ingredientMap[key]) {
          await client.query(`
            UPDATE pos_ingredients 
            SET unit = $1, stock_current = $2, stock_minimum_alert = $3, cost_cents = $4
            WHERE id = $5
          `, [unit, stock, alert, costCents, ingredientMap[key]]);
        } else {
          const ins = await client.query(`
            INSERT INTO pos_ingredients (event_id, name, unit, stock_current, stock_minimum_alert, cost_cents)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id
          `, [eventId, name, unit, stock, alert, costCents]);
          ingredientMap[key] = ins.rows[0].id;
        }
        results.ingredientsProcessed++;
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 3. Procesar Hoja Productos (Mapeo de Productos y Múltiples Listas de Precios)
    // ─────────────────────────────────────────────────────────────────────────
    const wsProd = workbook.getWorksheet('Productos') || workbook.worksheets[0];
    if (!wsProd) {
      throw new Error('No se encontró la hoja "Productos" en el archivo Excel.');
    }

    // Identificar encabezados y columnas dinámicas de catálogos de precios
    const headerRow = wsProd.getRow(1);
    const colIndex = {};
    const priceListCols = []; // { colNum, listName, listKey }
    const warehouseCols = []; // { colNum, whName, whKey }

    headerRow.eachCell((cell, colNum) => {
      const val = normalizeStr(cell.value).toLowerCase();
      colIndex[val] = colNum;

      // Detectar columnas del tipo lista:VIP, lista:General, lista:Palcos
      if (val.startsWith('lista:')) {
        const listName = normalizeStr(cell.value).substring(6).trim();
        priceListCols.push({ colNum, listName, listKey: listName.toLowerCase() });
      } else if (val.startsWith('precio_lista:')) {
        const listName = normalizeStr(cell.value).substring(13).trim();
        priceListCols.push({ colNum, listName, listKey: listName.toLowerCase() });
      } else if (val.startsWith('bodega:')) {
        const whName = normalizeStr(cell.value).substring(7).trim();
        if (whName) warehouseCols.push({ colNum, whName, whKey: whName.toLowerCase() });
      } else if (val.startsWith('stock_bodega:')) {
        const whName = normalizeStr(cell.value).substring(13).trim();
        if (whName) warehouseCols.push({ colNum, whName, whKey: whName.toLowerCase() });
      }
    });

    // Asegurar que cada lista de precios detectada en las columnas exista en la BD
    for (const plc of priceListCols) {
      if (!priceListMap[plc.listKey]) {
        const ins = await client.query(`
          INSERT INTO pos_price_lists (event_id, name, is_active)
          VALUES ($1, $2, true)
          RETURNING id
        `, [eventId, plc.listName]);
        priceListMap[plc.listKey] = ins.rows[0].id;
        results.listsCreated++;
      }
    }

    // Asegurar que cada bodega detectada en columnas dinámicas exista en la BD
    for (const wc of warehouseCols) {
      await ensureWarehouse(wc.whName);
    }

    // Índices de columnas base
    const colBarcode = colIndex['codigo_barras'] || colIndex['barcode'] || 1;
    const colName = colIndex['nombre'] || colIndex['name'] || 2;
    const colCat = colIndex['categoria'] || colIndex['category'] || 3;
    const colPrice = colIndex['precio_base_cop'] || colIndex['precio'] || colIndex['price'] || 4;
    const colStock = colIndex['stock_inicial'] || colIndex['stock'] || 5;
    const colAlert = colIndex['stock_minimo_alerta'] || colIndex['stock_alerta'] || 6;
    const colRecipe = colIndex['es_receta'] || colIndex['receta'] || 7;
    const colActive = colIndex['activo'] || colIndex['active'] || 8;
    const colWarehouse = colIndex['bodega'] || colIndex['nombre_bodega'] || null;

    const productMap = {}; // name.toLowerCase() -> id

    // Cargar productos existentes del evento
    const dbProds = await client.query(
      'SELECT id, name, barcode FROM pos_products WHERE event_id = $1',
      [eventId]
    );
    dbProds.rows.forEach(p => {
      productMap[p.name.trim().toLowerCase()] = p.id;
    });

    for (let r = 2; r <= wsProd.rowCount; r++) {
      const row = wsProd.getRow(r);
      const name = normalizeStr(row.getCell(colName).value);
      if (!name) continue; // Fila vacía

      try {
        const rawBarcode = normalizeStr(row.getCell(colBarcode).value);
        const barcode = rawBarcode ? rawBarcode.replace(/[^a-zA-Z0-9_-]/g, '') : null;
        const category = normalizeStr(row.getCell(colCat).value) || 'General';
        const priceCop = parseNumber(row.getCell(colPrice).value, 0);
        const priceCents = Math.round(priceCop * 100);
        const stock = Math.floor(parseNumber(row.getCell(colStock).value, 0));
        const stockAlert = Math.floor(parseNumber(row.getCell(colAlert).value, 5));
        const isRecipe = parseBool(row.getCell(colRecipe).value, false);
        const isActive = parseBool(row.getCell(colActive).value, true);

        if (priceCents < 0) {
          throw new Error(`Precio base inválido ($${priceCop}) en la fila ${r}.`);
        }

        let productId = null;
        const key = name.toLowerCase();

        // Si existe producto con ese nombre o código de barras, actualizar; sino crear
        if (productMap[key]) {
          productId = productMap[key];
          await client.query(`
            UPDATE pos_products
            SET category = $1, barcode = COALESCE($2, barcode), price_cents = $3,
                stock_current = $4, stock_minimum_alert = $5, is_recipe = $6,
                is_active = $7, updated_at = NOW()
            WHERE id = $8 AND event_id = $9
          `, [category, barcode, priceCents, stock, stockAlert, isRecipe, isActive, productId, eventId]);
          results.productsUpdated++;
        } else {
          const ins = await client.query(`
            INSERT INTO pos_products (event_id, name, category, barcode, price_cents, stock_current, stock_minimum_alert, is_recipe, is_active)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            RETURNING id
          `, [eventId, name, category, barcode, priceCents, stock, stockAlert, isRecipe, isActive]);
          productId = ins.rows[0].id;
          productMap[key] = productId;
          results.productsCreated++;
        }

        // Procesar precios para cada catálogo / lista de precios en las columnas dinámicas
        for (const plc of priceListCols) {
          const cellVal = row.getCell(plc.colNum).value;
          if (cellVal !== null && cellVal !== undefined && cellVal !== '') {
            const overrideCop = parseNumber(cellVal, -1);
            if (overrideCop >= 0) {
              const overrideCents = Math.round(overrideCop * 100);
              const listId = priceListMap[plc.listKey];
              if (listId) {
                await client.query(`
                  INSERT INTO pos_price_list_items (price_list_id, product_id, price_override_cents)
                  VALUES ($1, $2, $3)
                  ON CONFLICT (price_list_id, product_id)
                  DO UPDATE SET price_override_cents = EXCLUDED.price_override_cents
                `, [listId, productId, overrideCents]);
                results.priceOverridesSaved++;
              }
            }
          }
        }
        // Procesar stock por bodega (columnas bodega:<Nombre> o columna simple bodega)
        let savedAnyWarehouseStock = false;
        if (warehouseCols.length > 0) {
          for (const wc of warehouseCols) {
            const cellVal = row.getCell(wc.colNum).value;
            if (cellVal !== null && cellVal !== undefined && cellVal !== '') {
              const whQty = Math.floor(parseNumber(cellVal, 0));
              const whId = warehouseMap[wc.whKey];
              if (whId) {
                await client.query(`
                  INSERT INTO pos_warehouse_stock (warehouse_id, product_id, stock_current, stock_minimum_alert, updated_at)
                  VALUES ($1, $2, $3, $4, NOW())
                  ON CONFLICT (warehouse_id, product_id)
                  DO UPDATE SET stock_current = EXCLUDED.stock_current,
                                stock_minimum_alert = EXCLUDED.stock_minimum_alert,
                                updated_at = NOW()
                `, [whId, productId, whQty, stockAlert]);
                results.warehouseStocksSaved++;
                savedAnyWarehouseStock = true;
              }
            }
          }
        } else if (colWarehouse) {
          const singleWhName = normalizeStr(row.getCell(colWarehouse).value);
          if (singleWhName) {
            const whId = await ensureWarehouse(singleWhName);
            if (whId) {
              await client.query(`
                INSERT INTO pos_warehouse_stock (warehouse_id, product_id, stock_current, stock_minimum_alert, updated_at)
                VALUES ($1, $2, $3, $4, NOW())
                ON CONFLICT (warehouse_id, product_id)
                DO UPDATE SET stock_current = EXCLUDED.stock_current,
                              stock_minimum_alert = EXCLUDED.stock_minimum_alert,
                              updated_at = NOW()
              `, [whId, productId, stock, stockAlert]);
              results.warehouseStocksSaved++;
              savedAnyWarehouseStock = true;
            }
          }
        }

        if (savedAnyWarehouseStock) {
          await client.query(`
            UPDATE pos_products
            SET stock_current = (
                  SELECT COALESCE(SUM(stock_current), 0)
                  FROM pos_warehouse_stock
                  WHERE product_id = $1
                ),
                updated_at = NOW()
            WHERE id = $1
          `, [productId]);
        }
      } catch (rowErr) {
        results.errors.push({
          fila: r,
          producto: name,
          error: rowErr.message
        });
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 4. Procesar Hoja Recetas (si existe)
    // ─────────────────────────────────────────────────────────────────────────
    const wsRec = workbook.getWorksheet('Recetas');
    if (wsRec) {
      for (let r = 2; r <= wsRec.rowCount; r++) {
        const row = wsRec.getRow(r);
        const prodName = normalizeStr(row.getCell(1).value);
        const ingName = normalizeStr(row.getCell(2).value);
        if (!prodName || !ingName) continue;

        const qty = parseNumber(row.getCell(3).value, 0);
        const unit = normalizeStr(row.getCell(4).value) || 'und';

        const pId = productMap[prodName.toLowerCase()];
        const iId = ingredientMap[ingName.toLowerCase()];

        if (pId && iId && qty > 0) {
          await client.query(`
            INSERT INTO pos_recipes (product_id, ingredient_id, quantity, unit)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (product_id, ingredient_id)
            DO UPDATE SET quantity = EXCLUDED.quantity, unit = EXCLUDED.unit
          `, [pId, iId, qty, unit]);

          // Asegurar que el producto esté marcado como is_recipe = true
          await client.query('UPDATE pos_products SET is_recipe = true WHERE id = $1', [pId]);
          results.recipesSaved++;
        }
      }
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 5. Procesar Hoja Meseros (si existe)
    // ─────────────────────────────────────────────────────────────────────────
    const wsWaiters = workbook.worksheets.find(
      ws => String(ws.name || '').trim().toLowerCase() === 'meseros'
    );
    if (wsWaiters) {
      for (let r = 2; r <= wsWaiters.rowCount; r++) {
        const row = wsWaiters.getRow(r);
        const wName = normalizeStr(row.getCell(1).value);
        if (!wName) continue;

        const wCode = normalizeStr(row.getCell(2).value) || null;
        const wPhone = normalizeStr(row.getCell(3).value) || null;
        const wActive = parseBool(row.getCell(4).value, true);

        try {
          const existing = await client.query(
            'SELECT id FROM pos_waiters WHERE event_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1',
            [eventId, wName]
          );

          if (existing.rows.length > 0) {
            await client.query(`
              UPDATE pos_waiters
                 SET code = COALESCE($1, code),
                     phone = COALESCE($2, phone),
                     is_active = $3
               WHERE id = $4
            `, [wCode, wPhone, wActive, existing.rows[0].id]);
            results.waitersUpdated++;
          } else {
            await client.query(`
              INSERT INTO pos_waiters (event_id, name, code, phone, is_active)
              VALUES ($1, $2, $3, $4, $5)
            `, [eventId, wName, wCode, wPhone, wActive]);
            results.waitersCreated++;
          }
        } catch (wErr) {
          results.errors.push({
            fila: r,
            mesero: wName,
            error: wErr.message
          });
        }
      }
    }

    return results;
  });
}

module.exports = {
  generateProductsTemplate,
  importProductsFromExcel
};
