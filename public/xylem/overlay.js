// Host of the unified overlay (docs/plans/unified-overlay.md). One 1920×1080 stage; every visible layer is a module
// (<type>.layer.js) mounted into its own ShadowRoot inside a positioned wrapper. Hidden layers are never loaded: no DOM,
// no timers, no audio — and the server stops feeding their features (see modules/xylem/overlay.js).
import { connect } from './overlay-bus.js';

const P = new URLSearchParams(location.search);
const DEMO = P.get('demo') === '1';
const PREVIEW = P.get('preview') === '1'; // inside the layout editor: silent, never answers the server
const ONLY = new Set(String(P.get('only') || '').split(',').map((s) => s.trim()).filter(Boolean));
const W = 1920, H = 1080;

const stage = document.getElementById('stage');
let packVersion = null;
let defs = new Map(); // layer type → { script, topic, … } from manifest.json
const layers = new Map(); // id → mounted entry
const fonts = new Set();

// ---------- canvas → OBS browser source size ----------
function fit() { stage.style.transform = `translate(-50%, -50%) scale(${Math.min(innerWidth / W, innerHeight / H)})`; }
addEventListener('resize', fit);
fit();

// ---------- events are handled strictly in order; imports of newly shown layers run beside that and buffer their events ----------
let chain = Promise.resolve();
const enqueue = (fn) => { chain = chain.then(fn).catch((e) => console.error('[overlay]', e)); };

const defsReady = fetch('/xylem/manifest.json', { cache: 'no-store' }).then((r) => r.json()).then((m) => {
  for (const mod of m.modules || []) for (const l of mod.layers || []) if (l?.type && !defs.has(l.type)) defs.set(l.type, l);
}).catch((e) => console.error('[overlay] manifest', e));

function makeApi(entry, layer) {
  const { id, def } = entry;
  const api = {
    id, type: layer.type, size: { w: layer.w, h: layer.h }, fit: layer.fit, opts: Object.freeze({ ...layer.opts }),
    demo: DEMO, preview: PREVIEW,
    on(event, fn) {
      let set = entry.handlers.get(event);
      if (!set) entry.handlers.set(event, (set = new Set()));
      set.add(fn);
      return () => set.delete(fn);
    },
    post(path, body) {
      if (DEMO || PREVIEW) return Promise.resolve({ ok: true, skipped: true });
      return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })
        .then((r) => r.json()).catch(() => ({ ok: false }));
    },
    // @font-face inside a ShadowRoot is not loaded by Chromium, so fonts go to the page's <head> (once per family)
    loadFont(family, spec = '') {
      if (fonts.has(family)) return Promise.resolve();
      fonts.add(family);
      const l = document.createElement('link');
      l.rel = 'stylesheet';
      l.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}${spec ? ':' + spec : ''}&display=swap`;
      document.head.append(l);
      return new Promise((ok) => { l.onload = l.onerror = ok; setTimeout(ok, 2500); });
    },
    assetUrl: (rel) => `/xylem/${rel}?v=${encodeURIComponent(packVersion || '')}`,
  };
  return api;
}

function place(el, l) {
  const s = el.style;
  s.left = `${l.x}px`; s.top = `${l.y}px`; s.width = `${l.w}px`; s.height = `${l.h}px`;
  s.zIndex = String(l.z); s.opacity = String(l.opacity);
}

function dispatch(entry, event, data) {
  for (const fn of [...(entry.handlers.get(event) || [])]) { try { fn(data); } catch (e) { console.error(`[overlay] ${entry.id}.${event}:`, e); } }
}

function show(layer, def) {
  const el = document.createElement('div');
  el.className = 'xy-layer';
  el.dataset.layerId = layer.id;
  place(el, layer);
  stage.append(el);
  const root = el.attachShadow({ mode: 'open' });
  const entry = { id: layer.id, def, el, root, handlers: new Map(), buf: [], ready: false, dead: false, inst: null, api: null, key: '' };
  entry.api = makeApi(entry, layer);
  entry.key = JSON.stringify([layer.w, layer.h, layer.fit, layer.opts]);
  layers.set(layer.id, entry);
  import(`/xylem/${def.script}?v=${encodeURIComponent(packVersion || '')}`).then((mod) => {
    if (entry.dead) return;
    entry.inst = mod.mount(root, entry.api) || {};
    entry.ready = true;
    for (const [ev, data] of entry.buf.splice(0)) dispatch(entry, ev, data); // events that arrived while the module was loading, in order
  }).catch((e) => { console.error(`[overlay] ${layer.id}:`, e); hide(entry); });
}

function hide(entry) {
  entry.dead = true;
  layers.delete(entry.id);
  try { entry.inst?.unmount?.(); } catch (e) { console.error(`[overlay] ${entry.id} unmount:`, e); }
  entry.handlers.clear();
  entry.el.remove();
}

function applyLayout({ layers: list }) {
  const wanted = new Map();
  for (const l of list || []) {
    if (ONLY.size && !ONLY.has(l.id)) continue;
    const def = defs.get(l.type);
    if (l.visible && def) wanted.set(l.id, [l, def]); // a type this pack doesn't ship stays in the layout but is never mounted
  }
  for (const entry of [...layers.values()]) if (!wanted.has(entry.id)) hide(entry);
  for (const [id, [l, def]] of wanted) {
    const entry = layers.get(id);
    if (!entry) { show(l, def); continue; }
    place(entry.el, l); // z, position and opacity change in place: nothing is reloaded
    const key = JSON.stringify([l.w, l.h, l.fit, l.opts]);
    if (key === entry.key) continue;
    const sizeChanged = entry.api.size.w !== l.w || entry.api.size.h !== l.h || entry.api.fit !== l.fit;
    const optsChanged = JSON.stringify(entry.api.opts) !== JSON.stringify(l.opts);
    entry.key = key;
    entry.api.size.w = l.w; entry.api.size.h = l.h; entry.api.fit = l.fit;
    entry.api.opts = Object.freeze({ ...l.opts });
    try {
      if (sizeChanged) entry.inst?.resize?.(l.w, l.h);
      if (optsChanged) entry.inst?.update?.(entry.api.opts);
    } catch (e) { console.error(`[overlay] ${entry.id}:`, e); }
  }
}

// a demo or preview is never an "open overlay"; ?only= goes to the server so unlisted features stay switched off
const qs = new URLSearchParams();
if (PREVIEW || DEMO) qs.set('preview', '1');
if (ONLY.size) qs.set('only', [...ONLY].join(','));
const url = `/api/xylem/overlay/events${qs.size ? `?${qs}` : ''}`;
connect(url, {
  hello: (d) => {
    if (packVersion && d.pack !== packVersion) return location.reload(); // reconnected to a different pack
    packVersion = d.pack;
  },
  layout: (d) => enqueue(async () => { await defsReady; applyLayout(d); }),
  topic: (d) => enqueue(() => {
    for (const entry of layers.values()) {
      if (entry.def.topic !== d.topic) continue;
      if (entry.ready) dispatch(entry, d.event, d.data);
      else entry.buf.push([d.event, d.data]);
    }
  }),
  reload: () => location.reload(),
});
