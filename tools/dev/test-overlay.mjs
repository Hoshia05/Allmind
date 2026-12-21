// Unit tests for the unified Xylem overlay (docs/plans/unified-overlay.md §10.2) — no mock server needed:
//   node --test tools/dev/test-overlay.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { setHost } from '../../modules/xylem/host.js';
import { Channel } from '../../modules/xylem/pack.js';
import { ScreenPets } from '../../modules/xylem/pets.js';
import { Dogfight, cleanMode } from '../../modules/xylem/dogfight.js';
import { cleanLayer, cleanLayout, reconcileLayout, defaultLayoutFromManifest, OverlayHub } from '../../modules/xylem/overlay.js';

const L = (type, extra = {}) => ({
  type, name: type, script: `${type}.layer.js`, topic: type, defaultRect: { x: 0, y: 0, w: 1920, h: 1080, z: 10 }, defaultVisible: true,
  minSize: { w: 100, h: 100 }, fit: 'contain', multi: false, ...extra,
});
const MANIFEST = {
  version: '1.7.0',
  overlayLayoutVersion: 2,
  modules: [
    { id: 'roulette', name: '치즈 룰렛', layers: [L('roulette', { name: '치즈 룰렛', defaultRect: { x: 560, y: 90, w: 800, h: 900, z: 50 }, fit: 'native' })] },
    { id: 'pets', name: '화면 펫', layers: [L('pets', { name: '화면 펫', defaultVisible: false, defaultRect: { x: 0, y: 0, w: 1920, h: 1080, z: 10 } })] },
    { id: 'dogfight', name: '공중전', layers: [L('dogfight', { defaultVisible: false, defaultRect: { x: 0, y: 0, w: 1920, h: 1080, z: 20 } })] },
    { id: 'vts', name: 'VTube Studio' },
  ],
};

// ---------- cleanLayer / cleanLayout ----------
test('cleanLayer clamps every number and fixes bad enums', () => {
  const def = L('roulette', { minSize: { w: 240, h: 270 } });
  const c = cleanLayer({ id: 'roulette', type: 'roulette', x: 99999, y: -99999, w: 5, h: 99999, z: 5000, opacity: 7, visible: 1, locked: 'x', fit: 'weird', label: '  ' + 'ㄱ'.repeat(50) }, def);
  assert.equal(c.x, 1920); assert.equal(c.y, -1080);
  assert.equal(c.w, 240); assert.equal(c.h, 1080);
  assert.equal(c.z, 999); assert.equal(c.opacity, 1);
  assert.equal(c.visible, true); assert.equal(c.locked, true);
  assert.equal(c.fit, def.fit);
  assert.equal(c.label.length, 32);
  assert.equal(cleanLayer({ id: 'a', type: 'roulette', opacity: 0.456, x: 10.6 }, def).opacity, 0.46);
  assert.equal(cleanLayer({ id: 'a', type: 'roulette', opacity: 'no' }, def).opacity, 1);
  assert.equal(cleanLayer({ id: 'a', type: 'roulette', x: 10.6 }, def).x, 11);
});

test('cleanLayer retains layout values on null or blank numbers while accepting explicit zero', () => {
  const def = MANIFEST.modules[0].layers[0];
  const previous = cleanLayer({ id: 'roulette', type: 'roulette', x: 560, y: 90, w: 800, h: 900, z: 50 }, def);
  const next = cleanLayer({ id: 'roulette', type: 'roulette', x: null, y: '', w: null, h: ' ', z: 0 }, def, previous);
  assert.deepEqual([next.x, next.y, next.w, next.h, next.z], [560, 90, 800, 900, 0]);
});

test('cleanLayer rejects bad ids and keeps oversized opts out', () => {
  assert.throws(() => cleanLayer({ id: '../x', type: 'a' }, null), /ID/);
  assert.throws(() => cleanLayer({ id: '', type: 'a' }, null));
  const c = cleanLayer({ id: 'a', type: 'a', opts: { big: 'x'.repeat(5000) } }, null, { id: 'a', type: 'a', opts: { ok: 1 } });
  assert.deepEqual(c.opts, { ok: 1 });
  assert.deepEqual(cleanLayer({ id: 'a', type: 'a', opts: [1, 2] }, null).opts, {});
});

test('cleanLayer without a manifest definition keeps unknown types, with the global 64 px floor', () => {
  const c = cleanLayer({ id: 'future', type: 'future', w: 10, h: 10, x: 5 }, null);
  assert.equal(c.type, 'future'); assert.equal(c.w, 64); assert.equal(c.h, 64);
});

test('defaultLayoutFromManifest follows the manifest order, rects and default visibility', () => {
  const d = defaultLayoutFromManifest(MANIFEST);
  assert.equal(d.schemaVersion, 2);
  assert.deepEqual(d.canvas, { w: 1920, h: 1080 });
  assert.equal(d.mode, 'global'); assert.equal(d.activeProfile, 'default'); assert.deepEqual(d.sceneMap, {});
  const layers = d.profiles.default.layers;
  assert.deepEqual(layers.map((l) => l.id), ['roulette', 'pets', 'dogfight']); // vts has no layers
  assert.equal(layers[0].visible, true); assert.equal(layers[1].visible, false);
  assert.equal(layers[0].x, 560); assert.equal(layers[0].z, 50);
  assert.equal(layers[0].label, '치즈 룰렛');
});

test('cleanLayout keeps unknown layer types and v2 fields, and fills a broken file with defaults', () => {
  const d = defaultLayoutFromManifest(MANIFEST);
  d.profiles.default.layers.push({ id: 'future', type: 'future', x: 5, y: 5, w: 300, h: 300, z: 3, visible: true });
  d.mode = 'per-scene'; d.sceneMap = { Main: 'gaming' };
  d.profiles.gaming = { name: '게임', layers: [{ id: 'pets', type: 'pets', x: 1, y: 2, w: 300, h: 300, z: 1, visible: true }] };
  const c = cleanLayout(d, MANIFEST);
  assert.ok(c.profiles.default.layers.some((l) => l.id === 'future'));
  assert.equal(c.mode, 'per-scene'); assert.deepEqual(c.sceneMap, { Main: 'gaming' });
  assert.equal(c.profiles.gaming.layers[0].x, 1);
  const broken = cleanLayout({ profiles: 'nope' }, MANIFEST);
  assert.deepEqual(broken.profiles.default.layers.map((l) => l.id), ['roulette', 'pets', 'dogfight']);
  assert.deepEqual(cleanLayout(null, MANIFEST), defaultLayoutFromManifest(MANIFEST));
});

test('cleanLayout drops duplicate ids and bad layers instead of failing', () => {
  const d = defaultLayoutFromManifest(MANIFEST);
  d.profiles.default.layers.push({ id: 'roulette', type: 'roulette', x: 1 }, { id: '', type: 'x' }, 'junk');
  const ids = cleanLayout(d, MANIFEST).profiles.default.layers.map((l) => l.id);
  assert.equal(ids.filter((i) => i === 'roulette').length, 1);
});

test('reconcileLayout appends a newly shipped layer and never touches the user\'s coordinates', () => {
  const d = defaultLayoutFromManifest(MANIFEST);
  d.profiles.default.layers.find((l) => l.id === 'roulette').x = 7;
  const next = { ...MANIFEST, modules: [...MANIFEST.modules, { id: 'new', name: '새 기능', layers: [L('newthing', { defaultRect: { x: 1, y: 2, w: 300, h: 200, z: 70 }, defaultVisible: false })] }] };
  const r = reconcileLayout(d, next);
  assert.equal(r.profiles.default.layers.find((l) => l.id === 'roulette').x, 7);
  const added = r.profiles.default.layers.find((l) => l.id === 'newthing');
  assert.deepEqual([added.x, added.y, added.w, added.h, added.z, added.visible], [1, 2, 300, 200, 70, false]);
  assert.equal(reconcileLayout(r, next).profiles.default.layers.length, r.profiles.default.layers.length);
});

// ---------- Channel ----------
test('Channel: subscribers are counted, taps are not, legacySize is the HTTP clients only', () => {
  const ch = new Channel(() => [['hello', { pack: '1' }], ['x', 1]]);
  const got = [];
  const off = ch.subscribe((ev, d) => got.push([ev, d]));
  const offTap = ch.subscribe((ev) => got.push(['tap', ev]), { count: false });
  assert.equal(ch.size, 1); assert.equal(ch.legacySize, 0);
  ch.send('a', 1);
  assert.deepEqual(got, [['a', 1], ['tap', 'a']]);
  assert.deepEqual(ch.snapshot(), [['hello', { pack: '1' }], ['x', 1]]);
  off(); assert.equal(ch.size, 0);
  offTap(); ch.send('b', 2); assert.equal(got.length, 2);
  const res = { writeHead() {}, write() {} };
  ch.attach(new EventEmitter(), res);
  assert.equal(ch.legacySize, 1); assert.equal(ch.size, 1);
});

test('Channel: a throwing subscriber does not break the others', () => {
  const ch = new Channel(() => []);
  const got = [];
  ch.subscribe(() => { throw new Error('boom'); });
  ch.subscribe((ev) => got.push(ev));
  ch.send('a', 1);
  assert.deepEqual(got, ['a']);
});

// ---------- OverlayHub ----------
function sseClient(hub, query = '') {
  const req = new EventEmitter();
  const chunks = [];
  const res = { writeHead(code) { this.code = code; }, write(s) { chunks.push(String(s)); return true; }, end() {} };
  hub.attach(req, res, new URL(`http://x/api/xylem/overlay/events${query}`));
  const events = () => chunks.join('').split('\n\n').filter((b) => b.startsWith('event:')).map((b) => {
    const [e, d] = b.split('\n');
    return { event: e.slice(7), data: JSON.parse(d.slice(6)) };
  });
  return { req, res, chunks, events, topics: () => events().filter((e) => e.event === 'topic'), close: () => req.emit('close') };
}

function setup({ pets = false } = {}) {
  const store = {};
  setHost({ state: { load: (k, d) => (k in store ? store[k] : d), save: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); } }, assets: { read: () => null }, services: { tts: null }, dataDir: '.' });
  const chat = Object.assign(new EventEmitter(), { chatState: 'connected' });
  const channels = new Set();
  const pack = {
    manifest: () => MANIFEST, version: () => MANIFEST.version,
    channels,
    channel(getHello = () => []) { const ch = new Channel(() => [['hello', { pack: MANIFEST.version }], ...getHello()]); channels.add(ch); return ch; },
    file: (n) => (n === 'pet-wisp.png' ? Buffer.from('PNG') : null),
  };
  const petsObj = new ScreenPets(chat, pack);
  const dogfight = new Dogfight(chat, pack);
  const roulette = { ch: pack.channel(() => [['config', { r: 1 }], ['queue', []]]) };
  const hub = new OverlayHub(pack, { load: (k, d) => (k in store ? store[k] : d), save: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); }, saveDelay: 0 });
  hub.registerTopic('pets', petsObj.ch);
  hub.registerTopic('dogfight', dogfight.ch);
  hub.registerTopic('roulette', roulette.ch);
  const say = (text) => chat.emit('live-chat', [{ kind: 'chat', uid: 'u1', nick: '시청자', text, role: '' }]);
  return { hub, store, chat, pets: petsObj, dogfight, roulette, say, pack, channels };
}

test('hello → layout → snapshots only for visible layers', () => {
  const { hub, roulette } = setup();
  const c = sseClient(hub);
  const ev = c.events();
  assert.deepEqual(ev.map((e) => e.event).slice(0, 2), ['hello', 'layout']);
  assert.equal(ev[0].data.pack, '1.7.0'); assert.equal(ev[0].data.schemaVersion, 2);
  assert.deepEqual(ev[0].data.canvas, { w: 1920, h: 1080 });
  assert.equal(ev[1].data.profile, 'default');
  assert.ok(ev[1].data.layers.some((l) => l.id === 'pets' && l.visible === false));
  const t = c.topics();
  assert.ok(t.length > 0 && t.every((e) => e.data.topic === 'roulette'), 'only roulette is visible by default');
  assert.deepEqual(t.map((e) => e.data.event), ['config', 'queue']); // pack "hello" of the channel is not forwarded
  assert.equal(roulette.ch.size, 1);
  c.close();
});

test('hidden layers: pets and dogfight channels stay at size 0 and chat is not relayed', () => {
  const { hub, pets, dogfight, say } = setup();
  const c = sseClient(hub);
  assert.equal(pets.ch.size, 0); assert.equal(dogfight.ch.size, 0);
  say('안녕'); say('!출격');
  assert.equal(c.topics().filter((e) => e.data.topic === 'pets' || e.data.topic === 'dogfight').length, 0);
  c.close();
});

test('toggling pets visible attaches, hydrates and relays; hiding detaches again', () => {
  const { hub, pets, say } = setup();
  const c = sseClient(hub);
  hub.patchLayer('pets', { visible: true });
  assert.equal(pets.ch.size, 1);
  const names = c.topics().filter((e) => e.data.topic === 'pets').map((e) => e.data.event);
  assert.deepEqual(names, ['settings', 'sprites', 'choices']);
  const lastLayout = c.events().filter((e) => e.event === 'layout').at(-1);
  assert.equal(lastLayout.data.layers.find((l) => l.id === 'pets').visible, true);
  // layout is sent before the snapshot so the layer is mounted when its state arrives
  const order = c.events().map((e) => (e.event === 'topic' ? `t:${e.data.topic}` : e.event));
  assert.ok(order.lastIndexOf('layout') < order.indexOf('t:pets'));
  say('!점프');
  assert.ok(c.topics().some((e) => e.data.topic === 'pets' && e.data.event === 'chat'));
  hub.patchLayer('pets', { visible: false });
  assert.equal(pets.ch.size, 0);
  const before = c.chunks.length;
  say('또 안녕');
  assert.equal(c.chunks.length, before);
  c.close();
});

test('a ?preview=1 client never counts, but still gets the snapshot and live events of visible layers', () => {
  const { hub, pets, roulette, say } = setup();
  const p = sseClient(hub, '?preview=1');
  assert.equal(roulette.ch.size, 0, 'preview alone does not open the gates');
  assert.ok(p.topics().some((e) => e.data.topic === 'roulette'), 'preview still hydrates');
  hub.patchLayer('pets', { visible: true });
  assert.equal(pets.ch.size, 0);
  say('!점프');
  assert.equal(p.topics().filter((e) => e.data.topic === 'pets' && e.data.event === 'chat').length, 0, 'nobody relays when only a preview is open');
  roulette.ch.send('queue', [1]);
  assert.ok(p.topics().some((e) => e.data.topic === 'roulette' && e.data.event === 'queue' && e.data.data[0] === 1));
  const live = sseClient(hub);
  assert.equal(pets.ch.size, 1);
  say('!점프');
  assert.ok(p.topics().some((e) => e.data.topic === 'pets' && e.data.event === 'chat'), 'preview sees live events when a live overlay exists');
  assert.equal(hub.status().unified, 1);
  assert.deepEqual(hub.connections(), { unified: 1, preview: 1, legacy: 0 });
  live.close(); p.close();
});

test('?only limits the topics a client gets and wants', () => {
  const { hub, pets, roulette } = setup();
  hub.patchLayer('pets', { visible: true });
  const c = sseClient(hub, '?only=pets');
  assert.equal(roulette.ch.size, 0); assert.equal(pets.ch.size, 1);
  assert.ok(c.topics().every((e) => e.data.topic === 'pets'));
  c.close();
});

test('disconnecting every overlay releases every topic subscription', () => {
  const { hub, pets, roulette, dogfight } = setup();
  hub.patchLayer('pets', { visible: true }); hub.patchLayer('dogfight', { visible: true });
  const a = sseClient(hub), b = sseClient(hub);
  assert.equal(pets.ch.size, 1); assert.equal(dogfight.ch.size, 1); assert.equal(roulette.ch.size, 1); // one hub subscription however many clients
  a.close(); assert.equal(pets.ch.size, 1);
  b.close();
  assert.equal(pets.ch.size, 0); assert.equal(dogfight.ch.size, 0); assert.equal(roulette.ch.size, 0);
  assert.equal(hub.status().unified, 0);
});

test('a legacy source plus a unified layer for the same feature raises a warning', () => {
  const { hub, roulette } = setup();
  const c = sseClient(hub);
  assert.deepEqual(hub.status().legacyWarnings, []);
  roulette.ch.attach(new EventEmitter(), { writeHead() {}, write() {} }); // an old /roulette OBS source
  const w = hub.status().legacyWarnings;
  assert.equal(w.length, 1); assert.equal(w[0].topic, 'roulette'); assert.equal(w[0].name, '치즈 룰렛');
  assert.equal(hub.connections().legacy, 1);
  c.close();
  assert.deepEqual(hub.status().legacyWarnings, [], 'no unified layer → nothing doubles');
});

test('reload and the pack version come from the hub, once', () => {
  const { hub, channels } = setup();
  const c = sseClient(hub);
  for (const ch of channels) ch.send('reload', { version: '1.8.0' });
  assert.equal(c.events().filter((e) => e.event === 'reload').length, 1);
  c.close();
});

// ---------- API-level behaviour ----------
test('patchLayer validates, broadcasts the new layout, and persists after the debounce', () => {
  const { hub, store } = setup();
  const c = sseClient(hub);
  const n = c.events().filter((e) => e.event === 'layout').length;
  const layer = hub.patchLayer('roulette', { x: 100, y: 200, w: 640, h: 700, opacity: 0.5 });
  assert.deepEqual([layer.x, layer.y, layer.w, layer.h, layer.opacity], [100, 200, 640, 700, 0.5]);
  assert.equal(c.events().filter((e) => e.event === 'layout').length, n + 1);
  hub.flush();
  assert.equal(store['overlay-layout'].profiles.default.layers.find((l) => l.id === 'roulette').x, 100);
  assert.throws(() => hub.patchLayer('nope', { x: 1 }), /레이어/);
  assert.throws(() => hub.patchLayer('roulette', { x: 'abc' }), /숫자|값/);
  c.close();
});

test('persistence round trip: a fresh hub restores exact coordinates; reset restores the manifest defaults', () => {
  const env = setup();
  env.hub.patchLayer('roulette', { x: 11, y: 22, w: 333, h: 444 });
  env.hub.flush();
  const again = new OverlayHub(env.pack, { load: (k, d) => (k in env.store ? env.store[k] : d), save: () => {}, saveDelay: 0 });
  const r = again.activeLayout().layers.find((l) => l.id === 'roulette');
  assert.deepEqual([r.x, r.y, r.w, r.h], [11, 22, 333, 444]);
  env.hub.patchLayer('pets', { visible: true });
  env.hub.reset('roulette');
  const d = env.hub.activeLayout().layers.find((l) => l.id === 'roulette');
  assert.deepEqual([d.x, d.y, d.w, d.h, d.z], [560, 90, 800, 900, 50]);
  assert.equal(env.hub.activeLayout().layers.find((l) => l.id === 'pets').visible, true, 'resetting one layer leaves the others');
  env.hub.reset();
  assert.equal(env.hub.activeLayout().layers.find((l) => l.id === 'pets').visible, false);
});

test('setLayers (bulk) validates every layer and keeps ones it was not told about', () => {
  const { hub } = setup();
  hub.setLayers([{ id: 'roulette', z: 5 }, { id: 'pets', z: 6 }]);
  const ls = hub.activeLayout().layers;
  assert.equal(ls.find((l) => l.id === 'roulette').z, 5);
  assert.equal(ls.find((l) => l.id === 'pets').z, 6);
  assert.ok(ls.find((l) => l.id === 'dogfight'));
});

test('opts merge shallowly (roulette sound / volume)', () => {
  const { hub } = setup();
  hub.patchLayer('roulette', { opts: { sound: true, volume: 80 } });
  hub.patchLayer('roulette', { opts: { volume: 30 } });
  assert.deepEqual(hub.activeLayout().layers.find((l) => l.id === 'roulette').opts, { sound: true, volume: 30 });
});

test('view() lists defaults, active topics and connection counts', () => {
  const { hub } = setup();
  const c = sseClient(hub);
  const v = hub.view();
  assert.ok(v.layout.profiles.default); assert.equal(v.defaults.length, 3);
  assert.deepEqual(v.activeTopics, ['roulette']);
  assert.deepEqual(v.connections, { unified: 1, preview: 0, legacy: 0 });
  c.close();
});

// ---------- dogfight server-side options ----------
test('dogfight cleanMode clamps the overlay options and keeps the old fields', () => {
  const m = cleanMode({ lobby: 1, fighters: 99, boss: -3, board: 0, help: false, weather: 'x' });
  assert.equal(m.lobby, 5); assert.equal(m.fighters, 12); assert.equal(m.boss, 0);
  assert.equal(m.board, false); assert.equal(m.help, false); assert.equal(m.weather, true);
  assert.equal(m.mode, 'solo'); assert.equal(m.teams.length, 2);
  const d = cleanMode({});
  assert.deepEqual([d.lobby, d.fighters, d.boss, d.board, d.help, d.weather], [25, 4, 0, true, true, true]);
  assert.equal(cleanMode({ lobby: 40 }, d).lobby, 40);
  assert.equal(cleanMode({ mode: 'team' }, cleanMode({ lobby: 40 })).lobby, 40, 'unrelated updates keep the saved options');
});

test('dogfight cleanMode: winter defaults off, coerces like the other flags and survives unrelated updates', () => {
  assert.equal(cleanMode({}).winter, false);
  assert.equal(cleanMode({ winter: true }).winter, true);
  assert.equal(cleanMode({ winter: 1 }).winter, true);
  assert.equal(cleanMode({ winter: '0' }).winter, false);
  assert.equal(cleanMode({ winter: 'false' }).winter, false);
  assert.equal(cleanMode({ mode: 'team' }, cleanMode({ winter: true })).winter, true, 'a mode change keeps winter');
  assert.equal(cleanMode({ lobby: 40 }, cleanMode({ winter: true })).winter, true, 'a lobby change keeps winter');
});

// ---------- the shipped manifest ----------
test('the real pack manifest declares valid layers for every overlay feature', () => {
  const m = JSON.parse(fs.readFileSync(new URL('../../public/xylem/manifest.json', import.meta.url), 'utf8'));
  const layers = defaultLayoutFromManifest(m).profiles.default.layers;
  assert.deepEqual(layers.map((l) => l.id).sort(), ['christmas-tree', 'decor', 'dogfight', 'draw', 'jurumarble', 'pets', 'poker', 'ravensnest', 'roulette', 'roulette-board', 'snow']);
  const vis = Object.fromEntries(layers.map((l) => [l.id, l.visible]));
  assert.deepEqual(vis, { dogfight: false, pets: false, roulette: true, 'roulette-board': true, draw: true, decor: true, 'christmas-tree': false, snow: true, poker: false, ravensnest: false, jurumarble: false });
  const decor = layers.find((l) => l.id === 'decor');
  assert.deepEqual([decor.x, decor.y, decor.w, decor.h, decor.z, decor.fit], [0, 0, 1920, 1080, 5, 'stretch']);
  const tree = layers.find((l) => l.id === 'christmas-tree');
  assert.deepEqual([tree.w, tree.h, tree.z, tree.fit], [420, 600, 8, 'contain']);
  assert.ok(tree.z > decor.z && tree.z < layers.find((l) => l.id === 'dogfight').z);
  const snow = layers.find((l) => l.id === 'snow');
  assert.deepEqual([snow.type, snow.label, snow.x, snow.y, snow.w, snow.h, snow.fit], ['snow', '눈 내리기', 0, 0, 1920, 1080, 'stretch']);
  assert.ok(layers.filter((l) => l.id !== 'snow').every((l) => l.z < snow.z), 'snow is in front of every other default layer');
  for (const mod of m.modules) for (const def of mod.layers || []) {
    assert.ok(m.files[def.script], `${def.script} is listed in files`);
    assert.ok(fs.existsSync(new URL(`../../public/xylem/${def.script}`, import.meta.url)), `${def.script} exists`);
  }
  assert.ok(m.files['overlay.html'] && m.files['overlay.js']);
});

test('a layout saved before the snow layer existed gets it in every profile, with the user’s coordinates untouched', () => {
  const m = JSON.parse(fs.readFileSync(new URL('../../public/xylem/manifest.json', import.meta.url), 'utf8'));
  const old = { ...m, modules: m.modules.map((mod) => ({ ...mod, layers: (mod.layers || []).filter((l) => l.type !== 'snow') })) };
  const saved = defaultLayoutFromManifest(old);
  assert.ok(!saved.profiles.default.layers.some((l) => l.id === 'snow'));
  saved.profiles.default.layers.find((l) => l.id === 'decor').x = 33;
  saved.profiles['scene-chat'] = { name: '채팅화면', layers: JSON.parse(JSON.stringify(saved.profiles.default.layers)) };
  saved.sceneMap = { 채팅화면: 'scene-chat' };
  const r = cleanLayout(JSON.parse(JSON.stringify(saved)), m);
  for (const id of ['default', 'scene-chat']) {
    const snow = r.profiles[id].layers.find((l) => l.id === 'snow');
    assert.deepEqual([snow.visible, snow.x, snow.y, snow.w, snow.h, snow.z], [true, 0, 0, 1920, 1080, 70], id);
    assert.equal(r.profiles[id].layers.find((l) => l.id === 'decor').x, 33, id);
  }
});

// ---------- roulette sound settings (shared by /roulette and the unified layer) ----------
test('roulette settings keep sound and clamp volume', async () => {
  const { clean, DEFAULTS } = await import('../../modules/xylem/roulette.js');
  assert.equal(clean({}).sound, true); assert.equal(clean({}).volume, 80);
  const s = clean({ sound: false, volume: 500 }, DEFAULTS);
  assert.equal(s.sound, false); assert.equal(s.volume, 100);
  assert.equal(clean({ volume: -5 }, DEFAULTS).volume, 0);
  assert.equal(clean({ volume: 30 }, clean({ sound: false })).sound, false, 'a volume change keeps mute');
});

// ---------- prototype keys can't crash the layout (review blocker 5) ----------
test('profile names like toString / constructor never reach Object.prototype', () => {
  const evil = JSON.parse('{"schemaVersion":2,"activeProfile":"constructor","sceneMap":{"Main":"toString"},"profiles":{"toString":{"layers":[]},"constructor":{"layers":"x"},"__proto__":{"layers":[]}}}');
  const c = cleanLayout(evil, MANIFEST);
  assert.equal(c.activeProfile, 'default');
  assert.ok(Object.hasOwn(c.profiles, 'toString'), 'a real own profile called toString is fine');
  assert.ok(!Object.hasOwn(c.profiles, 'constructor'), 'a broken one is dropped');
  assert.ok(Object.hasOwn(c.sceneMap, 'Main'), 'a scene may map to a real profile called toString');
  const { hub } = setup();
  for (const name of ['constructor', '__proto__', 'hasOwnProperty', 'valueOf']) {
    assert.throws(() => hub.patchLayer('roulette', { x: 1 }, name), /배치/, name);
    assert.throws(() => hub.setLayers([{ id: 'roulette', z: 1 }], name), /배치/, name);
    assert.throws(() => hub.reset('roulette', name), /배치/, name);
  }
});

test('layout errors are Korean', () => {
  assert.throws(() => cleanLayer({ id: '../x', type: 'a' }, null), /레이어 ID/);
});

test('setLayers and reset save at once (spec §3.4), a layer patch is debounced', () => {
  const store = {};
  const env = setup();
  const hub = new OverlayHub(env.pack, { load: () => null, save: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); }, saveDelay: 60000 });
  hub.patchLayer('roulette', { x: 5 });
  assert.equal(store['overlay-layout'], undefined, 'drag updates wait for the debounce');
  hub.setLayers([{ id: 'roulette', z: 7 }]);
  assert.equal(store['overlay-layout'].profiles.default.layers.find((l) => l.id === 'roulette').z, 7);
  delete store['overlay-layout'];
  hub.reset('roulette');
  assert.ok(store['overlay-layout'], 'reset saved at once');
});
