#!/usr/bin/env node
// Unit + HTTP integration tests for /api/v1/info allowedScenes and allow-list normalization.
//   node --test tools/dev/test-api-v1.mjs
// Offline only: starts an isolated server on a free loopback port with ALLMIND_DEV=1 (no OBS, no GUI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as apiMod from '../../src/api.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

function req(port, method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const r = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: p,
      headers: { ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, json, text });
      });
    });
    r.on('error', reject);
    r.setTimeout(5000, () => r.destroy(new Error(`timeout ${method} ${p}`)));
    if (data) r.write(data);
    r.end();
  });
}

async function startIsolatedServer(initialApiConfig) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-api-v1-test-'));
  const dataDir = path.join(dir, 'data');
  const cfgPath = path.join(dir, 'config.json');
  const port = await freePort();
  const cfg = {
    server: { host: '127.0.0.1', port },
    app: { startObs: false, openWindowOnStart: false },
    obs: { url: 'ws://127.0.0.1:49999', password: '', path: '' },
    update: { check: false },
  };
  if (initialApiConfig !== undefined) cfg.api = initialApiConfig;
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

  const proc = spawn(process.execPath, ['src/server.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      ALLMIND_DEV: '1',
      ALLMIND_CONFIG: cfgPath,
      ALLMIND_DATA: dataDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  proc.stdout.on('data', (d) => { logs += d; });
  proc.stderr.on('data', (d) => { logs += d; });

  const stop = async () => {
    if (proc.exitCode === null) {
      proc.kill();
      await Promise.race([new Promise((r) => proc.once('exit', r)), sleep(2000)]);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  };

  for (let i = 0; i < 40; i++) {
    if (proc.exitCode !== null) {
      await stop();
      throw new Error(`server exited early (${proc.exitCode}):\n${logs}`);
    }
    try {
      const ping = await req(port, 'GET', '/api/ping');
      if (ping.status === 200) return { port, stop };
    } catch {}
    await sleep(150);
  }
  await stop();
  throw new Error(`server did not answer on :${port}:\n${logs}`);
}

test('normalizeAllowedScenes handles unset, trimming, Korean names, deduplication, and returns a fresh copy', () => {
  assert.equal(typeof apiMod.normalizeAllowedScenes, 'function', 'normalizeAllowedScenes must be exported from src/api.js');
  const norm = apiMod.normalizeAllowedScenes;

  assert.deepEqual(norm(undefined), []);
  assert.deepEqual(norm(null), []);
  assert.deepEqual(norm('Main'), []);
  assert.deepEqual(norm([]), []);

  const raw = ['  대기 화면  ', '게임', '대기 화면', '', '   ', null, 123, '잡담', '  BRB', 'BRB  '];
  const out = norm(raw);
  assert.deepEqual(out, ['대기 화면', '게임', '잡담', 'BRB']);

  // Fresh copy: mutating output must not affect input or future calls
  out.push('Injected');
  assert.deepEqual(norm(raw), ['대기 화면', '게임', '잡담', 'BRB']);

  // Length & count caps
  const longName = '가'.repeat(250);
  assert.equal(norm([longName])[0].length, 200);
  const many = Array.from({ length: 120 }, (_, i) => `Scene-${i}`);
  assert.equal(norm(many).length, 100);
});

test('GET /api/v1/info returns allowedScenes (default empty, populated, live updates) and keeps existing fields unchanged', async () => {
  const srv = await startIsolatedServer();
  try {
    const tokRes = await req(srv.port, 'POST', '/api/launcher/api-token', { body: { renew: true } });
    assert.equal(tokRes.status, 200);
    const token = tokRes.json?.token;
    assert.ok(token);
    const auth = { authorization: `Bearer ${token}` };

    // 1. Default/empty allowedScenes when config.api.allowedScenes is unset
    const info0 = await req(srv.port, 'GET', '/api/v1/info', { headers: auth });
    assert.equal(info0.status, 200);
    assert.equal(info0.json.ok, true);
    assert.equal(info0.json.version, VERSION);
    assert.equal(info0.json.apiLevel, 1);
    assert.ok(Array.isArray(info0.json.modules));
    assert.deepEqual(info0.json.capabilities, ['events', 'scene', 'mark', 'bgm', 'sound', 'todo', 'deck-signal']);
    assert.deepEqual(info0.json.allowedScenes, []);
    assert.equal(info0.text.includes(token), false, 'token must never appear in /api/v1/info');

    // Scene switch refused when allow-list is empty
    const denied0 = await req(srv.port, 'POST', '/api/v1/scene', { headers: auth, body: { name: '대기 화면' } });
    assert.equal(denied0.status, 403);
    assert.equal(denied0.json.code, 'not-allowed');

    // 2. Populated allowedScenes (Korean names, whitespace trimming, deduplication)
    const set1 = await req(srv.port, 'POST', '/api/launcher/api-scenes', {
      body: { scenes: ['  대기 화면  ', '게임', '대기 화면', '', '   ', 'BRB'] },
    });
    assert.equal(set1.status, 200);
    assert.deepEqual(set1.json.allowedScenes, ['대기 화면', '게임', 'BRB']);

    const info1 = await req(srv.port, 'GET', '/api/v1/info', { headers: auth });
    assert.equal(info1.status, 200);
    assert.deepEqual(info1.json.allowedScenes, ['대기 화면', '게임', 'BRB']);
    // Existing fields still unchanged
    assert.equal(info1.json.ok, true);
    assert.equal(info1.json.version, VERSION);
    assert.equal(info1.json.apiLevel, 1);
    assert.deepEqual(info1.json.capabilities, ['events', 'scene', 'mark', 'bgm', 'sound', 'todo', 'deck-signal']);

    // Allow-list enforcer matches normalized allowedScenes (passes 403 check and reaches 502 obs-unavailable)
    const allowedCheck = await req(srv.port, 'POST', '/api/v1/scene', { headers: auth, body: { name: '  대기 화면  ' } });
    assert.equal(allowedCheck.status, 502);
    assert.equal(allowedCheck.json.code, 'obs-unavailable');

    const disallowedCheck = await req(srv.port, 'POST', '/api/v1/scene', { headers: auth, body: { name: '엔딩' } });
    assert.equal(disallowedCheck.status, 403);
    assert.equal(disallowedCheck.json.code, 'not-allowed');

    // 3. Live config update reflected on next GET /api/v1/info
    const set2 = await req(srv.port, 'POST', '/api/launcher/api-scenes', {
      body: { scenes: ['엔딩'] },
    });
    assert.equal(set2.status, 200);
    const info2 = await req(srv.port, 'GET', '/api/v1/info', { headers: auth });
    assert.equal(info2.status, 200);
    assert.deepEqual(info2.json.allowedScenes, ['엔딩']);

    const nowDenied = await req(srv.port, 'POST', '/api/v1/scene', { headers: auth, body: { name: '대기 화면' } });
    assert.equal(nowDenied.status, 403);
    assert.equal(nowDenied.json.code, 'not-allowed');

    // 4. Clearing to empty array reflected on next GET /api/v1/info
    await req(srv.port, 'POST', '/api/launcher/api-scenes', { body: { scenes: [] } });
    const info3 = await req(srv.port, 'GET', '/api/v1/info', { headers: auth });
    assert.equal(info3.status, 200);
    assert.deepEqual(info3.json.allowedScenes, []);
  } finally {
    await srv.stop();
  }
});

test('GET /api/v1/info normalizes unnormalized config.api.allowedScenes from disk identically to POST /api/v1/scene', async () => {
  const srv = await startIsolatedServer({ allowedScenes: ['  메인  ', '', '메인', '  종료'] });
  try {
    const tokRes = await req(srv.port, 'POST', '/api/launcher/api-token', { body: { renew: true } });
    const auth = { authorization: `Bearer ${tokRes.json.token}` };

    const info = await req(srv.port, 'GET', '/api/v1/info', { headers: auth });
    assert.equal(info.status, 200);
    assert.deepEqual(info.json.allowedScenes, ['메인', '종료']);

    const sceneOk = await req(srv.port, 'POST', '/api/v1/scene', { headers: auth, body: { name: '메인' } });
    assert.equal(sceneOk.status, 502);
    assert.equal(sceneOk.json.code, 'obs-unavailable');
  } finally {
    await srv.stop();
  }
});
