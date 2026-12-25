// 원격 방송 안전 화면 through the real server and the mock OBS (own ports and data folder; no browser, no ffmpeg).
// This PC's LAN address acts as "another device" (ALLMIND_SELF_LOOPBACK_ONLY=1); without one that part is skipped.
//   node --test tools/dev/test-safety-scene-stack.mjs
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { classify } from '../../src/netmode.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-safety-'));
const WEB = 24580, OBS = 24575, CDP = 24576, CHZZK = 24577;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lanIp = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal && classify(i.address) === 'private')?.address;

const procs = [];
let serverLog = '';
const start = (file, env) => {
  const p = spawn(process.execPath, [path.join(ROOT, file)], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  if (file === 'src/server.js') for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { serverLog += d; });
  else { p.stdout.resume(); p.stderr.resume(); }
  procs.push(p);
};

const api = async (method, url, body) => {
  const res = await fetch(`http://127.0.0.1:${WEB}${url}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  return res.json();
};
// one request to the mock OBS, as a second client
const obs = (type, data = {}) => new Promise((resolve, reject) => {
  const h = (x) => crypto.createHash('sha256').update(x).digest('base64');
  const ws = new WebSocket(`ws://127.0.0.1:${OBS}`);
  ws.on('error', reject);
  ws.on('message', (raw) => {
    const { op, d } = JSON.parse(raw);
    if (op === 0) ws.send(JSON.stringify({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 0, ...(d.authentication && { authentication: h(h('hunter2' + d.authentication.salt) + d.authentication.challenge) }) } }));
    if (op === 2) ws.send(JSON.stringify({ op: 6, d: { requestType: type, requestId: '1', requestData: data } }));
    if (op === 7) { ws.close(); resolve(d.responseData || {}); }
  });
});
const scene = async () => (await obs('GetCurrentProgramScene')).currentProgramSceneName;
const mic = (level) => obs('MockMic', { level });
async function until(fn, ms, what) {
  for (const t0 = Date.now(); ; await sleep(200)) {
    if (await fn().catch(() => false)) return;
    if (Date.now() - t0 > ms) assert.fail(`timed out: ${what}`);
  }
}
const safetyLine = async () => (await api('POST', '/api/preflight', {})).items.find((i) => i.id === 'safety');

before(async () => {
  const chzzk = `http://127.0.0.1:${CHZZK}`;
  fs.writeFileSync(path.join(DIR, 'config.json'), JSON.stringify({
    obs: { password: 'hunter2', url: `ws://127.0.0.1:${OBS}`, path: '' },
    bgm: { folder: path.join(DIR, 'music') },
    chzzk: { apiBase: chzzk, gameApiBase: chzzk, chatServer: `ws://127.0.0.1:${CHZZK}/chat`, channelId: '0123456789abcdef0123456789abcdef' },
    app: { startObs: false, openWindowOnStart: false },
    update: { apiBase: chzzk },
    interact: { debugPort: CDP },
    server: { port: WEB },
  }));
  start('tools/mock-obs.js', { MOCK_OBS_PASSWORD: 'hunter2', MOCK_OBS_PORT: String(OBS), MOCK_CDP_PORT: String(CDP), MOCK_CHZZK_PORT: String(CHZZK), MOCK_REC_DIR: path.join(DIR, 'rec'), MOCK_DRIVE_DIR: path.join(DIR, 'drive') });
  await sleep(1000);
  start('src/server.js', { ALLMIND_DEV: '1', ALLMIND_SELF_LOOPBACK_ONLY: '1', ALLMIND_CONFIG: path.join(DIR, 'config.json'), ALLMIND_DATA: path.join(DIR, 'data'), ALLMIND_UPDATES_DIR: path.join(DIR, 'updates'), ALLMIND_OBS_LOG_DIR: path.join(DIR, 'obs-logs') });
  await until(async () => (await safetyLine()) && (await api('GET', '/api/launcher')).obs.connected, 30000, 'server and OBS up');
});
after(() => { for (const p of procs) p.kill(); });

test('off by default: a silent mic changes nothing', async () => {
  const view = await api('GET', '/api/launcher');
  assert.deepEqual(view.safety, { enabled: false, input: '', scene: '', waitSec: 15 });
  assert.equal((await safetyLine()).status, 'off');
  await mic('silent');
  await sleep(7000);
  assert.equal(await scene(), 'Main');
  assert.doesNotMatch(serverLog, /\[safety\]/);
});

test('saving applies without a restart and 방송 전 점검 shows it', async () => {
  await mic('talk');
  const bad = await api('POST', '/api/launcher/safety-save', { enabled: true, input: '', scene: 'BRB' });
  assert.equal(bad.ok, false);
  const r = await api('POST', '/api/launcher/safety-save', { enabled: true, input: 'Mic', scene: 'BRB', waitSec: 5 });
  assert.equal(r.ok, true);
  const line = await safetyLine();
  assert.equal(line.status, 'ok', line.detail);
  assert.match(line.detail, /Mic.*BRB.*5초/);
});

test('a dashboard on another device blocks the cut', { skip: !lanIp && 'no private IPv4 address' }, async () => {
  const req = http.get({ host: lanIp, port: WEB, path: '/api/events' });
  const res = await new Promise((resolve, reject) => { req.on('response', resolve); req.on('error', reject); });
  res.resume();
  assert.equal(res.statusCode, 200);
  await mic('silent');
  await sleep(8000);
  assert.equal(await scene(), 'Main');
  await mic('talk');
  req.destroy();
  await sleep(500);
});

// a phone that lost signal stays on the socket until TCP gives up, so dashboards also have to answer the pings
test('a dashboard on another device that stops answering no longer blocks the cut', { skip: !lanIp && 'no private IPv4 address' }, async () => {
  const req = http.get({ host: lanIp, port: WEB, path: '/api/events' });
  let text = '';
  const res = await new Promise((resolve, reject) => { req.on('response', resolve); req.on('error', reject); });
  res.on('data', (d) => { if (!/event: hello/.test(text)) text += d; });
  await until(async () => /event: hello/.test(text), 5000, 'hello event');
  const { id } = JSON.parse(text.match(/event: hello\ndata: (.*)/)[1]);
  const alive = await (await fetch(`http://${lanIp}:${WEB}/api/dashboard-alive`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) })).json();
  assert.deepEqual(alive, { ok: true, known: true });
  await mic('silent');
  await sleep(30000);
  assert.equal(await scene(), 'Main');
  await until(async () => (await scene()) === 'BRB', 30000, 'cut although the dead connection is still open');
  await mic('talk');
  await until(async () => (await scene()) === 'Main', 10000, 'switch back');
  req.destroy();
  await sleep(500);
});

test('silent mic: fallback scene; voice back: earlier scene; both in the log and the report', async () => {
  // a dashboard on the stream PC itself does not count
  const local = http.get({ host: '127.0.0.1', port: WEB, path: '/api/events' });
  local.on('response', (res) => res.resume());
  local.on('error', () => {});
  await mic('silent');
  await until(async () => (await scene()) === 'BRB', 15000, 'cut to the fallback');
  await mic('talk');
  await until(async () => (await scene()) === 'Main', 10000, 'switch back');
  local.destroy();
  await obs('StopStream');
  let problems = [];
  await until(async () => {
    problems = ((await api('POST', '/api/report', {})).report?.problems || []).filter((p) => p.key.startsWith('safety:'));
    return problems.length === (lanIp ? 4 : 2);
  }, 15000, 'both switches in the report');
  assert.match(problems[0].text, /대체 장면.*Main → BRB/);
  assert.match(problems[1].text, /원래 장면.*BRB → Main/);
  assert.equal(serverLog.match(/\[safety\] .*→/g).length, lanIp ? 4 : 2);
});
