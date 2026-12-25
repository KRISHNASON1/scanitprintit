// Sign-in, session, pairing, order and edge protections. Runs without a database; the one test that
// needs real Postgres locking runs when TEST_DATABASE_URL is set (see multi-device.test.cjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const ts = require('typescript');
const { createRequire } = require('node:module');
const { OrderStatus } = require('@prisma/client');

const root = path.resolve(__dirname, '../..');
process.env.JWT_SECRET = 'security-tests-only';

/** Loads a source file and everything it imports, with the given modules replaced at any depth. */
function load(relative, overrides = {}, cache = new Map()) {
  const file = path.join(root, relative);
  if (cache.has(file)) return cache.get(file);
  const loaded = { exports: {} };
  const localRequire = createRequire(file);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const req = name => {
    if (Object.hasOwn(overrides, name)) return overrides[name];
    const base = name.startsWith('@/') ? path.join(root, 'src', name.slice(2)) : name.startsWith('.') ? path.resolve(path.dirname(file), name) : null;
    return base && fs.existsSync(base + '.ts') ? load(path.relative(root, base + '.ts'), overrides, cache) : localRequire(name);
  };
  vm.runInNewContext(code, { module: loaded, exports: loaded.exports, require: req, process, console: { ...console, error() {} }, Buffer, URL, Request, Response, Headers, Date, TextEncoder, AbortSignal }, { filename: file });
  cache.set(file, loaded.exports);
  return loaded.exports;
}
const post = (body, headers = {}) => new Request('https://shop.test/api', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

/** AgentLoginAttempt, counting like the real upsert. */
function attemptTable() {
  const counts = new Map();
  return {
    counts,
    $queryRaw: async (_strings, ...values) => values.flat().filter(value => typeof value === 'string').map(keyHash => {
      counts.set(keyHash, (counts.get(keyHash) || 0) + 1);
      return { keyHash, count: counts.get(keyHash) };
    }),
    agentLoginAttempt: { deleteMany: async ({ where }) => { counts.delete(where.keyHash); } },
  };
}
function onCloudflare(t) {
  const before = process.env.PRINT_WEB_HOST;
  process.env.PRINT_WEB_HOST = 'cloudflare';
  t.after(() => { if (before === undefined) delete process.env.PRINT_WEB_HOST; else process.env.PRINT_WEB_HOST = before; });
}

test('one IPv6 connection counts as one caller however often it changes address', () => {
  const { networkOf } = load('src/lib/client-network.ts');
  assert.equal(networkOf('203.0.113.7'), '203.0.113.7');
  assert.equal(networkOf('::ffff:203.0.113.7'), '203.0.113.7');
  const home = networkOf('2001:db8:12:34::1');
  assert.equal(home, '2001:db8:12:34::/64');
  for (const same of ['2001:db8:12:34:ffff:1:2:3', '2001:0DB8:0012:0034::abcd']) assert.equal(networkOf(same), home);
  assert.notEqual(networkOf('2001:db8:12:35::1'), home);
  assert.equal(networkOf('2001:db8::1'), '2001:db8:0:0::/64');
  for (const bad of [null, undefined, '', 'unknown', '1.2.3', '203.0.113.7, 10.0.0.1']) assert.equal(networkOf(bad), null);
});

function website() {
  const table = attemptTable();
  const users = {
    admin: { id: 'admin-id', username: 'admin', password: 'hash:admin-pass', role: 'PLATFORM_ADMIN', shopId: null },
    'copy-shop': { id: 'owner-id', username: 'copy-shop', password: 'hash:owner-pass', role: 'SHOP_OWNER', shopId: 'shop-1' },
  };
  const jar = new Map();
  let checks = 0;
  const overrides = {
    'next/headers': { cookies: async () => ({ get: name => jar.get(name), set: (name, value) => jar.set(name, { value }) }) },
    '@/lib/passwords': { verifyPassword: async (password, hash) => { checks++; return hash === 'hash:' + password; } },
  };
  const prisma = { ...table, user: {
    findUnique: async ({ where }) => users[where.username] ?? null,
    findFirst: async ({ where }) => Object.values(users).find(user => user.id === where.id && user.role === where.role) ?? null,
  } };
  overrides['@/lib/prisma'] = overrides['./prisma'] = { prisma };
  const cache = new Map();
  const { POST } = load('src/app/api/auth/login/route.ts', overrides, cache);
  const sessions = load('src/lib/admin-session.ts', overrides, cache);
  const auth = load('src/lib/auth.ts', overrides, cache);
  const signIn = (username, password, address = '203.0.113.1') => POST(post({ username, password }, address ? { 'cf-connecting-ip': address } : {}));
  return { signIn, users, jar, sessions, auth, table, checks: () => checks };
}

test('website sign-in stops after 10 wrong passwords, even for parallel guesses and the right password', async t => {
  onCloudflare(t);
  const site = website();
  const burst = await Promise.all(Array.from({ length: 25 }, () => site.signIn('admin', 'guess')));
  assert.deepEqual(burst.map(r => r.status).sort(), [...Array(10).fill(401), ...Array(15).fill(429)]);
  assert.equal(site.checks(), 10, 'locked-out guesses never reach the password service');
  const refused = await site.signIn('admin', 'admin-pass');
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get('retry-after'), '900');
  assert.equal((await site.signIn('admin', 'admin-pass', '198.51.100.9')).status, 200, 'the admin can still sign in from elsewhere');
  assert.equal((await site.signIn('admin', 'admin-pass', null)).status, 503, 'an unknown caller is refused, not waved through');
  for (const body of [{}, { username: 'admin' }, { username: ['admin'], password: 'x' }, { username: 'a'.repeat(101), password: 'x' }, { username: 'admin', password: 'x'.repeat(201) }]) {
    assert.equal((await site.signIn(body.username, body.password)).status, 400);
  }
});

test('guessing one password against many accounts, or one account from many networks, is limited too', async t => {
  onCloudflare(t);
  const spray = website();
  const statuses = [];
  for (let i = 0; i < 105; i++) statuses.push((await spray.signIn('shop-' + i, 'password1')).status);
  assert.deepEqual(statuses.slice(98), [401, 401, 429, 429, 429, 429, 429]);

  const spread = website();
  for (let i = 0; i < 100; i++) assert.equal((await spread.signIn('copy-shop', 'guess', `2001:db8:0:${i.toString(16)}::1`)).status, 401);
  assert.equal((await spread.signIn('copy-shop', 'guess', '2001:db8:0:fff::1')).status, 429);
  for (let i = 0; i < 101; i++) await spread.signIn('admin', 'guess', `2001:db8:1:${i.toString(16)}::1`);
  assert.equal((await spread.signIn('admin', 'admin-pass', '198.51.100.9')).status, 200, 'nobody can lock the admin out from outside');
});

test('one abusive network only ever blocks itself', async t => {
  onCloudflare(t);
  const site = website();
  const app = load('src/app/api/agent/login/route.ts', { '@/lib/passwords': { verifyPassword: async () => false }, '@/lib/prisma': { prisma: { ...site.table, user: { findUnique: async () => null } } } });
  const appSignIn = address => app.POST(post({ shopId: 'copy-shop', password: 'guess' }, { 'cf-connecting-ip': address }));
  const { POST: pair } = load('src/app/api/agent/pair/route.ts', { '@/lib/prisma': { prisma: { ...site.table, $transaction: async run => run({ $queryRaw: async () => [] }) } } });
  const tryCode = address => pair(post({ code: '123456' }, { 'cf-connecting-ip': address }));
  for (let i = 0; i < 400; i++) {
    await site.signIn('copy-shop', 'guess', '203.0.113.66');
    await appSignIn('203.0.113.66');
    await tryCode('203.0.113.66');
  }
  for (const refused of [await site.signIn('copy-shop', 'owner-pass', '203.0.113.66'), await appSignIn('203.0.113.66'), await tryCode('203.0.113.66')]) assert.equal(refused.status, 429);
  assert.equal((await site.signIn('copy-shop', 'owner-pass', '198.51.100.9')).status, 200, 'the real owner signs in from elsewhere');
  assert.equal((await appSignIn('198.51.100.9')).status, 401, 'the app still checks passwords from elsewhere');
  assert.equal((await tryCode('198.51.100.9')).status, 400, 'other shops can still pair');
});

test('a session ends as soon as the password, role or account behind it changes', async () => {
  const site = website();
  assert.equal((await site.signIn('copy-shop', 'owner-pass')).status, 200);
  const { getSessionUser, getShopManager, getPlatformAdmin } = site.sessions;
  assert.deepEqual({ ...await getSessionUser() }, { id: 'owner-id', username: 'copy-shop', role: 'SHOP_OWNER', shopId: 'shop-1' });
  assert.equal((await getShopManager('shop-1')).id, 'owner-id');
  assert.equal(await getShopManager('shop-2'), null, 'another shop');
  assert.equal(await getPlatformAdmin(), null);

  const owner = site.users['copy-shop'];
  owner.password = 'hash:new-pass';
  assert.equal(await getSessionUser(), null, 'password reset');
  owner.password = 'hash:owner-pass';
  assert.ok(await getSessionUser());
  owner.role = 'PLATFORM_ADMIN';
  assert.equal(await getSessionUser(), null, 'role change');
  delete site.users['copy-shop'];
  assert.equal(await getSessionUser(), null, 'deleted account');

  // A correctly signed cookie that only claims to be an admin is worth nothing.
  for (const claim of [{ role: 'PLATFORM_ADMIN' }, { userId: 'admin-id', role: 'PLATFORM_ADMIN' }, { userId: 'nobody', role: 'PLATFORM_ADMIN', passwordStamp: 'x' }]) {
    site.jar.set('printdesk_session', { value: await site.auth.encrypt(claim) });
    assert.equal(await getPlatformAdmin(), null);
    assert.equal(await getShopManager('shop-1'), null);
  }
});

test('pairing codes cannot be guessed: 10 tries per network and 300 in total', async t => {
  onCloudflare(t);
  const table = attemptTable();
  let codes = 0;
  const { POST } = load('src/app/api/agent/pair/route.ts', { '@/lib/prisma': { prisma: { ...table, $transaction: async run => {
    codes++;
    return run({ $queryRaw: async () => [] });
  } } } });
  const pair = address => POST(post({ code: '123456' }, { 'cf-connecting-ip': address }));
  const burst = await Promise.all(Array.from({ length: 14 }, () => pair('203.0.113.1')));
  assert.deepEqual(burst.map(r => r.status).sort(), [...Array(10).fill(400), ...Array(4).fill(429)]);
  assert.equal(codes, 10, 'refused tries never look a code up');
  for (let i = 0; i < 290; i++) assert.equal((await pair(`2001:db8:0:${i.toString(16)}::1`)).status, 400);
  assert.equal((await pair('198.51.100.9')).status, 429);
});

function ownerOrders({ user = { role: 'SHOP_OWNER', shopId: 'shop-1' }, status, files } = {}) {
  const order = { id: 'order-1', shopId: 'shop-1', status, updatedAt: new Date(0), files: files ?? [{ status: 'UPLOADED', cloudinaryUrl: 'r2:x', expiresAt: new Date(Date.now() + 60_000) }] };
  const writes = [];
  const { POST } = load('src/app/api/owner/orders/[orderId]/status/route.ts', {
    '@/lib/admin-session': { getSessionUser: async () => user },
    '@/lib/complete-print': { completePrint: async () => { writes.push('PRINTED'); return { count: 1 }; }, purgeCompletedPrint() {} },
    '@/lib/prisma': { prisma: { order: {
      findFirst: async ({ where }) => !where.shopId && user.role === 'PLATFORM_ADMIN' || where.shopId === order.shopId ? order : null,
      updateMany: async ({ where, data }) => { assert.equal(where.status, status); writes.push(data.status); return { count: 1 }; },
    } } },
  });
  return { writes, change: to => POST(post({ status: to }), { params: Promise.resolve({ orderId: order.id }) }) };
}

test('an owner can only make the order changes their buttons offer, and never print an unpaid order', async () => {
  const allowed = {
    PAID_QUEUED: ['AWAITING_APPROVAL', 'NEEDS_ATTENTION'],
    PRINTED: ['PRINTING'],
    CANCELLED: ['AWAITING_APPROVAL', 'PAID_QUEUED', 'PRINTING', 'NEEDS_ATTENTION'],
  };
  for (const from of Object.values(OrderStatus)) for (const to of Object.values(OrderStatus)) {
    const { change, writes } = ownerOrders({ status: from });
    const expected = !allowed[to] ? 400 : allowed[to].includes(from) ? 200 : 409;
    assert.equal((await change(to)).status, expected, `${from} → ${to}`);
    assert.deepEqual(writes, expected === 200 ? [to] : []);
  }
  for (const bad of [undefined, null, 5, 'constructor', ['PRINTED']]) assert.equal((await ownerOrders({ status: 'PRINTING' }).change(bad)).status, 400);
  assert.equal((await ownerOrders({ user: null, status: 'PRINTING' }).change('PRINTED')).status, 401);
  assert.equal((await ownerOrders({ user: { role: 'SHOP_OWNER', shopId: 'shop-2' }, status: 'PRINTING' }).change('PRINTED')).status, 404);
  assert.equal((await ownerOrders({ user: { role: 'SHOP_OWNER', shopId: null }, status: 'PRINTING' }).change('PRINTED')).status, 404);
  assert.equal((await ownerOrders({ user: { role: 'PLATFORM_ADMIN', shopId: null }, status: 'PRINTING' }).change('PRINTED')).status, 200);
  assert.equal((await ownerOrders({ status: 'NEEDS_ATTENTION', files: [] }).change('PAID_QUEUED')).status, 422);
});

test('owner settings refuse bad prices and switches without saving anything', async () => {
  let manager = { role: 'SHOP_OWNER' };
  let shop = { isTestShop: false };
  let saved = [];
  const { POST } = load('src/app/api/owner/shops/[shopId]/settings/route.ts', {
    '@/lib/admin-session': { getShopManager: async () => manager },
    '@/lib/prisma': { prisma: { $transaction: async run => run({
      $queryRaw: async () => shop ? [shop] : [],
      shop: { update: async ({ data }) => saved.push(data) },
      shopPricingTier: { deleteMany: async ({ where }) => saved.push(where.minPages.lte), createMany: async ({ data }) => saved.push(...data.map(tier => `${tier.mode} ${tier.pricePerPage}`)) },
    }) } },
  });
  const save = body => POST(post(body), { params: Promise.resolve({ shopId: 'shop-1' }) });
  for (const body of [null, [], 'x', { autoPrintEnabled: 'yes' }, { simulationEnabled: 1 }, { pricing: null }, { pricing: {} },
    { pricing: { BW: 2 } }, { pricing: { BW: -2, COLOR: 5 } }, { pricing: { BW: 0, COLOR: 5 } }, { pricing: { BW: 2, COLOR: 1.234 } }, { pricing: { BW: 1e21, COLOR: 5 } }]) {
    assert.equal((await save(body)).status, 400, JSON.stringify(body));
  }
  assert.deepEqual(saved, []);
  // Exactly what the settings page sends.
  assert.equal((await save({ autoPrintEnabled: true, simulationEnabled: true, pricing: { BW: 2.5, COLOR: 10 } })).status, 200);
  assert.deepEqual(saved.map(entry => typeof entry === 'object' ? { ...entry } : entry), [{ autoPrintEnabled: true }, 1, 'BW 2.5', 'COLOR 10'], 'simulation is only for test shops');
  saved = [];
  shop = { isTestShop: true };
  assert.equal((await save({ simulationEnabled: true })).status, 200);
  assert.equal(saved[0].simulationEnabled, true);
  shop = null;
  assert.equal((await save({ autoPrintEnabled: true })).status, 404);
  manager = null;
  assert.equal((await save({ autoPrintEnabled: true })).status, 401);
});

test('one order cannot carry absurd numbers of copies, files or pages', async () => {
  let pages = 1;
  let created = 0;
  const { POST } = load('src/app/api/orders/route.ts', {
    '@/lib/print-upload-ticket': { readPrintUpload: async (_kind, id) => ({ id, shopId: 'shop-1', pages, originalName: 'a.pdf', storage: 'r2:a', expiresAt: Date.now() + 60_000 }) },
    '@/lib/prisma': { prisma: {
      shop: { findUnique: async () => ({ status: 'ACTIVE', trial: null, autoPrintEnabled: true, pricingTiers: [{ mode: 'BW', minPages: 1, pricePerPage: 1 }] }) },
      order: { findUnique: async () => null, create: async ({ data }) => { created++; return data; } },
    } },
  });
  const order = (copies, files = 1) => POST(post({ orderId: crypto.randomUUID(), shopId: 'shop-1', receipts: Array.from({ length: files }, (_, i) => 'file-' + i), printMode: 'BW', sides: 'SINGLE', copies }));
  assert.equal((await order(1000)).status, 400);
  assert.equal((await order(1, 101)).status, 400);
  pages = 101;
  assert.equal((await order(999)).status, 400, '100,899 pages');
  assert.equal(created, 0);
  pages = 100;
  assert.equal((await order(999)).status, 200);
  assert.equal((await order(1, 100)).status, 200);
});

test('cleanup works in batches, saves progress file by file and skips storage it has no keys for', async t => {
  const env = { CRON_SECRET: process.env.CRON_SECRET, CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET };
  t.after(() => { for (const [key, value] of Object.entries(env)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  process.env.CRON_SECRET = 'cron';
  delete process.env.CLOUDINARY_API_SECRET;
  const cleared = [];
  let query;
  const { GET } = load('src/app/api/cron/cleanup/route.ts', {
    '@/lib/delete-print-assets': { deletePrintAssets: async file => { if (file.id === 'b') throw new Error('Storage unavailable'); } },
    '@/lib/prisma': { prisma: {
      order: { updateMany: async () => ({ count: 0 }) }, agentDiagnostic: { deleteMany: async () => {} }, agentLoginAttempt: { deleteMany: async () => {} },
      file: { findMany: async input => { query = input; return ['a', 'b', 'c'].map(id => ({ id, orderId: id })); }, updateMany: async ({ where }) => { cleared.push(where.id); } },
      $transaction: async run => run({ order: { findUnique: async () => ({ id: 'o', status: 'AWAITING_PAYMENT' }), updateMany: async () => ({ count: 1 }) }, file: { update: async () => {} } }),
    } },
  });
  const run = () => GET(new Request('https://shop.test/api/cron/cleanup', { headers: { authorization: 'Bearer cron' } }));
  const result = await (await run()).json();
  assert.deepEqual([result.deleted, result.failed], [2, 1]);
  assert.deepEqual(cleared, ['a', 'c'], 'one failure does not lose the others');
  assert.ok(query.take <= 45, 'Workers allow 50 outgoing requests per run on the free plan');
  assert.deepEqual(JSON.parse(JSON.stringify(query.orderBy)), { order: { updatedAt: 'asc' } }, 'failed files go to the back');
  assert.ok(!JSON.stringify(query.where.OR).includes('"not"'), 'Cloudinary files are left for a deployment that can delete them');
  process.env.CLOUDINARY_API_SECRET = 'set';
  await run();
  assert.ok(JSON.stringify(query.where.OR).includes('"not"'));
});

test('the Cloudflare entry point forces HTTPS and stops floods and huge requests before the site', async () => {
  const { default: worker } = load('infra/cloudflare-worker.ts', {
    '../.open-next/worker.js': { __esModule: true, default: { fetch: async () => new Response('site') } },
    './qr-shop': { qrShop: async slug => new Response('shop ' + slug) },
  });
  const limited = [];
  let allow = true;
  const env = { ASSETS: { fetch: async () => new Response('qr page') }, PUBLIC_REQUESTS: { limit: async ({ key }) => { limited.push(key); return { success: allow }; } } };
  const send = (url, init = {}, bindings = env) => worker.fetch(new Request(url, { ...init, headers: { 'cf-connecting-ip': '2001:db8:1:2::9', ...init.headers } }), bindings, {});

  for (const [from, to] of [
    ['http://www.scanitprintit.in/login?a=1', 'https://www.scanitprintit.in/login?a=1'],
    ['http://scanitprintit.in/s/shop', 'https://www.scanitprintit.in/s/shop'],
    ['https://scanitprintit.in/', 'https://www.scanitprintit.in/'],
  ]) {
    const response = await send(from);
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('location'), to);
  }
  assert.equal(await (await send('http://localhost:8787/login')).text(), 'site', 'local previews stay on http');
  assert.equal(await (await send('https://www.scanitprintit.in/s/shop')).text(), 'qr page');

  const site = 'https://www.scanitprintit.in';
  allow = false;
  for (const [url, init] of [['/api/uploads', { method: 'POST' }], ['/api/auth/login', { method: 'POST' }], ['/sales', { method: 'POST' }], ['/api/print-shop?slug=x'], ['/s/shop/poster']]) {
    const response = await send(site + url, init);
    assert.equal(response.status, 429, url);
    assert.match((await response.json()).error, /Too many requests/);
  }
  assert.deepEqual([...new Set(limited)], ['2001:db8:1:2::/64']);
  // Page views, queue checks and status checks are never counted.
  for (const url of ['/login', '/admin', '/api/agent/jobs?modes=BW', '/api/orders/x/status', '/api/owner/dashboard']) assert.equal((await send(site + url)).status, 200, url);
  allow = true;
  assert.equal(await (await send(site + '/api/print-shop?slug=x')).text(), 'shop x');
  assert.equal((await send(site + '/api/orders', { method: 'POST' }, { ASSETS: env.ASSETS })).status, 200, 'works without the binding');
  assert.equal((await send(site + '/api/orders', { method: 'POST', headers: { 'content-length': '1000001' } })).status, 413);
});

test('attempt limits hold against real parallel requests', { skip: !process.env.TEST_DATABASE_URL && 'set TEST_DATABASE_URL to run' }, async t => {
  const { PrismaClient } = require('@prisma/client');
  const { PrismaPg } = require('@prisma/adapter-pg');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.TEST_DATABASE_URL, max: 12 }) });
  t.after(() => prisma.$disconnect());
  const { countAttempt } = load('src/lib/attempt-limits.ts');
  const account = crypto.randomUUID();
  const limits = { here: 10, network: 1000, account: 25 };
  const burst = (network, tries = 30) => Promise.all(Array.from({ length: tries }, () => countAttempt(prisma, 'test', account + network, account, limits)));
  const allowed = tries => tries.filter(attempt => !attempt.blocked && !attempt.accountBlocked).length;
  assert.equal(allowed(await burst('a')), 10, 'thirty at once: exactly ten go ahead');
  assert.equal(allowed(await burst('b')), 10, 'refused tries did not use up the shared allowance');
  const third = await burst('c');
  assert.equal(allowed(third), 5, 'the account reaches 25 tries from all networks');
  assert.equal(third.filter(attempt => attempt.accountBlocked).length, 5);
  assert.equal(allowed(await burst('d', 1)), 0);
  // The window restarts after 15 minutes.
  await prisma.$executeRaw`UPDATE "AgentLoginAttempt" SET "windowStart" = "windowStart" - interval '16 minutes'`;
  const [fresh] = await burst('a', 1);
  assert.deepEqual([fresh.blocked, fresh.accountBlocked], [false, false]);
  assert.equal(allowed(await burst('a', 9)), 9);
  assert.equal(allowed(await burst('a', 1)), 0);
  await fresh.clear();
  assert.equal(allowed(await burst('a', 1)), 1, 'a success gives this network its tries back');
});
