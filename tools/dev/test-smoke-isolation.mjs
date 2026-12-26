// Regression test for smoke.mjs isolation and port ownership (must not read/write shared .dev/data or hit an existing server).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('smoke.mjs uses an isolated dev directory when not given --running', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools/dev/smoke.mjs'), 'utf8');
  assert.match(src, /ALLMIND_DEV_DIR/, 'smoke.mjs should pass ALLMIND_DEV_DIR to up.sh/down.sh so shared .dev/data is untouched');
  assert.match(src, /mkdtempSync/, 'smoke.mjs should create a fresh temp directory for isolated smoke runs');
  assert.match(src, /rmSync\(/, 'smoke.mjs should clean up its isolated temp directory');
});

test('smoke.mjs fails cleanly without mutating an existing server occupying ALLMIND_DEV_PORT', async (t) => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, app: 'Allmind', version: '0.61.4' }));
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const port = srv.address().port;

  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools/dev/smoke.mjs')], {
    cwd: ROOT,
    env: { ...process.env, ALLMIND_DEV_PORT: String(port) },
    encoding: 'utf8',
    timeout: 15000,
  });

  assert.notEqual(r.status, 0, 'smoke.mjs must exit non-zero when target port is already occupied');
  assert.match(r.stderr + r.stdout, /already in use|occupied|port/i, 'should report port collision clearly');
  assert.equal(seen.filter((x) => !x.startsWith('GET /api/ping')).length, 0, `must not send mutating/check requests to existing server; saw: ${seen.join(', ')}`);
});

test('up.sh fails cleanly when ALLMIND_DEV_PORT is already occupied', async (t) => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const port = srv.address().port;

  const devDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-up-collision-'));
  t.after(() => fs.rmSync(devDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(devDir, 'config.json'), JSON.stringify({ server: { port } }));

  const r = spawnSync('sh', ['tools/dev/up.sh'], {
    cwd: ROOT,
    env: { ...process.env, ALLMIND_DEV_DIR: devDir.replace(/\\/g, '/'), ALLMIND_DEV_PORT: String(port) },
    encoding: 'utf8',
    timeout: 15000,
  });

  assert.notEqual(r.status, 0, 'up.sh must exit non-zero when ALLMIND_DEV_PORT is already in use');
  assert.match(r.stderr + r.stdout, /already in use|port/i, 'up.sh should report port collision clearly');
});

test('smoke.mjs refuses to proceed when MOCK_CHZZK_PORT is occupied by an unrelated listener', async (t) => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, unrelated: true }));
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const mockPort = srv.address().port;

  // Pick a free web port so only the mock port collides
  const tmpWeb = http.createServer();
  await new Promise((resolve) => tmpWeb.listen(0, '127.0.0.1', resolve));
  const webPort = tmpWeb.address().port;
  await new Promise((resolve) => tmpWeb.close(resolve));

  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools/dev/smoke.mjs')], {
    cwd: ROOT,
    env: { ...process.env, ALLMIND_DEV_PORT: String(webPort), MOCK_CHZZK_PORT: String(mockPort) },
    encoding: 'utf8',
    timeout: 15000,
  });

  assert.notEqual(r.status, null, 'smoke.mjs must exit promptly instead of timing out');
  assert.notEqual(r.status, 0, 'smoke.mjs must exit non-zero when mock port is occupied');
  assert.match(r.stderr + r.stdout, /mock|9333|already in use|occupied|port/i, 'should report mock port collision clearly');
  assert.equal(seen.filter((x) => x.startsWith('POST')).length, 0, `must not send POSTs to unrelated listener on mock port; saw: ${seen.join(', ')}`);
  assert.equal(srv.listening, true, 'must not kill unrelated listener');
});

test('up.sh fails cleanly when MOCK_CHZZK_PORT is already occupied', async (t) => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const mockPort = srv.address().port;

  const tmpWeb = http.createServer();
  await new Promise((resolve) => tmpWeb.listen(0, '127.0.0.1', resolve));
  const webPort = tmpWeb.address().port;
  await new Promise((resolve) => tmpWeb.close(resolve));

  const devDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-up-mock-collision-'));
  t.after(() => fs.rmSync(devDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(devDir, 'config.json'), JSON.stringify({ server: { port: webPort } }));

  const r = spawnSync('sh', ['tools/dev/up.sh'], {
    cwd: ROOT,
    env: { ...process.env, ALLMIND_DEV_DIR: devDir.replace(/\\/g, '/'), ALLMIND_DEV_PORT: String(webPort), MOCK_CHZZK_PORT: String(mockPort) },
    encoding: 'utf8',
    timeout: 15000,
  });

  assert.notEqual(r.status, 0, 'up.sh must exit non-zero when MOCK_CHZZK_PORT is already in use');
  assert.match(r.stderr + r.stdout, /already in use|port/i, 'up.sh should report mock port collision clearly');
});

test('up.sh checks occupied ports before calling down.sh (leaves existing server.pid running)', async (t) => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const port = srv.address().port;

  const dummy = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 30000)'], { stdio: 'ignore' });
  t.after(() => { try { dummy.kill(); } catch {} });

  const devDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-up-order-'));
  t.after(() => fs.rmSync(devDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(devDir, 'config.json'), JSON.stringify({ server: { port } }));
  fs.writeFileSync(path.join(devDir, 'server.pid'), String(dummy.pid));

  const r = spawnSync('sh', ['tools/dev/up.sh'], {
    cwd: ROOT,
    env: { ...process.env, ALLMIND_DEV_DIR: devDir.replace(/\\/g, '/'), ALLMIND_DEV_PORT: String(port) },
    encoding: 'utf8',
    timeout: 15000,
  });

  assert.notEqual(r.status, 0, 'up.sh must exit non-zero when ALLMIND_DEV_PORT is already in use');
  assert.match(r.stderr + r.stdout, /already in use|port/i, 'up.sh should report port collision clearly');
  assert.equal(dummy.exitCode, null, 'up.sh must not kill existing pid via down.sh before port checks');
  assert.equal(fs.existsSync(path.join(devDir, 'server.pid')), true, 'up.sh must not remove server.pid before port checks');
});

test('up.sh fails non-zero and cleans up when mock-obs.js exits on startup', async (t) => {
  const occupiedCdp = http.createServer();
  await new Promise((resolve) => occupiedCdp.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => occupiedCdp.close(resolve)));
  const cdpPort = occupiedCdp.address().port;

  const freePort = async () => {
    const s = http.createServer();
    await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
    const p = s.address().port;
    await new Promise((resolve) => s.close(resolve));
    return p;
  };
  const webPort = await freePort();
  const mockPort = await freePort();
  const obsPort = await freePort();

  const devDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-up-mock-exit-'));
  t.after(() => fs.rmSync(devDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(devDir, 'config.json'), JSON.stringify({ server: { port: webPort } }));

  const r = spawnSync('sh', ['tools/dev/up.sh'], {
    cwd: ROOT,
    env: {
      ...process.env,
      ALLMIND_DEV_DIR: devDir.replace(/\\/g, '/'),
      ALLMIND_DEV_PORT: String(webPort),
      MOCK_CHZZK_PORT: String(mockPort),
      MOCK_OBS_PORT: String(obsPort),
      MOCK_CDP_PORT: String(cdpPort),
    },
    encoding: 'utf8',
    timeout: 20000,
  });

  assert.notEqual(r.status, 0, 'up.sh must exit non-zero when mock-obs.js exits before ready');
  assert.match(r.stderr + r.stdout, /mock/i, 'up.sh should report mock failure clearly');
  assert.equal(fs.existsSync(path.join(devDir, 'mock.pid')), false, 'up.sh must clean up mock.pid on failure');
  assert.equal(fs.existsSync(path.join(devDir, 'vts.pid')), false, 'up.sh must clean up vts.pid on failure');
  assert.equal(fs.existsSync(path.join(devDir, 'server.pid')), false, 'up.sh must not leave server.pid behind on mock failure');
});

