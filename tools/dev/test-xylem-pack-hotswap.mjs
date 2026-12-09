// End-to-end test of the Xylem pack hot-swap on the real server process (docs/plans/archive/xylem.md):
//   node --test tools/dev/test-xylem-pack-hotswap.mjs
// Mock only: the pack is served by a local HTTP server, OBS/Chzzk are unreachable, no window opens.
// Contract: a newer pack is downloaded, verified and switched to WITHOUT restarting Allmind; served pages, manifest/version and
// the open SSE clients all follow the new pack, a pack that fails verification changes nothing, and `use` rolls back.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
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

function request(method, p, { body } = {}) {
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
    req.setTimeout(15000, () => req.destroy(new Error(`timeout ${method} ${p}`)));
    if (data) req.write(data);
    req.end();
  });
}
const get = (p) => request('GET', p);
const post = (p, body = {}) => request('POST', p, { body });

// an open SSE client: collects {event, data}; wait(pred) resolves with the first matching event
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
  return {
    events,
    wait(pred, ms = 8000) {
      const hit = events.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => { const k = waiters.indexOf(w); if (k >= 0) { waiters.splice(k, 1); reject(new Error(`no matching SSE event within ${ms} ms; got ${JSON.stringify(events.map((e) => e.event))}`)); } }, ms).unref();
      });
    },
    close: () => req.destroy(),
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

  port = await freePort();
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
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  for (let i = 0; i < 80; i++) {
    try { if ((await get('/api/ping')).status === 200) return; } catch {}
    await sleep(250);
  }
  throw new Error(`Allmind did not start on :${port}\n${serverLog}`);
});

after(async () => {
  server?.kill();
  packServer?.close();
  await sleep(300);
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

test('hot-swap: built-in pack -> downloaded pack without a restart, then a bad pack changes nothing, then rollback', async () => {
  const pid = server.pid;
  const builtinOverlay = fs.readFileSync(path.join(BUILTIN_DIR, 'roulette.html'));

  // 1. the built-in pack is served first
  const s0 = (await get('/api/xylem/state')).json;
  assert.equal(s0.pack.version, builtin.version);
  assert.equal(s0.pack.active, null);
  const page0 = await get('/xylem/roulette.html');
  assert.equal(page0.status, 200);
  assert.equal(page0.text, builtinOverlay.toString('utf8'));
  assert.equal((await get('/xylem/hotswap-probe.js')).status, 404);
  const etag0 = page0.headers.etag;

  // 2. an overlay and a Xylem page are open; both announce the built-in version
  const overlay = openSse('/api/xylem/events');
  const hello0 = await overlay.wait((e) => e.event === 'hello');
  assert.equal(hello0.data.pack, builtin.version);

  // 3. apply the newer pack on the running server
  const applied = await post('/api/xylem/apply');
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.json.pack.version, NEW_VERSION);
  assert.equal(applied.json.pack.active, NEW_VERSION);

  // 4. open clients are told to reload, with the new version
  const reload = await overlay.wait((e) => e.event === 'reload');
  assert.equal(reload.data.version, NEW_VERSION);

  // 5. served files, status and a fresh client reflect the new pack and nothing stale
  const page1 = await get('/xylem/roulette.html');
  assert.equal(page1.text, NEW_OVERLAY);
  assert.notEqual(page1.headers.etag, etag0);
  assert.equal((await get('/xylem/hotswap-probe.js')).text, NEW_EXTRA);
  const s1 = (await get('/api/xylem/state')).json;
  assert.equal(s1.pack.version, NEW_VERSION);
  assert.equal(s1.pack.active, NEW_VERSION);
  assert.deepEqual(s1.pack.rollback, []);
  const fresh = openSse('/api/xylem/events');
  assert.equal((await fresh.wait((e) => e.event === 'hello')).data.pack, NEW_VERSION);
  fresh.close();
  // files the new pack does not ship still come from the built-in pack
  assert.equal((await get('/xylem/xylem.css')).text, fs.readFileSync(path.join(BUILTIN_DIR, 'xylem.css'), 'utf8'));

  // 6. the very same process served all of it
  assert.equal(server.pid, pid);
  assert.equal(server.exitCode, null);

  // 7. the swap is persisted: the pack is on disk under the data dir
  assert.ok(fs.existsSync(path.join(tmp, 'data', 'xylem-pack', NEW_VERSION, 'manifest.json')));

  // 8. a newer pack whose file fails its hash is refused and the active pack stays as it was
  remoteManifest = { ...packServer.manifestFor(BROKEN_VERSION), files: { ...packServer.manifestFor(BROKEN_VERSION).files, 'roulette.html': '0'.repeat(64) } };
  const events0 = overlay.events.length;
  const bad = await post('/api/xylem/apply');
  assert.notEqual(bad.status, 200, bad.text);
  assert.equal((await get('/api/xylem/state')).json.pack.version, NEW_VERSION);
  assert.equal((await get('/xylem/roulette.html')).text, NEW_OVERLAY);
  assert.equal(overlay.events.slice(events0).filter((e) => e.event === 'reload').length, 0);
  assert.equal(fs.existsSync(path.join(tmp, 'data', 'xylem-pack', BROKEN_VERSION)), false);

  // 9. rollback to the built-in pack: clients reload again and the built-in files are back
  const rolled = await post('/api/xylem/use', { version: null });
  assert.equal(rolled.status, 200, rolled.text);
  const reload2 = await overlay.wait((e) => e.event === 'reload' && e.data.version === builtin.version);
  assert.equal(reload2.data.version, builtin.version);
  assert.equal((await get('/xylem/roulette.html')).text, builtinOverlay.toString('utf8'));
  assert.equal((await get('/xylem/hotswap-probe.js')).status, 404);
  const s2 = (await get('/api/xylem/state')).json;
  assert.equal(s2.pack.version, builtin.version);
  assert.equal(s2.pack.active, null);
  assert.deepEqual(s2.pack.rollback, [NEW_VERSION]);

  // 10. and forward again to the downloaded version without downloading it a second time
  const fwd = await post('/api/xylem/use', { version: NEW_VERSION });
  assert.equal(fwd.status, 200, fwd.text);
  assert.equal((await get('/xylem/roulette.html')).text, NEW_OVERLAY);

  assert.equal(server.pid, pid);
  assert.equal(server.exitCode, null);
  overlay.close();
});
