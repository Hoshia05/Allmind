// Regression tests for the Allmind deep-hunt P3 findings: F19, F20, F21, F22, F23, F25.
//   node --test tools/dev/test-deep-hunt-p3.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import * as esbuild from 'esbuild';
import { WebSocketServer } from 'ws';

const ROOT = path.resolve(import.meta.dirname, '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tempDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const DATA = tempDir('allmind-p3-data-');
process.env.ALLMIND_DATA = DATA;
process.on('exit', () => fs.rmSync(DATA, { recursive: true, force: true }));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(10); }
  return false;
}

// ---------- minimal DOM: elements built by createElement, or parsed from innerHTML ----------
function fakeDom() {
  const doc = {};
  const match = (el, sel) => {
    const attr = /\[([\w-]+)(?:="([^"]*)")?\]/.exec(sel);
    const bare = sel.replace(/\[.*\]/, '');
    const [, tag, id, cls] = /^([a-z]*)(?:#([\w-]+))?(?:\.([\w-]+))?$/i.exec(bare) || [];
    if (tag && el.tagName !== tag.toUpperCase()) return false;
    if (id && el.id !== id) return false;
    if (cls && !el.className.split(/\s+/).includes(cls)) return false;
    return !attr || (attr[2] === undefined ? el.attrs.has(attr[1]) : el.attrs.get(attr[1]) === attr[2]);
  };
  class El {
    constructor(tag = 'div') {
      Object.assign(this, { tagName: tag.toUpperCase(), children: [], parentNode: null, attrs: new Map(), dataset: {}, className: '', id: '', value: '', hidden: false, disabled: false, listeners: {}, text: '', writes: 0 });
      this.style = { setProperty() {} };
      this.classList = { toggle: () => {}, add: () => {}, remove: () => {} };
    }
    setAttribute(k, v) {
      this.attrs.set(k, v);
      if (k === 'id') this.id = v;
      if (k === 'class') this.className = v;
      if (k === 'hidden') this.hidden = true;
      if (k.startsWith('data-')) this.dataset[k.slice(5)] = v;
    }
    append(...nodes) { for (const n of nodes) { if (typeof n === 'string') this.text += n; else { n.parentNode = this; this.children.push(n); } } }
    insertBefore(n, ref) { n.remove(); n.parentNode = this; const i = this.children.indexOf(ref); this.children.splice(i < 0 ? this.children.length : i, 0, n); }
    remove() { const list = this.parentNode?.children; if (list) list.splice(list.indexOf(this), 1); this.parentNode = null; }
    replaceChildren(...nodes) { this.children = []; this.text = ''; this.html = undefined; this.append(...nodes); }
    contains(n) { for (let c = n; c; c = c.parentNode) if (c === this) return true; return false; }
    get textContent() { return this.text + this.children.map((c) => c.textContent).join(''); }
    set textContent(v) { this.children = []; this.text = String(v); }
    get innerHTML() { return this.html ?? this.textContent; }
    set innerHTML(v) {
      this.html = String(v);
      this.writes++;
      this.children = [];
      this.text = '';
      const stack = [this];
      for (const m of this.html.matchAll(/<\/([\w-]+)\s*>|<([\w-]+)([^>]*)>|([^<]+)/g)) {
        if (m[1]) { while (stack.length > 1 && stack.pop().tagName !== m[1].toUpperCase()); continue; }
        if (m[4]) { stack.at(-1).text += m[4]; continue; }
        const n = new El(m[2]);
        for (const a of m[3].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) n.setAttribute(a[1], a[2] ?? '');
        stack.at(-1).append(n);
        if (!/^(input|br|img|hr)$/i.test(m[2]) && !m[3].endsWith('/')) stack.push(n);
      }
    }
    querySelectorAll(sel) {
      if (sel.startsWith(':scope > ')) return this.children.filter((c) => match(c, sel.slice(9)));
      return this.children.flatMap((c) => [...(match(c, sel) ? [c] : []), ...c.querySelectorAll(sel)]);
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    closest(sel) { for (let c = this; c; c = c.parentNode) if (match(c, sel)) return c; return null; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    click() {
      for (let c = this; c; c = c.parentNode) {
        const ev = { type: 'click', target: this };
        c.onclick?.(ev);
        for (const fn of c.listeners.click || []) fn(ev);
      }
    }
    focus() {}
  }
  doc.body = new El('body');
  doc.activeElement = doc.body;
  doc.createElement = (tag) => new El(tag);
  doc.getElementById = (id) => doc.body.querySelector(`#${id}`);
  return { doc, El };
}
function fakeEventSources(list) {
  return class {
    constructor() { this.fns = {}; list.push(this); }
    addEventListener(type, fn) { this.fns[type] = fn; }
    close() {}
    emit(type, data) { this.fns[type]?.({ data: JSON.stringify(data) }); }
  };
}

const COMMIT = 'a'.repeat(64);
const revealedHand = { handNo: 2, commit: COMMIT, short: COMMIT.slice(0, 12), outcome: null, reveal: { salt: 's', deck: '2c 3c' } };

// ---------- F19 ----------
test('F19: 접기 collapses the fairness card on the ended screen, and 자세히 opens it again', () => {
  const { doc, El } = fakeDom();
  const app = new El('main');
  app.setAttribute('id', 'app');
  doc.body.append(app);
  const sources = [];
  const ctx = vm.createContext({
    document: doc, window: {}, navigator: {}, EventSource: fakeEventSources(sources), TextEncoder,
    fetch: async () => ({ ok: true, status: 200 }), setTimeout: () => 1, clearTimeout: () => {}, setInterval: () => 1, clearInterval: () => {},
  });
  ctx.globalThis = ctx;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'public/xylem/poker-team.js'), 'utf8'), ctx);
  sources[0].emit('state', {
    now: Date.now(), phase: 'ended', handNo: 2, hands: 10, session: { over: true, winner: 'team' }, stacks: { team: 200, stan: 0 },
    bets: {}, rebuys: {}, board: [], fairness: revealedHand, fairnessLog: [revealedHand],
  });
  sources[0].emit('end', { reason: 'over' });
  assert.ok(app.querySelector('.fairness-body'), 'revealed hands start expanded on the ended screen');
  app.querySelector('.fairness-btn').click();
  assert.equal(app.querySelector('.fairness-body'), null, '접기 must collapse the card');
  assert.equal(app.querySelector('.fairness-btn').textContent, '자세히');
  app.querySelector('.fairness-btn').click();
  assert.ok(app.querySelector('.fairness-body'), '자세히 must open it again');
});

// ---------- F20 ----------
async function withPlugin(fn) {
  const dir = tempDir('allmind-p3-sd-');
  const out = path.join(dir, 'plugin.cjs');
  await esbuild.build({ entryPoints: [path.join(ROOT, 'streamdeck/src/plugin.js')], outfile: out, bundle: true, platform: 'node', format: 'cjs', external: ['bufferutil', 'utf-8-validate'], logLevel: 'silent' });
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await once(wss, 'listening');
  const connected = once(wss, 'connection');
  let log = '';
  const child = spawn(process.execPath, [out, '-port', String(wss.address().port), '-pluginUUID', 'p', '-registerEvent', 'registerPlugin', '-info', '{}']);
  child.stdout.on('data', (d) => { log += d; });
  try {
    const [ws] = await connected;
    ws.on('error', () => {});
    const got = [];
    ws.on('message', (m) => got.push(JSON.parse(m)));
    const say = (o) => ws.send(JSON.stringify(o));
    const infos = () => got.filter((m) => m.event === 'sendToPropertyInspector').map((m) => m.payload);
    await fn({ say, got, infos, log: () => log });
  } finally {
    child.kill();
    wss.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const appear = { event: 'willAppear', context: 'k1', action: 'com.hoshia.allmind.bgm', payload: { settings: {} } };
async function fakeAllmind() {
  const open = new Set();
  const { createServer } = await import('node:http');
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('event: hello\ndata: {"app":"allmind","version":"0.61.4"}\n\n');
    open.add(res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { host: `127.0.0.1:${server.address().port}`, close: () => { for (const r of open) r.destroy(); server.close(); } };
}

test('F20: a malformed host reports an error to the settings page instead of throwing', async () => {
  await withPlugin(async ({ say, infos, log }) => {
    say({ event: 'didReceiveGlobalSettings', payload: { settings: {} } });
    say(appear);
    say({ event: 'sendToPlugin', context: 'k1', payload: { type: 'global', host: '192.168.0.10 :8080', key: '' } });
    assert.ok(await until(() => infos().some((p) => !p.up && /주소/.test(p.error)), 3000), `no address error; last: ${JSON.stringify(infos().at(-1))}\n${log()}`);
    say({ event: 'keyDown', context: 'k1', payload: { settings: {} } });
    await sleep(300);
    assert.doesNotMatch(log(), /uncaught|ERR_INVALID_URL|Invalid URL/);
  });
});

test('F20: saving a new host drops the green "연결됨" at once', async () => {
  const allmind = await fakeAllmind();
  const silent = await (async () => { const net = await import('node:net'); const s = net.createServer((c) => c.on('error', () => {})); /* reset when the plugin is killed */ s.listen(0, '127.0.0.1'); await once(s, 'listening'); return s; })();
  try {
    await withPlugin(async ({ say, infos }) => {
      say({ event: 'didReceiveGlobalSettings', payload: { settings: { host: allmind.host } } });
      say(appear);
      assert.ok(await until(() => infos().some((p) => p.up)), 'connected to the first host');
      const before = infos().length;
      say({ event: 'sendToPlugin', context: 'k1', payload: { type: 'global', host: `127.0.0.1:${silent.address().port}`, key: '' } });
      assert.ok(await until(() => infos().length > before));
      assert.equal(infos().slice(before).some((p) => p.up), false, 'the new host has not answered yet');
    });
  } finally { allmind.close(); silent.close(); }
});

// ---------- F21 ----------
async function uploadOnce({ bytes, onStart }) {
  const { DriveUploader } = await import('../../src/drive.js');
  const dir = tempDir('allmind-p3-drive-');
  const video = path.join(dir, 'rec.mp4');
  fs.writeFileSync(video, Buffer.alloc(bytes, 1));
  const puts = [];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init.method === 'POST') { onStart?.(video); return new Response('', { status: 200, headers: { location: 'http://drive.invalid/session' } }); }
    puts.push(init.headers['Content-Range']);
    return new Response('', { status: 400 });
  };
  const google = Object.assign(new EventEmitter(), { has: () => true, token: async () => 't', api: async () => ({ id: 'folder' }), cfg: {}, apiBase: 'http://drive.invalid' });
  const drive = new DriveUploader(google, {}, { busy: () => false });
  drive.items = [];
  try {
    drive.add({ video, durationMs: 600000, wasLive: true });
    const item = drive.items.at(-1);
    assert.ok(await until(() => item.status === 'error' || item.status === 'done'), `status stayed ${item.status}`);
    return { item, puts };
  } finally {
    globalThis.fetch = prevFetch;
    clearTimeout(drive._retryTimer);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('F21: a 0-byte recording ends with a clear error and no invalid Content-Range', async () => {
  const { item, puts } = await uploadOnce({ bytes: 0 });
  assert.deepEqual(puts, []);
  assert.equal(item.status, 'error');
  assert.match(item.error, /비어/);
});

test('F21: a recording truncated during the upload is not sent as a negative or short range', async () => {
  for (const left of [0, 40]) {
    const { item, puts } = await uploadOnce({ bytes: 100, onStart: (video) => fs.truncateSync(video, left) });
    assert.deepEqual(puts, [], `left ${left}`);
    assert.equal(item.status, 'error');
    assert.match(item.error, /줄었/);
  }
});

// ---------- F22 ----------
test('F22: a marker label "@@CHAT@@" keeps the markers file schema', async () => {
  const { Markers } = await import('../../src/markers.js');
  const dir = tempDir('allmind-p3-markers-');
  try {
    const obs = new EventEmitter();
    obs.connected = false;
    const markers = new Markers(obs, { fallbackDir: dir });
    const file = path.join(dir, 'out.markers.json');
    const chat = [{ t: 1, type: 'chat', nick: 'n', text: 'hi' }];
    const rec = { startedAt: new Date(), done: true, marks: [{ t: 1, label: '@@CHAT@@' }], chat, savedChat: chat };
    markers._elapsed = () => 1000;
    assert.ok(markers._write(rec, file));
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(j.markers[0].label, '@@CHAT@@');
    assert.deepEqual(j.chat, chat);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------- F23 ----------
test('F23: YouTube sign-in to another channel forgets the old stream key even when the Drive step is canceled', async () => {
  const { Google } = await import('../../src/google.js');
  const { YouTubeGuard } = await import('../../src/youtube.js');
  const google = new Google({ google: { clientId: 'i', clientSecret: 's', tokenUrl: 'http://google.invalid/token' } });
  google._save = () => {};
  google.auth = { account: 'A', channelId: 'chA', tokens: {} };
  google.api = async () => ({ items: [{ id: 'chB', snippet: { title: 'B' } }] });
  const yt = new YouTubeGuard(google, {}, { getTitle: () => '' });
  yt._save = () => {};
  yt.st = { streamId: 'key-of-A', channelId: 'chA' };
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ refresh_token: 'r', access_token: 'a' }), { status: 200 });
  try {
    const state = new URL(google.loginUrl('http://127.0.0.1/cb')).searchParams.get('state');
    const { next } = await google.callback({ code: 'c', state });
    assert.ok(next, 'the Drive consent step is still to come');
    await assert.rejects(google.callback({ error: 'access_denied' }));
    assert.equal(yt.st.streamId, undefined);
    assert.match(yt.error, /다른 채널/);
  } finally { globalThis.fetch = prevFetch; }
});

// A real Google + YouTubeGuard pair with a stand-in for Google's servers. `lookup`: the channel id the sign-in reports
// (an Error = the lookup throws). `owned`: does the logged-in channel have the saved stream key (an Error = can't tell).
async function signIn({ saved = 'chA', lookup, owned, token = 200, config = { youtube: { enabled: false } } }, fn) {
  const { Google } = await import('../../src/google.js');
  const { YouTubeGuard } = await import('../../src/youtube.js');
  const google = new Google({ google: { clientId: 'i', clientSecret: 's', tokenUrl: 'http://google.invalid/token' } });
  google._save = () => {};
  google.auth = { account: 'A', channelId: 'chA', tokens: {} };
  const world = { owned, asked: 0, made: 0, bindError: null };
  google.api = async (method, url) => {
    if (url === '/youtube/v3/liveBroadcasts' && method === 'POST') { world.made++; return { id: 'bc1', snippet: {}, status: {}, contentDetails: {} }; }
    if (url === '/youtube/v3/liveBroadcasts/bind' && world.bindError) throw world.bindError;
    if (url === '/youtube/v3/channels') { if (lookup instanceof Error) throw lookup; return { items: [{ id: lookup, snippet: { title: lookup } }] }; }
    if (url === '/youtube/v3/liveStreams') { world.asked++; if (typeof world.owned === 'function') return world.owned(); if (world.owned instanceof Error) throw world.owned; return { items: world.owned ? [{ id: 'key-of-A' }] : [] }; }
    return { items: [] };
  };
  const yt = new YouTubeGuard(google, config, { getTitle: () => '' });
  yt._save = () => {};
  yt.st = { streamId: 'key-of-A', ...(saved ? { channelId: saved } : {}) };
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(token === 200 ? { refresh_token: 'r', access_token: 'a' } : { error: 'invalid_grant' }), { status: token });
  const login = async (reply = { code: 'c' }) => {
    const state = new URL(google.loginUrl('http://127.0.0.1/cb')).searchParams.get('state');
    await google.callback({ state, ...reply });
    await sleep(20);
  };
  try { await fn({ google, yt, world, login, config }); } finally { globalThis.fetch = prevFetch; }
}
const lookupDown = new Error('channels lookup failed');

test('F23: an empty liveStreams.list preserves the saved key unused so the user can replace it', async () => {
  await signIn({ lookup: lookupDown, owned: false, config: { youtube: {} } }, async ({ yt, login }) => {
    await login();
    assertHeld(yt);
    assert.equal(yt.enabled(), false, 'an unconfirmed key must stay unused');
    assert.match(yt.error, /키 다시 만들기/);
  });
});

test('F23: a sign-in returning empty liveStreams.list while ensureReady is in flight never binds the held key', async () => {
  await signIn({ lookup: lookupDown, owned: false, config: { youtube: {} } }, async ({ google, yt, login }) => {
    google.auth.tokens.youtube = { refresh_token: 'r-old' };
    let releaseBroadcast;
    const broadcastPaused = new Promise((r) => { releaseBroadcast = r; });
    const bound = [];
    const baseApi = google.api;
    google.api = async (method, url, opts) => {
      if (url === '/youtube/v3/liveBroadcasts/bind') { bound.push(opts?.query?.streamId); return {}; }
      if (url === '/youtube/v3/liveBroadcasts' && method === 'POST') {
        await broadcastPaused;
        return { id: 'bc-inflight', snippet: {}, status: {}, contentDetails: {} };
      }
      return baseApi(method, url, opts);
    };
    const inFlight = yt.ensureReady('before-login');
    await sleep(10);
    await login(); // marks key unverified and queues channel check after inFlight
    releaseBroadcast();
    await inFlight;
    assert.ok(await until(() => yt.error && /키 다시 만들기/.test(yt.error), 2000), `expected hold error, got: ${yt.error}`);
    assertHeld(yt);
    assert.equal(yt.enabled(), false, 'the unverified key must stay unused');
    assert.deepEqual(bound, [], 'in-flight ensureReady must not bind a key that became unverified');
  });
});

test('F23: replacing an unverified key via createKey clears unverified and makes the new key usable', async () => {
  await signIn({ lookup: lookupDown, owned: false, config: { youtube: {} } }, async ({ google, yt, login }) => {
    await login();
    assertHeld(yt);
    assert.equal(yt.enabled(), false);
    const bound = [];
    const baseApi = google.api;
    google.api = async (method, url, opts) => {
      if (url === '/youtube/v3/liveStreams' && method === 'POST') {
        return { id: 'key-new', cdn: { ingestionInfo: { ingestionAddress: 'rtmp://example/live', streamName: 'new-secret' } } };
      }
      if (url === '/youtube/v3/liveBroadcasts/bind') { bound.push(opts?.query?.streamId); return {}; }
      return baseApi(method, url, opts);
    };
    const res = await yt.createKey();
    assert.deepEqual(res, { address: 'rtmp://example/live', key: 'new-secret' });
    assert.equal(yt.st.streamId, 'key-new');
    assert.ok(!yt.st.unverified, 'createKey must clear unverified');
    assert.equal(yt.enabled(), true, 'new key must be usable immediately');
    assert.equal(yt.error, null, 'stale unverified error must clear');
    assert.deepEqual(bound, ['key-new'], 'new broadcast should bind to the replacement key');
  });
});

test('F23: _bind never dispatches fetch if the key becomes unverified during token acquisition or 401 retry', async () => {
  const { Google } = await import('../../src/google.js');
  const { YouTubeGuard } = await import('../../src/youtube.js');
  for (const mode of ['token', '401']) {
    const google = new Google({ google: { clientId: 'i', clientSecret: 's', apiBase: 'http://google.invalid', tokenUrl: 'http://google.invalid/token' } });
    google._save = () => {};
    const tokOld = { refresh_token: 'r-old', access_token: 'a-old', exp: Date.now() + 60000 };
    google.auth = { account: 'A', channelId: 'chA', tokens: { youtube: tokOld } };
    const yt = new YouTubeGuard(google, { youtube: {} }, { getTitle: () => '' });
    yt._save = () => {};
    yt.st = { streamId: 'key-of-A', channelId: 'chA' };

    const bindCalls = [];
    const prevFetch = globalThis.fetch;
    let releaseToken;
    const tokenGate = new Promise((r) => { releaseToken = r; });
    const origToken = google.token.bind(google);
    google.token = async (group) => {
      if (mode === 'token' || bindCalls.length === 1) {
        await tokenGate;
        return 'a-fresh';
      }
      return origToken(group);
    };
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('/youtube/v3/liveBroadcasts/bind')) {
        bindCalls.push(s);
        if (mode === '401' && bindCalls.length === 1) {
          return new Response(JSON.stringify({ error: { message: 'unauthorized' } }), { status: 401 });
        }
        return new Response('{}', { status: 200 });
      }
      return new Response('{}', { status: 200 });
    };
    try {
      const p = yt._bind('bc1', 'key-of-A', tokOld);
      await sleep(mode === 'token' ? 10 : 30);
      yt.st.unverified = true; // sign-in held the key while token / 401 retry was awaited
      releaseToken();
      const sent = await p;
      assert.equal(sent, false, `${mode}: stale bind must return false`);
      assert.equal(bindCalls.length, mode === 'token' ? 0 : 1, `${mode}: must not dispatch stale bind fetch`);
    } finally { globalThis.fetch = prevFetch; }
  }
});

test('F23: replacing the key during an in-flight ensureReady re-runs preparation for the new key', async () => {
  await signIn({ lookup: 'chA', owned: true, config: { youtube: {} } }, async ({ google, yt }) => {
    google.auth.tokens.youtube = { refresh_token: 'r-old' };
    let releaseFirst;
    const firstPaused = new Promise((r) => { releaseFirst = r; });
    let creates = 0;
    const bound = [];
    const baseApi = google.api;
    google.api = async (method, url, opts) => {
      if (url === '/youtube/v3/liveStreams' && method === 'POST') {
        return { id: 'key-new', cdn: { ingestionInfo: { ingestionAddress: 'rtmp://example/live', streamName: 'new-secret' } } };
      }
      if (url === '/youtube/v3/liveBroadcasts' && method === 'POST') {
        creates++;
        if (creates === 1) await firstPaused;
        return { id: `bc-${creates}`, snippet: {}, status: {}, contentDetails: {} };
      }
      if (url === '/youtube/v3/liveBroadcasts/bind') {
        bound.push(opts?.query?.streamId);
        return {};
      }
      return baseApi(method, url, opts);
    };
    const inFlight = yt.ensureReady('initial');
    await sleep(10);
    const replacePromise = yt.createKey();
    await sleep(10); // let createKey swap streamId and join yt.busy
    releaseFirst();
    await Promise.all([inFlight, replacePromise]);
    assert.equal(yt.st.streamId, 'key-new');
    assert.ok(!yt.st.unverified);
    assert.deepEqual(bound, ['key-new'], 'replacement key must be prepared and bound');
    assert.equal(creates, 2, 'a fresh ensureReady pass must run after the stale pass exits');
  });
});

const stubs = new Map();
test('F23: fetchRetry never re-sends a bind for a key held or replaced during the backoff delay', async () => {
  const { Google } = await import('../../src/google.js');
  const { YouTubeGuard } = await import('../../src/youtube.js');
  const cases = [
    { name: '503, key held', fail: () => new Response('{}', { status: 503 }), change: (st) => { st.unverified = true; } },
    { name: '429, key replaced', fail: () => new Response('{}', { status: 429 }), change: (st) => { st.streamId = 'key-new'; } },
    { name: 'network error, key replaced', fail: () => { throw new Error('socket hang up'); }, change: (st) => { st.streamId = 'key-new'; } },
    { name: '503, key unchanged', fail: () => new Response('{}', { status: 503 }), change: () => {}, retried: true },
  ];
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async (url) => stubs.get(new URL(String(url)).origin.toLowerCase())();
  try {
  await Promise.all(cases.map(async ({ name, fail, change, retried }) => {
    const apiBase = `http://${name.replace(/\W+/g, '-')}.invalid`;
    const google = new Google({ google: { clientId: 'i', clientSecret: 's', apiBase } });
    google._save = () => {};
    const signIn = { refresh_token: 'r', access_token: 'a', expires_at: Date.now() + 3600000 };
    google.auth = { account: 'A', channelId: 'chA', tokens: { youtube: signIn } };
    const yt = new YouTubeGuard(google, { youtube: {} }, { getTitle: () => '' });
    yt._save = () => {};
    yt.st = { streamId: 'key-of-A', channelId: 'chA' };
    let sends = 0;
    stubs.set(apiBase, async () => (++sends === 1 ? fail() : new Response('{}', { status: 200 })));
    const p = yt._bind('bc1', 'key-of-A', signIn);
    assert.ok(await until(() => sends === 1, 2000), `${name}: first send`);
    change(yt.st); // during the 1 s backoff
    assert.equal(await p, !!retried, name);
    assert.equal(sends, retried ? 2 : 1, `${name}: number of bind requests`);
  }));
  } finally { globalThis.fetch = prevFetch; stubs.clear(); }
});

for (const [name, error] of [
  ['a generic error', () => new Error('backend error')],
  ['stream not found', () => Object.assign(new Error('Stream not found'), { reason: 'liveStreamNotFound' })],
]) {
  test(`F23: an older pass rejecting with ${name} after the key was replaced still prepares the new key`, async () => {
    await signIn({ lookup: 'chA', owned: true, config: { youtube: {} } }, async ({ google, yt }) => {
      google.auth.tokens.youtube = { refresh_token: 'r-old' };
      let rejectFirst;
      const firstPaused = new Promise((_, reject) => { rejectFirst = reject; });
      let creates = 0;
      const bound = [];
      const baseApi = google.api;
      google.api = async (method, url, opts) => {
        if (url === '/youtube/v3/liveStreams' && method === 'POST') return { id: 'key-new', cdn: {} };
        if (url === '/youtube/v3/liveBroadcasts' && method === 'POST') {
          creates++;
          if (creates === 1) await firstPaused;
          return { id: `bc-${creates}`, snippet: {}, status: {}, contentDetails: {} };
        }
        if (url === '/youtube/v3/liveBroadcasts/bind') { bound.push(opts?.query?.streamId); return {}; }
        return baseApi(method, url, opts);
      };
      const inFlight = yt.ensureReady('initial').catch((e) => e);
      await sleep(10);
      const replaced = yt.createKey();
      await sleep(10); // let createKey swap streamId and join yt.busy
      rejectFirst(error());
      await Promise.all([inFlight, replaced]);
      assert.deepEqual(bound, ['key-new'], 'replacement key must be prepared and bound');
      assert.equal(creates, 2);
      assert.equal(yt.st.streamId, 'key-new');
      assert.ok(!yt.st.unverified, 'an error about the old key must not hold the new one');
      assert.equal(yt.error, null);
    });
  });
}

// stubs the calls a key replacement needs: each createKey makes key-2, key-3 …; `create` / `bind` can stall or fail a call
function replacing(google, { create, bind } = {}) {
  const seen = { keys: 1, creates: 0, bound: [] };
  const baseApi = google.api;
  google.api = async (method, url, opts) => {
    if (url === '/youtube/v3/liveStreams' && method === 'POST') return { id: `key-${++seen.keys}`, cdn: {} };
    if (url === '/youtube/v3/liveBroadcasts' && method === 'POST') {
      const n = ++seen.creates;
      await create?.(n);
      return { id: `bc-${n}`, snippet: {}, status: {}, contentDetails: {} };
    }
    if (url === '/youtube/v3/liveBroadcasts/bind') {
      seen.bound.push(opts?.query?.streamId);
      await bind?.(seen.bound.length);
      return {};
    }
    return baseApi(method, url, opts);
  };
  return seen;
}
const gate = () => {
  const g = {};
  g.promise = new Promise((resolve, reject) => Object.assign(g, { resolve, reject }));
  return g;
};

for (const outcome of ['resolving', 'rejecting']) {
  test(`F23: a key replaced during a ${outcome} rerun pass still gets the newest key prepared`, async () => {
    await signIn({ lookup: 'chA', owned: true, config: { youtube: {} } }, async ({ google, yt }) => {
      google.auth.tokens.youtube = { refresh_token: 'r-old' };
      const gates = [gate(), gate()];
      const seen = replacing(google, { create: (n) => gates[n - 1]?.promise });
      const calls = [yt.ensureReady('initial').catch((e) => e)];
      assert.ok(await until(() => seen.creates === 1), 'first pass');
      calls.push(yt.createKey());
      await sleep(10);
      gates[0].resolve();
      assert.ok(await until(() => seen.creates === 2), 'rerun for key-2');
      calls.push(yt.createKey());
      await sleep(10);
      if (outcome === 'resolving') gates[1].resolve();
      else gates[1].reject(new Error('backend error'));
      await Promise.all(calls);
      assert.deepEqual(seen.bound, ['key-3'], 'the newest key must be prepared');
      assert.equal(seen.creates, 3);
      assert.equal(yt.st.streamId, 'key-3');
      assert.equal(yt.error, null);
    });
  });
}

for (const answer of ['an empty list', 'an error']) {
  test(`F23: a key replaced while the error handler waits for the lookup (${answer}) is still prepared`, async () => {
    const lookup = gate();
    let asked = 0;
    await signIn({ lookup: 'chA', owned: () => { asked++; return lookup.promise; }, config: { youtube: {} } }, async ({ google, yt }) => {
      google.auth.tokens.youtube = { refresh_token: 'r-old' };
      const rerun = gate();
      const seen = replacing(google, { create: (n) => (n === 2 ? rerun.promise : undefined), bind: (n) => { if (n === 1) throw notFound(); } });
      const published = [];
      yt.on('change', () => published.push(yt.status().error));
      const inFlight = yt.ensureReady('initial').catch((e) => e);
      assert.ok(await until(() => asked === 1), 'the handler is asking about the old key');
      const replaced = yt.createKey();
      await sleep(10);
      if (answer === 'an error') lookup.reject(new Error('network down'));
      else lookup.resolve({ items: [] });
      assert.ok(await until(() => seen.creates === 2), 'the replacement pass is pending');
      assert.equal(yt.error, null, 'the overtaken pass must not publish its error');
      assert.deepEqual(published.filter(Boolean), []);
      rerun.resolve();
      await Promise.all([inFlight, replaced]);
      assert.deepEqual(seen.bound, ['key-of-A', 'key-2'], 'the replacement key must be prepared');
      assert.equal(yt.st.streamId, 'key-2');
      assert.ok(!yt.st.unverified);
      assert.equal(yt.error, null);
    });
  });
}

test('F23: a failed channel lookup on another channel does not keep the old stream key', async () => {
  await signIn({ lookup: lookupDown, owned: false }, async ({ google, yt, login }) => {
    await login();
    assert.equal(google.auth.channelId, '', 'the previous channel id must not stand in for the new login');
    assertHeld(yt);
    assert.equal(yt.enabled(), false);
  });
});

test('F23: a failed channel lookup keeps a key the logged-in channel really has', async () => {
  await signIn({ lookup: lookupDown, owned: true }, async ({ yt, login }) => {
    await login();
    assert.equal(yt.st.streamId, 'key-of-A');
    assert.ok(!yt.st.unverified);
  });
});

test('F23: while ownership cannot be checked the key is held back, not deleted, and checked again later', async () => {
  await signIn({ lookup: lookupDown, owned: new Error('network down'), config: { youtube: {} } }, async ({ yt, world, login, config }) => {
    await login();
    assert.equal(yt.st.streamId, 'key-of-A');
    assert.equal(yt.enabled(), false, 'an unconfirmed key is not used');
    assert.match(yt.error, /확인하지 못했어요/);
    await assert.rejects(yt.setTitle('t'), /확인하지 못했어요/);
    world.owned = true;
    config.youtube.enabled = false; // only the check itself matters here
    await yt.ensureReady('retry');
    assert.ok(!yt.st.unverified);
    assert.equal(yt.st.streamId, 'key-of-A');
  });
});

test('F23: a key saved without a channel id is checked against the logged-in channel', async () => {
  await signIn({ saved: '', lookup: 'chB', owned: false }, async ({ yt, login }) => {
    await login();
    assertHeld(yt);
    assert.equal(yt.enabled(), false);
  });
  await signIn({ saved: '', lookup: 'chA', owned: true }, async ({ yt, login }) => {
    await login();
    assert.equal(yt.st.streamId, 'key-of-A');
    assert.equal(yt.st.channelId, 'chA', 'remembered for next time');
  });
});

test('F23: signing in to the same channel again keeps the key without asking YouTube about it', async () => {
  await signIn({ lookup: 'chA', owned: false }, async ({ yt, world, login }) => {
    await login();
    assert.equal(yt.st.streamId, 'key-of-A');
    assert.ok(!yt.st.unverified);
    assert.equal(world.asked, 0);
  });
});

test('F23: a failed or canceled sign-in and a token refresh leave the key alone', async () => {
  await signIn({ saved: '', lookup: 'chB', owned: false, token: 400 }, async ({ google, yt, login }) => {
    await assert.rejects(login());
    await assert.rejects(login({ error: 'access_denied' }));
    google.auth.tokens.youtube = { refresh_token: 'r' };
    await assert.rejects(google.token('youtube'));
    assert.deepEqual(yt.st, { streamId: 'key-of-A' });
    assert.equal(google.auth.channelId, 'chA');
  });
  await signIn({ saved: '', lookup: 'chB', owned: false }, async ({ google, yt, world }) => {
    google.auth.tokens.youtube = { refresh_token: 'r' };
    await google.token('youtube');
    await sleep(20);
    assert.deepEqual(yt.st, { streamId: 'key-of-A' });
    assert.equal(world.asked, 0);
  });
});

const notFound = () => Object.assign(new Error('Stream not found'), { reason: 'liveStreamNotFound' });
const assertHeld = (yt) => {
  assert.equal(yt.st.streamId, 'key-of-A', 'the key must not be deleted');
  assert.equal(yt.st.unverified, true, 'and not used yet');
};

test('F23: an error from the ownership lookup never deletes the key, whatever it says', async () => {
  await signIn({ lookup: lookupDown, owned: notFound() }, async ({ yt, login }) => {
    await login();
    assertHeld(yt);
  });
});

test('F23: an answer without an items list is not an answer', async () => {
  for (const reply of [{}, { text: '<html>captive portal</html>' }, { items: null }, { items: [{ id: 'someone-else' }] }]) {
    await signIn({ lookup: lookupDown, owned: () => reply }, async ({ yt, login }) => {
      await login();
      assertHeld(yt);
    });
  }
});

test('F23: "stream not found" from another call holds the key until the lookup confirms ownership', async () => {
  for (const [owned, unverified] of [[true, false], [new Error('network down'), true], [false, true]]) {
    await signIn({ lookup: 'chA', owned, config: { youtube: {} } }, async ({ google, yt, world }) => {
      google.auth.tokens.youtube = { refresh_token: 'r' };
      world.bindError = notFound();
      await assert.rejects(yt.ensureReady('test'));
      assert.equal(yt.st.streamId, 'key-of-A', `owned: ${owned}`);
      assert.equal(!!yt.st.unverified, unverified, `owned: ${owned}`);
    });
  }
});

test('F23: a held key is checked again while idle, and the archive is prepared once YouTube answers', async () => {
  await signIn({ lookup: lookupDown, owned: new Error('network down'), config: { youtube: {} } }, async ({ yt, world, login }) => {
    Object.assign(yt, { retryMs: 5, retryMaxMs: 20 });
    await login();
    assert.ok(await until(() => world.asked >= 3, 2000), `no retry (asked ${world.asked} time(s))`);
    assert.equal(world.made, 0);
    world.owned = true;
    assert.ok(await until(() => world.made === 1, 2000), 'no broadcast was prepared after recovery');
    assert.ok(!yt.st.unverified);
    const asked = world.asked;
    await sleep(60);
    assert.equal(world.asked, asked, 'retries stop once it is confirmed');
  });
});

test('F23: an answer to an earlier sign-in cannot approve the key for a later one', async () => {
  const waiting = [];
  const later = () => new Promise((resolve) => waiting.push(resolve));
  await signIn({ lookup: lookupDown, owned: later }, async ({ yt, login }) => {
    await login();
    await login(); // another account, while the first question is still open
    waiting[0]({ items: [{ id: 'key-of-A' }] });
    assert.ok(await until(() => waiting.length === 2, 2000), 'the later sign-in asks for itself');
    assertHeld(yt);
    waiting[1]({ items: [] });
    assert.ok(await until(() => yt.error && /키 다시 만들기/.test(yt.error), 2000));
    assertHeld(yt);
  });
});

// ---------- F25 ----------
const LONG_URL = `https://poker.example.com/${'a'.repeat(300)}/`;
const vote = (now) => ({ now, phase: 'hand', handNo: 1, hands: 10, street: 'flop', actionNo: 1, hasHand: true, button: 'team', toAct: 'team', me: null, board: [], pot: 40, stacks: { team: 180, stan: 180 }, bets: {}, rebuys: {}, sound: { on: false }, vote: { endsAt: now + 15000, total: 0, counts: {}, options: ['check', 'fold'] }, fairness: revealedHand, fairnessLog: [revealedHand] });

test('F25: the overlay layer shows the URL box when the link is too long for a QR code', async () => {
  const { doc, El } = fakeDom();
  const prev = { document: globalThis.document, window: globalThis.window };
  globalThis.document = doc;
  globalThis.window = { setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1, clearTimeout: () => {}, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} };
  try {
    const { mount } = await import('../../public/xylem/poker.layer.js');
    const handlers = {};
    const root = new El();
    const layer = mount(root, { on: (ev, fn) => { handlers[ev] = fn; }, size: { w: 1280, h: 720 }, fit: 'contain', opts: { fx: 'off' }, demo: false, assetUrl: (r) => r });
    handlers.state({ ...vote(Date.now()), vote: null, showQr: true, link: LONG_URL });
    const all = (n) => [n.html || '', ...n.children.map(all)].join('');
    assert.match(all(root), /class="team-link-box"/);
    assert.doesNotMatch(all(root), /class="team-qr-wrap"/);
    layer.unmount();
  } finally { Object.assign(globalThis, prev); }
});

async function withPanel(view, fn) {
  const { doc, El } = fakeDom();
  const prev = { document: globalThis.document, EventSource: globalThis.EventSource, fetch: globalThis.fetch, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval };
  const sources = [], ticks = [];
  globalThis.document = doc;
  globalThis.EventSource = fakeEventSources(sources);
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ ok: true, poker: { view, settings: { showQr: true }, presets: {}, sounds: [], publicUrl: '' } }) });
  globalThis.setInterval = (f) => ticks.push(f);
  globalThis.clearInterval = () => {};
  try {
    const { mount } = await import('../../public/xylem/poker.panel.js');
    const el = new El();
    doc.body.append(el);
    const unmount = mount(el, { esc: (s) => String(s ?? ''), post: async () => ({ ok: true }), toast: () => {}, copy: () => {} });
    await new Promise((r) => setImmediate(r));
    fn({ el, source: sources[0], ticks, $: (id) => el.querySelector(`#${id}`) });
    unmount();
  } finally { Object.assign(globalThis, prev); }
}

test('F25: the panel QR button survives a link that is too long for a QR code', async () => {
  const view = { ...vote(Date.now()), vote: null, teamLink: LONG_URL };
  await withPanel(view, ({ $ }) => {
    assert.doesNotThrow(() => $('pkPanelQrBtn').onclick());
    assert.equal($('pkPanelQrBox').hidden, false);
    assert.match($('pkPanelQrSvg').textContent, /QR/);
    assert.equal($('pkLink').value, LONG_URL);
    assert.match($('pkTable').textContent, /내 카드/, 'the table still renders');
  });
});

test('F25: the panel countdown follows the server clock and ticks without rebuilding the table', async () => {
  const realNow = Date.now;
  let t = 1_000_000;
  Date.now = () => t;
  try {
    const view = vote(t + 10000); // the server clock is 10 s ahead of this device
    await withPanel(view, ({ $, source, ticks }) => {
      source.emit('state', view);
      assert.match($('pkTable').textContent, /15초/);
      assert.equal(ticks.length, 1);
      const writes = $('pkTable').writes;
      const button = $('pkFairnessToggle');
      t += 1000;
      ticks[0]();
      assert.equal($('pkTable').writes, writes, 'no full-table rebuild on the clock tick');
      assert.equal($('pkFairnessToggle'), button, 'the button under the finger is the same element');
      assert.equal($('pkVoteLeft').textContent, '14초');
    });
  } finally { Date.now = realNow; }
});
