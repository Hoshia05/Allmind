// Unit tests for the unified Xylem overlay (docs/plans/unified-overlay.md §10.2) — no mock server needed:
//   node --test tools/dev/test-overlay.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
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

// ---------- the shipped manifest ----------
test('the real pack manifest declares valid layers for every overlay feature', () => {
  const m = JSON.parse(fs.readFileSync(new URL('../../public/xylem/manifest.json', import.meta.url), 'utf8'));
  const layers = defaultLayoutFromManifest(m).profiles.default.layers;
  assert.deepEqual(layers.map((l) => l.id).sort(), ['christmas-tree', 'decor', 'dogfight', 'draw', 'pets', 'poker', 'roulette', 'roulette-board', 'snow']);
  const vis = Object.fromEntries(layers.map((l) => [l.id, l.visible]));
  assert.deepEqual(vis, { dogfight: false, pets: false, roulette: true, 'roulette-board': true, draw: true, decor: true, 'christmas-tree': false, snow: true, poker: false });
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

// =====================================================================================================================
// 이미지 띄우기 (Xylem image paste): one picture per OBS Program scene, shown through the unified overlay as a runtime layer.
// Written before modules/xylem/image-paste.js existed (red first); the module is imported lazily so the older tests above stay independent.
// =====================================================================================================================
const imagePasteModule = () => import('../../modules/xylem/image-paste.js');
const MiB = 1024 * 1024;
const PNG_SIG = Buffer.from('89504e470d0a1a0a', 'hex');

function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}
// an 8-bit RGB PNG; `idat` skips building the pixels (for header-only size checks)
function makePng({ w = 4, h = 4, noise = false, level = 6, before = [], idat } = {}) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  let data = idat;
  if (!data) {
    const row = 1 + w * 3, raw = Buffer.alloc(row * h);
    if (noise) crypto.randomFillSync(raw);
    for (let y = 0; y < h; y++) raw[y * row] = 0;
    data = zlib.deflateSync(raw, { level });
  }
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), ...before, pngChunk('IDAT', data), pngChunk('IEND', Buffer.alloc(0))]);
}
let jpegCache;
function makeJpeg() {
  if (jpegCache !== undefined) return jpegCache;
  const f = path.join(os.tmpdir(), `allmind-ip-test-${process.pid}.jpg`);
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=64x48', '-frames:v', '1', f]);
  jpegCache = r.status === 0 ? fs.readFileSync(f) : null;
  fs.rmSync(f, { force: true });
  return jpegCache;
}

function fakeClock() {
  let t = 1_000_000, n = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout(fn, ms) { const id = ++n; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [id, x] of timers) if (x.at <= end && (!next || x.at < next.x.at)) next = { id, x };
        if (!next) break;
        timers.delete(next.id); t = next.x.at; next.x.fn();
      }
      t = end;
    },
    pending: () => timers.size,
  };
}
class FakeObserver extends EventEmitter {
  constructor(scenes = ['A', 'B', 'C']) { super(); this.connected = true; this.programScene = scenes[0]; this.scenes = [...scenes]; }
  snapshot() { return { connected: this.connected, programScene: this.programScene, scenes: [...this.scenes] }; }
  cut(scene) { this.programScene = scene; this.emit('program', scene); this.emit('change', this.snapshot()); }
  setScenes(list) { this.scenes = [...list]; this.emit('change', this.snapshot()); }
  rename(oldName, newName) {
    if (this.programScene === oldName) this.programScene = newName;
    this.scenes = this.scenes.map((s) => (s === oldName ? newName : s));
    this.emit('rename', { oldSceneName: oldName, sceneName: newName });
    this.emit('change', this.snapshot());
  }
  disconnect() { this.connected = false; this.programScene = null; this.scenes = []; this.emit('program', null); this.emit('change', this.snapshot()); }
  reconnect(scene, scenes) { this.connected = true; this.scenes = [...scenes]; this.programScene = scene; this.emit('change', this.snapshot()); this.emit('program', scene); }
}
// an OBS client that records every request: image paste must only listen, never call
const fakeObs = () => Object.assign(new EventEmitter(), { connected: true, calls: [], call(type) { this.calls.push(type); return Promise.reject(new Error('image paste never calls OBS')); } });

async function mkIp(scenes) {
  const { ImagePaste } = await imagePasteModule();
  const clock = fakeClock(), observer = new FakeObserver(scenes), obs = fakeObs();
  const ip = new ImagePaste({ observer, obs, clock });
  return { ip, clock, observer, obs };
}
const IMG = () => ({ bytes: Buffer.alloc(1000, 7), mime: 'image/png', w: 100, h: 50 });
const base = (ip) => { const s = ip.status(); return { scene: s.scene, epoch: s.epoch, rev: s.rev }; };
const upload = (ip, over = {}, img = IMG()) => ip.commit(ip.begin({ ...base(ip), ...over }), img);
const act = (ip, action, value, over = {}) => ip.act({ ...base(ip), action, value, ...over });
const fails = (status, code) => (e) => e.status === status && (code === undefined || e.code === code) && /[가-힣]/.test(e.message);
const idOf = (ip) => ip.runtimeLayer().opts.src.split('/').pop();

// ---------- inspection: bounded, structural, specific Korean errors ----------
test('image paste: a valid PNG passes inspection with its real size', async () => {
  const { inspectImage } = await imagePasteModule();
  assert.deepEqual(await inspectImage(makePng({ w: 7, h: 5 }), 'image/png'), { mime: 'image/png', w: 7, h: 5 });
  assert.deepEqual(await inspectImage(makePng({ w: 8192, h: 1 }), 'image/png'), { mime: 'image/png', w: 8192, h: 1 }, '8192 px is the edge limit');
});
test('image paste: a valid JPEG passes inspection, a truncated one does not', { skip: !makeJpeg() && 'no ffmpeg to make a JPEG' }, async () => {
  const { inspectImage } = await imagePasteModule();
  assert.deepEqual(await inspectImage(makeJpeg(), 'image/jpeg'), { mime: 'image/jpeg', w: 64, h: 48 });
  const cut = makeJpeg().subarray(0, makeJpeg().length - 40);
  await assert.rejects(inspectImage(cut, 'image/jpeg'), fails(400, 'corrupt'), 'a truncated JPEG has no end marker');
  await assert.rejects(inspectImage(makeJpeg(), 'image/png'), fails(415, 'mismatch'));
});

test('image paste: SVG, animation, WebP, wrong or corrupt files are refused with their own message', async () => {
  const { inspectImage } = await imagePasteModule();
  const good = makePng({ w: 20, h: 10 });
  const svg = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><script>alert(1)</script></svg>');
  const flip = Buffer.from(good); flip[flip.length - 20] ^= 0xff; // inside IDAT: the chunk CRC no longer matches
  const wrongIhdr = Buffer.from(good); wrongIhdr.writeUInt32BE(0, 16); // width 0
  const messages = new Set();
  const cases = [
    ['svg declared as svg', svg, 'image/svg+xml', 415, 'svg'],
    ['svg declared as png', svg, 'image/png', 415, 'svg'],
    ['gif', Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1'), 'image/gif', 415, 'animated'],
    ['apng', makePng({ before: [pngChunk('acTL', Buffer.alloc(8, 1))] }), 'image/png', 415, 'animated'],
    ['webp', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(30)]), 'image/webp', 415, 'webp'],
    ['text', Buffer.from('hello'), 'image/png', 415, 'type'],
    ['empty', Buffer.alloc(0), 'image/png', 415, 'type'],
    ['png as jpeg', good, 'image/jpeg', 415, 'mismatch'],
    ['png as octet-stream', good, 'application/octet-stream', 415, 'mismatch'],
    ['bad crc', flip, 'image/png', 400, 'corrupt'],
    ['truncated', good.subarray(0, good.length - 20), 'image/png', 400, 'corrupt'],
    ['trailing garbage', Buffer.concat([good, Buffer.from('xx')]), 'image/png', 400, 'corrupt'],
    ['zero width', wrongIhdr, 'image/png', 400, 'corrupt'],
    ['decompression bomb', makePng({ w: 10, h: 10, idat: zlib.deflateSync(Buffer.alloc(10 * MiB)) }), 'image/png', 400, 'corrupt'],
    ['too short pixels', makePng({ w: 10, h: 10, idat: zlib.deflateSync(Buffer.alloc(30)) }), 'image/png', 400, 'corrupt'],
    ['9000 px wide', makePng({ w: 9000, h: 2, idat: Buffer.alloc(8) }), 'image/png', 413, 'dimensions'],
    ['too many pixels', makePng({ w: 4001, h: 4000, idat: Buffer.alloc(8) }), 'image/png', 413, 'dimensions'],
  ];
  for (const [name, bytes, declared, status, code] of cases) {
    await assert.rejects(inspectImage(bytes, declared), (e) => { messages.add(e.message); return fails(status, code)(e); }, name);
  }
  assert.ok(messages.size >= 8, 'the messages differ per problem: ' + [...messages].join(' | '));
});

test('image paste: inspection has a finite deadline', async () => {
  const { inspectImage } = await imagePasteModule();
  const big = makePng({ w: 4000, h: 4000 }); // ~48 MB of zeros to inflate
  await assert.rejects(inspectImage(big, 'image/png', { deadlineMs: 1 }), fails(408, 'timeout'));
});

// ---------- one slot per Program scene ----------
test('image paste: an upload shows at once, centered in a 50% x 50% box, on the current Program scene only', async () => {
  const { ip, obs } = await mkIp();
  assert.equal(ip.runtimeLayer(), null);
  assert.equal(ip.status().canUse, true);
  const v = upload(ip);
  assert.equal(v.state, 'shown');
  assert.deepEqual([v.size, v.anchor, v.x, v.y, v.duration], [50, 'mc', 480, 270, 0]);
  const l = ip.runtimeLayer();
  assert.deepEqual([l.id, l.type, l.visible, l.x, l.y, l.w, l.h, l.fit], ['image-paste', 'image-paste', true, 480, 270, 960, 540, 'contain']);
  assert.match(l.opts.src, /^\/api\/xylem\/image-paste\/asset\/[0-9a-f]{24,}$/);
  assert.equal(ip.runtimeLayer(90).z, 90);
  assert.deepEqual(ip.status().usage, { count: 1, bytes: 1000 });
  assert.deepEqual(obs.calls, [], 'never calls OBS');
});

test('image paste: hide keeps the picture, show brings it back, clear frees it and its address', async () => {
  const { ip } = await mkIp();
  upload(ip);
  const id = idOf(ip);
  assert.ok(ip.asset(id));
  assert.equal(act(ip, 'hide').state, 'hidden');
  assert.equal(ip.runtimeLayer(), null); assert.equal(ip.asset(id), null, 'hidden: the file is not served');
  assert.equal(ip.status().usage.count, 1, 'hide keeps the bytes');
  assert.equal(act(ip, 'show').state, 'shown');
  assert.equal(ip.asset(id).mime, 'image/png');
  assert.equal(act(ip, 'clear'), null);
  assert.equal(ip.asset(id), null); assert.equal(ip.runtimeLayer(), null);
  assert.deepEqual(ip.status().usage, { count: 0, bytes: 0 });
  assert.equal(ip.status().entry, null);
});

test('image paste: a replacement gets a fresh address and the old one is gone', async () => {
  const { ip, clock } = await mkIp();
  upload(ip); act(ip, 'duration', 5);
  const first = idOf(ip);
  upload(ip, {}, { bytes: Buffer.alloc(2500), mime: 'image/png', w: 10, h: 10 });
  const second = idOf(ip);
  assert.notEqual(first, second);
  assert.equal(ip.asset(first), null); assert.ok(ip.asset(second));
  assert.deepEqual(ip.status().usage, { count: 1, bytes: 2500 }, 'the old bytes are freed');
  assert.equal(clock.pending(), 1, 'one live timer: the replaced picture kept none of its own');
  assert.equal(ip.status().entry.duration, 5, 'the scene keeps its duration choice');
});

test('image paste: show, hide, clear and the timer follow a fake clock', async () => {
  const { ip, clock } = await mkIp();
  const changes = []; ip.on('change', () => changes.push(1));
  upload(ip);
  assert.equal(act(ip, 'duration', 5).duration, 5);
  assert.equal(ip.status().entry.remainingMs, 5000);
  clock.advance(4999);
  assert.equal(ip.status().entry.state, 'shown');
  clock.advance(1);
  assert.equal(ip.status().entry.state, 'expired'); assert.equal(ip.runtimeLayer(), null);
  assert.ok(changes.length >= 3, 'expiry announces itself');
  assert.equal(act(ip, 'show').state, 'shown', 'show clears expired and starts a fresh duration');
  clock.advance(4000);
  assert.equal(ip.status().entry.state, 'shown');
  clock.advance(1000);
  assert.equal(ip.status().entry.state, 'expired');
  act(ip, 'show'); clock.advance(2000);
  assert.equal(act(ip, 'hide').state, 'hidden');
  assert.equal(clock.pending(), 0, 'hide cancels the timer');
  clock.advance(60000);
  assert.equal(ip.status().entry.state, 'hidden', 'a hidden picture never expires');
  act(ip, 'show');
  clock.advance(3000);
  assert.equal(act(ip, 'duration', 15).remainingMs, 15000, 'a new duration while shown restarts the timer');
  clock.advance(10000);
  assert.equal(act(ip, 'geometry', { size: 30 }).remainingMs, 5000, 'geometry keeps the remaining time');
  assert.equal(act(ip, 'duration', 0).remainingMs, null, 'continuous: no deadline');
  assert.equal(clock.pending(), 0);
  clock.advance(10 * 60000);
  assert.equal(ip.status().entry.state, 'shown');
  assert.throws(() => act(ip, 'duration', 7), fails(400));
  assert.throws(() => act(ip, 'duration', 'abc'), fails(400));
});

test('image paste: the box clamps to the 1920 x 1080 canvas and presets place it', async () => {
  const { ip } = await mkIp();
  upload(ip);
  const lay = () => { const l = ip.runtimeLayer(); return [l.x, l.y, l.w, l.h]; };
  act(ip, 'geometry', { size: 100 });
  assert.deepEqual(lay(), [0, 0, 1920, 1080]);
  act(ip, 'geometry', { size: 30 });
  assert.deepEqual(lay(), [672, 378, 576, 324], 'the preset stays centered when the size changes');
  act(ip, 'geometry', { anchor: 'br' });
  assert.deepEqual(lay(), [1344, 756, 576, 324]);
  act(ip, 'geometry', { anchor: 'tl' }); assert.deepEqual(lay(), [0, 0, 576, 324]);
  act(ip, 'geometry', { anchor: 'tr' }); assert.deepEqual(lay(), [1344, 0, 576, 324]);
  act(ip, 'geometry', { anchor: 'bl' }); assert.deepEqual(lay(), [0, 756, 576, 324]);
  const v = act(ip, 'geometry', { x: 5000, y: -40 });
  assert.deepEqual(lay(), [1344, 0, 576, 324], 'numeric X/Y are clamped inside the canvas');
  assert.equal(v.anchor, null, 'typing a number leaves the preset');
  act(ip, 'geometry', { size: 60 });
  assert.deepEqual(lay(), [768, 0, 1152, 648], 'a custom box is clamped again when it grows');
  assert.equal(act(ip, 'geometry', { size: 1 }).size, 10, 'size is at least 10%');
  assert.equal(act(ip, 'geometry', { size: 999 }).size, 100);
  for (const bad of [{ size: 'big' }, { x: NaN }, { anchor: 'zz' }, {}, null, 'x']) assert.throws(() => act(ip, 'geometry', bad), fails(400), JSON.stringify(bad));
});

test('image paste: scenes are separate slots, even when they share a layout, and a timed picture keeps running off scene', async () => {
  const { ip, clock, observer } = await mkIp();
  upload(ip);
  const a = idOf(ip);
  observer.cut('B');
  assert.equal(ip.runtimeLayer(), null, 'B has no picture of its own');
  assert.equal(ip.status().entry, null);
  assert.equal(ip.asset(a), null, 'A\'s file is not served while B is on air');
  upload(ip);
  const b = idOf(ip);
  assert.notEqual(a, b);
  act(ip, 'duration', 5);
  observer.cut('A');
  assert.equal(idOf(ip), a, 'an unexpired picture returns when A is revisited');
  assert.equal(ip.asset(b), null);
  observer.cut('B');
  clock.advance(6000);
  observer.cut('A');
  observer.cut('B');
  assert.equal(ip.status().entry.state, 'expired', 'the deadline ran while B was off air');
  assert.equal(ip.runtimeLayer(), null);
});

// ---------- the riskiest assumption: nothing lands in the wrong scene or over a newer picture ----------
test('image paste: stale scene, epoch, revision and unknown scene are refused', async () => {
  const { ip } = await mkIp();
  const b = base(ip);
  assert.throws(() => ip.begin({ ...b, epoch: 'x' }), fails(409, 'stale'));
  upload(ip);
  assert.throws(() => ip.begin(b), fails(409, 'stale'), 'revision 0 is old once the scene changed');
  assert.throws(() => ip.begin({ ...base(ip), scene: 'B' }), fails(409, 'wrong-scene'), 'B exists but is not on air');
  assert.throws(() => ip.begin({ ...base(ip), scene: 'Nope' }), fails(404, 'no-scene'));
  assert.throws(() => ip.begin({ ...base(ip), scene: '' }), fails(400));
  assert.throws(() => act(ip, 'hide', undefined, { rev: 99 }), fails(409, 'stale'));
  assert.throws(() => act(ip, 'hide', undefined, { scene: 'B' }), fails(409, 'wrong-scene'));
  assert.throws(() => act(ip, 'explode'), fails(400));
  assert.equal(ip.status().entry.state, 'shown', 'refused writes leave the state alone');
});

test('image paste: a cut during a slow read or decode is a conflict, even when the scene comes back', async () => {
  const { ip, observer } = await mkIp();
  const t1 = ip.begin(base(ip));
  observer.cut('B');
  assert.throws(() => ip.commit(t1, IMG()), fails(409), 'scene changed while validating');
  assert.equal(ip.status().entry, null);
  observer.cut('A');
  const t2 = ip.begin(base(ip));
  observer.cut('B'); observer.cut('A');
  assert.throws(() => ip.commit(t2, IMG()), fails(409), 'A → B → A is still a different moment');
  assert.equal(ip.status().usage.count, 0);
  assert.doesNotThrow(() => ip.commit(ip.begin(base(ip)), IMG()), 'the slot was freed by both conflicts');
});

test('image paste: a second device that changed the slot during validation wins', async () => {
  const { ip } = await mkIp();
  upload(ip);
  const t = ip.begin(base(ip));
  act(ip, 'geometry', { size: 20 }); // another device
  assert.throws(() => ip.commit(t, { ...IMG(), bytes: Buffer.alloc(77) }), fails(409, 'stale'));
  assert.equal(ip.status().entry.size, 20, 'the newer change stays');
  assert.equal(ip.status().usage.bytes, 1000, 'the old picture stays');
});

test('image paste: only one upload at a time; a disconnect or collection change invalidates it', async () => {
  const { ip, observer, obs } = await mkIp();
  const t = ip.begin(base(ip));
  assert.throws(() => ip.begin(base(ip)), fails(429, 'busy'));
  ip.end(t);
  const t2 = ip.begin(base(ip));
  assert.doesNotThrow(() => ip.commit(t2, IMG()));
  assert.throws(() => ip.commit(t2, IMG()), fails(409), 'a ticket is single use');
  const t3 = ip.begin(base(ip));
  observer.disconnect();
  assert.throws(() => ip.commit(t3, IMG()), fails(409));
  observer.reconnect('A', ['A', 'B', 'C']);
  const t4 = ip.begin(base(ip));
  obs.emit('CurrentSceneCollectionChanging');
  assert.throws(() => ip.commit(t4, IMG()), fails(409));
  assert.doesNotThrow(() => ip.begin(base(ip)), 'busy was released by the invalidation');
});

test('image paste: no confirmed Program scene disables everything', async () => {
  const { ip, observer } = await mkIp();
  upload(ip);
  observer.disconnect();
  const s = ip.status();
  assert.deepEqual([s.connected, s.scene, s.canUse], [false, null, false]);
  assert.throws(() => ip.begin({ scene: 'A', epoch: s.epoch, rev: 0 }), fails(503, 'no-program'));
  assert.throws(() => ip.act({ scene: 'A', epoch: s.epoch, rev: 0, action: 'show' }), fails(503, 'no-program'));
  assert.equal(ip.runtimeLayer(), null);
  assert.equal(ip.status().entry, null);
});

test('image paste: a disconnect hides, so the picture does not return by itself after a reconnect', async () => {
  const { ip, observer, clock } = await mkIp();
  upload(ip); act(ip, 'duration', 30);
  const epoch = ip.status().epoch;
  const id = idOf(ip);
  observer.disconnect();
  assert.equal(ip.asset(id), null);
  observer.reconnect('A', ['A', 'B', 'C']);
  assert.notEqual(ip.status().epoch, epoch, 'in-flight writes of the old connection are void');
  assert.equal(ip.status().entry.state, 'hidden'); assert.equal(ip.runtimeLayer(), null);
  assert.equal(clock.pending(), 0);
  assert.equal(act(ip, 'show').state, 'shown');
});

test('image paste: byte and picture-count limits include hidden and expired entries', async () => {
  const { ip, observer } = await mkIp(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']);
  const big = (n = 8 * MiB) => ({ bytes: Buffer.alloc(n), mime: 'image/png', w: 10, h: 10 });
  assert.throws(() => upload(ip, {}, big(8 * MiB + 1)), fails(413, 'too-big'));
  for (const s of ['A', 'B', 'C', 'D']) { observer.cut(s); upload(ip, {}, big()); }
  act(ip, 'hide');
  observer.cut('E');
  assert.throws(() => upload(ip, {}, big(1)), fails(413, 'capacity'), '32 MiB is full (a hidden one still counts)');
  assert.equal(ip.status().usage.bytes, 32 * MiB);
  observer.cut('D');
  assert.doesNotThrow(() => upload(ip, {}, big(10)), 'a replacement only needs the difference');
  assert.equal(ip.status().usage.bytes, 24 * MiB + 10);
  act(ip, 'clear');
  for (const s of ['A', 'B', 'C']) { observer.cut(s); act(ip, 'clear'); }
  for (const s of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']) { observer.cut(s); upload(ip, {}, big(10)); }
  observer.cut('I');
  assert.throws(() => upload(ip, {}, big(10)), fails(413, 'capacity'), 'eight pictures at most');
  observer.cut('H'); act(ip, 'clear');
  observer.cut('I');
  assert.doesNotThrow(() => upload(ip, {}, big(10)));
});

test('image paste: a rename moves the picture, a deleted scene drops it, a collection change clears everything', async () => {
  const { ip, observer, obs, clock } = await mkIp();
  upload(ip);
  const id = idOf(ip);
  observer.rename('A', 'A2');
  assert.equal(ip.status().scene, 'A2');
  assert.equal(ip.status().entry.state, 'shown'); assert.ok(ip.asset(id), 'same picture, same address');
  observer.cut('C'); upload(ip);
  observer.cut('B');
  observer.setScenes(['A2', 'B']); // C was deleted in OBS
  clock.advance(2000);
  assert.equal(ip.status().usage.count, 1, 'C\'s picture is dropped');
  observer.setScenes(['A3', 'B']); // the list with the new name can arrive before the rename event
  observer.rename('A2', 'A3');
  clock.advance(2000);
  assert.equal(ip.status().usage.count, 1, 'the rename won against the list update');
  observer.cut('A3');
  assert.equal(ip.status().entry.state, 'shown');
  const epoch = ip.status().epoch;
  obs.emit('CurrentSceneCollectionChanging');
  assert.equal(ip.status().usage.count, 0); assert.equal(ip.asset(id), null);
  assert.notEqual(ip.status().epoch, epoch);
  assert.equal(clock.pending(), 0);
});

test('image paste: a restart starts empty with a new epoch', async () => {
  const a = await mkIp(), b = await mkIp();
  upload(a.ip);
  assert.equal(b.ip.status().entry, null);
  assert.notEqual(a.ip.status().epoch, b.ip.status().epoch);
  a.ip.dispose();
  assert.equal(a.ip.status().usage.count, 0);
  assert.equal(a.clock.pending(), 0);
});

// ---------- the unified overlay: a runtime rectangle on each eligible Program stream ----------
const IP_MANIFEST = {
  ...MANIFEST,
  modules: [...MANIFEST.modules, { id: 'image-paste', name: '이미지 띄우기', layers: [L('image-paste', { name: '이미지 띄우기', topic: undefined, runtime: true, defaultVisible: false, defaultRect: { x: 480, y: 270, w: 960, h: 540, z: 80 } })] }],
};
test('runtime manifest layers are excluded from editable default layouts', () => {
  assert.ok(!defaultLayoutFromManifest(IP_MANIFEST).profiles.default.layers.some((layer) => layer.id === 'image-paste'));
});

function sseFrom(hub, { query = '', remote = '127.0.0.1', headers = {} } = {}) {
  const req = new EventEmitter();
  req.socket = { remoteAddress: remote }; req.headers = headers;
  const chunks = [];
  const res = { writeHead(code) { this.code = code; }, write(s) { chunks.push(String(s)); return true; }, end() {} };
  hub.attach(req, res, new URL(`http://x/api/xylem/overlay/events${query}`));
  const layouts = () => chunks.join('').split('\n\n').filter((b) => b.startsWith('event: layout')).map((b) => JSON.parse(b.split('\n')[1].slice(6)));
  const image = () => layouts().at(-1)?.layers.find((l) => l.id === 'image-paste') || null;
  return { req, layouts, image, close: () => req.emit('close') };
}
async function hubEnv(manifest = IP_MANIFEST) {
  const env = setup();
  env.pack.manifest = () => manifest;
  const observer = new FakeObserver(), clock = fakeClock(), obs = fakeObs();
  const store = {};
  const hub = new OverlayHub(env.pack, { load: (k, d) => (k in store ? store[k] : d), save: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); }, saveDelay: 0, observer });
  const { ImagePaste } = await imagePasteModule();
  const ip = new ImagePaste({ observer, obs, clock });
  hub.setImagePaste(ip);
  return { ...env, hub, ip, observer, clock, obs, store };
}

test('image paste layer: a connected loopback overlay gets the rectangle on upload, cut, hide and expiry', async () => {
  const { hub, ip, observer, clock } = await hubEnv();
  const c = sseFrom(hub);
  assert.equal(c.image(), null);
  const n0 = c.layouts().length;
  upload(ip);
  assert.equal(c.layouts().length, n0 + 1, 'one layout event for the paste');
  const l = c.image();
  assert.deepEqual([l.x, l.y, l.w, l.h, l.z, l.visible, l.type], [480, 270, 960, 540, 80, true, 'image-paste']);
  const src1 = l.opts.src;
  upload(ip, {}, { bytes: Buffer.alloc(10), mime: 'image/png', w: 5, h: 5 });
  assert.notEqual(c.image().opts.src, src1, 'a replacement is a fresh opaque address');
  observer.cut('B');
  assert.equal(c.image(), null, 'B is on air: no image-paste layer');
  observer.cut('A');
  assert.ok(c.image(), 'back on A: the picture returns');
  act(ip, 'hide'); assert.equal(c.image(), null);
  act(ip, 'show'); act(ip, 'duration', 5); assert.ok(c.image());
  const n = c.layouts().length;
  clock.advance(5000);
  assert.equal(c.image(), null); assert.equal(c.layouts().length, n + 1);
  act(ip, 'geometry', { anchor: 'tl' });
  assert.equal(c.layouts().length, n + 1, 'a hidden picture sends nothing for geometry');
  c.close();
});

test('image paste layer: a new overlay connection resumes, a disconnect removes it', async () => {
  const { hub, ip, observer } = await hubEnv();
  upload(ip);
  const first = sseFrom(hub);
  assert.ok(first.image(), 'first layout of a fresh connection already has it');
  first.close();
  const second = sseFrom(hub, { remote: '::ffff:127.0.0.1' });
  assert.equal(second.image().opts.src, ip.runtimeLayer().opts.src);
  observer.disconnect();
  assert.equal(second.image(), null);
  second.close();
});

test('image paste layer: never for previews, demos, profile previews, remote clients, proxies or ?only without it', async () => {
  const { hub, ip } = await hubEnv();
  upload(ip);
  const live = sseFrom(hub);
  assert.ok(live.image());
  for (const [name, c] of [
    ['preview', sseFrom(hub, { query: '?preview=1' })],
    ['LAN device', sseFrom(hub, { remote: '192.168.0.9' })],
    ['tailnet device', sseFrom(hub, { remote: '100.64.1.2' })],
    ['no socket', sseFrom(hub, { remote: null })],
    ['forwarded', sseFrom(hub, { headers: { 'x-forwarded-for': '1.2.3.4' } })],
    ['tailscale serve', sseFrom(hub, { headers: { 'tailscale-user-login': 'a@b' } })],
    ['only=pets', sseFrom(hub, { query: '?only=pets' })],
  ]) assert.equal(c.image(), null, name);
  assert.ok(sseFrom(hub, { query: '?only=image-paste' }).image(), '?only that names it keeps it');
  const preview = { req: new EventEmitter(), chunks: [] };
  preview.req.socket = { remoteAddress: '127.0.0.1' }; preview.req.headers = {};
  hub.attachPreview(preview.req, { writeHead() {}, write: (s) => preview.chunks.push(String(s)), end() {} }, new URL('http://x/api/xylem/overlay/preview-events?profile=default'));
  assert.ok(!preview.chunks.join('').includes('image-paste'), 'the pinned profile preview');
});

test('image paste layer: never part of a saved or editable layout, and old packs ignore it', async () => {
  const { hub, ip, store } = await hubEnv();
  upload(ip);
  hub.patchLayer('roulette', { x: 9 });
  hub.reset(); // 전체 되돌리기 rebuilds a profile from the manifest
  hub.flush();
  const ids = (layers) => layers.map((l) => l.id);
  assert.ok(!ids(store['overlay-layout'].profiles.default.layers).includes('image-paste'), 'saved profile');
  assert.ok(!ids(hub.view().layout.profiles.default.layers).includes('image-paste'), 'editable profile');
  assert.ok(!hub.view().defaults.some((d) => d.id === 'image-paste'), 'reset defaults');
  assert.ok(!ids(hub.activeLayout().layers).includes('image-paste'));
  assert.ok(!ids(defaultLayoutFromManifest(IP_MANIFEST).profiles.default.layers).includes('image-paste'));
  const saved = defaultLayoutFromManifest(MANIFEST);
  saved.profiles.default.layers.push({ id: 'image-paste', type: 'image-paste', x: 1, y: 1, w: 200, h: 200, z: 1, visible: true });
  assert.ok(!ids(cleanLayout(saved, IP_MANIFEST).profiles.default.layers).includes('image-paste'), 'a hand-edited file cannot persist it');
  assert.ok(!ids(reconcileLayout(defaultLayoutFromManifest(MANIFEST), IP_MANIFEST).profiles.default.layers).includes('image-paste'));
  const old = await hubEnv(MANIFEST); // a pack without the layer type
  upload(old.ip);
  assert.equal(sseFrom(old.hub).image(), null);
  const v1 = await hubEnv({ ...IP_MANIFEST, overlayLayoutVersion: 1 });
  upload(v1.ip);
  assert.equal(sseFrom(v1.hub).image(), null, 'legacy layout packs');
});

test('image paste layer: scenes that share a layout profile do not share media', async () => {
  const { hub, ip, observer } = await hubEnv();
  const c = sseFrom(hub);
  upload(ip);
  const a = c.image().opts.src;
  observer.cut('B');
  assert.equal(hub.programProfile(), 'default'); assert.equal(c.image(), null);
  upload(ip);
  const b = c.image().opts.src;
  assert.notEqual(a, b);
  assert.equal(ip.asset(a.split('/').pop()), null);
  observer.cut('A');
  assert.equal(c.image().opts.src, a);
});

// ---------- routes: access, limits, streaming ----------
async function routeEnv(options) {
  const { registerImagePasteRoutes } = await imagePasteModule();
  const env = await mkIp();
  const routes = new Map();
  const add = (method, p, fn, opts = {}) => routes.set(`${method} ${p}`, { method, p, fn, opts });
  const ctx = { route: add, sse: (p, fn, opts) => add('GET', p, fn, { ...opts, raw: true }), log() {}, toast() {} };
  registerImagePasteRoutes(ctx, env.ip, options);
  const find = (method, p) => routes.get(`${method} ${p}`)
    || [...routes.values()].filter((r) => r.opts.prefix && r.method === method && p.startsWith(r.p)).sort((a, b) => b.p.length - a.p.length)[0];
  function call(method, p, { addr = '127.0.0.1', headers = {}, body = null, stream = null } = {}) {
    return new Promise((resolve, reject) => {
      const url = new URL(p, 'http://localhost:8080');
      const r = find(method, url.pathname);
      if (!r) return resolve({ status: 404, routeMissing: true });
      const source = stream || Readable.from(body ? [body] : [], { objectMode: false });
      const req = Object.assign(source, { method, url: p, headers: { host: 'localhost:8080', ...headers }, socket: { remoteAddress: addr } });
      const out = { status: 0, headers: {}, chunks: [] };
      const done = () => { const buf = Buffer.concat(out.chunks); let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch {} resolve({ ...out, body: buf, json }); };
      const res = {
        writeHead(code, h = {}) { out.status = code; for (const [k, v] of Object.entries(h)) out.headers[k.toLowerCase()] = v; },
        setHeader(k, v) { out.headers[k.toLowerCase()] = v; },
        write(b) { out.chunks.push(Buffer.from(b)); return true; },
        end(b) { if (b) out.chunks.push(Buffer.from(b)); done(); },
        get headersSent() { return out.status !== 0; },
      };
      Promise.resolve(r.fn(req, res, url)).catch(reject);
    });
  }
  const BASE = '/api/xylem/image-paste';
  const q = (over = {}) => new URLSearchParams({ scene: env.ip.status().scene, epoch: env.ip.status().epoch, rev: String(env.ip.status().rev), ...over }).toString();
  const put = (bytes, { type = 'image/png', over = {}, headers = {}, ...rest } = {}) => call('POST', `${BASE}/upload?${q(over)}`, { body: bytes, headers: { 'content-type': type, 'content-length': String(bytes.length), ...headers }, ...rest });
  const post = (body, { raw, ...rest } = {}) => {
    const buf = Buffer.from(raw ?? JSON.stringify({ scene: env.ip.status().scene, epoch: env.ip.status().epoch, rev: env.ip.status().rev, ...body }));
    return call('POST', `${BASE}/action`, { body: buf, headers: { 'content-type': 'application/json', 'content-length': String(buf.length) }, ...rest });
  };
  return { ...env, routes, call, BASE, q, put, post };
}

test('image paste routes: one module namespace, only the asset is PIN-free, nothing is public', async () => {
  const { routes } = await routeEnv();
  assert.ok(routes.size >= 4);
  for (const [key, r] of routes) {
    assert.ok(r.p.startsWith('/api/xylem/image-paste'), key);
    assert.ok(!r.p.startsWith('/api/v1'), 'never on the assistant API');
    assert.equal(!!r.opts.raw, true, key + ' answers its own status codes');
    assert.equal(!!r.opts.pinFree, r.p.startsWith('/api/xylem/image-paste/asset'), key);
  }
});

test('image paste routes: panel routes serve only direct loopback and private LAN clients', async () => {
  const e = await routeEnv();
  const png = makePng();
  const codes = {};
  for (const [name, opts] of [
    ['loopback', { addr: '127.0.0.1' }], ['loopback v6', { addr: '::1' }], ['mapped loopback', { addr: '::ffff:127.0.0.1' }],
    ['private 192', { addr: '192.168.0.9' }], ['private 10', { addr: '10.1.2.3' }], ['mapped private', { addr: '::ffff:172.16.5.5' }],
    ['tailnet', { addr: '100.64.1.2' }], ['public', { addr: '8.8.8.8' }], ['garbage', { addr: 'nope' }], ['none', { addr: null }],
    ['proxied loopback', { addr: '127.0.0.1', headers: { 'x-forwarded-for': '1.1.1.1' } }],
    ['tailscale serve', { addr: '127.0.0.1', headers: { 'tailscale-funnel-request': '?1' } }],
  ]) codes[name] = (await e.call('GET', `${e.BASE}/state`, opts)).status;
  assert.deepEqual(codes, {
    loopback: 200, 'loopback v6': 200, 'mapped loopback': 200, 'private 192': 200, 'private 10': 200, 'mapped private': 200,
    tailnet: 403, public: 403, garbage: 403, none: 403, 'proxied loopback': 403, 'tailscale serve': 403,
  });
  assert.equal((await e.put(png, { addr: '8.8.8.8' })).status, 403);
  assert.equal((await e.put(png, { addr: '100.64.1.2' })).status, 403);
  assert.equal((await e.post({ action: 'show' }, { addr: '8.8.8.8' })).status, 403);
  assert.equal((await e.put(png, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403, 'cross-site fetch');
  assert.equal((await e.put(png, { addr: '192.168.0.9' })).status, 200, 'a private LAN device (iPad) may upload');
  const state = await e.call('GET', `${e.BASE}/state`);
  assert.match(state.headers['cache-control'], /no-store/);
});

test('image paste routes: upload happy path answers the new state without any address or bytes', async () => {
  const e = await routeEnv();
  const r = await e.put(makePng({ w: 30, h: 20 }));
  assert.equal(r.status, 200, r.body?.toString());
  assert.equal(r.json.ok, true);
  assert.equal(r.json.entry.state, 'shown');
  assert.deepEqual([r.json.entry.w, r.json.entry.h], [30, 20]);
  assert.ok(r.json.epoch && r.json.rev > 0, 'the panel gets the next revision');
  assert.ok(!/asset|src|bytes"/.test(JSON.stringify(r.json)), 'no address in panel answers');
  assert.equal(e.ip.runtimeLayer().visible, true);
});

test('image paste routes: wrong declared type, bad content, oversize and streaming without Content-Length', async () => {
  const e = await routeEnv();
  const png = makePng();
  for (const type of ['image/svg+xml', 'image/gif', 'image/webp', 'text/plain', 'application/json', '']) {
    const r = await e.put(png, { type });
    assert.equal(r.status, 415, type); assert.match(r.json.error, /[가-힣]/);
  }
  assert.equal((await e.put(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), { type: 'image/png' })).status, 415);
  assert.equal((await e.put(Buffer.concat([png, Buffer.from('x')]))).status, 400, 'corrupt');
  assert.equal(e.ip.status().usage.count, 0, 'nothing stored by refused uploads');
  // Content-Length too large: refused before reading anything
  let pulled = 0;
  const lazy = (n) => Readable.from((function* () { for (let i = 0; i < n; i++) { pulled++; yield Buffer.alloc(MiB, 1); } })(), { objectMode: false });
  let r = await e.call('POST', `${e.BASE}/upload?${e.q()}`, { stream: lazy(40), headers: { 'content-type': 'image/png', 'content-length': String(40 * MiB) } });
  assert.equal(r.status, 413); assert.equal(pulled, 0);
  // no Content-Length (chunked): the stream is cut off at the cap
  pulled = 0;
  r = await e.call('POST', `${e.BASE}/upload?${e.q()}`, { stream: lazy(40), headers: { 'content-type': 'image/png' } });
  assert.equal(r.status, 413); assert.match(r.json.error, /8MB/);
  assert.ok(pulled <= 12, `stopped reading after ${pulled} MiB`);
  // a lying small Content-Length does not let more through
  pulled = 0;
  r = await e.call('POST', `${e.BASE}/upload?${e.q()}`, { stream: lazy(40), headers: { 'content-type': 'image/png', 'content-length': '1000' } });
  assert.equal(r.status, 413); assert.ok(pulled <= 12);
  assert.equal((await e.put(makePng())).status, 200, 'the in-flight slot was released every time');
});

test('image paste routes: conflicts, no Program scene, unknown scene and busy', async () => {
  const e = await routeEnv();
  const png = makePng();
  let r = await e.put(png, { over: { epoch: 'old' } });
  assert.equal(r.status, 409); assert.equal(r.json.conflict, true); assert.equal(r.json.ok, false);
  assert.equal((await e.put(png, { over: { scene: 'B' } })).status, 409);
  assert.equal((await e.put(png, { over: { scene: 'Nope' } })).status, 404);
  assert.equal((await e.put(png, { over: { scene: '' } })).status, 400);
  assert.equal((await e.put(png, { over: { rev: 'abc' } })).status, 400);
  // a cut while the body is still arriving
  let release;
  const gate = new Promise((ok) => { release = ok; });
  const slow = Readable.from((async function* () { yield png.subarray(0, 30); await gate; yield png.subarray(30); })(), { objectMode: false });
  const slowCall = e.call('POST', `${e.BASE}/upload?${e.q()}`, { stream: slow, headers: { 'content-type': 'image/png' } });
  await new Promise((ok) => setTimeout(ok, 20));
  assert.equal((await e.put(png)).status, 429, 'a second upload while one is in flight');
  e.observer.cut('B');
  release();
  r = await slowCall;
  assert.equal(r.status, 409, 'cut during the read');
  assert.equal(e.ip.status().usage.count, 0);
  e.observer.disconnect();
  assert.equal((await e.put(png, { over: { scene: 'A' } })).status, 503);
  assert.equal((await e.post({ action: 'show', scene: 'A' })).status, 503);
});

test('image paste routes: a stalled upload hits a deadline and an aborted one frees the slot', async () => {
  const e = await routeEnv({ readDeadlineMs: 60 });
  const png = makePng();
  const stuck = new Readable({ read() {} });
  stuck.push(png.subarray(0, 10));
  const r = await e.call('POST', `${e.BASE}/upload?${e.q()}`, { stream: stuck, headers: { 'content-type': 'image/png' } });
  assert.equal(r.status, 408); assert.match(r.json.error, /[가-힣]/);
  const e2 = await routeEnv();
  const aborted = new Readable({ read() {} });
  aborted.push(png.subarray(0, 10));
  const pending = e2.call('POST', `${e2.BASE}/upload?${e2.q()}`, { stream: aborted, headers: { 'content-type': 'image/png' } }).catch(() => ({ status: 0 }));
  await new Promise((ok) => setTimeout(ok, 20));
  aborted.destroy(new Error('aborted'));
  await Promise.race([pending, new Promise((ok) => setTimeout(ok, 100))]);
  assert.equal((await e2.put(png)).status, 200, 'the client went away: the single upload slot is free again');
});

test('image paste routes: show, hide, duration, geometry and clear need the current revision', async () => {
  const e = await routeEnv();
  await e.put(makePng());
  assert.equal((await e.post({ action: 'duration', value: 15 })).json.entry.duration, 15);
  assert.equal((await e.post({ action: 'geometry', value: { anchor: 'tl', size: 25 } })).json.entry.size, 25);
  assert.equal((await e.post({ action: 'hide' })).json.entry.state, 'hidden');
  assert.equal((await e.post({ action: 'show' })).json.entry.state, 'shown');
  const stale = await e.post({ action: 'hide', rev: 1 });
  assert.equal(stale.status, 409); assert.equal(stale.json.conflict, true);
  assert.equal((await e.post({ action: 'explode' })).status, 400);
  assert.equal((await e.post({ action: 'duration', value: 7 })).status, 400);
  assert.equal((await e.post({}, { raw: '{nope' })).status, 400);
  assert.equal((await e.post({}, { raw: JSON.stringify({ pad: 'x'.repeat(10000) }) })).status, 413);
  const cleared = await e.post({ action: 'clear' });
  assert.equal(cleared.status, 200); assert.equal(cleared.json.entry, null);
  assert.equal(e.ip.status().usage.count, 0);
});

test('image paste routes: the picture file is only for a loopback Browser Source and only while visible on Program', async () => {
  const e = await routeEnv();
  const png = makePng({ w: 12, h: 9 });
  await e.put(png);
  const src = e.ip.runtimeLayer().opts.src;
  const ok = await e.call('GET', src);
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.headers['content-type'], ok.headers['x-content-type-options']], ['image/png', 'nosniff']);
  assert.match(ok.headers['cache-control'], /no-store/);
  assert.equal(String(ok.headers['content-length']), String(png.length));
  assert.ok(ok.body.equals(png));
  assert.equal((await e.call('GET', src, { addr: '192.168.0.9' })).status, 403, 'a LAN device never gets the file');
  assert.equal((await e.call('GET', src, { addr: '100.64.1.2' })).status, 403);
  assert.equal((await e.call('GET', src, { headers: { 'x-forwarded-host': 'x' } })).status, 403, 'proxy guard');
  assert.equal((await e.call('GET', src, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await e.call('GET', src, { headers: { 'sec-fetch-site': 'same-origin' } })).status, 200);
  assert.equal((await e.call('GET', `${e.BASE}/asset/${'0'.repeat(24)}`)).status, 404);
  assert.equal((await e.call('GET', `${e.BASE}/asset/..%2Fstate`)).status, 404);
  assert.equal((await e.call('GET', `${e.BASE}/asset/`)).status, 404);
  await e.post({ action: 'hide' });
  assert.equal((await e.call('GET', src)).status, 404, 'hidden');
  await e.post({ action: 'show' });
  e.observer.cut('B');
  assert.equal((await e.call('GET', src)).status, 404, 'another scene is on air');
  e.observer.cut('A');
  assert.equal((await e.call('GET', src)).status, 200);
  await e.put(makePng({ w: 3, h: 3 }));
  assert.equal((await e.call('GET', src)).status, 404, 'replaced');
  const next = e.ip.runtimeLayer().opts.src;
  await e.post({ action: 'clear' });
  assert.equal((await e.call('GET', next)).status, 404, 'cleared');
  assert.deepEqual(e.obs.calls, [], 'the whole feature never touched OBS');
});

test('image paste: A -> B -> A cut before admission is refused as stale', async () => {
  const { ip, observer } = await mkIp();
  const captured = base(ip);
  observer.cut('B');
  observer.cut('A');
  assert.throws(() => ip.begin(captured), fails(409, 'stale'));
  assert.throws(() => ip.act({ ...captured, action: 'show' }), fails(409, 'stale'));
});

test('image paste: expiry is enforced at read even before the timer fires', async () => {
  const { ip, clock } = await mkIp();
  upload(ip);
  act(ip, 'duration', 5);
  const id = idOf(ip);
  const origNow = clock.now;
  clock.now = () => origNow() + 5000;
  assert.equal(ip.asset(id), null, 'asset() enforces expiry at read');
  assert.equal(ip.runtimeLayer(), null, 'runtimeLayer() enforces expiry at read');
  assert.equal(ip.status().entry.state, 'expired', 'status() reflects expired at read');
});

test('image paste: in-flight upload blocks new admission until cancellation/cleanup completes', async () => {
  const { ip, observer } = await mkIp();
  const t1 = ip.begin(base(ip));
  observer.cut('B'); // cut invalidates t1, but t1 is still reading/decoding until end(t1)
  assert.throws(() => ip.begin(base(ip)), fails(429, 'busy'), 'busy while cancelled request is still cleaning up');
  ip.end(t1);
  const t2 = ip.begin(base(ip));
  assert.doesNotThrow(() => ip.commit(t2, IMG()));
});

test('image paste: corrupt PNG scanlines, missing PLTE, and malformed JPEG scan data are refused', async () => {
  const { inspectImage } = await imagePasteModule();
  // PNG 2x2 RGB with invalid filter byte 9 on row 1 (valid IHDR/CRC/IDAT length)
  const badFilterRaw = Buffer.from([0, 1, 2, 3, 4, 5, 6, 9, 1, 2, 3, 4, 5, 6]);
  await assert.rejects(
    inspectImage(makePng({ w: 2, h: 2, idat: zlib.deflateSync(badFilterRaw) }), 'image/png'),
    fails(400, 'corrupt'),
    'invalid PNG scanline filter byte'
  );
  // Indexed PNG (colorType 3) without PLTE chunk
  const ihdrIdx = Buffer.alloc(13);
  ihdrIdx.writeUInt32BE(2, 0); ihdrIdx.writeUInt32BE(2, 4); ihdrIdx[8] = 8; ihdrIdx[9] = 3;
  const idxPng = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', ihdrIdx),
    pngChunk('IDAT', zlib.deflateSync(Buffer.from([0, 0, 0, 0, 0, 0]))),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  await assert.rejects(inspectImage(idxPng, 'image/png'), fails(400, 'corrupt'), 'indexed PNG without PLTE');

  const realJpg = makeJpeg();
  if (realJpg) {
    assert.deepEqual(await inspectImage(realJpg, 'image/jpeg'), { mime: 'image/jpeg', w: 64, h: 48 });
    // Corrupt scan data by inserting an unstuffed 0xFF 0xC0 marker right before EOI
    const badScanJpg = Buffer.concat([realJpg.subarray(0, realJpg.length - 2), Buffer.from([0xff, 0xc0, 0x34]), Buffer.from([0xff, 0xd9])]);
    await assert.rejects(inspectImage(badScanJpg, 'image/jpeg'), fails(400, 'corrupt'), 'corrupt marker inside JPEG scan data');
  }
  const seg = (m, d) => { const b = Buffer.alloc(4 + d.length); b[0] = 0xff; b[1] = m; b.writeUInt16BE(2 + d.length, 2); d.copy(b, 4); return b; };
  const sof0 = seg(0xc0, Buffer.from([8, 0, 8, 0, 8, 1, 1, 0x11, 0]));
  const sos = seg(0xda, Buffer.from([1, 1, 0, 0, 63, 0]));
  const noTablesJpg = Buffer.concat([Buffer.from([0xff, 0xd8]), sof0, sos, Buffer.from([0x12, 0x34]), Buffer.from([0xff, 0xd9])]);
  await assert.rejects(inspectImage(noTablesJpg, 'image/jpeg'), fails(400, 'corrupt'), 'JPEG missing DQT/DHT');
});

test('image paste routes: scoped panel SSE pushes state and enforces panelAccess', async () => {
  const e = await routeEnv();
  const r = e.routes.get('GET /api/xylem/image-paste/events');
  assert.ok(r, 'SSE route registered');
  assert.equal(!!r.opts.raw, true);
  assert.equal(!!r.opts.pinFree, false);
  const denied = await e.call('GET', `${e.BASE}/events`, { addr: '8.8.8.8' });
  assert.equal(denied.status, 403);
});
