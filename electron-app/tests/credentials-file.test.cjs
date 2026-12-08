const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { load } = require('./helpers.cjs');
const { credentialsText, credentialsFileName, saveCredentialsFile } = require('../src/main/credentials-file');

const login = { shopName: 'Sharma Xerox', shopId: 'sharma-xerox-k7m2', password: 'Copy Centre #9' };

test('the login file holds the Shop ID, password and how to sign in, with Windows line endings', () => {
  const text = credentialsText(login);
  assert.match(text, /Shop ID   : sharma-xerox-k7m2\r\n/);
  assert.match(text, /Password  : Copy Centre #9\r\n/);
  assert.match(text, /choose "Log in"/);
  assert.match(text, /scanitprintit\.in\/login/);
  assert.equal(text.includes('\n') && !/[^\r]\n/.test(text), true);
  assert.equal(credentialsFileName('../../Evil\\Name'), 'ScanItPrintIt-login-evil-name.txt');
});

test('saving never overwrites an earlier login file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sip-login-'));
  const first = await saveCredentialsFile(dir, login);
  const second = await saveCredentialsFile(dir, { ...login, password: 'second' });
  assert.equal(path.basename(first), 'ScanItPrintIt-login-sharma-xerox-k7m2.txt');
  assert.equal(path.basename(second), 'ScanItPrintIt-login-sharma-xerox-k7m2 (1).txt');
  assert.match(fs.readFileSync(first, 'utf8'), /Copy Centre #9/);
  assert.match(fs.readFileSync(second, 'utf8'), /Password  : second/);
  fs.rmSync(dir, { recursive: true });
});

function ipcSetup(trialResult, downloads) {
  const handlers = new Map();
  const values = {};
  const store = { get: key => values[key], set: (key, value) => { values[key] = value; }, delete: key => { delete values[key]; } };
  const sent = [];
  const revealed = [];
  const ipc = load(path.resolve(__dirname, '../src/main/ipc-handlers.js'), {
    electron: { app: { getPath: () => downloads }, nativeTheme: {}, shell: { showItemInFolder: file => revealed.push(file) }, dialog: {} },
    './agent': { isDiagnosticsOnly: () => false, startTrial: async details => { sent.push(details); return trialResult; } },
    './windows-printer': { getPrinterSnapshot: async () => ({ available: false }) },
  });
  ipc.register({ handle: (channel, handler) => handlers.set(channel, handler) }, store, {});
  return { handlers, sent, revealed, values };
}

test('a new trial saves its login to Downloads and never returns the password to the window', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sip-dl-'));
  const s = ipcSetup({ success: true, shop: { name: 'Sharma Xerox' }, loginShopId: 'sharma-xerox-k7m2' }, dir);
  const result = await s.handlers.get('auth:trial')({}, { shopName: 'Sharma Xerox', phone: '9000000012', password: 'Copy Centre #9' });
  assert.equal(result.credentials.shopId, 'sharma-xerox-k7m2');
  assert.equal(result.credentials.savedTo, path.join(dir, 'ScanItPrintIt-login-sharma-xerox-k7m2.txt'));
  assert.equal(JSON.stringify(result).includes('Copy Centre #9'), false);
  assert.match(fs.readFileSync(result.credentials.savedTo, 'utf8'), /Password  : Copy Centre #9/);
  assert.equal(Object.values(s.values).some(value => String(value).includes('Copy Centre #9')), false, 'not kept in the store');
  // Only files this app saved in Downloads can be revealed.
  assert.equal(s.handlers.get('credentials:show')({}, result.credentials.savedTo).success, true);
  assert.equal(s.handlers.get('credentials:show')({}, 'C:\\\\Windows\\\\system32\\\\cmd.exe').success, false);
  // Once onboarding finishes, the in-memory copy is gone.
  s.handlers.get('onboarding:complete')();
  assert.equal((await s.handlers.get('credentials:saveAs')()).success, false);
  fs.rmSync(dir, { recursive: true });
});

test('a trial still starts when the login cannot be saved, or when the server gives no Shop ID', async () => {
  const missing = path.join(os.tmpdir(), 'sip-no-such-dir-' + Date.now(), 'Downloads');
  const s = ipcSetup({ success: true, shop: { name: 'A' }, loginShopId: 'a-k7m2' }, missing);
  const result = await s.handlers.get('auth:trial')({}, { shopName: 'A', phone: '9000000012', password: '12345678' });
  assert.equal(result.success, true);
  assert.deepEqual({ ...result.credentials }, { shopId: 'a-k7m2', savedTo: null });
  const old = ipcSetup({ success: true, shop: { name: 'A' }, loginShopId: null }, missing);
  const oldResult = await old.handlers.get('auth:trial')({}, { shopName: 'A', phone: '9000000012', password: '12345678' });
  assert.equal(oldResult.credentials, undefined);
});
