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
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-f3-'));
process.env.ALLMIND_DATA = DATA;

const { YouTubeGuard } = await import('../../src/youtube.js');
const { Chzzk } = await import('../../src/chzzk.js');
const { ChzzkOpen } = await import('../../src/chzzkopen.js');
const { Studio } = await import('../../src/studio.js');
const { ObsPanel } = await import('../../src/obspanel.js');

const origLog = console.log;
beforeEach(() => { console.log = () => {}; });
after(() => { console.log = origLog; fs.rmSync(DATA, { recursive: true, force: true }); });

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

test('Finding 11 wiring: server.js handles SSE backpressure', () => {
  const server = readSrc('src/server.js');
  assert.match(server, /pendingState/, 'sendAll should coalesce state while busy');
  assert.match(server, /once\('drain'/, 'sendAll should wait for drain');
});

test('Finding 12 wiring: app.js says starting instead of started on stream:start', () => {
  const app = readSrc('public/app.js');
  assert.match(app, /'stream:start':\s*'방송을 시작하는 중/, 'stream:start toast should say starting');
});

test('Extra 2 wiring: readBody calls req.setEncoding(utf8)', () => {
  const server = readSrc('src/server.js');
  assert.match(server, /req\.setEncoding\('utf8'\)/, 'readBody should set utf8 encoding');
});
