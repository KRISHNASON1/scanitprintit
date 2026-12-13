/**
 * agent.js — Electron Main Process Print Agent
 *
 * Ported from the standalone agent/index.js.
 * Adapted for Electron: no readline, no process.exit.
 * Communicates with the renderer via the emit() callback passed from main.
 */

const os   = require('os');
const fs   = require('fs');
const path = require('path');
const https = require('https');
const http  = require('http');
const crypto = require('crypto');
const { printDocument } = require('./native-print');
const { recordDiagnostic, getDiagnostics } = require('./diagnostics');

const API_BASE = process.env.SCANITPRINTIT_API || 'https://www.scanitprintit.in/api';
const CHECK_INTERVAL_MS = 30_000;
const VERSION  = require('../../package.json').version;
// Test installers are built with -c.extraMetadata.testBuild=true; release builds never set it.
// Running from source (`electron .`) counts as a test build too, so the trial flow can be repeated.
const TEST_BUILD = require('../../package.json').testBuild === true || process.defaultApp === true || process.env.SCANITPRINTIT_TEST_TRIALS === '1';

// Shops can set a separate colour printer. Black & white (and anything without
// a colour printer configured) uses the main printer, `selectedPrinter`.
function printerFor(mode) {
  const colorPrinter = store?.get('colorPrinter');
  return mode === 'COLOR' && colorPrinter ? colorPrinter : store?.get('selectedPrinter');
}

// Up to three PCs can share one Shop ID. Each install keeps a random id for life (it survives
// signing out), so signing in again on this PC reuses its slot instead of taking another.
function device() {
  let deviceId = store?.get('deviceId');
  if (typeof deviceId !== 'string' || !/^[a-f0-9-]{16,64}$/.test(deviceId)) {
    deviceId = crypto.randomUUID();
    store?.set('deviceId', deviceId);
  }
  return { deviceId, deviceName: os.hostname().slice(0, 60) };
}

// Which orders this PC picks up: 'BW', 'COLOR', or both (the default).
function printModes() {
  const saved = store?.get('printModes');
  const modes = ['BW', 'COLOR'].filter(mode => Array.isArray(saved) && saved.includes(mode));
  return modes.length ? modes : ['BW', 'COLOR'];
}

let store    = null;
let emit     = null;
let signInPending = false;
let pollTimer = null;
let queuedPoll = null;
let checkingConnectivity = false;
let isPolling = false;
let isPrinting = false; // Block disconnect while printing
let running = false;
let activeJob = null;
let diagnosticsOnly = false;
let rendererReadiness = { status: 'checking', error: null };

function rejectPairing() {
  store?.delete('token');
  emit?.('agent:event', { type: 'unpaired', message: 'This PC was signed out of the shop, possibly from another PC. Log in again to keep receiving orders.' });
}

function clearShopState() {
  for (const key of ['dashboardCache', 'historyCache', 'monthlyStatsCache', 'shopId', 'shopName', 'shopSlug', 'activePrintAttempt']) store?.delete(key);
  store?.set('printedJobs', []);
  store?.set('pendingStatuses', {});
  getDiagnostics()?.reset();
}

// ─── API Helpers ─────────────────────────────────────────────────────────────
function apiFetch(endpoint, method = 'GET', body = null) {
  const token   = store?.get('token');
  const url     = new URL(API_BASE + endpoint);
  const isHttps = url.protocol === 'https:';
  const client  = isHttps ? https : http;
  const payload = body ? JSON.stringify(body) : null;

  const options = {
    hostname: url.hostname,
    port:     url.port || (isHttps ? 443 : 80),
    path:     url.pathname + url.search,
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
    },
  };

  return new Promise((resolve, reject) => {
    let req;
    const timer = setTimeout(() => { req?.destroy(); reject(new Error('Request timeout')); }, 10000);
    try { req = client.request(options, (res) => {
      let raw = '';
      res.on('data', (chunk) => (raw += chunk));
      res.on('error', error => { clearTimeout(timer); reject(error); });
      res.on('aborted', () => { clearTimeout(timer); reject(new Error('API response was interrupted.')); });
      res.on('end', () => {
        clearTimeout(timer);
        try {
          const data = JSON.parse(raw);
          resolve({ status: res.statusCode, json: () => data });
        } catch {
          resolve({ status: res.statusCode, json: () => ({}) });
        }
      });
    }); } catch (error) { clearTimeout(timer); reject(error); return; }
    req.on('error', error => { clearTimeout(timer); reject(error); });
    if (payload) req.write(payload);
    req.end();
  });
}

async function devicesRequest(endpoint, method, body = null) {
  if (!store?.get('token')) return { success: false, error: 'Log in to your shop first.' };
  try {
    const res = await apiFetch(endpoint, method, body);
    const data = res.json();
    if (res.status === 401) { rejectPairing(); return { success: false, error: 'This PC is no longer signed in.' }; }
    if (res.status !== 200 || !data.success) return { success: false, error: data.error || 'Could not reach ScanItPrintIt. Try again.' };
    return { success: true, devices: data.devices || [], maxDevices: data.maxDevices || 3 };
  } catch {
    return { success: false, error: 'Could not reach ScanItPrintIt. Check your connection and try again.' };
  }
}

async function updateJobStatus(orderId, status) {
  const res = await apiFetch(`/agent/jobs/${orderId}/status`, 'POST', { status });
  const data = res.json();
  if (res.status < 200 || res.status >= 300 || !data.success) {
    const error = new Error(data.error || `Status update failed (HTTP ${res.status}).`);
    error.statusCode = res.status;
    throw error;
  }
}

// Persist final updates before sending: if the network fails after Windows
// accepts a job, the next poll (or restart) syncs its result without reprinting.
async function syncPendingStatuses() {
  const pending = store?.get('pendingStatuses', {}) || {};
  for (const [orderId, update] of Object.entries(pending)) {
    try {
      await updateJobStatus(orderId, update.status);
      delete pending[orderId];
      store?.set('pendingStatuses', pending);
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 409) {
        // Final answer: the order moved on, or another PC of this shop owns it. Retrying cannot help.
        recordDiagnostic({ level: 'warn', stage: 'status-sync', code: 'STATUS_SYNC_REJECTED', orderId, message: error.message, data: { status: update.status, httpStatus: error.statusCode } });
        delete pending[orderId];
        store?.set('pendingStatuses', pending);
        continue;
      }
      emit('agent:event', { type: 'warn', message: `Order ${update.orderNumber}: status sync pending. ${error.message}` });
      if (update.lastError !== error.message) {
        recordDiagnostic({ level: 'warn', stage: 'status-sync', code: 'STATUS_SYNC_PENDING', orderId, message: error.message, data: { status: update.status, httpStatus: error.statusCode } });
        update.lastError = error.message;
        store?.set('pendingStatuses', pending);
      }
    }
  }
}

async function finishJob(job, status) {
  const pending = store?.get('pendingStatuses', {}) || {};
  pending[job.id] = { status, orderNumber: job.orderNumber };
  store?.set('pendingStatuses', pending);
  await syncPendingStatuses();
  emit('agent:jobStatus', { orderId: job.id, status, orderNumber: job.orderNumber });
}

function downloadFile(url, destPath, maxRedirects = 5) {
  return new Promise((resolve, reject) => {
    const maxBytes = 100_000_000;
    let activeRequest;
    let stream;
    let settled = false;
    let bytes = 0;
    let contentType;
    let idleTimer;
    // Large uploads can take several minutes on a working connection. The
    // short timer measures a lack of progress, separately from the hard limit.
    const deadline = setTimeout(() => finish(new Error('Document download exceeded 10 minutes.')), 10 * 60_000);
    const resetIdleTimer = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => finish(new Error('Document download stalled for 30 seconds.')), 30_000);
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(idleTimer);
      clearTimeout(deadline);
      if (error) {
        activeRequest?.destroy();
        stream?.destroy();
        fs.unlink(destPath, () => {});
        reject(error);
      } else resolve({ bytes, contentType });
    };
    const request = (currentUrl, redirectsLeft) => {
      try {
        const parsed = new URL(currentUrl);
        if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Unsupported document URL.');
        const client = parsed.protocol === 'https:' ? https : http;
        resetIdleTimer();
        activeRequest = client.get(parsed, (res) => {
          if (settled) { res.resume(); return; }
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
            res.resume();
            if (!redirectsLeft) return finish(new Error('Too many document redirects.'));
            try { request(new URL(res.headers.location, parsed).href, redirectsLeft - 1); }
            catch (error) { finish(error); }
            return;
          }
          if (res.statusCode !== 200) {
            res.resume();
            return finish(new Error(`Download failed: HTTP ${res.statusCode}`));
          }
          const contentLength = Number(res.headers?.['content-length']);
          if (contentLength > maxBytes) {
            res.resume();
            return finish(new Error('Document exceeds the 100 MB download limit.'));
          }
          resetIdleTimer();
          stream = fs.createWriteStream(destPath);
          contentType = res.headers?.['content-type'] || null;
          res.on('data', chunk => {
            bytes += chunk.length;
            if (bytes > maxBytes) {
              finish(new Error('Document exceeds the 100 MB download limit.'));
            } else resetIdleTimer();
          });
          res.on('error', finish);
          res.on('aborted', () => finish(new Error('Document download was interrupted.')));
          stream.on('error', finish);
          stream.on('finish', () => stream.close(error => {
            if (error) return finish(error);
            if (!bytes || (Number.isFinite(contentLength) && contentLength !== bytes)) {
              return finish(new Error('Document download was incomplete.'));
            }
            finish();
          }));
          res.pipe(stream);
        });
        activeRequest.on('error', finish);
      } catch (error) { finish(error); }
    };
    request(url, maxRedirects);
  });
}

// ─── Connectivity check ───────────────────────────────────────────────────────
async function checkConnectivity() {
  if (checkingConnectivity) return;
  checkingConnectivity = true;
  try {
    const res = await apiFetch('/agent/ping').catch(() => null);
    const online = res?.status === 200 && res.json().ok === true;
    emit('agent:connectivity', { online, apiReachable: online });
    return online;
  } catch {
    emit('agent:connectivity', { online: false, apiReachable: false });
    return false;
  } finally {
    checkingConnectivity = false;
  }
}

// ─── Print a single job ───────────────────────────────────────────────────────
async function processJob(job) {
  isPrinting = true;
  let claimed = false;
  let stage = 'server-claim';
  const attemptId = crypto.randomUUID();
  const startedAt = Date.now();
  let currentFileId;
  const diagnostic = (code, message, data = {}, level = 'info') => recordDiagnostic({
    code, message, level, stage, orderId: job.id, attemptId, fileId: currentFileId,
    data: { ...data, elapsedMs: Date.now() - startedAt },
  });
  try {
    diagnostic('ATTEMPT_STARTED', 'Starting print attempt', { fileCount: job.files?.length || 0, settings: job.settings, selectedPrinter: printerFor(job.settings?.mode) });
    // A 409 (already claimed) or rejected token must never result in a print.
    await updateJobStatus(job.id, 'PRINTING');
    claimed = true;
    store?.set('activePrintAttempt', { orderId: job.id, orderNumber: job.orderNumber, attemptId, startedAt: new Date().toISOString(), stage: 'claimed' });
    diagnostic('ORDER_CLAIMED', 'Server accepted the print claim');
    emit('agent:jobStatus', { orderId: job.id, status: 'PRINTING', orderNumber: job.orderNumber });
    stage = 'document-validation';
    if (!job.files?.length) throw new Error('This order has no documents to print.');

    const simMode = job.simulationEnabled === true;
    for (const file of job.files) {
      currentFileId = file.id;
      stage = 'document-download';
      let downloadUrl = file.convertedPdfUrl || file.cloudinaryUrl;
      if (file.refreshDownload && file.status !== 'EXPIRED') {
        const fresh = await apiFetch(`/agent/jobs/${encodeURIComponent(job.id)}/files/${encodeURIComponent(file.id)}`);
        const result = fresh.json();
        if (fresh.status !== 200 || typeof result.url !== 'string') {
          throw new Error(result.error || 'Could not get a fresh document download.');
        }
        downloadUrl = result.url;
      }
      if (!downloadUrl || file.status === 'EXPIRED') throw new Error('The document is no longer available. Its upload has expired; retrying cannot restore it.');
      const tempPath = path.join(os.tmpdir(), `sip_${crypto.randomUUID()}.pdf`);
      try {
        diagnostic('DOWNLOAD_STARTED', 'Downloading document');
        const download = await downloadFile(downloadUrl, tempPath);
        diagnostic('DOWNLOAD_COMPLETE', 'Document downloaded', download);
        if (simMode) {
          const simDir = path.join(os.homedir(), 'Desktop', 'scanitprintit-simulated-output');
          fs.mkdirSync(simDir, { recursive: true });
          const safeName = file.originalName.replace(/[^a-zA-Z0-9.-]/g, '_');
          fs.copyFileSync(tempPath, path.join(simDir, `sip_${job.orderNumber}_${safeName}.pdf`));
          const manifest = {
            orderId: job.id, orderNumber: job.orderNumber, fileName: file.originalName,
            pdfUrl: downloadUrl, pageCount: job.pageCount,
            selectedPrinter: 'ScanItPrintIt Simulator',
            copies: job.settings?.copies || 1, mode: job.settings?.mode || 'BW',
            sides: job.settings?.sides || 'SINGLE', paperSize: 'A4',
            timestamp: new Date().toISOString(), result: 'success',
          };
          fs.writeFileSync(path.join(simDir, `sip_${job.orderNumber}_${safeName}_manifest.json`), JSON.stringify(manifest, null, 2));
        } else {
          if (os.platform() !== 'win32') throw new Error('Physical printing requires Windows. Enable simulation on a test shop for development.');
          await printDocument(tempPath, job.settings, printerFor(job.settings?.mode), (message, detail = {}) => {
            stage = detail.stage || 'document-print';
            diagnostic(detail.code || 'PRINT_PROGRESS', message, detail, detail.level || 'info');
            if (['PRINT_SUBMIT', 'PRINT_ACCEPTED'].includes(detail.code)) {
              store?.set('activePrintAttempt', { orderId: job.id, orderNumber: job.orderNumber, attemptId, stage, fileId: currentFileId });
            }
            emit('agent:event', { type: 'info', message });
          });
          emit('agent:event', { type: 'info', message: `Document submitted to Windows: ${file.originalName}` });
        }
      } finally {
        // CAPT drivers may still have file handles after accepting the job.
        const cleanup = setTimeout(() => fs.unlink(tempPath, () => {}), 60000);
        cleanup.unref?.();
      }
    }

    const finalStatus = simMode ? 'SIMULATED_PRINTED' : 'PRINTED';
    const printedJobs = store?.get('printedJobs', []) || [];
    store?.set('printedJobs', [...printedJobs, job.id].slice(-50));
    stage = 'status-sync';
    await finishJob(job, finalStatus);
    store?.delete('activePrintAttempt');
    diagnostic('ATTEMPT_COMPLETED', 'Print attempt completed', { status: finalStatus });
  } catch (error) {
    stage = error.printStage || stage;
    diagnostic('ATTEMPT_FAILED', error.message, { errorCode: error.code, submissionUncertain: !!error.submissionUncertain, httpStatus: error.statusCode }, 'error');
    emit('agent:event', { type: 'error', message: `Order ${job.orderNumber} failed at ${stage}: ${error.message}` });
    // A transport failure can leave a successful claim in PRINTING. Report
    // attention in that case too, but never overwrite another agent's 409 claim.
    if (claimed || !error.statusCode || error.statusCode >= 500) {
      await finishJob(job, 'NEEDS_ATTENTION');
      store?.delete('activePrintAttempt');
    }
  } finally {
    isPrinting = false;
  }
}

// ─── Poll Loop ────────────────────────────────────────────────────────────────
async function poll() {
  if (diagnosticsOnly) return checkConnectivity();
  if (!running || !store?.get('token')) return;
  if (isPrinting) return checkConnectivity();
  if (isPolling) return;
  isPolling = true;

  try {
    await syncPendingStatuses();
    // Recovery acknowledgements must continue even when the print engine is
    // unavailable. Only new customer work waits for the renderer self-test.
    if (rendererReadiness.status !== 'ready') return checkConnectivity();
    const res  = await apiFetch(`/agent/jobs?modes=${printModes().join(',')}`);
    const data = res.json();

    if (res.status === 401) {
      rejectPairing();
      return;
    }

    const online = res.status === 200 && data.success === true;
    emit('agent:connectivity', { online, apiReachable: online });
    if (!running || rendererReadiness.status !== 'ready' || !data.success || !data.jobs?.length) return;

    const job = data.jobs[0];
    if (store?.get('pendingStatuses', {})?.[job.id]) return;
    const printedJobs = store?.get('printedJobs', []) || [];

    if (printedJobs.includes(job.id)) {
      const fallbackStatus = job.simulationEnabled ? 'SIMULATED_PRINTED' : 'PRINTED';
      await updateJobStatus(job.id, fallbackStatus);
      scheduleQueueCheck();
      return;
    }

    emit('agent:newJob', job);
    activeJob = processJob(job);
    try { await activeJob; } finally { activeJob = null; }
    scheduleQueueCheck();

  } catch (err) {
    emit('agent:connectivity', { online: false, apiReachable: false, error: err.message });
  } finally {
    isPolling = false;
  }
}

function scheduleQueueCheck() {
  if (!running || queuedPoll) return;
  queuedPoll = setTimeout(() => {
    queuedPoll = null;
    void poll();
  }, 1000);
}

// ─── Public API ───────────────────────────────────────────────────────────────
module.exports = {
  start(_store, _emit, options = {}) {
    this.stop();
    store = _store;
    emit  = _emit;
    diagnosticsOnly = options.diagnosticsOnly === true;
    if (options.rendererReady === true) rendererReadiness = { status: 'ready', error: null };
    const interrupted = store?.get('activePrintAttempt');
    if (interrupted && !isPrinting) {
      recordDiagnostic({ level: 'error', stage: 'recovery', code: 'INTERRUPTED_ATTEMPT', orderId: interrupted.orderId, attemptId: interrupted.attemptId,
        message: 'The agent closed during an active attempt. Check the Windows queue before retrying.', data: { lastStage: interrupted.stage } });
      const pending = store.get('pendingStatuses', {}) || {};
      // Preserve an already journaled success if the crash happened during final status sync.
      if (!pending[interrupted.orderId]) pending[interrupted.orderId] = { status: 'NEEDS_ATTENTION', orderNumber: interrupted.orderNumber };
      store.set('pendingStatuses', pending);
      store.delete('activePrintAttempt');
    }
    running = !diagnosticsOnly;
    pollTimer = setInterval(poll, CHECK_INTERVAL_MS);
    if (diagnosticsOnly || store.get('token')) void checkConnectivity();
  },

  stop() {
    running = false;
    if (pollTimer) clearInterval(pollTimer);
    if (queuedPoll) clearTimeout(queuedPoll);
    pollTimer = queuedPoll = null;
  },

  isPrinting() {
    return isPrinting;
  },
  isDiagnosticsOnly() { return diagnosticsOnly; },
  isTestBuild() { return TEST_BUILD; },

  async signOut() {
    if (isPrinting || isPolling) {
      return { success: false, error: 'Wait for the current print or queue check to finish, then try again.' };
    }
    if (Object.keys(store?.get('pendingStatuses', {}) || {}).length) {
      return { success: false, error: 'An order result is still syncing. Reconnect and let it finish before signing out.' };
    }
    // Free this PC's slot on the server so another PC can sign in. Offline, the slot stays taken
    // until the owner signs this PC out from another PC (or replaces it at the next sign-in).
    if (store?.get('token')) await apiFetch('/agent/devices', 'DELETE').catch(() => null);
    store?.delete('token');
    clearShopState();
    return { success: true };
  },

  // ── PCs signed in with this Shop ID ──────────────────────────────────────
  async listDevices() {
    return devicesRequest('/agent/devices', 'GET');
  },

  async setPrintModes(modes) {
    const chosen = ['BW', 'COLOR'].filter(mode => Array.isArray(modes) && modes.includes(mode));
    if (!chosen.length || modes.some(mode => !chosen.includes(mode))) return { success: false, error: 'Choose black & white, colour, or both.' };
    const result = await devicesRequest('/agent/devices', 'PATCH', { printModes: chosen, ...device() });
    // Saved locally too: each poll tells the server what this PC prints.
    if (result.success) { store?.set('printModes', chosen); scheduleQueueCheck(); }
    return result;
  },

  async removeDevice(id) {
    if (typeof id !== 'string' || !id) return { success: false, error: 'Choose a PC.' };
    return devicesRequest(`/agent/devices?id=${encodeURIComponent(id)}`, 'DELETE');
  },

  getPrintModes() {
    return printModes();
  },

  getRendererReadiness() {
    return { ...rendererReadiness, diagnosticsOnly };
  },

  setRendererReadiness(result) {
    if (!['checking', 'ready', 'failed'].includes(result.status)) throw new Error('Invalid renderer readiness state.');
    rendererReadiness = { status: result.status, error: result.status === 'failed' ? result.error || 'The print engine check failed.' : null };
    emit?.('agent:readiness', this.getRendererReadiness());
    if (result.status === 'ready' && store?.get('token')) scheduleQueueCheck();
  },

  waitForIdle() {
    return activeJob || Promise.resolve();
  },

  getVersion() {
    return VERSION;
  },

  async pair(code) {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) return { success: false, error: 'Enter a six-digit pairing code.' };
    try {
      const res  = await apiFetch('/agent/pair', 'POST', { code: code.trim(), ...device() });
      const data = res.json();
      if (data.success) {
        clearShopState();
        store?.set('token', data.token);
        store?.set('onboardingDone', false);
        scheduleQueueCheck();
        return { success: true };
      }
      return { success: false, error: data.error };
    } catch (err) {
      return { success: false, error: err.message };
    }
  },

  // Sign in with the shop owner's Shop ID (owner username) and password.
  async signIn(details) {
    if (store?.get('token')) return { success: false, error: 'This app is already connected to a shop.' };
    // A second sign-in would replace the first one's token on the server, so allow one at a time.
    if (signInPending) return { success: false, error: 'Signing in… please wait.' };
    signInPending = true;
    try {
      return await this.signInOnce(details);
    } finally {
      signInPending = false;
    }
  },

  async signInOnce(details) {
    const shopId = typeof details?.shopId === 'string' ? details.shopId.trim() : '';
    const password = typeof details?.password === 'string' ? details.password : '';
    if (!shopId || shopId.length > 100 || !password || password.length > 200) return { success: false, error: 'Enter your Shop ID and password.' };
    try {
      const replaceDeviceId = typeof details?.replaceDeviceId === 'string' ? details.replaceDeviceId : undefined;
      const res = await apiFetch('/agent/login', 'POST', { shopId, password, ...device(), ...(replaceDeviceId ? { replaceDeviceId } : {}) });
      const data = res.json();
      // Every slot is taken: the owner picks a PC to sign out (or cancels).
      if (res.status === 409 && data.code === 'DEVICE_LIMIT' && Array.isArray(data.devices)) {
        return { success: false, deviceLimit: true, devices: data.devices, error: data.error };
      }
      if (res.status !== 200 || !data.success || typeof data.token !== 'string' || !data.shop?.id) {
        return { success: false, error: data.error || 'Invalid Shop ID or password.' };
      }
      clearShopState();
      store.set('token', data.token);
      store.set('shopId', data.shop.id);
      store.set('shopName', data.shop.name);
      store.set('shopSlug', data.shop.slug);
      store.set('onboardingDone', false);
      scheduleQueueCheck();
      return { success: true, shop: { name: data.shop.name } };
    } catch {
      return { success: false, error: 'Could not reach ScanItPrintIt. Check your connection and try again.' };
    }
  },

  async startTrial(details) {
    if (diagnosticsOnly) return { success: false, error: 'Open the installed shop app to start a trial.' };
    if (!store || store.get('token')) return { success: false, error: 'This app is already paired.' };
    if (!details || typeof details !== 'object' || Array.isArray(details) ||
        ('resume' in details && typeof details.resume !== 'boolean')) {
      return { success: false, error: 'Enter your trial details or choose Resume.' };
    }
    const resume = details.resume === true;
    if (!resume && (typeof details.shopName !== 'string' || details.shopName.trim().length < 2 ||
        details.shopName.trim().length > 100 || /[\p{Cc}\p{Cf}]/u.test(details.shopName) ||
        typeof details.phone !== 'string' || details.phone.length > 28 ||
        !/^\+?[0-9 ()-]+$/.test(details.phone.trim()) || !/^(?:91|0)?[6-9]\d{9}$/.test(details.phone.replace(/\D/g, '')))) {
      return { success: false, error: 'Enter a shop name and a valid Indian mobile number.' };
    }
    if (!resume && 'password' in details && (typeof details.password !== 'string' ||
        details.password.length < 8 || Buffer.byteLength(details.password) > 72)) {
      return { success: false, error: 'Choose a password of at least 8 characters and at most 72 bytes.' };
    }
    // A test build starts every new trial fresh, so the trial flow can be tried again on one PC.
    const originalKey = TEST_BUILD && !resume ? null : store.get('trialActivationKey');
    if (resume && !originalKey) return { success: false, error: 'Enter your shop details to start a trial.' };
    try {
      const key = originalKey || crypto.randomBytes(32).toString('hex');
      if (!originalKey) store.set('trialActivationKey', key);
      const payload = resume ? { key, resume, ...device() } : {
        key,
        ...device(),
        shopName: typeof details?.shopName === 'string' ? details.shopName.trim() : '',
        phone: typeof details?.phone === 'string' ? details.phone.trim() : '',
        // Payout details are optional during the trial.
        ...(details?.payout ? { payout: details.payout } : {}),
        // The owner's password for the Shop ID the server creates. Sent as typed, never stored here.
        ...(typeof details?.password === 'string' && details.password ? { password: details.password } : {}),
      };
      const res = await apiFetch('/agent/trial', 'POST', payload);
      const data = res.json();
      if (res.status !== 200 || !data.success || typeof data.token !== 'string' || !data.shop?.id) {
        return { success: false, error: data.error || 'Could not start the trial. Please try again.' };
      }
      if (data.shop.id !== store.get('trialShopId')) clearShopState();
      store.set('token', data.token);
      store.set('trialShopId', data.shop.id);
      store.set('shopId', data.shop.id);
      store.set('shopName', data.shop.name);
      store.set('shopSlug', data.shop.slug);
      if (!resume) store.set('onboardingDone', false);
      scheduleQueueCheck();
      const loginShopId = typeof data.loginShopId === 'string' ? data.loginShopId : null;
      return { success: true, trial: data.trial, shop: { name: data.shop.name }, loginShopId };
    } catch {
      return { success: false, error: 'Could not reach the trial service. Check your connection and try again.' };
    }
  },

  /** The website this app talks to, e.g. https://www.scanitprintit.in */
  webBase() {
    return API_BASE.replace(/\/api\/?$/, '');
  },

  // Plans bought in the app. The server sets the price and confirms the payment with Cashfree.
  async startPlanCheckout(plan) {
    if (!store?.get('token')) return { success: false, error: 'Log in to your shop first.' };
    if (!['MONTHLY', 'ANNUAL', 'LIFETIME'].includes(plan)) return { success: false, error: 'Choose a plan.' };
    try {
      const res = await apiFetch('/agent/plan', 'POST', { plan });
      const data = res.json();
      if (res.status !== 200 || typeof data.orderId !== 'string') return { success: false, error: data.error || 'Could not open the payment page. Please try again.' };
      return { success: true, ...data };
    } catch {
      return { success: false, error: 'Could not reach ScanItPrintIt. Check your connection and try again.' };
    }
  },

  // A trial shop's Shop ID and password, created once the owner has paid for a plan.
  async createOwnerLogin(password) {
    if (!store?.get('token')) return { success: false, error: 'Log in to your shop first.' };
    if (typeof password !== 'string' || !password) return { success: false, error: 'Enter a password.' };
    try {
      const res = await apiFetch('/agent/owner', 'POST', { password });
      const data = res.json();
      if (res.status !== 200 || typeof data.loginShopId !== 'string') return { success: false, error: data.error || 'Could not create your password. Please try again.' };
      return { success: true, loginShopId: data.loginShopId, shopName: data.shopName || store.get('shopName') || '' };
    } catch {
      return { success: false, error: 'Could not reach ScanItPrintIt. Check your connection and try again.' };
    }
  },

  async planPaymentStatus(orderId) {
    const res = await apiFetch(`/agent/plan?order=${encodeURIComponent(orderId)}`);
    const data = res.json();
    if (res.status !== 200) throw new Error(data.error || `Status check failed (HTTP ${res.status}).`);
    return data;
  },

  async getDashboard() {
    const token = store?.get('token');
    const res  = await apiFetch('/owner/dashboard');
    if (res.status === 401) {
      if (token && store?.get('token') === token) rejectPairing();
      throw new Error('Device pairing was rejected. Pair this device again.');
    }
    return res.json();
  },

  async getPayouts(page = 1) {
    const token = store?.get('token');
    if (!token || !Number.isSafeInteger(page) || page < 1 || page > 107374182) {
      return { error: 'Invalid payout request.' };
    }
    const res = await apiFetch('/owner/payouts?page=' + page);
    if (store?.get('token') !== token) return { error: 'Shop changed.' };
    if (res.status === 401) rejectPairing();
    const data = res.json();
    if (res.status !== 200 || data?.page !== page || !Array.isArray(data.transfers)) {
      return { error: 'Could not load payouts.' };
    }
    return data;
  },

  async getHistory(filters = {}) {
    if (!filters || typeof filters !== 'object' || Array.isArray(filters) ||
        Object.entries(filters).some(([key, value]) => !['from', 'to', 'mode', 'status', 'page'].includes(key) ||
          (typeof value !== 'string' && !(key === 'page' && Number.isSafeInteger(value))))) {
      return { error: 'Choose valid history filters.' };
    }
    const params = new URLSearchParams(filters).toString();
    const res = await apiFetch(`/owner/history${params ? '?' + params : ''}`);
    return res.json();
  },

  async getMonthlyStats() {
    const res = await apiFetch('/owner/stats/monthly');
    return res.json();
  },

  async saveSettings(settings) {
    const res = await apiFetch('/owner/settings', 'PATCH', settings);
    return res.json();
  },

  async getSettings() {
    const res = await apiFetch('/owner/settings', 'GET');
    return res.json();
  },

  async sendDiagnostics(events) {
    const response = await apiFetch('/agent/diagnostics', 'POST', { events });
    const data = response.json();
    if (response.status !== 200 || !data.success) throw new Error(data.error || `Diagnostics sync failed (HTTP ${response.status}).`);
    return data;
  },

  async retryJob(orderId) {
    if (isPrinting) return { success: false, error: 'Wait for the current print job to finish.' };
    const token = store?.get('token');
    await syncPendingStatuses();
    if (!token || store?.get('token') !== token) return { success: false, error: 'Pair this device to retry an order.' };
    if (store?.get('pendingStatuses', {})?.[orderId]) return { success: false, error: 'This job still has a status update waiting to sync. Try again when connected.' };
    const response = await apiFetch(`/agent/jobs/${encodeURIComponent(orderId)}/actions`, 'POST', { action: 'retry' });
    const data = response.json();
    if (store?.get('token') !== token) return { success: false, error: 'The device signed out during the request.' };
    if (response.status !== 200 || !data.success) return { success: false, error: data.error || 'Could not requeue the order.' };
    store?.set('printedJobs', (store.get('printedJobs', []) || []).filter(id => id !== orderId));
    recordDiagnostic({ stage: 'recovery', code: 'RETRY_QUEUED', orderId, message: 'The operator requeued the order on the server' });
    return { success: true };
  },

  async approveJob(orderId) {
    const response = await apiFetch(`/agent/jobs/${encodeURIComponent(orderId)}/actions`, 'POST', { action: 'approve' });
    const data = response.json();
    if (response.status !== 200 || !data.success) return { success: false, error: data.error || 'Could not approve the order.' };
    return { success: true };
  },

  async cancelJob(orderId) {
    if (isPrinting) return { success: false, error: 'Wait for the current print job to finish.' };
    const token = store?.get('token');
    await syncPendingStatuses();
    if (!token || store?.get('token') !== token) return { success: false, error: 'Pair this device to cancel an order.' };
    if (store?.get('pendingStatuses', {})?.[orderId]) return { success: false, error: 'This job still has a status update waiting to sync. Try again when connected.' };
    const response = await apiFetch(`/agent/jobs/${encodeURIComponent(orderId)}/actions`, 'POST', { action: 'cancel' });
    const data = response.json();
    return response.status === 200 && data.success ? { success: true } : { success: false, error: data.error || 'Could not cancel the order.' };
  },

  // Test print: the shop's A4 QR poster (B&W or colour). An unpaired agent
  // (support mode) has no shop link yet, so it falls back to the plain check page.
  async printTestPage(variant = 'bw') {
    variant = variant === 'color' ? 'color' : 'bw';
    if (isPrinting || isPolling) return { success: false, error: 'The agent is busy. Wait for the current job check or print to finish.' };
    if (rendererReadiness.status === 'checking') return { success: false, error: 'The print engine check is still running. Wait for its result before printing a test page.' };
    if (os.platform() !== 'win32') return { success: false, error: 'The printer test requires Windows.' };
    isPrinting = true;
    const attemptId = crypto.randomUUID();
    const temp = path.join(os.tmpdir(), `sip_printer_test_${crypto.randomUUID()}.pdf`);
    const diagnostic = (message, detail = {}) => recordDiagnostic({
      attemptId, stage: detail.stage || 'printer-test', code: detail.code || 'TEST_PAGE_PROGRESS',
      level: detail.level || 'info', message, data: { ...detail, printerTest: true },
    });
    const task = (async () => {
      try {
        const shopSlug = store?.get('shopSlug');
        diagnostic('Operator requested a one-page printer test', { code: 'TEST_PAGE_STARTED', variant, poster: !!shopSlug });
        if (shopSlug) {
          const { renderPosterPdf } = require('./poster');
          fs.writeFileSync(temp, await renderPosterPdf({
            shopName: store?.get('shopName') || 'Your Shop',
            shopUrl: `https://www.scanitprintit.in/s/${encodeURIComponent(shopSlug)}`,
            variant,
          }));
        } else {
          const { fixturePdf } = require('./renderer-self-test');
          fs.writeFileSync(temp, fixturePdf());
        }
        const mode = variant === 'color' ? 'COLOR' : 'BW';
        await printDocument(temp, { copies: 1, mode, sides: 'SINGLE' }, printerFor(mode), diagnostic);
        diagnostic('Windows accepted the test page. Check the printer for physical output.', { code: 'TEST_PAGE_ACCEPTED' });
        return { success: true };
      } catch (error) {
        diagnostic(error.message, { level: 'error', code: 'TEST_PAGE_FAILED', stage: error.printStage || 'printer-test' });
        return { success: false, error: error.message };
      } finally {
        isPrinting = false;
        fs.unlink(temp, () => {});
        void getDiagnostics()?.flush(true);
      }
    })();
    activeJob = task;
    try { return await task; } finally { if (activeJob === task) activeJob = null; }
  },
};
