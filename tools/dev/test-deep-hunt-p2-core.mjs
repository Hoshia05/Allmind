// Regression tests for Allmind Deep Bug Hunt P2 core findings: F11, F13, F14, F15, F16, F18.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { WebSocketServer } from 'ws';
import { Markers } from '../../src/markers.js';
import { DriveUploader } from '../../src/drive.js';
import { YouTubeGuard } from '../../src/youtube.js';
import { Deck } from '../../src/deck.js';
import { saveStateNow } from '../../src/config.js';
import { Channel } from '../../modules/xylem/pack.js';
import { OverlayHub } from '../../modules/xylem/overlay.js';
import { setHost } from '../../modules/xylem/host.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function bindMemoryHost(dataDir) {
  const store = new Map();
  setHost({
    dataDir,
    state: {
      load: (k, fb) => (store.has(k) ? structuredClone(store.get(k)) : fb),
      save: (k, v) => { store.set(k, structuredClone(v)); },
    },
    assets: {
      read: (rel) => {
        const p = path.join(ROOT, rel);
        return fs.existsSync(p) ? fs.readFileSync(p) : null;
      },
    },
    services: {},
  });
}

function makeFakeRes({ writableLength = 0, throwOnWrite = null, writeReturn = true } = {}) {
  const em = new EventEmitter();
  em.writableLength = writableLength;
  em.written = [];
  em.destroyed = false;
  em.ended = false;
  em.headers = null;
  em.statusCode = null;
  em.writeHead = (code, headers) => { em.statusCode = code; em.headers = headers; };
  em.write = (chunk) => {
    if (throwOnWrite) throw throwOnWrite;
    em.written.push(String(chunk));
    return writeReturn;
  };
  em.end = (chunk) => {
    if (chunk) em.written.push(String(chunk));
    em.ended = true;
  };
  em.destroy = () => { em.destroyed = true; em.emit('close'); };
  return em;
}

// ---------------------------------------------------------------------------
// F11: Markers._sync() prematurely closes an active recording if OBS resumed
//      from pause while disconnected (or drifted >5s).
// ---------------------------------------------------------------------------
test('F11: Markers._sync() keeps active recording when OBS resumed while disconnected', async (t) => {
  const obs = new EventEmitter();
  obs.connected = false;
  let statusReply = { outputActive: true, outputPaused: false, outputDuration: 600_000 };
  obs.call = async (method) => {
    if (method === 'GetRecordStatus') return statusReply;
    if (method === 'GetRecordDirectory') return { recordDirectory: makeTempDir('allmind-f11-') };
    return {};
  };

  const markers = new Markers(obs, { fallbackDir: makeTempDir('allmind-f11-fb-'), saveChat: false });
  t.after(() => {
    if (markers.timer) clearInterval(markers.timer);
  });

  // Start recording at 600s and pause it
  await markers._begin({ outputPath: path.join(os.tmpdir(), 'f11-rec.mp4'), durationMs: 600_000, paused: true });
  const original = markers.cur;
  original.lastObsMs = 600_000;

  let finishedCount = 0;
  markers.on('finished', () => { finishedCount++; });

  // Disconnect, OBS resumes and advances 10s while disconnected
  obs.emit('disconnected');
  statusReply = { outputActive: true, outputPaused: false, outputDuration: 610_000 };
  obs.connected = true;
  await markers._sync();

  assert.equal(finishedCount, 0, 'should not finish active recording after offline resume');
  assert.equal(markers.cur, original, 'should keep the same recording session');
  assert.equal(markers.cur.paused, false, 'should update paused state to resumed');
  assert.equal(markers.cur.lastObsMs, 610_000, 'should resync lastObsMs to OBS duration');

  // Genuine new recording (OBS clock reset well below known) should still finish old and start new
  obs.emit('disconnected');
  statusReply = { outputActive: true, outputPaused: false, outputDuration: 5_000 };
  await markers._sync();
  assert.equal(finishedCount, 1, 'should finish old recording when OBS clock restarted');
  assert.notEqual(markers.cur, original, 'should begin a new recording session');
});

// ---------------------------------------------------------------------------
// F13: Stream Deck signal (PTT) key:
//  - serializes down/up over HTTP
//  - sends state=up on willDisappear while held
//  - clears lit held state on failed down
// ---------------------------------------------------------------------------
test('F13: Stream Deck signal key serializes down/up, releases on willDisappear, clears held on failed down', async (t) => {
  const signalEvents = [];
  let failNextDown = false;
  let downDelayMs = 0;

  const amSrv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/deck/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write('event: hello\ndata: {"app":"allmind","version":"0.61.4"}\n\n');
      res.write('event: state\ndata: {"bgm":{},"sb":{},"todo":{}}\n\n');
      return;
    }
    if (url.pathname === '/deck/signal') {
      const name = url.searchParams.get('name');
      const state = url.searchParams.get('state');
      const delay = state === 'down' ? downDelayMs : 0;
      const sendResp = () => {
        signalEvents.push({ name, state, at: Date.now() });
        if (state === 'down' && failNextDown) {
          failNextDown = false;
          res.writeHead(500, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'boom' }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, name, state }));
      };
      if (delay > 0) setTimeout(sendResp, delay);
      else sendResp();
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => amSrv.listen(0, '127.0.0.1', r));
  const amPort = amSrv.address().port;

  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((r) => wss.once('listening', r));
  const sdPort = wss.address().port;

  const sdMsgs = [];
  const sdReady = new Promise((resolve) => {
    wss.once('connection', (ws) => {
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        sdMsgs.push(m);
        if (m.event === 'getGlobalSettings') {
          ws.send(JSON.stringify({
            event: 'didReceiveGlobalSettings',
            payload: { settings: { host: `127.0.0.1:${amPort}`, key: '' } },
          }));
          ws.send(JSON.stringify({
            event: 'willAppear',
            context: 'sig-1',
            action: 'com.hoshia.allmind.signal',
            payload: { settings: { op: 'ptt' } },
          }));
          resolve(ws);
        }
      });
    });
  });

  const pluginTmpDir = makeTempDir('allmind-f13-');
  const pluginCjs = path.join(pluginTmpDir, 'plugin.cjs');
  fs.copyFileSync(path.join(ROOT, 'streamdeck/src/plugin.js'), pluginCjs);
  const child = spawn(process.execPath, [
    pluginCjs,
    '-port', String(sdPort),
    '-pluginUUID', 'test-uuid',
    '-registerEvent', 'registerPlugin',
    '-info', '{}',
  ], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') },
  });
  let childErr = '';
  child.stderr.on('data', (d) => { childErr += String(d); });

  t.after(() => {
    child.kill();
    wss.close();
    amSrv.close();
    amSrv.closeAllConnections?.();
    fs.rmSync(pluginTmpDir, { recursive: true, force: true });
  });

  const ws = await sdReady;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (pred, label, timeout = 2000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (pred()) return;
      await wait(15);
    }
    throw new Error(`timeout waiting for ${label}`);
  };

  // Wait for plugin to receive hello (renders "말하기")
  await waitFor(() => sdMsgs.some((m) => m.event === 'setTitle' && m.context === 'sig-1' && m.payload?.title === '말하기'), 'initial hello');

  // 1. Out-of-order tap race: delay down by 120ms, send keyUp 20ms later
  downDelayMs = 120;
  ws.send(JSON.stringify({ event: 'keyDown', context: 'sig-1', action: 'com.hoshia.allmind.signal', payload: { settings: { op: 'ptt' } } }));
  await wait(20);
  ws.send(JSON.stringify({ event: 'keyUp', context: 'sig-1', action: 'com.hoshia.allmind.signal', payload: { settings: { op: 'ptt' } } }));
  await waitFor(() => signalEvents.length >= 2, 'serialized down/up');
  assert.deepEqual(signalEvents.slice(0, 2).map((e) => e.state), ['down', 'up'], 'down must arrive before up');

  // 2. Failed down clears lit held state ("듣는 중" -> back to "말하기")
  downDelayMs = 0;
  failNextDown = true;
  sdMsgs.length = 0;
  ws.send(JSON.stringify({ event: 'keyDown', context: 'sig-1', action: 'com.hoshia.allmind.signal', payload: { settings: { op: 'ptt' } } }));
  await waitFor(() => sdMsgs.some((m) => m.event === 'showAlert' && m.context === 'sig-1'), 'showAlert on failed down');
  await wait(30);
  const lastTitle = [...sdMsgs].reverse().find((m) => m.event === 'setTitle' && m.context === 'sig-1')?.payload?.title;
  assert.equal(lastTitle, '말하기', 'failed down must revert title from 듣는 중 back to 말하기');

  // 3. willDisappear while held sends state=up
  signalEvents.length = 0;
  ws.send(JSON.stringify({ event: 'keyDown', context: 'sig-1', action: 'com.hoshia.allmind.signal', payload: { settings: { op: 'ptt' } } }));
  await waitFor(() => signalEvents.some((e) => e.state === 'down'), 'down before disappear');
  ws.send(JSON.stringify({ event: 'willDisappear', context: 'sig-1', action: 'com.hoshia.allmind.signal', payload: {} }));
  await waitFor(() => signalEvents.some((e) => e.state === 'up'), 'up on willDisappear');
  assert.deepEqual(signalEvents.map((e) => e.state), ['down', 'up'], 'willDisappear must release held PTT key');
});

// Fake Allmind + fake Stream Deck around the real plugin source. `onSignal(state, res)` answers each /deck/signal.
async function startSignalPlugin(t, onSignal) {
  const states = [];
  const amSrv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/deck/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write('event: hello\ndata: {"app":"allmind","version":"0.61.4"}\n\n');
      res.write('event: state\ndata: {"bgm":{},"sb":{},"todo":{}}\n\n');
      return;
    }
    const state = url.searchParams.get('state');
    states.push(state);
    onSignal(state, res);
  });
  await new Promise((r) => amSrv.listen(0, '127.0.0.1', r));
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((r) => wss.once('listening', r));
  const msgs = [];
  const event = (ws, name) => ws.send(JSON.stringify({ event: name, context: 'sig-1', action: 'com.hoshia.allmind.signal', payload: { settings: { op: 'ptt' } } }));
  const ready = new Promise((resolve) => {
    wss.once('connection', (ws) => {
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        msgs.push(m);
        if (m.event !== 'getGlobalSettings') return;
        ws.send(JSON.stringify({ event: 'didReceiveGlobalSettings', payload: { settings: { host: `127.0.0.1:${amSrv.address().port}` } } }));
        event(ws, 'willAppear');
        resolve(ws);
      });
    });
  });
  const dir = makeTempDir('allmind-f13b-');
  const pluginCjs = path.join(dir, 'plugin.cjs');
  fs.copyFileSync(path.join(ROOT, 'streamdeck/src/plugin.js'), pluginCjs);
  const child = spawn(process.execPath, [pluginCjs, '-port', String(wss.address().port), '-pluginUUID', 'u', '-registerEvent', 'registerPlugin', '-info', '{}'], {
    stdio: 'ignore',
    env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') },
  });
  t.after(() => {
    child.kill();
    wss.close();
    amSrv.close();
    amSrv.closeAllConnections?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const ws = await ready;
  const waitFor = async (pred, label, timeout = 2000) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      if (pred()) return;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`timeout waiting for ${label} (server saw: ${states.join(',')})`);
  };
  const title = () => [...msgs].reverse().find((m) => m.event === 'setTitle')?.payload?.title;
  await waitFor(() => title() === '말하기', 'hello');
  return { states, msgs, title, waitFor, send: (name) => event(ws, name), alerts: () => msgs.filter((m) => m.event === 'showAlert').length };
}

const reply = (res, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: status === 200, error: status === 200 ? undefined : 'boom' }));
};

test('F13: a failed earlier down does not cancel the release of a later queued press', async (t) => {
  let downs = 0;
  const p = await startSignalPlugin(t, (state, res) => {
    if (state === 'down' && ++downs === 1) return setTimeout(() => reply(res, 500), 250);
    reply(res);
  });
  p.send('keyDown');
  p.send('keyUp');
  p.send('keyDown'); // press 2 is queued while down 1 is still in flight
  await p.waitFor(() => p.states.length >= 3, 'second down');
  assert.equal(p.title(), '듣는 중', 'the failure of press 1 must not unlight press 2');
  p.send('keyUp');
  await p.waitFor(() => p.states.length >= 4, 'release of press 2');
  assert.deepEqual(p.states, ['down', 'up', 'down', 'up']);
});

test('F13: an explicitly rejected down sends no up', async (t) => {
  const p = await startSignalPlugin(t, (state, res) => reply(res, 500));
  p.send('keyDown');
  await p.waitFor(() => p.alerts() === 1 && p.title() === '말하기', 'alert');
  p.send('keyUp');
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(p.states, ['down']);
});

test('F13: an accepted down whose response times out still gets its up', async (t) => {
  const p = await startSignalPlugin(t, (state, res) => { if (state !== 'down') reply(res); });
  p.send('keyDown');
  await p.waitFor(() => p.alerts() === 1, 'timeout alert', 8000);
  assert.equal(p.title(), '말하기', 'visual held state is cleared');
  p.send('keyUp');
  await p.waitFor(() => p.states.includes('up'), 'up after ambiguous down');
});

test('F13: an aborted response settles and unblocks the signal queue', async (t) => {
  const p = await startSignalPlugin(t, (state, res) => {
    if (state !== 'down') return reply(res);
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' });
    res.write('{"ok":', () => setTimeout(() => res.socket.destroy(), 30));
  });
  p.send('keyDown');
  await p.waitFor(() => p.alerts() === 1, 'alert after abort');
  p.send('keyUp');
  await p.waitFor(() => p.states.includes('up'), 'up after aborted down');
});

// ---------------------------------------------------------------------------
// F18: the Deck heartbeat obeys the hub's busy limit
// ---------------------------------------------------------------------------
test('F18: an idle stalled Deck client receiving only heartbeats is dropped after 60s busy', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const bgm = new EventEmitter();
  bgm.order = []; bgm.tracks = new Map(); bgm.media = { playing: false }; bgm.sourceOk = true; bgm.volumeDb = 0; bgm.currentId = null;
  const sb = new EventEmitter();
  sb.sounds = []; sb.sourceOk = true; sb.playing = null; sb.volumeDb = 0;
  const deck = new Deck({ config: {}, bgm, soundboard: sb, markers: null, todo: null });
  const req = new EventEmitter();
  const res = makeFakeRes();
  deck.attach(req, res, '0.61.4');
  res.write = (chunk) => { res.written.push(String(chunk)); return false; }; // stalls, never drains
  const tick = (n) => { for (let i = 0; i < n; i++) t.mock.timers.tick(15000); };
  tick(1); // first heartbeat: busy from here
  tick(4); // 60s busy
  assert.ok(deck.clients.has(res), 'still within the limit');
  tick(1);
  assert.ok(!deck.clients.has(res), 'stalled client must be dropped');
  assert.ok(res.destroyed);
  req.emit('close');
});

// ---------------------------------------------------------------------------
// F14: Auth boundary gaps in src/server.js and modules/xylem/index.js
// ---------------------------------------------------------------------------
test('F14: server.js refuses clearing deck.token while PIN is ON and normalizes paths before PIN_PAGES check', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'src/server.js'), 'utf8');
  const xylemSrc = fs.readFileSync(path.join(ROOT, 'modules/xylem/index.js'), 'utf8');

  // Check deck-save refuses clearing token while PIN is enabled
  const deckSaveMatch = serverSrc.match(/'POST \/api\/launcher\/deck-save':\s*\(b\)\s*=>\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(deckSaveMatch, 'deck-save handler should exist');
  assert.match(deckSaveMatch[1], /access\.enabled\s*&&\s*!token/, 'deck-save must refuse clearing token while access.enabled is true');

  // Check pinNeeded normalizes percent-encoded & double-slash paths
  const normMatch = serverSrc.match(/function normalizePath\([\s\S]*?\n\}/);
  assert.ok(normMatch, 'normalizePath helper should exist in src/server.js');
  const normalizePath = new Function('path', `${normMatch[0]}; return normalizePath;`)(path);
  assert.equal(normalizePath('/%69ndex.html'), '/index.html');
  assert.equal(normalizePath('//index.html'), '/index.html');
  assert.equal(normalizePath('/xylem/%69ndex.html'), '/xylem/index.html');
  assert.equal(normalizePath('/%c0'), null);

  // Check /xylem/ prefix route guards decodeURIComponent against URIError
  assert.match(xylemSrc, /try\s*\{[\s\S]*?decodeURIComponent\(url\.pathname\.slice\(7\)\)[\s\S]*?\}\s*catch/, 'xylem prefix route should guard decodeURIComponent');
});

// ---------------------------------------------------------------------------
// F15: DriveUploader.remove(id) on an uploading video preserves paired markers
// ---------------------------------------------------------------------------
test('F15: DriveUploader.remove(id) on uploading video keeps both video and paired markers item', async (t) => {
  const dataDir = makeTempDir('allmind-f15-');
  const prevData = process.env.ALLMIND_DATA;
  process.env.ALLMIND_DATA = dataDir;
  t.after(() => {
    if (prevData === undefined) delete process.env.ALLMIND_DATA;
    else process.env.ALLMIND_DATA = prevData;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const google = { has: () => true, driveFull: () => true, on: () => {} };
  const drive = new DriveUploader(google, { drive: { enabled: true } }, { busy: () => false });
  clearInterval(drive.timer);
  drive.items = [
    { id: 'vid1', kind: 'video', name: 'clip.mp4', status: 'uploading', size: 1000, at: Date.now() },
    { id: 'vid1m', kind: 'markers', name: 'clip.markers.json', after: 'vid1', status: 'waiting', at: Date.now() },
    { id: 'vid2', kind: 'video', name: 'other.mp4', status: 'waiting', size: 1000, at: Date.now() },
    { id: 'vid2m', kind: 'markers', name: 'other.markers.json', after: 'vid2', status: 'waiting', at: Date.now() },
  ];
  t.after(() => saveStateNow('uploads', { folderId: null, items: [] }));

  drive.remove('vid1');
  assert.ok(drive.items.some((i) => i.id === 'vid1'), 'uploading video must remain');
  assert.ok(drive.items.some((i) => i.id === 'vid1m'), 'paired waiting markers item must remain');

  drive.remove('vid2');
  assert.ok(!drive.items.some((i) => i.id === 'vid2'), 'non-uploading video should be removed');
  assert.ok(!drive.items.some((i) => i.id === 'vid2m'), 'paired markers of removed video should be removed');
});

// ---------------------------------------------------------------------------
// F16: YouTubeGuard.check() still runs complete/revoked recovery if _makePrivate throws
// ---------------------------------------------------------------------------
test('F16: YouTubeGuard.check() handles revoked broadcast recovery even when _makePrivate throws', async () => {
  const revoked = {
    id: 'b-revoked',
    snippet: { title: 'Old' },
    status: { privacyStatus: 'public', lifeCycleStatus: 'revoked' },
    contentDetails: { boundStreamId: 's1' },
  };
  const replacement = {
    id: 'b-new',
    snippet: { title: 'New' },
    status: { privacyStatus: 'private', lifeCycleStatus: 'ready' },
    contentDetails: { boundStreamId: 's1' },
  };
  const google = {
    has: () => true,
    auth: { account: 'test' },
    on: () => {},
    api: async (method, p) => {
      if (method === 'PUT' && p === '/youtube/v3/liveBroadcasts') {
        throw new Error('403 liveBroadcastStatusChangeNotAllowed');
      }
      if (method === 'GET' && p === '/youtube/v3/liveStreams') {
        return { items: [{ status: { streamStatus: 'active' } }] };
      }
      if (method === 'GET' && p === '/youtube/v3/liveBroadcasts') {
        return { items: [] };
      }
      return { items: [] };
    },
  };
  const yt = new YouTubeGuard(google, { youtube: { enabled: true, privacy: 'private' } }, { getTitle: () => 'Test' });
  yt.streaming = true;
  yt.liveSince = Date.now() - 10 * 60 * 1000;
  yt._lastRecoverAt = 0;
  yt.st = { broadcastId: 'b-revoked', streamId: 's1', made: ['b-revoked'] };
  yt._get = async () => revoked;
  let ensureCalled = null;
  yt.ensureReady = async (why) => { ensureCalled = why; return replacement; };

  await yt.check();
  assert.match(String(ensureCalled), /ended \(revoked\)/, 'should create replacement broadcast even if _makePrivate throws');
  assert.equal(yt.b?.id, 'b-new', 'should switch state to replacement broadcast');
});

// ---------------------------------------------------------------------------
// F18: Remaining SSE hubs (Channel, OverlayHub, Deck) isolate write errors
//      and drop stalled clients exceeding buffered bytes.
// ---------------------------------------------------------------------------
test('F18: Channel, OverlayHub, and Deck apply backpressure and res.on("error") cleanup', async () => {
  const dataDir = makeTempDir('allmind-f18-');
  bindMemoryHost(dataDir);

  // 1. Channel (modules/xylem/pack.js)
  const ch = new Channel(() => [['state', { ok: true }]]);
  const req1 = new EventEmitter();
  const req2 = new EventEmitter();
  const badRes = makeFakeRes({ throwOnWrite: new Error('EPIPE') });
  const goodRes = makeFakeRes();
  const fullRes = makeFakeRes({ writableLength: 2 * 1024 * 1024 });
  const req3 = new EventEmitter();

  ch.attach(req1, makeFakeRes());
  ch.attach(req2, goodRes);
  ch.attach(req3, fullRes);
  // replace first client with badRes directly to test send() error isolation
  ch.clients.add(badRes);
  badRes.on('error', () => ch.clients.delete(badRes));

  ch.send('state', { n: 42 });
  assert.ok(!ch.clients.has(badRes), 'Channel must drop throwing client');
  assert.ok(badRes.destroyed, 'Channel must destroy throwing client');
  assert.ok(!ch.clients.has(fullRes), 'Channel must drop over-buffered client');
  assert.ok(fullRes.destroyed, 'Channel must destroy over-buffered client');
  assert.ok(goodRes.written.some((s) => s.includes('"n":42')), 'Channel must keep delivering to healthy client');

  // res.on('error') cleanup
  goodRes.emit('error', new Error('reset'));
  assert.ok(!ch.clients.has(goodRes), 'Channel must remove client on res error');
  req1.emit('close'); req2.emit('close'); req3.emit('close');

  // 2. OverlayHub (modules/xylem/overlay.js)
  const fakePack = { version: () => '1.0.0', manifest: () => ({ version: '1.0.0', modules: [] }), channel: () => new Channel(() => []) };
  const hub = new OverlayHub(fakePack, { load: () => null, save: () => {} });
  const oBad = makeFakeRes({ throwOnWrite: new Error('ECONNRESET') });
  const oGood = makeFakeRes();
  hub.clients.set(oBad, { preview: false, profile: null, only: null, sentTopics: new Set(), sentLayers: new Set() });
  hub.ch.clients.add(oBad);
  hub.clients.set(oGood, { preview: false, profile: null, only: null, sentTopics: new Set(), sentLayers: new Set() });
  hub.ch.clients.add(oGood);
  hub._visibleTopics = () => new Set(['roulette']);

  hub._forward('roulette', 'spin', { winner: 'a' });
  assert.ok(!hub.clients.has(oBad), 'OverlayHub must drop throwing client');
  assert.ok(oBad.destroyed, 'OverlayHub must destroy throwing client');
  assert.ok(oGood.written.some((s) => s.includes('"winner":"a"')), 'OverlayHub must keep delivering to healthy client');

  // res.on('error') cleanup in OverlayHub._attachClient
  const oReq = new EventEmitter();
  const oRes = makeFakeRes();
  hub._attachClient(oReq, oRes, { preview: true, profile: 'p1', only: null, sentTopics: new Set(), sentLayers: new Set() }, { profile: 'p1', layers: [] });
  assert.ok(hub.clients.has(oRes));
  oRes.emit('error', new Error('socket err'));
  assert.ok(!hub.clients.has(oRes), 'OverlayHub must remove client on res error');
  assert.ok(!hub.ch.clients.has(oRes), 'OverlayHub must remove client from ch.clients on res error');

  // 3. Deck (src/deck.js)
  const bgm = new EventEmitter();
  bgm.order = []; bgm.tracks = new Map(); bgm.media = { playing: false }; bgm.sourceOk = true; bgm.volumeDb = 0; bgm.currentId = null;
  const sb = new EventEmitter();
  sb.sounds = []; sb.sourceOk = true; sb.playing = null; sb.volumeDb = 0;
  const deck = new Deck({ config: {}, bgm, soundboard: sb, markers: null, todo: null });

  const dReq1 = new EventEmitter();
  const dGood = makeFakeRes();
  const dFull = makeFakeRes({ writableLength: 2 * 1024 * 1024 });
  const dReq2 = new EventEmitter();
  const dBad = makeFakeRes();

  deck.attach(dReq1, dGood, '0.61.4');
  deck.attach(dReq2, dBad, '0.61.4');
  dBad.write = () => { throw new Error('broken pipe'); };
  deck.clients.add(dFull);

  deck.sent = { state: '', lists: '' };
  deck._push();
  assert.ok(!deck.clients.has(dBad), 'Deck must drop throwing client');
  assert.ok(dBad.destroyed, 'Deck must destroy throwing client');
  assert.ok(!deck.clients.has(dFull), 'Deck must drop over-buffered client');
  assert.ok(dFull.destroyed, 'Deck must destroy over-buffered client');
  assert.ok(dGood.written.some((s) => s.includes('event: state')), 'Deck must keep delivering to healthy client');

  // res.on('error') cleanup
  dGood.emit('error', new Error('reset'));
  assert.ok(!deck.clients.has(dGood), 'Deck must remove client on res error');
  dReq1.emit('close'); dReq2.emit('close');
});
