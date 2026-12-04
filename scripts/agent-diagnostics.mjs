// Read-only support tool. Uses the project's existing database credentials.
import 'dotenv/config';
import pg from 'pg';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`${name} requires a value`);
  return args[index + 1];
}
const shop = option('--shop', null);
const order = option('--order', null);
const limit = Math.min(500, Math.max(1, Number(option('--limit', '100')) || 100));
const follow = args.includes('--follow');
const json = args.includes('--json');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required in the project environment.');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000, statement_timeout: 10000 });
const seen = new Set();
let stopping = false;
process.on('SIGINT', () => { stopping = true; });
process.on('SIGTERM', () => { stopping = true; });
try {
  await client.connect();
  await client.query('SET default_transaction_read_only = on');
  const agents = await client.query(`SELECT s.slug, a.status, a."lastSeenAt" FROM "Agent" a JOIN "Shop" s ON s.id=a."shopId" WHERE ($1::text IS NULL OR s.slug=$1 OR s.id=$1) ORDER BY a."lastSeenAt" DESC`, [shop]);
  if (!json) console.log('Agents:', JSON.stringify(agents.rows));
  do {
    const result = await client.query(`
      SELECT d.id, s.slug AS shop, o."orderNumber", d."orderId", d."attemptId", d.timestamp, d."receivedAt", d.version, d.level, d.stage, d.code, d.message, d.data
      FROM "AgentDiagnostic" d JOIN "Shop" s ON s.id=d."shopId" LEFT JOIN "Order" o ON o.id=d."orderId"
      WHERE ($1::text IS NULL OR s.slug=$1 OR s.id=$1) AND ($2::text IS NULL OR o."orderNumber"=$2 OR d."orderId"=$2)
      ORDER BY d."receivedAt" DESC, d.id DESC LIMIT $3`, [shop, order, limit]);
    for (const event of result.rows.reverse()) {
      if (seen.has(event.id)) continue;
      seen.add(event.id);
      if (json) console.log(JSON.stringify(event));
      else console.log(`${new Date(event.timestamp).toISOString()} ${event.shop} v${event.version} ${event.orderNumber || '-'} ${event.level.toUpperCase()} [${event.stage}/${event.code}] ${event.message} ${JSON.stringify(event.data)}`);
    }
    if (!result.rows.length && !follow && !json) console.log('No diagnostics received yet. The updated Windows agent must be running and paired.');
    if (seen.size > 10000) { const recent = [...seen].slice(-1000); seen.clear(); for (const id of recent) seen.add(id); }
    if (follow && !stopping) await delay(5000);
  } while (follow && !stopping);
} catch (error) {
  if (error.code === '42P01') console.error('The diagnostic table is not installed yet. Apply scripts/sql/agent-diagnostics.sql before deploying the API.');
  else console.error(String(error.message).replace(/postgres(?:ql)?:\/\/\S+/gi, '[database URL]'));
  process.exitCode = 1;
} finally { await client.end(); }
