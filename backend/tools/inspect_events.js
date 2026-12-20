require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const db = require('../src/db');

async function run() {
  try {
    const res = await db.query("SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'events' ORDER BY ordinal_position");
    console.log('Columns in events:', res.rows.map(r => `${r.column_name} (${r.data_type})`).join(', '));
  } catch (err) {
    console.error(err);
  } finally {
    process.exit(0);
  }
}
run();
