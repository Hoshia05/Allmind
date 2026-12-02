import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Channel } from '../../modules/xylem/pack.js';
import { ChristmasTree } from '../../modules/xylem/christmas-tree.js';

function fixture(at = '2026-12-08T12:00:00+09:00', store = new Map()) {
  const obs = new EventEmitter();
  obs.connected = true;
  obs.call = async (type) => ({
    GetCurrentProgramScene: { currentProgramSceneName: 'Main' },
    GetSceneList: { scenes: [{ sceneName: 'Main' }, { sceneName: 'BRB' }] },
    GetStreamStatus: { outputActive: true },
  })[type];
  let now = Date.parse(at);
  const tree = new ChristmasTree({
    obs, now: () => now, channel: (snapshot) => new Channel(snapshot),
    load: (key, fallback) => store.get(key) ?? fallback,
    save: (key, state) => store.set(key, structuredClone(state)),
  });
  const events = [];
  tree.ch.subscribe((type, value) => events.push([type, value]));
  return { tree, obs, store, events, datetime: (value) => { now = Date.parse(value); }, advance: (ms) => { now += ms; } };
}
const enable = (tree) => tree.setSettings({ enabled: true, accepting: true, sceneNames: ['Main'] });
const chat = (uid, text, nick = '시청자', extra = {}) => ({ kind: 'chat', uid, nick, text, ...extra });
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('contributions use Chzzk identity, quotas and cooldown across renames, removal and restart', async () => {
  const f = fixture();
  await settle();
  enable(f.tree);
  f.tree.handleChat([chat('', '!장식 공'), chat('a', '!장식 별'), chat('a', '!장식 공', '처음 이름', { key: '1' })]);
  f.tree.handleChat([chat('a', '!장식 종', '바꾼 이름')]);
  assert.equal((await f.tree.view()).ornaments.length, 1);
  f.advance(60_000);
  f.tree.handleChat([chat('a', '!장식 공', '처음 이름', { key: '1' }), chat('a', '!장식 종', '바꾼 이름')]);
  f.advance(60_000);
  f.tree.handleChat([chat('a', '!장식 선물')]);
  const ornaments = (await f.tree.view()).ornaments;
  assert.deepEqual(ornaments.map((o) => [o.icon, o.slot]), [['공', 0], ['종', 1], ['선물', 2]]);
  f.tree.moderate(ornaments[0].id, 'remove');
  const restarted = fixture('2026-12-08T12:10:00+09:00', f.store);
  await settle();
  restarted.tree.handleChat([chat('a', '!장식 리본'), chat('b', '!장식 리본')]);
  assert.deepEqual((await restarted.tree.view()).ornaments.map((o) => o.slot), [1, 2, 0]);
  assert.deepEqual(restarted.tree.ch.snapshot(), [['state', restarted.tree.snapshot()]]);
});

test('captions stay private until explicitly cued, and moderation blocks unsafe text and viewers', async () => {
  const f = fixture();
  await settle();
  enable(f.tree);
  f.tree.setSettings({ blockedWords: [' 금지어 '] });
  f.tree.handleChat([
    chat('uid-a', '!장식 눈송이 <b>메리</b>', '<img onerror=x>'),
    chat('uid-b', '!장식 사탕 Go to https://example.com', '금지어'),
    chat('uid-c', '!장식 리본 ' + '🎁'.repeat(45), '닉'.repeat(25)),
  ]);
  const [a, b, c] = (await f.tree.view()).ornaments;
  assert.equal(a.captionState, 'pending');
  assert.equal(a.caption, '<b>메리</b>');
  assert.equal(b.captionState, 'rejected');
  assert.equal(b.caption, '');
  assert.equal(b.nick, '시청자');
  assert.equal([...c.caption].length, 40);
  assert.equal([...c.nick].length, 20);
  const publicState = JSON.stringify(f.tree.snapshot());
  for (const secret of ['uid-a', '<b>', 'caption', '<img']) assert.ok(!publicState.includes(secret));
  assert.throws(() => f.tree.cueCaption(a.id), /승인/);
  f.tree.moderate(a.id, 'approve');
  assert.equal(f.events.filter(([event]) => event === 'caption').length, 0);
  f.tree.cueCaption(a.id);
  assert.deepEqual(f.events.at(-1), ['caption', { id: a.id, nick: '<img onerror=x>', text: '<b>메리</b>' }]);
  f.tree.moderate(a.id, 'block');
  assert.equal(f.tree.snapshot().ornaments.some((o) => o.id === a.id), false);
  f.advance(600_000);
  f.tree.handleChat([chat('uid-a', '!장식 종')]);
  assert.equal((await f.tree.view()).ornaments.length, 3);
});

test('scene resolution, live gates, and donation twinkles are event-driven', async () => {
  const f = fixture();
  await settle();
  enable(f.tree);
  f.obs.emit('CurrentProgramSceneChanged', { sceneName: 'BRB' });
  assert.deepEqual(f.tree.snapshot(), { visible: false, star: false, ornaments: [] });
  f.tree.handleChat([chat('a', '!장식 공')]); // collecting and showing are separate
  assert.equal((await f.tree.view()).ornaments.length, 1);
  f.tree.handleChat([{ kind: 'donation', amount: 50 }]);
  assert.equal(f.events.filter(([event]) => event === 'twinkle').length, 0);
  f.obs.emit('SceneNameChanged', { oldSceneName: 'Main', sceneName: '채팅화면' });
  f.obs.emit('CurrentProgramSceneChanged', { sceneName: '채팅화면' });
  const snapshot = f.tree.snapshot();
  assert.equal(snapshot.visible, true);
  f.tree.handleChat([{ kind: 'donation', text: '!장식 공', amount: 100 }]);
  f.tree.handleChat([{ kind: 'donation', amount: 999999 }]);
  f.advance(3000);
  f.tree.handleChat([{ kind: 'donation', amount: 999999 }, { kind: 'subscription' }]);
  assert.deepEqual(f.events.filter(([event]) => event === 'twinkle'), [['twinkle', {}], ['twinkle', {}]]);
  assert.deepEqual(f.tree.snapshot(), snapshot);
  f.tree.setStreaming(false);
  f.tree.handleChat([chat('b', '!장식 종')]);
  assert.equal((await f.tree.view()).ornaments.length, 1);
  f.obs.emit('disconnected');
  assert.equal(f.tree.snapshot().visible, false);
});

test('the manual star uses the exact December 24 KST window and persists without replaying its cue', async () => {
  const f = fixture('2026-12-23T23:59:59+09:00');
  await settle();
  enable(f.tree);
  assert.throws(() => f.tree.placeStar(), /12월 24일/);
  f.advance(1000);
  f.tree.setStreaming(false);
  assert.throws(() => f.tree.placeStar(), /방송/);
  f.tree.setStreaming(true);
  f.tree.placeStar();
  f.tree.placeStar();
  assert.equal(f.tree.snapshot().star, true);
  assert.deepEqual(f.events.filter(([event]) => event === 'star'), [['star', {}]]);
  const restarted = fixture('2026-12-25T00:00:00+09:00', f.store);
  await settle();
  assert.equal(restarted.tree.ch.snapshot()[0][1].star, true);
  assert.equal(restarted.events.filter(([event]) => event === 'star').length, 0);
  assert.throws(() => restarted.tree.reset(false), /확인/);
  restarted.tree.reset(true);
  assert.equal(restarted.tree.snapshot().star, false);
  assert.throws(() => restarted.tree.placeStar(), /12월 24일/);
  restarted.datetime('2027-01-01T00:00:00+09:00');
  restarted.tree.handleChat([chat('a', '!장식 공')]);
  assert.equal((await restarted.tree.view()).ornaments.length, 0);
});

test('the scene catalog is reused across panel reads and follows OBS events', async () => {
  const f = fixture();
  await settle();
  let requests = 0;
  const call = f.obs.call;
  f.obs.call = (type) => { requests++; return call(type); };
  assert.deepEqual((await f.tree.view()).scenes, ['Main', 'BRB']);
  assert.deepEqual((await f.tree.view()).scenes, ['Main', 'BRB']);
  assert.equal(requests, 0);
  f.obs.emit('SceneNameChanged', { oldSceneName: 'Main', sceneName: 'Renamed' });
  assert.deepEqual((await f.tree.view()).scenes, ['Renamed', 'BRB']);
  assert.equal(requests, 0);
  f.obs.emit('SceneListChanged', { scenes: [{ sceneName: 'Renamed' }, { sceneName: 'New' }] });
  assert.deepEqual((await f.tree.view()).scenes, ['Renamed', 'New']);
  assert.equal(requests, 0);
});

test('a stale scene or live query cannot override newer OBS events', async () => {
  const f = fixture();
  f.obs.emit('CurrentProgramSceneChanged', { sceneName: 'BRB' });
  f.tree.setStreaming(false);
  await settle();
  assert.equal((await f.tree.view()).scene, 'BRB');
  assert.equal((await f.tree.view()).live, false);
});
