require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const fs = require('fs');
const path = require('path');
const db = require('../src/db');

async function run() {
  try {
    const sqlPath = path.join(__dirname, '../sql/03_pos_settings_schema.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    console.log('Aplicando migración 03_pos_settings_schema.sql...');
    await db.query(sql);
    console.log('✅ Migración aplicada exitosamente. Tabla pos_settings lista.');
  } catch (err) {
    console.error('❌ Error aplicando migración:', err);
  } finally {
    process.exit(0);
  }
}

run();
