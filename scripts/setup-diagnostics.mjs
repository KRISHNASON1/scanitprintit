import 'dotenv/config';
import fs from 'node:fs/promises';
import pg from 'pg';

const sql = await fs.readFile(new URL('./sql/agent-diagnostics.sql', import.meta.url), 'utf8');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });
try {
  await client.connect();
  await client.query('BEGIN');
  await client.query("SET LOCAL lock_timeout = '5s'");
  await client.query(sql);
  await client.query('COMMIT');
  console.log('Diagnostics table and indexes are ready. Existing orders and documents were unchanged.');
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  console.error(error.message); process.exitCode = 1;
} finally { await client.end(); }
