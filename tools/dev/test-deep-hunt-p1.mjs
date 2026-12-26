// Regression tests for Allmind L5c Deep Bug Hunt P1 findings F1–F5.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import vm from 'node:vm';
import { readCookie } from '../../src/access.js';
import { saveStateNow } from '../../src/config.js';
import { createPublicPage } from '../../src/public-page.js';
import { Markers } from '../../src/markers.js';
import { Jurumarble } from '../../modules/xylem/jurumarble.js';
import { Poker } from '../../modules/xylem/poker.js';
import { makeDeck } from '../../modules/xylem/poker-engine.js';
import { setHost } from '../../modules/xylem/host.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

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

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makePack() {
  return {
    channel() {
      const listeners = new Set();
      return {
        get size() { return listeners.size; },
        send() {},
        attach() {},
      };
    },
  };
}

// ---------------------------------------------------------------------------
// F1: Drive chunk PUT infinite retry loop on persistent 429/5xx when _resumeOffset returns 308
// ---------------------------------------------------------------------------
test('F1: Drive chunk PUT bounds retries on persistent 429 when _resumeOffset returns 308', async (t) => {
  const dataDir = makeTempDir('allmind-f1-');
  const prevData = process.env.ALLMIND_DATA;
  process.env.ALLMIND_DATA = dataDir;
  t.after(() => {
    if (prevData === undefined) delete process.env.ALLMIND_DATA;
    else process.env.ALLMIND_DATA = prevData;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { DriveUploader } = await import('../../src/drive.js');

  let dataPuts = 0;
  let statusProbes = 0;
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method === 'POST' && req.url.includes('/upload/drive/v3/files')) {
        res.writeHead(200, { Location: `http://127.0.0.1:${srv.address().port}/session/1` });
        return res.end();
      }
      if (req.method === 'PUT' && req.url === '/session/1') {
        const range = req.headers['content-range'] || '';
        if (range.startsWith('bytes */')) {
          statusProbes++;
          res.writeHead(308); // Drive says 0 bytes accepted so far
          return res.end();
        }
        dataPuts++;
        res.writeHead(429, { 'Content-Type': 'text/plain' });
        return res.end('rate limited');
      }
      if (req.method === 'GET' && req.url.includes('/drive/v3/files/folder1')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: 'folder1', trashed: false }));
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.close(); srv.closeAllConnections?.(); });

  const port = srv.address().port;
  const video = path.join(dataDir, 'clip.mp4');
  fs.writeFileSync(video, Buffer.alloc(1024, 0x42));

  const google = {
    apiBase: `http://127.0.0.1:${port}`,
    cfg: { uploadBase: `http://127.0.0.1:${port}/upload` },
    has: () => true,
    driveFull: () => true,
    token: async () => 'fake-token',
    api: async () => ({ id: 'folder1', trashed: false }),
    on: () => {},
  };

  const drive = new DriveUploader(google, { drive: { enabled: true, minRecordingSeconds: 0 } }, {
    busy: () => false,
    retryBaseMs: 15,
    retryMaxMs: 5000,
  });
  drive.folderId = 'folder1';
  clearInterval(drive.timer);
  const stopTimers = () => {
    clearInterval(drive.timer);
    if (drive._retryTimer) { clearTimeout(drive._retryTimer); drive._retryTimer = null; }
  };
  const donePromise = new Promise((resolve) => {
    const check = () => {
      const it = drive.items.find((i) => i.local === video);
      if (it && it.retries >= 1 && !drive.running) {
        drive.off('change', check);
        resolve(it);
      }
    };
    drive.on('change', check);
  });
  t.after(async () => {
    stopTimers();
    drive.items = drive.items.filter((i) => i.local !== video);
    saveStateNow('uploads', { folderId: drive.folderId, items: drive.items });
    for (let w = 0; w < 50 && drive.running; w++) await new Promise((r) => setTimeout(r, 10));
    stopTimers();
  });

  drive.add({ video, durationMs: 600000, wasLive: true, title: 'test' });
  let raceTimer;
  let item;
  try {
    item = await Promise.race([
      donePromise,
      new Promise((_, reject) => {
        raceTimer = setTimeout(() => reject(new Error(`timed out waiting for backoff (dataPuts=${dataPuts}, probes=${statusProbes})`)), 2000);
      }),
    ]);
  } finally {
    clearTimeout(raceTimer);
    stopTimers();
  }

  assert.ok(dataPuts <= 5, `expected bounded chunk PUTs (<=5), got ${dataPuts} (probes=${statusProbes})`);
  assert.equal(drive.running, false, 'drive.running should be released after transient retry exhaustion');
  assert.equal(item.status, 'waiting', 'item should return to waiting for backoff retry');
  assert.ok(item.retryAfter > 0, 'item should have retryAfter backoff timestamp');
});

test('F1b: Drive chunk PUT resets retry budget when _resumeOffset advances offset', async (t) => {
  const dataDir = makeTempDir('allmind-f1b-');
  const prevData = process.env.ALLMIND_DATA;
  process.env.ALLMIND_DATA = dataDir;
  t.after(() => {
    if (prevData === undefined) delete process.env.ALLMIND_DATA;
    else process.env.ALLMIND_DATA = prevData;
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const { DriveUploader } = await import('../../src/drive.js');

  let accepted = 0;
  let dataPuts = 0;
  const total = 1024;
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method === 'POST' && req.url.includes('/upload/drive/v3/files')) {
        res.writeHead(200, { Location: `http://127.0.0.1:${srv.address().port}/session/2` });
        return res.end();
      }
      if (req.method === 'PUT' && req.url === '/session/2') {
        const range = req.headers['content-range'] || '';
        if (range.startsWith('bytes */')) {
          res.writeHead(308, accepted ? { Range: `bytes=0-${accepted - 1}` } : {});
          return res.end();
        }
        dataPuts++;
        if (dataPuts <= 6) {
          accepted += 128; // server accepted partial bytes before returning 503
          res.writeHead(503);
          return res.end('partial fail');
        }
        accepted = total;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ id: 'file-ok' }));
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => { srv.close(); srv.closeAllConnections?.(); });

  const port = srv.address().port;
  const video = path.join(dataDir, 'progress.mp4');
  fs.writeFileSync(video, Buffer.alloc(total, 0x33));

  const google = {
    apiBase: `http://127.0.0.1:${port}`,
    cfg: { uploadBase: `http://127.0.0.1:${port}/upload` },
    has: () => true,
    driveFull: () => true,
    token: async () => 'fake-token',
    api: async () => ({ id: 'folder1', trashed: false }),
    on: () => {},
  };

  const drive = new DriveUploader(google, { drive: { enabled: true, minRecordingSeconds: 0 } }, {
    busy: () => false,
    retryBaseMs: 10,
    retryMaxMs: 500,
  });
  drive.folderId = 'folder1';
  clearInterval(drive.timer);
  t.after(async () => {
    clearInterval(drive.timer);
    if (drive._retryTimer) { clearTimeout(drive._retryTimer); drive._retryTimer = null; }
    drive.items = drive.items.filter((i) => i.local !== video);
    saveStateNow('uploads', { folderId: drive.folderId, items: drive.items });
    for (let w = 0; w < 50 && drive.running; w++) await new Promise((r) => setTimeout(r, 10));
    clearInterval(drive.timer);
    if (drive._retryTimer) { clearTimeout(drive._retryTimer); drive._retryTimer = null; }
  });

  drive.add({ video, durationMs: 600000, wasLive: true, title: 'progress' });
  const item = drive.items.find((i) => i.local === video);
  for (let w = 0; w < 50 && item.status !== 'done'; w++) {
    await new Promise((r) => setTimeout(r, 40));
  }
  assert.equal(item.status, 'done', `expected upload to finish when offset advances, got ${item.status}`);
  assert.equal(item.driveId, 'file-ok');
});

// ---------------------------------------------------------------------------
// F2: Uncaught URIError from decodeURIComponent() in server.js / access.js
// ---------------------------------------------------------------------------
test('F2: readCookie ignores malformed percent-encoding without throwing URIError', () => {
  assert.equal(readCookie({ headers: { cookie: 'allmind_device=%c0' } }), '');
  assert.equal(readCookie({ headers: { cookie: 'other=1; allmind_device=%E0%A4%A' } }), '');
  assert.equal(readCookie({ headers: { cookie: 'allmind_device=good%20token' } }), 'good token');
});

test('F2: server returns clean HTTP status for malformed percent-encoded URLs and cookies without crashing', async (t) => {
  const dataDir = makeTempDir('allmind-f2-');
  const port = 18281;
  const cfgPath = path.join(dataDir, 'config.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    server: { port },
    obs: { url: 'ws://127.0.0.1:1' },
  }));
  const child = spawn(process.execPath, [path.join(ROOT, 'src/server.js')], {
    env: {
      ...process.env,
      ALLMIND_HOME: dataDir,
      ALLMIND_CONFIG: cfgPath,
      ALLMIND_DATA: dataDir,
      ALLMIND_DEV: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  t.after(() => {
    child.kill();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  // Wait for server to listen
  let ready = false;
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) break;
    try {
      const r = await new Promise((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port, path: '/api/ping', timeout: 500 }, (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        });
        req.on('error', reject);
      });
      if (r === 200) { ready = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(ready, true, `server failed to start: ${stderr}`);

  const rawGet = (reqPath, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: reqPath, headers, timeout: 2000 }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('timeout', () => { req.destroy(new Error(`timeout on ${reqPath}`)); });
    req.on('error', reject);
    req.end();
  });

  const r1 = await rawGet('/%c0');
  assert.ok([400, 404].includes(r1.status), `GET /%c0 expected 400/404, got ${r1.status}`);

  const r2 = await rawGet('/deck/%c0');
  assert.ok([400, 403, 404].includes(r2.status), `GET /deck/%c0 expected 400/403/404, got ${r2.status}`);

  const r3 = await rawGet('/api/ping', { Cookie: 'allmind_device=%c0' });
  assert.equal(r3.status, 200, `GET /api/ping with bad cookie expected 200, got ${r3.status}`);

  const r4 = await rawGet('/api/ping');
  assert.equal(r4.status, 200, 'server must stay alive after malformed URL requests');
  assert.equal(child.exitCode, null, `server crashed: ${stderr}`);
});

// ---------------------------------------------------------------------------
// F3: Jurumarble donation chance / reroll during an open chat vote
// ---------------------------------------------------------------------------
function makeJurumarbleRig(rng = () => 0.0) {
  const jm = new Jurumarble({
    chat: new EventEmitter(),
    pack: makePack(),
    rng,
    donationGapMs: 0,
  });
  jm.updateSettings({
    donationEffects: {
      enabled: true,
      paused: false,
      maxPerGame: 10,
      allowGuestTarget: false,
      effects: {
        chance: { enabled: true, minAmount: 1000, cooldownSec: 0 },
        reroll: { enabled: true, minAmount: 1000, cooldownSec: 0 },
        oneshot: { enabled: true, minAmount: 1000, cooldownSec: 0 },
      },
    },
  });
  jm.startGame();
  return jm;
}

function openPenaltyVote(jm) {
  const s = jm.engine.state;
  const penaltyIdx = s.board.tiles.findIndex((t) => t.type === 'penalty');
  assert.ok(penaltyIdx >= 0, 'board must have a penalty tile');
  s.players[0].pos = penaltyIdx;
  s.currentTile = { ...s.board.tiles[penaltyIdx] };
  s.phase = 'tile_result';
  jm.penaltyQueue.add('u1', 'A', '노래하기', Date.now(), { sober: false });
  jm.penaltyQueue.add('u2', 'B', '윙크하기', Date.now(), { sober: false });
  jm.engine.openPenaltyVote(jm.penaltyQueue.pickThree(() => 0, { sober: false }));
  jm._armVoteTimer(30000);
  jm.onChat({ kind: 'chat', uid: 'v1', nick: 'v1', text: '!1' });
  jm.onChat({ kind: 'chat', uid: 'v2', nick: 'v2', text: '!2' });
  assert.equal(jm.engine.state.phase, 'vote_penalty');
  assert.equal(jm.voteBox.total, 2);
}

test('F3a: chance donation (non-vote card) during open penalty vote clears activeVote/voteBox/timer cleanly', (t) => {
  const jm = makeJurumarbleRig();
  t.after(() => jm.dispose());
  openPenaltyVote(jm);

  // Put a non-vote move card on top of the deck
  jm.engine.state.deck.unshift({ id: 'c_move', text: '2칸 전진', effect: { kind: 'move', steps: 2 } });

  const res = jm.onDonation({ nick: '후원자', amount: 1000, text: '찬스' });
  assert.equal(res.ok, true);
  assert.equal(jm.engine.state.phase, 'tile_result');
  assert.equal(jm.engine.state.activeVote, null, 'stale activeVote must be cleared on non-vote chance card');
  assert.equal(jm.voteBox, null, 'voteBox must be cleared');
  assert.equal(jm.voteEndsAt, 0, 'voteEndsAt must be cleared');
  assert.equal(jm._voteTimer, null, 'vote timer must be cleared');
  assert.equal(jm.closeVote(), null);
});

test('F3b: reroll donation during open penalty vote clears vote timer/voteBox/voteEndsAt cleanly', (t) => {
  const jm = makeJurumarbleRig();
  t.after(() => jm.dispose());
  openPenaltyVote(jm);

  const res = jm.onDonation({ nick: '후원자', amount: 1000, text: '리롤' });
  assert.equal(res.ok, true);
  assert.equal(jm.engine.state.phase, 'rolling');
  assert.equal(jm.engine.state.activeVote, null);
  assert.equal(jm.voteBox, null, 'voteBox must be cleared on reroll');
  assert.equal(jm.voteEndsAt, 0, 'voteEndsAt must be cleared on reroll');
  assert.equal(jm._voteTimer, null, 'vote timer must be cleared on reroll');
});

test('F3c: chance donation (vote card) during open penalty vote starts fresh vote box', (t) => {
  const jm = makeJurumarbleRig();
  t.after(() => jm.dispose());
  openPenaltyVote(jm);

  jm.engine.state.deck.unshift({ id: 'c_swap', text: '자리 바꾸기', effect: { kind: 'swap' } });
  const res = jm.onDonation({ nick: '후원자', amount: 1000, text: '찬스' });
  assert.equal(res.ok, true);
  assert.equal(jm.engine.state.phase, 'vote_pick');
  assert.equal(jm.engine.state.activeVote?.kind, 'pick');
  assert.equal(jm.voteBox?.total, 0, 'new pick vote should have a fresh empty VoteBox');
  assert.ok(jm._voteTimer !== null, 'new pick vote should have an active timer');
});

// ---------------------------------------------------------------------------
// F4: Poker publicPage.stop() flushes final state + end SSE frames before teardown
// ---------------------------------------------------------------------------
test('F4: publicPage.stop() delivers final state (with fairness reveal) and end SSE frames before closing', async (t) => {
  const dataDir = makeTempDir('allmind-f4-');
  bindMemoryHost(dataDir);
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const page = createPublicPage({ port: 0, host: '127.0.0.1' });
  const poker = new Poker({
    chat: new EventEmitter(),
    pack: makePack(),
    publicPage: page,
    deal: () => makeDeck(),
    makeSalt: (n) => `salt-${n}`,
    firstButton: 'stan',
    delays: { between: 10000, runout: 100, end: 10000, notice: 1000, state: 10, page: 10 },
  });
  poker.updateSettings({ hands: 1, teamPage: true });
  poker.setPublicUrl('https://example.test');
  t.after(async () => {
    try { await poker.stopSession(); } catch {}
    await page.stop();
  });

  await poker.startSession();
  assert.ok(poker.pageInfo?.base, 'public page must be running');

  const port = page.address.port;
  const events = [];
  let done;
  const streamEnded = new Promise((r) => { done = r; });

  const req = http.get({ host: '127.0.0.1', port, path: `${poker.pageInfo.base}events` }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let ev = 'message';
        let data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event: ')) ev = line.slice(7);
          else if (line.startsWith('data: ')) data += line.slice(6);
        }
        if (data) {
          try { events.push({ ev, data: JSON.parse(data) }); } catch {}
        }
      }
    });
    res.on('end', () => done('end'));
    res.on('close', () => done('close'));
  });
  req.on('error', () => done('error'));

  // Wait for initial state frame
  for (let i = 0; i < 40 && !events.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(events.length >= 1, 'should receive initial state SSE event');

  // Fold to end the 1-hand session (which reveals the folded hand in fairnessLog on session end)
  poker.stanAct('fold', poker.actionNo);
  await poker.pageIdle();
  await streamEnded;

  const endEvt = events.find((e) => e.ev === 'end');
  assert.ok(endEvt, `expected final "end" SSE event, got events: ${events.map((e) => e.ev).join(',')}`);
  const finalState = [...events].reverse().find((e) => e.ev === 'state')?.data;
  assert.equal(finalState?.phase, 'ended', 'expected final state phase="ended"');
  const fEntry = finalState?.fairnessLog?.[0];
  assert.ok(fEntry?.reveal?.salt && fEntry?.reveal?.deck, 'expected folded hand fairness reveal in final SSE state');

  // Verify port is immediately reusable after stop
  const info2 = await page.start({ '': { body: 'ok', type: 'text/plain' } });
  assert.ok(info2.token);
  await page.stop();
});

test('F4b: poker-team.js keeps retrying on repeated 502/504 responses and ends only on 404/410', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'public/xylem/poker-team.js'), 'utf8');

  async function runWithStatuses(statuses) {
    let connectCount = 0;
    let fetchCount = 0;
    let endedText = '';
    const app = {
      replaceChildren(...nodes) {
        endedText = nodes.map((n) => n.textContent || (n.children || []).map((c) => c.textContent || '').join(' ')).join(' ');
      },
      append(...nodes) {
        endedText += nodes.map((n) => n.textContent || (n.children || []).map((c) => c.textContent || '').join(' ')).join(' ');
      },
    };
    const mkEl = (tag) => {
      const node = {
        tag,
        className: '',
        textContent: '',
        children: [],
        dataset: {},
        style: { setProperty() {} },
        append(...kids) { this.children.push(...kids); },
        setAttribute() {},
        addEventListener() {},
      };
      return node;
    };
    const timers = [];
    const pending = [];
    let currentEs = null;
    class FakeEventSource {
      constructor() {
        connectCount++;
        currentEs = this;
        this.listeners = new Map();
        this.closed = false;
      }
      addEventListener(type, fn) { this.listeners.set(type, fn); }
      close() { this.closed = true; }
    }
    const ctx = vm.createContext({
      TextEncoder,
      Uint8Array,
      Uint32Array,
      Map,
      Set,
      Object,
      Array,
      Number,
      String,
      JSON,
      Math,
      Date,
      RegExp,
      document: {
        body: { dataset: { base: '/p/' } },
        documentElement: { style: { setProperty() {} } },
        getElementById: (id) => (id === 'app' ? app : null),
        createElement: mkEl,
      },
      window: { __retryUnitMs: 1, __retryCapMs: 2 },
      EventSource: FakeEventSource,
      fetch: async () => {
        const status = statuses[Math.min(fetchCount, statuses.length - 1)];
        fetchCount++;
        return { status };
      },
      setTimeout: (fn) => {
        const id = timers.length;
        timers.push(fn);
        return id;
      },
      clearTimeout: () => {},
      setInterval: () => 0,
      clearInterval: () => {},
    });
    vm.runInContext(src, ctx, { filename: 'poker-team.js' });

    for (let i = 0; i < statuses.length; i++) {
      if (!currentEs || currentEs.closed) break;
      currentEs.onerror?.();
      const cb = timers.pop();
      if (!cb) break;
      const p = cb();
      pending.push(p);
      await p;
    }
    return { connectCount, fetchCount, endedText, closed: !!currentEs?.closed };
  }

  // Repeated 502/504 must NOT permanently terminate a live session
  const gw = await runWithStatuses([502, 504, 502, 504, 502]);
  assert.equal(gw.fetchCount, 5, 'should probe all 5 times on 502/504');
  assert.equal(gw.connectCount, 6, 'should reconnect after every 502/504 probe (1 initial + 5 retries)');
  assert.equal(gw.endedText, '', '502/504 must not draw ended placard');

  // Explicit 404 still terminates with lost
  const gone404 = await runWithStatuses([404]);
  assert.equal(gone404.fetchCount, 1);
  assert.equal(gone404.connectCount, 1, '404 must not reconnect');
  assert.notEqual(gone404.endedText, '', '404 must draw ended placard');

  // Explicit 410 still terminates with lost
  const gone410 = await runWithStatuses([410]);
  assert.equal(gone410.fetchCount, 1);
  assert.equal(gone410.connectCount, 1, '410 must not reconnect');
  assert.notEqual(gone410.endedText, '', '410 must draw ended placard');
});

// ---------------------------------------------------------------------------
// F5: Restarting Allmind during Part 2+ before any mark/chat (or saveChat: false) drops Part 2
// ---------------------------------------------------------------------------
function makeMarkersRig(t) {
  const dir = makeTempDir('allmind-f5-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const obs = new EventEmitter();
  obs.connected = false;
  obs.duration = 0;
  obs.call = async (req) => {
    if (req === 'GetRecordStatus') return { outputActive: true, outputDuration: obs.duration, outputPaused: false };
    if (req === 'GetRecordDirectory') return { recordDirectory: dir };
    return {};
  };
  const video = (name) => {
    const f = path.join(dir, `${name}.mp4`);
    fs.writeFileSync(f, 'video fixture');
    return f;
  };
  return { dir, obs, video };
}

for (const saveChat of [false, true]) {
  test(`F5: restart during Part 2 before any mark/chat preserves part=2 and video path (saveChat=${saveChat})`, async (t) => {
    const { obs, video } = makeMarkersRig(t);
    const hour = 3600000;
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T10:00:00Z') });

    const a = new Markers(obs, { saveChat });
    a.setStreaming(true);
    const first = video('part1');
    await a._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: first });
    if (saveChat) a.addChat({ kind: 'chat', nick: 'v', text: 'part1 chat' });

    t.mock.timers.setTime(Date.now() + hour);
    obs.duration = hour;
    const second = video('part2');
    const splitDone = once(a, 'split');
    obs.emit('RecordFileChanged', { newOutputPath: second });
    await splitDone;
    await new Promise((r) => setImmediate(r)); // let GetRecordStatus inside _split finish
    a._stopTimer();

    // Simulate Allmind restart 30 minutes into Part 2 with zero marks/chat saved in Part 2
    t.mock.timers.setTime(Date.now() + hour / 2);
    obs.duration = hour + hour / 2;
    const b = new Markers(obs, { saveChat });
    const finished = [];
    b.on('finished', (rec) => finished.push(rec));
    obs.connected = true;
    await b._sync();

    assert.equal(b.part(), 2, 'recovered recording must preserve part === 2');
    await b.mark('after restart');
    await b._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED', outputPath: first });

    assert.equal(finished.length, 1);
    assert.equal(finished[0].video, second, 'STOPPED must keep Part 2 video path instead of adopting Part 1');
    assert.ok(fs.existsSync(second.replace(/\.mp4$/, '.markers.json')), 'Part 2 markers file must be written');
    assert.ok(!fs.existsSync(first.replace(/\.mp4$/, ' (2).markers.json')), 'must not create mis-paired Part 1 (2).markers.json');
  });
}

test('F5b: restart with saveChat flipped true -> false writes final markers file and emits markersFile', async (t) => {
  const { obs, video } = makeMarkersRig(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T10:00:00Z') });

  const a = new Markers(obs, { saveChat: true });
  a.setStreaming(true);
  const first = video('chatkeep');
  await a._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: first });
  a.addChat({ kind: 'chat', nick: 'viewer', text: 'important chat line' });
  a._save(a.cur);
  const tmpFile = a.cur.savedAt;
  assert.ok(tmpFile && fs.existsSync(tmpFile), 'temp markers file with chat must exist before restart');
  a._stopTimer();

  // Restart with saveChat flipped false, add no new marks/chat, and stop recording.
  t.mock.timers.setTime(Date.now() + 60000);
  obs.duration = 60000;
  const b = new Markers(obs, { saveChat: false });
  const finished = [];
  b.on('finished', (rec) => finished.push(rec));
  obs.connected = true;
  await b._sync();
  await b._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED', outputPath: first });
  // Allow any asynchronous fs.rm to settle before checking
  await new Promise((r) => setTimeout(r, 50));

  const finalFile = first.replace(/\.mp4$/, '.markers.json');
  assert.equal(finished.length, 1);
  assert.equal(finished[0].markersFile, finalFile, 'finished.markersFile must point to the final .markers.json');
  assert.ok(fs.existsSync(finalFile), 'final .markers.json file containing saved chat must exist');
  const saved = JSON.parse(fs.readFileSync(finalFile, 'utf8'));
  assert.equal(saved.version, 2, 'final markers file with recovered chat must keep version 2');
  assert.equal(saved.chat?.length, 1, 'saved chat entry must remain intact');
  assert.equal(saved.chat[0].text, 'important chat line');
  assert.ok(!fs.existsSync(tmpFile), 'temp file should be cleaned up once final .markers.json is written');
});

test('F5c: restart with saveChat flipped true -> false preserves saved chat after adding a mark and finishing', async (t) => {
  const { obs, video } = makeMarkersRig(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T10:00:00Z') });

  const a = new Markers(obs, { saveChat: true });
  a.setStreaming(true);
  const first = video('chatmark');
  await a._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: first });
  a.addChat({ kind: 'chat', nick: 'viewer', text: 'keep me across mark' });
  a._save(a.cur);
  const tmpFile = a.cur.savedAt;
  assert.ok(tmpFile && fs.existsSync(tmpFile), 'temp markers file with chat must exist before restart');
  a._stopTimer();

  // Restart with saveChat flipped false, add a new mark (triggers _save), then stop (triggers _finish).
  t.mock.timers.setTime(Date.now() + 60000);
  obs.duration = 60000;
  const b = new Markers(obs, { saveChat: false });
  obs.connected = true;
  await b._sync();
  await b.mark('funny moment');
  b.addChat({ kind: 'chat', nick: 'viewer2', text: 'should not be appended' });

  const midSaved = JSON.parse(fs.readFileSync(tmpFile, 'utf8'));
  assert.equal(midSaved.markers.length, 1, 'new mark should be saved to temp file');
  assert.equal(midSaved.chat?.length, 1, 'pre-existing saved chat must survive mark _save()');
  assert.equal(midSaved.chat[0].text, 'keep me across mark');

  await b._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED', outputPath: first });
  await new Promise((r) => setTimeout(r, 50));

  const finalFile = first.replace(/\.mp4$/, '.markers.json');
  assert.ok(fs.existsSync(finalFile), 'final markers file must be written');
  const finalSaved = JSON.parse(fs.readFileSync(finalFile, 'utf8'));
  assert.equal(finalSaved.version, 2, 'final markers file with preserved chat must keep version 2');
  assert.equal(finalSaved.markers.length, 1);
  assert.equal(finalSaved.markers[0].label, 'funny moment');
  assert.equal(finalSaved.chat?.length, 1, 'pre-existing saved chat must survive _finish()');
  assert.equal(finalSaved.chat[0].text, 'keep me across mark');
});

test('F5d: restart with saveChat flipped true -> false preserves saved chat across split-part metadata save', async (t) => {
  const { obs, video } = makeMarkersRig(t);
  const hour = 3600000;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-26T10:00:00Z') });

  const a = new Markers(obs, { saveChat: true });
  a.setStreaming(true);
  const first = video('split1');
  await a._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: first });

  t.mock.timers.setTime(Date.now() + hour);
  obs.duration = hour;
  const second = video('split2');
  const splitDone = once(a, 'split');
  obs.emit('RecordFileChanged', { newOutputPath: second });
  await splitDone;
  await new Promise((r) => setImmediate(r));
  a.addChat({ kind: 'chat', nick: 'viewer', text: 'part2 saved chat' });
  a._save(a.cur);
  const tmpFile = a.cur.savedAt;
  assert.ok(tmpFile && fs.existsSync(tmpFile), 'Part 2 temp markers file with chat must exist before restart');
  a._stopTimer();

  // Restart with saveChat flipped false and trigger a split-part metadata save (part > 1, no marks).
  t.mock.timers.setTime(Date.now() + 60000);
  obs.duration = hour + 60000;
  const b = new Markers(obs, { saveChat: false });
  const finished = [];
  b.on('finished', (rec) => finished.push(rec));
  obs.connected = true;
  await b._sync();
  assert.equal(b.part(), 2, 'recovered recording must preserve part === 2');
  b.holdTitle();
  b._save(b.cur);

  const afterMetaSave = JSON.parse(fs.readFileSync(tmpFile, 'utf8'));
  assert.equal(afterMetaSave.version, 2, 'split-part metadata save must keep version 2 when chat exists');
  assert.equal(afterMetaSave.allmind?.part, 2, 'split-part metadata save must preserve part 2');
  assert.equal(afterMetaSave.chat?.length, 1, 'split-part metadata save must preserve pre-existing saved chat');
  assert.equal(afterMetaSave.chat[0].text, 'part2 saved chat');

  await b._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED', outputPath: first });
  await new Promise((r) => setTimeout(r, 50));
  const finalFile = second.replace(/\.mp4$/, '.markers.json');
  assert.equal(finished.length, 1);
  assert.equal(finished[0].video, second, 'STOPPED must keep Part 2 video path');
  assert.equal(finished[0].markersFile, finalFile, 'finished.markersFile must point to Part 2 final .markers.json');
  assert.ok(fs.existsSync(finalFile), 'Part 2 final .markers.json file with saved chat must exist');
  const afterStop = JSON.parse(fs.readFileSync(finalFile, 'utf8'));
  assert.equal(afterStop.version, 2, 'final markers file with recovered chat must keep version 2');
  assert.equal(afterStop.chat?.length, 1);
  assert.equal(afterStop.chat[0].text, 'part2 saved chat');
  assert.ok(!fs.existsSync(tmpFile), 'temp file should be cleaned up once final .markers.json is written');
});
