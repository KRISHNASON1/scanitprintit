const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { load, settle } = require('./helpers.cjs');

const { createSavedLogin } = require('../src/main/saved-login');

// Stands in for the OS encryption: reversible, but never the plain password.
const safeStorage = (available = true) => ({
  isEncryptionAvailable: () => available,
  encryptString: text => Buffer.from('enc:' + [...text].reverse().join('')),
  decryptString: buffer => { const text = buffer.toString(); assert.ok(text.startsWith('enc:')); return [...text.slice(4)].reverse().join(''); },
});
function memoryStore(values = {}) {
  return { values, get: (key, fallback) => values[key] ?? fallback, set: (key, value) => { values[key] = value; }, delete: key => { delete values[key]; } };
}

test('the saved login keeps the password encrypted and survives until forgotten', () => {
  const store = memoryStore();
  const saved = createSavedLogin(store, safeStorage());
  assert.equal(saved.peek(), null);
  assert.equal(saved.save({ shopId: 'sharma-xerox-qu6x', shopName: 'Sharma Xerox', password: 'secret-pass' }), true);
  assert.ok(!JSON.stringify(store.values).includes('secret-pass'), 'the password is never stored as plain text');
  assert.deepEqual(saved.peek(), { shopId: 'sharma-xerox-qu6x', shopName: 'Sharma Xerox' });
  assert.deepEqual(saved.read(), { shopId: 'sharma-xerox-qu6x', shopName: 'Sharma Xerox', password: 'secret-pass' });
  saved.forget();
  assert.equal(saved.read(), null);
});

test('without OS encryption nothing is saved, and a login saved elsewhere cannot be read', () => {
  const store = memoryStore();
  assert.equal(createSavedLogin(store, safeStorage(false)).save({ shopId: 'a', password: 'b' }), false);
  assert.deepEqual(store.values, {});
  createSavedLogin(store, safeStorage()).save({ shopId: 'a', password: 'secret-pass' });
  assert.equal(createSavedLogin(store, safeStorage(false)).read(), null);
  assert.equal(createSavedLogin(store, undefined).read(), null);
});

// A BrowserWindow stand-in that records what the payment window does.
function fakeWindows() {
  const windows = [];
  class FakeWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.loaded = [];
      this.destroyed = false;
      const contents = new EventEmitter();
      contents.setWindowOpenHandler = handler => { this.openHandler = handler; };
      this.webContents = contents;
      windows.push(this);
    }
    loadURL(url) { this.loaded.push(url); return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    close() { if (this.destroyed) return; this.destroyed = true; this.emit('closed'); }
  }
  return { FakeWindow, windows };
}

const { openPlanCheckout } = load(path.resolve(__dirname, '../src/main/plan-checkout.js'), { electron: {} });

test('the payment window is sandboxed, stays on https and closes once the server says paid', async () => {
  const { FakeWindow, windows } = fakeWindows();
  const answers = [{ status: 'PENDING' }, { status: 'PAID', plan: 'MONTHLY', nextDueAt: '2027-01-07' }];
  const done = openPlanCheckout({
    parent: {}, url: 'https://www.scanitprintit.in/pay/plan#session=s', donePath: '/pay/plan/done',
    checkStatus: async () => answers.shift(), pollMs: 5, BrowserWindowImpl: FakeWindow,
  });
  const [win] = windows;
  assert.equal(win.options.webPreferences.sandbox, true);
  assert.equal(win.options.webPreferences.nodeIntegration, false);
  assert.equal(win.options.webPreferences.preload, undefined);
  assert.deepEqual(win.loaded, ['https://www.scanitprintit.in/pay/plan#session=s']);

  let prevented = false;
  win.webContents.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'upi://pay?pa=x');
  assert.equal(prevented, true);
  prevented = false;
  win.webContents.emit('will-navigate', { preventDefault: () => { prevented = true; } }, 'https://bank.example/3ds');
  assert.equal(prevented, false);
  assert.equal(win.openHandler({ url: 'https://bank.example/otp' }).action, 'deny');
  assert.equal(win.loaded.at(-1), 'https://bank.example/otp');
  win.openHandler({ url: 'file:///etc/passwd' });
  assert.equal(win.loaded.at(-1), 'https://bank.example/otp');

  assert.deepEqual({ ...await done }, { paid: true, status: 'PAID', plan: 'MONTHLY', nextDueAt: '2027-01-07' });
  assert.equal(win.destroyed, true);
});

test('closing the window early is a cancellation; closing after Cashfree returned is still pending', async () => {
  for (const [returned, expected] of [[false, 'cancelled'], [true, 'pending']]) {
    const { FakeWindow, windows } = fakeWindows();
    const done = openPlanCheckout({
      url: 'https://www.scanitprintit.in/pay/plan', donePath: '/pay/plan/done',
      checkStatus: async () => ({ status: 'PENDING' }), pollMs: 60_000, BrowserWindowImpl: FakeWindow,
    });
    if (returned) windows[0].webContents.emit('did-navigate', {}, 'https://www.scanitprintit.in/pay/plan/done?order=PLAN-1');
    await settle();
    windows[0].close();
    const result = await done;
    assert.equal(result[expected], true, expected);
  }
});

test('the window reports paid when the payment lands just as the owner closes it', async () => {
  const { FakeWindow, windows } = fakeWindows();
  let paid = false;
  const done = openPlanCheckout({
    url: 'https://www.scanitprintit.in/pay/plan', donePath: '/pay/plan/done',
    checkStatus: async () => ({ status: paid ? 'PAID' : 'PENDING', plan: 'ANNUAL' }), pollMs: 60_000, BrowserWindowImpl: FakeWindow,
  });
  paid = true;
  windows[0].close();
  assert.equal((await done).paid, true);
});

function setupPurchase({ token = null, saved = null, signIn, checkout, outcome, ownerLogin }) {
  const handlers = new Map();
  const store = memoryStore(token ? { token } : {});
  if (saved) createSavedLogin(store, safeStorage()).save(saved);
  const calls = { signIn: [], checkout: [], windows: [], owner: [], files: [] };
  const agent = {
    isDiagnosticsOnly: () => false,
    webBase: () => 'https://www.scanitprintit.in',
    signIn: async details => {
      calls.signIn.push(details);
      const result = signIn ? signIn(details) : { success: true, shop: { name: 'Sharma Xerox' } };
      if (result.success) store.set('token', 'new-token');
      return result;
    },
    signOut: () => { store.delete('token'); return { success: true }; },
    startPlanCheckout: async plan => { calls.checkout.push(plan); return checkout ?? { success: true, orderId: 'PLAN-1', paymentSessionId: 'sess', environment: 'SANDBOX' }; },
    planPaymentStatus: async () => ({ status: 'PAID', plan: 'MONTHLY', nextDueAt: '2027-01-07' }),
    createOwnerLogin: async password => { calls.owner.push(password); return ownerLogin ?? { success: true, loginShopId: 'sharma-xerox-k7m2', shopName: 'Sharma Xerox' }; },
  };
  const ipc = load(path.resolve(__dirname, '../src/main/ipc-handlers.js'), {
    electron: { app: {}, nativeTheme: {}, shell: {}, safeStorage: safeStorage() },
    './agent': agent,
    './windows-printer': { getPrinterSnapshot: async () => ({ available: false }) },
    './saved-login': { createSavedLogin },
    './credentials-file': { ...require('../src/main/credentials-file'), saveCredentialsFile: async (dir, info) => { calls.files.push({ ...info }); return path.join(dir, 'ScanItPrintIt-login-' + info.shopId + '.txt'); } },
    './plan-checkout': { openPlanCheckout: async options => { calls.windows.push(options); return outcome ?? { paid: true, status: 'PAID', plan: 'MONTHLY', nextDueAt: '2027-01-07' }; } },
  });
  ipc.register({ handle: (channel, handler) => handlers.set(channel, handler) }, store, { id: 'main' });
  return { invoke: (channel, ...args) => handlers.get(channel)({}, ...args), store, calls };
}

test('signed out with no saved login, buying a plan asks to log in or register', async () => {
  const s = setupPurchase({});
  assert.deepEqual({ ...await s.invoke('plan:buy', 'MONTHLY') }, { success: false, needsLogin: true });
  assert.equal(s.calls.checkout.length, 0);
});

test('signed out with a saved login, buying signs in without typing, pays and shows the login again', async () => {
  const s = setupPurchase({ saved: { shopId: 'sharma-xerox-qu6x', shopName: 'Sharma Xerox', password: 'secret-pass' } });
  const result = await s.invoke('plan:buy', 'ANNUAL');
  assert.deepEqual({ ...s.calls.signIn[0] }, { shopId: 'sharma-xerox-qu6x', shopName: 'Sharma Xerox', password: 'secret-pass' });
  assert.deepEqual(s.calls.checkout, ['ANNUAL']);
  assert.equal(s.calls.windows[0].parent.id, 'main');
  assert.equal(s.calls.windows[0].url, 'https://www.scanitprintit.in/pay/plan#session=sess&env=SANDBOX');
  assert.equal(s.calls.windows[0].donePath, '/pay/plan/done');
  assert.equal(result.success, true);
  assert.equal(result.signedIn, true);
  assert.deepEqual({ ...result.login }, { shopId: 'sharma-xerox-qu6x', shopName: 'Sharma Xerox', password: 'secret-pass' });
});

test('a saved login whose password changed falls back to the log in screen', async () => {
  const s = setupPurchase({ saved: { shopId: 'x', password: 'old-pass' }, signIn: () => ({ success: false, error: 'Invalid Shop ID or password.' }) });
  const result = await s.invoke('plan:buy', 'MONTHLY');
  assert.equal(result.needsLogin, true);
  assert.equal(result.error, 'Invalid Shop ID or password.');
});

test('a cancelled or still-pending payment is reported, and the saved login outlives sign out', async () => {
  const cancelled = setupPurchase({ token: 't', outcome: { cancelled: true } });
  assert.equal((await cancelled.invoke('plan:buy', 'MONTHLY')).cancelled, true);
  const pending = setupPurchase({ token: 't', outcome: { pending: true } });
  const result = await pending.invoke('plan:buy', 'MONTHLY');
  assert.equal(result.pending, true);
  assert.equal(result.orderId, 'PLAN-1');

  const s = setupPurchase({});
  await s.invoke('auth:signIn', { shopId: ' sharma-xerox-qu6x ', password: 'secret-pass' });
  assert.deepEqual({ ...await s.invoke('login:saved') }, { shopId: 'sharma-xerox-qu6x', shopName: 'Sharma Xerox' });
  await s.invoke('auth:unpair');
  assert.equal(s.store.get('token'), undefined);
  assert.equal((await s.invoke('login:saved')).shopId, 'sharma-xerox-qu6x');
  await s.invoke('login:forget');
  assert.equal(await s.invoke('login:saved'), null);
});

test('one payment window at a time', async () => {
  let release;
  const slow = setupPurchase({ token: 't', outcome: new Promise(resolve => { release = resolve; }) });
  const first = slow.invoke('plan:buy', 'MONTHLY');
  await settle();
  assert.match((await slow.invoke('plan:buy', 'MONTHLY')).error, /already open/);
  release({ cancelled: true });
  assert.equal((await first).cancelled, true);
});

test('a trial shop that just paid is told to create a password, which saves its new Shop ID', async () => {
  const s = setupPurchase({ token: 't', outcome: { paid: true, status: 'PAID', plan: 'ANNUAL', nextDueAt: '2027-12-08', hasOwnerLogin: false } });
  const paid = await s.invoke('plan:buy', 'ANNUAL');
  assert.equal(paid.success, true);
  assert.equal(paid.needsPassword, true);

  const result = await s.invoke('owner:create', 'Copy-Centre-9');
  assert.deepEqual(s.calls.owner, ['Copy-Centre-9']);
  assert.equal(result.success, true);
  assert.equal(result.credentials.shopId, 'sharma-xerox-k7m2');
  assert.match(result.credentials.savedTo, /ScanItPrintIt-login-sharma-xerox-k7m2\.txt$/);
  assert.equal(JSON.stringify(result).includes('Copy-Centre-9'), false, 'the password is not sent back to the window');
  assert.deepEqual(s.calls.files, [{ shopName: 'Sharma Xerox', shopId: 'sharma-xerox-k7m2', password: 'Copy-Centre-9' }]);
  // Saved (encrypted) so a later renewal can sign in without typing.
  assert.deepEqual({ ...await s.invoke('login:saved') }, { shopId: 'sharma-xerox-k7m2', shopName: 'Sharma Xerox' });
});

test('a shop that already has a login is not asked for a password, and a refused password saves nothing', async () => {
  const s = setupPurchase({ token: 't', outcome: { paid: true, status: 'PAID', plan: 'MONTHLY', hasOwnerLogin: true } });
  assert.equal((await s.invoke('plan:buy', 'MONTHLY')).needsPassword, false);
  const refused = setupPurchase({ token: 't', ownerLogin: { success: false, error: 'Use both letters and numbers.' } });
  assert.deepEqual({ ...await refused.invoke('owner:create', 'abcdefgh') }, { success: false, error: 'Use both letters and numbers.' });
  assert.deepEqual(refused.calls.files, []);
  assert.equal(await refused.invoke('login:saved'), null);
});
