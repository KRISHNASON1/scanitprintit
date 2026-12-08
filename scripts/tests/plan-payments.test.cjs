// Plans bought in the Windows app: Cashfree checkout, the webhook and the app's status check.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const ts = require('typescript');
const { createRequire } = require('node:module');
const { Prisma } = require('@prisma/client');

const root = path.resolve(__dirname, '../..');
function load(relative, overrides = {}) {
  const file = path.join(root, relative);
  const localRequire = createRequire(file);
  const loadedModule = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const resolve = name => {
    if (Object.hasOwn(overrides, name)) return overrides[name];
    const local = name.startsWith('@/') ? 'src/' + name.slice(2) : name.startsWith('./') ? path.join(path.dirname(relative), name) : null;
    if (local && Object.hasOwn(overrides, local)) return overrides[local];
    return local ? load(local + '.ts', overrides) : localRequire(name);
  };
  vm.runInNewContext(code, { module: loadedModule, exports: loadedModule.exports, require: resolve, process, console, Buffer, URL, URLSearchParams, Request, Response, Date, AbortSignal, fetch: (...args) => globalThis.fetch(...args) }, { filename: file });
  return loadedModule.exports;
}

const DAY = 86_400_000;
const SECRET = 'cf-test-secret';

// An in-memory stand-in for the tables these routes touch.
function database({ trial = true, billingPlan = null, billingDueAt = null, billingAnchorDay = null } = {}) {
  const db = {
    shop: { id: 'shop-1', name: 'Sharma Xerox', payoutPhone: null, billingPlan, billingDueAt, billingAnchorDay, billingStartDate: new Date('2026-12-01') },
    trial: trial ? { shopId: 'shop-1', phone: '+919876543210', convertedAt: null } : null,
    payments: new Map(),
    entries: [],
  };
  const select = () => ({ ...db.shop, trial: db.trial && { phone: db.trial.phone, convertedAt: db.trial.convertedAt } });
  const shopPlanPayment = {
    create: async ({ data }) => { const row = { createdAt: new Date(), paidAt: null, paymentReference: null, ...data }; db.payments.set(row.id, row); return row; },
    findUnique: async ({ where }) => db.payments.get(where.id) ?? null,
    findFirst: async ({ where }) => [...db.payments.values()].reverse().find(row =>
      (!where.id || row.id === where.id) && row.shopId === where.shopId &&
      (!where.plan || row.plan === where.plan) && (where.paidAt !== null || !row.paidAt) &&
      (!where.createdAt || row.createdAt > where.createdAt.gt)) ?? null,
    updateMany: async ({ where, data }) => {
      const row = db.payments.get(where.id);
      if (!row || row.paidAt) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
  };
  const tx = {
    shop: {
      findUniqueOrThrow: async () => select(),
      update: async ({ data }) => Object.assign(db.shop, data),
    },
    shopTrial: { updateMany: async ({ data }) => { if (db.trial && !db.trial.convertedAt) Object.assign(db.trial, data); return { count: 1 }; } },
    shopBillingEntry: {
      create: async ({ data }) => {
        if (db.entries.some(entry => entry.reference === data.reference)) {
          throw new Prisma.PrismaClientKnownRequestError('Unique constraint', { code: 'P2002', clientVersion: 'test' });
        }
        db.entries.push(data);
        return data;
      },
    },
    shopPlanPayment,
  };
  db.prisma = {
    ...tx,
    shop: { ...tx.shop, findUnique: async () => select() },
    order: { findFirst: async () => { db.orderLookups = (db.orderLookups ?? 0) + 1; return null; } },
    // Roll back on error, like a real transaction.
    $transaction: async callback => {
      const snapshot = structuredClone({ shop: db.shop, trial: db.trial, entries: db.entries, payments: [...db.payments] });
      try { return await callback(tx); } catch (error) {
        Object.assign(db, { shop: snapshot.shop, trial: snapshot.trial, entries: snapshot.entries, payments: new Map(snapshot.payments) });
        throw error;
      }
    },
  };
  return db;
}

// Cashfree's API, recording the orders opened and answering payment lookups from `paid`.
function cashfree(t, paid = new Map()) {
  const opened = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    if (init.method === 'POST' && pathname === '/pg/orders') {
      const body = JSON.parse(init.body);
      opened.push(body);
      return Response.json({ order_id: body.order_id, order_status: 'ACTIVE', payment_session_id: 'session-' + body.order_id });
    }
    const match = /^\/pg\/orders\/([^/]+)(\/payments)?$/.exec(pathname);
    if (match && match[2]) return Response.json(paid.get(decodeURIComponent(match[1])) ?? []);
    if (match) {
      const id = decodeURIComponent(match[1]);
      return Response.json(paid.has(id) ? { order_status: 'PAID' } : { order_status: 'ACTIVE', payment_session_id: 'session-' + id });
    }
    return new Response('not found', { status: 404 });
  };
  t.after(() => { globalThis.fetch = previous; });
  return opened;
}

function withEnv(t, env) {
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    process.env[name] = value;
  }
}

function routes(db) {
  const overrides = {
    '@/lib/prisma': { prisma: db.prisma },
    'src/lib/prisma': { prisma: db.prisma },
    '@/lib/agent-auth': { getAuthenticatedAgent: async request => request.headers.get('authorization') === 'Bearer good' ? { id: 'agent-1', shopId: 'shop-1' } : null },
  };
  return {
    plan: load('src/app/api/agent/plan/route.ts', overrides),
    webhook: load('src/app/api/webhooks/cashfree/route.ts', overrides),
  };
}

const appRequest = (method, body, query = '') => new Request('http://localhost/api/agent/plan' + query, {
  method, headers: { authorization: 'Bearer good', 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
});
const capture = (amount, id = 'cf-' + crypto.randomUUID()) => ({
  cf_payment_id: id, payment_amount: amount, payment_currency: 'INR', payment_status: 'SUCCESS', is_captured: true,
  payment_completion_time: new Date(Date.now() - 1000).toISOString(),
});
function webhookRequest(payload) {
  const raw = JSON.stringify(payload);
  const timestamp = String(Date.now());
  const signature = crypto.createHmac('sha256', SECRET).update(timestamp + raw).digest('base64');
  return new Request('http://localhost/api/webhooks/cashfree', { method: 'POST', headers: { 'x-webhook-timestamp': timestamp, 'x-webhook-signature': signature }, body: raw });
}

test('a plan checkout charges the server price and reuses an open checkout', async t => {
  withEnv(t, { CASHFREE_APP_ID: 'app', CASHFREE_SECRET_KEY: SECRET });
  const db = database();
  const opened = cashfree(t);
  const { plan } = routes(db);

  assert.equal((await plan.POST(new Request('http://localhost/api/agent/plan', { method: 'POST', body: '{"plan":"MONTHLY"}' }))).status, 401);
  assert.equal((await plan.POST(appRequest('POST', { plan: 'WEEKLY' }))).status, 400);

  const first = await (await plan.POST(appRequest('POST', { plan: 'ANNUAL', amount: 1 }))).json();
  assert.match(first.orderId, /^PLAN-[a-f0-9]{24}$/);
  assert.equal(first.paymentSessionId, 'session-' + first.orderId);
  assert.equal(first.amountPaise, 200_000);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].order_amount, 2000);
  assert.equal(opened[0].customer_details.customer_phone, '9876543210');
  assert.match(opened[0].order_meta.return_url, /\/pay\/plan\/done\?order=\{order_id\}$/);

  const again = await (await plan.POST(appRequest('POST', { plan: 'ANNUAL' }))).json();
  assert.equal(again.orderId, first.orderId);
  assert.equal(opened.length, 1, 'a second click must not open a second Cashfree order');

  const other = await (await plan.POST(appRequest('POST', { plan: 'MONTHLY' }))).json();
  assert.notEqual(other.orderId, first.orderId);
  assert.equal(opened[1].order_amount, 300);
});

test('without Cashfree keys the app is told to activate on WhatsApp', async t => {
  withEnv(t, { CASHFREE_APP_ID: '', CASHFREE_SECRET_KEY: '' });
  const { plan } = routes(database());
  const response = await plan.POST(appRequest('POST', { plan: 'MONTHLY' }));
  assert.equal(response.status, 503);
  assert.match((await response.json()).error, /WhatsApp/);
});

test('the status check confirms with Cashfree, ends the trial and records the payment once', async t => {
  withEnv(t, { CASHFREE_APP_ID: 'app', CASHFREE_SECRET_KEY: SECRET });
  const db = database();
  const paid = new Map();
  cashfree(t, paid);
  const { plan, webhook } = routes(db);
  const { orderId } = await (await plan.POST(appRequest('POST', { plan: 'MONTHLY' }))).json();

  assert.deepEqual(await (await plan.GET(appRequest('GET', null, '?order=' + orderId))).json(), { status: 'PENDING' });
  assert.equal(db.trial.convertedAt, null);

  // A payment of the wrong amount never activates the plan.
  paid.set(orderId, [capture(3)]);
  assert.equal((await (await plan.GET(appRequest('GET', null, '?order=' + orderId))).json()).status, 'PENDING');

  const payment = capture(300);
  paid.set(orderId, [payment]);
  const status = await (await plan.GET(appRequest('GET', null, '?order=' + orderId))).json();
  assert.equal(status.status, 'PAID');
  assert.equal(status.plan, 'MONTHLY');
  assert.ok(db.trial.convertedAt);
  assert.equal(db.shop.billingPlan, 'MONTHLY');
  assert.equal(db.entries.length, 1);
  assert.equal(db.entries[0].amountPaise, 30_000);
  assert.equal(db.entries[0].reference, 'SANDBOX:' + payment.cf_payment_id);
  assert.equal(db.entries[0].recordedBy, 'cashfree');
  assert.ok(+db.shop.billingDueAt - Date.now() > 27 * DAY);

  // The late webhook for the same payment changes nothing.
  const late = await webhook.POST(webhookRequest({ data: { order: { order_id: orderId, order_amount: 300, order_currency: 'INR' }, payment } }));
  assert.equal(late.status, 200);
  assert.equal(db.entries.length, 1);
  assert.equal((await plan.GET(appRequest('GET', null, '?order=PLAN-somebody-else'))).status, 404);
});

test('the webhook routes plan payments away from print orders and rejects a wrong amount', async t => {
  withEnv(t, { CASHFREE_APP_ID: 'app', CASHFREE_SECRET_KEY: SECRET });
  const db = database();
  cashfree(t);
  const { plan, webhook } = routes(db);
  const { orderId } = await (await plan.POST(appRequest('POST', { plan: 'LIFETIME' }))).json();

  const wrong = await webhook.POST(webhookRequest({ data: { order: { order_id: orderId, order_amount: 50, order_currency: 'INR' }, payment: capture(50) } }));
  assert.equal(wrong.status, 422);
  assert.equal(db.entries.length, 0);
  assert.equal(db.orderLookups, undefined, 'plan payments must not be looked up as print orders');

  const right = await webhook.POST(webhookRequest({ data: { order: { order_id: orderId, order_amount: 5000, order_currency: 'INR' }, payment: capture(5000) } }));
  assert.equal(right.status, 200);
  assert.equal(db.shop.billingPlan, 'LIFETIME');
  assert.equal(db.shop.billingDueAt, null);
  assert.equal(db.entries.length, 1);

  // Print orders still go through the order lookup.
  await webhook.POST(webhookRequest({ data: { order: { order_id: 'PD-123', order_amount: 10, order_currency: 'INR' }, payment: capture(10) } }));
  assert.equal(db.orderLookups, 1);

  // Lifetime shops cannot buy again.
  assert.equal((await plan.POST(appRequest('POST', { plan: 'MONTHLY' }))).status, 409);
});

test('a renewal paid early extends from the current due date and keeps its day of the month', async t => {
  withEnv(t, { CASHFREE_APP_ID: 'app', CASHFREE_SECRET_KEY: SECRET });
  const due = new Date(Date.now() + 10 * DAY);
  const { indiaDay, indiaMidnight, renewalDate } = load('src/lib/shop-finance.ts');
  const dueDay = indiaMidnight(indiaDay(due));
  const anchor = Number(indiaDay(dueDay).slice(-2));
  const db = database({ trial: false, billingPlan: 'MONTHLY', billingDueAt: dueDay, billingAnchorDay: anchor });
  const paid = new Map();
  cashfree(t, paid);
  const { plan } = routes(db);
  const { orderId } = await (await plan.POST(appRequest('POST', { plan: 'MONTHLY' }))).json();
  paid.set(orderId, [capture(300)]);
  assert.equal((await (await plan.GET(appRequest('GET', null, '?order=' + orderId))).json()).status, 'PAID');
  assert.equal(+db.entries[0].periodStart, +dueDay);
  assert.equal(+db.shop.billingDueAt, +renewalDate(dueDay, 'MONTHLY', anchor));
  assert.equal(db.shop.billingStartDate.toISOString().slice(0, 10), '2026-12-01');
});
