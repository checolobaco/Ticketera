const { Pool, types } = require('pg');
const { db } = require('./config');

// OID 1114 = timestamp without time zone.
// PostgreSQL guarda estas columnas en hora Colombia ('America/Bogota', -05:00).
// Parsearlas siempre con offset -05:00 evita el desfase de 5h en servidores UTC (Railway).
types.setTypeParser(1114, (val) => {
  if (!val) return null;
  const s = String(val).trim();
  if (!s) return null;
  if (/Z|[+-]\d{2}:?\d{2}$/i.test(s)) {
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? val : d;
  }
  const d = new Date(s.replace(' ', 'T') + '-05:00');
  return Number.isNaN(d.getTime()) ? val : d;
});

const pool = new Pool({
  connectionString: db.connectionString
});

// Configurar la zona horaria de Colombia sin alterar el search_path por defecto de Railway/Postgres
pool.on('connect', (client) => {
  client.query("SET TIMEZONE TO 'America/Bogota';");
});

async function query(text, params) {
  return pool.query(text, params);
}

async function getClient() {
  return pool.connect();
}

/**
 * Ejecuta `fn(client)` dentro de una transacción BEGIN/COMMIT.
 * Hace ROLLBACK automático si `fn` lanza. Siempre libera el cliente.
 *
 * @template T
 * @param {(client: import('pg').PoolClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  pool,
  query,
  getClient,
  withTransaction,
};

