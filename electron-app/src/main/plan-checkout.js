/**
 * plan-checkout.js — The payment window for buying a plan in the app.
 *
 * It shows the website's /pay/plan page, which opens Cashfree. The window has no preload and no
 * Node access. The app never trusts what the page says: it asks the server (checkStatus) every few
 * seconds and once more when the window closes, and the server confirms with Cashfree.
 */

const { BrowserWindow } = require('electron');

const POLL_MS = 4000;

function openPlanCheckout({ parent, url, donePath, checkStatus, pollMs = POLL_MS, BrowserWindowImpl = BrowserWindow }) {
  return new Promise(resolve => {
    const win = new BrowserWindowImpl({
      parent, modal: Boolean(parent), width: 480, height: 740, minWidth: 380, minHeight: 560,
      title: 'Pay for your plan', autoHideMenuBar: true, show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    let settled = false;
    let timer = null;
    let checking = null;
    let returned = false; // Cashfree sent the owner back to the "done" page.

    const settle = result => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      if (!win.isDestroyed()) win.close();
      resolve(result);
    };
    const check = () => {
      checking ??= Promise.resolve()
        .then(checkStatus)
        .then(status => { if (status?.status === 'PAID') settle({ paid: true, ...status }); return status; })
        .catch(() => null)
        .finally(() => { checking = null; });
      return checking;
    };
    const isDone = target => {
      try { return new URL(target).pathname === donePath; } catch { return false; }
    };

    // Card and net-banking pages live on many bank sites, so any https page may load in this
    // window; nothing else (file:, custom schemes, popups) can.
    win.webContents.setWindowOpenHandler(({ url: target }) => {
      if (/^https:\/\//i.test(target)) void win.loadURL(target);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, target) => {
      if (!/^https:\/\//i.test(target)) event.preventDefault();
    });
    win.webContents.on('did-navigate', (_, target) => {
      if (isDone(target)) { returned = true; void check(); }
    });
    win.once('ready-to-show', () => win.show());
    win.on('closed', async () => {
      if (settled) return;
      clearInterval(timer);
      const status = await check();
      if (settled) return;
      settled = true;
      // Closed after paying but before the server heard from Cashfree: not a cancellation.
      resolve(returned ? { pending: true } : { cancelled: true, status });
    });

    timer = setInterval(() => { void check(); }, pollMs);
    win.loadURL(url).catch(() => {
      if (!settled) settle({ error: 'The payment page could not load. Check your internet connection and try again.' });
    });
  });
}

module.exports = { openPlanCheckout };
