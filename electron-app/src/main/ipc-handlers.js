/**
 * ipc-handlers.js — Registers all IPC handlers for the renderer.
 * The renderer calls window.api.xxx() → preload → ipcMain here.
 */

const { app, shell, dialog, nativeTheme, safeStorage } = require('electron');
const path = require('path');
const fs   = require('fs');
const os   = require('os');
const { execFile } = require('node:child_process');
const agent = require('./agent');
const { getDiagnostics } = require('./diagnostics');
const { getPrinterSnapshot } = require('./windows-printer');
const { describePrinter } = require('./printer-health');
const QRCode = require('qrcode');
const { credentialsFileName, credentialsText, saveCredentialsFile } = require('./credentials-file');
const { createSavedLogin } = require('./saved-login');
const { openPlanCheckout } = require('./plan-checkout');

const shopUrlFor = slug => `https://www.scanitprintit.in/s/${encodeURIComponent(slug)}`;

module.exports = {
  register(ipcMain, store, mainWindow, { storePackage = false } = {}) {
    // ── Auth ─────────────────────────────────────────────────────────────────
    ipcMain.handle('auth:pair', async (_, code) => {
      const result = await agent.pair(code);
      return result;
    });
    // A new trial's Shop ID and password, kept in memory only until onboarding finishes.
    let trialLogin = null;
    // The owner's login, encrypted on this PC so a plan can be bought after signing out.
    const savedLogin = createSavedLogin(store, safeStorage);
    const downloadsDir = () => { try { return app.getPath('downloads'); } catch { return path.join(os.homedir(), 'Downloads'); } };
    ipcMain.handle('auth:trial', async (_, details) => {
      const result = await agent.startTrial(details);
      const password = typeof details?.password === 'string' ? details.password : '';
      if (!result.success || !result.loginShopId || !password || details?.resume) return result;
      trialLogin = { shopName: result.shop?.name || '', shopId: result.loginShopId, password };
      savedLogin.save(trialLogin);
      // Save a copy to Downloads straight away so the owner cannot lose it. A failed save never fails the trial.
      try {
        const savedTo = await saveCredentialsFile(downloadsDir(), trialLogin);
        return { ...result, credentials: { shopId: trialLogin.shopId, savedTo } };
      } catch {
        return { ...result, credentials: { shopId: trialLogin.shopId, savedTo: null } };
      }
    });
    // After paying, a trial owner chooses a password; the server creates their Shop ID.
    ipcMain.handle('owner:create', async (_, password) => {
      const result = await agent.createOwnerLogin(password);
      if (!result.success) return result;
      trialLogin = { shopName: result.shopName, shopId: result.loginShopId, password };
      savedLogin.save(trialLogin);
      // Save a copy to Downloads straight away so the owner cannot lose it. A failed save never fails the step.
      let savedTo = null;
      try { savedTo = await saveCredentialsFile(downloadsDir(), trialLogin); } catch {}
      return { success: true, credentials: { shopId: trialLogin.shopId, savedTo } };
    });
    ipcMain.handle('credentials:saveAs', async () => {
      const login = trialLogin || savedLogin.read();
      if (!login) return { success: false, error: 'Your login is no longer on this screen. Use the file saved in Downloads.' };
      try {
        const { filePath } = await dialog.showSaveDialog(mainWindow, {
          defaultPath: path.join(downloadsDir(), credentialsFileName(login.shopId)),
          filters: [{ name: 'Text file', extensions: ['txt'] }],
        });
        if (!filePath) return { success: false, cancelled: true };
        await fs.promises.writeFile(filePath, credentialsText(login), 'utf8');
        shell.showItemInFolder(filePath);
        return { success: true, filePath };
      } catch {
        return { success: false, error: 'Could not save the login file. Try another folder.' };
      }
    });
    ipcMain.handle('credentials:show', (_, filePath) => {
      // Only reveal a file this app saved into Downloads.
      if (typeof filePath !== 'string' || path.dirname(filePath) !== downloadsDir() || !path.basename(filePath).startsWith('ScanItPrintIt-login-')) return { success: false };
      shell.showItemInFolder(filePath);
      return { success: true };
    });
    ipcMain.handle('auth:signIn', async (_, details) => {
      const result = await agent.signIn(details);
      if (result.success) {
        savedLogin.save({ shopId: String(details?.shopId || '').trim(), shopName: result.shop?.name, password: details?.password });
      }
      return result;
    });
    // The saved login: the renderer sees the Shop ID only, except on the screen after a payment.
    ipcMain.handle('login:saved', () => savedLogin.peek());
    ipcMain.handle('login:useSaved', async (_, options) => {
      const login = savedLogin.read();
      if (!login) return { success: false, error: 'The saved login could not be read on this PC. Enter your Shop ID and password.' };
      return agent.signIn({ ...login, replaceDeviceId: options?.replaceDeviceId });
    });
    // PCs signed in with this Shop ID (up to three), and which orders this PC prints.
    ipcMain.handle('devices:list', () => agent.listDevices());
    ipcMain.handle('devices:printModes', () => agent.getPrintModes());
    ipcMain.handle('devices:setPrintModes', (_, modes) => agent.setPrintModes(modes));
    ipcMain.handle('devices:remove', (_, id) => agent.removeDevice(id));
    ipcMain.handle('login:forget', () => { savedLogin.forget(); return { success: true }; });

    // ── Plans ─────────────────────────────────────────────────────────────────
    // Buys a plan for the shop this PC is signed in to, or for the saved login (signing in first).
    let planPayment = null;
    ipcMain.handle('plan:buy', async (_, plan) => {
      if (!['MONTHLY', 'ANNUAL', 'LIFETIME'].includes(plan)) return { success: false, error: 'Choose a listed plan.' };
      if (planPayment) return { success: false, error: 'The payment window is already open.' };
      planPayment = (async () => {
        let signedIn = false;
        if (!store.get('token')) {
          const login = savedLogin.read();
          if (!login) return { success: false, needsLogin: true };
          const result = await agent.signIn(login);
          if (!result.success) return { success: false, needsLogin: true, error: result.error };
          signedIn = true;
        }
        const checkout = await agent.startPlanCheckout(plan);
        if (!checkout.success) return { ...checkout, signedIn };
        const checkStatus = () => agent.planPaymentStatus(checkout.orderId);
        const outcome = checkout.paid
          ? { paid: true, ...(await checkStatus().catch(() => ({}))) }
          : await openPlanCheckout({
            parent: mainWindow,
            url: `${agent.webBase()}/pay/plan#${new URLSearchParams({ session: checkout.paymentSessionId, env: checkout.environment || 'SANDBOX' })}`,
            donePath: '/pay/plan/done',
            checkStatus,
          });
        if (outcome.paid) {
          const login = trialLogin || savedLogin.read();
          return {
            success: true, signedIn, plan: outcome.plan || plan, nextDueAt: outcome.nextDueAt || null,
            // A trial shop has no Shop ID yet: the owner creates a password next.
            needsPassword: outcome.hasOwnerLogin === false,
            login: login ? { shopId: login.shopId, shopName: login.shopName, password: login.password } : null,
          };
        }
        if (outcome.pending) return { success: false, pending: true, signedIn, orderId: checkout.orderId };
        if (outcome.cancelled) return { success: false, cancelled: true, signedIn };
        return { success: false, signedIn, error: outcome.error || 'The payment did not finish. Please try again.' };
      })();
      try { return await planPayment; }
      catch { return { success: false, error: 'Could not finish the payment. If money left your account, message us on WhatsApp.' }; }
      finally { planPayment = null; }
    });
    ipcMain.handle('plan:check', async (_, orderId) => {
      try { return await agent.planPaymentStatus(String(orderId || '')); }
      catch (error) { return { status: 'UNKNOWN', error: error.message }; }
    });
    ipcMain.handle('onboarding:complete', () => { trialLogin = null; store.set('onboardingDone', true); return { success: true }; });
    ipcMain.handle('trial:plans', () => shell.openExternal('https://www.scanitprintit.in/pricing'));
    ipcMain.handle('trial:terms', () => shell.openExternal('https://www.scanitprintit.in/terms'));

    ipcMain.handle('auth:unpair', () => agent.signOut());

    ipcMain.handle('auth:getState', () => {
      // Installs that were already paired before onboarding existed skip it.
      if (store.get('token') && store.get('onboardingDone') === undefined) store.set('onboardingDone', true);
      return {
        paired: !!store.get('token'),
        onboardingPending: !!store.get('token') && store.get('onboardingDone') === false,
        canResumeTrial: !!store.get('trialActivationKey'),
        savedLogin: savedLogin.peek(),
        diagnosticsOnly: agent.isDiagnosticsOnly(),
        testBuild: agent.isTestBuild?.() === true,
        storePackage,
        shopName: store.get('shopName'),
        shopSlug: store.get('shopSlug'),
        shopId:   store.get('shopId'),
      };
    });

    // ── Dashboard ─────────────────────────────────────────────────────────────
    ipcMain.handle('dashboard:get', async () => {
      const token = store.get('token');
      try {
        const data = await agent.getDashboard();
        // Cache for offline use
        if (token && store.get('token') === token && data.success !== false) {
          store.set('dashboardCache', { data, cachedAt: Date.now() });
          // Also persist shop info
          if (data.shop) {
            store.set('shopName', data.shop.name);
            store.set('shopSlug', data.shop.slug);
            store.set('shopId',   data.shop.id);
          }
        }
        return data;
      } catch (err) {
        // Return cached data on failure
        const cache = token && store.get('token') === token && store.get('dashboardCache');
        if (cache) {
          return { ...cache.data, _cached: true, _cachedAt: cache.cachedAt };
        }
        throw err;
      }
    });

    // ── History ───────────────────────────────────────────────────────────────
    // Never persist transfer references or serve a cached financial balance.
    ipcMain.handle('payouts:get', (_, page) => agent.getPayouts(page));

    ipcMain.handle('history:get', async (_, filters) => {
      const token = store.get('token');
      try {
        const data = await agent.getHistory(filters);
        if (data.error) return data;
        if (token && store.get('token') === token) store.set('historyCache', { data, filters: filters || {}, cachedAt: Date.now() });
        return data;
      } catch {
        const cache = token && store.get('token') === token && store.get('historyCache');
        if (cache?.filters && ['from', 'to', 'mode', 'status', 'page'].every(key => (cache.filters[key] || '') === (filters?.[key] || ''))) {
          return { ...cache.data, _cached: true, _cachedAt: cache.cachedAt };
        }
        throw new Error('Offline. No saved history for these filters.');
      }
    });

    ipcMain.handle('stats:monthly', async () => {
      try {
        return await agent.getMonthlyStats();
      } catch {
        return store.get('monthlyStatsCache') || { error: 'Offline' };
      }
    });

    // ── Queue Actions ─────────────────────────────────────────────────────────
    ipcMain.handle('queue:approve', async (_, orderId) => {
      try { return await agent.approveJob(orderId); }
      catch (error) { return { success: false, error: error.message }; }
    });
    ipcMain.handle('queue:retry', async (_, orderId) => {
      try { return await agent.retryJob(orderId); }
      catch (error) { return { success: false, error: error.message }; }
    });

    ipcMain.handle('queue:cancel', async (_, orderId) => {
      try { return await agent.cancelJob(orderId); }
      catch (error) { return { success: false, error: error.message }; }
    });

    ipcMain.handle('diagnostics:status', () => getDiagnostics()?.status() || { pending: 0, lastSyncedAt: null, history: [] });
    ipcMain.handle('diagnostics:printTestPage', (_, variant) => agent.printTestPage(variant === 'color' ? 'color' : 'bw'));
    ipcMain.handle('engine:status', () => agent.getRendererReadiness());

    // ── Settings ──────────────────────────────────────────────────────────────
    ipcMain.handle('settings:get', () => {
      return {
        selectedPrinter:    store.get('selectedPrinter', null),
        colorPrinter:       store.get('colorPrinter', null),
        soundEnabled:       store.get('soundEnabled', false),
        printerHealthEnabled: store.get('printerHealthEnabled', true),
        darkTheme:          store.get('darkTheme', false),
        autoLaunch:         !storePackage && !agent.isDiagnosticsOnly() && store.get('autoLaunch', true),
      };
    });

    ipcMain.handle('settings:getRemote', async () => {
      try {
        return await agent.getSettings();
      } catch (err) {
        return { success: false, error: err.message };
      }
    });

    ipcMain.handle('settings:save', async (_, settings) => {
      const switches = ['soundEnabled', 'printerHealthEnabled', 'darkTheme', 'autoLaunch'];
      const printers = ['selectedPrinter', 'colorPrinter'];
      const allowed = [...switches, ...printers, 'remote'];
      if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
          !Object.keys(settings).length || Object.keys(settings).some(key => !allowed.includes(key))) {
        return { success: false, error: 'Choose a valid setting to save.' };
      }
      if (switches.some(key => key in settings && typeof settings[key] !== 'boolean')) {
        return { success: false, error: 'Switches must be on or off.' };
      }
      for (const key of printers) {
        const name = settings[key];
        if (key in settings && name !== null && name !== '' &&
            (typeof name !== 'string' || !name.trim() || /\p{Cc}/u.test(name))) {
          return { success: false, error: 'Choose a printer from the list.' };
        }
      }
      const changedPrinters = printers.map(key => settings[key] !== store.get(key) && settings[key]).filter(Boolean);
      if (changedPrinters.length && os.platform() === 'win32') {
        try {
          const installed = await mainWindow.webContents.getPrintersAsync();
          if (changedPrinters.some(name => !installed.some(printer => printer.name === name))) {
            return { success: false, error: 'That printer is no longer installed. Refresh the printer list.' };
          }
        } catch { return { success: false, error: 'Could not read the printer list. Try again.' }; }
      }
      let result = { success: true };
      if ('remote' in settings) {
        if (!settings.remote || typeof settings.remote !== 'object' || Array.isArray(settings.remote)) {
          return { success: false, error: 'Choose valid shop settings.' };
        }
        result = await agent.saveSettings(settings.remote);
        if (!result.success) return result;
      }
      if ('selectedPrinter' in settings) store.set('selectedPrinter', settings.selectedPrinter);
      if ('colorPrinter' in settings) {
        if (settings.colorPrinter) store.set('colorPrinter', settings.colorPrinter);
        else store.delete('colorPrinter');
      }
      if ('soundEnabled' in settings)    store.set('soundEnabled', settings.soundEnabled);
      if ('printerHealthEnabled' in settings) store.set('printerHealthEnabled', settings.printerHealthEnabled);
      if ('darkTheme' in settings) {
        store.set('darkTheme', settings.darkTheme === true);
        if (nativeTheme) nativeTheme.themeSource = settings.darkTheme === true ? 'dark' : 'light';
      }
      if ('autoLaunch' in settings && !storePackage && !agent.isDiagnosticsOnly()) {
        const { app } = require('electron');
        app.setLoginItemSettings({ openAtLogin: settings.autoLaunch });
        store.set('autoLaunch', settings.autoLaunch);
      }

      return result;
    });

    ipcMain.handle('settings:openStartupApps', () => {
      if (storePackage) return shell.openExternal('ms-settings:startupapps');
    });

    // Each status check starts PowerShell: callers asking about the same printer while a check
    // is running (sidebar monitor, printer popup, repeated clicks) share it instead of piling up.
    const printerChecks = new Map();
    const checkPrinter = name => {
      const key = name || '';
      if (!printerChecks.has(key)) {
        printerChecks.set(key, getPrinterSnapshot(name).finally(() => printerChecks.delete(key)));
      }
      return printerChecks.get(key);
    };
    ipcMain.handle('settings:printerHealth', async (_, printerName) => {
      const selected = typeof printerName === 'string' && printerName ? printerName : store.get('selectedPrinter', null);
      if (!store.get('printerHealthEnabled', true)) return {
        state: 'disabled', label: 'Printer monitoring off', printer: selected, checkedAt: new Date().toISOString(),
      };
      return describePrinter(await checkPrinter(selected), selected);
    });

    ipcMain.handle('settings:getPrinters', async () => {
      try {
        if (os.platform() === 'win32') {
          const printers = await mainWindow.webContents.getPrintersAsync();
          return { success: true, printers: printers.map(p => p.name), defaultPrinter: printers.find(p => p.isDefault)?.name || null };
        }
        return { success: true, printers: [] };
      } catch (error) {
        return { success: false, printers: [], error: error.message };
      }
    });

    // Opens the Windows printing preferences for an installed printer, once per printer at a time.
    const openPrinterDialogs = new Set();
    ipcMain.handle('settings:openPrinterSettings', async (_, printerName) => {
      if (os.platform() !== 'win32') return { success: false, error: 'Printer settings open on Windows only.' };
      try {
        const printers = await mainWindow.webContents.getPrintersAsync();
        // Only names Windows reported are passed on, never arbitrary text.
        if (typeof printerName !== 'string' || !printers.some(printer => printer.name === printerName)) {
          await shell.openExternal('ms-settings:printers');
          return { success: true, fallback: true };
        }
        if (openPrinterDialogs.has(printerName)) return { success: true, alreadyOpen: true };
        openPrinterDialogs.add(printerName);
        try {
          await new Promise((resolve, reject) => execFile('rundll32.exe', ['printui.dll,PrintUIEntry', '/e', '/n', printerName],
            { windowsHide: false }, error => (error ? reject(error) : resolve())));
        } finally {
          openPrinterDialogs.delete(printerName);
        }
        return { success: true };
      } catch {
        return { success: false, error: 'Could not open the Windows printer settings.' };
      }
    });

    // Bare shop QR (generated locally) for the onboarding "Ready" step.
    ipcMain.handle('settings:getShopQr', async () => {
      const slug = store.get('shopSlug');
      if (!slug) return { success: false, error: 'Shop link not loaded yet.' };
      const dataUrl = await QRCode.toDataURL(shopUrlFor(slug), { margin: 1, scale: 10, errorCorrectionLevel: 'M' });
      return { success: true, dataUrl, url: shopUrlFor(slug) };
    });

    // Saves the A4 counter poster (B&W or colour template) as a PDF.
    ipcMain.handle('settings:savePosterPdf', async (_, variant) => {
      const kind = variant === 'color' ? 'color' : 'bw';
      const slug = store.get('shopSlug');
      if (!slug) return { success: false, error: 'Connect your shop first.' };
      try {
        const { renderPosterPdf } = require('./poster');
        const pdf = await renderPosterPdf({ shopName: store.get('shopName') || 'Your Shop', shopUrl: shopUrlFor(slug), variant: kind });
        const { filePath } = await dialog.showSaveDialog(mainWindow, {
          defaultPath: path.join(os.homedir(), 'Desktop', `scanitprintit-qr-poster-${kind === 'color' ? 'colour' : 'bw'}.pdf`),
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        });
        if (!filePath) return { success: false, cancelled: true };
        await fs.promises.writeFile(filePath, pdf);
        shell.showItemInFolder(filePath);
        return { success: true };
      } catch (error) {
        return { success: false, error: `Could not save the poster: ${error.message}` };
      }
    });

    // ── CSV Export ────────────────────────────────────────────────────────────
    ipcMain.handle('history:exportCsv', async (_, filters) => {
      const historyData = await agent.getHistory(filters);
      if (historyData.error) return { success: false, error: historyData.error };
      const orders = historyData.orders || [];

      const rows = [
        ['Order ID', 'Date', 'Pages', 'Mode', 'Copies', 'Amount (INR)', 'Status'],
        ...orders.map(o => [
          o.orderNumber,
          new Date(o.createdAt).toLocaleDateString('en-IN'),
          o.pageCount,
          o.settings?.mode || 'BW',
          o.settings?.copies || 1,
          o.totalAmount.toFixed(2),
          o.status,
        ])
      ];

      const csvCell = value => {
        const text = String(value ?? '');
        const safe = typeof value === 'string' && /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
        return '"' + safe.replace(/"/g, '""') + '"';
      };
      const csv = rows.map(row => row.map(csvCell).join(',')).join('\n');
      const { filePath } = await dialog.showSaveDialog(mainWindow, {
        defaultPath: path.join(os.homedir(), 'Desktop', `scanitprintit-orders-${Date.now()}.csv`),
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      });
      if (filePath) {
        fs.writeFileSync(filePath, csv, 'utf8');
        shell.showItemInFolder(filePath);
        return { success: true };
      }
      return { success: false, error: 'Cancelled' };
    });
  }
};
