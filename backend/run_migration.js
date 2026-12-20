const fs = require('fs');
const { Client } = require('pg');
require('dotenv').config({ path: __dirname + '/.env' });

async function runMigration() {
    const client = new Client({
        connectionString: process.env.DATABASE_URL,
    });
    try {
        await client.connect();
        console.log('Connected to DB');
        const sql = fs.readFileSync(__dirname + '/sql/migration_palcos_abonos.sql', 'utf8');
        await client.query(sql);
        console.log('Migration executed successfully');
    } catch (err) {
        console.error('Error executing migration', err);
    } finally {
        await client.end();
    }
}

runMigration();
