require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const db = require('../src/db');

async function test() {
  try {
    const pRes = await db.query('SELECT id, event_id, name, stock_current, stock_minimum_alert FROM pos_products LIMIT 1');
    if (pRes.rows.length) {
      const prod = pRes.rows[0];
      console.log('Testing product:', prod);
      const statsRes = await db.query(`
        SELECT 
          MIN(s.created_at) as first_sale_at,
          COALESCE(SUM(si.quantity), 0) as total_units_sold,
          COALESCE(SUM(CASE WHEN s.created_at >= NOW() - INTERVAL '1 hour' THEN si.quantity ELSE 0 END), 0) as last_hour_units_sold
        FROM pos_sale_items si
        JOIN pos_sales s ON si.sale_id = s.id
        WHERE s.event_id = $1 AND si.product_id = $2 AND s.status = 'COMPLETED'
      `, [Number(prod.event_id), Number(prod.id)]);
      console.log('Stats:', statsRes.rows[0]);
    } else {
      console.log('Query executed successfully. No pos_products registered in test db yet (table ready).');
    }
  } catch (err) {
    console.error('Error testing prediction:', err);
  } finally {
    process.exit(0);
  }
}

test();
