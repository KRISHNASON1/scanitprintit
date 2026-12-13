const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { load } = require('./helpers.cjs');

function setup(support, printerSnapshot = async () => ({ available: false })) {
  const handlers = new Map();
  const values = {};
  const startup = [];
  const theme = {};
  const store = { get: (key, fallback) => values[key] ?? fallback, set: (key, value) => { values[key] = value; }, delete: key => { delete values[key]; } };
  const ipc = load(path.resolve(__dirname, '../src/main/ipc-handlers.js'), {
    electron: { app: { setLoginItemSettings: value => startup.push(value) }, nativeTheme: theme },
    './agent': { isDiagnosticsOnly: () => support },
    './windows-printer': { getPrinterSnapshot: printerSnapshot },
  });
  ipc.register({ handle: (channel, handler) => handlers.set(channel, handler) }, store, { webContents: { getPrintersAsync: async () => [{ name: 'Canon LBP2900' }, { name: 'Epson L3250' }] } });
  return { handlers, values, startup, theme };
}

test('selecting a printer in support mode cannot register the temporary executable for Windows startup', async () => {
  const s = setup(true);
  await s.handlers.get('settings:save')({}, { selectedPrinter: 'Canon LBP2900', autoLaunch: true });
  assert.equal(s.values.selectedPrinter, 'Canon LBP2900');
  assert.equal(s.values.autoLaunch, undefined);
  assert.equal(s.startup.length, 0);
  assert.equal(s.handlers.get('settings:get')().autoLaunch, false);
});

test('malformed settings are rejected before any preferences are changed', async () => {
  const s = setup(false);
  const save = settings => s.handlers.get('settings:save')({}, settings);
  for (const settings of [null, [], {}, { extra: true }, { soundEnabled: true, autoLaunch: 'false' },
    { colorPrinter: {} }, { darkTheme: 1 }, { printerHealthEnabled: null }, { remote: [] }]) {
    assert.equal((await save(settings)).success, false);
    assert.deepEqual(s.values, {});
    assert.equal(s.startup.length, 0);
  }
  assert.equal((await save({ soundEnabled: false })).success, true);
  assert.equal(s.values.soundEnabled, false);
});

test('the installed agent can still change its Windows startup preference', async () => {
  const s = setup(false);
  await s.handlers.get('settings:save')({}, { autoLaunch: false });
  assert.equal(s.values.autoLaunch, false);
  assert.equal(s.startup.length, 1);
  assert.equal(s.startup[0].openAtLogin, false);
});

test('health requests refresh Windows status rather than reusing installed printer presence', async () => {
  let offline = false;
  const s = setup(true, async name => ({ available: true, printer: { Name: name, WorkOffline: offline, PrinterStatus: 3 } }));
  s.values.selectedPrinter = 'Canon';
  assert.equal(s.handlers.get('settings:get')().printerHealthEnabled, true);
  assert.equal((await s.handlers.get('settings:printerHealth')()).state, 'idle');
  offline = true;
  assert.equal((await s.handlers.get('settings:printerHealth')()).state, 'offline');
  s.values.printerHealthEnabled = false;
  assert.equal((await s.handlers.get('settings:printerHealth')()).state, 'disabled');
});

test('simultaneous status checks for one printer share a single PowerShell query', async () => {
  let queries = 0;
  let finish;
  const s = setup(false, name => { queries++; return new Promise(resolve => { finish = () => resolve({ available: true, printer: { Name: name, WorkOffline: false, PrinterStatus: 3 } }); }); });
  const pending = Array.from({ length: 12 }, () => s.handlers.get('settings:printerHealth')({}, 'Canon LBP2900'));
  await new Promise(setImmediate);
  assert.equal(queries, 1);
  finish();
  assert.deepEqual((await Promise.all(pending)).map(result => result.state), Array(12).fill('idle'));
  // A later check asks Windows again.
  const next = s.handlers.get('settings:printerHealth')({}, 'Canon LBP2900');
  await new Promise(setImmediate);
  finish();
  assert.equal((await next).state, 'idle');
  assert.equal(queries, 2);
});

test('installs paired before onboarding existed skip the onboarding popup', () => {
  const s = setup(false);
  s.values.token = 'existing-token';
  const state = s.handlers.get('auth:getState')();
  assert.equal(state.paired, true);
  assert.equal(state.onboardingPending, false);
  assert.equal(s.values.onboardingDone, true);
});

test('a fresh sign-in keeps onboarding open until it is completed', async () => {
  const s = setup(false);
  s.values.token = 'new-token';
  s.values.onboardingDone = false;
  assert.equal(s.handlers.get('auth:getState')().onboardingPending, true);
  await s.handlers.get('onboarding:complete')();
  assert.equal(s.handlers.get('auth:getState')().onboardingPending, false);
});

test('an unpaired install reports no pending onboarding and leaves the flag unset', () => {
  const s = setup(false);
  const state = s.handlers.get('auth:getState')();
  assert.equal(state.paired, false);
  assert.equal(state.onboardingPending, false);
  assert.equal(s.values.onboardingDone, undefined);
});

test('the colour printer is saved separately and cleared when emptied', async () => {
  const s = setup(false);
  await s.handlers.get('settings:save')({}, { selectedPrinter: 'Canon LBP2900', colorPrinter: 'Epson L3250' });
  assert.equal(s.handlers.get('settings:get')().colorPrinter, 'Epson L3250');
  assert.equal(s.handlers.get('settings:get')().selectedPrinter, 'Canon LBP2900');
  await s.handlers.get('settings:save')({}, { colorPrinter: '' });
  assert.equal(s.values.colorPrinter, undefined);
  assert.equal(s.handlers.get('settings:get')().selectedPrinter, 'Canon LBP2900');
});

test('the agent opens in the light theme until the owner turns dark mode on', async () => {
  const s = setup(false);
  assert.equal(s.handlers.get('settings:get')().darkTheme, false);
  await s.handlers.get('settings:save')({}, { darkTheme: true });
  assert.equal(s.handlers.get('settings:get')().darkTheme, true);
  assert.equal(s.theme.themeSource, 'dark');
  await s.handlers.get('settings:save')({}, { darkTheme: false });
  assert.equal(s.handlers.get('settings:get')().darkTheme, false);
});

function setupPrinterSettings(platform) {
  const handlers = new Map();
  const calls = [];
  const opened = [];
  const ipc = load(path.resolve(__dirname, '../src/main/ipc-handlers.js'), {
    electron: { app: {}, nativeTheme: {}, shell: { openExternal: async url => { opened.push(url); } } },
    os: { ...require('node:os'), platform: () => platform },
    'node:child_process': { execFile: (file, args, options, callback) => { calls.push([file, args]); callback(null); } },
    './agent': { isDiagnosticsOnly: () => false },
    './windows-printer': { getPrinterSnapshot: async () => ({ available: false }) },
  });
  const window = { webContents: { getPrintersAsync: async () => [{ name: 'Canon LBP2900' }, { name: 'Epson L3250 Series' }] } };
  ipc.register({ handle: (channel, handler) => handlers.set(channel, handler) }, { get: () => undefined, set() {} }, window);
  return { open: name => handlers.get('settings:openPrinterSettings')({}, name), calls, opened };
}

test('the printer gear opens Windows printing preferences only for an installed printer', async () => {
  const s = setupPrinterSettings('win32');
  assert.equal((await s.open('Epson L3250 Series')).success, true);
  assert.deepEqual(JSON.parse(JSON.stringify(s.calls)), [['rundll32.exe', ['printui.dll,PrintUIEntry', '/e', '/n', 'Epson L3250 Series']]]);
  // An unknown name never reaches rundll32; Windows printer settings open instead.
  assert.equal((await s.open('Canon" /x')).fallback, true);
  assert.equal(s.calls.length, 1);
  assert.deepEqual(s.opened, ['ms-settings:printers']);
});

test('repeated clicks on a printer settings button open one Windows dialog at a time', async () => {
  const handlers = new Map();
  const calls = [];
  let close;
  const ipc = load(path.resolve(__dirname, '../src/main/ipc-handlers.js'), {
    electron: { app: {}, nativeTheme: {}, shell: { openExternal: async () => {} } },
    os: { ...require('node:os'), platform: () => 'win32' },
    'node:child_process': { execFile: (file, args, options, callback) => { calls.push(args); close = () => callback(null); } },
    './agent': { isDiagnosticsOnly: () => false },
    './windows-printer': { getPrinterSnapshot: async () => ({ available: false }) },
  });
  ipc.register({ handle: (channel, handler) => handlers.set(channel, handler) }, { get: () => undefined, set() {} },
    { webContents: { getPrintersAsync: async () => [{ name: 'Canon LBP2900' }] } });
  const open = () => handlers.get('settings:openPrinterSettings')({}, 'Canon LBP2900');
  const first = open();
  await new Promise(setImmediate);
  const repeats = await Promise.all([open(), open(), open()]);
  assert.ok(repeats.every(result => result.success && result.alreadyOpen));
  assert.equal(calls.length, 1);
  close();
  assert.equal((await first).success, true);
  const again = open();
  await new Promise(setImmediate);
  close();
  await again;
  assert.equal(calls.length, 2, 'the dialog can be opened again after it closes');
});

test('printer settings report that they need Windows on other systems', async () => {
  const s = setupPrinterSettings('darwin');
  const result = await s.open('Canon LBP2900');
  assert.equal(result.success, false);
  assert.equal(s.calls.length, 0);
});
