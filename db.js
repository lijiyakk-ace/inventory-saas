require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// Run a query in the shared 'public' schema (for managing tenant accounts)
async function queryPublic(sql, params = []) {
  return pool.query(sql, params);
}

// Run a query strictly isolated inside ONE tenant's schema
async function queryTenant(schemaName, sql, params = []) {
  // Allow only safe lowercase letters, numbers, and underscores
  if (!/^[a-z0-9_]+$/.test(schemaName)) {
    throw new Error('Invalid schema name');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL search_path TO ' + schemaName + ', public');
    const result = await client.query(sql, params);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, queryPublic, queryTenant };
