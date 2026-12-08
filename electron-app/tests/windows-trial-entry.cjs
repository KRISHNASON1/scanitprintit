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
let trial = { endsAt: new Date(Date.now() + 86_400_000).toISOString(), convertedAt: null, printLimit: 10, printsUsed: 0 };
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
  return { success: true, trial: view(), shop, loginShopId: 'trial-copy-centr-k7m2', credentials: { shopId: 'trial-copy-centr-k7m2', savedTo: 'C:\\Users\\qa\\Downloads\\ScanItPrintIt-login-trial-copy-centr-k7m2.txt' } };
});
ipcMain.handle('credentials:saveAs', () => ({ success: true }));
ipcMain.handle('credentials:show', () => ({ success: true }));
ipcMain.handle('auth:unpair', () => {
  paired = false;
  return { success: true };
});
ipcMain.handle('settings:get', () => ({}));
ipcMain.handle('settings:save', (_, settings) => { savedPrinters.push(settings); return { success: true }; });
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
  // Password and the re-entered password must match.
  assert.equal(await valid(`
    document.getElementById('trial-password').value = 'Copy-Centre-9';
    document.getElementById('trial-password2').value = 'Copy-Centre-8';
    document.getElementById('trial-password2').dispatchEvent(new Event('input'));
  `), false);
  await window.webContents.executeJavaScript(`
    document.getElementById('trial-password2').value = 'Copy-Centre-9';
    document.getElementById('trial-password2').dispatchEvent(new Event('input'));
  `);
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('trial-payout-method').value"), 'upi');
  assert.equal(await window.webContents.executeJavaScript("[...document.getElementById('trial-payout-method').options].some(o => o.value === '')"), false);
  assert.equal(await valid("document.getElementById('trial-terms').checked = true"), true);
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
  await window.webContents.executeJavaScript(`
    document.getElementById('trial-account-number').value = '000001234567';
    document.getElementById('trial-ifsc').value = 'TEST0123456';
    document.getElementById('trial-form').requestSubmit();
  `);
  const shown = name => `!document.querySelector('.onb-view[data-view="${name}"]').hidden && document.getElementById('pair-screen').style.display === 'flex'`;
  // The new Shop ID and password are shown once, with the copy saved to Downloads.
  await until(window, shown('credentials'));
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('onb-cred-id').textContent"), 'trial-copy-centr-k7m2');
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('onb-cred-password').textContent"), 'Copy-Centre-9');
  assert.match(await window.webContents.executeJavaScript("document.getElementById('onb-cred-saved').textContent"), /Saved to your Downloads folder as ScanItPrintIt-login-trial-copy-centr-k7m2\.txt/);
  await window.webContents.executeJavaScript(`document.querySelector('.onb-view[data-view="credentials"] .onb-btn.primary').click()`);
  await until(window, shown('confirm'));
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('onb-trial-time').textContent"), '24 hours');
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('onb-trial-prints').textContent"), '10');
  assert.deepEqual(received, [{
    shopName: 'Trial Copy Centre', phone: '9000000012', password: 'Copy-Centre-9',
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
  await until(window, "/^(24h 0m|23h \\d+m)$/.test(document.getElementById('trial-countdown').textContent)");
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('trial-prints').textContent"), '10 of 10');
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
  trial = { ...trial, endsAt: new Date(Date.now() - 1000).toISOString() };
  await window.webContents.executeJavaScript('loadDashboard()');
  await until(window, "document.getElementById('trial-countdown').textContent === 'Ended'");
  trial = { ...trial, convertedAt: new Date().toISOString() };
  await window.webContents.executeJavaScript('loadDashboard()');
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
