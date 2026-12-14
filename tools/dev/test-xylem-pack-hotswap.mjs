// Server + SSE end-to-end test of the Xylem pack hot-swap on the real server process (docs/plans/archive/xylem.md):
//   node --test tools/dev/test-xylem-pack-hotswap.mjs
// Mock only: the pack is served by a local HTTP server, OBS/Chzzk are unreachable, no window opens.
// Contract: a newer pack is downloaded, verified and switched to WITHOUT restarting Allmind; the served manifest and files follow
// the new pack, the Xylem page channel (/api/xylem/events) and the unified overlay channel (/api/xylem/overlay/events) both get
// `reload`, a pack that fails verification changes nothing and sends no `reload` before the closing barrier (step 10: the streams are
// ordered, and a final rollback must be the next reload after the forward switch), and `use` rolls back.
// The browser side (`location.reload()` in public/xylem/xylem.js, overlay.js, legacy-host.js) is in test-xylem-reload-browser.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BUILTIN_DIR = path.join(ROOT, 'public', 'xylem');
const builtin = JSON.parse(fs.readFileSync(path.join(BUILTIN_DIR, 'manifest.json'), 'utf8'));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NEW_VERSION = '99.0.0';
const NEW_OVERLAY = '<!doctype html><title>hot-swapped</title><p id="marker">PACK-99-ROULETTE</p>';
const NEW_EXTRA = 'export const probe = "PACK-99-EXTRA";\n';
const BROKEN_VERSION = '99.0.1';

let tmp; let server; let packServer; let port; let packPort; let serverLog = '';
let packFiles; // name -> Buffer served by the fake pack host
let remoteManifest; // manifest the fake pack host serves

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => resolve(p)); });
});

function request(method, p, { body, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.setTimeout(timeout, () => req.destroy(new Error(`timeout ${method} ${p}`)));
    if (data) req.write(data);
    req.end();
  });
}
const get = (p) => request('GET', p);
const post = (p, body = {}) => request('POST', p, { body });

// an open SSE client: collects {event, data}; wait(pred) resolves with the first matching event
const openStreams = new Set();
function openSse(p) {
  const events = [];
  const waiters = [];
  let buf = '';
  const req = http.get({ host: '127.0.0.1', port, path: p, headers: { accept: 'text/event-stream' }, agent: false });
  req.on('response', (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = /^event: (.*)$/m.exec(block)?.[1];
        const raw = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.replace(/^data: ?/, '')).join('\n');
        if (!event) continue;
        let data = raw;
        try { data = JSON.parse(raw); } catch {}
        const ev = { event, data };
        events.push(ev);
        for (const w of [...waiters]) if (w.pred(ev)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(ev); }
      }
    });
  });
  req.on('error', () => {});
  openStreams.add(req);
  return {
    events,
    wait(pred, ms = 8000) {
      const hit = events.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const k = waiters.indexOf(w);
          if (k >= 0) { waiters.splice(k, 1); reject(new Error(`no matching SSE event within ${ms} ms; got ${JSON.stringify(events.map((e) => e.event))}`)); }
        }, ms);
        const w = { pred, resolve: (ev) => { clearTimeout(timer); resolve(ev); } };
        waiters.push(w);
      });
    },
    close: () => { openStreams.delete(req); req.destroy(); },
  };
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-hotswap-'));
  const music = path.join(tmp, 'music'); const sounds = path.join(tmp, 'sounds');
  fs.mkdirSync(music); fs.mkdirSync(sounds);

  packFiles = new Map([['roulette.html', Buffer.from(NEW_OVERLAY)], ['hotswap-probe.js', Buffer.from(NEW_EXTRA)]]);
  const manifestFor = (version) => ({ ...builtin, version, minAllmind: '0.0.1', files: Object.fromEntries([...packFiles].map(([n, b]) => [n, sha(b)])) });
  remoteManifest = manifestFor(NEW_VERSION);
  packServer = http.createServer((req, res) => {
    const name = path.basename(new URL(req.url, 'http://x').pathname);
    if (name === 'manifest.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(remoteManifest)); }
    const buf = packFiles.get(name);
    if (!buf) { res.writeHead(404); return res.end(); }
    res.writeHead(200); res.end(buf);
  });
  await new Promise((r) => packServer.listen(0, '127.0.0.1', r));
  packPort = packServer.address().port;
  packServer.manifestFor = manifestFor;

  // The free port is reserved then released before the child binds it, so another process may grab it in between. Both a port
  // collision (exit 98) and an already-running Allmind (exit 0) mean this test should try a fresh port.
  const attempts = 5;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    port = await freePort();
    serverLog = '';
    console.log(`# start-up attempt ${attempt}/${attempts} on port :${port}`);
    const r = await startServer(music, sounds);
    if (r === 'up') return;
    await stopServer();
    const retryable = r === 'exited' && (server.exitCode === 98 || server.exitCode === 0);
    if (!retryable) throw new Error(`Allmind failed to start (${r}, exit ${server.exitCode}, attempt ${attempt}, port :${port}); not a retryable port collision or existing Allmind
${serverLog}`);
    if (attempt === attempts) throw new Error(`Allmind did not start after ${attempts} attempts (retryable exit each time, last :${port}, exit ${server.exitCode})
${serverLog}`);
  }
});

// 'up' once our own child answers /api/ping as Allmind AND has written its bgm.json into OUR data dir (a squatter on the port
// cannot do that); 'exited' if the child died first; 'timeout' if it never came up
async function startServer(music, sounds) {
  const config = {
    obs: { password: 'x', url: 'ws://127.0.0.1:1', path: '' },
    bgm: { folder: music }, soundboard: { folder: sounds },
    chzzk: { apiBase: 'http://127.0.0.1:1', gameApiBase: 'http://127.0.0.1:1', chatServer: 'ws://127.0.0.1:1/chat', pollSeconds: 60, channelId: '0123456789abcdef0123456789abcdef' },
    app: { startObs: false, openWindowOnStart: false },
    update: { apiBase: 'http://127.0.0.1:1' },
    xylem: { packUrl: `http://127.0.0.1:${packPort}/` },
    vts: { enabled: false },
    server: { port },
  };
  fs.writeFileSync(path.join(tmp, 'config.json'), JSON.stringify(config));
  server = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: { ...process.env, ALLMIND_DEV: '1', ALLMIND_CONFIG: path.join(tmp, 'config.json'), ALLMIND_DATA: path.join(tmp, 'data'), ALLMIND_UPDATES_DIR: path.join(tmp, 'updates'), ALLMIND_OBS_LOG_DIR: path.join(tmp, 'obs-logs'), XYLEM_PACK_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(server, 'close');
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  for (let i = 0; i < 80; i++) {
    if (server.exitCode !== null || server.signalCode !== null) { await closed; return 'exited'; } // 'close' = stdio drained, so serverLog is complete
    try {
      // a port owner that never answers must neither hide the child's exit nor stall start-up for the 15 s request timeout
      const r = await Promise.race([request('GET', '/api/ping', { timeout: 2000 }), closed.then(() => ({ status: 0 }))]);
      if (r.status === 200 && r.json?.app === 'allmind' && server.exitCode === null && fs.existsSync(path.join(tmp, 'data', 'bgm.json'))) return 'up';
    } catch {}
    await sleep(250);
  }
  return 'timeout';
}

async function stopServer() {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    const hard = setTimeout(() => server.kill('SIGKILL'), 5000);
    await exited;
    clearTimeout(hard);
  }
}

after(async () => {
  for (const req of openStreams) req.destroy();
  openStreams.clear();
  await stopServer();
  if (packServer) {
    packServer.closeAllConnections?.();
    await new Promise((r) => packServer.close(r));
  }
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

const reloads = (c) => c.events.filter((e) => e.event === 'reload');

test('server reports a deterministic exit code when its port is already in use', async () => {
  const blocker = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
  await new Promise((resolve) => blocker.listen(0, '0.0.0.0', resolve));
  const collisionPort = blocker.address().port;
  const collisionConfig = path.join(tmp, 'collision-config.json');
  const config = JSON.parse(fs.readFileSync(path.join(tmp, 'config.json'), 'utf8'));
  config.server.port = collisionPort;
  fs.writeFileSync(collisionConfig, JSON.stringify(config));
  try {
    const child = spawn(process.execPath, ['src/server.js'], {
      cwd: ROOT,
      env: { ...process.env, ALLMIND_DEV: '1', ALLMIND_CONFIG: collisionConfig, ALLMIND_DATA: path.join(tmp, 'collision-data'), ALLMIND_UPDATES_DIR: path.join(tmp, 'collision-updates'), ALLMIND_OBS_LOG_DIR: path.join(tmp, 'collision-obs-logs'), XYLEM_PACK_URL: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (d) => { output += d; });
    child.stderr.on('data', (d) => { output += d; });
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; child.kill(); }, 15000);
    let code; let signal;
    try {
      [code, signal] = await once(child, 'close');
    } finally {
      clearTimeout(timeout);
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
    assert.equal(timedOut, false, `collision child timed out\n${output}`);
    assert.equal(signal, null);
    assert.equal(code, 98, output);
    assert.match(output, /EADDRINUSE/);
    assert.match(output, new RegExp(`port :${collisionPort}\\b`));
  } finally {
    blocker.closeAllConnections();
    await new Promise((resolve) => blocker.close(resolve));
  }
});

test('server exits 0 when it recognizes the running Allmind on the port', async () => {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: { ...process.env, ALLMIND_DEV: '1', ALLMIND_CONFIG: path.join(tmp, 'config.json'), ALLMIND_DATA: path.join(tmp, 'recognized-data'), ALLMIND_UPDATES_DIR: path.join(tmp, 'recognized-updates'), ALLMIND_OBS_LOG_DIR: path.join(tmp, 'recognized-obs-logs'), XYLEM_PACK_URL: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; child.kill(); }, 15000);
  let code; let signal;
  try {
    [code, signal] = await once(child, 'close');
  } finally {
    clearTimeout(timeout);
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
  assert.equal(timedOut, false, `recognized-Allmind child timed out\n${output}`);
  assert.equal(signal, null);
  assert.equal(code, 0, output);
});

test('hot-swap: built-in pack -> downloaded pack without a restart, then a bad pack changes nothing, then rollback', async () => {
  const pid = server.pid;
  const builtinOverlay = fs.readFileSync(path.join(BUILTIN_DIR, 'roulette.html'));
  const servedManifest = async () => (await get('/xylem/manifest.json')).json;

  // 1. the built-in pack is served first, manifest included
  const s0 = (await get('/api/xylem/state')).json;
  assert.equal(s0.pack.version, builtin.version);
  assert.equal(s0.pack.active, null);
  const m0 = await servedManifest();
  assert.equal(m0.version, builtin.version);
  assert.deepEqual(m0.files, builtin.files);
  const page0 = await get('/xylem/roulette.html');
  assert.equal(page0.status, 200);
  assert.equal(page0.text, builtinOverlay.toString('utf8'));
  assert.equal((await get('/xylem/hotswap-probe.js')).status, 404);
  const etag0 = page0.headers.etag;

  // 2. the Xylem page channel and the unified overlay channel are open; both announce the built-in version
  const page = openSse('/api/xylem/events');
  const overlay = openSse('/api/xylem/overlay/events');
  assert.equal((await page.wait((e) => e.event === 'hello')).data.pack, builtin.version);
  assert.equal((await overlay.wait((e) => e.event === 'hello')).data.pack, builtin.version);

  // 3. apply the newer pack on the running server
  const applied = await post('/api/xylem/apply');
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.json.pack.version, NEW_VERSION);
  assert.equal(applied.json.pack.active, NEW_VERSION);

  // 4. both open channels are told to reload, with the new version
  assert.equal((await page.wait((e) => e.event === 'reload')).data.version, NEW_VERSION);
  assert.equal((await overlay.wait((e) => e.event === 'reload')).data.version, NEW_VERSION);

  // 5. served manifest, files, status and fresh clients reflect the new pack and nothing stale
  const m1 = await servedManifest();
  assert.equal(m1.version, NEW_VERSION);
  assert.deepEqual(m1.files, remoteManifest.files);
  const page1 = await get('/xylem/roulette.html');
  assert.equal(page1.text, NEW_OVERLAY);
  assert.notEqual(page1.headers.etag, etag0);
  assert.equal((await get('/xylem/hotswap-probe.js')).text, NEW_EXTRA);
  const s1 = (await get('/api/xylem/state')).json;
  assert.equal(s1.pack.version, NEW_VERSION);
  assert.equal(s1.pack.active, NEW_VERSION);
  assert.deepEqual(s1.pack.rollback, []);
  const freshPage = openSse('/api/xylem/events');
  const freshOverlay = openSse('/api/xylem/overlay/events');
  assert.equal((await freshPage.wait((e) => e.event === 'hello')).data.pack, NEW_VERSION);
  assert.equal((await freshOverlay.wait((e) => e.event === 'hello')).data.pack, NEW_VERSION);
  freshPage.close();
  freshOverlay.close();
  // files the new pack does not ship still come from the built-in pack
  assert.equal((await get('/xylem/xylem.css')).text, fs.readFileSync(path.join(BUILTIN_DIR, 'xylem.css'), 'utf8'));

  // 6. the very same process served all of it, and the swap is on disk under the data dir
  assert.equal(server.pid, pid);
  assert.equal(server.exitCode, null);
  assert.ok(fs.existsSync(path.join(tmp, 'data', 'xylem-pack', NEW_VERSION, 'manifest.json')));

  // 7. a newer pack whose file fails its hash is refused: same pack, same manifest, no reload on either channel
  const good = packServer.manifestFor(BROKEN_VERSION);
  remoteManifest = { ...good, files: { ...good.files, 'roulette.html': '0'.repeat(64) } };
  const pageSeen = reloads(page).length;
  const overlaySeen = reloads(overlay).length;
  const bad = await post('/api/xylem/apply');
  assert.notEqual(bad.status, 200, bad.text);
  assert.equal((await get('/api/xylem/state')).json.pack.version, NEW_VERSION);
  assert.equal((await servedManifest()).version, NEW_VERSION);
  assert.equal((await get('/xylem/roulette.html')).text, NEW_OVERLAY);
  // No reload assertion here: events travel on other TCP sockets, so "nothing arrived yet" proves nothing. The reload list is checked
  // at the end (after step 9), once the later reloads have arrived.
  assert.equal(fs.existsSync(path.join(tmp, 'data', 'xylem-pack', BROKEN_VERSION)), false);
  assert.equal(fs.existsSync(path.join(tmp, 'data', 'xylem-pack', `.${BROKEN_VERSION}.tmp`)), false);

  // 8. rollback to the built-in pack: both channels reload again and the built-in manifest and files are back
  const rolled = await post('/api/xylem/use', { version: null });
  assert.equal(rolled.status, 200, rolled.text);
  assert.equal((await page.wait((e) => e.event === 'reload' && e.data.version === builtin.version)).data.version, builtin.version);
  assert.equal((await overlay.wait((e) => e.event === 'reload' && e.data.version === builtin.version)).data.version, builtin.version);
  const m2 = await servedManifest();
  assert.equal(m2.version, builtin.version);
  assert.deepEqual(m2.files, builtin.files);
  assert.equal((await get('/xylem/roulette.html')).text, builtinOverlay.toString('utf8'));
  assert.equal((await get('/xylem/hotswap-probe.js')).status, 404);
  const s2 = (await get('/api/xylem/state')).json;
  assert.equal(s2.pack.version, builtin.version);
  assert.equal(s2.pack.active, null);
  assert.deepEqual(s2.pack.rollback, [NEW_VERSION]);

  // 9. and forward again to the downloaded version without downloading it a second time
  const fwd = await post('/api/xylem/use', { version: NEW_VERSION });
  assert.equal(fwd.status, 200, fwd.text);
  assert.equal((await servedManifest()).version, NEW_VERSION);
  assert.equal((await get('/xylem/roulette.html')).text, NEW_OVERLAY);

  // 10. refusal check, last: each stream is ordered, so a reload from the refused pack was emitted before step 9's reload and shows up
  // ahead of it in the list. A final rollback is the closing barrier: once it has arrived on both streams, every reload emitted
  // up to then has been delivered, so the list is complete without waiting a fixed time.
  assert.equal((await page.wait((e) => e.event === 'reload' && e.data.version === NEW_VERSION && reloads(page).length >= pageSeen + 2)).data.version, NEW_VERSION);
  assert.equal((await overlay.wait((e) => e.event === 'reload' && e.data.version === NEW_VERSION && reloads(overlay).length >= overlaySeen + 2)).data.version, NEW_VERSION);
  const closing = await post('/api/xylem/use', { version: null });
  assert.equal(closing.status, 200, closing.text);
  await page.wait((e) => e.event === 'reload' && e.data.version === builtin.version && reloads(page).length >= pageSeen + 3);
  await overlay.wait((e) => e.event === 'reload' && e.data.version === builtin.version && reloads(overlay).length >= overlaySeen + 3);
  for (const [name, c, seen] of [['page', page, pageSeen], ['overlay', overlay, overlaySeen]]) {
    const vs = reloads(c).map((e) => e.data.version);
    assert.deepEqual(vs.slice(seen), [builtin.version, NEW_VERSION, builtin.version], `${name}: only the rollback, the forward switch and the closing rollback may reload after the refused pack, got ${JSON.stringify(vs)}`);
  }

  assert.equal(server.pid, pid);
  assert.equal(server.exitCode, null);
});
