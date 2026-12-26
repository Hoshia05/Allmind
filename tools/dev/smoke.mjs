#!/usr/bin/env node
// M0 characterization test (docs/plans/modules.md): one call per Xylem feature + the platform basics, against the mock.
// It records what the server does TODAY (status codes, ok flags, event names, snapshot keys) and fails when that changes,
// so every refactor step (M1, M5, M2 …) must keep it green.
//
//   node tools/dev/smoke.mjs                    starts the mock (tools/dev/up.sh), runs, stops it (down.sh)
//   node tools/dev/smoke.mjs --running          use an already running mock + server on :8080 (leaves it running)
//   node tools/dev/smoke.mjs --update-baseline  write tools/dev/smoke-baseline.json from this run (only when a change is intended)
//
// Additive changes pass (new snapshot keys, new checks); removed keys or a check that behaves differently fail.
// Works on Linux and Windows (Git Bash's `sh` on PATH). Mock-only by nature: says nothing about real OBS/Chzzk.
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASELINE = path.join(ROOT, 'tools/dev/smoke-baseline.json');
const args = new Set(process.argv.slice(2));
const PORT = Number(process.env.ALLMIND_DEV_PORT) || 8080;
const MOCK = Number(process.env.MOCK_CHZZK_PORT) || 9333;
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- tiny HTTP + SSE helpers (node:http, so Host/Origin can be set) ----------
function request(method, p, { body, headers = {}, port = PORT } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: { ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, json, text, type: res.headers['content-type'] || '' });
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => req.destroy(new Error(`timeout ${method} ${p}`)));
    if (data) req.write(data);
    req.end();
  });
}
const get = (p, o) => request('GET', p, o);
const post = (p, body = {}, o = {}) => request('POST', p, { ...o, body });

// Opens an SSE stream; collects {event, data} until close(). wait(pred, ms) resolves with the first matching event.
function sse(p, { headers = {} } = {}) {
  const events = [];
  const waiters = [];
  let res0;
  const req = http.get({ host: '127.0.0.1', port: PORT, path: p, headers: { accept: 'text/event-stream', ...headers } }, (res) => {
    res0 = res;
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const blk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const event = (blk.match(/^event: ?(.*)$/m) || [, 'message'])[1];
        const raw = blk.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.replace(/^data: ?/, '')).join('\n');
        if (!raw && !/^event:/m.test(blk)) continue; // comment / keep-alive
        let data = raw;
        try { data = JSON.parse(raw); } catch {}
        const ev = { event, data };
        events.push(ev);
        for (const w of [...waiters]) if (w.pred(ev)) { waiters.splice(waiters.indexOf(w), 1); clearTimeout(w.t); w.resolve(ev); }
      }
    });
  });
  req.on('error', () => {});
  return {
    events,
    status: () => res0?.statusCode,
    wait(pred, ms = 5000) {
      const hit = events.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve, t: setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error(`no matching event on ${p} within ${ms} ms (got: ${[...new Set(events.map((e) => e.event))].join(', ') || 'nothing'})`)); }, ms) };
        waiters.push(w);
      });
    },
    close() { req.destroy(); },
  };
}

const mockChat = (body) => request('POST', '/mock/chat', { body, port: MOCK });
const obsCmd = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'tools/dev/obs.mjs'), ...a], { cwd: ROOT, encoding: 'utf8' });
const result = (r) => ({ status: r.status, ok: r.json?.ok ?? null });

// ---------- the checks: each returns a small, stable "behavior" object that goes into the baseline ----------
const checks = [];
const check = (group, name, fn) => checks.push({ group, name, fn });

// platform basics
check('platform', 'ping', async () => {
  const r = await get('/api/ping');
  if (r.json?.version !== VERSION) throw new Error(`version ${r.json?.version} != package.json ${VERSION}`);
  return { status: r.status, app: r.json.app };
});
check('platform', 'pages', async () => {
  const out = {};
  for (const p of ['/', '/launcher', '/mark']) out[p] = (await get(p)).status;
  return out;
});
check('platform', 'dashboard-sse', async () => {
  const s = sse('/api/events');
  try {
    const st = await s.wait((e) => e.event === 'state');
    await s.wait((e) => e.event === 'chat-history');
    return { status: s.status(), snapshotKeys: Object.keys(st.data).sort() };
  } finally { s.close(); }
});
check('platform', 'scene', async () => {
  const s = sse('/api/events');
  try {
    const r = await post('/api/scene', { name: 'BRB' });
    await s.wait((e) => e.event === 'state' && e.data?.studio?.scene === 'BRB');
    const back = await post('/api/scene', { name: 'Main' });
    const bad = await post('/api/scene', { name: '없는 장면' });
    return { set: result(r), back: result(back), unknown: result(bad) };
  } finally { s.close(); }
});
check('platform', 'bgm', async () => ({
  next: result(await post('/api/bgm/next')),
  prev: result(await post('/api/bgm/prev')),
  volume: result(await post('/api/bgm/volume', { db: -20 })),
  toggle: result(await post('/api/bgm/toggle')),
  toggleBack: result(await post('/api/bgm/toggle')),
}));
check('platform', 'soundboard', async () => {
  await post('/api/sb/create-source'); // the mock OBS starts without the "Soundboard" source (result depends on earlier runs)
  return { play: result(await post('/api/sb/play', { id: '박수.mp3' })), stop: result(await post('/api/sb/stop')) };
});
check('platform', 'todo', async () => {
  const add = await post('/api/todo/add', { title: 'smoke 할 일', tonight: true });
  const id = add.json?.item?.id;
  const chk = await post('/api/todo/check', { id: String(id || ''), done: true });
  const un = await post('/api/todo/check', { id: String(id || ''), done: false });
  const rm = await post('/api/todo/remove', { id: String(id || '') });
  return { add: result(add), gotId: !!id, check: result(chk), uncheck: result(un), remove: result(rm) };
});
check('platform', 'mark', async () => {
  const idle = await post('/api/mark', { label: 'smoke' }); // not recording → 409
  obsCmd('StartRecord');
  let rec = null;
  for (let i = 0; i < 20 && !(rec?.status === 200); i++) { await sleep(250); rec = await post('/api/mark', { label: 'smoke' }); }
  const marks = await get('/api/marks');
  const label = await post('/api/mark/label', { index: 0, label: 'smoke 2' });
  obsCmd('StopRecord');
  await sleep(500);
  return { idle: idle.status, recording: rec?.status, marksStatus: marks.status, label: result(label) };
});
check('platform', 'chat-and-donation', async () => {
  const s = sse('/api/events');
  try {
    await s.wait((e) => e.event === 'state');
    const tag = `smoke-${Date.now()}`;
    await mockChat({ nick: '스모크', text: tag });
    const chat = await s.wait((e) => e.event === 'chat' && JSON.stringify(e.data).includes(tag));
    await mockChat({ nick: '스모크', text: `${tag}-don`, amount: 1000 });
    const don = await s.wait((e) => e.event === 'donations' && JSON.stringify(e.data).includes(`${tag}-don`));
    const line = (Array.isArray(chat.data) ? chat.data : [chat.data]).flat().find((m) => JSON.stringify(m).includes(tag)) || {};
    return { chatEvent: chat.event, donationEvent: don.event, chatFields: Object.keys(line).sort() };
  } finally { s.close(); }
});
check('platform', 'deck', async () => {
  const s = sse('/deck/events');
  try {
    const hello = await s.wait((e) => e.event === 'hello');
    const t1 = await get('/deck/bgm-toggle');
    const t2 = await get('/deck/bgm-toggle');
    const bad = await get('/deck/no-such-action');
    return { sse: s.status(), hello: hello.event, toggle: [t1.status, t2.status], unknown: bad.status };
  } finally { s.close(); }
});
check('platform', 'guard', async () => ({
  foreignHost: (await get('/api/ping', { headers: { host: 'evil.example' } })).status,
  foreignOrigin: (await post('/api/todo/add', { text: 'x' }, { headers: { origin: 'http://evil.example' } })).status,
  crossSiteDeck: (await get('/deck/mark', { headers: { 'sec-fetch-site': 'cross-site' } })).status,
}));

// public local API (/api/v1, docs/contracts/)
// M5: every /api/v1 call needs the token (Authorization: Bearer), also on loopback. The smoke test makes a fresh one through
// the settings window's route (loopback only), like the owner pressing 새로 만들기.
let TOKEN = '';
const auth = (t = TOKEN) => ({ authorization: `Bearer ${t}`, 'x-allmind-client': 'smoke/1' });
const v1 = (r) => ({ status: r.status, ok: r.json?.ok ?? null, code: r.json?.code ?? null });
const v1post = (p, body) => post(p, body, { headers: auth() });
async function newToken() {
  const r = await post('/api/launcher/api-token', { renew: true });
  if (!r.json?.token) throw new Error(`no token from /api/launcher/api-token (${r.status} ${r.text.slice(0, 100)})`);
  TOKEN = r.json.token;
  return r;
}
const apiStatus = async () => (await get('/api/launcher/api-token')).json || {};

check('platform', 'v1-info', async () => {
  await newToken();
  const r = await get('/api/v1/info', { headers: auth() });
  const j = r.json || {};
  if (j.version !== VERSION) throw new Error(`info.version ${j.version} != ${VERSION}`);
  if (!Array.isArray(j.allowedScenes)) throw new Error('info.allowedScenes is not an array');
  return {
    status: r.status, keys: Object.keys(j).sort(), apiLevel: j.apiLevel,
    modules: Array.isArray(j.modules) ? j.modules.map((m) => m.id) : null,
    capabilitiesIsList: Array.isArray(j.capabilities),
    capabilities: j.capabilities,
    unknown: (await get('/api/v1/nope', { headers: auth() })).status,
    post: (await post('/api/v1/info', {}, { headers: auth() })).status,
  };
});
check('v1', 'auth', async () => ({
  none: v1(await get('/api/v1/info')),
  wrong: v1(await get('/api/v1/info', { headers: auth('x'.repeat(43)) })),
  query: v1(await get(`/api/v1/info?token=${TOKEN}`)),
  notBearer: v1(await get('/api/v1/info', { headers: { authorization: TOKEN } })),
  ok: v1(await get('/api/v1/info', { headers: auth() })),
  eventsNoToken: v1(await get('/api/v1/events')),
  foreignOrigin: (await post('/api/v1/mark', {}, { headers: { ...auth(), origin: 'http://evil.example' } })).status,
  unknown: v1(await get('/api/v1/nope', { headers: auth() })),
}));
check('v1', 'excluded-actions', async () => {
  const out = {};
  for (const p of ['/api/v1/chat/send', '/api/v1/obs/output', '/api/v1/record/split', '/api/v1/prep/apply', '/api/v1/chzzk/act', '/api/v1/launcher/save', '/api/v1/update/install', '/api/v1/stream']) {
    out[p] = (await v1post(p, {})).status;
  }
  return out;
});
check('v1', 'events', async () => {
  const s = sse('/api/v1/events', { headers: auth() });
  try {
    const hello = await s.wait((e) => e.event === 'hello');
    const st = await apiStatus();
    const tag = `v1-${Date.now()}`;
    await mockChat({ nick: '에이피아이', text: tag });
    const chat = await s.wait((e) => e.event === 'chat' && e.data?.text === tag);
    await mockChat({ nick: '에이피아이', text: `${tag}-don`, amount: 2000 });
    const don = await s.wait((e) => e.event === 'donation' && e.data?.text === `${tag}-don`);
    await sleep(300);
    const donAsChat = s.events.some((e) => e.event === 'chat' && e.data?.text === `${tag}-don`);
    // 🧪 테스트 추첨: fake viewers (uid test:…) must never reach /api/v1/events
    await post('/api/draw/test-run', { n: 4 });
    await sleep(3500);
    await post('/api/draw/reset');
    const testLines = s.events.filter((e) => String(e.data?.uid || '').startsWith('test:')).length;
    const sig = await get('/deck/signal?name=ptt&state=down');
    const sigEv = await s.wait((e) => e.event === 'deck-signal' && e.data?.name === 'ptt');
    const sigUp = await get('/deck/signal?name=ptt&state=up');
    const badName = (await get('/deck/signal?name=nope&state=down')).status;
    const badState = (await get('/deck/signal?name=mute&state=hold')).status;
    return {
      sse: s.status(), helloKeys: Object.keys(hello.data).sort(), stateKeys: Object.keys(hello.data.state || {}).sort(),
      streams: st.streams, dashboards: st.dashboards, // an open /api/v1/events must not count as a dashboard
      chatKeys: Object.keys(chat.data).sort(), chatPlatform: chat.data.platform, donationKeys: Object.keys(don.data).sort(),
      donAsChat, testLines,
      signal: [sig.status, sigUp.status], signalKeys: Object.keys(sigEv.data).sort(), signalState: sigEv.data.state, badName, badState,
    };
  } finally { s.close(); }
});
check('v1', 'commands', async () => {
  const s = sse('/api/v1/events', { headers: auth() });
  try {
    await s.wait((e) => e.event === 'hello');
    const out = {};
    await post('/api/launcher/api-scenes', { scenes: [] });
    const infoEmpty = (await get('/api/v1/info', { headers: auth() })).json;
    if (JSON.stringify(infoEmpty?.allowedScenes) !== '[]') throw new Error(`info.allowedScenes before allow: ${JSON.stringify(infoEmpty?.allowedScenes)}`);
    out.sceneNotAllowed = v1(await v1post('/api/v1/scene', { name: 'BRB' }));
    out.allow = (await post('/api/launcher/api-scenes', { scenes: ['BRB', 'Main'] })).status;
    const infoAllowed = (await get('/api/v1/info', { headers: auth() })).json;
    if (JSON.stringify(infoAllowed?.allowedScenes) !== '["BRB","Main"]') throw new Error(`info.allowedScenes after allow: ${JSON.stringify(infoAllowed?.allowedScenes)}`);
    out.scene = v1(await v1post('/api/v1/scene', { name: 'BRB' }));
    out.sceneEvent = (await s.wait((e) => e.event === 'stream' && e.data?.what === 'scene' && e.data?.scene === 'BRB')).event;
    out.sceneBack = v1(await v1post('/api/v1/scene', { name: 'Main' }));
    out.sceneMissing = v1(await v1post('/api/v1/scene', {}));
    await post('/api/launcher/api-scenes', { scenes: [] });

    out.markIdle = v1(await v1post('/api/v1/mark', {}));
    obsCmd('StartRecord');
    await s.wait((e) => e.event === 'stream' && e.data?.what === 'recording' && e.data?.on === true);
    let m = null;
    for (let i = 0; i < 20 && m?.status !== 200; i++) { await sleep(250); m = await v1post('/api/v1/mark', { label: 'v1' }); }
    out.mark = { ...v1(m), keys: Object.keys(m.json || {}).sort() };
    const mev = await s.wait((e) => e.event === 'mark' && e.data?.label === 'v1');
    out.markEventKeys = Object.keys(mev.data).sort();
    const split = await post('/api/record/split', { title: 'smoke 2부' });
    out.split = split.status;
    const pev = await s.wait((e) => e.event === 'part', 10000);
    out.partEvent = { keys: Object.keys(pev.data).sort(), part: pev.data.part, previous: pev.data.previous };
    obsCmd('StopRecord');
    await sleep(800);

    await post('/api/sb/create-source');
    out.bgm = {
      next: v1(await v1post('/api/v1/bgm', { action: 'next' })),
      volume: v1(await v1post('/api/v1/bgm', { action: 'volume', db: -20 })),
      toggle: v1(await v1post('/api/v1/bgm', { action: 'toggle' })),
      toggleBack: v1(await v1post('/api/v1/bgm', { action: 'toggle' })),
      bad: v1(await v1post('/api/v1/bgm', { action: 'explode' })),
    };
    out.sound = {
      play: v1(await v1post('/api/v1/sound', { action: 'play', id: '박수.mp3' })),
      stop: v1(await v1post('/api/v1/sound', { action: 'stop' })),
      unknown: v1(await v1post('/api/v1/sound', { action: 'play', id: '없는 소리.mp3' })),
    };
    const add = await post('/api/todo/add', { title: 'v1 할 일', tonight: true });
    out.todo = {
      next: v1(await v1post('/api/v1/todo', { action: 'next' })),
      undo: v1(await v1post('/api/v1/todo', { action: 'undo' })),
      check: v1(await v1post('/api/v1/todo', { action: 'check', id: add.json?.item?.id, done: true })),
      uncheck: v1(await v1post('/api/v1/todo', { action: 'check', id: add.json?.item?.id, done: false })),
      bad: v1(await v1post('/api/v1/todo', { action: 'nope' })),
    };
    await post('/api/todo/remove', { id: add.json?.item?.id });
    return out;
  } finally { s.close(); }
});
check('v1', 'token-renew', async () => {
  const old = TOKEN;
  const s = sse('/api/v1/events', { headers: auth() });
  await s.wait((e) => e.event === 'hello');
  await newToken(); // 새로 만들기: the old token stops working and its streams are closed
  await sleep(300);
  const st = await apiStatus();
  s.close();
  return {
    oldToken: v1(await get('/api/v1/info', { headers: auth(old) })),
    newToken: v1(await get('/api/v1/info', { headers: auth() })),
    streamsAfter: st.streams,
    statusKeys: Object.keys(st).sort(),
  };
});

// Xylem (one call per feature)
check('xylem', 'state', async () => {
  const r = await get('/api/xylem/state');
  return { status: r.status, keys: Object.keys(r.json || {}).sort(), packModules: (r.json?.pack?.modules || []).map((m) => m.id).sort() };
});
check('xylem', 'pages', async () => {
  const out = {};
  for (const p of ['/xylem', '/dogfight', '/roulette', '/roulette-board', '/text?id=1', '/draw']) out[p] = (await get(p)).status;
  return out;
});
// the unified overlay (docs/plans/unified-overlay.md): its page, layout and one multiplexed SSE (no PIN, never a dashboard)
check('xylem', 'overlay-page', async () => ({ page: (await get('/xylem/overlay.html')).status, host: (await get('/xylem/overlay.js')).status }));
check('xylem', 'overlay-layout', async () => {
  const lay = await get('/api/xylem/overlay/layout');
  const s = sse('/api/xylem/overlay/events');
  try {
    const hello = await s.wait((e) => e.event === 'hello');
    const st = await apiStatus();
    const patched = await post('/api/xylem/overlay/layer', { id: 'text:box-1', patch: { x: 123 } });
    const ev = await s.wait((e) => e.event === 'layout' && e.data.layers.some((l) => l.id === 'text:box-1' && l.x === 123));
    await post('/api/xylem/overlay/reset', { id: 'text:box-1' });
    return {
      layout: lay.status, layoutKeys: Object.keys(lay.json || {}).sort(), layerIds: lay.json.layout.profiles.default.layers.map((l) => l.id).sort(),
      sse: s.status(), helloKeys: Object.keys(hello.data).sort(), patched: patched.status, pushed: !!ev,
      dashboards: st.dashboards, // an open overlay stream must not count as a dashboard
    };
  } finally { s.close(); }
});
check('xylem', 'pack-check', async () => result(await post('/api/xylem/check')));
check('xylem', 'draw', async () => {
  const s = sse('/api/draw/events');
  try {
    const r = await post('/api/draw/test-run', { n: 5 });
    const ev = await s.wait((e) => e.event !== 'message' || e.data);
    await post('/api/draw/reset');
    return { testRun: result(r), sse: s.status(), gotEvent: !!ev };
  } finally { s.close(); }
});
check('xylem', 'roulette', async () => {
  const s = sse('/api/roulette/events');
  try {
    const r = await post('/api/roulette/test', { spins: 1 });
    const ev = await s.wait(() => true);
    await post('/api/roulette/skip');
    return { test: result(r), spins: Array.isArray(r.json?.spins) ? 'array' : typeof r.json?.spins, sse: s.status(), gotEvent: !!ev };
  } finally { s.close(); }
});
check('xylem', 'dogfight', async () => {
  const s = sse('/api/dogfight/events');
  try {
    await sleep(200);
    const r = await post('/api/dogfight/cmd', { nick: '스모크', text: '!미사일' });
    const ev = await s.wait((e) => JSON.stringify(e.data).includes('미사일'));
    return { cmd: r.status, sse: s.status(), event: ev.event };
  } finally { s.close(); }
});
check('xylem', 'text', async () => {
  const s = sse('/api/text/events');
  try {
    const r = await post('/api/text/set', { id: '1', patch: { text: 'smoke' } });
    const ev = await s.wait((e) => JSON.stringify(e.data).includes('smoke'));
    const clear = await post('/api/text/set', { id: '1', patch: { text: '' } });
    return { set: result(r), clear: result(clear), sse: s.status(), event: ev.event };
  } finally { s.close(); }
});
check('xylem', 'vts-throw', async () => result(await post('/api/vts/test-throw', { count: 1 })));
// the first "state" event of the team page's live feed (the only update route on the public port)
function firstState(base) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: 8788, path: `${base}events`, agent: false }, (res) => {
      let buf = '';
      res.on('data', (c) => {
        buf += c;
        const m = /event: state\ndata: (.*)\n\n/.exec(buf);
        if (m) { resolve({ status: res.statusCode, json: JSON.parse(m[1]) }); req.destroy(); }
      });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
  });
}
// 포커: one session on the real server — Stan's cards only on the PIN-side route, chat's only on the public port, which serves nothing else
check('xylem', 'poker', async () => {
  const PUB = 8788;
  const cardsIn = (t) => (t.match(/"[2-9TJQKA][cdhs]"/g) || []);
  await post('/api/poker/public-url', { url: 'https://poker.example.com' });
  const started = await post('/api/poker/start', {});
  try {
    const stan = (await get('/api/poker/stan')).json?.poker?.view;
    const link = stan?.teamLink || '';
    const base = link.replace('https://poker.example.com', '');
    const team = await firstState(base);
    const pub = await get('/api/xylem/state');
    const overlay = JSON.stringify(pub.json?.poker || {});
    const teamHole = team.json?.me || [];
    const stanHole = stan?.me || [];
    const out = {
      started: started.status,
      stanHas: { me: stanHole.length, legal: !!stan?.legal || stan?.toAct !== 'stan' },
      teamPage: (await request('GET', base, { port: PUB })).status,
      teamState: { status: team.status, me: teamHole.length, link: team.json?.link ?? null },
      publicStateRoute: (await request('GET', `${base}state`, { port: PUB })).status,
      holeSetsDiffer: teamHole.every((c) => !stanHole.includes(c)),
      xylemStatePoker: { hasMe: 'me' in (pub.json?.poker || {}), hasLegal: 'legal' in (pub.json?.poker || {}), noTeamCard: !teamHole.some((c) => overlay.includes(`"${c}"`)), noStanCard: !stanHole.some((c) => overlay.includes(`"${c}"`)) },
      publicRoot: (await request('GET', '/', { port: PUB })).status,
      publicDashboardApi: (await request('GET', '/api/poker/stan', { port: PUB })).status,
      publicXylem: (await request('GET', '/api/xylem/state', { port: PUB })).status,
      publicPost: (await request('POST', `${base}state`, { port: PUB, body: {} })).status,
      stanFeedFromPublic: (await request('GET', '/api/poker/stan-events', { port: PUB })).status,
      teamSees: cardsIn(JSON.stringify(team.json || {})).length > 0,
    };
    return out;
  } finally {
    await post('/api/poker/stop', {});
  }
});
check('xylem', 'tts-voices', async () => ({ status: (await get('/api/draw/voices')).status }));

// Raven's Nest (M2): the bridge's push route is token-only and strict; the HUD's overlay topic exists, hidden by default; Stan's panel has the vote + visibility routes.
check('xylem', 'ravensnest', async () => {
  const R = '/api/v1/m/xylem/ravensnest/state';
  const st = { v: 1, kind: 'snapshot', sentAt: 1, seq: 1, rollback: false, hash: '0000000000000000', state: { empty: true } };
  const noToken = await post(R, st);
  const badBody = await post(R, st, { headers: auth() });
  const panel = await get('/api/ravensnest/panel');
  const rn = panel.json?.ravensnest || {};
  const feed = (await get('/api/v1/m/xylem/state', { headers: auth() })).json?.ravensnest;
  return {
    noToken: noToken.status,
    badBody: [badBody.status, badBody.json?.error],
    panel: [panel.status, rn.bridge?.status, rn.visible, rn.settings?.notices],
    presets: (rn.presets || []).map((p) => p.id),
    v1State: feed ? [feed.status, feed.visible, feed.vote] : null,
  };
});

// M2: Xylem's own assistant commands under /api/v1/m/xylem/* (docs/contracts/xylem.md, Gate 3). Uses TOKEN from the v1 checks.
check('xylem', 'v1-commands', async () => {
  if (!TOKEN) await newToken();
  const info = (await get('/api/v1/info', { headers: auth() })).json || {};
  const mod = (info.modules || []).find((m) => m.id === 'xylem') || null;
  const out = {
    module: mod ? { name: mod.name, commands: [...mod.commands].sort() } : null,
    noToken: v1(await post('/api/v1/m/xylem/text', { text: 'x' })),
  };
  const st = await get('/api/v1/m/xylem/state', { headers: auth() });
  out.state = { ...v1(st), keys: Object.keys(st.json || {}).sort(), drawKeys: Object.keys(st.json?.draw || {}).sort() };
  const boxId = st.json?.textBoxes?.[0]?.id;
  const s = sse('/api/text/events');
  try {
    const tag = `assistant-${Date.now()}`;
    out.text = v1(await v1post('/api/v1/m/xylem/text', { text: tag }));
    out.textEvent = (await s.wait((e) => JSON.stringify(e.data).includes(tag))).event;
    out.textBox = v1(await v1post('/api/v1/m/xylem/text', { box: boxId, text: '', show: true }));
    out.textBadBox = v1(await v1post('/api/v1/m/xylem/text', { box: 'nope', text: 'x' }));
    out.textTooLong = v1(await v1post('/api/v1/m/xylem/text', { text: 'x'.repeat(201) }));
  } finally { s.close(); }
  out.draw = {
    open: v1(await v1post('/api/v1/m/xylem/draw', { action: 'open', sec: 0 })),
    close: v1(await v1post('/api/v1/m/xylem/draw', { action: 'close' })),
    closeAgain: v1(await v1post('/api/v1/m/xylem/draw', { action: 'close' })),
    drawEmpty: v1(await v1post('/api/v1/m/xylem/draw', { action: 'draw' })),
    cancel: v1(await v1post('/api/v1/m/xylem/draw', { action: 'cancel' })),
    bad: v1(await v1post('/api/v1/m/xylem/draw', { action: 'explode' })),
  };
  out.wheelUnknown = v1(await v1post('/api/v1/m/xylem/wheel', { id: 'nope' }));
  out.throw = v1(await v1post('/api/v1/m/xylem/vts-throw', {}));
  // excluded through Xylem too: donation-roulette test spins, settings, pack apply
  out.excluded = {};
  for (const p of ['/api/v1/m/xylem/roulette-test', '/api/v1/m/xylem/settings', '/api/v1/m/xylem/pack-apply']) out.excluded[p] = (await v1post(p, {})).status;
  return out;
});

// ---------- run ----------
function ensureDirsBefore() {
  if (process.platform !== 'win32') return [];
  return [process.env.APPDATA, process.env.LOCALAPPDATA].filter(Boolean).map((d) => path.join(d, 'Allmind')).filter((d) => !fs.existsSync(d));
}

async function waitUp() {
  for (let i = 0; i < 40; i++) {
    try { if ((await get('/api/ping')).status === 200) return; } catch {}
    await sleep(250);
  }
  throw new Error(`server on :${PORT} did not answer — is the mock running? (sh tools/dev/up.sh)`);
}

async function verifyMock() {
  for (let i = 0; i < 20; i++) {
    try {
      const r = await get('/nng_main/v1/chats/access-token', { port: MOCK });
      if (r.status === 200 && r.json?.code === 200 && r.json?.content?.accessToken === 'mock-token') return;
      throw new Error(`mock port ${MOCK} answered unexpectedly (status ${r.status}) — refusing to send POSTs to an unrelated service`);
    } catch (e) {
      if (/answered unexpectedly/.test(e.message)) throw e;
    }
    await sleep(150);
  }
  throw new Error(`mock server on :${MOCK} did not answer as the smoke mock`);
}

function compare(name, want, got, path0 = '') {
  const diffs = [];
  if (want && typeof want === 'object' && !Array.isArray(want)) {
    for (const k of Object.keys(want)) diffs.push(...compare(name, want[k], got?.[k], `${path0}.${k}`));
  } else if (Array.isArray(want) && /(Keys|keys|Fields|packModules)$/.test(path0)) { // lists of names: new ones are fine
    const missing = want.filter((k) => !(got || []).includes(k));
    if (missing.length) diffs.push(`${name}${path0}: missing ${missing.join(', ')}`);
  } else if (JSON.stringify(want) !== JSON.stringify(got)) {
    diffs.push(`${name}${path0}: was ${JSON.stringify(want)}, now ${JSON.stringify(got)}`);
  }
  return diffs;
}

function checkPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true)));
  });
}

function isPidAlive(pidFile) {
  try {
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    if (!Number.isInteger(pid) || pid <= 0) return false;
    if (process.platform === 'win32') {
      // Git Bash writes an MSYS PID to server.pid; verify it inside Git Bash's PID namespace.
      return spawnSync('sh', ['-c', 'kill -0 "$1" 2>/dev/null', '_', String(pid)]).status === 0;
    }
    process.kill(pid, 0);
    return true;
  } catch { return false; }
}

const absentBefore = ensureDirsBefore();
let started = false;
let isolatedDir = null;
const shEnv = { ...process.env };
if (!args.has('--running')) {
  if (!(await checkPortFree(PORT))) {
    console.error(`error: port ${PORT} is already in use — stop the existing server or pass --running`);
    process.exit(2);
  }
  if (!(await checkPortFree(MOCK))) {
    console.error(`error: mock port ${MOCK} is already in use — stop the existing mock or set MOCK_CHZZK_PORT`);
    process.exit(2);
  }
  isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-smoke-'));
  // Reuse existing fixture media if present (fast, no ffmpeg needed), always keeping data/ and config.json fresh.
  const sharedDev = path.join(ROOT, '.dev');
  for (const sub of ['frames', 'music', 'sounds']) {
    const src = path.join(sharedDev, sub);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(isolatedDir, sub), { recursive: true });
  }
  shEnv.ALLMIND_DEV_DIR = isolatedDir.replace(/\\/g, '/');
  shEnv.ALLMIND_DEV_PORT = String(PORT);
  shEnv.MOCK_CHZZK_PORT = String(MOCK);
  const r = spawnSync('sh', ['tools/dev/up.sh'], { cwd: ROOT, stdio: 'inherit', env: shEnv });
  if (r.status !== 0) {
    fs.rmSync(isolatedDir, { recursive: true, force: true });
    console.error('up.sh failed');
    process.exit(2);
  }
  if (!isPidAlive(path.join(isolatedDir, 'server.pid'))) {
    spawnSync('sh', ['tools/dev/down.sh'], { cwd: ROOT, stdio: 'inherit', env: shEnv });
    fs.rmSync(isolatedDir, { recursive: true, force: true });
    console.error(`error: isolated server did not stay running on port ${PORT}`);
    process.exit(2);
  }
  started = true;
}
let failed = 0;
const got = {};
try {
  await waitUp();
  await verifyMock();
  await sleep(1500); // let OBS/chat/VTS connect on the mock
  for (const c of checks) {
    const key = `${c.group}/${c.name}`;
    try {
      got[key] = await c.fn();
      console.log(`  ok    ${key}`);
    } catch (e) {
      failed++;
      got[key] = { error: e.message };
      console.log(`  FAIL  ${key}: ${e.message}`);
    }
  }
} finally {
  if (started) spawnSync('sh', ['tools/dev/down.sh'], { cwd: ROOT, stdio: 'inherit', env: shEnv });
  if (isolatedDir) fs.rmSync(isolatedDir, { recursive: true, force: true });
}

const leaked = absentBefore.filter((d) => fs.existsSync(d));
if (leaked.length) { failed++; console.log(`  FAIL  dev run wrote outside .dev/: ${leaked.join(', ')}`); }

if (args.has('--update-baseline')) {
  if (failed) { console.error(`\n${failed} check(s) failed — baseline NOT written`); process.exit(1); }
  fs.writeFileSync(BASELINE, JSON.stringify({ recorded: new Date().toISOString().slice(0, 10), version: VERSION, checks: got }, null, 2) + '\n');
  console.log(`\nbaseline written: ${path.relative(ROOT, BASELINE)} (${Object.keys(got).length} checks)`);
  process.exit(0);
}
if (!fs.existsSync(BASELINE)) { console.error('\nno baseline yet — run with --update-baseline'); process.exit(1); }
const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).checks;
const diffs = [];
for (const [k, want] of Object.entries(base)) {
  if (!(k in got)) { diffs.push(`${k}: check missing`); continue; }
  diffs.push(...compare(k, want, got[k]));
}
for (const d of diffs) console.log(`  DIFF  ${d}`);
const added = Object.keys(got).filter((k) => !(k in base));
if (added.length) console.log(`  new checks (not in baseline): ${added.join(', ')}`);
if (failed || diffs.length) { console.error(`\nsmoke: ${failed} failed, ${diffs.length} differ from the baseline`); process.exit(1); }
console.log(`\nsmoke: ${checks.length} checks match the baseline (mock only)`);
