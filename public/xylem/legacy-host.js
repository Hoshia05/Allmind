// Host of the six old per-feature OBS pages (/roulette, /roulette-board, /draw, /dogfight, /text, /pets), kept for 2 releases after 0.54.0.
// Each page is now a few lines that call mountLegacy(): the feature's *.layer.js (the same code the unified overlay runs) fills the
// whole browser source, fed by the page's OWN SSE endpoint — so Channel.legacySize still sees it and the double-overlay warning stays right.
// At removal time: delete this file and the six shims.
export async function mountLegacy({ script, sse, events, fit = 'contain', opts = {}, demo = false, preview = false, live = false }) {
  document.head.insertAdjacentHTML('beforeend', '<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent!important;color-scheme:normal}#host{position:fixed;inset:0;overflow:hidden}</style>');
  const el = document.body.appendChild(document.createElement('div'));
  el.id = 'host';
  const handlers = new Map();
  const fonts = new Set();
  const api = {
    id: script, type: script.split('.')[0], size: { w: innerWidth, h: innerHeight }, fit, opts: Object.freeze({ ...opts }), demo, preview,
    on(ev, fn) { let s = handlers.get(ev); if (!s) handlers.set(ev, (s = new Set())); s.add(fn); return () => s.delete(fn); },
    post: (path, body) => (demo || preview ? Promise.resolve({ ok: true, skipped: true })
      : fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) }).then((r) => r.json()).catch(() => ({ ok: false }))),
    loadFont(family, spec = '') {
      if (fonts.has(family)) return Promise.resolve();
      fonts.add(family);
      const l = document.createElement('link');
      l.rel = 'stylesheet';
      l.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}${spec ? ':' + spec : ''}&display=swap`;
      document.head.append(l);
      return new Promise((ok) => { l.onload = l.onerror = ok; setTimeout(ok, 2500); });
    },
    assetUrl: (rel) => `/xylem/${rel}`,
  };
  const inst = (await import(`/xylem/${script}`)).mount(el.attachShadow({ mode: 'open' }), api) || {};
  addEventListener('resize', () => { api.size.w = innerWidth; api.size.h = innerHeight; inst.resize?.(innerWidth, innerHeight); });
  if (demo && !live) return; // a demo page never talks to Allmind
  const es = new EventSource(sse);
  let ver = null;
  es.addEventListener('hello', (e) => { const v = JSON.parse(e.data).pack; if (ver && v !== ver) location.reload(); ver = v; }); // the pack changed: new files
  es.addEventListener('reload', () => location.reload());
  for (const ev of events) {
    es.addEventListener(ev, (e) => {
      let data;
      try { data = JSON.parse(e.data); } catch { return; }
      for (const fn of [...(handlers.get(ev) || [])]) { try { fn(data); } catch (err) { console.error(err); } }
    });
  }
}
