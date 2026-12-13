// Run with Electron and optionally a packaged Windows app.asar. No live shop access.
const { app, BrowserWindow, ipcMain, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'sip-payouts-'));
app.setPath('userData', output);
app.disableHardwareAcceleration();
setTimeout(() => { console.error('Payout UI timed out'); app.exit(1); }, 30000);

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, callback) => callback({ cancel: true }));
  const pkg = require(path.join(root, 'package.json'));
  assert.equal(pkg.version, require('../package.json').version);
  let mode = 'pending';
  const calls = [];
  const handlers = {
    'updater:getVersion': () => pkg.version,
    'auth:getState': () => ({ paired: true, shopId: 'demo' }),
    'settings:get': () => ({}),
    'settings:getPrinters': () => ({ printers: [] }),
    'settings:printerHealth': () => ({ state: 'idle' }),
    'engine:status': () => ({ status: 'ready' }),
    'dashboard:get': () => ({ shop: { id: 'demo', name: 'Demo Print Shop', slug: 'demo' }, today: {} }),
    'stats:monthly': () => ({}),
    'diagnostics:status': () => ({ pending: 0, history: [] }),
    'payouts:get': (_, page) => {
      calls.push(page);
      if (mode === 'offline') return { error: 'Offline' };
      const sent = mode === 'sent';
      const transfer = { transferDay: '2026-12-12', throughDay: '2026-12-11', reference: page === 1 ? 'UTR-123' : '<img src=x>', amountPaise: 3702, orders: 3 };
      return { page, pageSize: 1, total: sent ? 2 : 0, day: '2026-12-12', todayPaise: 3702,
        outstandingPaise: sent ? 1234 : 4936, earlierPaise: sent ? 0 : 1234,
        inReviewPaise: sent ? 0 : 3702, sentPaise: sent ? 7404 : 0, transfers: sent ? [transfer] : [] };
    },
  };
  for (const [key, handler] of Object.entries(handlers)) ipcMain.handle(key, handler);
  const win = new BrowserWindow({ show: false, width: 1220, height: 800, webPreferences: {
    preload: path.join(root, 'src/main/preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
  } });
  const run = code => win.webContents.executeJavaScript(code);
  const click = id => run("document.getElementById('" + id + "').click()");
  const read = name => run("document.getElementById('payout-" + name + "').textContent");
  const wait = async condition => {
    for (let i = 0; i < 100; i++) {
      if (await run(condition)) return;
      await new Promise(resolve => setTimeout(resolve, 35));
    }
    throw Error('Missing UI state ' + condition);
  };
  await win.loadFile(path.join(root, 'src/renderer/index.html'));
  await wait("document.getElementById('main-app').style.display === 'flex'");
  assert.equal(calls.length, 0);
  await run(`document.querySelector('[data-page="payouts"]').click()`);
  await wait("document.getElementById('payout-message').textContent.includes('No transfers')");
  assert.equal(await read('due'), '₹49.36');
  assert.match(await read('review'), /₹37.02 under review/);
  mode = 'sent';
  await run("window.dispatchEvent(new Event('focus'))");
  await wait("document.getElementById('payout-rows').textContent.includes('UTR-123')");
  assert.equal(await read('due'), '₹12.34');
  assert.match(await read('rows'), /₹37.02.*Sent/);
  for (const width of [1220, 900]) {
    win.setSize(width, width === 900 ? 600 : 800);
    await new Promise(resolve => setTimeout(resolve, 180));
    assert.ok(await run("document.querySelector('.main').scrollWidth <= document.querySelector('.main').clientWidth"));
    assert.ok(await run("document.getElementById('sidebar-sign-out').getBoundingClientRect().bottom <= innerHeight"));
    fs.writeFileSync(path.join(output, width + '.png'), (await win.webContents.capturePage()).toPNG());
  }
  await click('payout-next');
  await wait("document.getElementById('payout-rows').textContent.includes('<img src=x>')");
  assert.equal(await run("document.querySelectorAll('#payout-rows img').length"), 0);
  mode = 'offline';
  await click('payout-refresh');
  await wait("document.getElementById('payout-message').textContent.includes('Could not load')");
  assert.equal(await read('due'), '');
  assert.equal(await read('rows'), '');
  mode = 'sent';
  await click('payout-refresh');
  await wait("document.getElementById('payout-rows').textContent.includes('UTR-123')");
  await run("navigate('dashboard')");
  assert.equal(await read('rows'), '');
  assert.deepEqual(calls, [1,1,2,2,1]);
  console.log('PASS payout history, refresh, pagination, no stale offline data, cleanup. Screenshots:', output);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
