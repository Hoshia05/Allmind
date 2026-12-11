// Unit and mock SSE tests for Xylem per-scene overlay layouts (v2).
// Written test-first against HANDOFF 2026-12-02 Per-scene layouts.md.
//   node --test tools/dev/test-scene-layout.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setHost } from '../../modules/xylem/host.js';
import { Channel } from '../../modules/xylem/pack.js';
import { TextBoxes } from '../../modules/xylem/textbox.js';
import { ChristmasTree } from '../../modules/xylem/christmas-tree.js';
import {
  cleanLayer, cleanLayout, reconcileLayout, defaultLayoutFromManifest, OverlayHub, ObsSceneObserver,
} from '../../modules/xylem/overlay.js';
import { FIXTURE_IDS } from './fixtures/scene-layout-contract.mjs';

const L = (type, extra = {}) => ({
  type, name: type, script: `${type}.layer.js`, topic: type,
  defaultRect: { x: 0, y: 0, w: 1920, h: 1080, z: 10 },
  defaultVisible: true, minSize: { w: 100, h: 100 }, fit: 'contain', multi: false, ...extra,
});

const V2_MANIFEST = {
  version: '1.10.0',
  overlayLayoutVersion: 2,
  modules: [
    { id: 'roulette', name: '치즈 룰렛', layers: [L('roulette', { name: '치즈 룰렛', defaultRect: { x: 560, y: 90, w: 800, h: 900, z: 50 }, fit: 'native' })] },
    { id: 'text', name: '텍스트', layers: [L('text', { name: '텍스트', defaultRect: { x: 0, y: 0, w: 1920, h: 1080, z: 30 }, fit: 'native', multi: true })] },
    { id: 'pets', name: '화면 펫', layers: [L('pets', { name: '화면 펫', defaultVisible: false, defaultRect: { x: 0, y: 0, w: 1920, h: 1080, z: 10 } })] },
    { id: 'christmas-tree', name: '크리스마스 트리', layers: [L('christmas-tree', { name: '크리스마스 트리', defaultRect: { x: 64, y: 435, w: 420, h: 600, z: 8 }, defaultVisible: false, minSize: { w: 210, h: 300 } })] },
    { id: 'decor', name: '시즌 장식', layers: [L('decor', { name: '시즌 장식', defaultRect: { x: 0, y: 0, w: 1920, h: 1080, z: 5 }, fit: 'stretch' })] },
  ],
};

function makePack(manifest = V2_MANIFEST, version = '1.10.0') {
  const ch = () => new Channel(() => []);
  return { manifest: () => manifest, version: () => version, channel: (snap) => new Channel(snap || (() => [])), _ch: ch };
}

function makeMockObs(initial = {}) {
  const obs = new EventEmitter();
  obs.connected = initial.connected ?? true;
  obs.programScene = initial.programScene ?? FIXTURE_IDS.PROGRAM_SCENE;
  obs.scenes = initial.scenes ?? [FIXTURE_IDS.PROGRAM_SCENE, FIXTURE_IDS.INACTIVE_SCENE, FIXTURE_IDS.UNMAPPED_SCENE];
  obs.calls = [];
  obs.call = async (method, params) => {
    obs.calls.push({ method, params });
    if (initial.onCall) return initial.onCall(method, params);
    if (method === 'GetSceneList') {
      return {
        currentProgramSceneName: obs.programScene,
        scenes: obs.scenes.map((sceneName) => ({ sceneName })),
      };
    }
    if (method === 'GetCurrentProgramScene') {
      return { currentProgramSceneName: obs.programScene };
    }
    return {};
  };
  return obs;
}

function makeRes() {
  const chunks = [];
  let head = null;
  const res = {
    writeHead(status, headers) { head = { status, headers }; },
    write(chunk) { chunks.push(String(chunk)); },
    end() {},
    get head() { return head; },
    events() {
      const raw = chunks.join('');
      return raw.split('\n\n').filter((b) => b.trim() && !b.startsWith(':') && !b.startsWith('retry:')).map((block) => {
        const lines = block.split('\n');
        let event = 'message';
        let data = '';
        for (const l of lines) {
          if (l.startsWith('event:')) event = l.slice(6).trim();
          else if (l.startsWith('data:')) data += l.slice(5).trim();
        }
        return { event, data: data ? JSON.parse(data) : null };
      });
    },
    clear() { chunks.length = 0; },
  };
  const req = new EventEmitter();
  return { req, res };
}

test('v2 cleanLayer clamps rotation (-180..180 int) and preserves text binding & textPlacement', () => {
  const layer = cleanLayer({
    id: 'text:box-1',
    type: 'text-box',
    rotation: 275.4,
    binding: { boxId: '1' },
    textPlacement: { anchor: 'tc', offsetX: 10, offsetY: -20 },
  }, null);
  assert.equal(layer.rotation, 180);
  assert.deepEqual(layer.binding, { boxId: '1' });
  assert.deepEqual(layer.textPlacement, { anchor: 'tc', offsetX: 10, offsetY: -20 });

  const neg = cleanLayer({ id: 'a', type: 'roulette', rotation: -999 }, null);
  assert.equal(neg.rotation, -180);
  const defRot = cleanLayer({ id: 'a', type: 'roulette' }, null);
  assert.equal(defRot.rotation, 0);
});

test('0.56 v1 layout upgrades to v2 with identical first-render text geometry and tree allowlist conversion', () => {
  const store = {
    'overlay-layout': {
      schemaVersion: 1,
      canvas: { w: 1920, h: 1080 },
      mode: 'global',
      activeProfile: 'custom1',
      sceneMap: { Preseeded: 'custom1' },
      profiles: {
        default: {
          name: '기본 배치',
          layers: [
            { id: 'roulette', type: 'roulette', x: 500, y: 100, w: 800, h: 900, z: 50, visible: true },
            { id: 'text', type: 'text', x: 100, y: 50, w: 1600, h: 900, z: 30, visible: true, opacity: 0.85, locked: true },
            { id: 'christmas-tree', type: 'christmas-tree', x: 64, y: 435, w: 420, h: 600, z: 8, visible: true },
          ],
        },
        custom1: {
          name: '사용자1',
          layers: [
            { id: 'roulette', type: 'roulette', x: 120, y: 80, w: 700, h: 800, z: 55, visible: true },
            { id: 'text', type: 'text', x: 40, y: 20, w: 1800, h: 1000, z: 35, visible: true, opacity: 0.9, locked: false },
            { id: 'christmas-tree', type: 'christmas-tree', x: 80, y: 400, w: 420, h: 600, z: 9, visible: true },
          ],
        },
      },
    },
    textbox: {
      boxes: [
        { id: '1', name: '공지', text: '안녕', visible: true, style: { anchor: 'bc', offsetX: 0, offsetY: 80 } },
        { id: '2', name: '자막', text: '반가워', visible: false, style: { anchor: 'tc', offsetX: 10, offsetY: 20 } },
      ],
    },
    'christmas-tree': {
      enabled: false,
      sceneNames: ['채팅화면', '__proto__'],
    },
  };

  let saves = 0;
  setHost({ state: { load: (k, fb) => store[k] ?? fb, save: (k, v) => { store[k] = v; saves++; } }, assets: { read: () => null }, services: {}, dataDir: '.' });
  const textBoxes = new TextBoxes(makePack());
  const hub = new OverlayHub(makePack(), {
    load: (k, fb) => store[k] ?? fb,
    save: (k, v) => { store[k] = v; saves++; },
    saveDelay: 0,
    textBoxes,
    treeConfig: store['christmas-tree'],
  });

  const v = hub.view();
  assert.equal(v.layout.schemaVersion, 2);
  // Active custom1 from v1 was promoted to default; old default kept as recovery copy
  const defLayers = v.layout.profiles.default.layers;
  assert.equal(defLayers.find((l) => l.id === 'roulette').x, 120);
  // Grouped text template is omitted from editable view
  assert.equal(defLayers.some((l) => l.type === 'text'), false);
  // Two individual text-box layers created with upgraded rect/z/opacity/locked
  const tb1 = defLayers.find((l) => l.binding?.boxId === '1');
  const tb2 = defLayers.find((l) => l.binding?.boxId === '2');
  assert.ok(tb1 && tb2);
  assert.equal(tb1.type, 'text-box');
  assert.equal(tb1.x, 40);
  assert.equal(tb1.y, 20);
  assert.equal(tb1.w, 1800);
  assert.equal(tb1.z, 35);
  assert.equal(tb1.opacity, 0.9);
  // Preseeded v1 sceneMap is kept dormant in legacySceneMap, not active sceneMap
  assert.equal(Object.hasOwn(v.layout.sceneMap, 'Preseeded'), false);
  assert.ok(Object.hasOwn(v.layout.profiles, 'custom1'));
  // Tree allowlist converted even with master disabled: default has tree hidden, allowlist scenes have tree visible
  assert.equal(defLayers.find((l) => l.id === 'christmas-tree').visible, false);
  assert.ok(Object.hasOwn(v.layout.sceneMap, '채팅화면'));
  assert.ok(Object.hasOwn(v.layout.sceneMap, '__proto__'));
  const protoProfId = v.layout.sceneMap['__proto__'];
  assert.equal(v.layout.profiles[protoProfId].layers.find((l) => l.id === 'christmas-tree').visible, true);
  // Idempotent on restart: second hub load does not duplicate text boxes or re-migrate
  const prevSaves = saves;
  const hub2 = new OverlayHub(makePack(), {
    load: (k, fb) => store[k] ?? fb,
    save: (k, v) => { store[k] = v; saves++; },
    saveDelay: 0,
    textBoxes,
    treeConfig: store['christmas-tree'],
  });
  assert.equal(hub2.view().layout.profiles.default.layers.filter((l) => l.type === 'text-box').length, 2);
  assert.equal(saves, prevSaves);
});

test('OBS scene observer: Program cut snaps layout with zero writes, late replies ignored, rename & collision handled', async () => {
  let resolveLate;
  const obs = makeMockObs({
    programScene: '채팅화면',
    scenes: ['채팅화면', '게임화면', '대기화면'],
    onCall: (method) => {
      if (method === 'GetSceneList') {
        return new Promise((r) => { resolveLate = () => r({ currentProgramSceneName: '대기화면', scenes: [{ sceneName: '대기화면' }] }); });
      }
      return { currentProgramSceneName: '채팅화면' };
    },
  });
  const store = {};
  let saves = 0;
  setHost({ state: { load: (k, fb) => store[k] ?? fb, save: (k, v) => { store[k] = v; saves++; } }, assets: { read: () => null }, services: {}, dataDir: '.' });
  const textBoxes = new TextBoxes(makePack());
  const hub = new OverlayHub(makePack(), {
    load: (k, fb) => store[k] ?? fb,
    save: (k, v) => { store[k] = v; saves++; },
    saveDelay: 0,
    obs,
    textBoxes,
  });

  // Seed scenes via SceneListChanged, then trigger a slow GetSceneList refresh
  obs.emit('SceneListChanged', { scenes: [{ sceneName: '채팅화면' }, { sceneName: '게임화면' }, { sceneName: '대기화면' }] });
  const rev0 = hub.view().revision;
  const c1 = hub.sceneLayout({ scene: '채팅화면', action: 'copy', sourceProfile: 'default', revision: rev0 });
  const c2 = hub.sceneLayout({ scene: '게임화면', action: 'copy', sourceProfile: 'default', revision: c1.revision });
  const savesBeforeProgram = saves;

  hub.observer.refresh();
  // Newer Program event arrives before GetSceneList resolves
  obs.emit('CurrentProgramSceneChanged', { sceneName: '게임화면' });
  assert.equal(hub.view().layout.activeProfile, c2.profile.id);
  // Late GetSceneList reply must NOT override newer event
  resolveLate?.();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(hub.view().layout.activeProfile, c2.profile.id);

  // Repeated Program switches cause ZERO writes
  obs.emit('CurrentProgramSceneChanged', { sceneName: '대기화면' });
  assert.equal(hub.view().layout.activeProfile, 'default');
  obs.emit('CurrentProgramSceneChanged', { sceneName: '채팅화면' });
  assert.equal(hub.view().layout.activeProfile, c1.profile.id);
  assert.equal(saves, savesBeforeProgram);

  // Scene rename carries mapping to new name even on collision
  obs.emit('SceneNameChanged', { oldSceneName: '채팅화면', sceneName: '게임화면' });
  assert.equal(hub.view().layout.sceneMap['게임화면'], c1.profile.id);
  assert.equal(Object.hasOwn(hub.view().layout.sceneMap, '채팅화면'), false);
  // The displaced profile no scene maps to any more is reclaimed (bug hunt 2026-12-11, BH9)
  assert.equal(Object.hasOwn(hub.view().layout.profiles, c2.profile.id), false);

  // Disconnect switches live SSE clients back to default
  const live = makeRes();
  hub.attach(live.req, live.res, new URL('http://localhost/api/xylem/overlay/events'));
  obs.emit('CurrentProgramSceneChanged', { sceneName: '게임화면' });
  assert.equal(hub.activeLayout().profile, c1.profile.id);
  live.res.clear();
  obs.emit('disconnected');
  const discEvs = live.res.events();
  assert.ok(discEvs.some((e) => e.event === 'layout' && e.data.profile === 'default'));
});

test('SSE connect order (hello -> layout -> targeted topic), shared text hydration, and preview isolation', () => {
  const store = {};
  setHost({ state: { load: (k, fb) => store[k] ?? fb, save: (k, v) => { store[k] = v; } }, assets: { read: () => null }, services: {}, dataDir: '.' });
  const textBoxes = new TextBoxes(makePack());
  const box2 = textBoxes.add();
  const hub = new OverlayHub(makePack(), {
    load: (k, fb) => store[k] ?? fb,
    save: (k, v) => { store[k] = v; },
    saveDelay: 0,
    textBoxes,
  });
  hub.registerTopic('text', textBoxes.ch, { previewChannel: textBoxes.pv });

  // Hide second text box in default initially
  const layers = hub.activeLayout().layers;
  const tb1 = layers.find((l) => l.binding?.boxId === '1');
  const tb2 = layers.find((l) => l.binding?.boxId === box2.id);
  hub.patchLayer(tb2.id, { visible: false }, 'default');

  const live = makeRes();
  hub.attach(live.req, live.res, new URL('http://localhost/api/xylem/overlay/events'));
  const evs = live.res.events();
  assert.equal(evs[0].event, 'hello');
  assert.equal(evs[0].data.schemaVersion, 2);
  assert.equal(evs[1].event, 'layout');
  assert.ok(evs.slice(2).every((e) => e.event === 'topic'));
  assert.equal(textBoxes.ch.size, 1);

  // Preview client for another profile does NOT count as live overlay
  const prev = makeRes();
  hub.attachPreview(prev.req, prev.res, new URL('http://localhost/api/xylem/overlay/preview-events?profile=missing'));
  const prevEvs = prev.res.events();
  assert.equal(prevEvs[0].event, 'hello');
  assert.equal(prevEvs[1].event, 'layout');
  assert.equal(prevEvs[1].data.profile, null);
  assert.deepEqual(prevEvs[1].data.layers, []);
  assert.equal(textBoxes.ch.size, 1);

  // ?only=text expands to all visible text-box layers in v2
  const onlyText = makeRes();
  hub.attach(onlyText.req, onlyText.res, new URL('http://localhost/api/xylem/overlay/events?only=text'));
  const onlyEvs = onlyText.res.events();
  assert.ok(onlyEvs.some((e) => e.event === 'topic' && e.data.topic === 'text' && e.data.layerId === tb1.id));
  assert.equal(onlyEvs.some((e) => e.event === 'topic' && e.data.layerId === tb2.id), false);

  // Showing tb2 on live profile emits layout first, then targeted topic hydration with layerId
  live.res.clear();
  onlyText.res.clear();
  hub.patchLayer(tb2.id, { visible: true }, 'default');
  const after = live.res.events();
  assert.equal(after[0].event, 'layout');
  const targeted = after.find((e) => e.event === 'topic' && e.data.topic === 'text' && e.data.layerId === tb2.id);
  assert.ok(targeted);
  assert.ok(onlyText.res.events().some((e) => e.event === 'topic' && e.data.topic === 'text' && e.data.layerId === tb2.id));
});

test('Mutation validation: stale revision, retired profile ID, atomic bulk rejection, global hide, text removal & reused ID', async () => {
  const store = {};
  setHost({ state: { load: (k, fb) => store[k] ?? fb, save: (k, v) => { store[k] = v; } }, assets: { read: () => null }, services: {}, dataDir: '.' });
  const textBoxes = new TextBoxes(makePack());
  const hub = new OverlayHub(makePack(), {
    load: (k, fb) => store[k] ?? fb,
    save: (k, v) => { store[k] = v; },
    saveDelay: 0,
    obs: makeMockObs(),
    textBoxes,
  });
  await new Promise((r) => setTimeout(r, 0));

  const rev1 = hub.view().revision;
  const copy = hub.sceneLayout({ scene: '게임화면', action: 'copy', sourceProfile: 'default', revision: rev1 });
  const oldId = copy.profile.id;
  // Stale revision rejected
  assert.throws(() => hub.patchLayer('roulette', { x: 10 }, oldId, rev1), /새로 고친|바뀌었어요/);

  // Replace creates fresh profile ID and retires old one
  const rep = hub.sceneLayout({ scene: '게임화면', action: 'copy', sourceProfile: 'default', replace: true, revision: copy.revision });
  assert.notEqual(rep.profile.id, oldId);
  assert.throws(() => hub.patchLayer('roulette', { x: 10 }, oldId, rep.revision), /없어요/);

  // Atomic bulk rejection: invalid rotation in second item leaves first item untouched
  const beforeX = hub.view().layout.profiles[rep.profile.id].layers.find((l) => l.id === 'roulette').x;
  assert.throws(() => hub.setLayers([
    { id: 'roulette', x: 777 },
    { id: 'pets', rotation: 'bad' },
  ], rep.profile.id, rep.revision), /숫자|각도/);
  assert.equal(hub.view().layout.profiles[rep.profile.id].layers.find((l) => l.id === 'roulette').x, beforeX);

  // Global hide rejects text & decor, accepts christmas-tree and preserves saved layout eye
  assert.throws(() => hub.setLayerGlobal('decor', true, rep.revision), /시즌 장식|전체/);
  const g1 = hub.setLayerGlobal('christmas-tree', true, rep.revision);
  assert.ok(g1.hiddenLayers.includes('christmas-tree'));
  // a layer no profile has is refused in Korean and never grows hiddenLayers (an unbounded list in the saved file otherwise)
  assert.throws(() => hub.setLayerGlobal('no-such-layer', true, g1.revision), /그 레이어가 없어요/);
  assert.deepEqual(hub.view().layout.hiddenLayers, g1.hiddenLayers);

  // Text box removal & reused public ID gets a fresh persistent layoutKey
  const b2 = textBoxes.add();
  assert.ok(b2.layoutKey);
  hub.syncTextBoxes();
  const layer2 = hub.view().layout.profiles.default.layers.find((l) => l.binding?.boxId === b2.id);
  assert.ok(layer2);
  assert.equal(layer2.id, `text:${b2.layoutKey}`);
  textBoxes.remove(b2.id);
  hub.syncTextBoxes();
  assert.equal(hub.view().layout.profiles.default.layers.some((l) => l.id === layer2.id), false);
  const b2Reused = textBoxes.add();
  assert.equal(b2Reused.id, b2.id);
  assert.notEqual(b2Reused.layoutKey, b2.layoutKey);
  hub.syncTextBoxes();
  const layer2New = hub.view().layout.profiles.default.layers.find((l) => l.binding?.boxId === b2Reused.id);
  assert.ok(layer2New);
  assert.notEqual(layer2New.id, layer2.id);

  // Non-boolean hidden on setLayerGlobal is rejected
  assert.throws(() => hub.setLayerGlobal('christmas-tree', 'yes', hub.view().revision), /true|false/);
});

test('Tree migration uses true when v1 layout lacked tree, and text migration preserves grouped layer index for equal-z ties', () => {
  const store = {
    'overlay-layout': {
      schemaVersion: 1,
      activeProfile: 'default',
      profiles: {
        default: {
          name: '기본 배치',
          layers: [
            { id: 'roulette', type: 'roulette', z: 30, visible: true },
            { id: 'text', type: 'text', z: 30, visible: true },
            { id: 'pets', type: 'pets', z: 30, visible: true },
          ],
        },
      },
    },
    textbox: {
      boxes: [
        { id: '1', name: '공지', text: '안녕', visible: true },
        { id: '2', name: '자막', text: '반가워', visible: true },
      ],
    },
    'christmas-tree': {
      enabled: true,
      sceneNames: ['대기화면'],
    },
  };
  setHost({ state: { load: (k, fb) => store[k] ?? fb, save: (k, v) => { store[k] = v; } }, assets: { read: () => null }, services: {}, dataDir: '.' });
  const textBoxes = new TextBoxes(makePack());
  const hub = new OverlayHub(makePack(), {
    load: (k, fb) => store[k] ?? fb,
    save: (k, v) => { store[k] = v; },
    saveDelay: 0,
    textBoxes,
    treeConfig: store['christmas-tree'],
  });
  const v = hub.view();
  const waitId = v.layout.sceneMap['대기화면'];
  assert.ok(waitId);
  // Raw v1 lacked christmas-tree, so 0.56 default (true) must carry over to migrated allowlist scene
  assert.equal(v.layout.profiles[waitId].layers.find((l) => l.id === 'christmas-tree').visible, true);
  assert.equal(v.layout.profiles.default.layers.find((l) => l.id === 'christmas-tree').visible, false);
  // Text-box layers appear between roulette and pets (grouped layer's original position)
  const ids = v.layout.profiles.default.layers.map((l) => l.id);
  const rIdx = ids.indexOf('roulette');
  const pIdx = ids.indexOf('pets');
  const t1Idx = ids.indexOf('text:box-1');
  const t2Idx = ids.indexOf('text:box-2');
  assert.ok(rIdx < t1Idx && t1Idx < t2Idx && t2Idx < pIdx, `expected roulette < t1 < t2 < pets, got ${ids.join(',')}`);
});

test('Legacy omitted-profile writes target default even when another scene is live, and profile capacity rejection leaves state clean', async () => {
  const store = {
    'overlay-layout': {
      schemaVersion: 2,
      activeProfile: 'default',
      sceneMap: { '채팅화면': 'scene-chat' },
      profiles: {
        default: { name: '기본 배치', layers: [{ id: 'roulette', type: 'roulette', x: 560, y: 90, w: 800, h: 900, z: 50, visible: true }] },
        'scene-chat': { name: '채팅화면', layers: [{ id: 'roulette', type: 'roulette', x: 100, y: 100, w: 800, h: 900, z: 50, visible: true }] },
      },
    },
  };
  for (let i = 2; i < 128; i++) {
    store['overlay-layout'].profiles[`extra-${i}`] = { name: `예비 ${i}`, layers: [{ id: 'roulette', type: 'roulette', x: 560, y: 90, w: 800, h: 900, z: 50, visible: true }] };
  }
  setHost({ state: { load: (k, fb) => store[k] ?? fb, save: (k, v) => { store[k] = v; } }, assets: { read: () => null }, services: {}, dataDir: '.' });
  const obs = makeMockObs({ programScene: '채팅화면', scenes: ['채팅화면', '대기화면'] });
  const hub = new OverlayHub(makePack(), {
    load: (k, fb) => store[k] ?? fb,
    save: (k, v) => { store[k] = v; },
    saveDelay: 0,
    obs,
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(hub.activeLayout().profile, 'scene-chat');

  // Omitted profile on patchLayer, setLayers, reset targets default, NOT live scene-chat
  hub.patchLayer('roulette', { x: 222 });
  assert.equal(hub.view().layout.profiles.default.layers.find((l) => l.id === 'roulette').x, 222);
  assert.equal(hub.view().layout.profiles['scene-chat'].layers.find((l) => l.id === 'roulette').x, 100);

  hub.setLayers([{ id: 'roulette', y: 333 }]);
  assert.equal(hub.view().layout.profiles.default.layers.find((l) => l.id === 'roulette').y, 333);
  assert.equal(hub.view().layout.profiles['scene-chat'].layers.find((l) => l.id === 'roulette').y, 100);

  hub.reset('roulette');
  assert.equal(hub.view().layout.profiles.default.layers.find((l) => l.id === 'roulette').x, 560);
  assert.equal(hub.view().layout.profiles['scene-chat'].layers.find((l) => l.id === 'roulette').x, 100);

  // Profile capacity (128) rejection on unmapped scene leaves sceneMap and profiles unchanged
  const revBefore = hub.view().revision;
  assert.throws(() => hub.sceneLayout({ scene: '대기화면', action: 'copy', sourceProfile: 'default', revision: revBefore }), /128개/);
  assert.equal(Object.hasOwn(hub.view().layout.sceneMap, '대기화면'), false);
  assert.equal(Object.keys(hub.view().layout.profiles).length, 128);
});

test('Old-pack fallback serves grouped text, legacy tree eye (true), rejects writes, and switching back to v2 restores all v2 data', () => {
  const store = {
    'christmas-tree': { enabled: true, sceneNames: ['채팅화면'] },
  };
  let packVer = '1.10.0';
  let curManifest = V2_MANIFEST;
  const V1_MANIFEST = {
    version: '1.9.0',
    modules: V2_MANIFEST.modules.map((m) => (m.id === 'text' ? { ...m, layers: m.layers.map((l) => ({ ...l, multi: false })) } : m)),
  };
  const pack = {
    manifest: () => curManifest,
    version: () => packVer,
    channel: (snap) => new Channel(snap || (() => [])),
  };
  setHost({ state: { load: (k, fb) => store[k] ?? fb, save: (k, v) => { store[k] = v; } }, assets: { read: () => null }, services: {}, dataDir: '.' });
  const textBoxes = new TextBoxes(pack);
  const hub = new OverlayHub(pack, {
    load: (k, fb) => store[k] ?? fb,
    save: (k, v) => { store[k] = v; },
    saveDelay: 0,
    obs: makeMockObs({ programScene: '채팅화면', scenes: ['채팅화면', '게임화면'] }),
    textBoxes,
    treeConfig: store['christmas-tree'],
  });

  // v2 state initially: migrated tree scene in sceneMap, default tree eye false
  const v2Initial = hub.view();
  assert.equal(v2Initial.layout.schemaVersion, 2);
  assert.ok(Object.hasOwn(v2Initial.layout.sceneMap, '채팅화면'));
  assert.equal(v2Initial.layout.profiles.default.layers.find((l) => l.id === 'christmas-tree').visible, false);

  // Switch to v1 pack explicitly
  packVer = '1.9.0';
  curManifest = V1_MANIFEST;
  const v1Active = hub.activeLayout();
  assert.equal(v1Active.profile, 'default');
  assert.ok(v1Active.layers.some((l) => l.type === 'text'), 'grouped text template served in v1 fallback');
  assert.equal(v1Active.layers.some((l) => l.type === 'text-box'), false);
  assert.equal(v1Active.layers.find((l) => l.id === 'christmas-tree').visible, true, 'v1 fallback restores 0.56 default tree eye=true');
  assert.throws(() => hub.patchLayer('roulette', { x: 10 }), /기본 팩/);

  // Switch back to v2 pack: v2 sceneMap, profiles, and tree visibility are intact
  packVer = '1.10.0';
  curManifest = V2_MANIFEST;
  const v2Restored = hub.view();
  assert.equal(v2Restored.layout.schemaVersion, 2);
  assert.ok(Object.hasOwn(v2Restored.layout.sceneMap, '채팅화면'));
  assert.equal(v2Restored.layout.profiles.default.layers.find((l) => l.id === 'christmas-tree').visible, false);
  assert.ok(v2Restored.layout.profiles.default.layers.some((l) => l.type === 'text-box'));
});

test('ChristmasTree with deferObsProgram: true skips GetSceneList and GetCurrentProgramScene on connected', async () => {
  const obs = new EventEmitter();
  obs.connected = false;
  obs.calls = [];
  obs.call = async (method) => {
    obs.calls.push(method);
    if (method === 'GetStreamStatus') return { outputActive: true };
    return {};
  };
  new ChristmasTree({
    obs,
    channel: (snap) => new Channel(snap),
    load: () => ({}),
    save: () => {},
    deferObsProgram: true,
  });
  obs.connected = true;
  obs.emit('connected');
  await new Promise((r) => setImmediate(r));
  assert.ok(obs.calls.includes('GetStreamStatus'), 'GetStreamStatus should be called');
  assert.equal(obs.calls.includes('GetSceneList'), false, 'GetSceneList should NOT be called when deferObsProgram is true');
  assert.equal(obs.calls.includes('GetCurrentProgramScene'), false, 'GetCurrentProgramScene should NOT be called when deferObsProgram is true');
});

// ---------- Program layout switches at the cut, not when OBS finishes the transition ----------
// OBS sends CurrentProgramSceneChanged when a transition ENDS, so with a 300 ms fade or a 1-2 s stinger the layout used to
// change that long after the picture did. SceneTransitionStarted carries no scene name; GetCurrentProgramScene then
// answers with the destination, so the observer asks at the start of every transition.
test('Program layout follows SceneTransitionStarted without waiting for CurrentProgramSceneChanged', async () => {
  const obs = makeMockObs({ programScene: '채팅화면' });
  const hub = new OverlayHub(makePack(), { load: () => null, save: () => {}, saveDelay: 0, obs, textBoxes: new TextBoxes({ channel: () => new Channel(() => []) }) });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(hub.observer.programScene, '채팅화면');
  const seen = [];
  hub.observer.on('program', (s) => seen.push(s));

  // the transition starts: OBS already reports the destination, the end event is still pending
  obs.programScene = '게임화면';
  obs.emit('SceneTransitionStarted', { transitionName: 'Fade' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(hub.observer.programScene, '게임화면', 'switched at the start of the transition');
  assert.deepEqual(seen, ['게임화면']);
  // the end event repeats the scene: nothing changes, no second program event
  obs.emit('CurrentProgramSceneChanged', { sceneName: '게임화면' });
  assert.deepEqual(seen, ['게임화면']);
});

test('Transition start changes nothing when OBS still reports the old Program scene (Studio Mode preview, same scene)', async () => {
  const obs = makeMockObs({ programScene: '채팅화면' });
  const hub = new OverlayHub(makePack(), { load: () => null, save: () => {}, saveDelay: 0, obs, textBoxes: new TextBoxes({ channel: () => new Channel(() => []) }) });
  await new Promise((r) => setTimeout(r, 5));
  const seen = [];
  hub.observer.on('program', (s) => seen.push(s));
  obs.emit('SceneTransitionStarted', { transitionName: 'Fade' });  // GetCurrentProgramScene still says 채팅화면
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seen, []);
  assert.equal(hub.observer.programScene, '채팅화면');
});

test('A late GetCurrentProgramScene reply from a transition start never overrides a newer Program event or a disconnect', async () => {
  let release;
  const obs = makeMockObs({ programScene: '채팅화면' });
  const base = obs.call;
  obs.call = async (method, params) => {
    if (method === 'GetCurrentProgramScene' && obs.slow) { await new Promise((r) => { release = r; }); return { currentProgramSceneName: '게임화면' }; }
    return base(method, params);
  };
  const hub = new OverlayHub(makePack(), { load: () => null, save: () => {}, saveDelay: 0, obs, textBoxes: new TextBoxes({ channel: () => new Channel(() => []) }) });
  await new Promise((r) => setTimeout(r, 5));
  obs.slow = true;
  obs.emit('SceneTransitionStarted', {});
  obs.emit('CurrentProgramSceneChanged', { sceneName: '대기화면' });   // a newer event wins
  release();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(hub.observer.programScene, '대기화면');
  obs.emit('SceneTransitionStarted', {});
  obs.emit('disconnected');
  release();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(hub.observer.programScene, null);
});

// Two quick transition starts used to share one generation: an older GetCurrentProgramScene reply that landed after the newer one
// replaced the newer layout until the authoritative CurrentProgramSceneChanged arrived.
test('Overlapping transition starts: only the latest reply applies, an older late reply is ignored', async () => {
  const waiting = [];
  const obs = makeMockObs({ programScene: '채팅화면' });
  const base = obs.call;
  obs.call = (method, params) => {
    if (method === 'GetCurrentProgramScene' && obs.slow) return new Promise((r) => waiting.push(r));
    return base(method, params);
  };
  const hub = new OverlayHub(makePack(), { load: () => null, save: () => {}, saveDelay: 0, obs, textBoxes: new TextBoxes({ channel: () => new Channel(() => []) }) });
  await new Promise((r) => setTimeout(r, 5));
  const seen = [];
  hub.observer.on('program', (s) => seen.push(s));
  obs.slow = true;
  obs.emit('SceneTransitionStarted', {});   // B
  obs.emit('SceneTransitionStarted', {});   // C
  assert.equal(waiting.length, 2);
  waiting[1]({ currentProgramSceneName: '대기화면' });   // C answers first
  waiting[0]({ currentProgramSceneName: '게임화면' });   // the older B reply arrives late
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seen, ['대기화면']);
  assert.equal(hub.observer.programScene, '대기화면');
  obs.emit('CurrentProgramSceneChanged', { sceneName: '대기화면' });   // authoritative event: no change
  assert.deepEqual(seen, ['대기화면']);
});

// A Studio Mode T-bar take that is dragged back: OBS restores the source scene but sends no CurrentProgramSceneChanged (and no
// SceneTransitionEnded; reproduced on OBS 31.1.0 / obs-websocket 5.6.2). The speculative layout must roll back by re-querying.
test('Cancelled manual take: layout returns to the source scene with no Program event', async () => {
  ObsSceneObserver.reconcileMs = 15;
  const obs = makeMockObs({ programScene: '채팅화면' });
  const hub = new OverlayHub(makePack(), { load: () => null, save: () => {}, saveDelay: 0, obs, textBoxes: new TextBoxes({ channel: () => new Channel(() => []) }) });
  await new Promise((r) => setTimeout(r, 5));
  const seen = [];
  hub.observer.on('program', (s) => seen.push(s));
  obs.programScene = '게임화면';                       // T-bar held: OBS already reports the destination
  obs.emit('SceneTransitionStarted', { transitionName: 'Fade' });
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seen, ['게임화면']);
  await new Promise((r) => setTimeout(r, 60));          // still held: stays on the destination
  assert.equal(hub.observer.programScene, '게임화면');
  obs.programScene = '채팅화면';                       // dragged back: OBS rolls back silently
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(hub.observer.programScene, '채팅화면');
  assert.deepEqual(seen, ['게임화면', '채팅화면']);
  const calls = obs.calls.length;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(obs.calls.length, calls, 'polling stopped once the source scene is back');
});

test('SceneTransitionEnded / VideoEnded re-query Program; a Program event stops the reconcile polling', async () => {
  ObsSceneObserver.reconcileMs = 15;
  const obs = makeMockObs({ programScene: '채팅화면' });
  const hub = new OverlayHub(makePack(), { load: () => null, save: () => {}, saveDelay: 0, obs, textBoxes: new TextBoxes({ channel: () => new Channel(() => []) }) });
  await new Promise((r) => setTimeout(r, 5));
  obs.programScene = '게임화면';
  obs.emit('SceneTransitionStarted', {});
  await new Promise((r) => setTimeout(r, 5));
  obs.programScene = '대기화면';                       // OBS moved on without a Program event reaching us
  obs.emit('SceneTransitionEnded', {});
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(hub.observer.programScene, '대기화면');
  obs.programScene = '채팅화면';
  obs.emit('SceneTransitionVideoEnded', {});
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(hub.observer.programScene, '채팅화면');
  obs.emit('CurrentProgramSceneChanged', { sceneName: '채팅화면' });   // authoritative: polling stops
  const calls = obs.calls.length;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(obs.calls.length, calls);
});

// Review round 3 (real OBS 31.1.0): connect mid-hold, bounded polling, transient query failure.
const settle = (ms) => new Promise((r) => setTimeout(r, ms));
const quickPoll = () => { ObsSceneObserver.reconcileMs = 10; ObsSceneObserver.reconcileWindowMs = 200; };
const mkHub = (obs) => new OverlayHub(makePack(), { load: () => null, save: () => {}, saveDelay: 0, obs, textBoxes: new TextBoxes({ channel: () => new Channel(() => []) }) });

test('Connecting mid-hold: the first snapshot is tentative, a silent rollback is still picked up', async () => {
  quickPoll();
  const obs = makeMockObs({ programScene: '게임화면', connected: false });   // held T-bar: OBS already reports the destination
  const hub = mkHub(obs);
  obs.connected = true;
  obs.emit('connected');
  await settle(30);
  assert.equal(hub.observer.programScene, '게임화면');
  obs.programScene = '채팅화면';                       // dragged back, no event
  await settle(100);
  assert.equal(hub.observer.programScene, '채팅화면');
});

test('Reconnect mid-hold behaves the same', async () => {
  quickPoll();
  const obs = makeMockObs({ programScene: '채팅화면' });
  const hub = mkHub(obs);
  await settle(20);
  obs.connected = false; obs.emit('disconnected');
  obs.programScene = '게임화면';
  obs.connected = true; obs.emit('connected');
  await settle(30);
  assert.equal(hub.observer.programScene, '게임화면');
  obs.programScene = '채팅화면';
  await settle(100);
  assert.equal(hub.observer.programScene, '채팅화면');
});

test('Polling is bounded when OBS keeps answering an unconfirmed scene and no Program event comes', async () => {
  quickPoll();
  const obs = makeMockObs({ programScene: '채팅화면' });
  const hub = mkHub(obs);
  await settle(20);
  obs.programScene = '게임화면';
  obs.emit('SceneTransitionStarted', {});
  obs.emit('SceneTransitionEnded', {});
  obs.emit('SceneTransitionVideoEnded', {});
  await settle(400);                                    // well past the 200 ms window
  const calls = obs.calls.length;
  await settle(150);
  assert.equal(obs.calls.length, calls, 'no requests after the window');
  assert.equal(hub.observer.programScene, '게임화면', 'settles on the last answer');
  assert.equal(hub.observer._pollTimer, null);
});

test('A rejected rollback query is retried instead of giving up', async () => {
  quickPoll();
  const obs = makeMockObs({ programScene: '채팅화면' });
  const base = obs.call;
  let fail = 0;
  obs.call = (method, params) => (method === 'GetCurrentProgramScene' && fail > 0 && fail-- ? Promise.reject(new Error('timeout')) : base(method, params));
  const hub = mkHub(obs);
  await settle(20);
  obs.programScene = '게임화면';
  obs.emit('SceneTransitionStarted', {});
  await settle(30);
  assert.equal(hub.observer.programScene, '게임화면');
  obs.programScene = '채팅화면';
  fail = 2;                                             // the next two queries are rejected
  await settle(120);
  assert.equal(hub.observer.programScene, '채팅화면');
});

test('Connect polling sends no query at the deadline, even if the scene list arrived late', async (t) => {
  quickPoll();
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const obs = makeMockObs({ connected: false });
  const call = obs.call;
  let finishSnapshot;
  obs.call = (method, params) => {
    if (method === 'GetSceneList') return new Promise((resolve) => { finishSnapshot = resolve; });
    return call(method, params);
  };
  const observer = new ObsSceneObserver(obs);

  obs.connected = true;
  obs.emit('connected');
  t.mock.timers.tick(190);
  finishSnapshot({ currentProgramSceneName: FIXTURE_IDS.PROGRAM_SCENE, scenes: obs.scenes });
  await Promise.resolve();
  assert.equal(observer.programScene, FIXTURE_IDS.PROGRAM_SCENE);
  t.mock.timers.tick(10);
  assert.deepEqual(obs.calls, [], 'the scheduled poll must not send at the 200 ms deadline');
});
