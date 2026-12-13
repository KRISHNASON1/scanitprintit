// Bulk page discounts: the price rule, the order total, and saving rates from the agent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const ts = require('typescript');
const { createRequire } = require('node:module');

const root = path.resolve(__dirname, '../..');
function load(relative, overrides = {}) {
  const file = path.join(root, relative);
  const localRequire = createRequire(file);
  const loadedModule = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const resolve = name => Object.hasOwn(overrides, name) ? overrides[name]
    : name.startsWith('@/') ? load('src/' + name.slice(2) + '.ts', overrides) : localRequire(name);
  vm.runInNewContext(code, { module: loadedModule, exports: loadedModule.exports, require: resolve, process, console, Buffer, URL, Request, Response, Date }, { filename: file });
  return loadedModule.exports;
}

const pricing = load('src/lib/print-pricing.ts');
const tiers = [
  { mode: 'BW', minPages: 1, pricePerPage: 2 },
  { mode: 'BW', minPages: 100, pricePerPage: 1.5 },
  { mode: 'BW', minPages: 500, pricePerPage: 1 },
  { mode: 'COLOR', minPages: 1, pricePerPage: 10 },
  { mode: 'COLOR', minPages: 100, pricePerPage: 8 },
];

test('a bulk rate applies to the whole order from its page count', () => {
  assert.equal(pricing.priceFor(tiers, 'BW', 99).pricePerPage, 2);
  assert.equal(pricing.priceFor(tiers, 'BW', 99).bulk, null);
  assert.equal(pricing.priceFor(tiers, 'BW', 100).pricePerPage, 1.5);
  assert.equal(pricing.priceFor(tiers, 'BW', 101).pricePerPage, 1.5);
  assert.equal(pricing.priceFor(tiers, 'BW', 499).pricePerPage, 1.5);
  assert.equal(pricing.priceFor(tiers, 'BW', 500).pricePerPage, 1);
  assert.equal(pricing.priceFor(tiers, 'COLOR', 150).pricePerPage, 8);
  assert.equal(pricing.totalFor(tiers, 'BW', 99), 198);
  assert.equal(pricing.totalFor(tiers, 'BW', 120), 180);
  assert.equal(pricing.totalFor(tiers, 'COLOR', 100), 800);
});

test('base price ignores bulk rows, whatever order they are stored in', () => {
  const shuffled = [...tiers].reverse();
  assert.equal(pricing.basePrice(shuffled, 'BW'), 2);
  assert.equal(pricing.basePrice(shuffled, 'COLOR'), 10);
  assert.deepEqual([...pricing.bulkRates(shuffled, 'BW')].map(r => ({ ...r })), [{ minPages: 100, pricePerPage: 1.5 }, { minPages: 500, pricePerPage: 1 }]);
});

test('shops without bulk rates, and old rows without a page count, keep their price', () => {
  const plain = [{ mode: 'BW', minPages: 1, pricePerPage: 3 }, { mode: 'COLOR', minPages: 1, pricePerPage: 12 }];
  assert.equal(pricing.priceFor(plain, 'BW', 1000).pricePerPage, 3);
  assert.equal(pricing.priceFor(plain, 'COLOR', 1000).pricePerPage, 12);
  assert.equal(pricing.priceFor([{ mode: 'COLOR', pricePerPage: 12 }], 'COLOR', 500).pricePerPage, 12);
  // A "discount" that is not cheaper than the normal price is never charged.
  assert.equal(pricing.priceFor([...plain, { mode: 'BW', minPages: 50, pricePerPage: 4 }], 'BW', 60).pricePerPage, 3);
});

test('bulk rates from settings are checked before saving', () => {
  const base = { BW: 2, COLOR: 10 };
  const ok = pricing.parseBulkTiers([{ minPages: 100, bw: 1.5, color: null }, { minPages: 500, bw: 1, color: 7 }], base);
  assert.deepEqual([...ok.tiers].map(t => ({ ...t })), [
    { mode: 'BW', minPages: 100, pricePerPage: 1.5 },
    { mode: 'BW', minPages: 500, pricePerPage: 1 },
    { mode: 'COLOR', minPages: 500, pricePerPage: 7 },
  ]);
  assert.deepEqual(pricing.parseBulkTiers([], base).tiers.length, 0);
  for (const bad of [
    [{ minPages: 1, bw: 1 }],
    [{ minPages: 100.5, bw: 1 }],
    [{ minPages: 100, bw: 1 }, { minPages: 100, color: 5 }],
    [{ minPages: 100, bw: null, color: '' }],
    [{ minPages: 100, bw: 0 }],
    [{ minPages: 100, bw: 2 }],
    [{ minPages: 100, color: 11 }],
    'nope',
    [{ minPages: 2, bw: 1 }, { minPages: 3, bw: 1 }, { minPages: 4, bw: 1 }, { minPages: 5, bw: 1 }],
  ]) assert.ok('error' in pricing.parseBulkTiers(bad, base), JSON.stringify(bad));
});

test('orders are charged the bulk rate and record it for the checkout page', async () => {
  const shop = { status: 'ACTIVE', trial: null, autoPrintEnabled: true, pricingTiers: tiers };
  const orders = new Map();
  let pages = 0;
  const createOrder = load('src/app/api/orders/route.ts', {
    '@/lib/shop-trial': { shopOrderAccessSelect: {}, shopAcceptsOrders: () => true, shopOrderClosedMessage: 'closed', trialState: () => 'none' },
    '@/lib/print-upload-ticket': { readPrintUpload: async (_type, id) => ({ id, shopId: 'shop-1', expiresAt: Date.now() + 60_000, originalName: 'a.pdf', storage: 'r2:a', pages }) },
    '@/lib/prisma': { prisma: {
      shop: { findUnique: async () => shop },
      order: { findUnique: async ({ where }) => orders.get(where.id), create: async ({ data }) => { const o = { ...data, files: data.files.create }; orders.set(data.id, o); return o; } },
    } },
  }).POST;
  const send = async (filePages, copies, printMode = 'BW') => {
    pages = filePages;
    const orderId = crypto.randomUUID();
    const body = await (await createOrder(new Request('http://localhost/api/orders', { method: 'POST', body: JSON.stringify({ orderId, shopId: 'shop-1', receipts: [orderId], printMode, sides: 'SINGLE', copies }) }))).json();
    return { body, order: orders.get(orderId) };
  };

  const small = await send(33, 3); // 99 pages
  assert.equal(small.body.totalAmount, 198);
  assert.equal(small.order.settings.pricePerPage, 2);
  assert.equal(small.order.settings.bulkFromPages, undefined);

  const bulk = await send(50, 2); // 100 pages: copies count towards the total
  assert.equal(bulk.body.totalAmount, 150);
  assert.equal(bulk.order.settings.pricePerPage, 1.5);
  assert.equal(bulk.order.settings.basePricePerPage, 2);
  assert.equal(bulk.order.settings.bulkFromPages, 100);

  assert.equal((await send(120, 1, 'COLOR')).body.totalAmount, 960);
});

test('agent settings save bulk rates, and saves without them keep the saved ones', async () => {
  let rows = tiers.map(t => ({ ...t, shopId: 'shop-1' }));
  const token = 'agent-token';
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const matches = (row, where) => Object.entries(where).every(([key, value]) => {
    if (key === 'OR') return value.some(w => matches(row, w));
    if (value && typeof value === 'object') return ('lte' in value ? row[key] <= value.lte : true) && ('gt' in value ? row[key] > value.gt : true) && ('gte' in value ? row[key] >= value.gte : true);
    return row[key] === value;
  });
  const shopPricingTier = {
    findMany: async () => rows,
    deleteMany: async ({ where }) => { rows = rows.filter(row => !matches(row, where)); },
    createMany: async ({ data }) => { rows.push(...data); },
  };
  const prisma = {
    agent: { findFirst: async ({ where, include }) => {
      if (where.tokenHash !== tokenHash) return null;
      const order = include.shop.include.pricingTiers.orderBy;
      const sorted = order ? [...rows].sort((a, b) => a.minPages - b.minPages) : rows;
      return { shopId: 'shop-1', shop: { isTestShop: false, autoPrintEnabled: true, simulationEnabled: false, pricingTiers: sorted } };
    } },
    $transaction: async callback => callback({ $queryRaw: async () => [], shop: { update: async () => ({}) }, shopPricingTier }),
  };
  const { GET, PATCH } = load('src/app/api/owner/settings/route.ts', {
    '@/lib/prisma': { prisma },
    'next/server': { NextResponse: { json: (body, init) => Response.json(body, init) } },
  });
  const patch = body => PATCH(new Request('http://localhost/api/owner/settings', { method: 'PATCH', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }));
  const bulkRows = () => rows.filter(r => r.minPages > 1).map(({ mode, minPages, pricePerPage }) => `${mode}:${minPages}:${pricePerPage}`).sort();

  // Older agents read the first tier of each mode as the normal price, so it must come first.
  rows = [...rows].reverse();
  const listed = (await (await GET(new Request('http://localhost/api/owner/settings', { headers: { authorization: `Bearer ${token}` } }))).json()).pricingTiers;
  assert.equal(listed.find(t => t.mode === 'BW').pricePerPage, 2);
  assert.equal(listed.find(t => t.mode === 'COLOR').pricePerPage, 10);

  // An older agent only sends base prices and auto-print: bulk rates stay.
  assert.equal((await patch({ autoPrintEnabled: true, bwPricePerPage: 2, colorPricePerPage: 10 })).status, 200);
  assert.deepEqual(bulkRows(), ['BW:100:1.5', 'BW:500:1', 'COLOR:100:8']);

  // An older agent's save gets no bulkTiersSaved, so the agent can tell bulk rates were not involved.
  assert.equal((await (await patch({ bwPricePerPage: 2, colorPricePerPage: 10 })).json()).bulkTiersSaved, undefined);

  const beforeInvalid = JSON.stringify(rows);
  for (const body of [null, [], {}, { autoPrintEnabled: 'false' }, { simulationEnabled: true },
    { bwPricePerPage: '2 rupees' }, { bwPricePerPage: -1 }, { bwPricePerPage: '' }, { bwPricePerPage: 0 },
    { colorPricePerPage: 0.001 }, { colorPricePerPage: [2] }, { bulkTiers: [{ minPages: [3], bw: true }] },
    { autoPrintEnabled: true, bulkTiers: [{ minPages: 4, bw: 0.001 }] }]) {
    assert.equal((await patch(body)).status, 400);
    assert.equal(JSON.stringify(rows), beforeInvalid);
  }
  assert.equal((await patch({ bwPricePerPage: '2.00' })).status, 200);
  assert.equal(rows.find(r => r.mode === 'COLOR' && r.minPages === 1).pricePerPage, 10);

  // Paise work: ₹0.50 a page.
  const half = await patch({ bwPricePerPage: 2, colorPricePerPage: 10, bulkTiers: [{ minPages: 100, bw: 0.5, color: 0.5 }] });
  assert.equal((await half.json()).bulkTiersSaved, 1);
  assert.deepEqual(bulkRows(), ['BW:100:0.5', 'COLOR:100:0.5']);
  assert.equal(pricing.totalFor(rows, 'BW', 150), 75);
  assert.equal(pricing.totalFor(rows, 'COLOR', 101), 50.5);

  // The new Settings tab replaces them, and the server confirms how many rates it stored.
  const saved = await patch({ bwPricePerPage: 2, colorPricePerPage: 10, bulkTiers: [{ minPages: 200, bw: 1.25, color: null }] });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).bulkTiersSaved, 1);
  assert.deepEqual(bulkRows(), ['BW:200:1.25']);

  // Invalid rates are refused and nothing changes.
  const refused = await patch({ bwPricePerPage: 2, colorPricePerPage: 10, bulkTiers: [{ minPages: 200, bw: 3 }] });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /less than the normal/);
  assert.deepEqual(bulkRows(), ['BW:200:1.25']);

  // Lowering the normal price below a bulk rate drops that rate.
  assert.equal((await patch({ bwPricePerPage: 1, colorPricePerPage: 10 })).status, 200);
  assert.deepEqual(bulkRows(), []);
  assert.equal(rows.filter(r => r.minPages <= 1).length, 2);

  // Removing every discount.
  await patch({ bwPricePerPage: 2, colorPricePerPage: 10, bulkTiers: [{ minPages: 100, bw: 1.5 }] });
  await patch({ bwPricePerPage: 2, colorPricePerPage: 10, bulkTiers: [] });
  assert.deepEqual(bulkRows(), []);
});
