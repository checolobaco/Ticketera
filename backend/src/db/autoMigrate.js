/**
 * autoMigrate.js
 * Ejecutor automático de migraciones SQL al iniciar el servidor en Railway / Producción.
 * IMPORTANTE: Ninguna sentencia usa prefijo de schema (sin `public.`), para respetar
 * automáticamente el `search_path` configurado en la base de datos de cada entorno.
 */

const fs = require('fs');
const path = require('path');
const db = require('../db');

async function execSafeStatements(runner, label, statements) {
  for (const stmt of statements) {
    try {
      await runner.query(stmt);
    } catch (err) {
      console.warn(`  ⚠️ Aviso aplicando ${label}: ${stmt.trim().split('\n')[0]}`, err.message);
    }
  }
}

async function ensureRequiredColumns(runner = db) {
  const alterStatements = [
    // Columnas de late entry en ticket_types
    `ALTER TABLE ticket_types ADD COLUMN IF NOT EXISTS entry_deadline_time VARCHAR(10);`,
    `ALTER TABLE ticket_types ADD COLUMN IF NOT EXISTS lateness_surcharge_fee NUMERIC(10,2) DEFAULT 0.00;`,
    `ALTER TABLE ticket_types ADD COLUMN IF NOT EXISTS requires_admin_approval_if_late BOOLEAN DEFAULT false;`,

    // Columnas de late entry en tickets
    `ALTER TABLE tickets ADD COLUMN IF NOT EXISTS late_entry_surcharge_paid NUMERIC(10,2) DEFAULT 0.00;`,
    `ALTER TABLE tickets ADD COLUMN IF NOT EXISTS late_entry_approved_by BIGINT;`,
    `ALTER TABLE tickets ADD COLUMN IF NOT EXISTS late_entry_notes TEXT;`,

    // Columnas de cuentas bancarias en event_payment_config
    `ALTER TABLE event_payment_config ADD COLUMN IF NOT EXISTS bank_account_2 TEXT;`,

    // Columna para forzar cambio de contraseña débil
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT false;`,

    // Ampliar columna reason en checkins para soportar payloads con extra info
    `ALTER TABLE checkins ALTER COLUMN reason TYPE TEXT;`,

    // Columnas de Productor del Evento y PULEP (Ley 1493 de 2011)
    `ALTER TABLE events ADD COLUMN IF NOT EXISTS organizer_name TEXT;`,
    `ALTER TABLE events ADD COLUMN IF NOT EXISTS organizer_nit TEXT;`,
    `ALTER TABLE events ADD COLUMN IF NOT EXISTS pulep_code TEXT;`
  ];

  await execSafeStatements(runner, 'estructura base', alterStatements);
}

async function ensureRolesConstraint(runner = db) {
  const sql = `
    DO $$
    BEGIN
      ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
      ALTER TABLE users
        ADD CONSTRAINT users_role_check
        CHECK (role IN ('ADMIN', 'STAFF', 'CLIENT', 'BAR_STAFF', 'SUPERVISOR', 'PARKING_STAFF', 'TAQUILLA_STAFF'));
    END $$;
  `;
  await execSafeStatements(runner, 'constraint users_role_check', [sql]);
}

async function ensurePalcosAndAbonosSchema(runner = db) {
  const statements = [
    // 1. Campos en ticket_types (clase grupal / abonos)
    `ALTER TABLE ticket_types ADD COLUMN IF NOT EXISTS ticket_class VARCHAR(20) DEFAULT 'INDIVIDUAL';`,
    `ALTER TABLE ticket_types ADD COLUMN IF NOT EXISTS allow_installments BOOLEAN DEFAULT false;`,
    `ALTER TABLE ticket_types ADD COLUMN IF NOT EXISTS min_initial_abono_cents NUMERIC(12,2) DEFAULT 0;`,

    // 2. Diseño de grilla 2D y tarima
    `CREATE TABLE IF NOT EXISTS event_layout_config (
      event_id BIGINT PRIMARY KEY REFERENCES events(id),
      grid_rows INT DEFAULT 10,
      grid_cols INT DEFAULT 15,
      stage_config JSONB
    );`,

    // 3. Palcos / ubicaciones en grilla 2D
    `CREATE TABLE IF NOT EXISTS event_seats (
      id SERIAL PRIMARY KEY,
      event_id BIGINT REFERENCES events(id),
      ticket_type_id BIGINT REFERENCES ticket_types(id),
      code VARCHAR(50),
      capacity INT DEFAULT 10,
      grid_row INT,
      grid_col INT,
      status VARCHAR(20) DEFAULT 'AVAILABLE',
      price_cents NUMERIC(12,2)
    );`,

    // 4. Campos de abonos y palco en orders
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_installment_payment BOOLEAN DEFAULT false;`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS seat_id BIGINT REFERENCES event_seats(id);`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS group_custom_name VARCHAR(100);`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS total_paid_cents NUMERIC(12,2) DEFAULT 0;`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS remaining_balance_cents NUMERIC(12,2) DEFAULT 0;`,
    `ALTER TABLE orders ADD COLUMN IF NOT EXISTS installment_status VARCHAR(30) DEFAULT 'COMPLETED';`,

    // 5. Historial de abonos por orden
    `CREATE TABLE IF NOT EXISTS order_installments (
      id SERIAL PRIMARY KEY,
      order_id BIGINT REFERENCES orders(id),
      amount_cents NUMERIC(12,2),
      payment_method VARCHAR(50),
      payment_receipt_url TEXT,
      created_by_user_id BIGINT REFERENCES users(id),
      status VARCHAR(20) DEFAULT 'APPROVED',
      created_at TIMESTAMPTZ DEFAULT NOW()
    );`
  ];

  await execSafeStatements(runner, 'palcos y abonos', statements);
}

async function ensurePosSchema(runner = db) {
  const statements = [
    // 1. Productos POS
    `CREATE TABLE IF NOT EXISTS pos_products (
      id                  SERIAL PRIMARY KEY,
      event_id            INT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name                VARCHAR(150) NOT NULL,
      category            VARCHAR(100) DEFAULT 'General',
      barcode             VARCHAR(100),
      price_cents         INT NOT NULL DEFAULT 0,
      stock_current       INT NOT NULL DEFAULT 0,
      stock_minimum_alert INT NOT NULL DEFAULT 5,
      is_recipe           BOOLEAN NOT NULL DEFAULT false,
      is_active           BOOLEAN NOT NULL DEFAULT true,
      image_url           TEXT,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `ALTER TABLE pos_products ADD COLUMN IF NOT EXISTS barcode VARCHAR(100);`,
    `ALTER TABLE pos_products ADD COLUMN IF NOT EXISTS image_url TEXT;`,
    `ALTER TABLE pos_products ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();`,
    `CREATE INDEX IF NOT EXISTS idx_pos_products_barcode_event ON pos_products(event_id, barcode) WHERE barcode IS NOT NULL;`,
    `CREATE INDEX IF NOT EXISTS idx_pos_products_event_id ON pos_products(event_id);`,
    `CREATE INDEX IF NOT EXISTS idx_pos_products_category ON pos_products(event_id, category);`,

    // 2. Insumos / Ingredientes
    `CREATE TABLE IF NOT EXISTS pos_ingredients (
      id                  SERIAL PRIMARY KEY,
      event_id            INT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name                VARCHAR(150) NOT NULL,
      unit                VARCHAR(50) NOT NULL DEFAULT 'und',
      stock_current       NUMERIC(12, 3) NOT NULL DEFAULT 0.000,
      stock_minimum_alert NUMERIC(12, 3) NOT NULL DEFAULT 1.000,
      cost_cents          INT NOT NULL DEFAULT 0,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_ingredients_event ON pos_ingredients(event_id);`,

    // 3. Recetas
    `CREATE TABLE IF NOT EXISTS pos_recipes (
      id            SERIAL PRIMARY KEY,
      product_id    INT NOT NULL REFERENCES pos_products(id) ON DELETE CASCADE,
      ingredient_id INT NOT NULL REFERENCES pos_ingredients(id) ON DELETE CASCADE,
      quantity      NUMERIC(12, 3) NOT NULL,
      unit          VARCHAR(50) NOT NULL,
      CONSTRAINT uq_pos_recipe_product_ingredient UNIQUE (product_id, ingredient_id)
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_recipes_product ON pos_recipes(product_id);`,

    // 4. Listas de Precios
    `CREATE TABLE IF NOT EXISTS pos_price_lists (
      id          SERIAL PRIMARY KEY,
      event_id    INT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name        VARCHAR(120) NOT NULL,
      valid_from  TIMESTAMPTZ,
      valid_until TIMESTAMPTZ,
      is_active   BOOLEAN NOT NULL DEFAULT true,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_price_lists_event ON pos_price_lists(event_id);`,

    // 5. Ítems de Listas de Precios
    `CREATE TABLE IF NOT EXISTS pos_price_list_items (
      id                   SERIAL PRIMARY KEY,
      price_list_id        INT NOT NULL REFERENCES pos_price_lists(id) ON DELETE CASCADE,
      product_id           INT NOT NULL REFERENCES pos_products(id) ON DELETE CASCADE,
      price_override_cents INT NOT NULL,
      CONSTRAINT uq_pos_price_list_product UNIQUE (price_list_id, product_id)
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_price_list_items_list ON pos_price_list_items(price_list_id);`,
    `CREATE INDEX IF NOT EXISTS idx_pos_price_list_items_product ON pos_price_list_items(product_id);`,

    // 6. Bodegas e inventario por bodega
    `CREATE TABLE IF NOT EXISTS pos_warehouses (
      id         SERIAL PRIMARY KEY,
      event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name       VARCHAR(120) NOT NULL,
      location   VARCHAR(150),
      is_active  BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_pos_warehouse_event_name UNIQUE (event_id, name)
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_warehouses_event ON pos_warehouses(event_id);`,

    `CREATE TABLE IF NOT EXISTS pos_warehouse_stock (
      id                  SERIAL PRIMARY KEY,
      warehouse_id        INTEGER NOT NULL REFERENCES pos_warehouses(id) ON DELETE CASCADE,
      product_id          INTEGER NOT NULL REFERENCES pos_products(id) ON DELETE CASCADE,
      stock_current       INTEGER NOT NULL DEFAULT 0,
      stock_minimum_alert INTEGER NOT NULL DEFAULT 5,
      updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_pos_warehouse_product UNIQUE (warehouse_id, product_id)
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_warehouse_stock_wh ON pos_warehouse_stock(warehouse_id);`,
    `CREATE INDEX IF NOT EXISTS idx_pos_warehouse_stock_prod ON pos_warehouse_stock(product_id);`,

    // 7. Meseros
    `CREATE TABLE IF NOT EXISTS pos_waiters (
      id         SERIAL PRIMARY KEY,
      event_id   INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name       VARCHAR(150) NOT NULL,
      code       VARCHAR(50),
      phone      VARCHAR(50),
      is_active  BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_pos_waiter_event_name UNIQUE (event_id, name)
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_waiters_event ON pos_waiters(event_id);`,

    // 8. Cajas Registradoras POS
    `CREATE TABLE IF NOT EXISTS pos_cash_registers (
      id                    SERIAL PRIMARY KEY,
      event_id              INT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      name                  VARCHAR(120) NOT NULL,
      location              VARCHAR(150),
      opening_balance_cents INT NOT NULL DEFAULT 0,
      current_balance_cents INT NOT NULL DEFAULT 0,
      is_open               BOOLEAN NOT NULL DEFAULT false,
      opened_by             INT REFERENCES users(id) ON DELETE SET NULL,
      opened_at             TIMESTAMPTZ,
      closed_by             INT REFERENCES users(id) ON DELETE SET NULL,
      closed_at             TIMESTAMPTZ,
      warehouse_id          INTEGER REFERENCES pos_warehouses(id) ON DELETE SET NULL,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `ALTER TABLE pos_cash_registers ADD COLUMN IF NOT EXISTS warehouse_id INTEGER REFERENCES pos_warehouses(id) ON DELETE SET NULL;`,
    `CREATE INDEX IF NOT EXISTS idx_pos_cash_registers_event ON pos_cash_registers(event_id);`,

    // 9. Responsables autorizados por caja
    `CREATE TABLE IF NOT EXISTS pos_cash_register_users (
      id               SERIAL PRIMARY KEY,
      cash_register_id INTEGER NOT NULL REFERENCES pos_cash_registers(id) ON DELETE CASCADE,
      user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_pos_cash_register_user UNIQUE (cash_register_id, user_id)
    );`,

    // 10. Movimientos de efectivo
    `CREATE TABLE IF NOT EXISTS pos_cash_movements (
      id               BIGSERIAL PRIMARY KEY,
      cash_register_id INT NOT NULL REFERENCES pos_cash_registers(id) ON DELETE CASCADE,
      user_id          INT REFERENCES users(id) ON DELETE SET NULL,
      movement_type    VARCHAR(50) NOT NULL,
      amount_cents     INT NOT NULL,
      reason           TEXT,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_cash_movements_register ON pos_cash_movements(cash_register_id);`,

    // 11. Cierres y arqueos formales de caja
    `CREATE TABLE IF NOT EXISTS pos_cash_closings (
      id                    BIGSERIAL PRIMARY KEY,
      event_id              INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      cash_register_id      INTEGER NOT NULL REFERENCES pos_cash_registers(id) ON DELETE CASCADE,
      register_name         VARCHAR(100),
      closed_by_user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
      opened_by_user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
      opened_at             TIMESTAMPTZ,
      closed_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      is_preventive         BOOLEAN NOT NULL DEFAULT false,
      opening_balance_cents INTEGER NOT NULL DEFAULT 0,
      total_sales_cents     INTEGER NOT NULL DEFAULT 0,
      transactions_count    INTEGER NOT NULL DEFAULT 0,
      sales_by_method       JSONB NOT NULL DEFAULT '{}'::jsonb,
      cash_sales_cents      INTEGER NOT NULL DEFAULT 0,
      manual_cash_in_cents  INTEGER NOT NULL DEFAULT 0,
      manual_cash_out_cents INTEGER NOT NULL DEFAULT 0,
      expected_cash_cents   INTEGER NOT NULL DEFAULT 0,
      reported_cash_cents   INTEGER NOT NULL DEFAULT 0,
      difference_cents      INTEGER NOT NULL DEFAULT 0,
      status                VARCHAR(20) NOT NULL DEFAULT 'CUADRADO',
      notes                 TEXT,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_cash_closings_event ON pos_cash_closings(event_id, closed_at DESC);`,
    `CREATE INDEX IF NOT EXISTS idx_pos_cash_closings_register ON pos_cash_closings(cash_register_id, closed_at DESC);`,

    // 12. Ventas POS
    `CREATE TABLE IF NOT EXISTS pos_sales (
      id                    BIGSERIAL PRIMARY KEY,
      offline_uuid          UUID,
      event_id              INT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      cashier_id            INT REFERENCES users(id) ON DELETE SET NULL,
      cash_register_id      INT REFERENCES pos_cash_registers(id) ON DELETE SET NULL,
      warehouse_id          INTEGER REFERENCES pos_warehouses(id) ON DELETE SET NULL,
      waiter_id             INTEGER REFERENCES pos_waiters(id) ON DELETE SET NULL,
      payment_method        VARCHAR(50) NOT NULL DEFAULT 'EFECTIVO',
      total_cents           INT NOT NULL,
      received_amount_cents INT DEFAULT 0,
      change_amount_cents   INT DEFAULT 0,
      status                VARCHAR(50) NOT NULL DEFAULT 'COMPLETED',
      synced                BOOLEAN NOT NULL DEFAULT true,
      notes                 TEXT,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS warehouse_id INTEGER REFERENCES pos_warehouses(id) ON DELETE SET NULL;`,
    `ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS waiter_id INTEGER REFERENCES pos_waiters(id) ON DELETE SET NULL;`,
    `DO $$
    BEGIN
      IF EXISTS (
        SELECT 1
          FROM pg_indexes
         WHERE schemaname = current_schema()
           AND tablename = 'pos_sales'
           AND indexname = 'idx_pos_sales_offline_uuid'
           AND indexdef ILIKE '%WHERE%'
      ) THEN
        EXECUTE 'DROP INDEX IF EXISTS idx_pos_sales_offline_uuid';
      END IF;
    END $$;`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_pos_sales_offline_uuid ON pos_sales(offline_uuid);`,
    `CREATE INDEX IF NOT EXISTS idx_pos_sales_event ON pos_sales(event_id, created_at);`,
    `CREATE INDEX IF NOT EXISTS idx_pos_sales_cashier ON pos_sales(cashier_id);`,
    `CREATE INDEX IF NOT EXISTS idx_pos_sales_waiter ON pos_sales(waiter_id);`,

    // 13. Detalle de ítems vendidos
    `CREATE TABLE IF NOT EXISTS pos_sale_items (
      id               BIGSERIAL PRIMARY KEY,
      sale_id          BIGINT NOT NULL REFERENCES pos_sales(id) ON DELETE CASCADE,
      product_id       INT REFERENCES pos_products(id) ON DELETE SET NULL,
      product_name     VARCHAR(150) NOT NULL,
      quantity         INT NOT NULL DEFAULT 1,
      unit_price_cents INT NOT NULL,
      subtotal_cents   INT NOT NULL
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_sale_items_sale ON pos_sale_items(sale_id);`,

    // 14. Desglose de pagos mixtos
    `CREATE TABLE IF NOT EXISTS pos_sale_payments (
      id             BIGSERIAL PRIMARY KEY,
      sale_id        BIGINT NOT NULL REFERENCES pos_sales(id) ON DELETE CASCADE,
      payment_method VARCHAR(50) NOT NULL,
      amount_cents   INTEGER NOT NULL,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_sale_payments_sale ON pos_sale_payments(sale_id);`,
    `CREATE INDEX IF NOT EXISTS idx_pos_sale_payments_method ON pos_sale_payments(payment_method);`,

    // 15. Wallets y transacciones RFID / Cashless
    `CREATE TABLE IF NOT EXISTS pos_rfid_wallets (
      id             SERIAL PRIMARY KEY,
      rfid_uid       VARCHAR(100) NOT NULL,
      ticket_id      INT REFERENCES tickets(id) ON DELETE SET NULL,
      event_id       INT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      balance_cents  INT NOT NULL DEFAULT 0,
      is_active      BOOLEAN NOT NULL DEFAULT true,
      customer_name  VARCHAR(150),
      customer_phone VARCHAR(50),
      created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_pos_rfid_uid_event UNIQUE (event_id, rfid_uid)
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_rfid_wallets_uid ON pos_rfid_wallets(rfid_uid);`,

    `CREATE TABLE IF NOT EXISTS pos_rfid_transactions (
      id                   BIGSERIAL PRIMARY KEY,
      wallet_id            INT NOT NULL REFERENCES pos_rfid_wallets(id) ON DELETE CASCADE,
      sale_id              BIGINT REFERENCES pos_sales(id) ON DELETE SET NULL,
      type                 VARCHAR(50) NOT NULL,
      amount_cents         INT NOT NULL,
      balance_before_cents INT NOT NULL,
      balance_after_cents  INT NOT NULL,
      created_by           INT REFERENCES users(id) ON DELETE SET NULL,
      created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_rfid_tx_wallet ON pos_rfid_transactions(wallet_id);`,

    // 16. Historial de Alertas WhatsApp POS
    `CREATE TABLE IF NOT EXISTS pos_whatsapp_alerts (
      id            SERIAL PRIMARY KEY,
      event_id      INT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      alert_type    VARCHAR(100) NOT NULL,
      template_name VARCHAR(150),
      recipients    JSONB,
      payload       JSONB,
      status        VARCHAR(50) NOT NULL DEFAULT 'SENT',
      sent_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS idx_pos_whatsapp_alerts_event ON pos_whatsapp_alerts(event_id, sent_at);`,

    // 17. Configuración del POS por evento
    `CREATE TABLE IF NOT EXISTS pos_settings (
      id                       SERIAL PRIMARY KEY,
      event_id                 INT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      whatsapp_general_phone   TEXT,
      whatsapp_stock_phone     TEXT,
      whatsapp_cash_phone      TEXT,
      whatsapp_closing_phone   TEXT,
      whatsapp_reports_phone            TEXT,
      cash_alert_threshold_cop          INT DEFAULT 2000000,
      auto_stock_alerts                 BOOLEAN DEFAULT true,
      auto_cash_alerts                  BOOLEAN DEFAULT true,
      auto_closing_alerts               BOOLEAN DEFAULT true,
      whatsapp_boxoffice_cash_phone     TEXT,
      boxoffice_cash_alert_threshold_cop INT DEFAULT 2000000,
      auto_boxoffice_cash_alerts        BOOLEAN DEFAULT true,
      require_waiter_on_sale            BOOLEAN NOT NULL DEFAULT false,
      allow_negative_stock              BOOLEAN NOT NULL DEFAULT false,
      created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_pos_settings_event UNIQUE (event_id)
    );`,
    `ALTER TABLE pos_settings ALTER COLUMN whatsapp_general_phone TYPE TEXT;`,
    `ALTER TABLE pos_settings ALTER COLUMN whatsapp_stock_phone TYPE TEXT;`,
    `ALTER TABLE pos_settings ALTER COLUMN whatsapp_cash_phone TYPE TEXT;`,
    `ALTER TABLE pos_settings ALTER COLUMN whatsapp_closing_phone TYPE TEXT;`,
    `ALTER TABLE pos_settings ALTER COLUMN whatsapp_reports_phone TYPE TEXT;`,
    `ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS require_waiter_on_sale BOOLEAN NOT NULL DEFAULT false;`,
    `ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS allow_negative_stock BOOLEAN NOT NULL DEFAULT false;`,
    `ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS whatsapp_boxoffice_cash_phone TEXT;`,
    `ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS boxoffice_cash_alert_threshold_cop INT DEFAULT 2000000;`,
    `ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS auto_boxoffice_cash_alerts BOOLEAN DEFAULT true;`,
    `CREATE INDEX IF NOT EXISTS idx_pos_settings_event ON pos_settings(event_id);`
  ];

  await execSafeStatements(runner, 'esquema POS', statements);
}

async function ensureBoxOfficeCashSchema(runner = db) {
  const statements = [
    `CREATE TABLE IF NOT EXISTS boxoffice_cash_pickups (
      id                  BIGSERIAL PRIMARY KEY,
      event_id            INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      cashier_user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
      recorded_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      expected_cash_cents BIGINT NOT NULL DEFAULT 0,
      counted_cash_cents  BIGINT NOT NULL DEFAULT 0,
      pickup_amount_cents BIGINT NOT NULL DEFAULT 0,
      difference_cents    BIGINT NOT NULL DEFAULT 0,
      status              VARCHAR(20) NOT NULL DEFAULT 'CUADRADO',
      notes               TEXT,
      whatsapp_notified   BOOLEAN NOT NULL DEFAULT false,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );`,
    `CREATE INDEX IF NOT EXISTS idx_boxoffice_pickups_event ON boxoffice_cash_pickups(event_id, created_at DESC);`,
    `CREATE INDEX IF NOT EXISTS idx_boxoffice_pickups_cashier ON boxoffice_cash_pickups(event_id, cashier_user_id);`,
    `ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS whatsapp_boxoffice_cash_phone TEXT;`,
    `ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS boxoffice_cash_alert_threshold_cop INT DEFAULT 2000000;`,
    `ALTER TABLE pos_settings ADD COLUMN IF NOT EXISTS auto_boxoffice_cash_alerts BOOLEAN DEFAULT true;`
  ];

  await execSafeStatements(runner, 'cuadres y recogidas taquilla', statements);
}

async function runAutoMigrations(runner = db) {
  console.log('🔄 Verificando e instalando migraciones de base de datos...');

  // 1. Columnas requeridas en tablas existentes
  await ensureRequiredColumns(runner);

  // 2. Restricción de roles en users
  await ensureRolesConstraint(runner);

  // 3. Tablas de idempotencia processed_webhooks y guest_otps
  try {
    await runner.query(`
      CREATE TABLE IF NOT EXISTS processed_webhooks (
        wompi_transaction_id VARCHAR(255) PRIMARY KEY,
        processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS guest_otps (
        id SERIAL PRIMARY KEY,
        email VARCHAR(255),
        phone VARCHAR(100),
        cc VARCHAR(100),
        otp_code VARCHAR(10) NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        used BOOLEAN DEFAULT false,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
  } catch (err) {
    console.warn('⚠️ Warning creando tablas iniciales:', err.message);
  }

  // 4. Palcos, grilla 2D y sistema de abonos
  await ensurePalcosAndAbonosSchema(runner);

  // 5. Módulo POS completo (productos, bodegas, meseros, cajas, cierres, pagos mixtos, RFID, settings)
  await ensurePosSchema(runner);

  // 5.1 Cuadres y recogidas de efectivo de Taquilla
  await ensureBoxOfficeCashSchema(runner);

  // 6. Leer y ejecutar archivos .sql en /sql si existen (omitiendo sync manual con prefijo public.)
  if (runner === db) {
    const sqlDir = path.join(__dirname, '../../sql');

    if (!fs.existsSync(sqlDir)) {
      console.log('ℹ️ No se encontró directorio /sql, omitiendo scripts adicionales.');
    } else {
      const files = fs.readdirSync(sqlDir)
        .filter(f => f.endsWith('.sql') && f !== 'sync_public_2612_to_public.sql')
        .sort();

      for (const file of files) {
        const filePath = path.join(sqlDir, file);
        try {
          const sqlContent = fs.readFileSync(filePath, 'utf8');
          const statements = sqlContent
            .split(';')
            .map(s => s.trim())
            .filter(s => s.length > 0);

          for (const stmt of statements) {
            try {
              await runner.query(stmt);
            } catch (stmtErr) {
              console.warn(`  ⚠️ Aviso en sentencia de ${file}:`, stmtErr.message);
            }
          }
          console.log(`  ✅ Migración verificada: ${file}`);
        } catch (err) {
          console.error(`  ⚠️ Aviso en migración ${file}:`, err.message);
        }
      }
    }
  }

  console.log('✅ Verificación de base de datos completada exitosamente.');
}

module.exports = {
  runAutoMigrations,
  ensureRequiredColumns,
  ensureRolesConstraint,
  ensurePalcosAndAbonosSchema,
  ensurePosSchema,
  ensureBoxOfficeCashSchema
};
