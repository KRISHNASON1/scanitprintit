const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');
const { once } = require('node:events');

const archive = path.resolve(process.argv[2] || '.');
const output = process.argv[3];
const storePackage = process.argv[4] === 'store';
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'sip-trial-entry-')));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

const shop = { id: 'trial-qa', name: 'Trial Copy Centre', slug: 'trial-qa' };
const received = [];
let paired = false;
let trialStarted = false;
let approved = false;
let onboardingDone;
const savedPrinters = [];
let trial = { endsAt: new Date(Date.now() + 86_400_000).toISOString(), convertedAt: null, printLimit: null, printsUsed: 0 };
const view = () => ({ ...trial, serverTime: Date.now() });
const exampleOrders = [
  { orderNumber: '00112235', customerName: 'Walk-in order', pageCount: 3, totalAmount: 15, status: 'PAID_QUEUED' },
  { orderNumber: '00112234', customerName: 'Project notes', pageCount: 8, totalAmount: 40, status: 'PRINTED' },
  { orderNumber: '00112233', customerName: 'Document copies', pageCount: 1, totalAmount: 5, status: 'AWAITING_APPROVAL' },
].map((order, index) => ({ ...order, createdAt: new Date(Date.now() - index * 180_000).toISOString() }));

ipcMain.handle('updater:getVersion', () => require(path.join(archive, 'package.json')).version);
ipcMain.handle('auth:getState', () => ({
  paired, onboardingPending: paired && onboardingDone === false, canResumeTrial: trialStarted, diagnosticsOnly: false, storePackage,
}));
ipcMain.handle('auth:trial', (_, details) => {
  received.push(details);
  trialStarted = true;
  paired = true;
  onboardingDone = false;
  // Trials start without a Shop ID or password: those come after paying for a plan.
  return { success: true, trial: view(), shop, loginShopId: null };
});
ipcMain.handle('credentials:saveAs', () => ({ success: true }));
ipcMain.handle('credentials:show', () => ({ success: true }));
ipcMain.handle('auth:unpair', () => {
  paired = false;
  return { success: true };
});
ipcMain.handle('settings:get', () => ({}));
let rejectSetting = false;
ipcMain.handle('settings:save', (_, settings) => {
  if (rejectSetting) return { success: false, error: 'Unable to save this setting.' };
  savedPrinters.push(settings);
  return { success: true };
});
ipcMain.handle('settings:getRemote', () => ({ autoPrintEnabled: true, pricingTiers: [
  { mode: 'BW', minPages: 1, pricePerPage: 2 }, { mode: 'COLOR', minPages: 1, pricePerPage: 10 },
] }));
ipcMain.handle('devices:list', () => ({ success: true, devices: [], maxDevices: 3 }));
ipcMain.handle('devices:printModes', () => ['BW', 'COLOR']);
ipcMain.handle('settings:getPrinters', () => ({ success: true, printers: ['Canon LBP2900', 'Epson L3250'], defaultPrinter: 'Canon LBP2900' }));
ipcMain.handle('settings:getShopQr', () => ({ success: true, dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=' }));
ipcMain.handle('onboarding:complete', () => { onboardingDone = true; return { success: true }; });
ipcMain.handle('settings:printerHealth', () => ({ state: 'unknown', label: 'Printer status unavailable' }));
ipcMain.handle('engine:status', () => ({ status: 'ready' }));
ipcMain.handle('dashboard:get', () => ({
  shop,
  trial: view(),
  today: { totalOrders: 3, totalPages: 8, totalRevenue: 60, orders: exampleOrders },
  queue: approved ? [] : [
  { id: 'sample-order', orderNumber: '00112233', status: 'AWAITING_APPROVAL', pageCount: 1, files: [{ originalName: 'sample.pdf' }] },
  ],
}));
ipcMain.handle('queue:approve', (_, id) => {
  assert.equal(id, 'sample-order');
  approved = true;
  return { success: true };
});
const planChoices = [];
ipcMain.handle('plan:buy', (_, plan) => {
  planChoices.push(plan);
  if (plan !== 'LIFETIME') return { cancelled: true };
  trial = { ...trial, convertedAt: new Date().toISOString() };
  return { success: true, plan, needsPassword: true };
});
ipcMain.handle('stats:monthly', () => ({ dailyRevenue: [] }));
ipcMain.handle('diagnostics:status', () => ({}));

async function until(window, code) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    if (await window.webContents.executeJavaScript(code)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Trial entry screen did not reach the expected state');
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 1440, height: 900,
    webPreferences: { preload: path.join(archive, 'src/main/preload.js'), contextIsolation: true, nodeIntegration: false } });
  await window.loadFile(path.join(archive, 'src/renderer/index.html'));
  await until(window, "document.getElementById('pair-screen').style.display === 'flex'");
  const visible = name => window.webContents.executeJavaScript(`!document.querySelector('.onb-view[data-view="${name}"]').hidden`);
  // First screen: Log in or Register. Register shows the three plans and the free trial.
  assert.equal(await visible('welcome'), true);
  await window.webContents.executeJavaScript("document.getElementById('onb-register').click()");
  assert.equal(await visible('register'), true);
  assert.equal(await window.webContents.executeJavaScript("document.querySelectorAll('.onb-plan').length"), 3);
  const valid = code => window.webContents.executeJavaScript(`${code}; document.getElementById('trial-form').checkValidity();`);
  assert.equal(await valid("document.getElementById('trial-start').click()"), false);
  assert.equal(await visible('details'), true);
  // Shop name, mobile and the terms checkbox are required; payout details (UPI by default) are optional.
  assert.equal(await valid("document.getElementById('trial-name').value = 'Trial Copy Centre'"), false);
  assert.equal(await valid("document.getElementById('trial-phone').value = '9000000012'"), false);
  // The trial form asks for no password.
  assert.equal(await window.webContents.executeJavaScript("document.querySelector('#trial-form input[type=password]')"), null);
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('trial-payout-method').value"), 'upi');
  assert.equal(await window.webContents.executeJavaScript("[...document.getElementById('trial-payout-method').options].some(o => o.value === '')"), false);
  // Ticking the box (a real change event) clears its "please agree" message.
  assert.equal(await valid("document.getElementById('trial-terms').checked = true; document.getElementById('trial-terms').dispatchEvent(new Event('change'))"), true);
  assert.equal(await valid("document.getElementById('trial-upi').value = 'not-a-upi'"), false);
  assert.equal(await valid("document.getElementById('trial-upi').value = 'trial@examplebank'"), true);
  assert.equal(await valid(`
    document.getElementById('trial-payout-method').value = 'bank';
    document.getElementById('trial-payout-method').dispatchEvent(new Event('change'));
  `), true);
  // Once one bank field is filled, all three are needed.
  assert.equal(await valid(`
    document.getElementById('trial-account-holder').value = 'Trial Copy Centre';
    document.getElementById('trial-bank-fields').dispatchEvent(new Event('input', { bubbles: true }));
  `), false);
  const formText = await window.webContents.executeJavaScript("document.getElementById('trial-form').textContent");
  assert.match(formText, /Please agree to our terms and conditions before continuing/);
  assert.match(formText, /Payments are received the next day/);
  assert.equal(await valid("document.getElementById('trial-phone').value = '123'; document.getElementById('trial-phone').dispatchEvent(new Event('input', { bubbles: true }))"), false);
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('trial-phone').validity.customError"), true);
  await window.webContents.executeJavaScript("document.getElementById('trial-phone').value = '9000000012'; document.getElementById('trial-phone').dispatchEvent(new Event('input', { bubbles: true }))");
  await window.webContents.executeJavaScript(`
    document.getElementById('trial-account-number').value = '000001234567';
    document.getElementById('trial-ifsc').value = 'TEST0123456';
    document.getElementById('trial-form').requestSubmit();
  `);
  const shown = name => `!document.querySelector('.onb-view[data-view="${name}"]').hidden && document.getElementById('pair-screen').style.display === 'flex'`;
  // No Shop ID screen for a trial: it goes straight to the trial summary.
  await until(window, shown('confirm'));
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('onb-trial-time').textContent"), '24 hours');
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('onb-trial-prints').textContent"), 'Unlimited');
  assert.deepEqual(received, [{
    shopName: 'Trial Copy Centre', phone: '9000000012',
    payout: { method: 'bank', accountHolder: 'Trial Copy Centre', accountNumber: '000001234567', ifsc: 'TEST0123456' },
  }]);
  await window.webContents.executeJavaScript(`document.querySelector('.onb-view[data-view="confirm"] .onb-btn.primary').click()`);
  await until(window, `${shown('printers')} && document.getElementById('onb-bw-printer').value === 'Canon LBP2900'`);
  await window.webContents.executeJavaScript(`
    document.getElementById('onb-color-printer').value = 'Epson L3250';
    document.querySelector('.onb-view[data-view="printers"] .onb-btn.primary').click();
  `);
  await until(window, `${shown('ready')} && document.getElementById('onb-qr').src.startsWith('data:image/png')`);
  assert.deepEqual(savedPrinters.at(-1), { selectedPrinter: 'Canon LBP2900', colorPrinter: 'Epson L3250' });
  await window.webContents.executeJavaScript(`document.querySelector('.onb-view[data-view="ready"] .onb-btn.primary').click()`);
  await until(window, "document.getElementById('pair-screen').style.display === 'none'");
  assert.equal(onboardingDone, true);
  const evaluate = code => window.webContents.executeJavaScript(code);
  const tourOpen = "document.getElementById('dashboard-tour').open";
  const click = id => evaluate(`document.getElementById('${id}').click()`);
  await until(window, tourOpen);
  // Closing the app mid-guide leaves it available after restarting.
  await window.loadFile(path.join(archive, 'src/renderer/index.html'));
  await until(window, tourOpen);
  await click('tour-next');
  await click('tour-skip');
  assert.equal(await evaluate(tourOpen), false);
  await window.loadFile(path.join(archive, 'src/renderer/index.html'));
  await until(window, "document.getElementById('sidebar-shop-name').textContent === 'Trial Copy Centre'");
  assert.equal(await evaluate(tourOpen), false);
  await click('dashboard-guide');
  window.setSize(900, 600);
  await until(window, "innerWidth <= 900 && Math.abs(document.querySelector('.tour-highlight').offsetWidth - document.querySelector('#summary-grid .stat-card').offsetWidth - 8) <= 1");
  const targets = ['#summary-grid .stat-card', '.sidebar-status', '[data-page="queue"]', '[data-page="history"]', '[data-page="stats"]', '[data-page="settings"]'];
  for (const [index, selector] of targets.entries()) {
    assert.equal(await evaluate("document.getElementById('tour-count').textContent"), `Step ${index + 1} of 6`);
    const positioned = await evaluate(`(() => {
      const target = document.querySelector('${selector}').getBoundingClientRect();
      const ring = document.querySelector('.tour-highlight').getBoundingClientRect();
      const card = document.querySelector('.tour-card').getBoundingClientRect();
      return ring.left <= target.left && ring.top <= target.top && ring.right >= target.right && ring.bottom >= target.bottom
        && card.left >= 0 && card.right <= innerWidth && card.top >= 0 && card.bottom <= innerHeight
        && (card.left >= target.right || card.top >= target.bottom || card.bottom <= target.top);
    })()`);
    assert.ok(positioned, `Step ${index + 1} must highlight its target and keep the guide beside it`);
    if (index === 1) {
      await click('tour-back');
      assert.equal(await evaluate("document.getElementById('tour-back').hidden"), true);
      await click('tour-next');
    }
    await click('tour-next');
  }
  assert.equal(await evaluate(tourOpen), false);
  assert.equal(await evaluate("document.activeElement.id"), 'dashboard-guide');
  assert.equal(await evaluate(`localStorage.getItem('sip-dashboard-tour:${shop.id}')`), 'done');
  window.setSize(1440, 900);
  await click('dashboard-guide');
  await evaluate("document.getElementById('dashboard-tour').requestClose()");
  assert.equal(await evaluate(tourOpen), false);
  await window.loadFile(path.join(archive, 'src/renderer/index.html'));
  await until(window, "document.getElementById('sidebar-shop-name').textContent === 'Trial Copy Centre'");
  assert.equal(await evaluate(tourOpen), false);
  await until(window, "/^(24h 0m|23h \\d+m)$/.test(document.getElementById('trial-countdown').textContent)");
  // An older cached dashboard can still include its former page allowance.
  await evaluate('showTrialStatus({ ...state.dashboardData.trial, printLimit: 10, printsUsed: 10 }, Date.now())');
  assert.doesNotMatch(await evaluate("document.getElementById('trial-banner').innerText"), /prints left|of 10/i);
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('trial-account-number').value"), '');
  await until(window, `document.getElementById('sidebar-shop-name').textContent === ${JSON.stringify(shop.name)}`);
  assert.equal(await window.webContents.executeJavaScript("getComputedStyle(document.getElementById('btn-check-update')).display === 'none'"), storePackage);
  assert.equal(await window.webContents.executeJavaScript("getComputedStyle(document.getElementById('startup-toggle')).display === 'none'"), storePackage);
  if (output) {
    window.webContents.send('agent:connectivity', { online: true, apiReachable: true });
    await until(window, "document.getElementById('label-internet').textContent === 'Online'");
    const debuggerClient = window.webContents.debugger;
    debuggerClient.attach('1.3');
    try {
      // The hosted runner's desktop can be smaller than the Store minimum.
      await debuggerClient.sendCommand('Emulation.setDeviceMetricsOverride', {
        width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
      });
      const { data } = await debuggerClient.sendCommand('Page.captureScreenshot', {
        format: 'png', captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: 1440, height: 900, scale: 1 },
      });
      fs.writeFileSync(output, Buffer.from(data, 'base64'));
    } finally {
      await debuggerClient.sendCommand('Emulation.clearDeviceMetricsOverride');
      debuggerClient.detach();
    }
  }
  await until(window, "document.querySelector('#queue-list').textContent.includes('Approve print')");
  await window.webContents.executeJavaScript("document.querySelector('#queue-list .btn-primary').click()");
  await until(window, "document.querySelector('#queue-list').textContent.includes('Queue is empty')");
  assert.equal(approved, true);
  await evaluate("navigate('settings')");
  await until(window, "document.getElementById('price-bw').value === '2'");
  const beforeEdits = savedPrinters.length;
  await evaluate("document.getElementById('price-bw').value = '2oops'; saveRemoteSettings()");
  assert.equal(savedPrinters.length, beforeEdits);
  await click('toggle-autoprint');
  await until(window, "!document.getElementById('toggle-autoprint').disabled");
  assert.deepEqual(savedPrinters.at(-1), { remote: { autoPrintEnabled: false } });
  rejectSetting = true;
  await click('toggle-autoprint');
  await until(window, "!document.getElementById('toggle-autoprint').disabled");
  assert.equal(await evaluate("document.getElementById('toggle-autoprint').checked"), false);
  rejectSetting = false;
  await evaluate("navigate('dashboard')");
  // Let the trial cross its deadline locally without another dashboard response.
  trial = { ...trial, endsAt: new Date(Date.now() + 700).toISOString() };
  await evaluate('loadDashboard()');
  assert.equal(await visible('register'), false);
  await until(window, shown('register'));
  assert.equal(await evaluate("document.getElementById('onb-plans-heading').textContent"), 'Your free trial has ended');
  assert.equal(await evaluate("document.getElementById('trial-options').hidden"), true);
  assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.onb-plan h2'), el => el.textContent)"), ['Monthly', 'Yearly', 'Lifetime']);
  await click('register-back');
  await evaluate('loadDashboard()');
  assert.equal(await evaluate("document.getElementById('pair-screen').style.display"), 'none');

  // An already-expired trial is offered plans on the next app launch as well.
  await window.loadFile(path.join(archive, 'src/renderer/index.html'));
  await until(window, shown('register'));
  const choosePlan = index => evaluate(`document.querySelectorAll('.onb-plan button')[${index}].click()`);
  for (const index of [0, 1]) {
    await choosePlan(index);
    await until(window, "document.getElementById('toast-text').textContent.startsWith('Payment not completed') && !planBusy");
    assert.equal(await visible('register'), true);
  }
  // A plan activated on another PC dismisses the offer on the next sync.
  trial = { ...trial, convertedAt: new Date().toISOString() };
  await evaluate('loadDashboard()');
  assert.equal(await evaluate("document.getElementById('pair-screen').style.display"), 'none');
  assert.equal(await evaluate("document.getElementById('trial-banner').hidden"), true);

  // A purchase from the expiry offer uses the usual post-payment password flow.
  trial = { ...trial, convertedAt: null, endsAt: new Date(Date.now() - 1000).toISOString() };
  await evaluate('loadDashboard()');
  await until(window, shown('register'));
  await choosePlan(2);
  await until(window, shown('password'));
  assert.deepEqual(planChoices, ['MONTHLY', 'ANNUAL', 'LIFETIME']);
  await until(window, "document.getElementById('trial-banner').hidden");
  const pairingScreen = once(window.webContents, 'did-finish-load');
  await window.webContents.executeJavaScript(`
    window.confirm = () => true;
    setTimeout(() => document.getElementById('sidebar-sign-out').click());
  `);
  await pairingScreen;
  await until(window, "document.getElementById('pair-screen').style.display === 'flex'");
  assert.equal(paired, false);
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('trial-resume').hidden"), false);
  assert.equal(await visible('welcome'), true);
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('welcome-resume').hidden"), false);
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('main-app').style.display"), 'none');
  console.log('Packaged trial entry, onboarding, print approval, countdown, conversion and sign-out passed.');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
