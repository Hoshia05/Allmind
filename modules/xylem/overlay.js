// The unified overlay (docs/plans/unified-overlay.md + per-scene layouts v2):
// ONE OBS browser source (/xylem/overlay.html, 1920×1080) shows every Xylem overlay feature as a "layer".
// Per-scene profiles, rotation, global hiddenLayers, and individual text-box bindings live here.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { loadState, saveState } from './host.js';
import { isDirectLoopback } from './image-paste.js';

const ID_RE = /^[a-z0-9][a-z0-9:_-]{0,47}$/i;
const FITS = ['contain', 'cover', 'stretch', 'native'];
const ANCHORS = ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br'];
const CANVAS = { w: 1920, h: 1080 };
const OPTS_MAX = 4096; // serialized bytes per layer
const MAX_PROFILES = 128;
const MAX_SCENE_MAP = 100;
const SCHEMA = 2;
const DEFAULT_PROFILE = 'default';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const own = (obj, key) => (isObj(obj) && typeof key === 'string' && Object.hasOwn(obj, key) ? obj[key] : undefined);
const setOwn = (obj, key, value) => Object.defineProperty(obj, key, { value, enumerable: true, configurable: true, writable: true });

const clampInt = (v, lo, hi, d) => {
  if (v === null || v === undefined || typeof v === 'boolean' || typeof v === 'object') return d;
  if (typeof v === 'string' && v.trim() === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};

export const LAYOUT_ERRORS = Object.freeze({
  STALE_REVISION: '다른 곳에서 배치가 바뀌었어요. 새로 고친 뒤 다시 시도해 주세요',
  PROFILE_NOT_FOUND: '그 배치가 없어요',
  LAYER_NOT_FOUND: '그 레이어가 없어요',
  INVALID_ROTATION: '회전 각도는 -180에서 180 사이의 정수여야 해요',
  INVALID_TEXT_PLACEMENT: '텍스트 위치 설정이 올바르지 않아요',
  SCENE_NOT_FOUND: '현재 OBS에 없는 장면이에요',
  SCENE_ALREADY_MAPPED: '이미 장면 배치가 있어요. 덮어쓰려면 확인해 주세요',
  SCENE_MAP_CAPACITY: '장면 배치는 최대 100개까지 만들 수 있어요',
  PROFILE_CAPACITY: '배치는 최대 128개까지 만들 수 있어요',
  GLOBAL_USE_FEATURE_SWITCH: '텍스트와 시즌 장식은 각 기능의 전체 켜기/끄기를 사용해 주세요',
  LEGACY_PACK_WRITE: '예전 오버레이 팩에서는 배치를 바꿀 수 없어요. 기본 팩으로 전환해 주세요',
});

// manifest.json modules[].layers[] → Map(type → definition)
export function layerDefs(manifest) {
  const defs = new Map();
  for (const m of manifest?.modules || []) {
    for (const l of Array.isArray(m.layers) ? m.layers : []) {
      if (!l?.type || defs.has(l.type)) continue;
      defs.set(l.type, { ...l, moduleId: m.id, name: l.name || m.name || l.type });
    }
  }
  return defs;
}

function defaultLayer(def) {
  const r = def.defaultRect || {};
  return cleanLayer({
    id: def.type, type: def.type, label: def.name, x: r.x ?? 0, y: r.y ?? 0, w: r.w ?? CANVAS.w, h: r.h ?? CANVAS.h, z: r.z ?? 10,
    rotation: 0, visible: def.defaultVisible ?? true, opacity: 1, locked: false, fit: def.fit, opts: def.defaultOpts || {},
  }, def);
}

function cleanTextPlacement(tp) {
  if (tp === null || tp === undefined) return null;
  if (!isObj(tp)) return null;
  const anchor = ANCHORS.includes(tp.anchor) ? tp.anchor : 'bc';
  return {
    anchor,
    offsetX: clampInt(tp.offsetX, -CANVAS.w, CANVAS.w, 0),
    offsetY: clampInt(tp.offsetY, -CANVAS.h, CANVAS.h, 80),
  };
}

// One layer, validated. `def` = its manifest definition (null for a type this pack doesn't know: kept as is, never dropped);
// `old` = the previous value, which fills in whatever `input` leaves out or gets wrong.
export function cleanLayer(input, def = null, old = null) {
  const b = { ...(old || {}), ...(input || {}) };
  const id = String(b.id ?? '');
  if (!ID_RE.test(id)) throw new Error('레이어 ID가 올바르지 않아요');
  const minW = clampInt(def?.minSize?.w, 1, CANVAS.w, 64);
  const minH = clampInt(def?.minSize?.h, 1, CANVAS.h, 64);
  const r = def?.defaultRect || {};
  const fb = (k, d) => (old && old[k] !== undefined ? old[k] : d);
  let opts = isObj(b.opts) ? b.opts : (old?.opts ?? def?.defaultOpts ?? {});
  if (!isObj(opts)) opts = {};
  let json;
  try { json = JSON.stringify(opts); } catch { json = null; }
  if (json == null || json.length > OPTS_MAX) opts = isObj(old?.opts) ? old.opts : {};
  else opts = JSON.parse(json);
  const opacity = Number(b.opacity);
  const out = {
    id,
    type: String(b.type || def?.type || id).slice(0, 48),
    label: String(b.label ?? '').trim().slice(0, 32) || def?.name || id,
    x: clampInt(b.x, -CANVAS.w, CANVAS.w, fb('x', r.x ?? 0)),
    y: clampInt(b.y, -CANVAS.h, CANVAS.h, fb('y', r.y ?? 0)),
    w: clampInt(b.w, minW, CANVAS.w, fb('w', r.w ?? CANVAS.w)),
    h: clampInt(b.h, minH, CANVAS.h, fb('h', r.h ?? CANVAS.h)),
    z: clampInt(b.z, 0, 999, fb('z', r.z ?? 10)),
    rotation: clampInt(b.rotation, -180, 180, fb('rotation', 0)),
    visible: b.visible === undefined ? (def?.defaultVisible ?? true) : !!b.visible,
    opacity: Number.isFinite(opacity) && b.opacity !== null && b.opacity !== '' ? Math.round(Math.min(1, Math.max(0, opacity)) * 100) / 100 : fb('opacity', 1),
    locked: !!b.locked,
    fit: FITS.includes(b.fit) ? b.fit : (FITS.includes(def?.fit) ? def.fit : 'contain'),
    opts,
  };
  if (out.type === 'text-box' || isObj(b.binding)) {
    const boxId = b.binding?.boxId ?? old?.binding?.boxId;
    const layoutKey = b.binding?.layoutKey ?? old?.binding?.layoutKey;
    if (boxId !== undefined && boxId !== null && String(boxId).trim()) {
      out.binding = {
        boxId: String(boxId).slice(0, 16),
        ...(layoutKey ? { layoutKey: String(layoutKey).slice(0, 32) } : {}),
      };
    }
    const rawTp = 'textPlacement' in (input || {}) ? input.textPlacement : fb('textPlacement', null);
    out.textPlacement = cleanTextPlacement(rawTp);
  }
  return out;
}

export function defaultLayoutFromManifest(manifest) {
  const layers = [...layerDefs(manifest).values()].filter((d) => !d.multi && !d.runtime).map(defaultLayer);
  return {
    schemaVersion: SCHEMA,
    canvas: { ...CANVAS },
    mode: 'global',
    activeProfile: DEFAULT_PROFILE,
    sceneMap: {},
    hiddenLayers: [],
    profiles: { [DEFAULT_PROFILE]: { name: '기본 배치', layers } },
  };
}

// Append every single-instance layer the pack declares that a profile doesn't have yet (after a pack update).
// Layers the user already has keep their coordinates.
export function reconcileLayout(doc, manifest) {
  const out = JSON.parse(JSON.stringify(doc));
  const defs = layerDefs(manifest);
  for (const p of Object.values(out.profiles)) {
    const have = new Set(p.layers.map((l) => l.id));
    p.layers = p.layers.filter((l) => !defs.get(l.type)?.runtime);
    for (const def of defs.values()) if (!def.multi && !def.runtime && !have.has(def.type)) p.layers.push(defaultLayer(def));
  }
  return out;
}

// A whole saved file, validated. Never throws: a broken profile falls back to the manifest defaults, bad layers are dropped,
// layers of a type this pack doesn't know are KEPT (a pack rollback must not wipe the user's layout work).
export function cleanLayout(input, manifest) {
  const defs = layerDefs(manifest);
  const base = isObj(input) ? input : {};
  const fresh = defaultLayoutFromManifest(manifest);
  const profiles = {};
  if (isObj(base.profiles)) {
    for (const [key, p] of Object.entries(base.profiles).slice(0, MAX_PROFILES)) {
      if (!ID_RE.test(key) || !isObj(p) || !Array.isArray(p.layers)) continue;
      const seen = new Set();
      const layers = [];
      for (const item of p.layers) {
        if (!isObj(item)) continue;
        if (defs.get(item.type)?.runtime) continue;
        let l;
        try { l = cleanLayer(item, defs.get(item.type) || null); } catch { continue; }
        if (seen.has(l.id)) continue;
        seen.add(l.id);
        layers.push(l);
      }
      setOwn(profiles, key, {
        name: String(p.name || '').trim().slice(0, 32) || (key === DEFAULT_PROFILE ? '기본 배치' : key),
        layers,
      });
    }
  }
  if (!Object.hasOwn(profiles, DEFAULT_PROFILE)) setOwn(profiles, DEFAULT_PROFILE, fresh.profiles[DEFAULT_PROFILE]);

  // One-time v1 -> v2 activeProfile promotion: if v1 had a non-default activeProfile, promote it into default
  // and keep the old default as a recovery copy.
  const isV1 = base.schemaVersion !== SCHEMA;
  if (isV1 && typeof base.activeProfile === 'string' && base.activeProfile !== DEFAULT_PROFILE && Object.hasOwn(profiles, base.activeProfile)) {
    const oldDefault = profiles[DEFAULT_PROFILE];
    const recoveryId = Object.hasOwn(profiles, 'recovery-default') ? `recovery-${crypto.randomBytes(3).toString('hex')}` : 'recovery-default';
    setOwn(profiles, recoveryId, { name: '이전 기본 배치', layers: JSON.parse(JSON.stringify(oldDefault.layers)) });
    setOwn(profiles, DEFAULT_PROFILE, { name: '기본 배치', layers: JSON.parse(JSON.stringify(profiles[base.activeProfile].layers)) });
  }

  const sceneMap = {};
  const legacySceneMap = {};
  if (isObj(base.sceneMap)) {
    const targetMap = isV1 ? legacySceneMap : sceneMap;
    for (const [k, v] of Object.entries(base.sceneMap).slice(0, MAX_SCENE_MAP)) {
      if (typeof v === 'string' && Object.hasOwn(profiles, v) && k.length > 0 && k.length <= 512) {
        setOwn(targetMap, k, v);
      }
    }
  }
  if (!isV1 && isObj(base.legacySceneMap)) {
    for (const [k, v] of Object.entries(base.legacySceneMap).slice(0, MAX_SCENE_MAP)) {
      if (typeof v === 'string' && Object.hasOwn(profiles, v) && k.length > 0 && k.length <= 512) {
        setOwn(legacySceneMap, k, v);
      }
    }
  }

  const hiddenLayers = [];
  if (Array.isArray(base.hiddenLayers)) {
    const seenH = new Set();
    for (const id of base.hiddenLayers) {
      if (typeof id === 'string' && ID_RE.test(id) && !seenH.has(id)) {
        seenH.add(id);
        hiddenLayers.push(id);
      }
    }
  }

  return reconcileLayout({
    schemaVersion: SCHEMA,
    canvas: { ...CANVAS },
    mode: Object.keys(sceneMap).length ? 'per-scene' : 'global',
    activeProfile: DEFAULT_PROFILE,
    sceneMap,
    ...(Object.keys(legacySceneMap).length ? { legacySceneMap } : {}),
    ...(typeof base.legacyTreeVisible === 'boolean' ? { legacyTreeVisible: base.legacyTreeVisible } : {}),
    hiddenLayers,
    profiles,
  }, manifest);
}

// Xylem-local OBS scene observer (separate generations for scene vs list). Poll briefly while a connection snapshot
// or transition layout is tentative (see _reconcile).
export class ObsSceneObserver extends EventEmitter {
  static reconcileMs = 500;          // first re-ask delay; backs off to 4x
  static reconcileWindowMs = 8000;   // hard bound: no re-asking later than this after the last transition event / (re)connect
  constructor(obs) {
    super();
    this.obs = obs || null;
    this.connected = !!obs?.connected;
    this.programScene = null;
    this.scenes = [];
    this._sceneGen = 0;
    this._listGen = 0;
    this._startGen = 0;   // one per SceneTransitionStarted request: only the newest reply may apply
    this._confirmed = null;   // Program scene confirmed by an event or used as a rollback target
    this._pollTimer = null;
    this._pollDeadline = 0;
    this._pollAttempts = 0;
    if (!obs) return;

    obs.on('connected', () => {
      this.connected = true;
      this.refresh();
    });
    obs.on('disconnected', () => {
      this.connected = false;
      this._stopPoll();
      this._sceneGen++;
      this._listGen++;
      const hadProgram = this.programScene !== null;
      this.programScene = null;
      this.scenes = [];
      if (hadProgram) this.emit('program', null);
      this.emit('change', this.snapshot());
    });
    obs.on('CurrentProgramSceneChanged', ({ sceneName } = {}) => {
      this._sceneGen++;
      this._stopPoll();
      const next = typeof sceneName === 'string' ? sceneName : null;
      this._confirmed = next;
      if (next !== this.programScene) {
        this.programScene = next;
        this.emit('program', next);
        this.emit('change', this.snapshot());
      }
    });
    // OBS only sends CurrentProgramSceneChanged when a transition has finished (300 ms for a fade, seconds for a stinger), so the layout
    // would lag the picture by that long. SceneTransitionStarted has no scene name, but GetCurrentProgramScene already names the destination.
    // Studio Mode preview is never read: it still reports the Program scene until a scene really goes to Program.
    obs.on('SceneTransitionStarted', () => {
      if (!this.connected) return;
      if (this._confirmed === null) this._confirmed = this.programScene;   // the layout shown before this take is what a cancel returns to
      this._reconcile(true);
    });
    // A Studio Mode T-bar take that is dragged back restores the source scene in OBS but sends NO Program event and no transition-end
    // event (OBS 31.1.0, reproduced). So while a switch is unconfirmed, keep re-asking until the Program event arrives or OBS is back on
    // the confirmed scene; the end events below just ask once more.
    obs.on('SceneTransitionEnded', () => { if (this.connected) this._reconcile(true); });
    obs.on('SceneTransitionVideoEnded', () => { if (this.connected) this._reconcile(true); });
    obs.on('SceneListChanged', ({ scenes } = {}) => {
      if (Array.isArray(scenes)) {
        this._listGen++;
        this._setScenes(scenes);
      } else {
        this.refreshList();
      }
    });
    obs.on('SceneNameChanged', ({ oldSceneName, sceneName } = {}) => {
      if (typeof oldSceneName !== 'string' || typeof sceneName !== 'string') return;
      if (this.programScene === oldSceneName) {
        this._sceneGen++;
        this.programScene = sceneName;
      }
      if (this._confirmed === oldSceneName) this._confirmed = sceneName;
      this.scenes = this._cleanScenes(this.scenes.map((s) => (s === oldSceneName ? sceneName : s)));
      this.emit('rename', { oldSceneName, sceneName });
      this.emit('change', this.snapshot());
    });

    if (obs.connected) this.refresh();
  }

  _cleanScenes(list) {
    const seen = new Set();
    const out = [];
    for (const name of Array.isArray(list) ? list : []) {
      if (typeof name === 'string' && name.length > 0 && name.length <= 512 && !seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
    return out;
  }

  _setScenes(raw) {
    this.scenes = this._cleanScenes((raw || []).map((s) => (typeof s === 'string' ? s : s?.sceneName)));
    this.emit('change', this.snapshot());
  }

  refresh() {
    if (!this.obs) return;
    this._stopPoll();
    this._armPoll();
    const sGen = ++this._sceneGen;
    const lGen = ++this._listGen;
    this.obs.call('GetSceneList').then((res) => {
      if (lGen === this._listGen && Array.isArray(res?.scenes)) {
        this._setScenes(res.scenes);
      }
      if (sGen === this._sceneGen) {
        if (typeof res?.currentProgramSceneName === 'string') {
          this._stopPoll();
          this.programScene = res.currentProgramSceneName;
          this.emit('program', this.programScene);
          this.emit('change', this.snapshot());
          this._tentative();
        } else {
          this._fetchProgram(sGen);
        }
      }
    }).catch(() => {});
  }

  refreshList() {
    if (!this.obs) return;
    const lGen = ++this._listGen;
    this.obs.call('GetSceneList').then((res) => {
      if (lGen === this._listGen && Array.isArray(res?.scenes)) this._setScenes(res.scenes);
    }).catch(() => {});
  }

  // Ask OBS for the Program scene after a transition event; the newest request wins, a Program event/disconnect/refresh voids it.
  // If the answer differs from the confirmed scene the switch is speculative, so keep polling until that is settled.
  // `arm` = a transition event (not a poll tick): restart the bounded window. Failed queries are retried inside the window.
  _reconcile(arm = false) {
    const sGen = this._sceneGen;
    const startGen = ++this._startGen;
    if (arm) this._armPoll();
    this.obs.call('GetCurrentProgramScene').then((res) => {
      if (sGen !== this._sceneGen || startGen !== this._startGen || !this.connected) return;
      const name = res?.currentProgramSceneName;
      if (typeof name !== 'string') return;
      if (name !== this.programScene) {
        this.programScene = name;
        this.emit('program', name);
        this.emit('change', this.snapshot());
      }
      if (name === this._confirmed) this._stopPoll();
      else this._schedulePoll();
    }).catch(() => {
      if (sGen === this._sceneGen && startGen === this._startGen && this.connected) this._schedulePoll();
    });
  }

  // The Program scene read at (re)connect can be a held T-bar's destination, so it is not confirmed: poll the same way.
  _tentative() {
    this._confirmed = null;
    this._schedulePoll();
  }

  _armPoll() {
    this._pollDeadline = Date.now() + ObsSceneObserver.reconcileWindowMs;
    this._pollAttempts = 0;
  }

  _schedulePoll() {
    if (this._pollTimer) return;
    if (Date.now() >= this._pollDeadline) return;   // bound reached: settle on whatever OBS reported last
    const delay = Math.min(ObsSceneObserver.reconcileMs * 1.5 ** this._pollAttempts++, ObsSceneObserver.reconcileMs * 4);
    this._pollTimer = setTimeout(() => {
      this._pollTimer = null;
      if (this.connected && Date.now() < this._pollDeadline) this._reconcile();
    }, delay);
    this._pollTimer.unref?.();
  }

  _stopPoll() {
    clearTimeout(this._pollTimer);
    this._pollTimer = null;
  }

  _fetchProgram(sGen) {
    this.obs.call('GetCurrentProgramScene').then((res) => {
      if (sGen === this._sceneGen && typeof res?.currentProgramSceneName === 'string' && res.currentProgramSceneName !== this.programScene) {
        this.programScene = res.currentProgramSceneName;
        this.emit('program', this.programScene);
        this.emit('change', this.snapshot());
      }
      if (sGen === this._sceneGen) this._tentative();
    }).catch(() => {});
  }

  snapshot() {
    return { connected: this.connected, programScene: this.programScene, scenes: [...this.scenes] };
  }
}

const NUMERIC = { x: 'X', y: 'Y', w: '너비', h: '높이', z: '순서', opacity: '투명도', rotation: '회전 각도' };
const SKIP = new Set(['hello', 'reload']); // the hub sends these itself, once per client

export class OverlayHub {
  // pack: the XylemPack (manifest(), version(), channel()); load/save/saveDelay are injectable for tests
  constructor(pack, { load = loadState, save = saveState, saveDelay = 500, obs = null, observer = null, textBoxes = null, treeConfig = null, onBeforeProgram = null, onAfterProgram = null, onAfterLayoutEdit = null } = {}) {
    this.pack = pack;
    this._load = load;
    this._save = save;
    this.saveDelay = saveDelay;
    this.textBoxes = textBoxes;
    this.treeConfig = treeConfig;
    this._onBeforeProgram = onBeforeProgram;
    this._onAfterProgram = onAfterProgram;
    this._onAfterLayoutEdit = onAfterLayoutEdit;
    this.topics = new Map(); // name → { ch, previewCh, off, mode: 'none' | 'live' | 'tap', fwd }
    this.clients = new Map(); // res → { preview, profile: string|null, only: Set | null, sentTopics: Set, sentLayers: Set }
    this.ch = pack.channel(); // pack reload channel
    this.doc = null;
    this.synced = null;
    this.timer = null;
    this._bootId = crypto.randomBytes(4).toString('hex');
    this._revSeq = 1;
    this._usedTextKeys = new Set();

    this._ip = null; // ImagePaste: a runtime layer that is never part of a saved layout (setImagePaste)
    this.observer = observer || new ObsSceneObserver(obs);
    this.observer.on('program', () => this._onProgramChange());
    this.observer.on('rename', ({ oldSceneName, sceneName }) => this._onSceneRename(oldSceneName, sceneName));
  }

  get revision() { return `${this._bootId}:${this._revSeq}`; }
  _bumpRevision() { this._revSeq++; return this.revision; }
  _isV2Pack() { return (this.pack.manifest()?.overlayLayoutVersion ?? 1) >= 2; }
  _assertV2Pack() { if (!this._isV2Pack()) throw new Error(LAYOUT_ERRORS.LEGACY_PACK_WRITE); }
  _checkRevision(rev, required = false) {
    if (rev === undefined || rev === null || rev === '') {
      if (required) throw new Error(LAYOUT_ERRORS.STALE_REVISION);
      return;
    }
    if (String(rev) !== this.revision) throw new Error(LAYOUT_ERRORS.STALE_REVISION);
  }

  // wire one feature in: its Channel (events + snapshot) and, if previews must not count, a second one for them
  registerTopic(name, ch, { previewChannel = null } = {}) {
    this.topics.set(name, { ch, previewCh: previewChannel, off: null, mode: 'none', fwd: (ev, data) => { if (!SKIP.has(ev)) this._forward(name, ev, data); } });
  }

  // ---------- layout & migration ----------
  get _d() {
    const manifest = this.pack.manifest();
    const v = this.pack.version();
    if (!this.doc) {
      const raw = this._load('overlay-layout', null);
      const wasV1 = !raw || raw.schemaVersion !== SCHEMA;
      const rawActive = (typeof raw?.activeProfile === 'string' && own(raw?.profiles, raw.activeProfile)) ? raw.activeProfile : DEFAULT_PROFILE;
      const rawLayers = own(raw?.profiles, rawActive)?.layers;
      const rawTree = Array.isArray(rawLayers) ? rawLayers.find((l) => l?.id === 'christmas-tree') : null;
      const oldTreeVisible = rawTree ? rawTree.visible !== false : true;
      this.doc = cleanLayout(raw, manifest);
      let migrated = false;
      if (wasV1) {
        migrated = this._migrateV1ToV2(this.doc, raw, oldTreeVisible);
      }
      const syncedBoxes = this._syncTextBoxesOnDoc(this.doc);
      this.synced = v;
      if (migrated || syncedBoxes) this._persist(true);
    } else if (v !== this.synced && this._isV2Pack()) {
      this.doc = reconcileLayout(this.doc, manifest);
      this._syncTextBoxesOnDoc(this.doc);
      this.synced = v;
      this._persist();
    }
    return this.doc;
  }

  _newTextLayerKey(boxId, used) {
    const base = `text:box-${boxId}`;
    if (!used.has(base)) { used.add(base); return base; }
    let n = 2;
    while (used.has(`${base}-${n}`)) n++;
    const key = `${base}-${n}`;
    used.add(key);
    return key;
  }

  _migrateV1ToV2(doc, raw, oldTreeVisible = true) {
    // Track any pre-existing text-box keys
    for (const p of Object.values(doc.profiles)) {
      for (const l of p.layers) if (l.type === 'text-box') this._usedTextKeys.add(l.id);
    }
    // 1. Upgrade grouped 'text' layer into individual 'text-box' layers per profile at the grouped layer's original position
    const boxes = this.textBoxes?.boxes || [];
    if (boxes.length) {
      const textDef = layerDefs(this.pack.manifest()).get('text');
      const r = textDef?.defaultRect || { x: 0, y: 0, w: 1920, h: 1080, z: 30 };
      const boxKeys = boxes.map((b) => {
        const lk = b.layoutKey || `box-${b.id}`;
        const id = `text:${lk}`;
        this._usedTextKeys.add(id);
        return { box: b, lk, id };
      });
      for (const p of Object.values(doc.profiles)) {
        if (p.layers.some((l) => l.type === 'text-box')) continue;
        const tplIdx = p.layers.findIndex((l) => l.type === 'text');
        const tpl = tplIdx >= 0 ? p.layers[tplIdx] : null;
        const base = tpl || { x: r.x, y: r.y, w: r.w, h: r.h, z: r.z, visible: true, opacity: 1, locked: false, fit: textDef?.fit || 'native' };
        const created = boxKeys.map(({ box, lk, id }) => cleanLayer({
          id,
          type: 'text-box',
          label: box.name || `텍스트 ${box.id}`,
          x: base.x, y: base.y, w: base.w, h: base.h, z: base.z,
          rotation: 0,
          visible: base.visible !== false,
          opacity: base.opacity ?? 1,
          locked: !!base.locked,
          fit: base.fit || 'native',
          binding: { boxId: String(box.id), layoutKey: lk },
          textPlacement: null,
          opts: {},
        }, textDef || null));
        if (tplIdx >= 0) p.layers.splice(tplIdx + 1, 0, ...created);
        else p.layers.push(...created);
      }
    }

    // 2. Convert 0.56 Christmas tree allowlist on first v2 load
    const treeCfg = this.treeConfig;
    const oldTreeDefault = doc.profiles[DEFAULT_PROFILE].layers.find((l) => l.id === 'christmas-tree');
    const allowlist = Array.isArray(treeCfg?.sceneNames) ? treeCfg.sceneNames : [];
    for (const scene of allowlist) {
      if (typeof scene !== 'string' || !scene || Object.hasOwn(doc.sceneMap, scene)) continue;
      if (Object.keys(doc.sceneMap).length >= MAX_SCENE_MAP || Object.keys(doc.profiles).length >= MAX_PROFILES) break;
      const newId = this._allocProfileId(doc);
      const copyLayers = JSON.parse(JSON.stringify(doc.profiles[DEFAULT_PROFILE].layers));
      const treeL = copyLayers.find((l) => l.id === 'christmas-tree');
      if (treeL) treeL.visible = oldTreeVisible;
      setOwn(doc.profiles, newId, { name: scene.slice(0, 32), layers: copyLayers });
      setOwn(doc.sceneMap, scene, newId);
    }
    if (oldTreeDefault && (raw || allowlist.length > 0)) {
      oldTreeDefault.visible = false;
    }
    doc.legacyTreeVisible = oldTreeVisible;
    doc.mode = Object.keys(doc.sceneMap).length ? 'per-scene' : 'global';
    return !!raw || allowlist.length > 0;
  }

  _syncTextBoxesOnDoc(doc) {
    if (!this.textBoxes) return false;
    const boxes = this.textBoxes.boxes || [];
    const byLayoutKey = new Map(boxes.map((b) => [b.layoutKey || `box-${b.id}`, b]));
    let changed = false;

    for (const p of Object.values(doc.profiles)) {
      for (const l of p.layers) if (l.type === 'text-box') this._usedTextKeys.add(l.id);
    }

    // Remove deleted boxes from every profile (match by persistent layoutKey)
    for (const p of Object.values(doc.profiles)) {
      const before = p.layers.length;
      p.layers = p.layers.filter((l) => {
        if (l.type !== 'text-box') return true;
        const lk = l.binding?.layoutKey || (l.id.startsWith('text:') ? l.id.slice(5) : null);
        const match = lk && byLayoutKey.get(lk);
        if (!match) return false;
        if (l.binding?.boxId !== String(match.id) || l.binding?.layoutKey !== lk) {
          l.binding = { boxId: String(match.id), layoutKey: lk };
          changed = true;
        }
        return true;
      });
      if (p.layers.length !== before) changed = true;
    }

    // Add newly created boxes to every profile from that profile's grouped text template (or manifest default)
    const textDef = layerDefs(this.pack.manifest()).get('text');
    const r = textDef?.defaultRect || { x: 0, y: 0, w: 1920, h: 1080, z: 30 };
    for (const box of boxes) {
      const boxId = String(box.id);
      const lk = box.layoutKey || `box-${boxId}`;
      const layerId = `text:${lk}`;
      this._usedTextKeys.add(layerId);
      for (const p of Object.values(doc.profiles)) {
        if (p.layers.some((l) => l.type === 'text-box' && (l.id === layerId || l.binding?.layoutKey === lk))) continue;
        const tplIdx = p.layers.findIndex((l) => l.type === 'text');
        const tpl = tplIdx >= 0 ? p.layers[tplIdx] : null;
        const base = tpl || { x: r.x, y: r.y, w: r.w, h: r.h, z: r.z, visible: true, opacity: 1, locked: false, fit: textDef?.fit || 'native' };
        const created = cleanLayer({
          id: layerId,
          type: 'text-box',
          label: box.name || `텍스트 ${boxId}`,
          x: base.x, y: base.y, w: base.w, h: base.h, z: base.z,
          rotation: 0,
          visible: base.visible !== false,
          opacity: base.opacity ?? 1,
          locked: !!base.locked,
          fit: base.fit || 'native',
          binding: { boxId, layoutKey: lk },
          textPlacement: null,
          opts: {},
        }, textDef || null);
        if (tplIdx >= 0) p.layers.splice(tplIdx + 1, 0, created);
        else p.layers.push(created);
        changed = true;
      }
    }
    return changed;
  }

  syncTextBoxes() {
    const d = this._d;
    if (!this._syncTextBoxesOnDoc(d)) return;
    this._bumpRevision();
    this._broadcastAllClients();
    this._persist(true);
  }

  _allocProfileId(doc) {
    let id;
    do { id = `scene-${crypto.randomBytes(4).toString('hex')}`; } while (Object.hasOwn(doc.profiles, id));
    return id;
  }

  _prof(name) {
    const d = this._d;
    const key = name || this.programProfile();
    const p = typeof key === 'string' ? own(d.profiles, key) : undefined;
    if (!p) throw new Error(LAYOUT_ERRORS.PROFILE_NOT_FOUND);
    return p;
  }

  programProfile() {
    const d = this._d;
    const scene = this.observer?.programScene;
    if (typeof scene === 'string' && Object.hasOwn(d.sceneMap, scene)) {
      const id = d.sceneMap[scene];
      if (Object.hasOwn(d.profiles, id)) return id;
    }
    return DEFAULT_PROFILE;
  }

  _editableLayers(layers) {
    if (this._isV2Pack()) return layers.filter((l) => l.type !== 'text');
    const legacyTreeVis = typeof this.doc?.legacyTreeVisible === 'boolean' ? this.doc.legacyTreeVisible : true;
    const out = layers.filter((l) => l.type !== 'text-box').map((l) => (
      l.id === 'christmas-tree' ? { ...l, visible: legacyTreeVis } : l
    ));
    if (!out.some((l) => l.type === 'text')) {
      const textDef = this._def('text');
      if (textDef) out.push(defaultLayer(textDef));
    }
    return out;
  }

  _effectiveLayers(profileId) {
    const d = this._d;
    const p = own(d.profiles, profileId);
    if (!p) return null;
    if (!this._isV2Pack()) return this._editableLayers(p.layers);
    const hidden = new Set(d.hiddenLayers || []);
    return this._editableLayers(p.layers).map((l) => ({
      ...l,
      visible: !!l.visible && !hidden.has(l.id),
    }));
  }

  activeLayout() {
    const profile = this._isV2Pack() ? this.programProfile() : DEFAULT_PROFILE;
    return { profile, layers: this._effectiveLayers(profile) || [] };
  }

  _def(type) {
    const defs = layerDefs(this.pack.manifest());
    if (type === 'text-box') return defs.get('text') || null;
    return defs.get(type) || null;
  }

  _persist(now = false) {
    if (now || this.saveDelay <= 0) return this.flush();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.saveDelay);
    this.timer.unref?.();
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this.doc) this._save('overlay-layout', this.doc);
  }

  _merge(old, patch) {
    for (const k of Object.keys(NUMERIC)) {
      if (k in patch && (typeof patch[k] !== 'number' || !Number.isFinite(patch[k]))) {
        throw new Error(`${NUMERIC[k]}은(는) 숫자여야 해요`);
      }
    }
    if ('rotation' in patch && !Number.isInteger(patch.rotation)) {
      // Allow rounding or reject? Spec: integer degrees -180..180
      if (typeof patch.rotation !== 'number' || !Number.isFinite(patch.rotation)) throw new Error(LAYOUT_ERRORS.INVALID_ROTATION);
    }
    if ('textPlacement' in patch) {
      if (old.type !== 'text-box') throw new Error(LAYOUT_ERRORS.INVALID_TEXT_PLACEMENT);
      if (patch.textPlacement !== null && (!isObj(patch.textPlacement) || !ANCHORS.includes(patch.textPlacement.anchor))) {
        throw new Error(LAYOUT_ERRORS.INVALID_TEXT_PLACEMENT);
      }
    }
    const p = { ...patch };
    delete p.id; delete p.type; delete p.binding;
    if (isObj(p.opts)) p.opts = { ...old.opts, ...p.opts };
    return cleanLayer({ ...old, ...p }, this._def(old.type), old);
  }

  patchLayer(id, patch = {}, profile, revision) {
    this._assertV2Pack();
    this._checkRevision(revision, false);
    const key = profile || DEFAULT_PROFILE;
    const prof = this._prof(key);
    const i = prof.layers.findIndex((l) => l.id === id);
    if (i < 0) throw new Error(LAYOUT_ERRORS.LAYER_NOT_FOUND);
    const next = this._merge(prof.layers[i], isObj(patch) ? patch : {});
    prof.layers[i] = next;
    this._bumpRevision();
    this._changed(key, false);
    return next;
  }

  // bulk: [{ id, …patch }] (z-order changes, apply-all). Every entry is checked before anything changes.
  setLayers(list, profile, revision) {
    this._assertV2Pack();
    this._checkRevision(revision, false);
    const key = profile || DEFAULT_PROFILE;
    const prof = this._prof(key);
    const plan = (Array.isArray(list) ? list : []).map((item) => {
      const i = prof.layers.findIndex((l) => l.id === item?.id);
      if (i < 0) throw new Error(LAYOUT_ERRORS.LAYER_NOT_FOUND);
      return [i, this._merge(prof.layers[i], item)];
    });
    for (const [i, l] of plan) prof.layers[i] = l;
    this._bumpRevision();
    this._changed(key, true);
    return this._editableLayers(prof.layers);
  }

  reset(id, profile, revision) {
    this._assertV2Pack();
    this._checkRevision(revision, false);
    const key = profile || DEFAULT_PROFILE;
    const prof = this._prof(key);
    const defs = layerDefs(this.pack.manifest());
    if (id) {
      const i = prof.layers.findIndex((l) => l.id === id);
      if (i < 0) throw new Error(LAYOUT_ERRORS.LAYER_NOT_FOUND);
      const cur = prof.layers[i];
      if (cur.type === 'text-box') {
        const textDef = defs.get('text');
        if (!textDef) throw new Error('그 레이어는 되돌릴 기본값이 없어요');
        prof.layers[i] = cleanLayer({ ...defaultLayer(textDef), id: cur.id, type: 'text-box', label: cur.label, binding: cur.binding, textPlacement: null }, textDef, cur);
      } else {
        const def = defs.get(cur.type);
        if (!def) throw new Error('그 레이어는 되돌릴 기본값이 없어요');
        prof.layers[i] = { ...defaultLayer(def), id };
      }
    } else {
      const next = [...defs.values()].filter((d) => !d.multi && !d.runtime).map(defaultLayer);
      const textDef = defs.get('text');
      for (const cur of prof.layers) {
        if (cur.type === 'text-box' && textDef) {
          next.push(cleanLayer({ ...defaultLayer(textDef), id: cur.id, type: 'text-box', label: cur.label, binding: cur.binding, textPlacement: null }, textDef, cur));
        } else if (cur.type === 'text') {
          next.push(cur);
        }
      }
      prof.layers = next;
    }
    this._bumpRevision();
    this._changed(key, true);
    return this._editableLayers(prof.layers);
  }

  _reclaimUnusedProfile(doc, profileId) {
    if (!profileId || profileId === DEFAULT_PROFILE) return;
    const stillUsed = Object.values(doc.sceneMap).includes(profileId);
    if (!stillUsed) delete doc.profiles[profileId];
  }

  sceneLayout({ scene, action, sourceProfile = DEFAULT_PROFILE, replace = false, revision } = {}) {
    this._assertV2Pack();
    this._checkRevision(revision, true);
    const d = this._d;
    const sceneName = typeof scene === 'string' ? scene : '';
    if (!sceneName) throw new Error(LAYOUT_ERRORS.SCENE_NOT_FOUND);

    if (action === 'copy') {
      if (!this.observer.scenes.includes(sceneName)) throw new Error(LAYOUT_ERRORS.SCENE_NOT_FOUND);
      const existingId = own(d.sceneMap, sceneName);
      if (existingId && !replace) throw new Error(LAYOUT_ERRORS.SCENE_ALREADY_MAPPED);
      const src = own(d.profiles, sourceProfile);
      if (!src) throw new Error(LAYOUT_ERRORS.PROFILE_NOT_FOUND);

      if (!existingId && Object.keys(d.sceneMap).length >= MAX_SCENE_MAP) {
        throw new Error(LAYOUT_ERRORS.SCENE_MAP_CAPACITY);
      }
      const reclaimable = existingId && existingId !== DEFAULT_PROFILE && !Object.entries(d.sceneMap).some(([s, pid]) => s !== sceneName && pid === existingId) ? 1 : 0;
      if (Object.keys(d.profiles).length - reclaimable + 1 > MAX_PROFILES) {
        throw new Error(LAYOUT_ERRORS.PROFILE_CAPACITY);
      }
      const newId = this._allocProfileId(d);
      const copied = {
        name: sceneName.slice(0, 32),
        layers: JSON.parse(JSON.stringify(src.layers)),
      };
      setOwn(d.profiles, newId, copied);
      setOwn(d.sceneMap, sceneName, newId);
      if (existingId) this._reclaimUnusedProfile(d, existingId);
      d.mode = Object.keys(d.sceneMap).length ? 'per-scene' : 'global';
      this._bumpRevision();
      this._persist(true);
      this._broadcastAllClients();
      this._onAfterLayoutEdit?.();
      return {
        profile: { id: newId, name: copied.name, layers: this._editableLayers(copied.layers) },
        revision: this.revision,
      };
    }

    if (action === 'clear') {
      const existingId = own(d.sceneMap, sceneName);
      if (!existingId) throw new Error(LAYOUT_ERRORS.PROFILE_NOT_FOUND);
      delete d.sceneMap[sceneName];
      this._reclaimUnusedProfile(d, existingId);
      d.mode = Object.keys(d.sceneMap).length ? 'per-scene' : 'global';
      this._bumpRevision();
      this._persist(true);
      this._broadcastAllClients();
      this._onAfterLayoutEdit?.();
      return {
        profile: { id: DEFAULT_PROFILE, name: d.profiles[DEFAULT_PROFILE].name, layers: this._editableLayers(d.profiles[DEFAULT_PROFILE].layers) },
        revision: this.revision,
      };
    }

    throw new Error('지원하지 않는 장면 배치 작업이에요');
  }

  setLayerGlobal(id, hidden, revision) {
    this._assertV2Pack();
    this._checkRevision(revision, true);
    if (typeof hidden !== 'boolean') throw new Error('숨김 여부는 true 또는 false여야 해요');
    const layerId = String(id || '');
    if (!ID_RE.test(layerId)) throw new Error(LAYOUT_ERRORS.LAYER_NOT_FOUND);
    if (layerId === 'decor' || layerId === 'text' || layerId.startsWith('text:')) {
      throw new Error(LAYOUT_ERRORS.GLOBAL_USE_FEATURE_SWITCH);
    }
    const d = this._d;
    if (!Object.values(d.profiles).some((p) => p.layers.some((l) => l.id === layerId))) throw new Error(LAYOUT_ERRORS.LAYER_NOT_FOUND);
    const set = new Set(d.hiddenLayers || []);
    if (hidden) set.add(layerId);
    else set.delete(layerId);
    d.hiddenLayers = [...set];
    this._bumpRevision();
    this._persist(true);
    this._broadcastAllClients();
    this._onAfterLayoutEdit?.();
    return { hiddenLayers: [...d.hiddenLayers], revision: this.revision };
  }

  isLayerVisibleInProgram(layerId) {
    if (!this._isV2Pack()) return null;
    const { layers } = this.activeLayout();
    const l = layers.find((x) => x.id === layerId);
    return l ? !!l.visible : false;
  }

  _onProgramChange() {
    const scene = this.observer?.programScene ?? null;
    this._onBeforeProgram?.(scene);
    if (this.doc || this.clients.size) this._broadcastProgramClients();
    this._onAfterProgram?.(scene);
  }

  _onSceneRename(oldName, newName) {
    const d = this._d;
    if (!Object.hasOwn(d.sceneMap, oldName)) return;
    const movedId = d.sceneMap[oldName];
    delete d.sceneMap[oldName];
    setOwn(d.sceneMap, newName, movedId);
    if (own(d.profiles, movedId)) d.profiles[movedId].name = newName.slice(0, 32);
    this._bumpRevision();
    this._persist(true);
    this._broadcastAllClients();
  }

  // ---------- who wants what ----------
  _topicOfLayer(l) {
    if (l.type === 'text-box') return 'text';
    return this._def(l.type)?.topic || null;
  }

  _wantedForClient(c, layers) {
    const topics = new Set();
    const layerIds = new Set();
    for (const l of layers || []) {
      const topic = this._topicOfLayer(l);
      if (!l.visible || !topic || !this.topics.has(topic)) continue;
      if (c?.only && !(c.only.has(l.id) || (l.type === 'text-box' && c.only.has('text')))) continue;
      topics.add(topic);
      layerIds.add(l.id);
    }
    return { topics, layerIds };
  }

  _visibleTopics(client) {
    const layers = client?.profile ? this._effectiveLayers(client.profile) : this.activeLayout().layers;
    return this._wantedForClient(client, layers).topics;
  }

  // Subscribe each feature's channel while a LIVE overlay shows it (counted: opens the feature's own gates), only listen
  // without counting while just a preview does, and let go of it otherwise.
  _reconcileTopics() {
    const want = new Map();
    for (const c of this.clients.values()) {
      for (const t of this._visibleTopics(c)) {
        want.set(t, (want.get(t) === 'live' || !c.preview) ? 'live' : 'tap');
      }
    }
    for (const [name, t] of this.topics) {
      const mode = want.get(name) || 'none';
      if (mode === t.mode) continue;
      t.off?.();
      t.off = null;
      t.mode = mode;
      if (mode === 'live') t.off = t.ch.subscribe(t.fwd, { count: true });
      else if (mode === 'tap') t.off = (t.previewCh || t.ch).subscribe(t.fwd, { count: false });
    }
  }

  _write(res, event, data) { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }

  _snapshot(res, c, name, layerId = null) {
    const t = this.topics.get(name);
    for (const [event, data] of t.ch.snapshot()) {
      if (SKIP.has(event)) continue;
      const payload = layerId ? { topic: name, event, data, layerId } : { topic: name, event, data };
      this._write(res, 'topic', payload);
    }
  }

  _forward(name, event, data) {
    const payload = `event: topic\ndata: ${JSON.stringify({ topic: name, event, data })}\n\n`;
    for (const [res, c] of this.clients) if (this._visibleTopics(c).has(name)) res.write(payload);
  }

  // 이미지 띄우기: one runtime rectangle for the Program scene's picture, only on a live overlay of the stream PC itself that shows the
  // Program layout (never a preview, a pinned profile preview, a LAN/proxied client or an ?only list that leaves it out)
  setImagePaste(ip) {
    this._ip?.off?.('change', this._ipListener);
    this._ip = ip || null;
    this._ipListener = () => this._pushImagePaste();
    this._ip?.on?.('change', this._ipListener);
  }
  _runtimeLayers(c) {
    if (!this._ip || c.preview || c.profile !== null || !c.loopback || !this._isV2Pack()) return [];
    const def = layerDefs(this.pack.manifest()).get('image-paste');
    if (!def?.runtime || (c.only && !c.only.has('image-paste'))) return [];
    const layer = this._ip.runtimeLayer(def.defaultRect?.z ?? 80);
    return layer ? [layer] : [];
  }
  _pushImagePaste() {
    if (!this.clients.size) return;
    const active = this.activeLayout();
    for (const [res, c] of this.clients) {
      if (c.profile !== null || JSON.stringify(this._runtimeLayers(c)) === c.sentRuntime) continue;
      this._syncClient(res, c, active);
    }
  }

  _syncClient(res, c, layoutPayload) {
    const extra = c.profile === null ? this._runtimeLayers(c) : [];
    c.sentRuntime = JSON.stringify(extra);
    if (extra.length) layoutPayload = { ...layoutPayload, layers: [...layoutPayload.layers, ...extra] };
    this._write(res, 'layout', layoutPayload);
    const { topics, layerIds } = this._wantedForClient(c, layoutPayload.layers);
    for (const l of layoutPayload.layers) {
      if (!layerIds.has(l.id)) continue;
      const topic = this._topicOfLayer(l);
      if (!c.sentTopics.has(topic)) {
        this._snapshot(res, c, topic, l.type === 'text-box' ? l.id : null);
        c.sentTopics.add(topic);
      } else if (!c.sentLayers.has(l.id) && l.type === 'text-box') {
        this._snapshot(res, c, topic, l.id);
      }
    }
    c.sentTopics = topics;
    c.sentLayers = layerIds;
  }

  _broadcastProgramClients() {
    const active = this.activeLayout();
    this._reconcileTopics();
    for (const [res, c] of this.clients) {
      if (c.profile !== null) continue;
      this._syncClient(res, c, active);
    }
  }

  _broadcastAllClients() {
    const active = this.activeLayout();
    this._reconcileTopics();
    for (const [res, c] of this.clients) {
      if (c.profile === null) {
        this._syncClient(res, c, active);
      } else {
        const layers = this._effectiveLayers(c.profile);
        this._syncClient(res, c, layers ? { profile: c.profile, layers } : { profile: null, layers: [] });
      }
    }
  }

  // a layout edit: tell matching clients, re-point the subscriptions, hydrate layers that just became visible
  _changed(profile, now = false) {
    const activeId = this._isV2Pack() ? this.programProfile() : DEFAULT_PROFILE;
    const active = this.activeLayout();
    this._reconcileTopics();
    for (const [res, c] of this.clients) {
      if (c.profile === null) {
        if (!profile || profile === activeId) this._syncClient(res, c, active);
      } else if (!profile || c.profile === profile) {
        const layers = this._effectiveLayers(c.profile);
        this._syncClient(res, c, layers ? { profile: c.profile, layers } : { profile: null, layers: [] });
      }
    }
    this._persist(now);
    this._onAfterLayoutEdit?.();
  }

  // GET /api/xylem/overlay/events[?preview=1][&only=a,b]
  attach(req, res, url) {
    const preview = url?.searchParams.get('preview') === '1';
    const onlyIds = String(url?.searchParams.get('only') || '').split(',').map((s) => s.trim()).filter((s) => ID_RE.test(s));
    const c = { preview, profile: null, only: onlyIds.length ? new Set(onlyIds) : null, sentTopics: new Set(), sentLayers: new Set(), sentRuntime: '[]', loopback: isDirectLoopback(req) };
    this._attachClient(req, res, c, this.activeLayout());
  }

  // GET /api/xylem/overlay/preview-events?profile=...
  attachPreview(req, res, url) {
    const profileId = String(url?.searchParams.get('profile') || '');
    const layers = this._effectiveLayers(profileId);
    const layoutPayload = layers ? { profile: profileId, layers } : { profile: null, layers: [] };
    const c = { preview: true, profile: profileId, only: null, sentTopics: new Set(), sentLayers: new Set() };
    this._attachClient(req, res, c, layoutPayload);
  }

  _attachClient(req, res, c, initialLayout) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    this._write(res, 'hello', { pack: this.pack.version(), schemaVersion: this._isV2Pack() ? SCHEMA : 1, canvas: { ...CANVAS } });
    this.clients.set(res, c);
    this.ch.clients.add(res);
    this._reconcileTopics();
    this._syncClient(res, c, initialLayout);
    const ping = setInterval(() => res.write(': ping\n\n'), 15000);
    ping.unref?.();
    req.on('close', () => {
      clearInterval(ping);
      this.clients.delete(res);
      this.ch.clients.delete(res);
      this._reconcileTopics();
    });
  }

  // ---------- numbers for the Xylem page ----------
  get liveCount() { return [...this.clients.values()].filter((c) => !c.preview).length; }
  connections() {
    let legacy = 0;
    for (const t of this.topics.values()) legacy += t.ch.legacySize;
    return { unified: this.liveCount, preview: this.clients.size - this.liveCount, legacy };
  }
  // features shown by a live unified layer AND still open as an old per-feature OBS source (they would show twice)
  legacyWarnings() {
    const live = new Set();
    for (const c of this.clients.values()) if (!c.preview) for (const t of this._visibleTopics(c)) live.add(t);
    const defs = layerDefs(this.pack.manifest());
    const nameOf = (topic) => [...defs.values()].find((d) => d.topic === topic)?.name || topic;
    return [...live].filter((t) => this.topics.get(t)?.ch.legacySize > 0).map((topic) => ({ topic, name: nameOf(topic) }));
  }
  status() {
    return {
      unified: this.liveCount,
      layout: this.activeLayout(),
      legacyWarnings: this.legacyWarnings(),
      obs: this.observer.snapshot(),
      revision: this.revision,
    };
  }
  view() {
    const d = this._d;
    const defs = defaultLayoutFromManifest(this.pack.manifest()).profiles[DEFAULT_PROFILE].layers;
    const active = this.activeLayout();
    const topics = [...this._wantedForClient(null, active.layers).topics].sort();
    const viewProfiles = {};
    for (const [k, p] of Object.entries(d.profiles)) {
      setOwn(viewProfiles, k, { name: p.name, layers: this._editableLayers(p.layers) });
    }
    return {
      layout: {
        schemaVersion: this._isV2Pack() ? SCHEMA : 1,
        canvas: d.canvas,
        mode: d.mode,
        activeProfile: active.profile,
        sceneMap: d.sceneMap,
        hiddenLayers: d.hiddenLayers,
        profiles: viewProfiles,
      },
      defaults: defs,
      activeTopics: topics,
      connections: this.connections(),
      obs: this.observer.snapshot(),
      revision: this.revision,
    };
  }
}
