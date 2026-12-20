require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const db = require('../src/db');

async function test() {
  try {
    console.log('--- Probando inserción y consulta de pos_settings ---');
    const eventId = 1;

    // 1. Upsert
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
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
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
        updated_at = NOW()
      RETURNING *
    `, [
      eventId,
      '3001234567',
      '3109876543',
      '3205551234',
      '3154449876',
      '3112223344',
      2500000,
      true,
      true,
      true
    ]);

    console.log('✅ Settings guardados correctamente:', up.rows[0]);

    // 2. Select
    const sRes = await db.query('SELECT * FROM pos_settings WHERE event_id = $1', [eventId]);
    console.log('✅ Settings consultados correctamente:', sRes.rows[0]);
  } catch (err) {
    console.error('❌ Error en test de settings:', err);
  } finally {
    process.exit(0);
  }
}

test();
