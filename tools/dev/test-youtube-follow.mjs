// YouTube archive guard: which live broadcast check() follows (2026-12-19 false "아직 시작되지 않았어요").
// Runs src/youtube.js in-process against the fake YouTube in tools/mock-obs.js (own ports; no browser, no ffmpeg).
//   node --test tools/dev/test-youtube-follow.mjs
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-yt-'));
process.env.ALLMIND_DATA = DATA;
const { YouTubeGuard } = await import('../../src/youtube.js');
const MOCK = path.join(path.dirname(fileURLToPath(import.meta.url)), '../mock-obs.js');

// one mock where OBS feeds Allmind's key, one where it feeds YouTube's default key (MOCK_YT_OTHERKEY)
const procs = [];
async function startMock(port, env = {}) {
  const p = spawn(process.execPath, [MOCK], {
    env: { ...process.env, MOCK_OBS_PORT: String(port), MOCK_CDP_PORT: String(port + 1), MOCK_CHZZK_PORT: String(port + 2), MOCK_NO_DEBUG: '1', MOCK_YT_NOSTART: '1', MOCK_REC_DIR: path.join(DATA, 'rec'), MOCK_DRIVE_DIR: path.join(DATA, 'drive'), ...env },
    stdio: 'ignore',
  });
  procs.push(p);
  const base = `http://127.0.0.1:${port + 2}/g`;
  for (let i = 0; ; i++) {
    try { await fetch(`${base}/_yt`, { headers: { authorization: 'Bearer gat1' } }); return base; }
    catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 100)); }
  }
}
let OURS, OTHER;
before(async () => { OURS = await startMock(24455); OTHER = await startMock(24465, { MOCK_YT_OTHERKEY: '1' }); });
after(() => { for (const p of procs) p.kill(); });

const log = console.log;
beforeEach(() => { console.log = () => {}; });
after(() => { console.log = log; });

function google(base) {
  return Object.assign(new EventEmitter(), {
    auth: { channelId: 'UCmock' },
    has: () => true,
    async api(method, p, { query, body } = {}) {
      const res = await fetch(`${base}${p}${query ? `?${new URLSearchParams(query)}` : ''}`, {
        method, headers: { authorization: 'Bearer gat1', 'content-type': 'application/json' }, body: body && JSON.stringify(body),
      });
      const text = await res.text();
      const j = text ? JSON.parse(text) : {};
      if (!res.ok) throw new Error(j.error?.message || `HTTP ${res.status}`);
      return j;
    },
  });
}

// a logged-in guard with its own key and standby broadcast, on air long enough for "not live yet" to count
async function onAir(base, privacy = 'private') {
  const g = google(base);
  const all = await g.api('GET', '/_yt');
  for (const b of all.broadcasts) await g.api('POST', '/_yt/set', { body: { id: b.id, status: { lifeCycleStatus: 'complete' } } });
  fs.rmSync(path.join(DATA, 'youtube.json'), { force: true });
  const yt = new YouTubeGuard(g, { youtube: { privacy } }, { getTitle: () => '테스트' });
  await yt.createKey();
  const toasts = [];
  yt.on('toast', (t) => toasts.push(t.text));
  yt.streaming = true;
  yt.liveSince = 0;
  return { g, yt, toasts, key: yt.st.streamId, standby: yt.st.broadcastId };
}

// a broadcast somebody else made (Studio, "Stream now"): not in st.made
async function foreign(g, streamId, { privacy = 'public', life = 'live' } = {}) {
  const b = await g.api('POST', '/youtube/v3/liveBroadcasts', { body: { snippet: { title: '스튜디오에서 만든 방송', description: '직접 씀' }, status: { privacyStatus: privacy }, contentDetails: { enableAutoStop: false } } });
  await g.api('POST', '/youtube/v3/liveBroadcasts/bind', { query: { id: b.id, streamId } });
  await g.api('POST', '/_yt/set', { body: { id: b.id, status: { lifeCycleStatus: life } } });
  return b.id;
}
const newKey = async (g) => (await g.api('POST', '/youtube/v3/liveStreams', { body: { snippet: { title: '다른 키' }, cdn: {} } })).id;
const find = async (g, id) => (await g.api('GET', '/_yt')).broadcasts.find((b) => b.id === id);

test('a live broadcast on our key that Allmind did not make is the archive: followed, no alert, lowered to private', async () => {
  const { g, yt, toasts, key } = await onAir(OURS);
  const id = await foreign(g, key);
  await yt.check();
  assert.equal(yt.alert, null);
  assert.equal(yt.st.broadcastId, id);
  assert.equal(yt.b.life, 'live');
  assert.equal((await find(g, id)).status.privacyStatus, 'private');
  assert.equal(toasts.length, 1);
  assert.ok(!yt.st.made.includes(id), 'following does not make it ours');
});

test('a followed broadcast is never made more public', async () => {
  const { g, yt, toasts, key } = await onAir(OURS, 'public');
  const id = await foreign(g, key, { privacy: 'private' });
  await yt.check();
  assert.equal(yt.st.broadcastId, id);
  assert.equal((await find(g, id)).status.privacyStatus, 'private');
  assert.deepEqual(toasts, []);
});

test('after the stream a followed broadcast is ended, kept, and a new standby is made', async () => {
  const { g, yt, key } = await onAir(OURS);
  const id = await foreign(g, key);
  await yt.check();
  yt.streaming = false;
  await yt._afterStream();
  const old = await find(g, id);
  assert.equal(old?.status.lifeCycleStatus, 'complete');
  assert.equal(old.snippet.title, '스튜디오에서 만든 방송');
  assert.notEqual(yt.st.broadcastId, id);
  assert.equal((await find(g, yt.st.broadcastId)).status.lifeCycleStatus, 'ready');
});

test('any live broadcast on our key wins over our own one on another key', async () => {
  const { g, yt, key, standby } = await onAir(OURS);
  // Allmind's own broadcast (listed first) is live on another key; somebody else's is live on ours
  await g.api('POST', '/_yt/set', { body: { id: standby, status: { lifeCycleStatus: 'live' }, contentDetails: { boundStreamId: await newKey(g) } } });
  const id = await foreign(g, key);
  yt.st.broadcastId = await foreign(g, key, { life: 'ready' }); // what Allmind was watching: not live
  await yt.check();
  assert.equal(yt.st.broadcastId, id);
  assert.equal(yt.st.streamId, key);
  assert.equal(yt.alert, null);
});

test('a broadcast Allmind did not make on another key: "다른 스트림 키" warning with adopt, not followed', async () => {
  const { g, yt, standby } = await onAir(OTHER);
  await g.api('POST', '/_yt/set', { body: { id: 'bcdefault', status: { lifeCycleStatus: 'live' } } });
  await yt.check();
  assert.equal(yt.alert.level, 'warn');
  assert.match(yt.alert.text, /다른 스트림 키/);
  assert.equal(yt.alert.adopt, true);
  assert.equal(yt.st.broadcastId, standby);
});

test('nothing live anywhere still alerts', async () => {
  const fed = await onAir(OURS);
  await fed.yt.check();
  assert.equal(fed.yt.alert.level, 'bad');
  assert.match(fed.yt.alert.text, /아직 시작되지 않았어요/);
  const idle = await onAir(OTHER);
  await idle.yt.check();
  assert.equal(idle.yt.alert.level, 'bad');
  assert.match(idle.yt.alert.text, /영상이 들어가지 않고/);
});

// follows a foreign live broadcast with _tidy()'s list of upcoming broadcasts held back until release().
// release() resolves once the cleanup has read the list (only then, so it sees what exists by now) and finished.
async function followWithHeldTidy() {
  const air = await onAir(OURS);
  const { g, yt, key } = air;
  const id = await foreign(g, key);
  const api = g.api.bind(g);
  let open;
  const gate = new Promise((r) => { open = r; });
  g.api = async (method, p, opts) => {
    if (method === 'GET' && opts?.query?.broadcastStatus === 'upcoming') await gate;
    return api(method, p, opts);
  };
  const tidy = yt._tidy.bind(yt);
  let done;
  yt._tidy = (keepId) => (done = tidy(keepId));
  await yt.check();
  assert.equal(yt.st.broadcastId, id);
  assert.ok(done, 'the cleanup is waiting for its list');
  return { ...air, id, release: () => { open(); return done; } };
}

test('a cleanup that reads its list after 파트 나누기 prepared the next part keeps that part', async () => {
  const { g, yt, standby, release } = await followWithHeldTidy();
  const h = await yt.prepareNext('2부');
  await release();
  assert.ok(await find(g, h.to), 'the prepared next part was deleted');
  assert.equal(await find(g, standby), undefined, 'the unused old standby is still deleted');
  assert.equal((await yt.cut(h)).live, true);
  assert.equal(yt.st.broadcastId, h.to);
  assert.equal((await find(g, h.to)).status.lifeCycleStatus, 'live');
});

test('a cleanup that reads its list while cut() is switching to the new part keeps it', async () => {
  const { g, yt, standby, release } = await followWithHeldTidy();
  const h = await yt.prepareNext('2부');
  const api = g.api;
  let released = false;
  g.api = async (method, p, opts) => {
    // cut() has switched to the new part, which is not live yet (still in the upcoming list)
    if (!released && p.endsWith('/transition') && opts.query.broadcastStatus === 'live') {
      released = true;
      assert.equal(yt.st.broadcastId, h.to);
      await release();
    }
    return api(method, p, opts);
  };
  const r = await yt.cut(h);
  assert.ok(released);
  assert.ok(await find(g, h.to), 'the new part was deleted');
  assert.equal(await find(g, standby), undefined);
  assert.equal(r.live, true);
});

// makes the next matching API call fail, once
function failOnce(g, match, message) {
  const api = g.api;
  let failed = false;
  g.api = async (method, p, opts) => {
    if (!failed && match(method, p, opts)) { failed = true; throw new Error(message); }
    return api(method, p, opts);
  };
}
const isBind = (method, p) => method === 'POST' && p.endsWith('/liveBroadcasts/bind');
// ids of the broadcasts created from here on
function created(g) {
  const api = g.api;
  const ids = [];
  g.api = async (method, p, opts) => {
    const r = await api(method, p, opts);
    if (method === 'POST' && p === '/youtube/v3/liveBroadcasts') ids.push(r.id);
    return r;
  };
  return ids;
}
// the stream ends; resolves with the broadcast that waits for the next one, once the cleanup is done
async function endStream(g, yt) {
  const tidy = yt._tidy.bind(yt);
  let done;
  yt._tidy = (keepId) => (done = tidy(keepId));
  yt.streaming = false;
  await yt._afterStream();
  await done;
  return find(g, yt.st.broadcastId);
}

test('파트 나누기 that fails after making the next part removes that part', async () => {
  const { g, yt, release } = await followWithHeldTidy();
  const made = created(g);
  failOnce(g, isBind, 'bind failed');
  await assert.rejects(yt.prepareNext('2부'), /bind failed/);
  const [part] = made;
  assert.equal(yt.nextPart, null);
  assert.equal(await find(g, part), undefined, 'the made part is still there');
  assert.ok(!yt.st.made.includes(part));
  await release();
});

test('a failed part that cannot be deleted is still not the next standby', async () => {
  const { g, yt, release } = await followWithHeldTidy();
  const made = created(g);
  failOnce(g, isBind, 'bind failed');
  failOnce(g, (method, p, opts) => method === 'DELETE' && opts.query.id === made[0], 'delete failed');
  await assert.rejects(yt.prepareNext('2부'), /bind failed/);
  const [part] = made;
  await release();
  const next = await endStream(g, yt);
  assert.notEqual(next.id, part, 'the failed part became the standby');
  assert.equal(next.contentDetails.enableAutoStart, true);
});

test('a part left over because cut() could not end the old one is not reused but deleted', async () => {
  const { g, yt, standby } = await onAir(OURS);
  await g.api('POST', '/_yt/set', { body: { id: standby, status: { lifeCycleStatus: 'live' } } });
  const h = await yt.prepareNext('2부');
  failOnce(g, (method, p, opts) => p.endsWith('/transition') && opts.query.broadcastStatus === 'complete', 'complete failed');
  await assert.rejects(yt.cut(h), /complete failed/);
  const next = await endStream(g, yt);
  assert.equal(next.contentDetails.enableAutoStart, true, 'the leftover part became the standby');
  assert.notEqual(next.id, h.to);
  assert.equal(await find(g, h.to), undefined, 'the leftover part is still there');
});
