// Targeted regression tests for remaining long-stream hardening items (N8 repo half, N14, N15, N17, N18, N20).
// Exits cleanly without --test-force-exit.
//   node --test tools/dev/test-longstream-n8-n20.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-n8-n20-test-'));
process.env.ALLMIND_DATA = path.join(tmpRoot, 'data');
fs.mkdirSync(process.env.ALLMIND_DATA, { recursive: true });

const win = await import('../../src/win.js');
const { flushState } = await import('../../src/config.js');
const { ChzzkRemote } = await import('../../src/remote.js');
const { Interact } = await import('../../src/donation.js');
const { Access } = await import('../../src/access.js');
const { DriveUploader } = await import('../../src/drive.js');
const { StreamReports } = await import('../../src/report.js');
const { ChzzkSession } = await import('../../src/chzzkofficial.js');

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test.after(() => {
  try { flushState(); } catch {}
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
});

// Helper: genuinely silent raw TCP/WS peer — completes HTTP Upgrade handshake,
// then NEVER sends any WebSocket reply or close frame.
async function startSilentWsPeer() {
  let handshakes = 0;
  const sockets = new Set();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => {});
    let upgraded = false;
    let buf = '';
    sock.on('data', (chunk) => {
      if (upgraded) return; // swallow all WS frames silently; never send replies or close frames
      buf += chunk.toString('latin1');
      if (!buf.includes('\r\n\r\n')) return;
      const m = /Sec-WebSocket-Key:\s*(.+)\r\n/i.exec(buf);
      if (!m) return;
      upgraded = true;
      handshakes++;
      const accept = crypto.createHash('sha1').update(m[1].trim() + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: server.address().port,
    handshakes: () => handshakes,
    close: async () => {
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    },
  };
}

// Helper: minimal /json/list HTTP server pointing at the silent raw WS peer.
async function startJsonListServer(url, wsPort) {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify([{ type: 'page', title: 'test', url, webSocketDebuggerUrl: `ws://127.0.0.1:${wsPort}/devtools/page/1` }]));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return {
    port: srv.address().port,
    close: () => new Promise((r) => srv.close(r)),
  };
}

// ---------------- N8: launchObs timeout, closeObs Access Denied (EN/KR/CP949), app.js timeout ----------------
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

test('N8: closeObs fails fast on taskkill Access Denied (English, Korean UTF-8, and raw CP949 bytes)', async () => {
  // Real CP949 (euc-kr) bytes of: 오류: 프로세스 "obs64.exe"를 종료할 수 없습니다.\r\n이유: 액세스가 거부되었습니다.
  const cp949Bytes = Buffer.from([
    0xbf, 0xc0, 0xb7, 0xf9, 0x3a, 0x20, 0xc7, 0xc1, 0xb7, 0xce, 0xbc, 0xbc, 0xbd, 0xba, 0x20, 0x22,
    0x6f, 0x62, 0x73, 0x36, 0x34, 0x2e, 0x65, 0x78, 0x65, 0x22, 0xb8, 0xa6, 0x20, 0xc1, 0xbe, 0xb7,
    0xe1, 0xc7, 0xd2, 0x20, 0xbc, 0xf6, 0x20, 0xbe, 0xf8, 0xbd, 0xc0, 0xb4, 0xcf, 0xb4, 0xd9, 0x2e,
    0x0d, 0x0a, 0xc0, 0xcc, 0xc0, 0xaf, 0x3a, 0x20, 0xbe, 0xd7, 0xbc, 0xbc, 0xbd, 0xba, 0xb0, 0xa1,
    0x20, 0xb0, 0xc5, 0xba, 0xce, 0xb5, 0xc7, 0xbe, 0xfa, 0xbd, 0xc0, 0xb4, 0xcf, 0xb4, 0xd9, 0x2e,
  ]);
  assert.ok(!cp949Bytes.toString('utf8').includes('액세스가 거부'), 'sanity: UTF-8 decoding must garble CP949');

  const cases = [
    { label: 'EN utf8', result: { ok: false, stdout: '', stderr: 'ERROR: Reason: Access is denied.', err: new Error('denied') } },
    { label: 'KR utf8', result: { ok: false, stdout: '', stderr: '오류: 액세스가 거부되었습니다.', err: new Error('denied') } },
    { label: 'KR cp949 raw buffer', result: { ok: false, stdout: '', stderr: cp949Bytes.toString('utf8'), stderrRaw: cp949Bytes, err: new Error('denied') } },
  ];
  for (const c of cases) {
    let isRunningCalls = 0;
    const t0 = Date.now();
    await assert.rejects(
      () => win.closeObs(25000, {
        isWin: true,
        exe: 'C:\\OBS\\obs64.exe',
        pollMs: 10,
        run: async () => c.result,
        isRunning: async () => { isRunningCalls++; return true; },
      }),
      /관리자 권한/,
      `case ${c.label} should throw elevation error`,
    );
    assert.ok(Date.now() - t0 < 1000, `case ${c.label} must fail fast without polling 25 s`);
    assert.equal(isRunningCalls, 0, `case ${c.label} must not poll isObsRunning after Access Denied`);
  }
});

test('N8: public/app.js aligns /api/obs/relaunch timeout with server relaunch window', () => {
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'public/app.js'), 'utf8');
  const m = /api\('obs\/relaunch',\s*\{\},\s*\{\s*timeoutMs:\s*(\d+)\s*\}\)/.exec(appSrc);
  assert.ok(m, 'found obs/relaunch timeoutMs');
  assert.ok(Number(m[1]) >= 160000, `expected timeoutMs >= 160000, got ${m[1]}`);
});

// ---------------- N14: ChzzkRemote & Interact force-teardown on silent peer + _autoSkipTick guard ----------------
test('N14: ChzzkRemote force-drops silent CDP peer after 3 timeouts and opens a 2nd handshake', async () => {
  const peer = await startSilentWsPeer();
  const listSrv = await startJsonListServer('https://studio.chzzk.naver.com/0123456789abcdef0123456789abcdef/remotecontrol', peer.port);
  const rc = new ChzzkRemote({ interact: { debugPort: listSrv.port, retryMs: 40, pollMs: 40 } });
  rc._maxTimeouts = 3;
  try {
    // wait for first handshake
    for (let i = 0; i < 40 && !rc.connected; i++) await sleep(20);
    assert.equal(rc.connected, true, 'expected initial connection');
    assert.equal(peer.handshakes(), 1);

    // 3 consecutive timeouts against silent peer (never replies or sends close frame)
    for (let i = 0; i < 3; i++) {
      await assert.rejects(() => rc._eval('1+1', { timeoutMs: 30 }), /응답하지 않아요|연결되어 있지 않아요|closed/);
    }
    assert.equal(rc.connected, false, 'must immediately force connected=false without waiting for close frame');

    // reconnect loop must open a 2nd handshake automatically
    for (let i = 0; i < 40 && peer.handshakes() < 2; i++) await sleep(25);
    assert.ok(peer.handshakes() >= 2, `expected reconnect handshake >= 2, got ${peer.handshakes()}`);
  } finally {
    rc.stop();
    await listSrv.close();
    await peer.close();
  }
});

test('N14: Interact force-drops silent CDP peer after 3 timeouts and opens a 2nd handshake', async () => {
  const peer = await startSilentWsPeer();
  const listSrv = await startJsonListServer('https://example.test/donation', peer.port);
  const it = new Interact({
    interact: { enabled: true, debugPort: listSrv.port, targetUrlMatch: 'example.test/donation', skipSelectors: [], callTimeoutMs: 40, maxTimeouts: 3, retryMs: 40 },
  });
  try {
    // wait for first handshake (Target.setAutoAttach times out once, so connected becomes true on open)
    for (let i = 0; i < 40 && !it.connected; i++) await sleep(20);
    assert.equal(it.connected, true, 'expected initial connection');
    assert.equal(peer.handshakes(), 1);

    // drive consecutive timeouts against silent peer until watchdog trips
    for (let i = 0; i < 3 && it.connected; i++) {
      await assert.rejects(() => it.send('Runtime.evaluate', { expression: '1' }), /timed out|closed|Not connected/);
    }
    assert.equal(it.connected, false, 'must immediately force connected=false without waiting for close frame');

    // reconnect loop must open a 2nd handshake automatically
    for (let i = 0; i < 40 && peer.handshakes() < 2; i++) await sleep(25);
    assert.ok(peer.handshakes() >= 2, `expected reconnect handshake >= 2, got ${peer.handshakes()}`);
  } finally {
    it.stop();
    await listSrv.close();
    await peer.close();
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

  try {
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
  } finally {
    it.stop();
  }
});

// ---------------- N15: runtime allmind.log rotation, 400-line burst, transient error recovery ----------------
test('N15: src/server.js IS_EXE logger rotates at runtime, preserves 400-line burst, and recovers after error', async () => {
  const serverSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/server.js'), 'utf8');
  const start = serverSrc.indexOf('const LOG_MAX_BYTES =');
  const end = serverSrc.indexOf('function lanAddresses()');
  assert.ok(start > 0 && end > start, 'found IS_EXE logging block');
  const block = serverSrc.slice(start, end);
  assert.match(block, /stream\.on\('error',\s*\(\)\s*=>/, 'must attach error listener on every log stream');
  assert.match(block, /rotateLogIfNeeded/, 'must rotate during runtime');
  assert.match(block, /LOG_MAX_BYTES\s*=\s*5\s*<<\s*20/, 'expected 5 MiB rotation cap');

  const logDir = path.join(tmpRoot, 'n15-logs');
  const patched = block
    .replace('const LOG_MAX_BYTES = 5 << 20;', 'const LOG_MAX_BYTES = 200;')
    .replace('const LOG_REOPEN_COOLDOWN_MS = 30000;', 'const LOG_REOPEN_COOLDOWN_MS = 30;');
  const fakeConsole = { log: () => {}, warn: () => {}, error: () => {} };
  const fakeProcess = new EventEmitter();
  const streams = [];
  const fsWrap = Object.create(fs);
  fsWrap.createWriteStream = (...a) => {
    const s = fs.createWriteStream(...a);
    streams.push(s);
    return s;
  };
  vm.runInNewContext(patched, { IS_EXE: true, DATA_DIR: logDir, fs: fsWrap, path, console: fakeConsole, process: fakeProcess, Buffer, Date });

  try {
    fakeConsole.log('A'.repeat(150));
    // 400-line synchronous burst crossing rotation threshold must not drop lines
    for (let i = 0; i < 400; i++) fakeConsole.log(`burst-${i}`);
    await sleep(200);
    assert.ok(fs.existsSync(path.join(logDir, 'allmind.log.old')), 'allmind.log.old must be created on runtime rotation');
    assert.ok(fs.existsSync(path.join(logDir, 'allmind.log')), 'allmind.log must be reopened after rotation');
    const combined = fs.readFileSync(path.join(logDir, 'allmind.log.old'), 'utf8') + fs.readFileSync(path.join(logDir, 'allmind.log'), 'utf8');
    assert.ok(combined.includes('burst-0') && combined.includes('burst-399'), '400-line synchronous burst must not drop tail lines');

    // Emit transient ENOSPC on active stream: must NOT throw unhandled error, and must reopen after cooldown
    const countBeforeErr = streams.length;
    assert.doesNotThrow(() => streams.at(-1).emit('error', Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })));
    await sleep(60);
    fakeConsole.log('after-recovery');
    await sleep(100);
    assert.ok(streams.length > countBeforeErr, 'logger must reopen stream after cooldown following transient error');
    const finalText = fs.readFileSync(path.join(logDir, 'allmind.log'), 'utf8');
    assert.ok(finalText.includes('after-recovery'), 'post-recovery log line must be written');
  } finally {
    for (const s of streams) try { s.end(); } catch {}
    await sleep(50);
  }
});

// ---------------- N17: bounded blockedLog, Access.fails 24h backoff, DriveUploader.items, StreamReports, ChzzkSession ----------------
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

test('N17: Access.fails preserves per-IP lockout doubling across 24 h and caps map size at 500', () => {
  const access = new Access();
  access.configure({ enabled: true, pin: '1234' });
  const now = Date.now();
  // Entry from 2 hours ago (past old 1h TTL, within 24h TTL) must be kept to preserve exponential backoff
  access.fails.set('10.0.9.9', { n: 0, until: now - 3600 * 1000, locks: 2, lastAt: now - 2 * 3600 * 1000 });
  access._pruneFails(now);
  assert.equal(access.fails.has('10.0.9.9'), true, 'entry within 24 h must be kept for backoff doubling');

  // Entry older than 24 hours must be pruned
  access.fails.set('10.0.1.1', { n: 1, until: now - 25 * 3600 * 1000, locks: 1, lastAt: now - 25 * 3600 * 1000 });
  access._pruneFails(now);
  assert.equal(access.fails.has('10.0.1.1'), false, 'entry older than 24 h must be pruned');

  for (let i = 0; i < 600; i++) {
    access.fails.set(`10.0.0.${i}`, { n: 1, until: 0, locks: 0, lastAt: now });
  }
  access._pruneFails(now);
  assert.equal(access.fails.size, 500, 'fails map must be capped at 500');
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

// ---------------- N20: launcher ?lite=1 SSE + stale watchdog + bye stops reconnect ----------------
test('N20: public/launcher.js connects to /api/events?lite=1, has stale watchdog, and stops permanently on bye', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'public/launcher.js'), 'utf8');
  const start = src.indexOf('const SSE_STALE_MS =');
  const end = src.indexOf('function renderLive()');
  assert.ok(start > 0 && end > start, 'found launcher connectEvents block');
  const block = src.slice(start, end);

  let esCount = 0;
  let lastEs = null;
  let clearedIntervals = 0;
  const docHandlers = {};
  const winHandlers = {};
  class FakeEventSource {
    static CLOSED = 2;
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.listeners = {};
      esCount++;
      lastEs = this;
    }
    addEventListener(name, fn) { this.listeners[name] = fn; }
    close() { this.readyState = 2; }
  }
  const ctx = {
    EventSource: FakeEventSource,
    Date,
    JSON,
    renderLive: () => {},
    document: {
      hidden: false,
      body: { innerHTML: '' },
      addEventListener: (k, fn) => { docHandlers[k] = fn; },
    },
    window: { addEventListener: (k, fn) => { winHandlers[k] = fn; } },
    setInterval: () => 123,
    clearInterval: () => { clearedIntervals++; },
  };
  vm.runInNewContext(`${block}; connectEvents();`, ctx);
  assert.equal(esCount, 1);
  assert.equal(lastEs.url, '/api/events?lite=1');
  assert.equal(typeof lastEs.listeners.ping, 'function');

  // Fire bye: must clear timer, close ES, and prevent visibilitychange/online from reopening
  lastEs.listeners.bye();
  assert.equal(clearedIntervals, 1, 'bye must clear stale timer');
  assert.equal(lastEs.readyState, 2, 'bye must close EventSource');
  docHandlers.visibilitychange();
  winHandlers.online();
  assert.equal(esCount, 1, 'visibilitychange/online after bye must NOT reopen EventSource');
});

test('N20: src/server.js keeps ?lite=1 clients separate from dashboard clients', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'src/server.js'), 'utf8');
  assert.match(src, /const launcherClients = new Set\(\)/, 'must define launcherClients set');
  assert.match(src, /url\.searchParams\.get\('lite'\) === '1'/, 'must handle ?lite=1');
  assert.match(src, /launcherClients\.add\(res\)/, 'must add lite clients to launcherClients');
  assert.match(src, /if \(launcherClients\.size\) sendLauncherAll\('state', st\)/, 'must send state to launcherClients');
  assert.match(src, /sendLauncherAll\('bye', \{\}\)/, 'must send bye to launcherClients');
});
