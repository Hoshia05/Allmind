// Helpers every layer of the unified overlay uses (docs/plans/unified-overlay.md §5.2). A layer is ported from a former
// per-feature OBS page; the kit gives it the page things it relied on, but owned by the layer so unmount() can really stop them:
// timers, animation frames, audio, window listeners, and an EventSource-like `es` that listens on the host's one stream.
export function createKit(api) {
  let dead = false;
  const rafs = new Set(), intervals = new Set(), timeouts = new Set(), audios = new Set(), cleanups = [];

  const kit = {
    get dead() { return dead; },
    // same names as the globals, so ported code can shadow them: `const { setTimeout, setInterval, requestAnimationFrame } = kit;`
    requestAnimationFrame(fn) {
      if (dead) return 0;
      const id = window.requestAnimationFrame((t) => { rafs.delete(id); if (!dead) fn(t); });
      rafs.add(id);
      return id;
    },
    setInterval(fn, ms) { if (dead) return 0; const id = window.setInterval(fn, ms); intervals.add(id); return id; },
    setTimeout(fn, ms) {
      if (dead) return 0;
      const id = window.setTimeout(() => { timeouts.delete(id); if (!dead) fn(); }, ms);
      timeouts.add(id);
      return id;
    },
    // the layer's options as URL-style parameters, for ported code that read ?name=value (api.opts is the only source now)
    query() {
      const q = new URLSearchParams();
      for (const [k, v] of Object.entries(api.opts || {})) if (v !== undefined && v !== null) q.set(k, String(v));
      if (api.demo) q.set('demo', '1');
      return q;
    },
    // what the old page did with `new EventSource(...)`: handlers get { data } already parsed
    es() { return { addEventListener: (ev, fn) => api.on(ev, (data) => fn({ data })) }; },
    // an <audio> / Audio the layer owns: paused and dropped on unmount
    audio(a) { audios.add(a); return a; },
    on(target, ev, fn, opts) { target.addEventListener(ev, fn, opts); cleanups.push(() => target.removeEventListener(ev, fn, opts)); },
    onCleanup(fn) { cleanups.push(fn); },
    // A loop that runs only while there is something to animate. step(now) draws one frame; idle() says nothing is left.
    // Event handlers call loop.wake() when something new arrives. Idle layers cost no CPU or GPU on the stream PC.
    loop(step, idle) {
      let running = false;
      const run = (now) => {
        running = false;
        if (dead) return;
        step(now);
        if (idle && idle()) return;
        running = true;
        kit.requestAnimationFrame(run);
      };
      const wake = () => { if (!running && !dead) { running = true; kit.requestAnimationFrame(run); } };
      wake();
      return { wake, get running() { return running; } };
    },
    // Scale a fixed-size stage (e.g. 1920×1080) into the layer's rectangle by the layer's fit mode.
    // Returns { el, resize() }; `el` is a block of designW × designH to put the layer's content in.
    stage(root, designW, designH) {
      const el = document.createElement('div');
      el.style.cssText = `position:absolute;left:0;top:0;width:${designW}px;height:${designH}px;transform-origin:0 0;overflow:hidden`;
      root.append(el);
      const resize = () => {
        const { w, h } = api.size;
        const sx = w / designW, sy = h / designH;
        const fit = api.fit || 'contain';
        let tx = 0, ty = 0, kx = 1, ky = 1;
        if (fit === 'stretch') { kx = sx; ky = sy; }
        else if (fit === 'native') { kx = ky = 1; }
        else { const k = fit === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy); kx = ky = k; tx = (w - designW * k) / 2; ty = (h - designH * k) / 2; }
        el.style.transform = `translate(${tx}px, ${ty}px) scale(${kx}, ${ky})`;
      };
      resize();
      return { el, resize };
    },
    // stop everything the layer started
    unmount() {
      dead = true;
      for (const id of rafs) cancelAnimationFrame(id);
      for (const id of intervals) clearInterval(id);
      for (const id of timeouts) clearTimeout(id);
      for (const a of audios) { try { a.pause(); a.removeAttribute('src'); a.load?.(); } catch {} }
      for (const fn of cleanups.splice(0)) { try { fn(); } catch {} }
      rafs.clear(); intervals.clear(); timeouts.clear(); audios.clear();
    },
  };
  return kit;
}
