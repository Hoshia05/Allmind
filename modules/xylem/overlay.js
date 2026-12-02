// The unified overlay (docs/plans/unified-overlay.md): ONE OBS browser source (/xylem/overlay.html, 1920×1080) shows every
// Xylem overlay feature as a "layer". Where and whether a layer shows (x, y, w, h, z, visible, opacity) is kept here, edited live
// from the Xylem page, and pushed to the overlay over one multiplexed SSE stream (/api/xylem/overlay/events).
//
// Part 1: pure functions (cleanLayer / cleanLayout / reconcileLayout / defaultLayoutFromManifest) — unit-tested without a server.
// Part 2: OverlayHub — the SSE stream, the layout, and the rule that makes hidden layers free: a feature's channel is only
// subscribed (and so only counted in channel.size, which every feature's server-side gate looks at) while a live overlay shows it.
import { loadState, saveState } from './host.js';

const ID_RE = /^[a-z0-9][a-z0-9:_-]{0,47}$/i;
const FITS = ['contain', 'cover', 'stretch', 'native'];
const CANVAS = { w: 1920, h: 1080 };
const OPTS_MAX = 4096; // serialized bytes per layer
const MAX_PROFILES = 20;
const SCHEMA = 1;
const DEFAULT_PROFILE = 'default';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const clampInt = (v, lo, hi, d) => {
  if (v === null || v === undefined || typeof v === 'boolean' || typeof v === 'object') return d;
  if (typeof v === 'string' && v.trim() === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};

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
    visible: def.defaultVisible ?? true, opacity: 1, locked: false, fit: def.fit, opts: def.defaultOpts || {},
  }, def);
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
  return {
    id,
    type: String(b.type || def?.type || id).slice(0, 48),
    label: String(b.label ?? '').trim().slice(0, 32) || def?.name || id,
    x: clampInt(b.x, -CANVAS.w, CANVAS.w, fb('x', r.x ?? 0)),
    y: clampInt(b.y, -CANVAS.h, CANVAS.h, fb('y', r.y ?? 0)),
    w: clampInt(b.w, minW, CANVAS.w, fb('w', r.w ?? CANVAS.w)),
    h: clampInt(b.h, minH, CANVAS.h, fb('h', r.h ?? CANVAS.h)),
    z: clampInt(b.z, 0, 999, fb('z', r.z ?? 10)),
    visible: b.visible === undefined ? (def?.defaultVisible ?? true) : !!b.visible,
    opacity: Number.isFinite(opacity) && b.opacity !== null && b.opacity !== '' ? Math.round(Math.min(1, Math.max(0, opacity)) * 100) / 100 : fb('opacity', 1),
    locked: !!b.locked,
    fit: FITS.includes(b.fit) ? b.fit : (FITS.includes(def?.fit) ? def.fit : 'contain'),
    opts,
  };
}

export function defaultLayoutFromManifest(manifest) {
  const layers = [...layerDefs(manifest).values()].map(defaultLayer);
  return {
    schemaVersion: SCHEMA, canvas: { ...CANVAS }, mode: 'global', activeProfile: DEFAULT_PROFILE, sceneMap: {},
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
    for (const def of defs.values()) if (!def.multi && !have.has(def.type)) p.layers.push(defaultLayer(def));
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
        let l;
        try { l = cleanLayer(item, defs.get(item.type) || null); } catch { continue; }
        if (seen.has(l.id)) continue;
        seen.add(l.id);
        layers.push(l);
      }
      profiles[key] = { name: String(p.name || '').trim().slice(0, 32) || (key === DEFAULT_PROFILE ? '기본 배치' : key), layers };
    }
  }
  if (!Object.hasOwn(profiles, DEFAULT_PROFILE)) profiles[DEFAULT_PROFILE] = fresh.profiles[DEFAULT_PROFILE];
  const sceneMap = {};
  if (isObj(base.sceneMap)) for (const [k, v] of Object.entries(base.sceneMap).slice(0, 100)) if (typeof v === 'string' && Object.hasOwn(profiles, v)) sceneMap[String(k).slice(0, 80)] = v;
  return reconcileLayout({
    schemaVersion: SCHEMA, canvas: { ...CANVAS },
    mode: base.mode === 'per-scene' ? 'per-scene' : 'global',
    activeProfile: typeof base.activeProfile === 'string' && Object.hasOwn(profiles, base.activeProfile) ? base.activeProfile : DEFAULT_PROFILE,
    sceneMap, profiles,
  }, manifest);
}

const NUMERIC = { x: 'X', y: 'Y', w: '너비', h: '높이', z: '순서', opacity: '투명도' };
const SKIP = new Set(['hello', 'reload']); // the hub sends these itself, once per client

export class OverlayHub {
  // pack: the XylemPack (manifest(), version(), channel()); load/save/saveDelay are injectable for tests
  constructor(pack, { load = loadState, save = saveState, saveDelay = 500 } = {}) {
    this.pack = pack;
    this._load = load;
    this._save = save;
    this.saveDelay = saveDelay;
    this.topics = new Map(); // name → { ch, previewCh, off, mode: 'none' | 'live' | 'tap', fwd }
    this.clients = new Map(); // res → { preview, only: Set | null, sent: Set }
    this.ch = pack.channel(); // never attach()ed: only so the pack tells every overlay to 'reload' on a switch (clients live in ch.clients)
    this.doc = null;
    this.synced = null;
    this.timer = null;
  }

  // wire one feature in: its Channel (events + snapshot) and, if previews must not count, a second one for them
  registerTopic(name, ch, { previewChannel = null } = {}) {
    this.topics.set(name, { ch, previewCh: previewChannel, off: null, mode: 'none', fwd: (ev, data) => { if (!SKIP.has(ev)) this._forward(name, ev, data); } });
  }

  // ---------- layout ----------
  get _d() {
    const manifest = this.pack.manifest();
    const v = this.pack.version();
    if (!this.doc) {
      this.doc = cleanLayout(this._load('overlay-layout', null), manifest);
      this.synced = v;
    } else if (v !== this.synced) { // a pack switch: pick up layers the new pack ships
      this.doc = reconcileLayout(this.doc, manifest);
      this.synced = v;
      this._persist();
    }
    return this.doc;
  }
  _prof(name) {
    const d = this._d;
    const key = name || d.activeProfile;
    const p = typeof key === 'string' && Object.hasOwn(d.profiles, key) ? d.profiles[key] : null; // own keys only: "constructor" is not a profile
    if (!p) throw new Error('그 배치가 없어요');
    return p;
  }
  activeLayout() {
    const d = this._d;
    return { profile: d.activeProfile, layers: d.profiles[d.activeProfile].layers };
  }
  _def(type) { return layerDefs(this.pack.manifest()).get(type) || null; }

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
      if (k in patch && (typeof patch[k] !== 'number' || !Number.isFinite(patch[k]))) throw new Error(`${NUMERIC[k]}은(는) 숫자여야 해요`);
    }
    const p = { ...patch };
    delete p.id; delete p.type;
    if (isObj(p.opts)) p.opts = { ...old.opts, ...p.opts };
    return cleanLayer({ ...old, ...p }, this._def(old.type), old);
  }

  patchLayer(id, patch = {}, profile) {
    const prof = this._prof(profile);
    const i = prof.layers.findIndex((l) => l.id === id);
    if (i < 0) throw new Error('그 레이어가 없어요');
    const next = this._merge(prof.layers[i], isObj(patch) ? patch : {});
    prof.layers[i] = next;
    this._changed(profile);
    return next;
  }

  // bulk: [{ id, …patch }] (z-order changes, apply-all). Every entry is checked before anything changes.
  setLayers(list, profile) {
    const prof = this._prof(profile);
    const plan = (Array.isArray(list) ? list : []).map((item) => {
      const i = prof.layers.findIndex((l) => l.id === item?.id);
      if (i < 0) throw new Error('그 레이어가 없어요');
      return [i, this._merge(prof.layers[i], item)];
    });
    for (const [i, l] of plan) prof.layers[i] = l;
    this._changed(profile, true);
    return prof.layers;
  }

  reset(id, profile) {
    const prof = this._prof(profile);
    const defs = layerDefs(this.pack.manifest());
    if (id) {
      const i = prof.layers.findIndex((l) => l.id === id);
      const def = defs.get(prof.layers[i]?.type);
      if (i < 0 || !def) throw new Error('그 레이어는 되돌릴 기본값이 없어요');
      prof.layers[i] = { ...defaultLayer(def), id };
    } else {
      prof.layers = [...defs.values()].map(defaultLayer);
    }
    this._changed(profile, true);
    return prof.layers;
  }

  // ---------- who wants what ----------
  _visibleTopics(client) {
    const out = new Set();
    const defs = layerDefs(this.pack.manifest());
    for (const l of this.activeLayout().layers) {
      const def = defs.get(l.type);
      if (!l.visible || !def?.topic || !this.topics.has(def.topic)) continue; // unknown types are kept but never mounted
      if (client?.only && !client.only.has(l.id)) continue;
      out.add(def.topic);
    }
    return out;
  }

  // Subscribe each feature's channel while a LIVE overlay shows it (counted: opens the feature's own gates), only listen
  // without counting while just a preview does, and let go of it otherwise.
  _reconcileTopics() {
    const want = new Map();
    for (const c of this.clients.values()) for (const t of this._visibleTopics(c)) want.set(t, (want.get(t) === 'live' || !c.preview) ? 'live' : 'tap');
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

  _snapshot(res, c, name) {
    const t = this.topics.get(name);
    for (const [event, data] of t.ch.snapshot()) if (!SKIP.has(event)) this._write(res, 'topic', { topic: name, event, data });
  }

  _forward(name, event, data) {
    const payload = `event: topic\ndata: ${JSON.stringify({ topic: name, event, data })}\n\n`;
    for (const [res, c] of this.clients) if (this._visibleTopics(c).has(name)) res.write(payload);
  }

  // a layout edit: tell everyone, re-point the subscriptions, hydrate layers that just became visible
  _changed(profile, now = false) {
    const d = this._d;
    if (profile && profile !== d.activeProfile) return this._persist(now);
    this.ch.send('layout', this.activeLayout());
    this._reconcileTopics();
    for (const [res, c] of this.clients) {
      const wanted = this._visibleTopics(c);
      for (const name of wanted) if (!c.sent.has(name)) this._snapshot(res, c, name);
      c.sent = wanted;
    }
    this._persist(now);
  }

  // GET /api/xylem/overlay/events[?preview=1][&only=a,b]
  attach(req, res, url) {
    const preview = url?.searchParams.get('preview') === '1';
    const onlyIds = String(url?.searchParams.get('only') || '').split(',').map((s) => s.trim()).filter((s) => ID_RE.test(s));
    const c = { preview, only: onlyIds.length ? new Set(onlyIds) : null, sent: new Set() };
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    this._write(res, 'hello', { pack: this.pack.version(), schemaVersion: SCHEMA, canvas: { ...CANVAS } });
    this._write(res, 'layout', this.activeLayout());
    this.clients.set(res, c);
    this.ch.clients.add(res);
    this._reconcileTopics();
    c.sent = this._visibleTopics(c);
    for (const name of c.sent) this._snapshot(res, c, name);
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
    return [...live].filter((t) => this.topics.get(t).ch.legacySize > 0).map((topic) => ({ topic, name: nameOf(topic) }));
  }
  status() { return { unified: this.liveCount, layout: this.activeLayout(), legacyWarnings: this.legacyWarnings() }; }
  view() {
    const defs = defaultLayoutFromManifest(this.pack.manifest()).profiles[DEFAULT_PROFILE].layers;
    const topics = [...this._visibleTopics(null)].sort();
    return { layout: this._d, defaults: defs, activeTopics: topics, connections: this.connections() };
  }
}
