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
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  vm.runInNewContext(code, { module: loadedModule, exports: loadedModule.exports, require: name => Object.hasOwn(overrides, name) ? overrides[name] : name.startsWith('@/') ? load('src/' + name.slice(2) + '.ts') : localRequire(name), process, console, Buffer, URL, Request, Response, ReadableStream, Date, TextEncoder }, { filename: file });
  return loadedModule.exports;
}
const parser = load('src/lib/diagnostic-events.ts');
const agent = { id: 'agent-test', shopId: 'shop-test' };
const fixture = () => ({ id: crypto.randomUUID(), timestamp: new Date().toISOString(), version: '1.1.6', level: 'error', stage: 'document-render', code: 'ATTEMPT_FAILED', message: 'Rendering failed', data: { bytes: 100 } });
function request(body, token = 'valid') { return new Request('http://localhost/api/agent/diagnostics', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }); }

const shopTrialAccess = load('src/lib/shop-trial.ts', { './shop-finance': load('src/lib/shop-finance.ts') });

test('sales commissions require a current paid subscription and can only be recorded once per shop', async () => {
  const { DEFAULT_COMMISSION_PAISE, activeSalesPlan, salesShopSelect } = load('src/lib/salesmen.ts');
  assert.equal(DEFAULT_COMMISSION_PAISE, 5000);
  const now = new Date('2026-12-12T08:00:00Z');
  const billing = salesShopSelect(now).billingEntries.where;
  assert.equal(billing.amountPaise.gt, 0);
  assert.equal(billing.AND[1].OR[0].nextDueAt.gt.toISOString(), '2026-12-11T18:30:00.000Z');
  const shop = { status: 'ACTIVE', isTestShop: false, trial: null, billingEntries: [], salesCommission: null };
  assert.equal(activeSalesPlan(shop), null);
  assert.equal(activeSalesPlan({ ...shop, billingEntries: [{ plan: 'LIFETIME' }], isTestShop: true }), null);
  assert.equal(activeSalesPlan({ ...shop, billingEntries: [{ plan: 'MONTHLY' }], trial: { convertedAt: null } }), null);

  let admin = null;
  let salespersonId = 'first';
  let writes = 0;
  const options = {
    '@/lib/admin-session': { getPlatformAdmin: async () => admin },
    '@/lib/shop-trial': shopTrialAccess,
    'next/cache': { revalidatePath() {} },
    '@/lib/prisma': { prisma: { $transaction: async callback => callback({
      $queryRaw: async () => [{ id: 'shop-1' }],
      salesShop: { findUnique: async () => ({ salespersonId, salesperson: { commissionPaise: 5000 }, shop }) },
      salesCommission: { create: async ({ data }) => { writes++; shop.salesCommission = data; } },
    }) } },
  };
  const { saveSalesmen } = load('src/app/admin/salesmen-actions.ts', options);
  const record = (id, amount = '5000') => saveSalesmen({}, new Map(Object.entries({
    action: 'record', shopId: 'shop-1', salespersonId: id, reference: 'UTR-1234', expectedPaise: amount,
  })));
  assert.match((await record('first')).error, /Sign in/);
  admin = { id: 'admin-1' };
  assert.match((await record('first')).error, /active paid subscription/);
  shop.billingEntries = [{ plan: 'MONTHLY' }];
  assert.match((await record('first', '4900')).error, /amount changed/);
  assert.match((await record('first')).message, /recorded/);
  assert.equal(shop.salesCommission.amountPaise, 5000);
  assert.match((await record('first')).error, /already been recorded/);
  salespersonId = 'second';
  assert.match((await record('second')).error, /already been recorded/);
  assert.equal(writes, 1);
});

test('each admin register loads only its own report queries', async () => {
  const now = new Date('2026-12-12T08:00:00Z');
  const finance = load('src/lib/shop-finance.ts');
  const window = finance.payoutWindow(undefined, now);
  const queries = [];
  const shop = { id: 'shop-1', createdAt: now, agents: [{ status: 'ONLINE', lastSeenAt: now }] };
  const loadRows = (query, rows) => async () => { queries.push(query); return rows; };
  const { loadAdminRegister } = load('src/lib/admin-register.ts', {
    '@/lib/admin-finance': {
      emptyFinanceStats: { orders: 0, eligiblePaise: 0 },
      orderActivityStats: loadRows('activity', [{ shopId: shop.id, orders: 2 }]),
      orderFinanceStats: loadRows('payout totals', [{ shopId: shop.id, eligiblePaise: 400 }]),
    },
    '@/lib/prisma': { prisma: {
      shop: { findMany: async ({ select }) => { queries.push('shops'); return [select.agents ? shop : { ...shop, agents: undefined }]; } },
      shopBillingEntry: { aggregate: loadRows('subscription total', { _sum: { amountPaise: 30000 } }) },
      shopPayout: {
        groupBy: async ({ where }) => {
          assert.equal(where.status, 'PAID');
          return loadRows('paid total', [{ shopId: shop.id, _sum: { amountPaise: 1000 } }])();
        },
        findMany: loadRows('settlements', [{ shopId: shop.id, status: 'PREPARED', amountPaise: 900 }]),
      },
    } },
  });
  const subscriptions = await loadAdminRegister('subscriptions', window, now);
  assert.deepEqual(queries.splice(0), ['shops', 'subscription total']);
  assert.equal(subscriptions.subscriptionTotal, 30000);
  const activity = await loadAdminRegister('shops', window, now);
  assert.deepEqual(queries.splice(0), ['shops', 'activity']);
  assert.equal(activity.shops[0].online, true);
  assert.equal(activity.shops[0].stats.orders, 2);
  const payouts = await loadAdminRegister('payouts', window, now);
  assert.deepEqual(queries, ['shops', 'payout totals', 'paid total', 'settlements']);
  assert.equal(payouts.shops[0].preparedPaise, 900);
  assert.equal(payouts.shops[0].paidOutPaise, 1000);
  assert.equal(payouts.shops[0].stats.eligiblePaise, 400);
});

test('admin streams the destination while its register is still loading', { timeout: 5000 }, async () => {
  const { createElement } = require('react');
  const { renderToPipeableStream } = require('react-dom/server');
  const { PassThrough } = require('node:stream');
  const { promise: register, resolve: finishReport } = Promise.withResolvers();
  const { default: Page } = load('src/app/admin/page.tsx', {
    '@/components/AdminFinanceShared': {
      AdminFrame: ({ section, children }) => createElement('main', { 'data-section': section }, children),
      AdminPageLoading: ({ title }) => createElement('h1', null, 'Loading ' + title),
      adminSections: { subscriptions: { label: 'Subscriptions' } },
    },
    '@/components/PlatformAdminUI': ({ subscriptionTotal }) => createElement('p', null, 'Receipts loaded ' + subscriptionTotal),
    '@/components/AdminTrials': () => null,
    '@/components/AdminSalesmen': () => null,
    '@/lib/admin-session': { getPlatformAdmin: async () => ({ id: 'admin-1' }) },
    '@/lib/admin-register': { loadAdminRegister: () => register },
  });
  const element = await Page({ searchParams: Promise.resolve({ view: 'subscriptions' }) });
  const output = new PassThrough();
  const stream = renderToPipeableStream(element);
  stream.pipe(output);
  let html = '';
  try {
    for await (const data of output) {
      html += data.toString();
      if (html.includes('Loading Subscriptions')) finishReport({ shops: [], subscriptionTotal: 30000 });
    }
    assert.match(html, /<main data-section="subscriptions">/);
    assert.ok(html.indexOf('Loading Subscriptions') < html.indexOf('Receipts loaded 30000'));
  } finally {
    stream.abort();
  }
});

test('admin shop settings reject invalid edits and only replace the submitted price', async () => {
  let admin = { id: 'admin-1' };
  let transactions = 0;
  const shop = {
    id: 'shop-1', status: 'ACTIVE', autoPrintEnabled: true, isTestShop: false, simulationEnabled: false,
    pricingTiers: [
      { mode: 'BW', minPages: 1, pricePerPage: 5 },
      { mode: 'COLOR', minPages: 1, pricePerPage: 10 },
      { mode: 'BW', minPages: 100, pricePerPage: 3 },
    ],
  };
  const tx = {
    $queryRaw: async () => [shop],
    shop: {
      update: async ({ data }) => Object.assign(shop, data),
      findUniqueOrThrow: async () => shop,
    },
    shopPricingTier: {
      deleteMany: async ({ where }) => {
        shop.pricingTiers = shop.pricingTiers.filter(tier => tier.minPages > where.minPages.lte || !where.mode.in.includes(tier.mode));
      },
      createMany: async ({ data }) => shop.pricingTiers.push(...data),
    },
  };
  const route = load('src/app/api/admin/shops/[shopId]/settings/route.ts', {
    '@/lib/admin-session': { getPlatformAdmin: async () => admin },
    '@/lib/prisma': { prisma: { $transaction: async callback => { transactions++; return callback(tx); } } },
  });
  const patch = body => route.PATCH(new Request('https://example.test/api/admin/shops/shop-1/settings', {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ shopId: shop.id }) });

  admin = null;
  assert.equal((await patch({ autoPrintEnabled: false })).status, 401);
  admin = { id: 'admin-1' };
  for (const body of [null, {}, [], { price: 5 }, { status: 'UNKNOWN' }, { isTestShop: 'false' },
    { autoPrintEnabled: false, bwPricePerPage: '5oops' }, { bwPricePerPage: '' },
    { colorPricePerPage: -1 }, { colorPricePerPage: 1.001 }]) {
    assert.equal((await patch(body)).status, 400, JSON.stringify(body));
  }
  assert.equal(transactions, 0);
  assert.equal((await patch({ simulationEnabled: true, autoPrintEnabled: false })).status, 400);
  assert.equal(shop.autoPrintEnabled, true);

  const changed = await patch({ status: 'SUSPENDED', autoPrintEnabled: false, bwPricePerPage: '4.25' });
  assert.equal(changed.status, 200);
  assert.deepEqual((await changed.json()).settings, {
    status: 'SUSPENDED', autoPrintEnabled: false, isTestShop: false, simulationEnabled: false,
    bwPricePerPage: 4.25, colorPricePerPage: 10,
  });
  assert.equal(shop.pricingTiers.find(tier => tier.minPages === 100).pricePerPage, 3);
  assert.equal((await patch({ isTestShop: true, simulationEnabled: true })).status, 200);
  assert.equal(shop.simulationEnabled, true);
  assert.equal((await patch({ isTestShop: false })).status, 200);
  assert.equal(shop.simulationEnabled, false);
});

test('admin onboarding validates and normalizes shop and owner details before saving', async () => {
  let reads = 0;
  let saved;
  const route = load('src/app/api/admin/shops/route.ts', {
    '@/lib/admin-session': { getPlatformAdmin: async () => ({ id: 'admin-1' }) },
    '@/lib/shop-trial': shopTrialAccess,
    '@/lib/passwords': { hashPassword: async value => `hash:${value}` },
    '@/lib/prisma': { prisma: {
      user: { findUnique: async () => { reads++; return null; } },
      shop: { findUnique: async () => null, create: async ({ data }) => { saved = data; return { id: 'new-shop' }; } },
    } },
  });
  const post = body => route.POST(new Request('https://example.test/api/admin/shops', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
  }));
  const details = { name: '  Copy Centre  ', ownerUsername: '  copy-centre  ', ownerPassword: 'secret123' };
  assert.equal((await post('{')).status, 400);
  for (const invalid of [{ name: '   ' }, { ownerUsername: 'x'.repeat(101) },
    { ownerPassword: 'short' }, { ownerPassword: 'अ'.repeat(25) }, { plan: false },
    { plan: 'MONTHLY', firstDue: '2026-02-30' }]) {
    assert.equal((await post(JSON.stringify({ ...details, ...invalid }))).status, 400);
  }
  assert.equal(reads, 0);
  assert.equal((await post(JSON.stringify(details))).status, 200);
  assert.equal(saved.name, 'Copy Centre');
  assert.equal(saved.user.create.username, 'copy-centre');
  assert.equal(saved.user.create.password, 'hash:secret123');
});

test('admin payout confirmations require the original amount even on a retry', async () => {
  const finance = load('src/lib/shop-finance.ts');
  const date = finance.indiaDay();
  let transactions = 0;
  const route = load('src/app/api/admin/shops/[shopId]/finance/route.ts', {
    '@/lib/admin-session': { getPlatformAdmin: async () => ({ id: 'admin-1' }) },
    '@/lib/admin-finance': {}, '@/lib/cashfree-payment': {}, '@/lib/payout-receipt': {},
    '@/lib/shop-trial': shopTrialAccess,
    '@/lib/prisma': { prisma: { $transaction: async callback => {
      transactions++;
      return callback({
        $queryRaw: async () => [{ id: 'shop-1' }],
        shop: { findUniqueOrThrow: async () => ({}) },
        shopPayout: { findFirst: async () => ({
          status: 'PAID', throughDate: finance.indiaMidnight(date), transferredAt: finance.indiaMidnight(date),
          transferReference: 'UTR-100', amountPaise: 1250,
        }) },
      });
    } } },
  });
  const post = body => route.POST(new Request('https://example.test/api/admin/shops/shop-1/finance', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ shopId: 'shop-1' }) });
  assert.equal((await post({ action: 'preparePayout', day: date, scope: 'invalid' })).status, 400);
  assert.equal((await post({ action: 'unknown' })).status, 400);
  assert.equal(transactions, 0);
  const body = { action: 'recordPayout', payoutId: 'payout-1', date, reference: 'UTR-100' };
  assert.equal((await post({ ...body, confirmAmount: 1200 })).status, 400);
  assert.equal((await post({ ...body, confirmAmount: 1250 })).status, 200);
});

test('history rejects invalid filters before querying orders', async () => {
  let reads = 0;
  const history = load('src/app/api/owner/history/route.ts', {
    '@/lib/prisma': { prisma: { agent: { findFirst: async () => agent },
      order: { findMany: async () => { reads++; return []; }, count: async () => 0 } } },
  });
  const get = query => history.GET(new Request('http://localhost/api/owner/history?' + query, { headers: { authorization: 'Bearer test' } }));
  for (const query of ['from=2026-02-30', 'to=invalid', 'from=2026-12-10&to=2026-12-09', 'status=unknown',
    'mode=unknown', 'page=0', 'page=2abc', 'page=99999999999']) {
    assert.equal((await get(query)).status, 400, query);
  }
  assert.equal(reads, 0);
  assert.equal((await get('from=2024-02-29&to=2024-03-01&status=PRINTED&mode=COLOR&page=2')).status, 200);
  assert.equal(reads, 1);
});

test('trial signup encrypts the chosen payout details and supports legacy signup and resume', async t => {
  const env = {
    JWT_SECRET: 'test-trial-signups',
    PRINT_WEB_HOST: 'cloudflare',
    TRIAL_PAYOUT_KEY: crypto.randomBytes(32).toString('hex'),
  };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    process.env[name] = value;
  }

  const saved = new Map();
  const shopTrial = {
    findUnique: async ({ where }) => saved.get(where.activationHash)?.trial ?? null,
    count: async () => saved.size,
    create: async ({ data }) => {
      assert.equal(+data.endsAt - +data.startedAt, 24 * 60 * 60 * 1000);
      const { name, slug, address, agents } = data.shop.create;
      const trial = {
        phone: data.phone, startedAt: data.startedAt, endsAt: data.endsAt, convertedAt: null,
        shop: { id: slug, name, slug, agents: [agents.create] },
      };
      saved.set(data.activationHash, { trial, encrypted: data.payoutDetails, email: data.email, address });
      return trial;
    },
  };
  const route = load('src/app/api/agent/trial/route.ts', {
    '@/lib/shop-trial': shopTrialAccess,
    '@/lib/prisma': {
      prisma: {
        shopTrial, $transaction: async callback => callback({ shopTrial, $queryRaw: async () => [] }),
        order: { aggregate: async () => ({ _sum: { pageCount: 4 } }) },
      },
    },
  });
  const start = body => route.POST(new Request('https://example.test/api/agent/trial', {
    method: 'POST', headers: { 'cf-connecting-ip': '192.0.2.1' }, body: JSON.stringify(body),
  }));
  const { decryptTrialPayout } = load('src/lib/trial-payout.ts');
  const methods = [
    { method: 'upi', upiId: 'trial@examplebank' },
    { method: 'bank', accountHolder: 'Test Copy Centre', accountNumber: '000001234567', ifsc: 'TEST0123456' },
    undefined,
  ];
  for (const [index, payout] of methods.entries()) {
    const key = crypto.randomBytes(32).toString('hex');
    const signup = await start({ shopName: 'Test Copy Centre', phone: `900000001${index}`, key, payout });
    assert.equal(signup.status, 200);
    const response = await signup.json();
    assert.equal(response.payout, undefined);
    assert.equal(response.trial.payoutDetails, undefined);
    const hash = crypto.createHash('sha256').update(key).digest('hex');
    const { encrypted } = saved.get(hash);
    if (payout) {
      assert(!encrypted.includes(payout.upiId ?? payout.accountNumber));
      assert.deepEqual({ ...decryptTrialPayout(encrypted, hash) }, payout);
      assert.equal(decryptTrialPayout(encrypted, 'different-trial'), null);
    } else {
      assert.equal(encrypted, null);
    }
    // Free trials have no print limit.
    assert.equal(response.trial.printLimit, null);
    assert.equal(response.trial.printsUsed, 0);
    const resumed = await (await start({ key, resume: true })).json();
    assert.equal(resumed.token, response.token);
    assert.equal(resumed.trial.printsUsed, 4);
    assert.equal(saved.get(hash).email, null);
    assert.equal(saved.get(hash).address, null);
  }
  const contactKey = crypto.randomBytes(32).toString('hex');
  const contact = await start({
    shopName: 'Contact Copy Centre', phone: '9000000018', key: contactKey,
    email: ' Owner@Example.TEST ', address: '  Shop 4,\n Station Road ',
  });
  assert.equal(contact.status, 200);
  const contactSaved = saved.get(crypto.createHash('sha256').update(contactKey).digest('hex'));
  assert.equal(contactSaved.email, 'owner@example.test');
  assert.equal(contactSaved.address, 'Shop 4, Station Road');
  saved.delete(crypto.createHash('sha256').update(contactKey).digest('hex'));
  const invalidSignup = { shopName: 'Test Copy Centre', phone: '9000000019', key: crypto.randomBytes(32).toString('hex') };
  for (const payout of [null, { method: 'upi', upiId: 'invalid' }, { method: 'bank', accountNumber: '123456' }]) {
    assert.equal((await start({ ...invalidSignup, payout })).status, 400);
  }
  for (const contact of [{ email: 'not-an-email' }, { email: `${'a'.repeat(250)}@x.in` }, { address: 'abc' }, { address: 'Shop\u0007 4 Road' }]) {
    assert.equal((await start({ ...invalidSignup, ...contact })).status, 400);
  }
  assert.equal(saved.size, methods.length);
});

test('a trial with a password creates an owner whose Shop ID is the shop name plus four random characters', async t => {
  for (const [name, value] of Object.entries({ JWT_SECRET: 'test-trial-owner', PRINT_WEB_HOST: 'cloudflare', TRIAL_PAYOUT_KEY: crypto.randomBytes(32).toString('hex') })) {
    const previous = process.env[name];
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    process.env[name] = value;
  }
  const saved = new Map();
  const taken = new Set();
  let lookups = 0;
  let forceTaken = 0;
  const user = { findUnique: async ({ where }) => {
    lookups++;
    return forceTaken-- > 0 || taken.has(where.username) ? { id: 'someone' } : null;
  } };
  const shopTrial = {
    findUnique: async ({ where }) => saved.get(where.activationHash) ?? null,
    count: async () => 0,
    create: async ({ data }) => {
      const { name, slug, agents, user: owner } = data.shop.create;
      if (owner) taken.add(owner.create.username);
      const trial = {
        phone: data.phone, startedAt: data.startedAt, endsAt: data.endsAt, convertedAt: null, owner: owner?.create,
        shop: { id: slug, name, slug, agents: [agents.create], user: owner ? { username: owner.create.username } : null },
      };
      saved.set(data.activationHash, trial);
      return trial;
    },
  };
  const hashed = [];
  const route = load('src/app/api/agent/trial/route.ts', {
    '@/lib/shop-trial': shopTrialAccess,
    '@/lib/passwords': { hashPassword: async password => { hashed.push(password); return 'hash:' + password; } },
    '@/lib/prisma': { prisma: {
      shopTrial, $transaction: async callback => callback({ shopTrial, user, $queryRaw: async () => [] }),
      order: { aggregate: async () => ({ _sum: { pageCount: 0 } }) },
    } },
  });
  const start = body => route.POST(new Request('https://example.test/api/agent/trial', {
    method: 'POST', headers: { 'cf-connecting-ip': '192.0.2.9' }, body: JSON.stringify(body),
  }));
  const key = crypto.randomBytes(32).toString('hex');
  forceTaken = 2; // the first two drawn IDs already belong to other shops
  const response = await (await start({ key, shopName: "Sharma's Xerox & Print Centre", phone: '9000000021', password: 'my secret pass' })).json();
  assert.equal(response.success, true);
  assert.match(response.loginShopId, /^sharma-s-xerox-print-[abcdefghjkmnpqrstuvwxyz23456789]{4}$/);
  assert.equal(lookups, 3);
  const trial = saved.get(crypto.createHash('sha256').update(key).digest('hex'));
  assert.deepEqual({ ...trial.owner }, { username: response.loginShopId, password: 'hash:my secret pass', role: 'SHOP_OWNER' });
  assert.equal(JSON.stringify(response).includes('my secret pass'), false, 'the password is never sent back');
  // A resumed or retried request returns the same Shop ID without hashing again.
  const resumed = await (await start({ key, resume: true })).json();
  assert.equal(resumed.loginShopId, response.loginShopId);
  assert.deepEqual(hashed, ['my secret pass']);
  // Names without Latin letters fall back to "shop".
  const other = await (await start({ key: crypto.randomBytes(32).toString('hex'), shopName: 'प्रिंट दुकान', phone: '9000000022', password: '12345678' })).json();
  assert.match(other.loginShopId, /^shop-[a-z2-9]{4}$/);
  // Older apps send no password: the trial starts without an owner login.
  const legacy = await (await start({ key: crypto.randomBytes(32).toString('hex'), shopName: 'Old App Shop', phone: '9000000023' })).json();
  assert.equal(legacy.success, true);
  assert.equal(legacy.loginShopId, null);
  for (const password of ['short', '', 'x'.repeat(201), 12345678]) {
    assert.equal((await start({ key: crypto.randomBytes(32).toString('hex'), shopName: 'Bad Password', phone: '9000000024', password })).status, 400);
  }
  // A mobile number that already had a trial gets a plain explanation, not "already linked".
  const { Prisma } = require('@prisma/client');
  const realCreate = shopTrial.create;
  shopTrial.create = async () => { throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test', meta: { target: ['phone'] } }); };
  const reused = await start({ key: crypto.randomBytes(32).toString('hex'), shopName: 'Second Try', phone: '9000000021', password: '12345678' });
  assert.equal(reused.status, 409);
  assert.match((await reused.json()).error, /This mobile number already has a free trial/);
  shopTrial.create = realCreate;
  // If every drawn ID is taken, the owner is asked to try again (never "already linked").
  forceTaken = 6;
  const crowded = await start({ key: crypto.randomBytes(32).toString('hex'), shopName: 'Crowded', phone: '9000000025', password: '12345678' });
  assert.equal(crowded.status, 503);
  assert.match((await crowded.json()).error, /Shop ID/);
});

test('onboarding a trial keeps the Shop ID and password the owner set; legacy trials get a new login', async () => {
  const finance = load('src/lib/shop-finance.ts');
  for (const owner of [{ id: 'owner-1', username: 'sharma-xerox-k7m2' }, null]) {
    const writes = [];
    let hashes = 0;
    const tx = {
      $queryRaw: async () => [{ id: 'shop-1' }],
      shop: {
        findUniqueOrThrow: async ({ select }) => select.slug
          ? { slug: 'sharma-xerox', user: owner && { ...owner, role: 'SHOP_OWNER', updatedAt: new Date(0) } }
          : { billingPlan: null, billingDueAt: null, billingAnchorDay: null },
        update: async () => writes.push('shop.update'),
      },
      shopBillingEntry: { findUnique: async () => null, create: async () => writes.push('billing.create') },
      shopTrial: { findUnique: async () => ({ convertedAt: null }), updateMany: async () => writes.push('trial.convert') },
      user: {
        findUnique: async ({ where }) => where.shopId ? owner && { username: owner.username } : null,
        updateMany: async () => { writes.push('user.password'); return { count: 1 }; },
        create: async ({ data }) => { writes.push('user.create'); return { username: data.username }; },
      },
    };
    const route = load('src/app/api/admin/shops/[shopId]/finance/route.ts', {
      '@/lib/admin-session': { getPlatformAdmin: async () => ({ id: 'admin-1' }) },
      '@/lib/admin-finance': {}, '@/lib/cashfree-payment': {}, '@/lib/payout-receipt': {},
      '@/lib/shop-trial': shopTrialAccess, '@/lib/shop-finance': finance,
      '@/lib/passwords': { hashPassword: async password => { hashes++; return 'hash:' + password; } },
      '@/lib/prisma': { prisma: { user: { findUnique: async () => owner && { id: owner.id } }, $transaction: async callback => callback(tx) } },
    });
    const response = await route.POST(new Request('https://example.test/api/admin/shops/shop-1/finance', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'convertTrial', plan: 'MONTHLY', reference: 'UTR-' + (owner ? 1 : 2), date: finance.indiaDay(), expectedOwner: owner?.username ?? '' }),
    }), { params: Promise.resolve({ shopId: 'shop-1' }) });
    const result = await response.json();
    assert.equal(response.status, 200, result.error);
    assert(writes.includes('trial.convert'));
    if (owner) {
      assert.equal(result.credentials, undefined);
      assert.match(result.message, /keeps the Shop ID sharma-xerox-k7m2/);
      assert.equal(hashes, 0);
      assert(!writes.includes('user.password') && !writes.includes('user.create'));
    } else {
      assert.equal(result.credentials.username, 'sharma-xerox');
      assert.equal(typeof result.credentials.password, 'string');
      assert.equal(hashes, 1);
      assert(writes.includes('user.create'));
    }
  }
});

test('QR orders are free only during an active trial and retries do not requeue them', async () => {
  const activeTrial = { endsAt: new Date(Date.now() + 60_000), convertedAt: null };
  const expiredTrial = { ...activeTrial, endsAt: new Date(0) };
  const shop = { status: 'ACTIVE', trial: activeTrial, autoPrintEnabled: true, pricingTiers: [{ mode: 'COLOR', pricePerPage: 12 }] };
  const orders = new Map();
  const createOrder = load('src/app/api/orders/route.ts', {
    '@/lib/shop-trial': shopTrialAccess,
    '@/lib/print-upload-ticket': { readPrintUpload: async (_type, id) => ({
      id, shopId: agent.shopId, expiresAt: Date.now() + 60_000, originalName: 'test.pdf', storage: 'r2:print-jobs/test.pdf', pages: 3,
    }) },
    '@/lib/prisma': { prisma: {
      shop: { findUnique: async () => shop },
      order: { findUnique: async ({ where }) => orders.get(where.id), create: async ({ data }) => {
        const order = { ...data, files: data.files.create };
        orders.set(data.id, order);
        return order;
      } },
    } },
  }).POST;
  const send = (orderId = crypto.randomUUID()) => createOrder(request({
    orderId, shopId: agent.shopId, receipts: [orderId], printMode: 'COLOR', sides: 'DOUBLE', copies: 2,
    trialPrint: true, totalAmount: 0,
  }));

  const trialResponse = await send();
  assert.equal(trialResponse.status, 200);
  const trialOrder = await trialResponse.json();
  const queued = orders.get(trialOrder.orderId);
  assert.equal(trialOrder.totalAmount, 0);
  assert.equal(queued.status, 'PAID_QUEUED');
  assert.equal(queued.printSubtotal, 0);
  assert.equal(queued.pageCount, 6);
  assert.deepEqual({ ...queued.settings }, { trialPrint: true, copies: 2, mode: 'COLOR', sides: 'DOUBLE' });
  for (const field of ['cashfreeOrderId', 'paymentReference', 'paidAt']) assert.equal(queued[field], undefined);

  shop.autoPrintEnabled = false;
  const approval = await (await send()).json();
  assert.equal(orders.get(approval.orderId).status, 'AWAITING_APPROVAL');

  shop.trial = expiredTrial;
  assert.equal((await send()).status, 409);
  queued.status = 'PRINTING';
  assert.deepEqual(await (await send(trialOrder.orderId)).json(), trialOrder);
  assert.equal(queued.status, 'PRINTING');
  assert.equal(orders.size, 2);

  for (const trial of [{ ...expiredTrial, convertedAt: new Date() }, null]) {
    shop.trial = trial;
    const paid = await (await send()).json();
    assert.equal(paid.totalAmount, 72);
    assert.equal(orders.get(paid.orderId).status, 'AWAITING_PAYMENT');
    assert.equal(orders.get(paid.orderId).settings.trialPrint, undefined);
  }
});

test('free trials print without a page limit', async () => {
  const startedAt = new Date(Date.now() - 60_000);
  const trial = { startedAt, endsAt: new Date(+startedAt + shopTrialAccess.SHOP_TRIAL_MS), convertedAt: null };
  const shop = { status: 'ACTIVE', trial, autoPrintEnabled: true, pricingTiers: [{ mode: 'BW', pricePerPage: 5 }] };
  const orders = new Map();
  let locks = 0;
  const order = {
    findUnique: async ({ where }) => orders.get(where.id),
    aggregate: async () => ({ _sum: { pageCount: [...orders.values()].reduce((sum, o) => sum + o.pageCount, 0) } }),
    create: async ({ data }) => { const created = { ...data, files: data.files.create }; orders.set(data.id, created); return created; },
  };
  const createOrder = load('src/app/api/orders/route.ts', {
    '@/lib/shop-trial': shopTrialAccess,
    '@/lib/print-upload-ticket': { readPrintUpload: async (_type, id) => ({
      id, shopId: agent.shopId, expiresAt: Date.now() + 60_000, originalName: 'test.pdf', storage: 'r2:print-jobs/test.pdf', pages: 3,
    }) },
    '@/lib/prisma': { prisma: {
      shop: { findUnique: async () => shop },
      order,
      $transaction: async callback => callback({ order, $queryRaw: async () => { locks++; return []; } }),
    } },
  }).POST;
  const send = copies => { const orderId = crypto.randomUUID(); return createOrder(request({ orderId, shopId: agent.shopId, receipts: [orderId], printMode: 'BW', sides: 'SINGLE', copies })); };

  assert.equal((await send(3)).status, 200); // 9 pages
  assert.equal((await send(10)).status, 200); // 39 pages, past the old 10-page cap
  assert.equal((await send(25)).status, 200);
  assert.equal(locks, 0); // no limit, so no per-shop lock
});

test('Cashfree checkout rejects pre-existing unpaid orders during the free trial', async () => {
  const route = load('src/app/api/payment/create/route.ts', {
    '@/lib/cashfree-payment': { cashfreeEnvironment: 'SANDBOX' },
    '@/lib/shop-trial': shopTrialAccess,
    '@/lib/prisma': { prisma: { order: {
      findUnique: async () => ({ status: 'AWAITING_PAYMENT', shop: {
        status: 'ACTIVE', trial: { endsAt: new Date(Date.now() + 60_000), convertedAt: null },
      } }),
      updateMany: () => assert.fail('A trial order must never create a payment reference'),
    } } },
  });
  const response = await route.POST(request({ orderId: 'old-trial-order' }));
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /No payment is required/);
});

function diagnosticsRoute() {
  const saved = new Map();
  const route = load('src/app/api/agent/diagnostics/route.ts', {
    '@/lib/agent-auth': { getAuthenticatedAgent: async req => req.headers.get('authorization') === 'Bearer valid' ? agent : null },
    '@/lib/diagnostic-events': parser,
    '@/lib/prisma': { prisma: { agentDiagnostic: { async createMany({ data }) { for (const event of data) saved.set(`${event.agentId}:${event.id}`, event); } } } },
  });
  return { route, saved };
}

test('diagnostic ingestion requires pairing credentials and does not accept spoofed shop identity', async () => {
  const { route, saved } = diagnosticsRoute();
  assert.equal((await route.POST(request({ events: [fixture()] }, 'wrong'))).status, 401);
  assert.equal(saved.size, 0);
  const event = { ...fixture(), agentId: 'other-agent', shopId: 'other-shop' };
  assert.equal((await route.POST(request({ events: [event] }))).status, 200);
  assert.equal([...saved.values()][0].shopId, agent.shopId);
  assert.equal([...saved.values()][0].agentId, agent.id);
});

test('diagnostic retries are idempotent and acknowledge original event IDs', async () => {
  const { route, saved } = diagnosticsRoute();
  const event = fixture();
  for (let i = 0; i < 2; i++) {
    const response = await route.POST(request({ events: [event] }));
    assert.deepEqual((await response.json()).accepted, [event.id]);
  }
  assert.equal(saved.size, 1);
});

test('invalid or oversized batches are rejected without writing partial diagnostics', async () => {
  const { route, saved } = diagnosticsRoute();
  assert.equal((await route.POST(request({ events: [fixture(), { ...fixture(), level: 'invalid' }] }))).status, 400);
  assert.equal((await route.POST(request({ events: Array.from({ length: 101 }, fixture) }))).status, 400);
  assert.equal((await route.POST(request({ events: [fixture()], padding: 'x'.repeat(270000) }))).status, 413);
  assert.equal(saved.size, 0);
});

test('server redaction removes sensitive fields even when an agent sends them', () => {
  const parsed = parser.parseDiagnosticEvent({ ...fixture(), message: 'Bearer secret at https://private.test/report.pdf', data: { token: 'private', customerName: 'Alice', filepath: '/Users/Alice/report.pdf', error: 'password=private', pages: 2 } });
  const text = JSON.stringify(parsed);
  assert(!text.includes('secret')); assert(!text.includes('private')); assert(!text.includes('Alice'));
  assert.equal(parsed.data.pages, 2);
});

function actionsRoute(order, race = false) {
  const updates = [];
  return { updates, route: load('src/app/api/agent/jobs/[orderId]/actions/route.ts', {
    '@/lib/agent-auth': { getAuthenticatedAgent: async req => req.headers.get('authorization') === 'Bearer valid' ? agent : null },
    '@/lib/prisma': { prisma: { order: {
      findFirst: async ({ where }) => order && order.shopId === where.shopId ? order : null,
      updateMany: async update => { updates.push(update); return { count: race ? 0 : 1 }; },
    } } },
  }) };
}
const order = () => ({ id: 'order-test', shopId: agent.shopId, status: 'NEEDS_ATTENTION', files: [{ status: 'UPLOADED', cloudinaryUrl: 'https://files.test/fixture.pdf', expiresAt: new Date(Date.now() + 3600000) }] });
async function act(route, action) { return route.POST(request({ action }), { params: Promise.resolve({ orderId: 'order-test' }) }); }

test('Retry really changes a failed order to PAID_QUEUED on the server', async () => {
  const { route, updates } = actionsRoute(order());
  assert.equal((await act(route, 'retry')).status, 200);
  assert.equal(updates[0].data.status, 'PAID_QUEUED');
  assert.equal(updates[0].where.status, 'NEEDS_ATTENTION');
});

test('missing or expired documents cannot be requeued', async () => {
  for (const files of [[], [{ ...order().files[0], status: 'EXPIRED' }], [{ ...order().files[0], expiresAt: new Date(0) }]]) {
    const { route, updates } = actionsRoute({ ...order(), files });
    const response = await act(route, 'retry');
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /expired|removed/);
    assert.equal(updates.length, 0);
  }
});

test('actions are shop scoped and never requeue or cancel a currently printing job', async () => {
  assert.equal((await act(actionsRoute({ ...order(), shopId: 'another-shop' }).route, 'retry')).status, 404);
  for (const action of ['retry', 'cancel']) assert.equal((await act(actionsRoute({ ...order(), status: 'PRINTING' }).route, action)).status, 409);
  assert.equal((await act(actionsRoute(order(), true).route, 'retry')).status, 409);
});

test('owner diagnostics queries cannot escape the owner shop', async () => {
  let where;
  const route = load('src/app/api/admin/diagnostics/route.ts', {
    '@/lib/admin-session': { getSessionUser: async () => ({ role: 'SHOP_OWNER', shopId: agent.shopId }) },
    '@/lib/prisma': { prisma: { agentDiagnostic: { findMany: async query => { where = query.where; return []; } } } },
  });
  const response = await route.GET(new Request('http://localhost/api/admin/diagnostics?shopId=another-shop'));
  assert.equal(response.status, 200); assert.equal(where.shopId, agent.shopId);
});

function cleanupFixture({ status = 'PAID_QUEUED', race = false, cloudFailure = false, converted = false } = {}) {
  const events = [];
  const file = { id: 'expired-file', orderId: 'expired-order', cloudinaryUrl: 'https://res.cloudinary.com/test-cloud/image/upload/v1/print-jobs/fixture.pdf' };
  if (converted) {
    file.cloudinaryUrl = 'https://res.cloudinary.com/test-cloud/raw/upload/v1/print-jobs/fixture.xlsx';
    file.convertedPdfUrl = 'https://res.cloudinary.com/test-cloud/image/upload/v1/print-jobs/fixture.xlsx.pdf';
  }
  const tx = {
    order: {
      findUnique: async () => ({ id: file.orderId, status, updatedAt: new Date(0) }),
      updateMany: async query => { events.push({ type: 'order-claim', query }); return { count: race ? 0 : 1 }; },
    },
    file: { update: async query => { events.push({ type: 'expiry-marker', query }); } },
  };
  const deleteAssets = load('src/lib/delete-print-assets.ts', {
    cloudinary: { v2: { config() {}, uploader: { destroy: async (publicId, options) => {
      events.push({ type: 'cloud-delete', publicId, resourceType: options.resource_type });
      if (cloudFailure) throw new Error('Cloud unavailable');
      return { result: 'ok' };
    } } } },
  });
  const route = load('src/app/api/cron/cleanup/route.ts', {
    '@/lib/delete-print-assets': deleteAssets,
    '@/lib/prisma': { prisma: {
      order: { updateMany: async () => ({ count: 0 }) },
      agentDiagnostic: { deleteMany: async () => ({ count: 0 }) },
      agentLoginAttempt: { deleteMany: async () => ({ count: 0 }) },
      file: {
        findMany: async query => { events.push({ type: 'find', query }); return [file]; },
        updateMany: async query => { events.push({ type: 'clear-locations', query }); },
      },
      $transaction: async callback => callback(tx),
    } },
  });
  return { route, events };
}

async function runCleanup(route) {
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test-cleanup-secret';
  try { return await withStorageConfig(() => route.GET(new Request('http://localhost/api/cron/cleanup', { headers: { authorization: 'Bearer test-cleanup-secret' } }))); }
  finally { if (saved === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = saved; }
}

test('expiry claims the order and preserves an expiry marker before removing the cloud document', async () => {
  const { route, events } = cleanupFixture();
  assert.equal((await runCleanup(route)).status, 200);
  assert.equal(events.find(event => event.type === 'order-claim').query.data.status, 'NEEDS_ATTENTION');
  assert(events.findIndex(event => event.type === 'expiry-marker') < events.findIndex(event => event.type === 'cloud-delete'));
  const clear = events.find(event => event.type === 'clear-locations').query;
  assert.equal(clear.data.status, 'EXPIRED'); assert.equal(clear.data.cloudinaryUrl, null);
  assert.equal(events.find(event => event.type === 'find').query.where.order.status.not, 'PRINTING');
});

test('cleanup never deletes a document if printing started or another request won the expiry claim', async () => {
  for (const options of [{ status: 'PRINTING' }, { race: true }]) {
    const { route, events } = cleanupFixture(options);
    assert.equal((await runCleanup(route)).status, 200);
    assert.equal(events.filter(event => event.type === 'cloud-delete').length, 0);
    assert.equal(events.filter(event => event.type === 'expiry-marker').length, 0);
  }
});

test('a failed cloud deletion keeps its location for a later cleanup attempt', async () => {
  const { route, events } = cleanupFixture({ cloudFailure: true });
  const response = await runCleanup(route);
  assert.equal((await response.json()).failed, 1);
  assert(events.some(event => event.type === 'expiry-marker'));
  assert(!events.some(event => event.type === 'clear-locations'));
});

test('expiry uses the full Office asset name and deletes each resource type', async () => {
  const { route, events } = cleanupFixture({ converted: true });
  assert.equal((await (await runCleanup(route)).json()).deleted, 1);
  assert.deepEqual(events.filter(event => event.type === 'cloud-delete').map(event => [event.publicId, event.resourceType]), [
    ['print-jobs/fixture.xlsx', 'raw'], ['print-jobs/fixture.xlsx', 'image'],
  ]);
});

test('cleanup cannot be run without the configured cron credential', async () => {
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = 'test-cleanup-secret';
  try {
    const { route, events } = cleanupFixture();
    assert.equal((await route.GET(new Request('http://localhost/api/cron/cleanup'))).status, 401);
    assert.equal(events.length, 0);
  } finally { if (saved === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = saved; }
});

function downloadFixture() {
  const signed = [];
  const download = load('src/lib/print-download.ts', {
    cloudinary: { v2: { utils: { private_download_url(id, format, options) {
      signed.push({ id, format, options });
      return `https://api.cloudinary.com/fixture/download?signature=test&public_id=${encodeURIComponent(id)}`;
    } } } },
  });
  return { ...download, signed };
}
async function withStorageConfig(fn) {
  const values = { CLOUDINARY_CLOUD_NAME: 'test-cloud', CLOUDINARY_API_KEY: 'test-key', CLOUDINARY_API_SECRET: 'test-secret' };
  const before = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  try { return await fn(); } finally {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}
const storageUrl = 'https://res.cloudinary.com/test-cloud/image/upload/v123/print-jobs/document.pdf';

test('print downloads sign the original PDF with a short expiry and preserve raw public IDs', () => withStorageConfig(() => {
  const { printDownloadUrl, signed } = downloadFixture();
  const now = Date.now();
  const url = printDownloadUrl(storageUrl, new Date(now + 3600000), now);
  assert.equal(new URL(url).hostname, 'api.cloudinary.com');
  assert.equal(signed[0].id, 'print-jobs/document');
  assert.equal(signed[0].format, 'pdf');
  assert.equal(signed[0].options.type, 'upload');
  assert.equal(signed[0].options.expires_at, Math.floor((now + 900000) / 1000));
  printDownloadUrl(storageUrl.replace('/image/', '/raw/'), new Date(now + 60000), now);
  assert.equal(signed[1].id, 'print-jobs/document.pdf');
  assert.equal(signed[1].options.expires_at, Math.floor((now + 60000) / 1000));
  assert(!url.includes('test-secret'));
}));

test('expired, foreign, transformed, or non-print assets cannot receive download signatures', () => withStorageConfig(() => {
  const { printDownloadUrl, signed } = downloadFixture();
  assert.equal(printDownloadUrl(storageUrl, new Date(0)), null);
  assert.equal(printDownloadUrl(null, new Date(Date.now() + 60000)), null);
  for (const bad of [
    storageUrl.replace('https:', 'http:'), storageUrl.replace('res.cloudinary.com', 'evil.example'),
    storageUrl.replace('test-cloud', 'another-cloud'), storageUrl.replace('print-jobs/', 'private-folder/'),
    storageUrl.replace('/v123/', '/w_100/v123/'), storageUrl + '?foo=bar',
    storageUrl.replace('document.pdf', '%2e%2e%2fother.pdf'),
    storageUrl.replace('document.pdf', 'dir%5cfile.pdf'),
  ]) assert.throws(() => printDownloadUrl(bad, new Date(Date.now() + 60000)));
  assert.equal(signed.length, 0);
}));

test('job polling signs only authenticated shop jobs, keeps desktop compatibility, and prevents caching', () => withStorageConfig(async () => {
  const helper = downloadFixture();
  const expiry = new Date(Date.now() + 3600000);
  const files = [
    { id: 'file-1', status: 'UPLOADED', cloudinaryUrl: storageUrl, convertedPdfUrl: null, expiresAt: expiry },
    { id: 'file-2', status: 'EXPIRED', cloudinaryUrl: storageUrl, convertedPdfUrl: null, expiresAt: expiry },
  ];
  let polls = 0;
  const route = load('src/app/api/agent/jobs/route.ts', {
    '@/lib/agent-auth': load('src/lib/agent-auth.ts', { '@/lib/prisma': {} }),
    '@/lib/print-download': helper,
    '@/lib/prisma': { prisma: {
      agent: { findFirst: async ({ where }) => where.tokenHash === crypto.createHash('sha256').update('valid').digest('hex')
        ? { ...agent, status: 'ONLINE', lastSeenAt: new Date(), printModes: ['BW', 'COLOR'], shop: { isTestShop: true, simulationEnabled: false } } : null,
        updateMany: async () => assert.fail('a recent agent check-in should not be written again') },
      order: { findMany: async ({ where }) => {
        polls++; assert.equal(where.shopId, agent.shopId); assert.equal(where.status, 'PAID_QUEUED');
        return [{ id: 'order-test', settings: { mode: 'BW' }, files }];
      } },
    } },
  });
  assert.equal((await route.GET(new Request('http://localhost/api/agent/jobs'))).status, 401);
  assert.equal((await route.GET(request({}, 'invalid'))).status, 401);
  assert.equal(polls, 0); assert.equal(helper.signed.length, 0);
  const response = await route.GET(request({}));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const data = await response.json();
  assert.equal(data.jobs[0].simulationEnabled, false);
  assert.match(data.jobs[0].files[0].cloudinaryUrl, /^https:\/\/api.cloudinary.com\//);
  assert.equal(data.jobs[0].files[0].convertedPdfUrl, null);
  assert.equal(data.jobs[0].files[1].cloudinaryUrl, null);
  assert.equal(helper.signed.length, 1);
  assert.equal(files[0].cloudinaryUrl, storageUrl); // Do not persist the short-lived URL.
}));

test('the legacy public upload endpoint no longer accepts documents', async () => {
  const route = load('src/app/api/upload/route.ts');
  const response = await route.POST();
  assert.equal(response.status, 410);
  assert.equal(response.headers.get('cache-control'), 'no-store');
});

function paymentFixture(status = 'AWAITING_PAYMENT', hasFiles = true) {
  const order = {
    id: 'payment-fixture', status, totalAmount: 10, paidAt: null,
    paymentReference: null, cashfreeOrderId: 'fixture',
    shop: { isTestShop: false, simulationEnabled: false, autoPrintEnabled: true },
  };
  const refunds = new Map();
  const tx = {
    $queryRaw: async () => [{ id: order.id }],
    orderRefund: {
      createMany: async ({ data }) => {
        for (const refund of data) if (!refunds.has(refund.id)) refunds.set(refund.id, refund);
      },
      aggregate: async ({ where }) => ({
        _sum: { amountPaise: [...refunds.values()]
          .filter(refund => !where.OR || where.OR.some(rule => rule.paymentReference === refund.paymentReference))
          .reduce((amount, refund) => amount + refund.amountPaise, 0) },
      }),
    },
    order: {
      findUniqueOrThrow: async () => ({ status: order.status, paymentReference: order.paymentReference }),
      updateMany: async ({ where, data }) => {
        const statuses = typeof where.status === 'string' ? [where.status] : where.status?.in;
        if ((where.paidAt === null && order.paidAt) || (statuses && !statuses.includes(order.status)) || (where.files && !hasFiles)) {
          return { count: 0 };
        }
        Object.assign(order, data);
        return { count: 1 };
      },
    },
  };
  const payment = load('src/lib/cashfree-payment.ts', {
    './prisma': { prisma: { $transaction: callback => callback(tx), order: tx.order } },
    './shop-finance': load('src/lib/shop-finance.ts'),
  });
  return {
    order, refunds, payment,
    capture: { paidAt: new Date(), paymentReference: 'confirmed-payment' },
    refund: { id: 'confirmed-refund', paymentReference: 'confirmed-payment', amountPaise: 1000, refundedAt: new Date() },
  };
}

test('a refund recorded before a delayed capture prevents the print from being queued', async () => {
  const { order, payment, refund, capture } = paymentFixture();
  await payment.recordCashfreeRefund(order, refund);
  await payment.recordCashfreePayment(order, capture);
  assert.equal(order.status, 'CANCELLED_REFUNDED');
  assert.equal(order.paymentReference, capture.paymentReference);
});

test('duplicate partial refunds hold queued prints once and a full refund cancels the order', async () => {
  const { order, refunds, payment, refund, capture } = paymentFixture();
  await payment.recordCashfreePayment(order, capture);
  assert.equal(order.status, 'PAID_QUEUED');
  const partial = { ...refund, amountPaise: 400 };
  await payment.recordCashfreeRefund(order, partial);
  await payment.recordCashfreeRefund(order, partial);
  assert.equal(refunds.size, 1);
  assert.equal(order.status, 'NEEDS_ATTENTION');
  await payment.recordCashfreeRefund(order, { ...refund, id: 'second-refund', amountPaise: 600 });
  assert.equal(order.status, 'CANCELLED_REFUNDED');
});

test('a late payment with unavailable documents is recorded and held for review', async () => {
  const { order, payment, capture } = paymentFixture('AWAITING_PAYMENT', false);
  await payment.recordCashfreePayment(order, capture);
  assert.equal(order.status, 'NEEDS_ATTENTION');
  assert.equal(order.paymentReference, capture.paymentReference);
});

test('only an active shop can reserve an upload, with a hard 100 MB per-file cap', async () => {
  const signed = [];
  const route = load('src/app/api/uploads/route.ts', {
    '@/lib/shop-trial': load('src/lib/shop-trial.ts', { './shop-finance': load('src/lib/shop-finance.ts') }),
    '@/lib/prisma': { prisma: { shop: { findUnique: async ({ where }) => ({ status: where.id === 'active' ? 'ACTIVE' : 'SUSPENDED' }) } } },
    '@/lib/print-blob': {
      printBlobPath: (id) => `print-jobs/${id}.pdf`,
      signPrintBlobPut: async (location, bytes, type) => { signed.push({ location, bytes, type }); return 'https://storage.test/put'; },
    },
    '@/lib/print-upload-ticket': { signPrintUpload: async () => 'ticket' },
    '@/lib/prepare-large-print': { PrintPreparationError: class extends Error {} },
  });
  const begin = (shopId, bytes) => route.POST(request({ action: 'begin', shopId, name: 'sample.pdf', bytes }));
  assert.equal((await begin('active', 100_000_001)).status, 400);
  assert.equal((await begin('suspended', 100)).status, 409);
  assert.equal(signed.length, 0);
  assert.equal((await begin('active', 100_000_000)).status, 200);
  assert.equal(signed[0].bytes, 100_000_000);
  assert.equal(signed[0].type, 'application/pdf');
});

test('R2 PUT signatures are scoped to the private key, approved byte count and create-only condition', async () => {
  const previous = { ...process.env };
  const config = {
    PRINT_R2_ACCOUNT_ID: 'a'.repeat(32),
    PRINT_R2_BUCKET: 'scanitprintit-test',
    PRINT_R2_ACCESS_KEY_ID: 'test-key',
    PRINT_R2_SECRET_ACCESS_KEY: 'test-secret',
  };
  Object.assign(process.env, config);
  try {
    const storage = load('src/lib/print-r2.ts');
    const path = 'print-jobs/' + crypto.randomUUID() + '.pdf';
    const url = new URL(await storage.signPrintR2Put(path, 'application/pdf', 100_000_000));
    assert.equal(url.pathname, '/scanitprintit-test/' + path);
    assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-type;host;if-none-match');
    assert.equal(url.searchParams.get('X-Amz-Expires'), '1200');
    const differentLength = new URL(await storage.signPrintR2Put(path, 'application/pdf', 100_000_001));
    assert.notEqual(url.searchParams.get('X-Amz-Signature'), differentLength.searchParams.get('X-Amz-Signature'));
    assert.equal(storage.storedPrintR2Path(storage.printR2Reference(path)), path);
    assert.throws(() => storage.storedPrintR2Path('r2:../../other-data'));
  } finally {
    for (const key of Object.keys(config)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test('an R2 Office upload uses the converted PDF and removes the raw upload', async () => {
  const original = 'print-jobs/' + crypto.randomUUID() + '.docx';
  const deleted = [];
  let stored;
  const route = load('src/app/api/uploads/route.ts', {
    '@/lib/shop-trial': { shopAcceptsOrders: () => true },
    '@/lib/prisma': { prisma: { shop: { findUnique: async () => ({ status: 'ACTIVE' }) } } },
    '@/lib/prepare-large-print': { PrintPreparationError: class extends Error {} },
    '@/lib/print-upload-ticket': {
      readPrintUpload: async () => ({ id: original.split('/')[1].slice(0, -5), name: 'office.docx', bytes: 40, storage: 'r2' }),
      signPrintUpload: async (kind, record) => { assert.equal(kind, 'ready'); stored = record; return 'ready'; },
    },
    '@/lib/prepare-r2-print': {
      R2PrintPreparationError: class extends Error {},
      prepareR2Print: async ({ source, upload, extension, size }) => {
        assert.equal(source, 'read:' + original);
        assert.match(upload, /^write:print-jobs\/.+\.pdf$/);
        assert.equal(extension, 'docx');
        assert.equal(size, 40);
        return { pages: 2, size: 80 };
      },
    },
    '@/lib/print-r2': {
      printR2Reference: path => 'r2:' + path,
      headPrintR2: async path => ({ size: path === original ? 40 : 80, uploadedAt: new Date() }),
      signPrintR2Get: async path => 'read:' + path,
      signPrintR2Put: async path => 'write:' + path,
      deletePrintR2: async path => { deleted.push(path); },
    },
  });
  const result = await route.POST(request({ action: 'finish', ticket: 'upload' }));
  assert.equal(result.status, 200);
  assert.match(stored.storage, /^r2:print-jobs\/.+\.pdf$/);
  assert.equal(stored.pages, 2);
  assert.deepEqual(deleted, [original]);
});

test('ready receipts are separate from upload tickets and reject tampering', async () => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'print-upload-test-key';
  try {
    const tokens = load('src/lib/print-upload-ticket.ts');
    const value = { id: crypto.randomUUID(), shopId:'shop-test', originalName:'test.pdf', storage:'blob:print-jobs/test.pdf', pages:2, expiresAt:Date.now()+60000 };
    const token = await tokens.signPrintUpload('ready', value);
    assert.deepEqual(await tokens.readPrintUpload('ready', token), value);
    assert.equal(await tokens.readPrintUpload('upload', token), null);
    const [header, payload, signature] = token.split('.');
    const altered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload,'base64url')), value: { ...value, pages: 1 } })).toString('base64url');
    assert.equal(await tokens.readPrintUpload('ready', `${header}.${altered}.${signature}`), null);
  } finally {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

function completionFixture({ race = false, status = 'PRINTING' } = {}) {
  const events = [], cleanup = [];
  const job = { id: 'job-1', status, updatedAt: new Date(), printedAt: null };
  const blobPath = 'print-jobs/af98e83e-f12c-4d28-bf47-a22b9f96f4e6.pdf';
  const files = [{ id: 'file-1', cloudinaryUrl: 'blob:' + blobPath, convertedPdfUrl: null, status: 'UPLOADED' }];
  let failDeletion = false;
  const prisma = {
    order: {
      findFirst: async ({ where }) => where.id === job.id && where.shopId === agent.shopId ? { ...job } : null,
      updateMany: async update => {
        if (race) return { count: 0 };
        events.push('order-status');
        Object.assign(job, update.data);
        return { count: 1 };
      },
    },
    file: {
      findMany: async ({ where }) => where.orderId === job.id && job.status === where.order.status
        ? files.filter(file => file.status === where.status && file.cloudinaryUrl).map(file => ({ ...file })) : [],
      updateMany: async ({ data }) => {
        events.push(data.status === 'EXPIRED' ? 'expire-file' : 'clear-location');
        for (const file of files) Object.assign(file, data);
        return { count: files.length };
      },
    },
    $transaction: async fn => {
      events.push('begin');
      const result = await fn(prisma);
      events.push('commit');
      return result;
    },
  };
  const deletion = load('src/lib/delete-print-assets.ts', {
    '@vercel/blob': { del: async pathname => {
      assert.equal(pathname, blobPath);
      if (failDeletion) throw new Error('Storage temporarily unavailable');
      events.push('delete-blob');
    } },
  });
  const completion = load('src/lib/complete-print.ts', {
    '@/lib/delete-print-assets': deletion,
    '@/lib/prisma': { prisma },
    'next/server': { after: handler => cleanup.push(handler) },
  });
  const route = load('src/app/api/agent/jobs/[orderId]/status/route.ts', {
    '@/lib/agent-auth': { getAuthenticatedAgent: async () => agent },
    '@/lib/prisma': { prisma },
    '@/lib/complete-print': completion,
  });
  const report = (status, orderId = job.id) => route.POST(request({ status }), { params: Promise.resolve({ orderId }) });
  return { report, job, files, events, cleanup, setFailure: value => { failDeletion = value; } };
}

test('a desktop completion is recorded once and a late failure cannot reverse it', async () => {
  const { report, job, files, events, cleanup } = completionFixture();
  assert.equal((await report('PRINTED', 'another-shops-job')).status, 404);
  assert.equal((await report('PRINTED')).status, 200);
  assert.ok(job.printedAt instanceof Date);
  assert.equal(files[0].status, 'EXPIRED');
  assert.deepEqual(events, ['begin', 'order-status', 'expire-file', 'commit']);
  await cleanup.shift()();
  assert.deepEqual(events.slice(-2), ['delete-blob', 'clear-location']);
  assert.equal(files[0].cloudinaryUrl, null);
  assert.equal((await report('PRINTED')).status, 200);
  assert.equal((await report('NEEDS_ATTENTION')).status, 409);
  await cleanup.shift()();
  assert.equal(events.filter(event => event === 'order-status').length, 1);
  assert.equal(events.filter(event => event === 'delete-blob').length, 1);
  assert.equal(job.status, 'PRINTED');
});

test('a storage failure keeps the durable cleanup record and a repeat acknowledgement retries deletion', async () => {
  const { report, files, events, cleanup, setFailure } = completionFixture();
  setFailure(true);
  assert.equal((await report('PRINTED')).status, 200);
  await cleanup.shift()();
  assert.equal(files[0].status, 'EXPIRED');
  assert.ok(files[0].cloudinaryUrl);
  assert.ok(files[0].expiresAt <= new Date());
  setFailure(false);
  assert.equal((await report('PRINTED')).status, 200);
  await cleanup.shift()();
  assert.equal(files[0].cloudinaryUrl, null);
  assert.equal(events.filter(event => event === 'order-status').length, 1);
});

test('failed and simulated prints retain their files and a stale completion cannot expire them', async () => {
  for (const status of ['NEEDS_ATTENTION', 'SIMULATED_PRINTED']) {
    const { report, files, cleanup } = completionFixture();
    assert.equal((await report(status)).status, 200);
    assert.equal(files[0].status, 'UPLOADED');
    assert.equal(cleanup.length, 0);
  }
  const { report, files, cleanup } = completionFixture({ race: true });
  assert.equal((await report('PRINTED')).status, 409);
  assert.equal(files[0].status, 'UPLOADED');
  assert.equal(cleanup.length, 0);
});

test('a paired app can check in without polling for jobs, while anonymous pings remain read-only', async () => {
  const updates = [];
  const route = load('src/app/api/agent/ping/route.ts', {
    '@/lib/agent-auth': { agentTokenHash: req => req.headers.has('authorization') ? 'fixture-hash' : null },
    '@/lib/prisma': { prisma: { agent: { updateMany: async update => { updates.push(update); } } } },
  });
  const url = 'http://localhost/api/agent/ping';
  assert.equal((await route.GET(new Request(url))).status, 200);
  assert.equal(updates.length, 0);
  const response = await route.GET(new Request(url, { headers: { authorization: 'Bearer test' } }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(updates[0].where.tokenHash, 'fixture-hash');
  assert.equal(updates[0].data.status, 'ONLINE');
  assert.ok(updates[0].data.lastSeenAt instanceof Date);
});

test('desktop approval releases only a shop’s own paid orders awaiting approval', async () => {
  const awaiting = { ...order(), status: 'AWAITING_APPROVAL' };
  const { route, updates } = actionsRoute(awaiting);
  assert.equal((await act(route, 'approve')).status, 200);
  assert.equal(updates[0].where.status, 'AWAITING_APPROVAL');
  assert.equal(updates[0].data.status, 'PAID_QUEUED');
  assert.equal((await act(actionsRoute({ ...awaiting, status: 'AWAITING_PAYMENT' }).route, 'approve')).status, 409);
  assert.equal((await act(actionsRoute({ ...awaiting, files: [] }).route, 'approve')).status, 422);
  assert.equal((await act(actionsRoute({ ...awaiting, shopId: 'other-shop' }).route, 'approve')).status, 404);
});

test('agent sign-in counts every attempt before checking the password, so parallel guesses stay limited', async t => {
  const previous = process.env.JWT_SECRET;
  t.after(() => { if (previous === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previous; });
  process.env.JWT_SECRET = 'test-agent-login';
  const attempts = new Map();
  let checks = 0;
  const agents = [];
  const route = load('src/app/api/agent/login/route.ts', {
    '@/lib/passwords': { verifyPassword: async password => { checks++; return password === 'right-password'; } },
    '@/lib/prisma': { prisma: {
      // Each upsert returns the post-increment counts, as Postgres does atomically: this network on this
      // Shop ID and this network overall, then this Shop ID from anywhere.
      $queryRaw: async (_strings, ...values) => values.flat().filter(value => typeof value === 'string').map(keyHash => {
        attempts.set(keyHash, (attempts.get(keyHash) || 0) + 1);
        return { keyHash, count: attempts.get(keyHash) };
      }),
      user: { findUnique: async ({ where }) => where.username === 'sharma-xerox'
        ? { password: 'hash', role: 'SHOP_OWNER', shop: { id: 'shop-1', name: 'Sharma Xerox', slug: 'sharma-xerox' } } : null },
      // Linking the PC runs in its own transaction (it locks the shop row to enforce the PC limit).
      $transaction: async work => work({
        $queryRaw: async () => [],
        agent: { findUnique: async () => null, findMany: async () => [], create: async args => { agents.push(args); return { id: 'agent-1' }; } },
      }),
      agentLoginAttempt: { deleteMany: async ({ where }) => { attempts.delete(where.keyHash); } },
    } },
  });
  const signIn = password => route.POST(new Request('http://localhost/api/agent/login', {
    method: 'POST', body: JSON.stringify({ shopId: 'sharma-xerox', password }),
  }));

  const good = await signIn('right-password');
  assert.equal(good.status, 200);
  const body = await good.json();
  assert.match(body.token, /^[a-f0-9]{64}$/);
  assert.equal(body.shop.slug, 'sharma-xerox');
  assert.equal(agents.length, 1);
  assert.equal(attempts.size, 2, 'a successful sign-in clears its own counter, never the wider ones');

  const burst = await Promise.all(Array.from({ length: 25 }, () => signIn('wrong')));
  assert.deepEqual(burst.map(r => r.status).sort(), [...Array(10).fill(401), ...Array(15).fill(429)]);
  assert.equal(checks, 1 + 10, 'only 10 guesses reach the password check');
  assert.equal((await signIn('right-password')).status, 429);
  assert.equal((await route.POST(new Request('http://localhost/api/agent/login', { method: 'POST', body: '{}' }))).status, 400);
});

test('a trial shop gets its Shop ID and password only after paying, and only once', async () => {
  const shop = { name: 'Sharma Xerox', billingPlan: null, user: null, trial: { phone: '9000000031', convertedAt: null } };
  const created = [];
  const user = {
    findUnique: async () => null,
    create: async ({ data }) => { created.push(data); shop.user = { id: 'owner-1' }; return data; },
  };
  const route = load('src/app/api/agent/owner/route.ts', {
    '@/lib/agent-auth': { getAuthenticatedAgent: async req => req.headers.get('authorization') === 'Bearer valid' ? agent : null },
    '@/lib/passwords': { hashPassword: async password => 'hash:' + password },
    '@/lib/prisma': { prisma: { shop: { findUnique: async () => shop }, user, $transaction: async callback => callback({ user }) } },
  });
  const send = (password, token = 'valid') => route.POST(new Request('https://example.test/api/agent/owner', {
    method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ password }),
  }));
  assert.equal((await send('Copy-Centre-9', 'wrong')).status, 401);
  // Still on the free trial: no login yet.
  assert.equal((await send('Copy-Centre-9')).status, 403);
  shop.billingPlan = 'MONTHLY';
  assert.equal((await send('Copy-Centre-9')).status, 403, 'a plan set while the trial is unconverted is not a payment');
  shop.trial.convertedAt = new Date();
  for (const weak of ['short1', 'onlyletters', '1234567890', 'x1'.repeat(37), 'Sharmaxerox1', 'abc9000000031', 12345678]) {
    assert.equal((await send(weak)).status, 400, String(weak));
  }
  const ok = await send('Copy-Centre-9');
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.match(body.loginShopId, /^sharma-xerox-[abcdefghjkmnpqrstuvwxyz23456789]{4}$/);
  assert.deepEqual({ ...created[0] }, { username: body.loginShopId, password: 'hash:Copy-Centre-9', role: 'SHOP_OWNER', shopId: agent.shopId });
  assert.equal(JSON.stringify(body).includes('Copy-Centre-9'), false);
  // A second try cannot replace the login.
  assert.equal((await send('Another-Pass-2')).status, 409);
  assert.equal(created.length, 1);
});

test('payout cutoff defaults to today in IST, carries over at midnight and rejects future windows', () => {
  const { payoutWindow } = load('src/lib/shop-finance.ts');
  const before = new Date('2026-12-11T18:29:59.999Z');
  const after = new Date('2026-12-11T18:30:00.000Z');
  assert.equal(payoutWindow(undefined, before).day, '2026-12-11');
  assert.equal(+payoutWindow(undefined, before).end, +after);
  assert.equal(+payoutWindow(undefined, after).start, +after);
  assert.equal(payoutWindow('2026-12-13', after).day, '2026-12-12');
  assert.equal(payoutWindow('2026-12-10', after).day, '2026-12-10');
});

test('payout register shows saved destinations only for payouts and rejects mismatched ciphertext', async t => {
  const previous = process.env.TRIAL_PAYOUT_KEY;
  process.env.TRIAL_PAYOUT_KEY = crypto.randomBytes(32).toString('hex');
  t.after(() => { if (previous) process.env.TRIAL_PAYOUT_KEY = previous; else delete process.env.TRIAL_PAYOUT_KEY; });
  const { encryptTrialPayout } = load('src/lib/trial-payout.ts');
  const bank = { method: 'bank', accountHolder: 'Example', accountNumber: '00123456', ifsc: 'TEST0123456' };
  const upi = { method: 'upi', upiId: 'example@bank' };
  const now = new Date();
  const finance = load('src/lib/shop-finance.ts');
  const shops = [bank,upi,bank,null].map((details,i) => ({
    id: 's' + i, createdAt: now, agents: [], trial: {
      activationHash: 'shop' + i, payoutDetails: details ? encryptTrialPayout(details, i === 2 ? 'wrong' : 'shop' + i) : null,
    },
  }));
  const { loadAdminRegister } = load('src/lib/admin-register.ts', {
    '@/lib/admin-finance': { emptyFinanceStats: {}, orderActivityStats: async () => [], orderFinanceStats: async () => [] },
    '@/lib/prisma': { prisma: {
      shop: { findMany: async () => shops }, shopPayout: { groupBy: async () => [], findMany: async () => [] },
      shopBillingEntry: { aggregate: async () => null },
    } },
  });
  const get = async view => (await loadAdminRegister(view,finance.payoutWindow(undefined,now),now)).shops;
  for (const view of ['shops','subscriptions']) assert((await get(view)).every(s => s.payoutAccount === null));
  const rows = await get('payouts');
  assert.deepEqual({...rows[0].payoutAccount},bank);
  assert.deepEqual({...rows[1].payoutAccount},upi);
  assert.equal(rows[2].payoutAccount,null);
  assert.equal(rows[2].accountUnavailable,true);
  assert.equal(rows[3].accountUnavailable,false);
  assert(!JSON.stringify(rows).includes('activationHash'));
});

test('admin rows render full saved bank or UPI details and a clear button showing the exact balance', () => {
  const { renderToStaticMarkup: render } = require('react-dom/server');
  const { createElement } = require('react');
  const { PayoutAccount, PayoutRegisterAction } = load('src/components/AdminPayoutActions.tsx', {
    './admin-finance.module.css': {}, './AdminFinanceShared': {},
    './AdminFinanceForm': ({label}) => createElement('button',null,label), '@/lib/payout-receipt': {},
  });
  const bank = render(PayoutAccount({ account:{method:'bank',accountHolder:'Example & Co',accountNumber:'00123456',ifsc:'TEST0123456'} }));
  for (const value of ['Example &amp; Co','00123456','TEST0123456']) assert(bank.includes(value));
  assert(!bank.includes('Show details'));
  assert(render(PayoutAccount({ account:{method:'upi',upiId:'shop@bank'} })).includes('shop@bank'));
  const clear = available => render(PayoutRegisterAction({ shopId:'s',available }));
  assert.match(clear(0),/disabled=""[^>]*>Clear payout · ₹0.00/);
  assert.match(clear(12345),/Clear payout · ₹123.45/);
});

// Set PGLITE_MODULE to an installed @electric-sql/pglite package. Runs only in an ephemeral database.
test('admin order CSV requires a current platform admin and streams only the selected shop', async () => {
  const finance = load('src/lib/shop-finance.ts');
  let session = null;
  let currentAdmin = false;
  const { passwordStamp } = load('src/lib/admin-session.ts', { './auth': {}, './prisma': {} });
  let reads = 0;
  const prisma = {
    user: { findFirst: async ({ where }) => currentAdmin && where.id === 'admin' && where.role === 'PLATFORM_ADMIN' ? { id: 'admin', role: 'PLATFORM_ADMIN', password: 'current' } : null },
    shop: { findUnique: async ({ where }) => {
      reads++;
      return where.id === 's' ? { name: '=Store, "One"', slug: 'safe"shop' } : null;
    } },
    $queryRaw: async (strings, ...args) => {
      const sql = require('@prisma/client').Prisma.sql(strings, ...args);
      assert.match(sql.text, /WHERE o\."shopId" = \$1/);
      assert.equal(sql.values[0], 's');
      const first = sql.values.length === 3;
      if (!first) assert.equal(sql.values[2], 'order-499');
      return Array.from({ length: first ? 500 : 1 }, (_, index) => ({
        id: 'order-' + (first ? index : 500), orderNumber: 'ABCD', status: 'PRINTED', customerName: 'private',
        createdAt: new Date(0), paidAt: new Date(1), totalPaise: 1525, refundPaise: first ? 0 : 25, paymentReference: '  ＠formula',
      }));
    },
  };
  const { GET } = load('src/app/api/admin/shops/[shopId]/finance/export/route.ts', {
    '@/lib/prisma': { prisma }, '@/lib/shop-finance': finance,
    '@/lib/admin-session': load('src/lib/admin-session.ts', { './auth': { getSession: async () => session }, './prisma': { prisma } }),
    '@/lib/admin-finance': load('src/lib/admin-finance.ts', { './prisma': { prisma }, './shop-finance': finance }),
  });
  const download = (shopId = 's') => GET(new Request('https://example.test/export?type=orders&shopId=other&page=2'),
    { params: Promise.resolve({ shopId }) });
  assert.equal((await download()).status, 401);
  session = { userId: 'owner', role: 'SHOP_OWNER' };
  assert.equal((await download()).status, 401);
  session = { userId: 'admin', role: 'PLATFORM_ADMIN' };
  assert.equal((await download()).status, 401);
  assert.equal(reads, 0);
  currentAdmin = true;
  session.passwordStamp = passwordStamp('replaced');
  assert.equal((await download()).status, 401, 'a session opened with an old password');
  assert.equal(reads, 0);
  session.passwordStamp = passwordStamp('current');
  assert.equal((await download('missing')).status, 404);
  const response = await download();
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /private, no-store/);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="safe-shop-orders.csv"');
  const text = await response.text();
  const lines = text.split('\r\n');
  assert.equal(lines.length, 502);
  assert.match(lines[1], /^"'=Store, ""One""","order-0"/);
  assert.match(lines[501], /"order-500".*"15.25","Partially refunded","No","'  ＠formula".*"0.25"/);
  assert.doesNotMatch(text, /private/);
});

test('payout ledger rolls forward and Done settles the locked snapshot only', { skip: !process.env.PGLITE_MODULE }, async t => {
  const { PGlite } = require(process.env.PGLITE_MODULE);
  // Prisma stores timestamps without a time zone in UTC. Match its date parser on a non-UTC Mac.
  const db = new PGlite({ parsers: { 1114: value => new Date(value.replace(' ', 'T') + 'Z') } });
  t.after(() => db.close());
  const { Prisma } = require('@prisma/client');
  const finance = load('src/lib/shop-finance.ts');
  const now = new Date();
  const window = finance.payoutWindow(undefined, now);
  const yesterday = finance.indiaDay(+window.start - 1);
  await db.exec(`
    CREATE TABLE "Shop" (id text PRIMARY KEY, "isTestShop" boolean DEFAULT false);
    CREATE TABLE "Order" (id text PRIMARY KEY, "shopId" text, "orderNumber" text, "pageCount" int DEFAULT 1,
      "createdAt" timestamp DEFAULT now(), "customerName" text, settings jsonb,
      status text DEFAULT 'PRINTED', "totalAmount" float8 DEFAULT 20, "printSubtotal" float8 DEFAULT 12.34,
      "paymentReference" text DEFAULT 'txn', "cashfreeOrderId" text);
  `);
  await db.exec(fs.readFileSync(path.join(root, 'scripts/sql/admin-finance.sql'), 'utf8'));
  await db.exec(`INSERT INTO "Shop" VALUES ('s',false),('b',false),('test',true)`);
  const add = (id, shopId = 's', paidAt = window.start, printedAt = window.start) => db.query(`
    INSERT INTO "Order" (id,"shopId","paidAt","printedAt","paymentEnvironment","paymentIsTest")
    VALUES ($1,$2,$3,$4,'PRODUCTION',false)`, [id, shopId, paidAt, printedAt]);
  const prior = new Date(+window.start - 1);
  await add('older','s',prior,prior);
  await add('late','s',prior);
  await add('today');
  await add('other','b');
  await add('test-shop','test');
  for (const id of ['refunded','test','sandbox','sim','pending','missing']) await add(id);
  await db.exec(`
    UPDATE "Order" SET "paymentIsTest" = true WHERE id='test';
    UPDATE "Order" SET "paymentEnvironment"='SANDBOX' WHERE id='sandbox';
    UPDATE "Order" SET status='SIMULATED_PRINTED' WHERE id='sim';
    UPDATE "Order" SET status='PRINTING' WHERE id='pending';
    UPDATE "Order" SET "paymentReference"=NULL WHERE id='missing';
    INSERT INTO "OrderRefund" VALUES ('r1','refunded',NULL,20,now());
  `);
  const raw = client => async (strings, ...args) => {
    const sql = Prisma.sql(strings,...args);
    return (await client.query(sql.text,sql.values)).rows;
  };
  const prisma = { $queryRaw: raw(db), $transaction: run => db.transaction(async tx => run({
    $queryRaw: raw(tx),
    shop: { findUniqueOrThrow: async () => ({}) },
    shopPayout: {
      findFirst: async ({where}) => {
        const result = await tx.query(`SELECT p.*, (SELECT count(*)::int FROM "ShopPayoutItem" WHERE "payoutId"=p.id) AS n
          FROM "ShopPayout" p WHERE "shopId"=$1 AND (${where.id ? 'id' : 'status'}=$2)`,[where.shopId,where.id ?? where.status]);
        const row = result.rows[0];
        return row && { ...row, _count: { items: row.n } };
      },
      create: async ({data}) => {
        const id = crypto.randomUUID();
        const items = data.items.createMany.data;
        await tx.query(`INSERT INTO "ShopPayout" (id,"shopId","throughDate","amountPaise","createdBy") VALUES ($1,$2,$3,$4,$5)`,
          [id,data.shopId,data.throughDate,data.amountPaise,data.createdBy]);
        await tx.query(`INSERT INTO "ShopPayoutItem" SELECT $1, x."orderId", x."amountPaise" FROM jsonb_to_recordset($2::jsonb) AS x("orderId" text,"amountPaise" int)`,[id,JSON.stringify(items)]);
        return { ...data, id, _count: { items: items.length } };
      },
      update: async ({where}) => tx.query(`UPDATE "ShopPayout" SET status='VOID' WHERE id=$1`,[where.id]),
      updateMany: async ({where,data}) => ({ count: (await tx.query(`UPDATE "ShopPayout" SET status=$1,"transferredAt"=$2,"transferReference"=$3,
        "closedAt"=$4,"closedBy"=$5 WHERE id=$6 AND "shopId"=$7 AND status=$8`,
        [data.status,data.transferredAt,data.transferReference,data.closedAt,data.closedBy,where.id,where.shopId,where.status])).affectedRows }),
    },
  })) };
  const ledger = load('src/lib/admin-finance.ts', { './prisma': { prisma }, './shop-finance': finance });
  const history = await ledger.shopOrderHistory('s', window, {});
  assert.equal(history.orders.length, 9);
  assert.ok(!history.orders.some(order => order.id === 'other'));
  const reviewOrders = await ledger.shopOrderHistory('s', window, { orders: 'review' });
  assert.equal(reviewOrders.orders.length, 1);
  assert.equal(ledger.paymentStatus(reviewOrders.orders[0]), 'Partially refunded');
  const paid = await ledger.shopOrderHistory('s', window, { orders: 'day' });
  assert.ok(paid.orders.some(order => order.id === 'today'));
  assert.ok(!paid.orders.some(order => ['other', 'older', 'test', 'sandbox', 'sim'].includes(order.id)));
  for await (const batch of ledger.shopOrderExport('b')) {
    assert.equal(batch.length, 1);
    assert.equal(batch[0].id, 'other');
  }
  const auth = load('src/lib/agent-auth.ts', { '@/lib/prisma': { prisma: { agent: {
    findFirst: async ({ where }) => {
      const shopId = ['s','b','empty'].find(id => crypto.createHash('sha256').update(id).digest('hex') === where.tokenHash);
      return shopId ? { shopId } : null;
    },
  } } } });
  const payouts = load('src/app/api/owner/payouts/route.ts', {
    '@/lib/prisma': { prisma }, '@/lib/agent-auth': auth, '@/lib/admin-finance': ledger, '@/lib/shop-finance': finance,
  });
  const view = async (token = 's', page = '1', status = 200) => {
    const res = await payouts.GET(new Request('https://example.test/api/owner/payouts?shopId=s&page=' + page,
      { headers: token ? { authorization: 'Bearer ' + token } : {} }));
    assert.equal(res.status, status);
    assert.match(res.headers.get('cache-control'), /no-store/);
    return res.json();
  };
  assert.equal(payouts.POST, undefined);
  await view('', '1', 401);
  await view('invalid', '1', 401);
  await view('s', '0', 400);
  await view('s', '1.5', 400);
  await view('s', '999999999', 400);
  assert.equal((await view('empty')).outstandingPaise, 0);
  let admin = { id: 'admin' };
  const { POST } = load('src/app/api/admin/shops/[shopId]/finance/route.ts', {
    '@/lib/admin-session': { getPlatformAdmin: async () => admin }, '@/lib/prisma': { prisma },
    '@/lib/admin-finance': ledger, '@/lib/cashfree-payment': {}, '@/lib/payout-receipt': {}, '@/lib/shop-trial': shopTrialAccess,
  });
  const send = async (body, shopId = 's', status = 200) => {
    const response = await POST(new Request('https://example.test/api/admin/shops/' + shopId + '/finance', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ shopId }) });
    assert.equal(response.status,status,await response.text());
  };
  const stats = async (id = 's', day = window.day) => (await ledger.orderFinanceStats(finance.payoutWindow(day,now),now,id))[0];
  const open = async id => (await db.query(`SELECT id FROM "ShopPayout" WHERE "shopId"=$1 AND status='PREPARED'`,[id])).rows[0].id;
  const review = { action: 'preparePayout', day: window.day, scope: 'balance', expectedPaise: '3702' };
  assert.equal((await stats('test')).outstandingPaise,0);
  assert.equal((await stats('s',yesterday)).outstandingPaise,1234);
  assert.equal((await stats()).dayEarnedPaise,2468);
  assert.equal((await stats()).outstandingPaise,3702);
  await send(review,'test',409);
  await send({...review, expectedPaise:'3699'},'s',409);
  await send(review);
  await send(review,'s',409);
  assert.equal((await stats()).reservedPaise,3702);
  assert.equal((await stats()).outstandingPaise,3702);
  const held = await view();
  assert.deepEqual(held, { day: window.day, page: 1, pageSize: 20, total: 0, earlierPaise: 1234, todayPaise: 2468,
    outstandingPaise: 3702, inReviewPaise: 3702, sentPaise: 0, transfers: [] });
  await add('during-review');
  const done = { action:'recordPayout', payoutId:await open('s'), date:window.day, confirmAmount:3702, reference:'Utr-123' };
  admin = null;
  await send(done,'s',401);
  admin = { id:'admin' };
  await send(done,'b',404);
  await send({...done,confirmAmount:3701},'s',400);
  await send({...done,date:yesterday},'s',400);
  await Promise.all([send(done),send(done)]);
  const cleared = await view();
  assert.equal(cleared.outstandingPaise, 1234);
  assert.equal(cleared.inReviewPaise, 0);
  assert.equal(cleared.earlierPaise, 0);
  assert.equal(cleared.sentPaise, 3702);
  assert.deepEqual(cleared.transfers, [{ amountPaise: 3702, orders: 3, reference: 'UTR-123', transferDay: window.day, throughDay: window.day }]);
  assert.deepEqual((await view('b')).transfers, []);
  await view('s','2',404);
  await send({...done,reference:'other'},'s',409);
  await send({action:'voidPayout',payoutId:done.payoutId},'s',409);
  assert.equal((await stats()).dayEarnedPaise,3702);
  assert.equal((await stats()).outstandingPaise,1234);
  assert.equal((await stats('b')).outstandingPaise,1234);
  await send({...review,expectedPaise:'1234'},'b');
  await send({...done,payoutId:await open('b'),confirmAmount:1234,reference:'UTR 123'},'b',409);
  await send({...review,expectedPaise:'1234'});
  const last = {...done,payoutId:await open('s'),confirmAmount:1234,reference:'R-456'};
  await db.exec(`UPDATE "Order" SET "printSubtotal"=10 WHERE id='during-review'`);
  await send(last,'s',409);
  await db.exec(`UPDATE "Order" SET "printSubtotal"=12.34 WHERE id='during-review';
    INSERT INTO "OrderRefund" VALUES ('r2','during-review','txn',250,now())`);
  await send(last,'s',409);
  await send({action:'voidPayout',payoutId:last.payoutId});
  assert.equal((await stats()).outstandingPaise,0);
  await db.query(`INSERT INTO "Order" (id,"shopId","paidAt","printedAt","paymentEnvironment","paymentIsTest")
    SELECT 'bulk'||n,'s',$1,$1,'PRODUCTION',false FROM generate_series(1,251) n`,[window.start]);
  await send({...review,expectedPaise:String(251*1234)});
  assert.equal((await stats()).reservedCount,251);
  await send({...done,payoutId:await open('s'),confirmAmount:251*1234,reference:'UTR-789'});
  assert.equal((await stats()).outstandingPaise,0);

  // A reviewed, unpaid batch from yesterday may be combined only after explicit confirmation.
  await add('previous-day','s',prior,prior);
  await send({...review,day:yesterday,expectedPaise:'1234'});
  const oldId = await open('s');
  await add('new-day');
  const combined = {...review,replacePayoutId:oldId,expectedPaise:'2468'};
  await send({...combined,expectedPaise:'1234'},'s',409);
  assert.equal(await open('s'),oldId);
  await send(combined);
  const newId = await open('s');
  assert.notEqual(newId,oldId);
  assert.equal((await stats()).reservedPaise,2468);
  await send(combined,'s',409);
  await send({...done,payoutId:oldId,reference:'UTR-880',confirmAmount:1234},'s',409);
  await send({...done,payoutId:newId,reference:'UTR-881',confirmAmount:2468});
  assert.equal((await stats()).outstandingPaise,0);
  const settled = await view();
  assert.equal(settled.outstandingPaise, 0);
  assert.deepEqual(settled.transfers.map(t => t.reference), ['UTR-881','UTR-789','UTR-123']);
  await db.query(`INSERT INTO "ShopPayout" (id,"shopId",status,"throughDate","amountPaise","createdBy","transferReference","transferredAt","closedAt","closedBy")
    SELECT 'past-'||n,'s','PAID',$1,100,'private-admin','B-'||n,$1,now()-interval '2 days','private-admin' FROM generate_series(1,20) n`, [window.start]);
  const first = await view();
  const second = await view('s','2');
  assert.equal(first.total,23);
  assert.equal(first.transfers.length,20);
  assert.equal(second.transfers.length,3);
  assert.equal(second.sentPaise,settled.sentPaise+2000);
  assert.equal(new Set([...first.transfers,...second.transfers].map(t => t.reference)).size,23);
  await send({...combined,replacePayoutId:newId},'s',409);
  assert.equal((await stats()).outstandingPaise,0);
});

// Set PGLITE_MODULE and PGLITE_ADAPTER to @electric-sql/pglite and pglite-prisma-adapter.
// Only the isolated, in-memory database below is used.
test('sales assignment, sign-in, commission attribution, isolation and revocation', {
  skip: !process.env.PGLITE_MODULE || !process.env.PGLITE_ADAPTER,
}, async t => {
  const { PGlite } = require(process.env.PGLITE_MODULE);
  const { PrismaPGlite } = require(process.env.PGLITE_ADAPTER);
  const { PrismaClient } = require('@prisma/client');
  const db = new PGlite();
  const prisma = new PrismaClient({ adapter: new PrismaPGlite(db) });
  const old = { SALES_CREDENTIALS_KEY: process.env.SALES_CREDENTIALS_KEY, JWT_SECRET: process.env.JWT_SECRET, PRINT_WEB_HOST: process.env.PRINT_WEB_HOST };
  t.after(async () => {
    for (const [k,v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await prisma.$disconnect();
    await db.close();
  });
  process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
  process.env.PRINT_WEB_HOST = 'test';
  process.env.SALES_CREDENTIALS_KEY = crypto.randomBytes(32).toString('hex');
  const schema = require('node:child_process').execFileSync(path.join(root,'node_modules/.bin/prisma'),
    ['migrate','diff','--from-empty','--to-schema','prisma/schema.prisma','--script'], { cwd: root, encoding: 'utf8' });
  await db.exec(schema);
  const migration = fs.readFileSync(path.join(root,'scripts/sql/sales-login.sql'),'utf8');
  await db.exec('DROP TABLE "SalesLogin";' + migration + migration);
  const [a,b] = await Promise.all(['A','B'].map(name => prisma.salesperson.create({ data: { name } })));
  for (const id of ['shop1','shop2','shop3']) {
    await prisma.shop.create({ data: { id, name: 'Same Name', slug: id, status: 'ACTIVE',
      ...(id === 'shop2' ? {} : { billingEntries: { create: { plan: 'LIFETIME', amountPaise: 100, receivedAt: new Date(), recordedBy: 'admin' } } }),
    } });
  }
  let admin = null;
  const jar = new Map();
  const headers = { cookies: async () => ({ set: (key,value) => jar.set(key,{value}), get: key => jar.get(key) }) };
  const auth = load('src/lib/auth.ts', { 'next/headers': headers });
  const overrides = { '@/lib/prisma': { prisma }, '@/lib/auth': auth, 'next/headers': headers,
    'next/navigation': { redirect: url => { throw Error('redirect ' + url); } },
    'next/cache': { revalidatePath() {} }, '@/lib/admin-session': { getPlatformAdmin: async () => admin },
    '@/lib/shop-trial': shopTrialAccess,
  };
  const { changeSalesLogin, assignSalesShops, getSalesCredentials } = load('src/app/admin/sales-access.ts', overrides);
  const dashboard = load('src/lib/sales-dashboard.ts', overrides);
  const { salesDashboard } = dashboard;
  const { signInSales, signOutSales, saveSalesProfile } = load('src/app/sales/actions.ts', {
    ...overrides, '@/lib/sales-dashboard': dashboard,
  });
  const { saveSalesmen } = load('src/app/admin/salesmen-actions.ts', overrides);
  const form = obj => new Map(Object.entries(obj));
  const assign = (salespersonId, ids, previous = '', confirm = '') => {
    const data = new FormData();
    data.set('salespersonId', salespersonId);
    data.set('confirm',confirm);
    for (const id of ids) { data.append('shopId',id); data.set('previous-' + id,previous); }
    return assignSalesShops({},data);
  };
  const phone = '9876543210';
  const setup = person => changeSalesLogin({}, form({ action: 'setup', salespersonId: person.id, name: person.name, phone }));
  const create = (requestId, fields = {}) => changeSalesLogin({}, form({ action: 'newLogin', requestId, name: 'Asha', phone, ...fields }));
  const login = credentials => assert.rejects(signInSales('', form(credentials)), /redirect \/sales/);
  const reveal = async id => {
    const { version } = await prisma.salesLogin.findUniqueOrThrow({ where: { salespersonId: id } });
    return (await getSalesCredentials(id, version)).credentials;
  };
  const reset = async id => {
    const { version } = await prisma.salesLogin.findUniqueOrThrow({ where: { salespersonId: id } });
    return changeSalesLogin({}, form({ action: 'reset', salespersonId: id, version, confirm: 'yes' }));
  };
  const id = crypto.randomUUID();
  assert.ok((await create(id)).error);
  assert.ok((await setup(a)).error);
  assert.ok((await assign(a.id,['shop1'])).error);
  admin = { id: 'admin' };
  assert.ok((await create(id, { name: '' })).error);
  assert.ok((await create(id, { phone: '000' })).error);
  const key = process.env.SALES_CREDENTIALS_KEY;
  delete process.env.SALES_CREDENTIALS_KEY;
  assert.ok((await create(id)).error);
  process.env.SALES_CREDENTIALS_KEY = key;
  const result = await create(id, { username: 'manual', password: 'manual' });
  assert.ok(result.message);
  assert.ok((await create(id)).error);
  assert.equal(await prisma.salesperson.count(), 3);
  const c = await prisma.salesperson.findUniqueOrThrow({ where: { id }, include: { login: true } });
  assert.equal(c.name, 'Asha');
  assert.equal(c.phone, '+919876543210');
  assert.equal(c.commissionPaise, 5000);
  const initial = await reveal(id);
  assert.notEqual(initial.username, 'manual');
  assert.equal(initial.password.length, 32);
  assert.ok(!JSON.stringify(c).includes(initial.password));
  assert.ok(!JSON.stringify(result).includes(initial.password));
  assert.ok(!JSON.stringify(result).includes(c.login.encryptedPassword));
  admin = null;
  assert.ok((await getSalesCredentials(id, c.login.version)).error);
  assert.ok((await reset(id)).error);
  admin = { id: 'admin' };
  const update = (fields = {}) => saveSalesProfile({}, form({ username: initial.username, name: 'Asha', phone, ...fields }));
  assert.ok((await update()).error);
  assert.ok((await assign(c.id,['shop3'])).message);
  await login(initial);
  assert.equal((await salesDashboard()).username, initial.username);
  assert.ok(!JSON.stringify(await salesDashboard()).includes(initial.password));
  assert.ok((await update({ name:'  ' })).error);
  assert.ok((await update({ phone:'0123' })).error);
  assert.ok((await update({ username:'agent-a' })).error);
  assert.ok((await update({ salespersonId:a.id, commissionPaise:9999, role:'PLATFORM_ADMIN' })).message);
  const profile = await salesDashboard();
  assert.equal(profile.name,'Asha');
  assert.equal(profile.phone,'+919876543210');
  assert.equal(profile.pendingPaise,5000);
  assert.equal(profile.shops[0].code,'shop3');
  assert.equal((await prisma.salesperson.findUnique({ where:{id:a.id} })).name,'A');
  assert.ok((await saveSalesmen({},form({ action:'commission', salespersonId:c.id, commission:'75', name:'Wrong' }))).message);
  assert.equal((await salesDashboard()).name,'Asha');
  assert.ok((await update({name:'आशा',phone:'+91 98765 43211'})).message);
  assert.equal((await salesDashboard()).name,'आशा');
  assert.equal((await salesDashboard()).pendingPaise,7500);
  assert.ok((await assign('unassigned',['shop3'],c.id,'yes')).message);
  assert.ok((await reset(c.id)).message);
  assert.ok((await getSalesCredentials(id, c.login.version)).error);
  assert.match(await signInSales('', form(initial)), /Invalid/);
  assert.ok((await update()).error);
  await assert.rejects(signOutSales(),/redirect \/sales/);
  assert.ok((await setup(a)).message);
  assert.ok((await setup(a)).error);
  assert.ok((await setup(b)).message);
  const aLogin = await reveal(a.id);
  const bLogin = await reveal(b.id);
  assert.notEqual(aLogin.password, bLogin.password);
  const aRow = await prisma.salesLogin.findUniqueOrThrow({ where: { salespersonId: a.id } });
  await prisma.salesLogin.update({ where: { salespersonId: b.id }, data: { encryptedPassword: aRow.encryptedPassword } });
  assert.equal(await reveal(b.id), undefined);
  await prisma.salesLogin.update({ where: { salespersonId: b.id }, data: { encryptedPassword: null } });
  assert.equal(await reveal(b.id), undefined);
  assert.ok((await assign(a.id,['shop1','shop2'])).message);
  assert.ok((await assign(b.id,['shop1','shop3'])).error);
  assert.equal(await prisma.salesShop.count(),2);
  assert.ok((await assign(b.id,['shop3'])).message);
  assert.equal(await salesDashboard(),null);
  jar.set('printdesk_sales', { value: await auth.encrypt({ role:'PLATFORM_ADMIN',salespersonId:a.id }) });
  assert.equal(await salesDashboard(),null);
  assert.match(await signInSales('',form({username:aLogin.username, password:'incorrect'})),/Invalid/);
  await login(aLogin);
  let report = await salesDashboard();
  assert.equal(report.activeCount,1);
  assert.equal(report.pendingPaise,5000);
  assert.deepEqual(report.shops.map(s => s.code).sort(), ['shop1','shop2']);
  assert.ok((await saveSalesmen({},form({action:'record', salespersonId:a.id, shopId:'shop1',expectedPaise:'5000',reference:'FIRST-UTR'}))).message);
  assert.ok((await assign(b.id,['shop1'],a.id)).error);
  assert.ok((await assign(b.id,['shop1'],a.id,'yes')).message);
  report = await salesDashboard();
  assert.equal(report.shops.length,1);
  assert.equal(report.pendingPaise,0);
  assert.equal(report.paidPaise,5000);
  await login(bLogin);
  report = await salesDashboard();
  assert.equal(report.activeCount,2);
  assert.equal(report.pendingPaise,5000);
  assert.equal(report.paidPaise,0);
  assert.ok(!JSON.stringify(report).includes('FIRST-UTR'));
  assert.ok((await assign('unassigned',['shop3'],b.id,'yes')).message);
  assert.equal((await salesDashboard()).pendingPaise,0);
  assert.ok((await reset(b.id)).message);
  assert.equal(await salesDashboard(),null);
  await login(await reveal(b.id));
  await changeSalesLogin({},form({action:'disable',salespersonId:b.id,version:(await prisma.salesLogin.findUniqueOrThrow({where:{salespersonId:b.id}})).version,confirm:'yes'}));
  assert.equal(await salesDashboard(),null);
  await login(aLogin);
  await assert.rejects(signOutSales(),/redirect \/sales/);
  assert.equal(await salesDashboard(),null);
  for (let i=0;i<10;i++) await signInSales('',form({username:'nobody',password:'invalid'}));
  assert.match(await signInSales('',form({username:'nobody',password:'invalid'})),/Too many/);
});
