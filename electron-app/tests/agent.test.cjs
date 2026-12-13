const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const path = require('node:path');
const { load, clock, settle } = require('./helpers.cjs');

function setup(options = {}) {
  const data = options.saved ?? { token: 'paired-token' };
  const store = { get: (key, fallback) => data[key] ?? fallback, set: (key, value) => { data[key] = value; }, delete: key => { delete data[key]; } };
  const events = [];
  const statuses = [];
  const intervals = new Map();
  const timers = clock();
  const job = { id: 'order-1', orderNumber: 'ABC123', settings: { copies: 2, mode: 'BW', sides: 'SINGLE' }, files: [{ originalName: 'test.pdf', cloudinaryUrl: 'https://files.test/document.pdf' }] };
  let state = 'PAID_QUEUED';
  let prints = 0;
  let downloadRequest;
  let downloadStream;
  const requestedUrls = [];
  const apiRequests = [];
  const apiCalls = [];
  if (options.refreshDownload) Object.assign(job.files[0], { id: 'file-1', refreshDownload: true });
  const client = {
    request(config, callback) {
      const req = new EventEmitter();
      let body;
      req.write = value => { body = JSON.parse(value); };
      req.setTimeout = () => {};
      req.destroy = () => {};
      req.end = () => queueMicrotask(() => {
        const [route, query = ''] = config.path.split('?');
        apiRequests.push(route);
        apiCalls.push({ method: config.method, route, query, body });
        let result = { status: 200, data: { success: true } };
        if (config.path === '/api/agent/trial' && options.trialRequest) result = options.trialRequest(body);
        if (config.path === '/api/agent/login' && options.loginRequest) result = options.loginRequest(body);
        if (route === '/api/owner/payouts') result = options.payoutsRequest(config.headers.Authorization);
        if (route === '/api/agent/devices' && options.devicesRequest) result = options.devicesRequest(config.method, query, body);
        if (route === '/api/agent/jobs') {
          options.onJobsRequest?.();
          if (options.tokenRejected) result = { status: 401, data: { error: 'Invalid token' } };
          else result.data.jobs = state === 'PAID_QUEUED' ? [job] : [];
        }
        if (config.path.endsWith('/files/file-1')) {
          result.data.url = 'https://files.test/fresh.pdf';
        }
        if (config.path.endsWith('/actions')) {
          if (options.actionRejected) result = { status: 422, data: { error: 'Documents expired' } };
          else state = body.action === 'retry' ? 'PAID_QUEUED' : 'CANCELLED';
        }
        if (body?.status) {
          statuses.push(body.status);
          if (options.statusRejected?.(body.status)) result = { status: 409, data: { error: 'Another PC is handling this order.' } };
          else if (body.status === 'PRINTING' && options.claimRejected) result = { status: 409, data: { error: 'Already claimed' } };
          else if (body.status === 'PRINTED' && options.syncFails?.()) result = { status: 500, data: { error: 'Server unavailable' } };
          else state = body.status;
        }
        const res = new EventEmitter();
        res.statusCode = result.status;
        callback(res);
        res.emit('data', JSON.stringify(result.data)); res.emit('end');
      });
      return req;
    },
    get(url, callback) {
      const req = new EventEmitter();
      req.destroy = () => {};
      downloadRequest = req;
      requestedUrls.push(url.href);
      if (!options.downloadHangs) queueMicrotask(() => {
        const res = new PassThrough();
        res.statusCode = options.downloadFails ? 404 : 200;
        callback(res);
        if (options.manualDownload) downloadStream = res;
        else res.end('%PDF-1.4 test content');
      });
      return req;
    },
  };
  const agent = load(path.resolve(__dirname, '../src/main/agent.js'), {
    https: client, http: client,
    os: { ...require('node:os'), platform: () => 'win32' },
    fs: {
      writeFileSync() {},
      createWriteStream: () => {
        const stream = new PassThrough(); stream.resume();
        stream.close = callback => callback(); return stream;
      },
      unlink: (_, callback) => callback(),
    },
    './native-print': { printDocument: async (...args) => { prints++; return options.print?.(...args); } },
    './renderer-self-test': { fixturePdf: () => Buffer.from('%PDF-1.4 test page') },
    ...(options.testBuild ? { '../../package.json': { ...require('../package.json'), testBuild: true } } : {}),
    './poster': { renderPosterPdf: async (args) => { (options.posters ??= []).push(args); return Buffer.from('%PDF-1.4 poster'); } },
  }, { ...timers, setInterval: (callback, delay) => { intervals.set(delay, callback); return delay; }, clearInterval: delay => intervals.delete(delay) });
  agent.start(store, (event, detail) => events.push({ event, detail }), { rendererReady: options.rendererReady !== false });
  return { agent, data, events, statuses, timers, job, requestedUrls, apiRequests, apiCalls, get downloadStream() { return downloadStream; }, poll: () => intervals.get(30_000)(), get prints() { return prints; }, get state() { return state; }, get intervals() { return intervals; }, get downloadRequest() { return downloadRequest; } };
}

test('an idle paired agent uses the job request for its connectivity check', async () => {
  const s = setup({ saved: { token: 'paired-token', printedJobs: ['order-1'] } });
  await settle();
  assert.deepEqual([...s.intervals.keys()], [30_000]);
  assert.deepEqual(s.apiRequests, ['/api/agent/ping']);
  await s.poll();
  await s.poll();
  assert.equal(s.apiRequests.filter(url => url === '/api/agent/ping').length, 1);
  assert.equal(s.apiRequests.filter(url => url === '/api/agent/jobs').length, 2);
  assert.equal(s.events.filter(event => event.event === 'agent:connectivity').at(-1).detail.online, true);
  s.agent.stop();
});

test('server rejects a duplicate claim: no download, no print, no status overwrite', async () => {
  const s = setup({ claimRejected: true });
  await s.poll();
  assert.equal(s.prints, 0);
  assert.deepEqual(s.statuses, ['PRINTING']);
  assert.equal(s.agent.isPrinting(), false);
  s.agent.stop();
});

test('pending and failed renderer checks leave paid orders queued, success enables processing', async () => {
  const s = setup({ rendererReady: false });
  await s.poll();
  assert.equal(s.state, 'PAID_QUEUED');
  assert.equal(s.statuses.length, 0);
  assert.equal(s.prints, 0);
  assert.equal((await s.agent.printTestPage()).success, false);
  s.agent.setRendererReadiness({ status: 'failed', error: 'Print page unavailable' });
  await s.poll();
  assert.equal(s.statuses.length, 0);
  assert.equal(s.agent.getRendererReadiness().error, 'Print page unavailable');
  s.agent.setRendererReadiness({ status: 'ready' });
  await s.poll();
  assert.equal(s.state, 'PRINTED');
  assert.equal(s.prints, 1);
  s.agent.stop();
});

test('an engine check started during a job fetch prevents that job from being claimed', async () => {
  let pause;
  const s = setup({ onJobsRequest: () => pause() });
  pause = () => s.agent.setRendererReadiness({ status: 'checking' });
  await s.poll();
  assert.equal(s.state, 'PAID_QUEUED');
  assert.equal(s.statuses.length, 0);
  assert.equal(s.prints, 0);
  s.agent.stop();
});

test('failed renderer readiness does not block acknowledgements for already completed prints', async () => {
  const s = setup({ rendererReady: false, saved: { token: 'paired-token', pendingStatuses: { 'order-1': { status: 'PRINTED', orderNumber: 'ABC123' } } } });
  s.agent.setRendererReadiness({ status: 'failed', error: 'Renderer unavailable' });
  await s.poll();
  assert.equal(s.state, 'PRINTED');
  assert.equal(s.prints, 0);
  assert.equal(Object.keys(s.data.pendingStatuses).length, 0);
  s.agent.stop();
});

test('rejected pairing credentials stop claims and emit a persistent pairing transition', async () => {
  const s = setup({ tokenRejected: true });
  await s.poll();
  assert.equal(s.data.token, undefined);
  assert.equal(s.statuses.length, 0);
  assert.equal(s.prints, 0);
  assert(s.events.some(event => event.event === 'agent:event' && event.detail.type === 'unpaired'));
  s.agent.stop();
});

test('signing out clears the local shop but keeps printer preferences and trial recovery', async () => {
  const s = setup({ saved: {
    token: 'paired-token',
    shopId: 'shop-1',
    shopName: 'Copy centre',
    shopSlug: 'copy-centre',
    dashboardCache: { data: { shop: {} } },
    historyCache: { data: { orders: [] } },
    selectedPrinter: 'Canon',
    trialActivationKey: 'trial-key',
  } });
  assert.equal((await s.agent.signOut()).success, true);
  for (const key of ['token', 'shopId', 'shopName', 'shopSlug', 'dashboardCache', 'historyCache']) {
    assert.equal(s.data[key], undefined);
  }
  assert.equal(s.data.selectedPrinter, 'Canon');
  assert.equal(s.data.trialActivationKey, 'trial-key');
  await s.poll();
  assert.equal(s.prints, 0);
  assert.equal(s.statuses.length, 0);
  s.agent.stop();
});

test('signing out waits for a print and preserves its result until it syncs', async () => {
  let completePrint;
  let offline = true;
  const s = setup({
    print: () => new Promise(resolve => { completePrint = resolve; }),
    syncFails: () => offline,
  });
  const poll = s.poll();
  await settle();
  assert.equal(s.prints, 1);
  assert.equal((await s.agent.signOut()).success, false);
  completePrint();
  await poll;
  assert.equal(s.data.pendingStatuses['order-1'].status, 'PRINTED');
  assert.equal((await s.agent.signOut()).success, false);
  assert.equal(s.data.token, 'paired-token');
  offline = false;
  await s.poll();
  assert.equal(s.state, 'PRINTED');
  assert.equal((await s.agent.signOut()).success, true);
  assert.equal(s.prints, 1);
  s.agent.stop();
});

test('download failure updates the server to NEEDS_ATTENTION and releases the job', async () => {
  const s = setup({ downloadFails: true });
  await s.poll();
  assert.equal(s.state, 'NEEDS_ATTENTION');
  assert.equal(s.prints, 0);
  assert.equal(s.agent.isPrinting(), false);
  s.agent.stop();
});

test('a hung download times out instead of leaving the shop permanently printing', async () => {
  const s = setup({ downloadHangs: true });
  const polling = s.poll();
  await settle();
  assert.equal(s.agent.isPrinting(), true);
  s.timers.advance(30000);
  await polling;
  assert.equal(s.state, 'NEEDS_ATTENTION');
  assert.equal(s.agent.isPrinting(), false);
  s.agent.stop();
});

test('a progressing download can take more than 30 seconds and still print once', async () => {
  const s = setup({ manualDownload: true });
  const pending = s.poll();
  await settle();
  s.timers.advance(20_000);
  s.downloadStream.write('%PDF-1.4');
  await settle();
  s.timers.advance(20_000);
  s.downloadStream.end(' document');
  await pending;
  assert.equal(s.state, 'PRINTED');
  assert.equal(s.prints, 1);
  s.agent.stop();
});

test('the agent obtains a fresh signed URL before downloading a private file', async () => {
  const s = setup({ refreshDownload: true });
  await s.poll();
  assert.deepEqual(s.requestedUrls, ['https://files.test/fresh.pdf']);
  assert.equal(s.state, 'PRINTED');
  s.agent.stop();
});

test('native printing rejection updates the server, without recording a printed job', async () => {
  const s = setup({ print: () => { throw new Error('Printer offline'); } });
  await s.poll();
  assert.equal(s.state, 'NEEDS_ATTENTION');
  assert.equal(s.data.printedJobs, undefined);
  assert.equal(s.agent.isPrinting(), false);
  s.agent.stop();
});

test('successful print retries an offline final status after restart without reprinting', async () => {
  let offline = true;
  const s = setup({ syncFails: () => offline });
  await s.poll();
  assert.equal(s.prints, 1);
  assert.equal(s.state, 'PRINTING');
  assert.equal(s.data.pendingStatuses['order-1'].status, 'PRINTED');
  assert.equal(s.data.printedJobs[0], 'order-1');
  s.agent.stop();
  offline = false;
  const restarted = setup({ saved: s.data });
  await restarted.poll();
  assert.equal(restarted.state, 'PRINTED');
  assert.equal(restarted.prints, 0);
  assert.equal(Object.keys(restarted.data.pendingStatuses).length, 0);
  restarted.agent.stop();
});

test('stopping the agent prevents new polling while allowing the current print to finish', async () => {
  let complete;
  const s = setup({ print: () => new Promise(resolve => { complete = resolve; }) });
  const poll = s.poll();
  await settle();
  assert.equal(s.agent.isPrinting(), true);
  s.agent.stop();
  assert.equal(s.intervals.size, 0);
  let idle = false;
  const waiting = s.agent.waitForIdle().then(() => { idle = true; });
  await settle();
  assert.equal(idle, false);
  complete();
  await Promise.all([poll, waiting]);
  assert.equal(s.state, 'PRINTED');
  assert.equal(s.agent.isPrinting(), false);
});

test('restart turns an interrupted attempt into operator attention without printing it again', async () => {
  const s = setup({ saved: { token: 'paired-token', activePrintAttempt: { orderId: 'order-1', orderNumber: 'ABC123', stage: 'windows-submission' } } });
  assert.equal(s.data.pendingStatuses['order-1'].status, 'NEEDS_ATTENTION');
  await s.poll();
  assert.equal(s.prints, 0);
  assert.equal(s.state, 'NEEDS_ATTENTION');
  assert.equal(s.data.activePrintAttempt, undefined);
  s.agent.stop();
});

test('restart preserves an already persisted successful result rather than downgrading it', async () => {
  const s = setup({ saved: { token: 'paired-token', activePrintAttempt: { orderId: 'order-1' }, pendingStatuses: { 'order-1': { status: 'PRINTED', orderNumber: 'ABC123' } } } });
  await s.poll();
  assert.equal(s.state, 'PRINTED'); assert.equal(s.prints, 0);
  s.agent.stop();
});

test('retry invokes the server and clears the printed cache only after acceptance', async () => {
  const s = setup({ saved: { token: 'paired-token', printedJobs: ['order-1'] } });
  assert.equal((await s.agent.retryJob('order-1')).success, true);
  assert.deepEqual(s.data.printedJobs, []);
  s.agent.stop();
  const rejected = setup({ actionRejected: true, saved: { token: 'paired-token', printedJobs: ['order-1'] } });
  const result = await rejected.agent.retryJob('order-1');
  assert.equal(result.success, false); assert.match(result.error, /expired/);
  assert.deepEqual(rejected.data.printedJobs, ['order-1']);
  rejected.agent.stop();
});

test('a local printer test uses the real print service without a paid order or server status changes', async () => {
  const s = setup();
  const result = await s.agent.printTestPage();
  assert.equal(result.success, true); assert.equal(s.prints, 1);
  assert.equal(s.statuses.length, 0); assert.equal(s.agent.isPrinting(), false);
  s.agent.stop();
});

test('a paired shop test print renders its QR poster, in B&W or colour', async () => {
  const posters = [];
  const modes = [];
  const s = setup({ posters, saved: { token: 'paired-token', shopName: 'Test Print Shop', shopSlug: 'test-print-shop' }, print: (_, settings) => { modes.push(settings.mode); } });
  assert.equal((await s.agent.printTestPage()).success, true);
  assert.equal((await s.agent.printTestPage('color')).success, true);
  assert.deepEqual(JSON.parse(JSON.stringify(posters)), [
    { shopName: 'Test Print Shop', shopUrl: 'https://www.scanitprintit.in/s/test-print-shop', variant: 'bw' },
    { shopName: 'Test Print Shop', shopUrl: 'https://www.scanitprintit.in/s/test-print-shop', variant: 'color' },
  ]);
  assert.deepEqual(modes, ['BW', 'COLOR']);
  assert.equal(s.statuses.length, 0); assert.equal(s.agent.isPrinting(), false);
  s.agent.stop();
});

test('an unpaired agent test print falls back to the plain check page', async () => {
  const posters = [];
  const s = setup({ posters });
  assert.equal((await s.agent.printTestPage('color')).success, true);
  assert.equal(posters.length, 0); assert.equal(s.prints, 1);
  s.agent.stop();
});

test('signing in with a Shop ID stores the shop and starts onboarding; a rejected password stores nothing', async () => {
  const bodies = [];
  const rejected = setup({ saved: {}, loginRequest: body => { bodies.push(body); return { status: 401, data: { error: 'Invalid Shop ID or password.' } }; } });
  const failed = await rejected.agent.signIn({ shopId: ' krishna-print ', password: 'wrong' });
  assert.equal(failed.success, false); assert.match(failed.error, /Invalid Shop ID/);
  assert.equal(rejected.data.token, undefined);
  assert.equal((await rejected.agent.signIn({ shopId: '', password: '' })).success, false);
  assert.equal(bodies.length, 1);
  const { deviceId, deviceName, ...credentials } = JSON.parse(JSON.stringify(bodies[0]));
  assert.deepEqual(credentials, { shopId: 'krishna-print', password: 'wrong' });
  assert.match(deviceId, /^[a-f0-9-]{36}$/, 'each install sends its own device id');
  assert.equal(typeof deviceName, 'string');
  rejected.agent.stop();

  const s = setup({ saved: {}, loginRequest: () => ({ status: 200, data: { success: true, token: 'login-token', shop: { id: 'shop-1', name: 'Krishna Print', slug: 'krishna-print' } } }) });
  const result = await s.agent.signIn({ shopId: 'krishna-print', password: 'correct horse' });
  assert.equal(result.success, true); assert.equal(result.shop.name, 'Krishna Print');
  assert.equal(s.data.token, 'login-token'); assert.equal(s.data.shopSlug, 'krishna-print');
  assert.equal(s.data.onboardingDone, false);
  assert.equal(JSON.stringify(s.data).includes('correct horse'), false);
  assert.equal((await s.agent.signIn({ shopId: 'x', password: 'y' })).success, false);
  s.agent.stop();
});

test('a double-clicked sign-in sends one request, so the second cannot replace the first token', async () => {
  let requests = 0;
  const s = setup({ saved: {}, loginRequest: () => { requests++; return { status: 200, data: { success: true, token: 'login-token', shop: { id: 'shop-1', name: 'Krishna Print', slug: 'krishna-print' } } }; } });
  const results = await Promise.all([1, 2, 3].map(() => s.agent.signIn({ shopId: 'krishna-print', password: 'correct horse' })));
  assert.equal(requests, 1);
  assert.deepEqual(results.map(result => result.success), [true, false, false]);
  assert.equal(s.data.token, 'login-token');
  s.agent.stop();
});

test('a new trial sends only the shop name and mobile, omits empty payout details and starts onboarding', async () => {
  const requests = [];
  const s = setup({ saved: {}, trialRequest: body => {
    requests.push(body);
    return { status: 200, data: { success: true, token: 't', shop: { id: 'trial-shop', name: 'Copy Centre', slug: 'copy-centre' }, trial: { endsAt: '2026-12-06T08:00:00Z', serverTime: 1, printLimit: null, printsUsed: 0 } } };
  } });
  const result = await s.agent.startTrial({ shopName: 'Copy Centre', phone: '9000000012' });
  assert.equal(result.success, true); assert.equal(result.trial.printLimit, null);
  assert.deepEqual(Object.keys(requests[0]).sort(), ['deviceId', 'deviceName', 'key', 'phone', 'shopName']);
  assert.equal(s.data.onboardingDone, false);
  s.agent.stop();
});

test('a new trial sends the chosen password and returns the Shop ID, but never stores the password', async () => {
  const requests = [];
  const s = setup({ saved: {}, trialRequest: body => {
    requests.push(body);
    return { status: 200, data: { success: true, token: 't', shop: { id: 'trial-shop', name: 'Copy Centre', slug: 'copy-centre' }, loginShopId: 'copy-centre-k7m2', trial: { endsAt: '2026-12-06T08:00:00Z', serverTime: 1 } } };
  } });
  const result = await s.agent.startTrial({ shopName: 'Copy Centre', phone: '9000000012', password: 'Copy Centre #9' });
  assert.equal(result.loginShopId, 'copy-centre-k7m2');
  assert.equal(requests[0].password, 'Copy Centre #9');
  assert.equal(JSON.stringify(s.data).includes('Copy Centre #9'), false);
  delete s.data.token;
  await s.agent.startTrial({ resume: true, password: 'ignored' });
  assert.equal(requests[1].password, undefined, 'resume never sends a password');
  s.agent.stop();
});

test('only a test build starts each new trial with a fresh key; resume and release builds reuse it', async () => {
  for (const testBuild of [false, true]) {
    const keys = [];
    const s = setup({ saved: {}, testBuild, trialRequest: body => {
      keys.push(body.key);
      return { status: 200, data: { success: true, token: 't', shop: { id: 'shop-' + keys.length, name: 'Copy Centre', slug: 'c' }, trial: { endsAt: '2026-12-06T08:00:00Z', serverTime: 1 } } };
    } });
    await s.agent.startTrial({ shopName: 'Copy Centre', phone: '9000000012' });
    delete s.data.token;
    await s.agent.startTrial({ shopName: 'Second Shop', phone: '9000000013' });
    delete s.data.token;
    await s.agent.startTrial({ resume: true });
    assert.equal(s.agent.isTestBuild(), testBuild);
    assert.equal(keys[0] === keys[1], !testBuild, 'new trial key');
    assert.equal(keys[2], keys[1], 'resume uses the latest key');
    s.agent.stop();
  }
});

test('colour jobs and the colour test print use the colour printer, falling back to the main printer', async () => {
  const devices = [];
  const s = setup({ saved: { token: 'paired-token', selectedPrinter: 'Canon LBP2900', colorPrinter: 'Epson L3250' }, print: (_, settings, device) => { devices.push([settings.mode, device]); } });
  s.job.settings.mode = 'COLOR';
  await s.poll();
  assert.equal((await s.agent.printTestPage('color')).success, true);
  assert.equal((await s.agent.printTestPage('bw')).success, true);
  delete s.data.colorPrinter;
  assert.equal((await s.agent.printTestPage('color')).success, true);
  assert.deepEqual(devices, [['COLOR', 'Epson L3250'], ['COLOR', 'Epson L3250'], ['BW', 'Canon LBP2900'], ['COLOR', 'Canon LBP2900']]);
  s.agent.stop();
});

test('a local printer test blocks polling and shutdown waits for it to finish', async () => {
  let finish;
  const s = setup({ print: () => new Promise(resolve => { finish = resolve; }) });
  const testPage = s.agent.printTestPage();
  await settle();
  assert.equal(s.agent.isPrinting(), true);
  assert.equal((await s.agent.printTestPage()).success, false);
  await s.poll(); assert.equal(s.statuses.length, 0);
  let idle = false;
  const waiting = s.agent.waitForIdle().then(() => { idle = true; });
  await settle(); assert.equal(idle, false);
  finish(); await testPage; await waiting;
  assert.equal(idle, true); s.agent.stop();
});

test('a failed printer test returns its error and releases the queue', async () => {
  const s = setup({ print: () => { throw new Error('Canon rejected the job'); } });
  const result = await s.agent.printTestPage();
  assert.equal(result.success, false); assert.match(result.error, /Canon/);
  assert.equal(s.agent.isPrinting(), false); assert.equal(s.statuses.length, 0);
  s.agent.stop();
});

test('standalone support mode never polls customer jobs but still allows a direct printer test', async () => {
  const s = setup();
  const store = { get: (key, fallback) => s.data[key] ?? fallback, set: (key, value) => { s.data[key] = value; }, delete: key => { delete s.data[key]; } };
  s.agent.start(store, () => {}, { diagnosticsOnly: true });
  assert.equal(s.agent.isDiagnosticsOnly(), true);
  assert.equal(s.intervals.has(5000), false);
  assert.equal((await s.agent.printTestPage()).success, true);
  assert.equal(s.statuses.length, 0);
  s.agent.stop();
});

test('trial activation retries with the same private key and shares only countdown metadata with the renderer', async () => {
  const requests = [];
  const trial = { endsAt: '2026-11-24T08:00:00Z', serverTime: 1 };
  const s = setup({ saved: {}, trialRequest: body => {
    requests.push(body);
    if (requests.length === 1) return { status: 503, data: { error: 'Retry' } };
    return { status: 200, data: { success: true, token: 'new-token', shop: { id:'trial-shop', name: 'Trial shop', slug: 'trial-shop-1' }, trial } };
  } });
  const payout = { method: 'upi', upiId: 'trial@examplebank' };
  const fields = { shopName: ' Trial shop ', phone: '9000000012', payout };
  assert.equal((await s.agent.startTrial(fields)).success, false);
  const result = await s.agent.startTrial(fields);
  assert.equal(result.success, true);
  assert.equal(result.trial.endsAt, trial.endsAt);
  assert.equal(result.token, undefined);
  assert.equal(s.data.token, 'new-token');
  assert.equal(s.data.shopId, 'trial-shop');
  assert.match(requests[0].key, /^[a-f0-9]{64}$/);
  assert.equal(requests[0].key, requests[1].key);
  assert.equal(requests[1].shopName, 'Trial shop');
  assert.equal(requests[1].phone, '9000000012');
  assert.deepEqual(requests[1].payout, payout);
  assert.equal(result.payout, undefined);
  assert.equal(JSON.stringify(s.data).includes(payout.upiId), false);
  s.agent.stop();
});

// ─── Several PCs on one Shop ID ─────────────────────────────────────────────
const loginOk = () => ({ status: 200, data: { success: true, token: 'login-token', shop: { id: 'shop-1', name: 'Krishna Print', slug: 'krishna-print' } } });

test('a PC keeps one device id for life, so signing in again reuses its slot; signing out frees it on the server', async () => {
  const bodies = [];
  const s = setup({ saved: {}, loginRequest: body => { bodies.push(body); return loginOk(); } });
  assert.equal((await s.agent.signIn({ shopId: 'krishna-print', password: 'pw' })).success, true);
  assert.equal((await s.agent.signOut()).success, true);
  const signOutCall = s.apiCalls.find(call => call.route === '/api/agent/devices');
  assert.equal(signOutCall.method, 'DELETE', 'signing out releases this PC\'s slot');
  assert.equal(s.data.token, undefined);
  assert.equal((await s.agent.signIn({ shopId: 'krishna-print', password: 'pw' })).success, true);
  assert.equal(bodies[0].deviceId, bodies[1].deviceId);
  assert.equal(s.data.deviceId, bodies[0].deviceId);
  s.agent.stop();
});

test('when all three PCs are taken, sign-in lists them and can replace the one the owner picks', async () => {
  const devices = [{ id: 'a1', name: 'Counter PC', online: true, printModes: ['BW'] }, { id: 'a2', name: 'Colour PC' }, { id: 'a3', name: 'Back office' }];
  const bodies = [];
  const s = setup({ saved: {}, loginRequest: body => {
    bodies.push(body);
    return body.replaceDeviceId ? loginOk() : { status: 409, data: { code: 'DEVICE_LIMIT', error: 'Already on 3 PCs.', devices } };
  } });
  const full = await s.agent.signIn({ shopId: 'krishna-print', password: 'pw' });
  assert.equal(full.success, false);
  assert.equal(full.deviceLimit, true);
  assert.deepEqual(JSON.parse(JSON.stringify(full.devices.map(device => device.id))), ['a1', 'a2', 'a3']);
  assert.equal(s.data.token, undefined, 'nothing is stored until a PC is replaced');
  const replaced = await s.agent.signIn({ shopId: 'krishna-print', password: 'pw', replaceDeviceId: 'a2' });
  assert.equal(replaced.success, true);
  assert.equal(bodies[1].replaceDeviceId, 'a2');
  assert.equal(s.data.token, 'login-token');
  s.agent.stop();
});

test('each poll tells the server which orders this PC prints, and the setting is saved', async () => {
  const s = setup({ devicesRequest: () => ({ status: 200, data: { success: true, maxDevices: 3, devices: [{ id: 'a1', current: true, printModes: ['COLOR'] }] } }) });
  await s.poll();
  assert.equal(s.apiCalls.find(call => call.route === '/api/agent/jobs').query, 'modes=BW,COLOR', 'a new PC prints both by default');
  const saved = await s.agent.setPrintModes(['COLOR']);
  assert.equal(saved.success, true);
  assert.deepEqual(JSON.parse(JSON.stringify(s.data.printModes)), ['COLOR']);
  const patch = s.apiCalls.find(call => call.method === 'PATCH');
  assert.deepEqual(patch.body.printModes, ['COLOR']);
  assert.equal((await s.agent.setPrintModes([])).success, false);
  s.agent.stop();

  const colourOnly = setup({ saved: { token: 'paired-token', printModes: ['COLOR'] } });
  await colourOnly.poll();
  assert.equal(colourOnly.apiCalls.find(call => call.route === '/api/agent/jobs').query, 'modes=COLOR');
  colourOnly.agent.stop();
});

test('a result the server refuses because another PC owns the order is dropped, not retried forever', async () => {
  const s = setup({
    saved: { token: 'paired-token', pendingStatuses: { 'order-9': { status: 'NEEDS_ATTENTION', orderNumber: 'X9' } } },
    statusRejected: status => status === 'NEEDS_ATTENTION',
  });
  await s.poll();
  await s.poll();
  assert.equal(s.data.pendingStatuses['order-9'], undefined);
  assert.equal(s.statuses.filter(status => status === 'NEEDS_ATTENTION').length, 1, 'sent once, then dropped');
  s.agent.stop();
});

test('a PC that loses the claim to another PC never prints and never flags the order', async () => {
  const s = setup({ claimRejected: true });
  await s.poll();
  assert.equal(s.prints, 0);
  assert.deepEqual(s.statuses, ['PRINTING']);
  assert.equal(Object.keys(s.data.pendingStatuses || {}).length, 0);
  s.agent.stop();
});

test('payouts only send the page and discard responses after a shop switch', async () => {
  const s = setup({ payoutsRequest: auth => {
    assert.equal(auth, 'Bearer paired-token');
    return { status: 200, data: { page: 2, transfers: [{ reference: 'OTHER-SHOP' }] } };
  } });
  for (const bad of [0, -1, 1.1, '1&shopId=other', {}, 2147483647]) assert.ok((await s.agent.getPayouts(bad)).error);
  assert.equal((await s.agent.getPayouts(2)).transfers[0].reference, 'OTHER-SHOP');
  assert.deepEqual(s.apiCalls.filter(row => row.route === '/api/owner/payouts'), [
    { method: 'GET', route: '/api/owner/payouts', query: 'page=2', body: undefined },
  ]);
  const pending = s.agent.getPayouts(2);
  s.data.token = 'second-shop';
  assert.ok((await pending).error);
  assert.equal(JSON.stringify(s.data).includes('OTHER-SHOP'), false);
});

test('payouts reject missing pairing, server failures and revoked tokens', async () => {
  const s = setup({ payoutsRequest: () => ({ status: 401, data: {} }) });
  assert.ok((await s.agent.getPayouts()).error);
  assert.equal(s.data.token, undefined);
  assert.ok((await s.agent.getPayouts()).error);
  assert.equal(s.apiRequests.filter(r => r === '/api/owner/payouts').length, 1);
  for (const status of [200, 500]) {
    const failed = setup({ payoutsRequest: () => ({ status, data: {} }) });
    assert.ok((await failed.agent.getPayouts()).error);
    assert.equal(failed.data.token, 'paired-token');
  }
});
