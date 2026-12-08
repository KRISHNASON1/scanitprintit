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
  vm.runInNewContext(code, { module: loadedModule, exports: loadedModule.exports, require: name => Object.hasOwn(overrides, name) ? overrides[name] : name.startsWith('@/') ? load('src/' + name.slice(2) + '.ts') : localRequire(name), process, console, Buffer, URL, Request, Response, Date, TextEncoder }, { filename: file });
  return loadedModule.exports;
}
const parser = load('src/lib/diagnostic-events.ts');
const agent = { id: 'agent-test', shopId: 'shop-test' };
const fixture = () => ({ id: crypto.randomUUID(), timestamp: new Date().toISOString(), version: '1.1.6', level: 'error', stage: 'document-render', code: 'ATTEMPT_FAILED', message: 'Rendering failed', data: { bytes: 100 } });
function request(body, token = 'valid') { return new Request('http://localhost/api/agent/diagnostics', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }); }

const shopTrialAccess = load('src/lib/shop-trial.ts', { './shop-finance': load('src/lib/shop-finance.ts') });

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
    '@/lib/auth': { getSession: async () => ({ role: 'SHOP_OWNER', shopId: agent.shopId }) },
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
      // The single upsert returns the post-increment count, as Postgres does atomically.
      $queryRaw: async (_strings, keyHash) => { attempts.set(keyHash, (attempts.get(keyHash) || 0) + 1); return [{ count: attempts.get(keyHash) }]; },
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
  assert.equal(attempts.size, 0, 'a successful sign-in clears the counter');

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
