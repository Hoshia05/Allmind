// Browser end-to-end test of the Xylem pack-switch reload (the half that tools/dev/test-xylem-pack-hotswap.mjs cannot see:
// `location.reload()` in public/xylem/xylem.js, overlay.js and legacy-host.js), headless Chromium against a real server process.
//   node --test tools/dev/test-xylem-reload-browser.mjs        (Playwright: npm install --no-save playwright; npx playwright install chromium)
// Mock only: the pack is served by a local HTTP server, OBS/Chzzk are unreachable, no window opens.
// Contract, for the Xylem page, the unified overlay and a legacy overlay: a pack switch reloads the open page exactly once; a pack
// that fails verification reloads nothing; a client that missed the `reload` event while disconnected reloads when its reconnect
// `hello` announces a different pack.
// A reload is counted with a per-tab counter in sessionStorage that an init script bumps on every document load, and the stream is
// ordered: after the refused pack, a good switch is the barrier, and the counter must read exactly one reload for it, not two.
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
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const builtin = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'xylem', 'manifest.json'), 'utf8'));
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the new pack only adds a file: every other file still comes from the built-in pack, so the pages keep working after a reload
const PROBE = Buffer.from('export const probe = "RELOAD-BROWSER-PROBE";\n');
const versions = { good: '98.0.0', bad: '98.0.1', next: '98.0.2' };

let proxy; let proxyPort; let paused = false; const proxied = new Set();
let tmp; let server; let packServer; let port; let packPort; let serverLog = ''; let browser;
let remoteManifest;

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => resolve(p)); });
});

function request(method, p, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error(`timeout ${method} ${p}`)));
    if (data) req.write(data);
    req.end();
  });
}

const manifestFor = (version, extra = {}) => ({ ...builtin, version, minAllmind: '0.0.1', files: { 'reload-probe.js': sha(PROBE), ...extra } });

async function startServer() {
  const config = {
    obs: { password: 'x', url: 'ws://127.0.0.1:1', path: '' },
    bgm: { folder: path.join(tmp, 'music') }, soundboard: { folder: path.join(tmp, 'sounds') },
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
    if (server.exitCode !== null || server.signalCode !== null) { await closed; return 'exited'; }
    try {
      const r = await Promise.race([request('GET', '/api/ping'), closed.then(() => ({ status: 0 }))]);
      // our own child answered AND wrote its data into OUR data dir: a squatter on the port cannot do that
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

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-reload-browser-'));
  fs.mkdirSync(path.join(tmp, 'music')); fs.mkdirSync(path.join(tmp, 'sounds'));
  remoteManifest = manifestFor(versions.good);
  packServer = http.createServer((req, res) => {
    const name = path.basename(new URL(req.url, 'http://x').pathname);
    if (name === 'manifest.json') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(remoteManifest)); }
    if (name === 'reload-probe.js') { res.writeHead(200); return res.end(PROBE); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => packServer.listen(0, '127.0.0.1', r));
  packPort = packServer.address().port;

  // the free port is released before the child binds it: a collision (exit 98) or an already-running Allmind (exit 0) retries
  const attempts = 5;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    port = await freePort();
    serverLog = '';
    const r = await startServer();
    if (r === 'up') break;
    await stopServer();
    const retryable = r === 'exited' && (server.exitCode === 98 || server.exitCode === 0);
    if (!retryable || attempt === attempts) throw new Error(`Allmind failed to start (${r}, exit ${server.exitCode}, attempt ${attempt}, port :${port})\n${serverLog}`);
  }
  // the browser reaches Allmind through this relay so a test can cut its open streams and refuse reconnects (offline emulation
  // leaves an open event stream alive, so it cannot stand in for a dropped connection)
  proxy = net.createServer((c) => {
    if (paused) return c.destroy();
    const up = net.connect(port, '127.0.0.1');
    for (const s of [c, up]) { proxied.add(s); s.on('close', () => proxied.delete(s)); s.on('error', () => {}); }
    c.pipe(up); up.pipe(c);
    c.on('close', () => up.destroy()); up.on('close', () => c.destroy());
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  proxyPort = proxy.address().port;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  for (const s of proxied) s.destroy();
  await new Promise((r) => (proxy ? proxy.close(r) : r()));
  await stopServer();
  if (packServer) {
    packServer.closeAllConnections?.();
    await new Promise((r) => packServer.close(r));
  }
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

const CLIENTS = [
  ['Xylem page (xylem.js)', '/xylem/index.html'],
  ['unified overlay (overlay.js)', '/xylem/overlay.html'],
  ['legacy overlay (legacy-host.js)', '/xylem/roulette.html'],
];

// opens the page with a document-load counter and an EventSource hello tracker, and waits until the page has heard the server
async function openClient(url) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(() => {
    sessionStorage.__loads = String(Number(sessionStorage.__loads || 0) + 1);
    const Native = window.EventSource;
    window.__hellos = [];
    window.EventSource = class extends Native {
      constructor(u, o) {
        super(u, o);
        this.addEventListener('hello', (e) => { try { window.__hellos.push(JSON.parse(e.data).pack); } catch {} });
      }
    };
  });
  await page.goto(`http://127.0.0.1:${proxyPort}${url}`);
  await page.waitForFunction(() => window.__hellos.length >= 1, null, { timeout: 15000 });
  return { context, page, loads: () => page.evaluate(() => Number(sessionStorage.__loads)) };
}

const loadsReach = (page, n) => page.waitForFunction((want) => Number(sessionStorage.__loads) >= want, n, { timeout: 15000 });

// The pack-switch order is the barrier: the refused pack's would-be reload is emitted before the next good switch's, on the same
// ordered stream, so when the load counter reads 2 after that switch the refused pack caused no load of its own.
for (const [name, url] of CLIENTS) {
  test(`${name}: a pack switch reloads the open page once, a refused pack reloads nothing`, async () => {
    const { context, page, loads } = await openClient(url);
    try {
      assert.equal(await loads(), 1);
      const startVersion = (await request('GET', '/api/xylem/state')).json.pack.version;

      // a pack whose file fails its hash is refused: nothing is emitted for it
      const bad = manifestFor(versions.bad, { 'reload-probe.js': '0'.repeat(64) });
      remoteManifest = bad;
      const refused = await request('POST', '/api/xylem/apply', {});
      assert.notEqual(refused.status, 200, refused.text);
      assert.equal((await request('GET', '/api/xylem/state')).json.pack.version, startVersion);

      // the good pack is the barrier
      remoteManifest = manifestFor(versions.next);
      const applied = await request('POST', '/api/xylem/apply', {});
      assert.equal(applied.status, 200, applied.text);
      await loadsReach(page, 2);
      assert.equal(await loads(), 2, 'the refused pack must not have reloaded the page; the good one reloads it exactly once');
      await page.waitForFunction((v) => window.__hellos.includes(v), versions.next, { timeout: 15000 });
      assert.equal(await page.evaluate(() => location.pathname), url);
    } finally {
      await context.close();
      await request('POST', '/api/xylem/use', { version: null });
    }
  });

  test(`${name}: a client whose stream was cut while the pack switched reloads when its reconnect hello announces another pack`, async () => {
    const { context, page, loads } = await openClient(url);
    try {
      assert.equal(await loads(), 1);
      paused = true;
      for (const s of proxied) s.destroy();
      await page.evaluate(() => { window.__hellos.length = 0; });
      remoteManifest = manifestFor(versions.good);
      const applied = await request('POST', '/api/xylem/apply', {});
      assert.equal(applied.status, 200, applied.text);
      paused = false;
      await loadsReach(page, 2);
      assert.equal(await loads(), 2);
    } finally {
      paused = false;
      await context.close();
      await request('POST', '/api/xylem/use', { version: null });
    }
  });
}
