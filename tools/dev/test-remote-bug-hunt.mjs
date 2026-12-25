// Regression tests for Part 3 remote bug hunt (F3).
// Runs in-process with node:test (no port 8080, no real network/OBS/Google/Chzzk).
//   node --test tools/dev/test-remote-bug-hunt.mjs
import test, { beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-f3-'));
process.env.ALLMIND_DATA = DATA;

const { YouTubeGuard } = await import('../../src/youtube.js');
const { Chzzk } = await import('../../src/chzzk.js');
const { ChzzkOpen } = await import('../../src/chzzkopen.js');
const { Studio } = await import('../../src/studio.js');
const { ObsPanel } = await import('../../src/obspanel.js');
const { ChzzkRemote } = await import('../../src/remote.js');
const { createReqIdDeduper } = await import('../../src/reqid.js');
const { createSseHub } = await import('../../src/sse.js');

const origLog = console.log;
const _origSetInterval = globalThis.setInterval;
const _timers = [];
globalThis.setInterval = (...args) => { const h = _origSetInterval(...args); _timers.push(h); return h; };
beforeEach(() => { console.log = () => {}; });
after(() => {
  for (const h of _timers) clearInterval(h);
  globalThis.setInterval = _origSetInterval;
  console.log = origLog;
  fs.rmSync(DATA, { recursive: true, force: true });
});

const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// -------- Helper: fake Google API for YouTubeGuard --------
function makeFakeGoogle() {
  let seq = 0;
  const broadcasts = new Map();
  const streams = new Map();
  const calls = [];
  const g = Object.assign(new EventEmitter(), {
    auth: { channelId: 'UCtest', account: 'test@example.com' },
    has: () => true,
    broadcasts,
    streams,
    calls,
    transitionHook: null,
    async api(method, p, { query = {}, body } = {}) {
      calls.push({ method, p, query, body });
      if (method === 'POST' && p === '/youtube/v3/liveStreams') {
        const s = { id: `S${++seq}`, snippet: body.snippet, cdn: { ingestionInfo: { ingestionAddress: 'rtmp://x', streamName: 'k' } }, status: { streamStatus: 'active' } };
        streams.set(s.id, s);
        return s;
      }
      if (method === 'GET' && p === '/youtube/v3/liveStreams') {
        const s = streams.get(query.id);
        return { items: s ? [s] : [] };
      }
      if (method === 'POST' && p === '/youtube/v3/liveBroadcasts') {
        const b = {
          id: `B${++seq}`,
          snippet: { ...body.snippet },
          status: { ...body.status, lifeCycleStatus: 'ready' },
          contentDetails: { ...body.contentDetails, boundStreamId: '' },
        };
        broadcasts.set(b.id, b);
        return structuredClone(b);
      }
      if (method === 'GET' && p === '/youtube/v3/liveBroadcasts') {
        if (query.id) {
          const b = broadcasts.get(query.id);
          return { items: b ? [structuredClone(b)] : [] };
        }
        const all = [...broadcasts.values()];
        if (query.broadcastStatus === 'active') return { items: all.filter((x) => x.status.lifeCycleStatus === 'live').map((x) => structuredClone(x)) };
        if (query.broadcastStatus === 'upcoming') return { items: all.filter((x) => x.status.lifeCycleStatus === 'ready' || x.status.lifeCycleStatus === 'created').map((x) => structuredClone(x)) };
        return { items: all.map((x) => structuredClone(x)) };
      }
      if (method === 'POST' && p === '/youtube/v3/liveBroadcasts/bind') {
        const b = broadcasts.get(query.id);
        if (!b) throw new Error('not found');
        b.contentDetails.boundStreamId = query.streamId;
        return structuredClone(b);
      }
      if (method === 'PUT' && p === '/youtube/v3/liveBroadcasts') {
        const b = broadcasts.get(body.id);
        if (!b) throw new Error('not found');
        if (body.status) b.status = { ...b.status, ...body.status };
        if (body.snippet) b.snippet = { ...b.snippet, ...body.snippet };
        return structuredClone(b);
      }
      if (method === 'DELETE' && p === '/youtube/v3/liveBroadcasts') {
        broadcasts.delete(query.id);
        return {};
      }
      if (method === 'POST' && p === '/youtube/v3/liveBroadcasts/transition') {
        if (g.transitionHook) return g.transitionHook(query, broadcasts.get(query.id));
        const b = broadcasts.get(query.id);
        if (!b) throw new Error('not found');
        b.status.lifeCycleStatus = query.broadcastStatus;
        return structuredClone(b);
      }
      throw new Error(`unhandled ${method} ${p}`);
    },
  });
  return g;
}

// -------- Finding 3: Studio.setMicMuted is idempotent --------
test('Finding 3: Studio.setMicMuted is idempotent and does not toggle back on repeat', async () => {
  const calls = [];
  const obs = Object.assign(new EventEmitter(), {
    connected: false,
    async call(req, params) {
      calls.push({ req, params });
      if (req === 'GetSceneList') return { scenes: [{ sceneName: 'Main', sceneIndex: 0 }], currentProgramSceneName: 'Main' };
      if (req === 'GetSpecialInputs') return { mic1: 'Mic' };
      if (req === 'GetInputMute') return { inputMuted: false };
      if (req === 'SetInputMute') return {};
      if (req === 'ToggleInputMute') return { inputMuted: true };
      return {};
    },
  });
  const studio = new Studio(obs, { mic: 'Mic' });
  await studio._loadMic();
  assert.equal(studio.mic.ok, true);
  assert.equal(studio.mic.muted, false);
  assert.equal(typeof studio.setMicMuted, 'function', 'Studio.setMicMuted should exist');
  const r1 = await studio.setMicMuted(true);
  const r2 = await studio.setMicMuted(true);
  assert.equal(r1, true);
  assert.equal(r2, true);
  assert.equal(studio.mic.muted, true);
  assert.equal(calls.filter((c) => c.req === 'SetInputMute').length, 1, 'second call with same muted state should be a no-op');
});

// -------- Finding 4: YouTubeGuard.check() recovers from complete/revoked broadcast --------
test('Finding 4: YouTubeGuard.check() creates a new broadcast when watched one is complete and nothing else is live', async () => {
  fs.rmSync(path.join(DATA, 'youtube.json'), { force: true });
  const g = makeFakeGoogle();
  const yt = new YouTubeGuard(g, { youtube: { privacy: 'private' } }, { getTitle: () => '테스트' });
  await yt.createKey();
  const oldId = yt.st.broadcastId;
  g.broadcasts.get(oldId).status.lifeCycleStatus = 'complete';
  yt.streaming = true;
  yt.liveSince = 0;

  await yt.check();

  assert.notEqual(yt.st.broadcastId, oldId, 'should have replaced the complete broadcast');
  assert.equal(g.broadcasts.get(yt.st.broadcastId)?.status.lifeCycleStatus, 'ready');
});

test('Finding 4: YouTubeGuard.check() rate-limits recovery attempts after complete broadcast', async () => {
  fs.rmSync(path.join(DATA, 'youtube.json'), { force: true });
  const g = makeFakeGoogle();
  const yt = new YouTubeGuard(g, { youtube: { privacy: 'private' } }, { getTitle: () => '테스트' });
  await yt.createKey();
  const oldId = yt.st.broadcastId;
  g.broadcasts.get(oldId).status.lifeCycleStatus = 'complete';
  yt.streaming = true;
  yt.liveSince = 0;

  await yt.check();
  const secondId = yt.st.broadcastId;
  assert.notEqual(secondId, oldId);

  // Immediately complete again — rate limit must prevent spamming a third broadcast right away
  g.broadcasts.get(secondId).status.lifeCycleStatus = 'complete';
  yt.liveSince = 0;
  await yt.check();
  assert.equal(yt.st.broadcastId, secondId, 'second immediate recovery should be rate-limited');
});

// -------- Finding 5: leftover split part (enableAutoStart: false) --------
test('Finding 5: off-air ensureReady replaces a tracked broadcast with enableAutoStart=false', async () => {
  fs.rmSync(path.join(DATA, 'youtube.json'), { force: true });
  const g = makeFakeGoogle();
  const yt = new YouTubeGuard(g, { youtube: { privacy: 'private' } }, { getTitle: () => '테스트' });
  await yt.createKey();
  const part = await yt._create({ title: '2부', autoStart: false, track: true });
  assert.equal(g.broadcasts.get(part.id).contentDetails.enableAutoStart, false);

  yt.streaming = false;
  await yt.ensureReady('after failed split');

  const cur = g.broadcasts.get(yt.st.broadcastId);
  assert.notEqual(yt.st.broadcastId, part.id, 'leftover autoStart=false part must not remain standby');
  assert.equal(cur.contentDetails.enableAutoStart, true);
});

test('Finding 5: on-air check() retries transitioning a tracked autoStart=false part to live', async () => {
  fs.rmSync(path.join(DATA, 'youtube.json'), { force: true });
  const g = makeFakeGoogle();
  const yt = new YouTubeGuard(g, { youtube: { privacy: 'private' } }, { getTitle: () => '테스트' });
  await yt.createKey();
  const part = await yt._create({ title: '2부', autoStart: false, track: true });
  yt.streaming = true;
  yt.liveSince = 0;

  await yt.check();

  assert.equal(g.broadcasts.get(part.id).status.lifeCycleStatus, 'live', 'check() should retry transitioning part to live');
  assert.equal(yt.alert, null);
});

// -------- Finding 7: Official mode donation session tolerance --------
test('Finding 7: official mode keeps donations when obsStart drifts by a few seconds on reconnect', async () => {
  fs.rmSync(path.join(DATA, 'donations.json'), { force: true });
  const startedAt = Date.now() - 3600 * 1000;
  let obsLive = { live: true, startedAt };
  const chzzk = new Chzzk({ chzzk: { channelId: 'a'.repeat(32), pollSeconds: 3600, apiBase: 'http://127.0.0.1:9' } });
  chzzk.attachOfficial(Object.assign(new EventEmitter(), {
    channelId: 'a'.repeat(32),
    usable: () => true,
    status: () => ({ state: 'connected' }),
    missing: new Set(),
    open: { auth: { channelName: 'Tester' } },
  }));
  chzzk.obsLive = () => obsLive;
  chzzk.settingFn = async () => ({ title: 'Test', category: null });

  await chzzk._pollOfficial();
  chzzk.donations = [{ key: 'd1', nick: 'User', amount: 1000 }];
  chzzk._saveDonations();

  // Simulate websocket reconnect where outputDuration drifts by 2 seconds
  obsLive = { live: true, startedAt: startedAt + 2000 };
  await chzzk._pollOfficial();

  assert.equal(chzzk.donations.length, 1, 'donations should survive a 2s start-time drift on reconnect');
});

// -------- Extra 1: Chzzk maxListeners >= 30 --------
test('Extra 1: Chzzk sets maxListeners >= 30', () => {
  const chzzk = new Chzzk({ chzzk: { channelId: '', pollSeconds: 3600, apiBase: 'http://127.0.0.1:9' } });
  assert.ok(chzzk.getMaxListeners() >= 30, `expected maxListeners >= 30, got ${chzzk.getMaxListeners()}`);
});

// -------- Finding 10: ChzzkOpen lost reply does not wipe login --------
test('Finding 10: ChzzkOpen does not delete login when refresh reply is lost and subsequent old-token refresh is refused', async () => {
  let hits = 0;
  const srv = http.createServer((req, res) => {
    hits++;
    if (hits === 1) {
      // Server received the refresh, rotated token, then dropped the connection before replying
      req.socket.destroy();
      return;
    }
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'INVALID_REFRESH_TOKEN' }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    fs.writeFileSync(path.join(DATA, 'chzzk-auth.json'), JSON.stringify({
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
      expiresAt: Date.now() - 1000,
      refreshUntil: Date.now() + 86400000,
    }));
    const open = new ChzzkOpen({ chzzkOpen: { clientId: 'cid', clientSecret: 'csec', apiBase: `http://127.0.0.1:${port}` } });

    await assert.rejects(() => open.accessToken(true));
    assert.equal(hits, 1, 'refresh_token must not be blindly retried by fetchRetry');
    assert.ok(open.loggedIn(), 'lost reply must not delete login');

    // A later attempt with the same old token returns 401 — because it followed a lost reply, keep auth
    await assert.rejects(() => open.accessToken(true));
    assert.ok(open.loggedIn(), '401 immediately following a lost reply must not wipe auth');
  } finally {
    srv.closeAllConnections?.();
    srv.close();
  }
});

// -------- Finding 12: ObsPanel busy guard and stream-failed event --------
test('Finding 12: ObsPanel.output rejects second start while busy and emits stream-failed on STARTING->STOPPED', async () => {
  const obsCalls = [];
  const obs = Object.assign(new EventEmitter(), {
    connected: true,
    async call(req) {
      obsCalls.push(req);
      if (req === 'GetStreamStatus') return { outputActive: false, outputReconnecting: false };
      if (req === 'GetRecordStatus') return { outputActive: false, outputPaused: false };
      if (req === 'StartStream') return {};
      return {};
    },
  });
  const panel = new ObsPanel(obs);
  let failed = 0;
  panel.on('stream-failed', () => failed++);

  await panel.output('stream', 'start');
  await assert.rejects(() => panel.output('stream', 'start'), /중/);
  assert.equal(obsCalls.filter((c) => c === 'StartStream').length, 1);

  obs.emit('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' });
  obs.emit('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
  assert.equal(failed, 1, 'should emit stream-failed when STOPPED follows STARTING without STARTED');
});

// -------- Source/wiring checks for server.js & public/app.js --------
test('Finding 1 wiring: relaunchObs allows relaunch when OBS disconnected and freshly not running; app.js shows button', () => {
  const server = readSrc('src/server.js');
  const app = readSrc('public/app.js');
  assert.match(server, /win\.isObsRunning\(\)/, 'relaunchObs should do a fresh isObsRunning check');
  assert.match(app, /if \(!obs\.connected\)[\s\S]{0,400}data-act="obs-relaunch"/, 'disconnected banner should show OBS launch button');
});

test('Finding 2 wiring: app.js listens to ping, checks stale, reconnects on visibilitychange/online', () => {
  const app = readSrc('public/app.js');
  assert.match(app, /addEventListener\('ping'/, 'should listen to ping event');
  assert.match(app, /visibilitychange/, 'should handle visibilitychange');
  assert.match(app, /addEventListener\('online'/, 'should handle online');
  assert.match(app, /es\.close\(\)/, 'should close old EventSource before reconnecting');
});

test('Finding 3 wiring: server.js supports muted/playing/reqId and app.js sends desired state + timeout', () => {
  const server = readSrc('src/server.js');
  const app = readSrc('public/app.js');
  assert.match(server, /setMicMuted/, 'server mic route should use setMicMuted when muted provided');
  assert.match(server, /reqId/, 'server should dedupe reqId for mark/split');
  assert.match(app, /muted:\s*!/, 'app mic button should send desired muted state');
  assert.match(app, /AbortController/, 'api() should have a timeout');
});

test('Finding 6 wiring: Tailscale lookup retries with growing delay until name found', () => {
  const server = readSrc('src/server.js');
  assert.match(server, /scheduleTailscale|tsRetry/, 'should retry Tailscale lookup with backoff');
});

test('Finding 7 wiring: server.js sets obsStreamStartedAt before polling in connected handler', () => {
  const server = readSrc('src/server.js');
  assert.match(server, /setStreaming\(!!st\.outputActive,\s*st\.outputActive/, 'should pass startedAt into setStreaming');
});

test('Finding 11 wiring: server.js handles SSE backpressure via createSseHub', () => {
  const server = readSrc('src/server.js');
  const sse = readSrc('src/sse.js');
  assert.match(server, /createSseHub/, 'server.js should use createSseHub');
  assert.match(sse, /pendingState/, 'sendAll should coalesce state while busy');
  assert.match(sse, /once\('drain'/, 'sendAll should wait for drain');
});

test('Finding 12 wiring: app.js says starting instead of started on stream:start', () => {
  const app = readSrc('public/app.js');
  assert.match(app, /'stream:start':\s*'방송을 시작하는 중/, 'stream:start toast should say starting');
});

test('Extra 2 wiring: readBody calls req.setEncoding(utf8)', () => {
  const server = readSrc('src/server.js');
  assert.match(server, /req\.setEncoding\('utf8'\)/, 'readBody should set utf8 encoding');
});

// -------- Helper: extract a balanced function/block from public/app.js for vm behavioral tests --------
function sliceBetween(src, startMarker, endMarker) {
  const s = src.indexOf(startMarker);
  assert.ok(s >= 0, `missing marker: ${startMarker}`);
  const e = src.indexOf(endMarker, s);
  assert.ok(e > s, `missing end marker: ${endMarker}`);
  return src.slice(s, e);
}

// -------- R-F3 #1: reqId idempotency (server in-flight dedupe + client retry reuse) --------
test('R-F3 #1 (server): createReqIdDeduper reserves in-flight reqId so concurrent calls run once', async () => {
  const dedupe = createReqIdDeduper();
  let runs = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const work = async () => {
    runs++;
    await gate;
    return { part: 2 };
  };

  const p1 = dedupe('same-id', work);
  const p2 = dedupe('same-id', work);
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(runs, 1, 'concurrent same-reqId calls must execute only once');
  assert.deepEqual(r1, { part: 2 });
  assert.deepEqual(r2, { part: 2 });

  const r3 = await dedupe('same-id', work);
  assert.equal(runs, 1, 'completed reqId should return cached value');
  assert.deepEqual(r3, { part: 2 });

  // Failed request should not poison retries with the same reqId
  let failRuns = 0;
  const failing = async () => {
    failRuns++;
    if (failRuns === 1) throw new Error('boom');
    return { ok: true };
  };
  await assert.rejects(() => dedupe('retry-after-fail', failing), /boom/);
  const r4 = await dedupe('retry-after-fail', failing);
  assert.equal(failRuns, 2, 'failed reqId should be cleared so retry can run');
  assert.deepEqual(r4, { ok: true });
});

test('R-F3 #1 (client): markNow reuses pending reqId across timeout/network retries and clears on response', async () => {
  const app = readSrc('public/app.js');
  const snippet = sliceBetween(app, 'let markBusy = false;', "$('markBtn').addEventListener");
  const sent = [];
  let seq = 0;
  const ctx = {
    S: { marks: { recording: true } },
    buzz: () => {},
    flashMark: () => {},
    toast: () => {},
    fmtT: (s) => String(s),
    makeReqId: () => `id-${++seq}`,
    setTimeout: () => 1,
    clearTimeout: () => {},
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    fetch: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      sent.push(body.reqId);
      if (sent.length === 1) throw Object.assign(new Error('timeout'), { name: 'AbortError' });
      return { json: async () => ({ ok: true, t: 10, count: 1 }) };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(`${snippet}\nthis.markNow = markNow;`, ctx);

  await ctx.markNow(); // fails with AbortError -> keeps pending reqId
  await ctx.markNow(); // retries -> must reuse id-1
  await ctx.markNow(); // after success -> must generate id-2
  assert.deepEqual(sent, ['id-1', 'id-1', 'id-2']);
});

test('R-F3 #1 (client): doSplit reuses pending reqId across timeout retries and clears on server reply', async () => {
  const app = readSrc('public/app.js');
  const snippet = sliceBetween(app, '  let pendingSplit = null;', "  $('splitBtn').addEventListener");
  const sent = [];
  let seq = 0;
  const els = {
    splitErr: { hidden: true },
    splitTitle: { value: 'Part 2', focus: () => {} },
    splitNote: { textContent: '' },
    splitErrText: { textContent: '' },
  };
  const ctx = {
    $: (id) => els[id],
    toast: () => {},
    renderSplit: () => {},
    makeReqId: () => `split-${++seq}`,
    api: async (_path, body) => {
      sent.push(body.reqId);
      if (sent.length === 1) return { ok: false, timeout: true, networkError: false };
      return { ok: true, split: { part: 2 } };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(`${snippet}\nthis.doSplit = doSplit;`, ctx);

  await ctx.doSplit('split');
  await ctx.doSplit('split');
  els.splitTitle.value = 'Part 3';
  await ctx.doSplit('split');
  assert.deepEqual(sent, ['split-1', 'split-1', 'split-2']);
});

// -------- R-F3 #2: BGM & remote pause explicit state + in-flight guard --------
function makeFakePauseDom(initialLabel) {
  let label = initialLabel;
  let clicks = 0;
  const button = {
    disabled: false,
    get innerText() { return label; },
    getAttribute: () => null,
    click() {
      clicks++;
      label = /재시작|재개|시작|켜기/.test(label) ? '알림 정지' : '알림 재시작';
    },
  };
  return {
    get label() { return label; },
    set label(v) { label = v; },
    get clicks() { return clicks; },
    document: { querySelectorAll: () => [button] },
  };
}

test('R-F3 #2 (server): ChzzkRemote.setPaused is idempotent and guards concurrent presses', async () => {
  const origLoop = ChzzkRemote.prototype._loop;
  ChzzkRemote.prototype._loop = async () => {};
  let remote;
  try {
    remote = new ChzzkRemote({ interact: { debugPort: 9 }, chzzk: {} });
  } finally {
    ChzzkRemote.prototype._loop = origLoop;
  }
  const dom = makeFakePauseDom('알림 정지');
  let release;
  remote.state = { buttons: ['알림 정지'] };
  remote._eval = async (expr) => {
    const out = vm.runInNewContext(expr, { document: dom.document });
    if (release && out && out.pressed) await release;
    return out;
  };

  // Already unpaused -> setPaused(false) is a no-op
  const noop1 = await remote.setPaused(false);
  assert.equal(noop1.already, true);
  assert.equal(noop1.paused, false);
  assert.equal(dom.clicks, 0);

  // Concurrent calls -> second rejects while first is in flight
  let done;
  release = new Promise((r) => { done = r; });
  const p1 = remote.setPaused(true);
  await assert.rejects(() => remote.setPaused(true), /중/);
  done();
  const r1 = await p1;
  assert.equal(r1.paused, true);
  assert.equal(r1.pressed, '알림 정지');
  assert.equal(dom.clicks, 1);

  // Now paused ("알림 재시작") -> setPaused(true) is a no-op
  release = null;
  const noop2 = await remote.setPaused(true);
  assert.equal(noop2.already, true);
  assert.equal(noop2.paused, true);
  assert.equal(dom.clicks, 1);
});

test('R-F3-r2 #1: ChzzkRemote.setPaused inspects live DOM atomically on retry before poll updates', async () => {
  const origLoop = ChzzkRemote.prototype._loop;
  ChzzkRemote.prototype._loop = async () => {};
  let remote;
  try {
    remote = new ChzzkRemote({ interact: { debugPort: 9 }, chzzk: {} });
  } finally {
    ChzzkRemote.prototype._loop = origLoop;
  }
  const dom = makeFakePauseDom('알림 정지');
  remote.state = { buttons: ['알림 정지'] };
  remote._eval = async (expr) => vm.runInNewContext(expr, { document: dom.document });

  // First click succeeds on the live DOM ('알림 정지' -> '알림 재시작'),
  // but polling has NOT updated remote.state yet (still stale '알림 정지').
  const first = await remote.setPaused(true);
  assert.equal(first.paused, true);
  assert.equal(dom.clicks, 1);
  assert.equal(dom.label, '알림 재시작');
  assert.deepEqual(remote.state.buttons, ['알림 정지'], 'simulate stale polled label');

  // Retry before poll runs: must inspect live DOM, NOT click back to unpaused!
  const retry = await remote.setPaused(true);
  assert.equal(retry.already, true);
  assert.equal(retry.pressed, null);
  assert.equal(retry.paused, true);
  assert.equal(dom.clicks, 1, 'retry must not click the opposite action on stale polled state');
  assert.equal(dom.label, '알림 재시작');
  assert.deepEqual(remote.state.buttons, ['알림 재시작'], 'stale cached label should sync to live DOM');

  // Reverse stale case: cached says paused ('알림 재시작'), live DOM already unpaused ('알림 정지')
  dom.label = '알림 정지';
  const r2 = await remote.setPaused(true);
  assert.equal(r2.pressed, '알림 정지');
  assert.equal(r2.paused, true);
  assert.equal(dom.clicks, 2);
});

test('R-F3 #2 (client): toggleBgm and toggleRemotePause send explicit state and ignore double press while in flight', async () => {
  const app = readSrc('public/app.js');
  const rcSnippet = sliceBetween(app, 'async function remotePress(', "$('rcSkip').addEventListener");
  const bgmSnippet = sliceBetween(app, 'let bgmTogglePending = false;', "$('playBtn').addEventListener");
  const calls = [];
  let release;
  const ctx = {
    S: {
      bgm: { media: { playing: false } },
      remote: { connected: true, needsLogin: false, pauseLabel: '알림 정지' },
    },
    buzz: () => {},
    toast: () => {},
    api: async (p, body) => {
      calls.push({ p, body });
      await release;
      return { ok: true, pressed: '알림 정지' };
    },
  };
  vm.createContext(ctx);
  vm.runInContext(`${rcSnippet}\n${bgmSnippet}\nthis.toggleRemotePause = toggleRemotePause;\nthis.toggleBgm = toggleBgm;`, ctx);

  let done;
  release = new Promise((r) => { done = r; });
  const bp1 = ctx.toggleBgm();
  const bp2 = ctx.toggleBgm(); // ignored while in flight
  done();
  await Promise.all([bp1, bp2]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ p: 'bgm/toggle', body: { playing: true } }]);

  calls.length = 0;
  release = new Promise((r) => { done = r; });
  const rp1 = ctx.toggleRemotePause();
  const rp2 = ctx.toggleRemotePause(); // ignored while in flight
  done();
  await Promise.all([rp1, rp2]);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ p: 'remote/pause', body: { paused: true } }]);
});

// -------- R-F3 #3: Donations survive OBS crash/restart 1h into a stream, cleared after >5m outage --------
test('R-F3 #3: official mode keeps donations after OBS crash/restart 1h into a stream and clears after >5m offline', async () => {
  fs.rmSync(path.join(DATA, 'donations.json'), { force: true });
  const origStart = Date.now() - 3600 * 1000;
  let obsLive = { live: true, startedAt: origStart };
  const chzzk = new Chzzk({ chzzk: { channelId: 'a'.repeat(32), pollSeconds: 3600, apiBase: 'http://127.0.0.1:9' } });
  chzzk.attachOfficial(Object.assign(new EventEmitter(), {
    channelId: 'a'.repeat(32),
    usable: () => true,
    status: () => ({ state: 'connected' }),
    missing: new Set(),
    open: { auth: { channelName: 'Tester' } },
  }));
  chzzk.obsLive = () => obsLive;
  chzzk.settingFn = async () => ({ title: 'Test', category: null });

  await chzzk._pollOfficial();
  chzzk.donations = [{ key: 'd1', nick: 'User', amount: 1000 }];
  chzzk._saveDonations();

  // OBS crashes 1h into stream and restarts immediately with a brand-new start time (1h later)
  obsLive = { live: false, startedAt: null };
  await chzzk._pollOfficial();
  obsLive = { live: true, startedAt: Date.now() };
  await chzzk._pollOfficial();
  assert.equal(chzzk.donations.length, 1, 'donations must survive OBS crash/restart shortly after being live');

  // Stream ends and stays offline for 10 minutes (>5m) -> next broadcast starts fresh
  chzzk.donationLastLiveAt = Date.now() - 10 * 60000;
  obsLive = { live: true, startedAt: Date.now() + 10 * 60000 };
  await chzzk._pollOfficial();
  assert.equal(chzzk.donations.length, 0, 'donations should clear after a >5m outage');
});

// -------- R-F3 #4: ChzzkOpen marks 5xx ambiguous and persists across restart --------
test('R-F3 #4: ChzzkOpen marks refresh 5xx as ambiguous and persists flag across restart', async () => {
  let hits = 0;
  const srv = http.createServer((_req, res) => {
    hits++;
    if (hits === 1) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'SERVICE_UNAVAILABLE' }));
      return;
    }
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'INVALID_REFRESH_TOKEN' }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    fs.writeFileSync(path.join(DATA, 'chzzk-auth.json'), JSON.stringify({
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
      expiresAt: Date.now() - 1000,
      refreshUntil: Date.now() + 86400000,
    }));
    const open1 = new ChzzkOpen({ chzzkOpen: { clientId: 'cid', clientSecret: 'csec', apiBase: `http://127.0.0.1:${port}` } });
    await assert.rejects(() => open1.accessToken(true));

    const persisted = JSON.parse(fs.readFileSync(path.join(DATA, 'chzzk-auth.json'), 'utf8'));
    assert.equal(persisted.refreshAmbiguous, true, '5xx refresh failure must persist refreshAmbiguous flag');

    // Simulate process restart with a brand new ChzzkOpen instance
    const open2 = new ChzzkOpen({ chzzkOpen: { clientId: 'cid', clientSecret: 'csec', apiBase: `http://127.0.0.1:${port}` } });
    await assert.rejects(() => open2.accessToken(true));
    assert.ok(open2.loggedIn(), '401 after restart following 5xx refresh must not wipe login');
  } finally {
    srv.closeAllConnections?.();
    srv.close();
  }
});

test('R-F3-r2 #2a: ChzzkOpen rejects 200 refresh without replacement refreshToken and persists ambiguity', async () => {
  let hits = 0;
  const srv = http.createServer((_req, res) => {
    hits++;
    if (hits === 1) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ content: { accessToken: 'new-access', expiresIn: 3600 } }));
      return;
    }
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'INVALID_REFRESH_TOKEN' }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    fs.writeFileSync(path.join(DATA, 'chzzk-auth.json'), JSON.stringify({
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
      expiresAt: Date.now() - 1000,
      refreshUntil: Date.now() + 86400000,
    }));
    const open1 = new ChzzkOpen({ chzzkOpen: { clientId: 'cid', clientSecret: 'csec', apiBase: `http://127.0.0.1:${port}` } });
    await assert.rejects(() => open1.accessToken(true));

    const persisted = JSON.parse(fs.readFileSync(path.join(DATA, 'chzzk-auth.json'), 'utf8'));
    assert.equal(persisted.refreshAmbiguous, true, '200 refresh missing refreshToken must persist refreshAmbiguous');
    assert.equal(persisted.accessToken, 'old-access', 'incomplete 200 refresh must not overwrite tokens');
    assert.equal(persisted.refreshToken, 'old-refresh');

    const open2 = new ChzzkOpen({ chzzkOpen: { clientId: 'cid', clientSecret: 'csec', apiBase: `http://127.0.0.1:${port}` } });
    await assert.rejects(() => open2.accessToken(true));
    assert.ok(open2.loggedIn(), '401 after restart following incomplete 200 refresh must not wipe login');
  } finally {
    srv.closeAllConnections?.();
    srv.close();
  }
});

test('R-F3-r2 #2b: ChzzkOpen treats malformed 400/401 refresh JSON bodies as ambiguous across restart', async () => {
  for (const status of [400, 401]) {
    let hits = 0;
    const srv = http.createServer((_req, res) => {
      hits++;
      if (hits === 1) {
        res.writeHead(status, { 'content-type': 'text/html' });
        res.end('<html>proxy error</html>');
        return;
      }
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'INVALID_REFRESH_TOKEN' }));
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    try {
      fs.writeFileSync(path.join(DATA, 'chzzk-auth.json'), JSON.stringify({
        accessToken: 'old-access',
        refreshToken: 'old-refresh',
        expiresAt: Date.now() - 1000,
        refreshUntil: Date.now() + 86400000,
      }));
      const open1 = new ChzzkOpen({ chzzkOpen: { clientId: 'cid', clientSecret: 'csec', apiBase: `http://127.0.0.1:${port}` } });
      await assert.rejects(() => open1.accessToken(true));
      assert.ok(open1.loggedIn(), `malformed ${status} body must not delete login`);

      const persisted = JSON.parse(fs.readFileSync(path.join(DATA, 'chzzk-auth.json'), 'utf8'));
      assert.equal(persisted.refreshAmbiguous, true, `malformed ${status} body must persist refreshAmbiguous`);

      const open2 = new ChzzkOpen({ chzzkOpen: { clientId: 'cid', clientSecret: 'csec', apiBase: `http://127.0.0.1:${port}` } });
      await assert.rejects(() => open2.accessToken(true));
      assert.ok(open2.loggedIn(), `401 after restart following malformed ${status} must not wipe login`);
    } finally {
      srv.closeAllConnections?.();
      srv.close();
    }
  }
});

// -------- R-F3 #5: SSE backpressure enforces byte and count caps --------
test('R-F3 #5: createSseHub drops backpressured client when byte or pending event cap is exceeded', () => {
  const makeFakeRes = () => {
    const r = new EventEmitter();
    r.chunks = [];
    r.destroyed = false;
    r.writableLength = 0;
    r.backpressured = false;
    r.write = (chunk) => {
      r.chunks.push(chunk);
      if (r.backpressured) {
        r.writableLength += Buffer.byteLength(chunk);
        return false;
      }
      return true;
    };
    r.destroy = () => { r.destroyed = true; };
    return r;
  };

  // Byte cap
  const clients1 = new Set();
  const hub1 = createSseHub({ clients: clients1, maxBufferedBytes: 256, maxPendingEvents: 100 });
  const slow1 = makeFakeRes();
  slow1.backpressured = true;
  clients1.add(slow1);
  hub1.sendAll('chat', { msg: 'start' }); // enters busy mode
  hub1.sendAll('chat', { msg: 'x'.repeat(300) }); // exceeds maxBufferedBytes
  assert.equal(slow1.destroyed, true, 'slow client exceeding byte cap must be destroyed');
  assert.equal(clients1.has(slow1), false, 'slow client exceeding byte cap must be removed');

  // Pending event count cap
  const clients2 = new Set();
  const hub2 = createSseHub({ clients: clients2, maxBufferedBytes: 1024 * 1024, maxPendingEvents: 3 });
  const slow2 = makeFakeRes();
  slow2.backpressured = true;
  clients2.add(slow2);
  hub2.sendAll('chat', { i: 0 }); // enters busy mode
  hub2.sendAll('chat', { i: 1 });
  hub2.sendAll('chat', { i: 2 });
  hub2.sendAll('chat', { i: 3 });
  assert.equal(slow2.destroyed, false);
  hub2.sendAll('chat', { i: 4 }); // 4th pending event exceeds maxPendingEvents=3
  assert.equal(slow2.destroyed, true, 'slow client exceeding pending event cap must be destroyed');
  assert.equal(clients2.has(slow2), false);

  // Coalescing state + droppable events still work while under caps
  const clients3 = new Set();
  const hub3 = createSseHub({ clients: clients3, maxBufferedBytes: 1024 * 1024, maxPendingEvents: 10 });
  const slow3 = makeFakeRes();
  slow3.backpressured = true;
  clients3.add(slow3);
  hub3.sendAll('chat', { i: 0 }); // enters busy
  hub3.sendAll('ping', 123); // droppable
  hub3.sendAll('state', { v: 1 }); // coalesced
  hub3.sendAll('state', { v: 2 }); // overwrites coalesced state
  assert.equal(slow3.chunks.length, 1);
  slow3.backpressured = false;
  slow3.writableLength = 0;
  slow3.emit('drain');
  assert.equal(slow3.chunks.length, 2);
  assert.match(slow3.chunks[1], /"v":2/, 'drain should flush only the latest coalesced state');
});

test('R-F3-r2 #3: createSseHub checks oversized first write, pending state + buffer accounting, and tracks raw broadcasts', () => {
  const makeFakeRes = () => {
    const r = new EventEmitter();
    r.chunks = [];
    r.destroyed = false;
    r.writableLength = 0;
    r.backpressured = false;
    r.write = (chunk) => {
      r.chunks.push(chunk);
      if (r.backpressured) {
        r.writableLength += Buffer.byteLength(chunk);
        return false;
      }
      return true;
    };
    r.destroy = () => { r.destroyed = true; };
    return r;
  };

  // Oversized first write (client not yet busy) must be dropped BEFORE res.write
  const clients1 = new Set();
  const hub1 = createSseHub({ clients: clients1, maxBufferedBytes: 100 });
  const c1 = makeFakeRes();
  clients1.add(c1);
  const ok1 = hub1.sendTo(c1, 'state', { big: 'x'.repeat(120) });
  assert.equal(ok1, false);
  assert.equal(c1.chunks.length, 0, 'oversized first write must never call res.write');
  assert.equal(c1.destroyed, true);
  assert.equal(clients1.has(c1), false);

  // Combined res.writableLength + pendingStateBytes + incoming payload bytes
  const clients2 = new Set();
  const hub2 = createSseHub({ clients: clients2, maxBufferedBytes: 220, maxPendingEvents: 100 });
  const c2 = makeFakeRes();
  c2.backpressured = true;
  clients2.add(c2);
  hub2.sendAll('chat', { a: 1 }); // enters busy (~30B buffered)
  hub2.sendAll('state', { s: 'x'.repeat(120) }); // coalesced (~145B pendingState)
  assert.equal(c2.destroyed, false);
  // Incoming chat (~55B): buffered (~30) + pendingState (~145) + incoming (~55) > 220
  hub2.sendAll('chat', { m: 'y'.repeat(30) });
  assert.equal(c2.destroyed, true, 'must drop when writableLength + pendingStateBytes + incoming exceeds cap');
  assert.equal(clients2.has(c2), false);

  // Raw track broadcasts go through the hub with cap enforcement and exact framing
  const clients3 = new Set();
  const hub3 = createSseHub({ clients: clients3, maxBufferedBytes: 200 });
  const fast = makeFakeRes();
  const tinyCapSlow = makeFakeRes();
  clients3.add(fast);
  clients3.add(tinyCapSlow);
  tinyCapSlow.writableLength = 190;
  hub3.sendAll('tracks', '[{"title":"t1"}]', { raw: true });
  assert.equal(fast.chunks.length, 1);
  assert.equal(fast.chunks[0], 'event: tracks\ndata: [{"title":"t1"}]\n\n');
  assert.equal(tinyCapSlow.chunks.length, 0, 'tracks broadcast must enforce cap before writing');
  assert.equal(tinyCapSlow.destroyed, true);
  assert.equal(clients3.has(tinyCapSlow), false);

  // server.js must not bypass the hub with raw res.write(`event: ...`)
  const server = readSrc('src/server.js');
  assert.doesNotMatch(server, /res\.write\(`event:/, 'server.js must route all SSE writes through createSseHub');
});

// -------- R-F3 #6: stale timer only refreshed by ping/state, not chat/toast --------
test('R-F3 #6: connectEvents stale timer is not refreshed by chat/toast, only ping/state', () => {
  const app = readSrc('public/app.js');
  const snippet = sliceBetween(app, 'const SSE_STALE_MS =', '// ---------------- rendering ----------------');
  let now = 1000;
  let intervalFn = null;
  const instances = [];
  class FakeEventSource {
    constructor() {
      this.listeners = new Map();
      this.closed = false;
      instances.push(this);
    }
    addEventListener(name, fn) { this.listeners.set(name, fn); }
    fire(name, data) { this.listeners.get(name)?.({ data: JSON.stringify(data) }); }
    close() { this.closed = true; }
  }
  const FakeDate = { now: () => now };
  const ctx = {
    EventSource: FakeEventSource,
    Date: FakeDate,
    S: null,
    TRACKS: [],
    $: () => ({ innerHTML: '' }),
    render: () => {},
    renderProgress: () => {},
    renderBgm: () => {},
    renderHealth: () => {},
    renderLevel: () => {},
    toast: () => {},
    chatReset: () => {},
    renderFps: () => {},
    chatAdd: () => {},
    chatUpdate: () => {},
    donReset: () => {},
    donAdd: () => {},
    donRead: () => {},
    window: { addEventListener: () => {} },
    document: { hidden: false, addEventListener: () => {} },
    checkPin: () => {},
    setInterval: (fn) => { intervalFn = fn; return 1; },
  };
  vm.createContext(ctx);
  vm.runInContext(`${snippet}\nthis.connectEvents = connectEvents;`, ctx);

  ctx.connectEvents();
  assert.equal(instances.length, 1);

  // Chat and toast traffic arrive at +30s; at +40s (>35s stale) it MUST reconnect
  now += 30000;
  instances[0].fire('chat', { msg: 'hi' });
  instances[0].fire('toast', { text: 'notice' });
  now += 10000;
  intervalFn();
  assert.equal(instances[0].closed, true, 'chat/toast must not keep stale SSE alive');
  assert.equal(instances.length, 2, 'should reconnect when only non-state events arrived');

  // ping at +25s keeps connection fresh at +40s
  now += 25000;
  instances[1].fire('ping', now);
  now += 15000;
  intervalFn();
  assert.equal(instances[1].closed, false, 'ping should refresh stale timer');

  // state at +25s keeps connection fresh at +40s
  now += 25000;
  instances[1].fire('state', { bgm: {} });
  now += 15000;
  intervalFn();
  assert.equal(instances[1].closed, false, 'state should refresh stale timer');
});

test('trip-release #1: slow api() calls use extended timeouts and do not report failure on timeout', () => {
  const app = readSrc('public/app.js');
  const expectTimeout = [
    ['prep/apply', 60000],
    ['obs/relaunch', 60000],
    ['youtube/adopt', 60000],
    ['preflight', 60000],
    ['bgm/loop/detect', 60000],
    ['bgm/loop/save', 60000],
  ];
  for (const [route, ms] of expectTimeout) {
    const re = new RegExp(`api\\('${route}'[\\s\\S]{0,300}?timeoutMs:\\s*${ms}\\b`);
    assert.match(app, re, `api('${route}') should use timeoutMs: ${ms}`);
  }
  const ffmpegCalls = app.match(/api\('bgm\/loop\/ffmpeg'[^;]+/g) || [];
  assert.equal(ffmpegCalls.length, 2, 'expected two bgm/loop/ffmpeg calls');
  for (const call of ffmpegCalls) {
    assert.match(call, /timeoutMs:\s*120000\b/, `expected 120000ms timeout on: ${call}`);
  }
  // findLoopPoints must not say '분석하지 못했어요' when the request times out
  const detectBlock = app.match(/async function findLoopPoints\(\) \{[\s\S]*?\n\}/);
  assert.ok(detectBlock, 'findLoopPoints not found');
  assert.match(detectBlock[0], /r\.timeout/, 'findLoopPoints should handle r.timeout without failure wording');
});

test('trip-release #2: prep/apply deduplicates retried form submissions via reqId', async () => {
  const app = readSrc('public/app.js');
  const srv = readSrc('src/server.js');
  // Client sends reqId, reuses it on timeout/networkError for same form, clears on finished answer
  const prepBlock = app.match(/\$\('prepApply'\)\.addEventListener\('click',[\s\S]*?\n\}\);/);
  assert.ok(prepBlock, 'prepApply click handler not found');
  assert.match(prepBlock[0], /makeReqId\(\)/, 'prepApply should generate reqId with makeReqId()');
  assert.match(prepBlock[0], /api\('prep\/apply',[\s\S]*?\breqId\b/, 'prepApply should send reqId in body');
  assert.match(prepBlock[0], /!r\.timeout\s*&&\s*!r\.networkError/, 'prepApply should clear pending reqId only on finished response');
  // Server wraps the whole prep/apply handler in dedupeReqId(b.reqId, ...)
  const routeBlock = srv.match(/'POST \/api\/prep\/apply':\s*\(b\)\s*=>\s*dedupeReqId\(b\.reqId,\s*async\s*\(\)\s*=>\s*\{/);
  assert.ok(routeBlock, 'POST /api/prep/apply should wrap the whole action in dedupeReqId(b.reqId, ...)');
  // Behavioral check: same reqId runs once; missing reqId (old tab) runs every time
  const dedupe = createReqIdDeduper();
  let calls = 0;
  const action = async () => ({ ok: true, n: ++calls });
  const [a, b] = await Promise.all([dedupe('prep-1', action), dedupe('prep-1', action)]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1, 'concurrent duplicate reqId must execute once');
  const c = await dedupe('prep-1', action);
  assert.deepEqual(c, a);
  assert.equal(calls, 1, 'retried reqId after completion must return cached result');
  const d = await dedupe(undefined, action);
  const e = await dedupe(undefined, action);
  assert.equal(d.n, 2);
  assert.equal(e.n, 3, 'requests without reqId (old tab) must keep running normally');
});

test('trip-release #3: relaunchObs and startObs share a single-flight guard', async () => {
  const srv = readSrc('src/server.js');
  // Extract the relaunchObs / startObs block from src/server.js
  const startIdx = srv.indexOf('  let obsLaunchPromise = null;');
  const altStartIdx = srv.indexOf('  async function relaunchObs() {');
  const from = startIdx !== -1 ? startIdx : altStartIdx;
  const endIdx = srv.indexOf('\n  function restart()', from);
  assert.ok(from !== -1 && endIdx !== -1, 'could not locate relaunchObs/startObs in src/server.js');
  const block = srv.slice(from, endIdx);

  let closeCalls = 0;
  let launchCalls = 0;
  let releaseClose;
  const closeGate = new Promise((res) => { releaseClose = res; });
  let running = true;
  const ctx = {
    obs: { connected: true },
    obsStreaming: false,
    markers: { status: () => ({ recording: false }) },
    updater: { assertIdle: async () => {} },
    obsInfo: async () => ({ debugOn: false, exe: 'C:\\obs64.exe', running }),
    checkObsDebug: async () => {},
    runningCache: { at: 0, value: true },
    console: { log: () => {} },
    setTimeout: (fn) => setTimeout(fn, 0),
    Promise,
    Date,
    win: {
      closeObs: async () => { closeCalls++; await closeGate; running = false; return true; },
      launchObs: async () => { launchCalls++; running = true; return { skipped: false }; },
      isObsRunning: async () => running,
    },
  };
  vm.createContext(ctx);
  vm.runInContext(`${block}\nthis.relaunchObs = relaunchObs;\nthis.startObs = startObs;`, ctx);

  // Start relaunchObs, then fire a second relaunchObs and a startObs while the first is closing OBS
  const p1 = ctx.relaunchObs();
  await new Promise((r) => setTimeout(r, 10));
  const p2 = ctx.relaunchObs();
  const p3 = ctx.startObs();
  releaseClose();
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(closeCalls, 1, 'second relaunchObs must never close OBS a second time');
  assert.equal(launchCalls, 1, 'concurrent relaunchObs/startObs must launch OBS only once');
  assert.deepEqual(r1, r2);
  assert.deepEqual(r1, r3);
});

test('trip-release #5: OBS disconnect clears stale health chip and restores sound check button', () => {
  // 1. Studio emits health: null on OBS disconnect
  const obs = new EventEmitter();
  obs.connected = true;
  const studio = new Studio(obs);
  const healthEvents = [];
  studio.on('health', (h) => healthEvents.push(h));
  studio.health = { live: true, level: 'ok', kbps: 6000 };
  obs.emit('disconnected');
  assert.equal(studio.health, null, 'studio.health must be cleared on disconnect');
  assert.deepEqual(healthEvents, [null], 'Studio must emit health: null on OBS disconnect');

  // 2. Server sends health even when null on SSE connect (reconnecting page)
  const srv = readSrc('src/server.js');
  assert.match(srv, /\['health',\s*studio\.health\]/, 'GET /api/events must always send health (including null)');
  assert.doesNotMatch(srv, /\.\.\.\(studio\.health\s*\?\s*\[\['health'/, 'GET /api/events must not omit null health');

  // 3. Client clears health on state event when obs.connected is false (in case droppable health was dropped)
  const app = readSrc('public/app.js');
  assert.match(app, /addEventListener\('state'[\s\S]{0,260}!S\.obs\.connected[\s\S]{0,60}renderHealth\(null\)/, 'state listener should clear health when OBS is disconnected');
});

test('trip-release #7: a finished reqId stops counting after its ttl, a running one never does', async () => {
  let t = 0;
  let runs = 0;
  const dedupe = createReqIdDeduper({ ttlMs: 1000, now: () => t });
  await dedupe('a', () => ++runs);
  t = 900;
  assert.equal(await dedupe('a', () => ++runs), 1, 'inside the ttl: the first answer');
  t = 1100;
  assert.equal(await dedupe('a', () => ++runs), 2, 'after the ttl: a new action');
  let release;
  const slow = dedupe('b', () => new Promise((r) => { release = r; }));
  t = 9000;
  const again = dedupe('b', () => { throw new Error('must not run twice'); });
  await Promise.resolve();
  release('done');
  assert.deepEqual(await Promise.all([slow, again]), ['done', 'done']);
});
