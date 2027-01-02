// Targeted regression tests for remaining long-stream hardening items (N8 repo half, N14, N15, N17, N18, N20).
//   node --test tools/dev/test-longstream-n8-n20.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { WebSocketServer } from 'ws';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-n8-n20-test-'));
process.env.ALLMIND_DATA = path.join(tmpRoot, 'data');
fs.mkdirSync(process.env.ALLMIND_DATA, { recursive: true });

const win = await import('../../src/win.js');
const { ChzzkRemote } = await import('../../src/remote.js');
const { Interact } = await import('../../src/donation.js');
const { Access } = await import('../../src/access.js');
const { DriveUploader } = await import('../../src/drive.js');
const { StreamReports } = await import('../../src/report.js');
const { ChzzkSession } = await import('../../src/chzzkofficial.js');

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test.after(() => {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
});

// ---------------- N8: launchObs timeout, closeObs Access Denied, app.js timeout ----------------
test('N8: launchObs throws UAC timeout error when PowerShell is killed without falling back to spawn', async () => {
  let spawned = false;
  await assert.rejects(
    () => win.launchObs('C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe', {
      isWin: true,
      isRunning: async () => false,
      powershell: async () => ({ ok: false, stdout: '', stderr: '', err: Object.assign(new Error('killed'), { killed: true }) }),
      spawn: () => { spawned = true; throw new Error('spawn should not be called'); },
    }),
    /UAC|관리자 권한/,
  );
  assert.equal(spawned, false, 'must not fall back to direct spawn on killed PowerShell timeout');
});

test('N8: closeObs fails fast on taskkill Access Denied (English and Korean)', async () => {
  for (const stderr of ['ERROR: Reason: Access is denied.', '오류: 액세스가 거부되었습니다.']) {
    let isRunningCalls = 0;
    const t0 = Date.now();
    await assert.rejects(
      () => win.closeObs(25000, {
        isWin: true,
        exe: 'C:\\OBS\\obs64.exe',
        pollMs: 10,
        run: async () => ({ ok: false, stdout: '', stderr, err: new Error('denied') }),
        isRunning: async () => { isRunningCalls++; return true; },
      }),
      /관리자 권한/,
    );
    assert.ok(Date.now() - t0 < 1000, 'must fail fast without polling 25 s');
    assert.equal(isRunningCalls, 0, 'must not poll isObsRunning after Access Denied');
  }
});

test('N8: public/app.js aligns /api/obs/relaunch timeout with server relaunch window', () => {
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'public/app.js'), 'utf8');
  const m = /api\('obs\/relaunch',\s*\{\},\s*\{\s*timeoutMs:\s*(\d+)\s*\}\)/.exec(appSrc);
  assert.ok(m, 'found obs/relaunch timeoutMs');
  assert.ok(Number(m[1]) >= 160000, `expected timeoutMs >= 160000, got ${m[1]}`);
});

// ---------------- N14: ChzzkRemote & Interact dead-CDP watchdog + _autoSkipTick guard ----------------
test('N14: ChzzkRemote closes dead CDP WebSocket after 3 consecutive timeouts', async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const { port } = wss.address();
  let serverClosed = false;
  wss.on('connection', (ws) => { ws.on('close', () => { serverClosed = true; }); });

  const rc = new ChzzkRemote({ interact: { debugPort: 0 } });
  rc._maxTimeouts = 3;
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise((r) => ws.addEventListener('open', r));
  rc.ws = ws;
  rc.connected = true;
  ws.addEventListener('close', () => { rc.ws = null; rc.connected = false; });

  try {
    for (let i = 0; i < 3; i++) {
      await assert.rejects(() => rc._eval('1+1', { timeoutMs: 40 }), /응답하지 않아요/);
    }
    await sleep(100);
    assert.equal(serverClosed, true, 'expected server socket to be closed after 3 consecutive timeouts');
    assert.equal(rc.connected, false);
  } finally {
    try { ws.close(); } catch {}
    wss.close();
  }
});

test('N14: Interact closes dead CDP WebSocket after 3 consecutive timeouts', async () => {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  const { port } = wss.address();
  let serverClosed = false;
  wss.on('connection', (ws) => { ws.on('close', () => { serverClosed = true; }); });

  const it = new Interact({ interact: { enabled: false, debugPort: 0, skipSelectors: [], callTimeoutMs: 40, maxTimeouts: 3 } });
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise((r) => ws.addEventListener('open', r));
  it.ws = ws;
  it.connected = true;
  ws.addEventListener('close', () => { it.ws = null; it.connected = false; });

  try {
    for (let i = 0; i < 3; i++) {
      await assert.rejects(() => it.send('Runtime.evaluate', { expression: '1' }), /timed out/);
    }
    await sleep(100);
    assert.equal(serverClosed, true, 'expected server socket to be closed after 3 consecutive timeouts');
    assert.equal(it.connected, false);
  } finally {
    try { ws.close(); } catch {}
    wss.close();
  }
});

test('N14: Interact._autoSkipTick prevents concurrent skipAd pile-up', async () => {
  const it = new Interact({ interact: { enabled: false, debugPort: 0, skipSelectors: [] } });
  it.autoSkip = true;
  it.connected = true;
  let calls = 0;
  let release;
  it.skipAd = () => {
    calls++;
    return new Promise((r) => { release = r; });
  };

  const p1 = it._autoSkipTick();
  const p2 = it._autoSkipTick();
  const p3 = it._autoSkipTick();
  assert.equal(calls, 1, 'skipAd must not pile up while in flight');
  assert.equal(it._skipping, true);

  release();
  await Promise.all([p1, p2, p3]);
  assert.equal(it._skipping, false);

  const p4 = it._autoSkipTick();
  assert.equal(calls, 2, 'subsequent tick must run once previous skipAd finished');
  release();
  await p4;
});

// ---------------- N15: runtime allmind.log rotation + error listener ----------------
test('N15: src/server.js IS_EXE logger rotates at runtime and attaches error listener', async () => {
  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/server.js'), 'utf8');
  const start = serverSrc.indexOf('const LOG_MAX_BYTES =');
  const end = serverSrc.indexOf('function lanAddresses()');
  assert.ok(start > 0 && end > start, 'found IS_EXE logging block');
  const block = serverSrc.slice(start, end);
  assert.match(block, /stream\.on\('error',\s*\(\)\s*=>\s*\{\}\)/, 'must attach error listener on every log stream');
  assert.match(block, /rotateLogIfNeeded/, 'must rotate during runtime');
  assert.match(block, /LOG_MAX_BYTES\s*=\s*5\s*<<\s*20/, 'expected 5 MiB rotation cap');

  // Execute extracted logger in sandbox with a tiny rotation threshold (200 bytes)
  const logDir = path.join(tmpRoot, 'n15-logs');
  const patched = block.replace('const LOG_MAX_BYTES = 5 << 20;', 'const LOG_MAX_BYTES = 200;');
  const fakeConsole = { log: () => {}, warn: () => {}, error: () => {} };
  const fakeProcess = new EventEmitter();
  const streams = [];
  const fsWrap = Object.create(fs);
  fsWrap.createWriteStream = (...a) => {
    const s = fs.createWriteStream(...a);
    streams.push(s);
    return s;
  };
  vm.runInNewContext(patched, { IS_EXE: true, DATA_DIR: logDir, fs: fsWrap, path, console: fakeConsole, process: fakeProcess, Buffer });

  fakeConsole.log('A'.repeat(150));
  fakeConsole.log('B'.repeat(150)); // pushes past 200 bytes -> rotates to .old
  await sleep(100);
  assert.ok(fs.existsSync(path.join(logDir, 'allmind.log.old')), 'allmind.log.old must be created on runtime rotation');
  assert.ok(fs.existsSync(path.join(logDir, 'allmind.log')), 'allmind.log must be reopened after rotation');
  // Emit ENOSPC on active stream: must NOT throw unhandled error
  assert.doesNotThrow(() => streams.at(-1).emit('error', Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })));
  for (const s of streams) try { s.end(); } catch {}
  await sleep(50);
});

// ---------------- N17: bounded blockedLog, Access.fails, DriveUploader.items, StreamReports chatterSet, ChzzkSession timers ----------------
test('N17: server.js noteBlocked caps blockedLog size', () => {
  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/server.js'), 'utf8');
  const start = serverSrc.indexOf('const blockedLog = new Map();');
  const end = serverSrc.indexOf('function guard(req, url)');
  assert.ok(start > 0 && end > start);
  const block = serverSrc.slice(start, end);
  const ctx = { Map, Date, console: { log: () => {} } };
  vm.runInNewContext(`${block}; this.blockedLog = blockedLog; this.noteBlocked = noteBlocked;`, ctx);
  for (let i = 0; i < 700; i++) ctx.noteBlocked(`k${i}`, `msg ${i}`);
  assert.ok(ctx.blockedLog.size <= 500, `expected blockedLog.size <= 500, got ${ctx.blockedLog.size}`);
});

test('N17: Access.fails prunes expired entries and caps map size at 500', () => {
  const access = new Access();
  access.configure({ enabled: true, pin: '1234' });
  const now = Date.now();
  for (let i = 0; i < 600; i++) {
    access.fails.set(`10.0.0.${i}`, { n: 1, until: 0, locks: 0, lastAt: now });
  }
  access._pruneFails(now);
  assert.equal(access.fails.size, 500, 'fails map must be capped at 500');

  // Expired entries are pruned
  access.fails.set('10.0.1.1', { n: 1, until: now - 1000, locks: 0, lastAt: now - 2 * 3600 * 1000 });
  access._pruneFails(now);
  assert.equal(access.fails.has('10.0.1.1'), false, 'expired entry must be pruned');
});

test('N17: DriveUploader._save trims this.items in memory', () => {
  const g = { has: () => true, driveFull: () => true, configured: () => true };
  const drive = new DriveUploader({ drive: { enabled: true } }, g, { busy: () => true });
  drive.items = Array.from({ length: 150 }, (_, i) => ({
    id: `d${i}`, name: `v${i}.mp4`, kind: 'video', status: 'done', size: 10, offset: 10, at: i,
  }));
  drive._save(true);
  assert.equal(drive.items.length, 100, `expected in-memory items trimmed to 100, got ${drive.items.length}`);
});

test('N17: StreamReports uses in-memory chatterSet while preserving JSON array format', async () => {
  const chzzk = new EventEmitter();
  chzzk.chatState = 'connected';
  const youtube = new EventEmitter();
  youtube.status = () => ({ enabled: false, hasKey: false });
  const obs = new EventEmitter();
  obs.call = async () => ({});
  const markers = new EventEmitter();
  markers.status = () => ({ count: 0 });
  const drive = { status: () => ({ items: [] }) };

  const rep = new StreamReports({ obs, chzzk, youtube, markers, drive });
  await rep.start();
  chzzk.emit('live-chat', [
    { kind: 'chat', uid: 'u1' },
    { kind: 'chat', uid: 'u1' },
    { kind: 'chat', uid: 'u2' },
  ]);
  assert.ok(rep.chatterSet instanceof Set, 'must maintain in-memory Set');
  assert.equal(rep.chatterSet.size, 2);
  assert.ok(Array.isArray(rep.cur.chatters), 'serialized cur.chatters must stay an Array');
  assert.deepEqual(rep.cur.chatters, ['u1', 'u2']);
  assert.equal(rep.cur.newChatters, 2);
  const done = await rep.finish();
  assert.equal(done.chatters, 2);
  assert.equal(rep.chatterSet.size, 0);
});

test('N17: ChzzkSession._scheduleRoll removes cleared rollTimer from this.timers', () => {
  const open = { loggedIn: () => true, auth: { expiresAt: Date.now() + 3600_000 } };
  const s = new ChzzkSession({ open, log: () => {} });
  try {
    s._scheduleRoll();
    s._scheduleRoll();
    s._scheduleRoll();
    assert.equal(s.timers.size, 1, `expected 1 active rollTimer in this.timers, got ${s.timers.size}`);
  } finally {
    s.stop();
  }
});

// ---------------- N18: obs64.exe / obs32.exe / obs.exe consistency ----------------
test('N18: isObsRunning, obsStartTime, and closeObs handle obs64.exe, obs32.exe, and obs.exe', async () => {
  for (const name of ['obs64.exe', 'obs32.exe', 'obs.exe']) {
    const running = await win.isObsRunning({
      isWin: true,
      run: async () => ({ ok: true, stdout: `"${name}","1234","Console","1","100,000 K"\r\n` }),
    });
    assert.equal(running, true, `should detect ${name}`);
  }
  const falseMatch = await win.isObsRunning({
    isWin: true,
    run: async () => ({ ok: true, stdout: `"myobs64.exe","1234","Console","1","100,000 K"\r\n` }),
  });
  assert.equal(falseMatch, false, 'must not false-match myobs64.exe');

  let psScript = '';
  const start = await win.obsStartTime({
    isWin: true,
    exe: 'C:\\OBS\\obs.exe',
    powershell: async (s) => { psScript = s; return { ok: true, stdout: '1700000000000' }; },
  });
  assert.equal(start, 1700000000000);
  assert.match(psScript, /Get-Process -Name obs\b/);

  const killed = [];
  const ok = await win.closeObs(500, {
    isWin: true,
    pollMs: 10,
    run: async (_file, args) => { killed.push(args[1]); return { ok: true, stdout: '', stderr: '' }; },
    isRunning: async () => false,
  });
  assert.equal(ok, true);
  assert.deepEqual(killed, ['obs64.exe', 'obs32.exe', 'obs.exe']);
});

// ---------------- N20: launcher ?lite=1 SSE + stale watchdog ----------------
test('N20: public/launcher.js connects to /api/events?lite=1 with stale-SSE watchdog', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'public/launcher.js'), 'utf8');
  assert.match(src, /new EventSource\('\/api\/events\?lite=1'\)/, 'must open lite SSE feed');
  assert.match(src, /SSE_STALE_MS/, 'must define stale watchdog threshold');
  assert.match(src, /addEventListener\('ping'/, 'must touch watchdog on ping');
  assert.match(src, /EventSource\.CLOSED/, 'must detect CLOSED state');
  assert.match(src, /visibilitychange/, 'must check wake on visibilitychange');
  assert.match(src, /addEventListener\('online'/, 'must check wake on online');
});

test('N20: src/server.js keeps ?lite=1 clients separate from dashboard clients', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'src/server.js'), 'utf8');
  assert.match(src, /const launcherClients = new Set\(\)/, 'must define launcherClients set');
  assert.match(src, /url\.searchParams\.get\('lite'\) === '1'/, 'must handle ?lite=1');
  assert.match(src, /launcherClients\.add\(res\)/, 'must add lite clients to launcherClients');
  assert.match(src, /if \(launcherClients\.size\) sendLauncherAll\('state', st\)/, 'must send state to launcherClients');
  assert.match(src, /sendLauncherAll\('bye', \{\}\)/, 'must send bye to launcherClients');
});
