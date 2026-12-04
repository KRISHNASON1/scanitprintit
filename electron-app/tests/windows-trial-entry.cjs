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
let trial = { endsAt: new Date(Date.now() + 259_200_000).toISOString(), convertedAt: null };
const view = () => ({ ...trial, serverTime: Date.now() });
const exampleOrders = [
  { orderNumber: '00112235', customerName: 'Walk-in order', pageCount: 3, totalAmount: 15, status: 'PAID_QUEUED' },
  { orderNumber: '00112234', customerName: 'Project notes', pageCount: 8, totalAmount: 40, status: 'PRINTED' },
  { orderNumber: '00112233', customerName: 'Document copies', pageCount: 1, totalAmount: 5, status: 'AWAITING_APPROVAL' },
].map((order, index) => ({ ...order, createdAt: new Date(Date.now() - index * 180_000).toISOString() }));

ipcMain.handle('updater:getVersion', () => require(path.join(archive, 'package.json')).version);
ipcMain.handle('auth:getState', () => ({ paired, canResumeTrial: trialStarted, diagnosticsOnly: false, storePackage }));
ipcMain.handle('auth:trial', (_, details) => {
  received.push(details);
  trialStarted = true;
  paired = true;
  return { success: true, trial: view() };
});
ipcMain.handle('auth:unpair', () => {
  paired = false;
  return { success: true };
});
ipcMain.handle('settings:get', () => ({ darkTheme: true }));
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
  assert.equal(await window.webContents.executeJavaScript(`
    document.querySelector('#trial-options button').click();
    document.getElementById('trial-form').checkValidity();
  `), false);
  assert.equal(await window.webContents.executeJavaScript(`
    document.getElementById('trial-name').value = 'Trial Copy Centre';
    document.getElementById('trial-phone').value = '9000000012';
    document.getElementById('trial-form').checkValidity();
  `), false);
  assert.equal(await window.webContents.executeJavaScript(`
    document.getElementById('trial-upi').value = 'trial@examplebank';
    document.getElementById('trial-form').checkValidity();
  `), true);
  assert.equal(await window.webContents.executeJavaScript(`
    document.getElementById('trial-payout-method').value = 'bank';
    document.getElementById('trial-payout-method').dispatchEvent(new Event('change'));
    document.getElementById('trial-form').checkValidity();
  `), false);
  assert.match(await window.webContents.executeJavaScript("document.getElementById('trial-form').textContent"), /No payment gateway or payment confirmation required/);
  await window.webContents.executeJavaScript(`
    document.getElementById('trial-account-holder').value = 'Trial Copy Centre';
    document.getElementById('trial-account-number').value = '000001234567';
    document.getElementById('trial-ifsc').value = 'TEST0123456';
    document.getElementById('trial-form').requestSubmit();
  `);
  await until(window, "document.getElementById('trial-countdown').textContent.includes('3 days left')");
  assert.deepEqual(received, [{
    shopName: 'Trial Copy Centre', phone: '9000000012',
    payout: { method: 'bank', accountHolder: 'Trial Copy Centre', accountNumber: '000001234567', ifsc: 'TEST0123456' },
  }]);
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
  await until(window, "document.getElementById('trial-countdown').textContent === 'Trial ended'");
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
  assert.equal(await window.webContents.executeJavaScript("document.getElementById('main-app').style.display"), 'none');
  console.log('Packaged trial entry, print approval, countdown, conversion and sign-out passed.');
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
