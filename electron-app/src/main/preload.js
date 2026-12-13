const { contextBridge, ipcRenderer } = require('electron');

// Expose a safe, typed API to the renderer process.
// The renderer can ONLY call these functions — it never touches Node.js directly.
contextBridge.exposeInMainWorld('api', {
  // ── Auth ──────────────────────────────────────────────────────────────────
  pair: (code) => ipcRenderer.invoke('auth:pair', code),
  startTrial: (details) => ipcRenderer.invoke('auth:trial', details),
  signIn: (details) => ipcRenderer.invoke('auth:signIn', details),
  completeOnboarding: () => ipcRenderer.invoke('onboarding:complete'),
  openTrialPlans: () => ipcRenderer.invoke('trial:plans'),
  openTerms: () => ipcRenderer.invoke('trial:terms'),
  saveCredentialsAs: () => ipcRenderer.invoke('credentials:saveAs'),
  showCredentialsFile: (filePath) => ipcRenderer.invoke('credentials:show', filePath),
  unpair: () => ipcRenderer.invoke('auth:unpair'),
  savedLogin: () => ipcRenderer.invoke('login:saved'),
  useSavedLogin: (options) => ipcRenderer.invoke('login:useSaved', options),
  listDevices: () => ipcRenderer.invoke('devices:list'),
  getPrintModes: () => ipcRenderer.invoke('devices:printModes'),
  setPrintModes: (modes) => ipcRenderer.invoke('devices:setPrintModes', modes),
  removeDevice: (id) => ipcRenderer.invoke('devices:remove', id),
  forgetLogin: () => ipcRenderer.invoke('login:forget'),
  buyPlan: (plan) => ipcRenderer.invoke('plan:buy', plan),
  checkPlanPayment: (orderId) => ipcRenderer.invoke('plan:check', orderId),
  createOwnerLogin: (password) => ipcRenderer.invoke('owner:create', password),
  getAuthState: () => ipcRenderer.invoke('auth:getState'),

  // ── Dashboard ─────────────────────────────────────────────────────────────
  getDashboard: () => ipcRenderer.invoke('dashboard:get'),
  getPayouts: (page) => ipcRenderer.invoke('payouts:get', page),
  getHistory: (filters) => ipcRenderer.invoke('history:get', filters),
  getMonthlyStats: () => ipcRenderer.invoke('stats:monthly'),

  // ── Queue Actions ─────────────────────────────────────────────────────────
  approveJob: (orderId) => ipcRenderer.invoke('queue:approve', orderId),
  retryJob: (orderId) => ipcRenderer.invoke('queue:retry', orderId),
  cancelJob: (orderId) => ipcRenderer.invoke('queue:cancel', orderId),

  // ── Settings ──────────────────────────────────────────────────────────────
  getSettings: () => ipcRenderer.invoke('settings:get'),
  getRemoteSettings: () => ipcRenderer.invoke('settings:getRemote'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  openStartupApps: () => ipcRenderer.invoke('settings:openStartupApps'),
  getPrinters: () => ipcRenderer.invoke('settings:getPrinters'),
  getPrinterHealth: (printerName) => ipcRenderer.invoke('settings:printerHealth', printerName),
  openPrinterSettings: (printerName) => ipcRenderer.invoke('settings:openPrinterSettings', printerName),
  getShopQr: () => ipcRenderer.invoke('settings:getShopQr'),
  savePosterPdf: (variant) => ipcRenderer.invoke('settings:savePosterPdf', variant),
  exportHistoryCsv: (filters) => ipcRenderer.invoke('history:exportCsv', filters),

  // ── Auto-Updater ──────────────────────────────────────────────────────────
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  getAppVersion: () => ipcRenderer.invoke('updater:getVersion'),
  getDiagnosticStatus: () => ipcRenderer.invoke('diagnostics:status'),
  printTestPage: (variant) => ipcRenderer.invoke('diagnostics:printTestPage', variant),
  getRendererReadiness: () => ipcRenderer.invoke('engine:status'),
  retryRendererCheck: () => ipcRenderer.invoke('engine:retry'),
  onRendererReadiness: (callback) => {
    const handler = (_, state) => callback(state);
    ipcRenderer.on('agent:readiness', handler);
    return () => ipcRenderer.removeListener('agent:readiness', handler);
  },
  onUpdaterStatus: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on('updater:status', handler);
    return () => ipcRenderer.removeListener('updater:status', handler);
  },
  onUpdaterProgress: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on('updater:progress', handler);
    return () => ipcRenderer.removeListener('updater:progress', handler);
  },

  // ── Real-Time Events (Agent → Renderer) ───────────────────────────────────
  onAgentEvent: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on('agent:event', handler);
    return () => ipcRenderer.removeListener('agent:event', handler);
  },
  onNewJob: (callback) => {
    const handler = (_, job) => callback(job);
    ipcRenderer.on('agent:newJob', handler);
    return () => ipcRenderer.removeListener('agent:newJob', handler);
  },
  onJobStatusChange: (callback) => {
    const handler = (_, update) => callback(update);
    ipcRenderer.on('agent:jobStatus', handler);
    return () => ipcRenderer.removeListener('agent:jobStatus', handler);
  },
  onConnectivityChange: (callback) => {
    const handler = (_, state) => callback(state);
    ipcRenderer.on('agent:connectivity', handler);
    return () => ipcRenderer.removeListener('agent:connectivity', handler);
  },
});

