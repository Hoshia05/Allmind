#!/usr/bin/env node
// Harness isolation: the mock and the dev stack must be startable on their own ports and in their own dev dir,
// so parallel sessions and test-overlay-e2e never share ports or .dev/data with a smoke run.
//   node --test tools/dev/test-harness-isolation.mjs
// Mock only; needs no ffmpeg and no browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const canConnect = (port) => new Promise((resolve) => {
  const c = net.connect({ host: '127.0.0.1', port }, () => { c.destroy(); resolve(true); });
  c.once('error', () => resolve(false));
});
async function waitFor(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(200); }
  return false;
}
async function ping(port) {
  try { return (await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; }
}
const sh = (file, args, opts) => spawnSync('sh', [file, ...args], { cwd: ROOT, encoding: 'utf8', ...opts });

test('mock-obs listens on MOCK_OBS_PORT / MOCK_CDP_PORT / MOCK_CHZZK_PORT instead of the defaults', async () => {
  const [obsP, cdpP, chzzkP] = [await freePort(), await freePort(), await freePort()];
  const mock = spawn(process.execPath, ['tools/mock-obs.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, MOCK_OBS_PORT: String(obsP), MOCK_CDP_PORT: String(cdpP), MOCK_CHZZK_PORT: String(chzzkP) },
  });
  try {
    assert.ok(await waitFor(() => canConnect(obsP)), 'obs-websocket port not listening');
    assert.ok(await waitFor(() => canConnect(cdpP)), 'DevTools port not listening');
    assert.ok(await waitFor(() => canConnect(chzzkP)), 'fake Chzzk port not listening');
    const list = await (await fetch(`http://127.0.0.1:${cdpP}/json/list`)).json();
    assert.ok(list.length > 0);
    for (const t of list) assert.ok(t.webSocketDebuggerUrl.startsWith(`ws://127.0.0.1:${cdpP}/`), `target advertises ${t.webSocketDebuggerUrl}`);
  } finally { mock.kill(); }
});

test('fixtures.sh writes the configured ports into the dev config', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-fixtures-'));
  try {
    const r = sh('tools/dev/fixtures.sh', [], { env: { ...process.env, ALLMIND_DEV_DIR: dir, FIXTURES_CONFIG_ONLY: '1', ALLMIND_DEV_PORT: '18080', MOCK_OBS_PORT: '14455', MOCK_CDP_PORT: '19222', MOCK_CHZZK_PORT: '19333' } });
    assert.equal(r.status, 0, r.stderr);
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
    assert.equal(cfg.server.port, 18080);
    assert.equal(cfg.obs.url, 'ws://127.0.0.1:14455');
    assert.equal(cfg.interact.debugPort, 19222);
    assert.equal(cfg.chzzk.apiBase, 'http://127.0.0.1:19333');
    assert.equal(cfg.chzzk.chatServer, 'ws://127.0.0.1:19333/chat');
    assert.equal(cfg.chzzkOpen.apiBase, 'http://127.0.0.1:19333/c');
    assert.equal(cfg.xylem.packUrl, 'http://127.0.0.1:19333/xylem-pack/');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('up.sh with ALLMIND_DEV_DIR + ports runs a separate stack and leaves .dev/ untouched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-stack-'));
  const [web, obsP, cdpP, chzzkP] = [await freePort(), await freePort(), await freePort(), await freePort()];
  const env = { ...process.env, ALLMIND_DEV_DIR: dir, ALLMIND_DEV_PORT: String(web), MOCK_OBS_PORT: String(obsP), MOCK_CDP_PORT: String(cdpP), MOCK_CHZZK_PORT: String(chzzkP), MOCK_VTS: '0' };
  const rootDev = path.join(ROOT, '.dev');
  const before = fs.existsSync(path.join(rootDev, 'server.pid')) ? fs.readFileSync(path.join(rootDev, 'server.pid'), 'utf8') : null;
  try {
    assert.equal(sh('tools/dev/fixtures.sh', [], { env: { ...env, FIXTURES_CONFIG_ONLY: '1' } }).status, 0);
    const up = sh('tools/dev/up.sh', [], { env });
    assert.equal(up.status, 0, up.stderr);
    assert.ok(await waitFor(() => ping(web), 20000), 'server did not answer on its own port');
    assert.ok(fs.existsSync(path.join(dir, 'server.pid')), 'pid file belongs in the dev dir');
    assert.ok(fs.existsSync(path.join(dir, 'data')), 'data belongs in the dev dir');
    const after = fs.existsSync(path.join(rootDev, 'server.pid')) ? fs.readFileSync(path.join(rootDev, 'server.pid'), 'utf8') : null;
    assert.equal(after, before, 'the default .dev stack must not be touched');
  } finally {
    sh('tools/dev/down.sh', [], { env });
    await sleep(500);
    assert.equal(await canConnect(web), false, 'down.sh must stop the isolated server');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isolated dev stack helper: own folder, wiped state, media kept', async () => {
  const { isolatedStack } = await import('./lib/dev-stack.mjs');
  const stack = isolatedStack('unit', { port: 18181 });
  try {
    assert.notEqual(path.resolve(stack.dir), path.join(ROOT, '.dev'));
    assert.equal(stack.env.ALLMIND_DEV_DIR, stack.dir);
    assert.equal(stack.env.ALLMIND_DEV_PORT, '18181');
    assert.equal(stack.baseUrl, 'http://127.0.0.1:18181');
    fs.mkdirSync(path.join(stack.dir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(stack.dir, 'frames'), { recursive: true });
    fs.writeFileSync(path.join(stack.dir, 'data', 'overlay-layout.json'), '{"stale":true}');
    fs.writeFileSync(path.join(stack.dir, 'frames', 'idle.jpg'), 'x');
    fs.writeFileSync(path.join(stack.dir, 'config.json'), '{}');
    stack.wipeState();
    assert.equal(fs.existsSync(path.join(stack.dir, 'data')), false, 'stale layout state must be gone');
    assert.equal(fs.existsSync(path.join(stack.dir, 'config.json')), false, 'config is rewritten with the current ports');
    assert.equal(fs.existsSync(path.join(stack.dir, 'frames', 'idle.jpg')), true, 'media stays cached');
  } finally { fs.rmSync(stack.dir, { recursive: true, force: true }); }
});

test('tools/dev/obs.mjs talks to the mock on MOCK_OBS_PORT', async () => {
  const [obsP, cdpP, chzzkP] = [await freePort(), await freePort(), await freePort()];
  const env = { ...process.env, MOCK_OBS_PORT: String(obsP), MOCK_CDP_PORT: String(cdpP), MOCK_CHZZK_PORT: String(chzzkP), MOCK_OBS_PASSWORD: 'hunter2' };
  const mock = spawn(process.execPath, ['tools/mock-obs.js'], { cwd: ROOT, stdio: 'ignore', env });
  try {
    assert.ok(await waitFor(() => canConnect(obsP)));
    const r = spawnSync(process.execPath, ['tools/dev/obs.mjs', 'GetVersion'], { cwd: ROOT, encoding: 'utf8', env, timeout: 10000 });
    assert.match(r.stdout, /GetVersion ok/, r.stderr);
  } finally { mock.kill(); }
});
