// Several PCs on one Shop ID, against a real Postgres (the guarantees rely on row locks and
// conditional updates, which a mock cannot prove). Skipped unless TEST_DATABASE_URL is set:
//   TEST_DATABASE_URL=postgresql://postgres@localhost:54329/sipi_test node --test scripts/tests/multi-device.test.cjs
// The database needs the current schema (prisma db push, or production's schema plus scripts/sql/multi-device.sql).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const ts = require('typescript');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '../..');
const DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = !DATABASE_URL && 'set TEST_DATABASE_URL to run';

let prisma;
const cache = new Map();
function load(relative, overrides) {
  const file = path.join(root, relative);
  if (cache.has(file)) return cache.get(file);
  const localRequire = createRequire(file);
  const loaded = { exports: {} };
  cache.set(file, loaded.exports);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const req = name => Object.hasOwn(overrides, name) ? overrides[name]
    : name.startsWith('@/') ? load('src/' + name.slice(2) + (fs.existsSync(path.join(root, 'src', name.slice(2) + '.ts')) ? '.ts' : '.tsx'), overrides)
    : localRequire(name);
  vm.runInNewContext(code, { module: loaded, exports: loaded.exports, require: req, process, console, Buffer, URL, URLSearchParams, Request, Response, Headers, Date, TextEncoder, setTimeout, clearTimeout }, { filename: file });
  cache.set(file, loaded.exports);
  return loaded.exports;
}

let routes;
let NextRequest;
function setupRoutes() {
  const { PrismaClient } = require('@prisma/client');
  const { PrismaPg } = require('@prisma/adapter-pg');
  prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL, max: 12 }) });
  const nextServer = require('next/server');
  NextRequest = nextServer.NextRequest;
  // No storage credentials here: hand file links back unsigned.
  const overrides = { '@/lib/prisma': { prisma }, 'next/server': { ...nextServer, after: () => {} }, '@/lib/print-download': { printDownloadUrl: source => source } };
  routes = {
    login: load('src/app/api/agent/login/route.ts', overrides),
    pair: load('src/app/api/agent/pair/route.ts', overrides),
    jobs: load('src/app/api/agent/jobs/route.ts', overrides),
    status: load('src/app/api/agent/jobs/[orderId]/status/route.ts', overrides),
    actions: load('src/app/api/agent/jobs/[orderId]/actions/route.ts', overrides),
    settings: load('src/app/api/owner/settings/route.ts', overrides),
    devices: load('src/app/api/agent/devices/route.ts', overrides),
  };
  return load('src/lib/passwords.ts', overrides);
}

const call = async (handler, url, { method = 'GET', token, body, params } = {}) => {
  const req = new NextRequest(`http://localhost${url}`, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const res = await handler(req, params ? { params: Promise.resolve(params) } : undefined);
  return { status: res.status, data: await res.json() };
};
const deviceId = () => crypto.randomUUID();

async function makeShop(passwords, password = 'correct horse') {
  const id = crypto.randomUUID();
  const username = `shop-${id.slice(0, 8)}`;
  await prisma.shop.create({ data: { id, name: 'Test Copy Centre', slug: username, status: 'ACTIVE', autoPrintEnabled: true,
    user: { create: { username, password: await passwords.hashPassword(password), role: 'SHOP_OWNER' } } } });
  return { id, username, password };
}
let orderSeq = 0;
async function makeOrder(shopId, mode, minutesAgo = 0) {
  return prisma.order.create({ data: {
    shopId, orderNumber: `T${Date.now()}${orderSeq++}`, status: 'PAID_QUEUED', totalAmount: 10,
    settings: mode ? { mode, copies: 1, sides: 'SINGLE' } : undefined,
    createdAt: new Date(Date.now() - minutesAgo * 60_000),
    files: { create: { originalName: 'a.pdf', cloudinaryUrl: 'https://files.test/a.pdf', expiresAt: new Date(Date.now() + 3_600_000) } },
  } });
}
const login = (shop, extra = {}) => call(routes.login.POST, '/api/agent/login', { method: 'POST', body: { shopId: shop.username, password: shop.password, ...extra } });

test('multi-device against Postgres', { skip }, async t => {
  process.env.JWT_SECRET ||= 'multi-device-test';
  delete process.env.PRINT_WEB_HOST; delete process.env.VERCEL;
  const passwords = setupRoutes();
  t.after(() => prisma.$disconnect());
  // Every sign-in here comes from one address: start clean so repeated runs do not reach the network limit.
  await prisma.agentLoginAttempt.deleteMany();

  await t.test('concurrent edits preserve valid base prices and bulk discounts', async () => {
    const shop = await makeShop(passwords);
    const first = (await login(shop, { deviceId: deviceId() })).data.token;
    const second = (await login(shop, { deviceId: deviceId() })).data.token;
    const save = (token, body) => call(routes.settings.PATCH, '/api/owner/settings', { method: 'PATCH', token, body });
    const prices = await Promise.all([save(first, { bwPricePerPage: 5 }), save(second, { colorPricePerPage: 7 })]);
    assert.deepEqual(prices.map(r => r.status), [200, 200]);
    const [reduced, discount] = await Promise.all([
      save(first, { bwPricePerPage: 2 }), save(second, { bulkTiers: [{ minPages: 30, bw: 3 }] }),
    ]);
    assert.equal(reduced.status, 200);
    assert.ok([200, 400].includes(discount.status));
    const result = await call(routes.settings.GET, '/api/owner/settings', { token: first });
    assert.deepEqual(result.data.pricingTiers.map(tier => [tier.mode, tier.pricePerPage]).sort(), [['BW', 2], ['COLOR', 7]]);
  });

  await t.test('five PCs signing in at the same moment: exactly three get in, the rest are told which PCs hold the slots', async () => {
    const shop = await makeShop(passwords);
    const results = await Promise.all([1, 2, 3, 4, 5].map(n => login(shop, { deviceId: deviceId(), deviceName: `PC ${n}` })));
    assert.equal(results.filter(r => r.status === 200).length, 3);
    const refused = results.filter(r => r.status === 409);
    assert.equal(refused.length, 2);
    for (const r of refused) { assert.equal(r.data.code, 'DEVICE_LIMIT'); assert.equal(r.data.devices.length, 3); }
    assert.equal(await prisma.agent.count({ where: { shopId: shop.id } }), 3);
  });

  await t.test('signing in again on the same PC keeps its slot; replacing a PC signs that PC out; signing out frees a slot', async () => {
    const shop = await makeShop(passwords);
    const [a, b, c] = [deviceId(), deviceId(), deviceId()];
    const tokenA = (await login(shop, { deviceId: a, deviceName: 'Counter' })).data.token;
    await login(shop, { deviceId: b, deviceName: 'Colour' });
    const tokenC = (await login(shop, { deviceId: c, deviceName: 'Office' })).data.token;
    const again = await login(shop, { deviceId: a, deviceName: 'Counter' });
    assert.equal(again.status, 200, 'the same PC signs in again without needing a free slot');
    assert.equal(await prisma.agent.count({ where: { shopId: shop.id } }), 3);
    assert.equal((await call(routes.jobs.GET, '/api/agent/jobs', { token: tokenA })).status, 401, 'its old token stops working');

    const full = await login(shop, { deviceId: deviceId(), deviceName: 'New laptop' });
    assert.equal(full.status, 409);
    const office = full.data.devices.find(d => d.name === 'Office');
    const replaced = await login(shop, { deviceId: deviceId(), deviceName: 'New laptop', replaceDeviceId: office.id });
    assert.equal(replaced.status, 200);
    assert.equal((await call(routes.jobs.GET, '/api/agent/jobs', { token: tokenC })).status, 401, 'the replaced PC is signed out');
    const names = (await prisma.agent.findMany({ where: { shopId: shop.id }, select: { deviceName: true } })).map(d => d.deviceName).sort();
    assert.deepEqual(names, ['Colour', 'Counter', 'New laptop']);

    const out = await call(routes.devices.DELETE, '/api/agent/devices', { method: 'DELETE', token: replaced.data.token });
    assert.equal(out.status, 200);
    assert.equal(await prisma.agent.count({ where: { shopId: shop.id } }), 2);
    assert.equal((await login(shop, { deviceId: deviceId() })).status, 200, 'the freed slot can be used');
  });

  await t.test('apps without a device id (older versions) share one slot, as before', async () => {
    const shop = await makeShop(passwords);
    const first = await login(shop);
    const second = await login(shop);
    assert.equal(first.status, 200); assert.equal(second.status, 200);
    const rows = await prisma.agent.findMany({ where: { shopId: shop.id } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].deviceId, 'legacy');
  });

  await t.test('three PCs racing for one order: exactly one claims it, and only that PC can report its result', async () => {
    const shop = await makeShop(passwords);
    const tokens = [];
    for (let i = 0; i < 3; i++) tokens.push((await login(shop, { deviceId: deviceId() })).data.token);
    const order = await makeOrder(shop.id, 'BW');
    const polls = await Promise.all(tokens.map(token => call(routes.jobs.GET, '/api/agent/jobs', { token })));
    for (const poll of polls) assert.equal(poll.data.jobs[0]?.id, order.id, 'every PC sees the queued order');

    const statusUrl = `/api/agent/jobs/${order.id}/status`;
    const claims = await Promise.all(tokens.map(token => call(routes.status.POST, statusUrl, { method: 'POST', token, body: { status: 'PRINTING' }, params: { orderId: order.id } })));
    const winners = claims.map((r, i) => r.status === 200 ? i : -1).filter(i => i >= 0);
    assert.equal(winners.length, 1, 'exactly one PC wins the claim');
    assert.equal(claims.filter(r => r.status === 409).length, 2);
    const winner = tokens[winners[0]];
    const losers = tokens.filter(token => token !== winner);

    for (const token of losers) {
      const flagged = await call(routes.status.POST, statusUrl, { method: 'POST', token, body: { status: 'NEEDS_ATTENTION' }, params: { orderId: order.id } });
      assert.equal(flagged.status, 409, 'a PC that lost the claim cannot flag the order (which would let it be retried and printed twice)');
      const printed = await call(routes.status.POST, statusUrl, { method: 'POST', token, body: { status: 'PRINTED' }, params: { orderId: order.id } });
      assert.equal(printed.status, 409);
    }
    assert.equal((await prisma.order.findUnique({ where: { id: order.id } })).status, 'PRINTING');
    for (const token of tokens) assert.equal((await call(routes.jobs.GET, '/api/agent/jobs', { token })).data.jobs.length, 0, 'a claimed order is offered to no PC');

    const done = await call(routes.status.POST, statusUrl, { method: 'POST', token: winner, body: { status: 'PRINTED' }, params: { orderId: order.id } });
    assert.equal(done.status, 200);
    assert.equal((await prisma.order.findUnique({ where: { id: order.id } })).status, 'PRINTED');
  });

  await t.test('a retried order can be claimed by any PC again', async () => {
    const shop = await makeShop(passwords);
    const [first, second] = [(await login(shop, { deviceId: deviceId() })).data.token, (await login(shop, { deviceId: deviceId() })).data.token];
    const order = await makeOrder(shop.id, 'BW');
    const statusUrl = `/api/agent/jobs/${order.id}/status`;
    const post = (token, status) => call(routes.status.POST, statusUrl, { method: 'POST', token, body: { status }, params: { orderId: order.id } });
    assert.equal((await post(first, 'PRINTING')).status, 200);
    assert.equal((await post(first, 'NEEDS_ATTENTION')).status, 200);
    const retry = await call(routes.actions.POST, `/api/agent/jobs/${order.id}/actions`, { method: 'POST', token: second, body: { action: 'retry' }, params: { orderId: order.id } });
    assert.equal(retry.status, 200);
    assert.equal((await post(second, 'PRINTING')).status, 200, 'the other PC can now claim it');
    assert.equal((await post(first, 'PRINTED')).status, 409, 'the first PC no longer owns it');
  });

  await t.test('a black & white PC never receives colour orders, and a colour PC never receives black & white ones', async () => {
    const shop = await makeShop(passwords);
    const bw = (await login(shop, { deviceId: deviceId(), deviceName: 'B&W laptop' })).data.token;
    const colour = (await login(shop, { deviceId: deviceId(), deviceName: 'Colour laptop' })).data.token;
    const both = (await login(shop, { deviceId: deviceId(), deviceName: 'Front desk' })).data.token;
    const colourOrder = await makeOrder(shop.id, 'COLOR', 10);
    const bwOrder = await makeOrder(shop.id, 'BW', 5);
    const oldOrder = await makeOrder(shop.id, null, 1); // saved before modes existed: black & white

    const bwPoll = await call(routes.jobs.GET, '/api/agent/jobs?modes=BW', { token: bw });
    assert.equal(bwPoll.data.jobs[0].id, bwOrder.id, 'skips the older colour order');
    const colourPoll = await call(routes.jobs.GET, '/api/agent/jobs?modes=COLOR', { token: colour });
    assert.equal(colourPoll.data.jobs[0].id, colourOrder.id);
    const bothPoll = await call(routes.jobs.GET, '/api/agent/jobs?modes=BW,COLOR', { token: both });
    assert.equal(bothPoll.data.jobs[0].id, colourOrder.id, 'a PC that prints both takes the oldest');

    await prisma.order.updateMany({ where: { id: { in: [bwOrder.id] } }, data: { status: 'PRINTED' } });
    assert.equal((await call(routes.jobs.GET, '/api/agent/jobs?modes=BW', { token: bw })).data.jobs[0].id, oldOrder.id, 'an order without a mode is black & white');
    await prisma.order.updateMany({ where: { id: oldOrder.id }, data: { status: 'PRINTED' } });
    assert.equal((await call(routes.jobs.GET, '/api/agent/jobs?modes=BW', { token: bw })).data.jobs.length, 0, 'only a colour order is left: the B&W PC gets nothing');

    const saved = await call(routes.devices.GET, '/api/agent/devices', { token: both });
    const byName = Object.fromEntries(saved.data.devices.map(d => [d.name, d]));
    assert.deepEqual(byName['B&W laptop'].printModes, ['BW'], 'the poll saves what each PC prints');
    assert.deepEqual(byName['Colour laptop'].printModes, ['COLOR']);
    assert.equal(byName['Front desk'].current, true);
  });

  await t.test('pairing a fourth PC is refused and the pairing code stays usable', async () => {
    const shop = await makeShop(passwords);
    for (let i = 0; i < 3; i++) await login(shop, { deviceId: deviceId() });
    const code = String(crypto.randomInt(100000, 1000000));
    await prisma.pairingCode.create({ data: { code, shopId: shop.id, expiresAt: new Date(Date.now() + 600_000) } });
    const paired = await call(routes.pair.POST, '/api/agent/pair', { method: 'POST', body: { code, deviceId: deviceId() } });
    assert.equal(paired.status, 409);
    assert.ok(await prisma.pairingCode.findUnique({ where: { code } }), 'the code was not used up');
    assert.equal(await prisma.agent.count({ where: { shopId: shop.id } }), 3);
  });

  await t.test('a PC can sign out another PC of the same shop, but not a PC of another shop', async () => {
    const shop = await makeShop(passwords);
    const other = await makeShop(passwords);
    const mine = (await login(shop, { deviceId: deviceId() })).data.token;
    await login(shop, { deviceId: deviceId(), deviceName: 'Spare' });
    await login(other, { deviceId: deviceId() });
    const list = await call(routes.devices.GET, '/api/agent/devices', { token: mine });
    const spare = list.data.devices.find(d => d.name === 'Spare');
    const foreign = await prisma.agent.findFirst({ where: { shopId: other.id } });
    assert.equal((await call(routes.devices.DELETE, `/api/agent/devices?id=${foreign.id}`, { method: 'DELETE', token: mine })).status, 404);
    const removed = await call(routes.devices.DELETE, `/api/agent/devices?id=${spare.id}`, { method: 'DELETE', token: mine });
    assert.equal(removed.status, 200);
    assert.equal(removed.data.devices.length, 1);
    assert.equal(await prisma.agent.count({ where: { shopId: other.id } }), 1);
  });
});
