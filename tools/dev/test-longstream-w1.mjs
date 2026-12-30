// Failing-first regression tests for W1 long-stream hardening (N1-N7, N11-N13, N16).
//   node --test tools/dev/test-longstream-w1.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { WebSocketServer } from 'ws';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-w1-test-'));
process.env.ALLMIND_DATA = path.join(tmpRoot, 'data');
fs.mkdirSync(process.env.ALLMIND_DATA, { recursive: true });

const configMod = await import('../../src/config.js');
const { OBSClient } = await import('../../src/obs.js');
const { ObsLogWatch } = await import('../../src/obslog.js');
const { ChzzkSession } = await import('../../src/chzzkofficial.js');
const { Google } = await import('../../src/google.js');
const { YouTubeGuard } = await import('../../src/youtube.js');
const { DriveUploader } = await import('../../src/drive.js');
const { Markers } = await import('../../src/markers.js');
const { ApiV1 } = await import('../../src/api.js');
const { ObsPanel } = await import('../../src/obspanel.js');

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test.after(() => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
});

// ---------------- N1: /api/stream framing & cleanup + app.js stall watchdog & online restart ----------------
test('N1: src/server.js /api/stream uses atomic frame write, res close/error cleanup, and stall eviction', () => {
  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/server.js'), 'utf8');
  const start = serverSrc.indexOf("if (key === 'GET /api/stream')");
  const end = serverSrc.indexOf("if (key === 'GET /api/frame')");
  assert.ok(start > 0 && end > start, 'found /api/stream handler');
  const block = serverSrc.slice(start, end);

  assert.ok(!block.includes("res.write(`Content-Type: ${f.type}\\r\\nContent-Length: ${f.buf.length}\\r\\n\\r\\n`) && res.write(f.buf)"),
    'must not short-circuit && across three res.write() calls');
  assert.ok(block.includes("Buffer.concat") || block.includes("res.cork()"), 'must combine frame or cork writes');
  assert.ok(block.includes("res.on('close'") || block.includes('res.on("close"'), 'must listen to res close');
  assert.ok(block.includes("res.on('error'") || block.includes('res.on("error"'), 'must listen to res error');
  assert.ok(block.includes('res.destroy()'), 'must destroy stalled clients');
});

test('N1: public/app.js has post-frame stall watchdog and online loop restart', () => {
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'public/app.js'), 'utf8');
  const streamStart = appSrc.indexOf('async function runStream(myCtrl)');
  const streamEnd = appSrc.indexOf('async function runPoll(myCtrl)');
  assert.ok(streamStart > 0 && streamEnd > streamStart);
  const streamBlock = appSrc.slice(streamStart, streamEnd);
  assert.match(streamBlock, /lastFrameAt|frameStall|stallWatch/i, 'runStream must track post-frame stall watchdog');
  assert.match(appSrc, /addEventListener\('online'[\s\S]{0,200}(donationLoop\.restart|programLoop\.restart)/, 'online handler must restart active mirror loops');
});

// ---------------- N2: OBSClient handshake timeout, end() guard, consecutive timeouts, fail-closed _whenReady ----------------
test('N2: OBSClient handshake timeout closes silent server and retries', async () => {
  let conns = 0;
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const { port } = wss.address();
  wss.on('connection', () => { conns++; });

  const obs = new OBSClient({ url: `ws://127.0.0.1:${port}`, password: '', handshakeMs: 120 });
  obs.retryMs = 50;
  obs.start();
  try {
    await sleep(450);
    assert.ok(conns >= 2, `expected reconnect after handshake timeout, got ${conns} connection(s)`);
    assert.equal(obs.connected, false);
  } finally {
    obs.stop();
    wss.close();
  }
});

test('N2: OBSClient closes socket after consecutive _call timeouts', async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const { port } = wss.address();
  let dropCalls = false;
  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: '5.5.0', rpcVersion: 1 } }));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.op === 1) ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
      else if (m.op === 6 && !dropCalls) {
        ws.send(JSON.stringify({ op: 7, d: { requestType: m.d.requestType, requestId: m.d.requestId, requestStatus: { result: true, code: 100 }, responseData: {} } }));
      }
    });
  });

  const obs = new OBSClient({ url: `ws://127.0.0.1:${port}`, password: '', callTimeoutMs: 60, maxTimeouts: 3, staleMs: 60000 });
  obs.retryMs = 500;
  let disconnected = 0;
  obs.on('disconnected', () => disconnected++);
  obs.start();
  try {
    await new Promise((r, rej) => {
      const t = setTimeout(() => rej(new Error('did not connect')), 1500);
      obs.once('connected', () => { clearTimeout(t); r(); });
    });
    dropCalls = true;
    await assert.rejects(() => obs.call('GetStats'), /timed out/);
    await assert.rejects(() => obs.call('GetStats'), /timed out/);
    await assert.rejects(() => obs.call('GetStats'), /timed out/);
    await sleep(100);
    assert.ok(disconnected >= 1, 'expected disconnected event after 3 consecutive timeouts');
    assert.equal(obs.connected, false);
  } finally {
    obs.stop();
    wss.close();
  }
});

test('N2: OBSClient end() ignores stale socket close after a newer socket is opened', () => {
  const obs = new OBSClient({ url: 'ws://127.0.0.1:1', password: '' });
  const fakeListeners = new Map();
  const makeWs = () => {
    const ev = new EventEmitter();
    return {
      readyState: 1,
      send() {},
      close() {},
      addEventListener(name, fn) { ev.on(name, fn); },
      emit(name, arg) { ev.emit(name, arg); },
    };
  };
  const oldWs = makeWs();
  const OrigWS = globalThis.WebSocket;
  let nextWs = oldWs;
  globalThis.WebSocket = class {
    constructor() { return nextWs; }
  };
  try {
    obs.start();
    obs.connected = true;
    obs.pending.set('1', { resolve() {}, reject() {} });
    const newWs = makeWs();
    nextWs = newWs;
    obs._connect();
    obs.connected = true;
    obs.pending.set('2', { resolve() {}, reject() {} });

    oldWs.emit('close', { code: 1006 });
    assert.equal(obs.connected, true, 'stale socket close must not clear new connection state');
    assert.equal(obs.pending.has('2'), true, 'stale socket close must not clear new pending calls');
    fakeListeners.clear();
  } finally {
    globalThis.WebSocket = OrigWS;
    obs.stop();
  }
});

test('N2: OBSClient _whenReady fails closed instead of returning true on persistent errors', async () => {
  const obs = new OBSClient({ url: 'ws://127.0.0.1:1', password: '', readyMs: 20 });
  let closed = false;
  const ws = { readyState: 1, close() { closed = true; } };
  obs.ws = ws;
  obs._call = async () => { throw new Error('code 207 not ready'); };
  await sleep(30);
  const ok = await obs._whenReady(ws);
  assert.equal(ok, false, '_whenReady must return false when readiness timeout expires');
  assert.equal(closed, true, '_whenReady must close the hung socket');
});

// ---------------- N3: ObsLogWatch same-file reconnect & WASAPI reset detection ----------------
test('N3: ObsLogWatch preserves audio buffering warning across same-process WS reconnect', () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'obslog-n3-'));
  const oldDir = process.env.ALLMIND_OBS_LOG_DIR;
  process.env.ALLMIND_OBS_LOG_DIR = dir;
  try {
    const file = path.join(dir, '2026-12-30 10-00-00.txt');
    fs.writeFileSync(file, '10:00:00.000: OBS started\n10:05:00.000: total audio buffering is now 960 milliseconds (source: Mic)\n');
    const obs = new EventEmitter();
    const w = new ObsLogWatch(obs);
    w._read();
    assert.equal(w.status().warn, true);
    assert.equal(w.status().ms, 960);

    // Same log file, WS disconnect/reconnect
    obs.emit('disconnected');
    obs.emit('connected');
    assert.equal(w.status().warn, true, 'must keep warn=true on same-process reconnect');
    assert.equal(w.status().ms, 960, 'must keep ms=960 on same-process reconnect');

    // New log file (new OBS process) resets to zero
    const file2 = path.join(dir, '2026-12-30 11-00-00.txt');
    fs.writeFileSync(file2, '11:00:00.000: OBS started\n');
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(file2, future, future);
    obs.emit('connected');
    assert.equal(w.status().warn, false);
    assert.equal(w.status().ms, 0);
  } finally {
    if (oldDir === undefined) delete process.env.ALLMIND_OBS_LOG_DIR; else process.env.ALLMIND_OBS_LOG_DIR = oldDir;
  }
});

test('N3: ObsLogWatch detects post-startup WASAPI audio device reset lines and ignores startup lines', () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'obslog-wasapi-'));
  const oldDir = process.env.ALLMIND_OBS_LOG_DIR;
  process.env.ALLMIND_OBS_LOG_DIR = dir;
  try {
    const file = path.join(dir, '2026-12-30 10-00-00.txt');
    fs.writeFileSync(file, "10:00:00.000: OBS started\n10:00:03.000: WASAPI: Device 'Speakers' reinitialized\n");
    const obs = new EventEmitter();
    const w = new ObsLogWatch(obs);
    w._read();
    assert.equal(w.status().audioReset, false, 'must ignore WASAPI lines in first 15s of startup');

    fs.appendFileSync(file, "10:30:12.000: WASAPI: Device 'Speakers' invalidated\n");
    w._read();
    assert.equal(w.status().audioReset, true, 'must flag post-startup WASAPI device invalidation');
  } finally {
    if (oldDir === undefined) delete process.env.ALLMIND_OBS_LOG_DIR; else process.env.ALLMIND_OBS_LOG_DIR = oldDir;
  }
});

// ---------------- N4: ChzzkSession.roll() race ----------------
test('N4: ChzzkSession.roll() closes next.sio and bails if active session changes during await', async () => {
  let closedNext = false;
  let resolveOpen;
  const open = {
    auth: { expiresAt: Date.now() + 60000, loginAt: 1 },
    loggedIn: () => true,
    accessToken: async () => 'tok',
    api: async () => ({}),
  };
  const sess = new ChzzkSession({ open, log: () => {} });
  sess.running = true;
  const orig = { sio: { close() {} }, sessionKey: 'k1', events: new Set(['chat']), onEnd: () => {} };
  sess.active = orig;
  sess._open = () => new Promise((r) => { resolveOpen = r; });

  const rollPromise = sess.roll();
  await sleep(10);
  // Active session dropped while _open() was in flight
  sess.active = null;
  resolveOpen({ sio: { close() { closedNext = true; } }, sessionKey: 'k2', events: new Set(['chat']), onEnd: null });

  await rollPromise; // must not throw TypeError
  assert.equal(closedNext, true, 'next.sio must be closed when active changed mid-roll');
  assert.equal(sess.active, null, 'must not overwrite active with orphaned session');
});

// ---------------- N5: config.flushState() + server exit hooks ----------------
test('N5: config.flushState() synchronously flushes pending debounced saves', () => {
  assert.equal(typeof configMod.flushState, 'function', 'flushState must be exported from src/config.js');
  const key = 'w1-flush-test';
  const file = path.join(process.env.ALLMIND_DATA, `${key}.json`);
  configMod.saveState(key, { ok: 42 });
  assert.equal(fs.existsSync(file), false, 'debounced write should not exist immediately');
  configMod.flushState();
  assert.equal(fs.existsSync(file), true, 'flushState must write pending value synchronously');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ok: 42 });
});

test('N5: src/server.js calls flushState on restart, quit, updater launch, and signals', () => {
  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/server.js'), 'utf8');
  assert.match(serverSrc, /flushState/, 'server.js must import and use flushState');
  assert.match(serverSrc, /function restart\(\)[\s\S]{0,400}flushState\(\)/, 'restart() must flushState()');
  assert.match(serverSrc, /function quit\(\)[\s\S]{0,300}flushState\(\)/, 'quit() must flushState()');
  assert.match(serverSrc, /SIGTERM[\s\S]{0,120}flushState/, 'SIGTERM handler must flushState()');
});

// ---------------- N6: YouTubeGuard afterTimer & stale live broadcast when off-air ----------------
test('N6: YouTubeGuard clears afterTimer on streaming start and ignores stale live broadcast off-air', async () => {
  const calls = [];
  const g = {
    auth: { tokens: { youtube: { refresh_token: 'rt' } } },
    has: (k) => k === 'youtube',
    on() {},
    api: async (method, p, opts) => {
      calls.push({ method, p, opts });
      if (p === '/youtube/v3/liveStreams') return { items: [{ status: { streamStatus: 'inactive' } }] };
      if (p === '/youtube/v3/liveBroadcasts' && method === 'GET' && opts?.query?.id === 'oldLive') {
        return { items: [{ id: 'oldLive', status: { lifeCycleStatus: 'live', privacyStatus: 'private' }, snippet: { title: 'old', description: '' }, contentDetails: { boundStreamId: 's1' } }] };
      }
      if (p === '/youtube/v3/liveBroadcasts' && method === 'GET' && opts?.query?.broadcastStatus === 'upcoming') {
        return { items: [] };
      }
      if (p === '/youtube/v3/liveBroadcasts/transition') {
        return { id: 'oldLive', status: { lifeCycleStatus: 'complete' } };
      }
      if (p === '/youtube/v3/liveBroadcasts' && method === 'POST') {
        return { id: 'fresh1', status: { lifeCycleStatus: 'ready', privacyStatus: 'private' }, snippet: { title: 'fresh', description: '' }, contentDetails: { boundStreamId: 's1', enableAutoStart: true } };
      }
      if (p === '/youtube/v3/liveBroadcasts/bind') {
        return { id: 'fresh1', status: { lifeCycleStatus: 'ready', privacyStatus: 'private' }, snippet: { title: 'fresh', description: '' }, contentDetails: { boundStreamId: 's1', enableAutoStart: true } };
      }
      return {};
    },
  };
  const yt = new YouTubeGuard(g, { youtube: { enabled: true, privacy: 'private', titleTemplate: '{title}' } }, { getTitle: () => 'Test', getFullTitle: () => '' });
  yt.st = { streamId: 's1', broadcastId: 'oldLive', made: ['oldLive'] };
  yt.streaming = false;

  const b = await yt.ensureReady('start');
  assert.equal(b.id, 'fresh1', 'must not reuse stale live broadcast when off-air');
  assert.ok(calls.some((c) => c.p === '/youtube/v3/liveBroadcasts/transition' && c.opts?.query?.broadcastStatus === 'complete' && c.opts?.query?.id === 'oldLive'),
    'must complete stale live broadcast when off-air');

  // Verify afterTimer is cleared on onStreaming(true)
  yt.onStreaming(true);
  yt.onStreaming(false);
  assert.ok(yt.afterTimer, 'afterTimer must be stored when stream stops');
  yt.onStreaming(true);
  assert.equal(yt.afterTimer, null, 'afterTimer must be cleared when stream starts again');
  yt.onStreaming(false);
  clearTimeout(yt.afterTimer);
  yt.afterTimer = null;
});

// ---------------- N7: Drive 401 refresh & missing Location + Markers _recover cross-check ----------------
test('N7: DriveUploader refreshes token once on resumable-init 401 and errors cleanly on missing Location', async () => {
  let initCalls = 0;
  let tokenRefreshes = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/token') {
      tokenRefreshes++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: `fresh-${tokenRefreshes}`, expires_in: 3600 }));
      return;
    }
    if (req.url.startsWith('/drive/v3/files/folder12345')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'folder12345', name: 'Allmind', mimeType: 'application/vnd.google-apps.folder', trashed: false, capabilities: { canAddChildren: true } }));
      return;
    }
    if (req.url.startsWith('/upload/drive/v3/files')) {
      initCalls++;
      if (initCalls === 1) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid Credentials' } }));
        return;
      }
      // 200 without Location header
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const g = new Google({ google: { clientId: 'c', clientSecret: 's', apiBase: base, uploadBase: `${base}/upload`, tokenUrl: `${base}/token` } });
    g.auth = { tokens: { drive: { refresh_token: 'rt', access_token: 'stale-tok', expires_at: Date.now() + 3600000, scope: 'https://www.googleapis.com/auth/drive' } } };
    const drive = new DriveUploader(g, { drive: { enabled: true, folder: 'folder12345' } }, { busy: () => false });
    const tmpVid = path.join(tmpRoot, 'rec-n7.mp4');
    fs.writeFileSync(tmpVid, Buffer.alloc(1024, 1));
    const item = { id: 'v1', kind: 'video', local: tmpVid, base: 'rec-n7', name: 'rec-n7.mp4', size: 1024, mime: 'video/mp4', status: 'waiting', at: Date.now() };
    await assert.rejects(() => drive._upload(item), /위치|Location|세션 주소/);
    assert.equal(initCalls, 2, 'must retry resumable init once after 401 refresh');
    assert.equal(tokenRefreshes, 1, 'must refresh token once on 401');
  } finally {
    server.close();
  }
});

test('N7: Markers._recover ignores crashed earlier recording when a new recording starts', () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'markers-n7-'));
  const oldVideo = path.join(dir, 'part2.mp4');
  fs.writeFileSync(oldVideo, Buffer.alloc(100));
  const oldTime = Date.now() - 10 * 60000;
  fs.utimesSync(oldVideo, new Date(oldTime), new Date(oldTime));

  const oldTmp = path.join(dir, 'vodscout-markers-20261230-100000.json');
  fs.writeFileSync(oldTmp, JSON.stringify({
    format: 'vodscout-markers',
    version: 2,
    recording: { file: 'part2.mp4', started_at: new Date(oldTime).toISOString(), duration: 60 },
    markers: [{ t: 10, label: 'old mark' }],
    chat: [{ t: 5, type: 'chat', nick: 'a', role: 'viewer', text: 'old chat' }],
    allmind: { part: 2, output: oldTime, obs_offset: 0, video: oldVideo, was_live: true },
  }));
  fs.utimesSync(oldTmp, new Date(oldTime + 60000), new Date(oldTime + 60000));

  const obs = Object.assign(new EventEmitter(), { connected: true, call: async () => ({}) });
  const m = new Markers(obs, {});
  const r = {
    startedAt: new Date(Date.now() - 5000), // new recording started 5 s ago
    activeMs: 5000,
    dir,
    marks: [],
    chat: [],
    part: 1,
    outputPath: null,
  };
  m._recover(r);
  assert.equal(r.marks.length, 0, 'must not adopt marks from an earlier crashed recording');
  assert.equal(r.outputPath, null, 'must not adopt old part2.mp4 onto new recording');
});

// ---------------- N11: Tailscale refresh & EventSource CLOSED reconnect ----------------
test('N11: src/server.js refreshes Tailscale periodically or on *.ts.net guard miss', () => {
  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/server.js'), 'utf8');
  const schedStart = serverSrc.indexOf('const scheduleTailscale = () =>');
  const schedEnd = serverSrc.indexOf('scheduleTailscale();', schedStart);
  assert.ok(schedStart > 0 && schedEnd > schedStart);
  const schedBlock = serverSrc.slice(schedStart, schedEnd);
  assert.match(schedBlock, /5 \* 60000|10 \* 60000|600000|300000/, 'scheduleTailscale must keep refreshing periodically even after TS.name is found');
  assert.match(serverSrc, /\.ts\.net[\s\S]{0,120}refreshTailscale/, 'hostAllowed/guard must trigger rate-limited refreshTailscale on *.ts.net miss');
});

test('N11: public/app.js reconnects immediately when EventSource.readyState === EventSource.CLOSED', () => {
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'public/app.js'), 'utf8');
  const idx = appSrc.indexOf('function connectEvents()');
  assert.ok(idx > 0);
  const block = appSrc.slice(idx, idx + 2800);
  assert.match(block, /EventSource\.CLOSED/, 'sseStaleTimer and checkWake must check EventSource.CLOSED');
});

// ---------------- N12: ApiV1 timer/error/destroy cleanup ----------------
test('N12: ApiV1 cleans up ping timer on renew(), slow-client drop, and res error', () => {
  const api = new ApiV1({ dataDir: path.join(tmpRoot, 'api-n12'), log: () => {} });
  const req = new EventEmitter();
  let destroyed = false;
  let ended = false;
  const res = Object.assign(new EventEmitter(), {
    writableLength: 0,
    writeHead() {},
    write() { return true; },
    end() { ended = true; },
    destroy() { destroyed = true; },
  });
  api.attach(req, res, 'test-client', {});
  assert.equal(api.clients.size, 1);
  const c = [...api.clients][0];
  assert.ok(c.ping, 'client record must store ping timer');
  assert.equal(typeof c.done, 'function', 'client record must store done cleanup');

  // res error cleans up
  res.emit('error', new Error('ECONNRESET'));
  assert.equal(api.clients.size, 0, 'res error must remove client');

  // renew destroys client
  api.attach(req, res, 'test-client-2', {});
  api.renew();
  assert.equal(api.clients.size, 0);
  assert.equal(destroyed, true, 'renew() must destroy() client socket');
  assert.equal(ended, false);
});

// ---------------- N13: ObsPanel disconnect & 15s timeout cleanup ----------------
test('N13: ObsPanel resets all transient flags on disconnect and clears starting on 15s timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const obs = Object.assign(new EventEmitter(), { connected: true, call: async () => ({}) });
  const panel = new ObsPanel(obs);
  let failedEvents = 0;
  panel.on('stream-failed', () => failedEvents++);

  await panel.output('stream', 'start');
  assert.equal(panel.stream.busy, true);
  assert.equal(panel.stream.starting, true);

  t.mock.timers.tick(15000);
  assert.equal(panel.stream.busy, false);
  assert.equal(panel.stream.starting, false, '15s fallback timeout must clear starting');

  obs.emit('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
  assert.equal(failedEvents, 0, 'late STOPPED after 15s timeout must not emit stream-failed');

  // Disconnect resets all transient flags
  panel.stream = { active: true, reconnecting: true, busy: true, starting: true };
  panel.record = { active: true, paused: true, busy: true };
  obs.emit('disconnected');
  assert.deepEqual(panel.stream, { active: false, reconnecting: false, busy: false, starting: false });
  assert.deepEqual(panel.record, { active: false, paused: false, busy: false });
});

// ---------------- N16: GET /api/events res.on('close') ----------------
test('N16: src/server.js GET /api/events cleans up on res close', () => {
  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/server.js'), 'utf8');
  const start = serverSrc.indexOf("clients.add(res);");
  assert.ok(start > 0);
  const block = serverSrc.slice(start, start + 250);
  assert.ok(block.includes("res.on('close'"), 'GET /api/events must register res.on(close)');
});

// ---------------- behaviour around the fixes ----------------
test('N6: off-air live broadcast that is still being fed is kept, not ended', async () => {
  const calls = [];
  const g = {
    auth: { tokens: { youtube: { refresh_token: 'rt' } } },
    has: (k) => k === 'youtube',
    on() {},
    api: async (method, p) => {
      calls.push(p);
      if (p === '/youtube/v3/liveStreams') return { items: [{ status: { streamStatus: 'active' } }] };
      if (p === '/youtube/v3/liveBroadcasts' && method === 'GET') return { items: [{ id: 'oldLive', status: { lifeCycleStatus: 'live', privacyStatus: 'private' }, snippet: { title: 't' }, contentDetails: { boundStreamId: 's1' } }] };
      return {};
    },
  };
  const yt = new YouTubeGuard(g, { youtube: { privacy: 'private' } }, { getTitle: () => 'T' });
  yt.st = { streamId: 's1', broadcastId: 'oldLive', made: ['oldLive'] };
  assert.equal((await yt.ensureReady('start')).id, 'oldLive');
  assert.ok(!calls.includes('/youtube/v3/liveBroadcasts/transition'));
});

test('N7: Markers._recover still adopts the file of a recording that is being written', () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'markers-live-'));
  const video = path.join(dir, 'now.mp4');
  fs.writeFileSync(video, Buffer.alloc(100));
  const start = new Date(Date.now() - 10 * 60000);
  const tmp = path.join(dir, 'vodscout-markers-20261230-100000.json');
  fs.writeFileSync(tmp, JSON.stringify({ format: 'vodscout-markers', recording: { started_at: start.toISOString(), duration: 60 }, markers: [{ t: 10 }], allmind: { part: 1, video } }));
  fs.utimesSync(tmp, start, start); // quiet for a while: nothing new to save
  const m = new Markers(Object.assign(new EventEmitter(), { connected: false }), {});
  const r = { startedAt: start, activeMs: 10 * 60000, dir, marks: [], chat: [], part: 1, outputPath: null };
  m._recover(r);
  assert.equal(r.marks.length, 1);
  assert.equal(r.outputPath, video);
});

test('N7: an idle reconnect finalizes an orphaned recording and hands it on', async () => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'markers-orphan-'));
  const video = path.join(dir, 'crashed.mp4');
  fs.writeFileSync(video, Buffer.alloc(100));
  const start = new Date(Date.now() - 20 * 60000);
  const end = new Date(Date.now() - 10 * 60000);
  const tmp = path.join(dir, 'vodscout-markers-20261230-100000.json');
  fs.writeFileSync(tmp, JSON.stringify({ format: 'vodscout-markers', recording: { started_at: start.toISOString(), duration: 600 }, markers: [{ t: 10 }], allmind: { part: 1, video, was_live: true } }));
  for (const f of [tmp, video]) fs.utimesSync(f, end, end);
  const obs = Object.assign(new EventEmitter(), {
    connected: false,
    call: async (req) => (req === 'GetRecordDirectory' ? { recordDirectory: dir } : { outputActive: false }),
  });
  const m = new Markers(obs, {});
  const found = [];
  m.on('orphan', (o) => found.push(o));
  await m._sync();
  assert.equal(found.length, 1);
  assert.equal(found[0].wasLive, true);
  assert.equal(found[0].markersFile, path.join(dir, 'crashed.markers.json'));
  assert.equal(fs.existsSync(tmp), false);
  const j = JSON.parse(fs.readFileSync(found[0].markersFile, 'utf8'));
  assert.equal(j.recording.file, 'crashed.mp4');
  assert.equal(j.allmind, undefined);
});

test('N1: the /api/stream handler writes whole frames, skips while full, drops a stalled reader and unsubscribes', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const src = fs.readFileSync(path.join(REPO_ROOT, 'src/server.js'), 'utf8');
  const block = src.slice(src.indexOf("if (key === 'GET /api/stream')"), src.indexOf("if (key === 'GET /api/frame')"));
  const handler = new Function('key', 'req', 'res', 'url', 'feeds', block);
  let push;
  let unsubs = 0;
  const feeds = { donation: { subscribe: (fn) => { push = fn; return () => { unsubs++; }; } } };
  const writes = [];
  let destroyed = false;
  const res = Object.assign(new EventEmitter(), {
    writableLength: 0,
    writeHead() {},
    write(b) { writes.push(Buffer.from(b)); return writes.length === 1; }, // full from the first frame on
    destroy() { destroyed = true; this.emit('close'); },
  });
  const req = new EventEmitter();
  handler('GET /api/stream', req, res, new URL('http://x/api/stream?src=donation'), feeds);

  const frame = { type: 'image/jpeg', buf: Buffer.from('FRAME') };
  push(frame);
  push(frame);
  assert.equal(writes.length, 2, 'one write for the frame, the next skipped while the buffer is full');
  assert.equal(writes[1].toString(), 'Content-Type: image/jpeg\r\nContent-Length: 5\r\n\r\nFRAME\r\n--sdframe\r\n');
  t.mock.timers.tick(30000);
  assert.equal(destroyed, false);
  t.mock.timers.tick(5000);
  assert.equal(destroyed, true, 'a reader that never drains is dropped');
  req.emit('close');
  assert.equal(unsubs, 1, 'unsubscribed exactly once');
});

// ---------------- review fix round 1 ----------------
const markersFixture = (name) => {
  const dir = fs.mkdtempSync(path.join(tmpRoot, `${name}-`));
  const ago = (ms) => new Date(Date.now() - ms);
  const write = (video, { startedAgo = 10 * 60000, quietAgo = 10 * 60000, part = 1 } = {}) => {
    const file = path.join(dir, video);
    fs.writeFileSync(file, Buffer.alloc(100));
    const tmp = path.join(dir, 'vodscout-markers-20261230-100000.json');
    fs.writeFileSync(tmp, JSON.stringify({ format: 'vodscout-markers', recording: { started_at: ago(startedAgo).toISOString(), duration: 60 }, markers: [{ t: 10 }], allmind: { part, video: file, was_live: true } }));
    for (const f of [tmp, file]) fs.utimesSync(f, ago(quietAgo), ago(quietAgo));
    return { video: file, tmp };
  };
  return { dir, write };
};
const pausedRec = (dir) => ({ startedAt: new Date(Date.now() - 5000), activeMs: 5000, dir, marks: [], chat: [], part: 1, outputPath: null, paused: true });
const idleObs = (dir) => Object.assign(new EventEmitter(), {
  connected: true,
  recording: false,
  async call(req) { return req === 'GetRecordDirectory' ? { recordDirectory: dir } : { outputActive: this.recording }; },
});

for (const quietAgo of [10 * 60000, 30000]) {
  test(`F1: a paused new recording never takes a crashed recording's file (${quietAgo / 1000} s old)`, () => {
    const { dir, write } = markersFixture('paused-crash');
    write('part2.mp4', { startedAgo: quietAgo, quietAgo, part: 2 });
    fs.writeFileSync(path.join(dir, 'new.mp4'), Buffer.alloc(10)); // what is being recorded (paused) now
    const m = new Markers(Object.assign(new EventEmitter(), { connected: false }), {});
    const r = pausedRec(dir);
    m._recover(r);
    assert.equal(r.outputPath, null);
    assert.equal(r.part, 1);
    assert.equal(r.marks.length, 0);
  });
}

test('F1: a paused recording still picks its own file up', () => {
  const { dir, write } = markersFixture('paused-own');
  const { video } = write('long-pause.mp4');
  const m = new Markers(Object.assign(new EventEmitter(), { connected: false }), {});
  const r = pausedRec(dir);
  m._recover(r);
  assert.equal(r.outputPath, video);
  assert.equal(r.marks.length, 1);
});

test('F2: an orphan too young to judge is swept again later, without another reconnect', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { dir, write } = markersFixture('young');
  const { tmp } = write('just-crashed.mp4', { startedAgo: 60000, quietAgo: 10000 });
  const m = new Markers(idleObs(dir), {});
  const found = [];
  m.on('orphan', (o) => found.push(o));
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  await m._sync();
  assert.equal(found.length, 0);
  t.mock.timers.tick(100000);
  await settle();
  assert.equal(found.length, 1);
  assert.equal(fs.existsSync(tmp), false);
});

for (const [why, cancel] of [['a new recording', (m) => m._begin({ outputPath: path.join(tmpRoot, 'x.mp4') })], ['close()', (m) => m.close()]]) {
  test(`F2: the delayed sweep is cancelled by ${why}`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    const { dir, write } = markersFixture('young-cancel');
    const { tmp } = write('just-crashed.mp4', { startedAgo: 60000, quietAgo: 10000 });
    const m = new Markers(idleObs(dir), {});
    await m._sync();
    await cancel(m);
    let swept = false;
    m._sweepOrphans = async () => { swept = true; };
    t.mock.timers.tick(100000);
    assert.equal(swept, false);
    assert.equal(fs.existsSync(tmp), true);
    m._stopTimer();
  });
}

for (const [what, answer] of [['an empty list', { items: [] }], ['no status', { items: [{}] }], ['an empty body', {}]]) {
  test(`F3: a live broadcast is not completed when the stream lookup returns ${what}`, async () => {
    const calls = [];
    const g = {
      auth: { tokens: { youtube: { refresh_token: 'rt' } } },
      has: () => true,
      on() {},
      api: async (method, p) => {
        calls.push(p);
        if (p === '/youtube/v3/liveStreams') return answer;
        if (p === '/youtube/v3/liveBroadcasts' && method === 'GET') return { items: [{ id: 'oldLive', status: { lifeCycleStatus: 'live', privacyStatus: 'private' }, snippet: { title: 't' }, contentDetails: { boundStreamId: 's1' } }] };
        return {};
      },
    };
    const yt = new YouTubeGuard(g, { youtube: { privacy: 'private' } }, { getTitle: () => 'T' });
    yt.st = { streamId: 's1', broadcastId: 'oldLive', made: ['oldLive'] };
    assert.equal((await yt.ensureReady('start'))?.id, 'oldLive');
    assert.ok(!calls.includes('/youtube/v3/liveBroadcasts/transition'));
  });
}

test('F4: /api/stream keeps a slow reader that is still taking bytes, and drops it once it stops', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const src = fs.readFileSync(path.join(REPO_ROOT, 'src/server.js'), 'utf8');
  const block = src.slice(src.indexOf("if (key === 'GET /api/stream')"), src.indexOf("if (key === 'GET /api/frame')"));
  const handler = new Function('key', 'req', 'res', 'url', 'feeds', block);
  let push;
  const feeds = { donation: { subscribe: (fn) => { push = fn; return () => {}; } } };
  const got = [];
  let destroyed = false;
  let needDrain = false;
  const res = Object.assign(new EventEmitter(), {
    writableLength: 0,
    writeHead() {},
    write(b) { got.push(Buffer.from(b)); this.writableLength += b.length; needDrain = this.writableLength > 16384; return !needDrain; },
    destroy() { destroyed = true; this.emit('close'); },
  });
  handler('GET /api/stream', new EventEmitter(), res, new URL('http://x/api/stream?src=donation'), feeds);
  const frame = { type: 'image/jpeg', buf: Buffer.alloc(600 * 1024, 7) };
  const run = (seconds, bytesPerSecond) => {
    for (let i = 0; i < seconds && !destroyed; i++) {
      t.mock.timers.tick(1000);
      res.writableLength = Math.max(0, res.writableLength - bytesPerSecond);
      if (needDrain && !res.writableLength) { needDrain = false; res.emit('drain'); }
    }
  };
  push(frame);
  run(70, 10 * 1024); // about a minute for this one frame
  assert.equal(destroyed, false, 'slow but steady reading');
  const whole = Buffer.concat([Buffer.from(`Content-Type: image/jpeg\r\nContent-Length: ${frame.buf.length}\r\n\r\n`), frame.buf, Buffer.from('\r\n--sdframe\r\n')]);
  assert.ok(Buffer.concat(got.slice(1)).equals(whole), 'the frame arrives whole and in order');
  push(frame);
  run(40, 0);
  assert.equal(destroyed, true, 'no progress for 30 s');
});

test('F4: app.js does not reconnect while a large frame is still arriving', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
  const app = fs.readFileSync(path.join(REPO_ROOT, 'public/app.js'), 'utf8');
  const block = app.slice(app.indexOf('const enc = new TextEncoder();'), app.indexOf('// is this panel on screen right now?'));
  const feeds = [];
  const fetchFake = async (url, { signal }) => {
    const f = { queue: [], wake: null };
    f.send = (bytes) => { f.queue.push(bytes); f.wake?.(); };
    signal.addEventListener('abort', () => f.wake?.());
    feeds.push(f);
    return { ok: true, body: { getReader: () => ({ async read() {
      while (!f.queue.length) { if (signal.aborted) throw new Error('aborted'); await new Promise((ok) => { f.wake = ok; }); }
      return { value: f.queue.shift(), done: false };
    } }) } };
  };
  const el = { getContext: () => ({ fillRect() {}, drawImage() {} }), style: {} };
  const makeMirror = new Function('$', 'document', 'S', 'pref', 'fetch', 'createImageBitmap', 'console', `${block}\nreturn makeMirror;`)(
    () => el, { hidden: false, body: { classList: { contains: () => false } } }, { obs: { connected: true } }, { get: () => false },
    fetchFake, async () => ({ width: 1, height: 1 }), { warn() {} });
  const m = makeMirror({ img: 'i', empty: 'e', src: 'program', active: () => true, missing: '' });
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
  const bytes = (s) => new TextEncoder().encode(s);
  m.sync();
  await settle();
  feeds[0].send(bytes('--sdframe\r\nContent-Type: image/jpeg\r\nContent-Length: 2\r\n\r\nab\r\n--sdframe\r\n'));
  await settle();
  feeds[0].send(bytes('Content-Type: image/jpeg\r\nContent-Length: 400\r\n\r\n'));
  await settle();
  for (let i = 0; i < 8; i++) { t.mock.timers.tick(4000); feeds[0].send(new Uint8Array(40)); await settle(); }
  assert.equal(feeds.length, 1, 'still the same response after 32 s of a slow frame');
  t.mock.timers.tick(14000);
  await settle();
  assert.equal(feeds.length, 2, 'silence does reconnect');
  m.on = false;
});

// ---------------- review fix round 2 ----------------
for (const name of ['Replay analysis.mp4', '리플레이 리뷰.mkv', 'Replay 2026-12-30 10-05-00.mp4']) {
  test(`G2: a later video counts whatever its name ("${name}")`, () => {
    const { dir, write } = markersFixture('replay-title');
    write('crashed.mp4');
    fs.writeFileSync(path.join(dir, name), Buffer.alloc(10)); // may well be the paused recording itself
    const m = new Markers(Object.assign(new EventEmitter(), { connected: false }), {});
    const r = pausedRec(dir);
    m._recover(r);
    assert.equal(r.outputPath, null);
    assert.equal(r.marks.length, 0);
  });
}

test('G3: an orphan set aside by a new recording is swept after that recording stops', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { dir, write } = markersFixture('young-then-record');
  const { tmp } = write('just-crashed.mp4', { startedAgo: 60000, quietAgo: 10000 });
  const obs = idleObs(dir);
  const m = new Markers(obs, {});
  const found = [];
  m.on('orphan', (o) => found.push(o));
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  await m._sync();
  const outputPath = path.join(dir, 'next.mp4');
  obs.recording = true;
  await m._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath });
  t.mock.timers.tick(200000);
  await settle();
  assert.equal(found.length, 0, 'left alone while recording');
  obs.recording = false;
  await m._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED', outputPath });
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(found.length, 1);
  assert.equal(fs.existsSync(tmp), false);
  m.close();
});

test('G1: app.js waits for a slow first frame while its bytes keep arriving', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
  const app = fs.readFileSync(path.join(REPO_ROOT, 'public/app.js'), 'utf8');
  const block = app.slice(app.indexOf('const enc = new TextEncoder();'), app.indexOf('// is this panel on screen right now?'));
  const feeds = [];
  const fetchFake = async (url, { signal }) => {
    const f = { url, queue: [], wake: null };
    f.send = (bytes) => { f.queue.push(bytes); f.wake?.(); };
    signal.addEventListener('abort', () => f.wake?.());
    feeds.push(f);
    return { ok: true, body: { getReader: () => ({ async read() {
      while (!f.queue.length) { if (signal.aborted) throw new Error('aborted'); await new Promise((ok) => { f.wake = ok; }); }
      return { value: f.queue.shift(), done: false };
    } }) } };
  };
  const el = { getContext: () => ({ fillRect() {}, drawImage() {} }), style: {} };
  const makeMirror = new Function('$', 'document', 'S', 'pref', 'fetch', 'createImageBitmap', 'console', `${block}\nreturn makeMirror;`)(
    () => el, { hidden: false, body: { classList: { contains: () => false } } }, { obs: { connected: true } }, { get: () => false },
    fetchFake, async () => ({ width: 1, height: 1 }), { warn() {} });
  const m = makeMirror({ img: 'i', empty: 'e', src: 'program', active: () => true, missing: '' });
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
  m.sync();
  await settle();
  feeds[0].send(new TextEncoder().encode('--sdframe\r\nContent-Type: image/jpeg\r\nContent-Length: 400\r\n\r\n'));
  await settle();
  for (let i = 0; i < 8; i++) { t.mock.timers.tick(2000); feeds[0].send(new Uint8Array(40)); await settle(); }
  assert.equal(m.mode, 'stream', 'still streaming after 16 s of a slow first frame');
  assert.equal(feeds.length, 1);
  feeds[0].send(new Uint8Array(80));
  await settle();
  assert.equal(m.frames, 1, 'the first frame arrives');
  m.on = false;
});

test('G1: app.js still falls back to polling when the first frame stops arriving', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 1_000_000 });
  const app = fs.readFileSync(path.join(REPO_ROOT, 'public/app.js'), 'utf8');
  const block = app.slice(app.indexOf('const enc = new TextEncoder();'), app.indexOf('// is this panel on screen right now?'));
  let push;
  const fetchFake = async (url, { signal }) => ({ ok: true, body: { getReader: () => ({ read: () => new Promise((ok, fail) => {
    push = (value) => ok({ value, done: false });
    signal.addEventListener('abort', () => fail(new Error('aborted')));
  }) }) } });
  const el = { getContext: () => ({}), style: {} };
  const makeMirror = new Function('$', 'document', 'S', 'pref', 'fetch', 'createImageBitmap', 'console', `${block}\nreturn makeMirror;`)(
    () => el, { hidden: false, body: { classList: { contains: () => false } } }, { obs: { connected: true } }, { get: () => false },
    fetchFake, async () => ({ width: 1, height: 1 }), { warn() {} });
  const m = makeMirror({ img: 'i', empty: 'e', src: 'program', active: () => true, missing: '' });
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
  m.sync();
  await settle();
  push(new Uint8Array(40));
  await settle();
  t.mock.timers.tick(9000);
  await settle();
  assert.equal(m.mode, 'poll');
  m.on = false;
});
