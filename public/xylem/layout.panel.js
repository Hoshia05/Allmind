// 오버레이 배치 — where every overlay feature sits on the ONE unified OBS overlay (docs/plans/unified-overlay.md §7.1).
// A scaled 16:9 canvas with drag / resize / snap, a layer list and a numeric inspector. Every change goes live to the overlay
// (POST /api/xylem/overlay/layer, throttled); nothing here opens an EventSource: layout and connection state come from the
// Xylem page's polling (x.onState), and the opt-in live preview is one <iframe> of the overlay itself (?preview=1: silent, never answers).
const W = 1920, H = 1080;
const SNAP = 8;          // canvas px
const SAFE = 40;         // title-safe margin
const GRID = 20;
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; };

export function mount(el, x) {
  const { esc } = x;
  const url = x.overlayUrl('/xylem/overlay.html');
  const pref = (k, d) => { try { const v = localStorage.getItem(`xylem.layout.${k}`); return v == null ? d : v === '1'; } catch { return d; } };
  const setPref = (k, v) => { try { localStorage.setItem(`xylem.layout.${k}`, v ? '1' : '0'); } catch {} };
  const opt = { preview: pref('preview', false), snap: pref('snap', true), hidden: pref('hidden', true), guides: pref('guides', false) };

  let layers = [];   // the active profile's layers, as last known
  let defs = [];     // manifest defaults (for names / per-layer reset)
  let sel = x.params.select || null;
  let drag = null;   // { id, mode, start… } while a pointer is down
  let lastSig = '';
  let off = () => {};
  const pending = new Map(); // id → patch waiting for the next throttled POST
  let flushTimer = 0;

  el.innerHTML = `
    <h1>🖼 오버레이 배치 <span class="pill" id="lyState"></span></h1>
    <section class="card">
      <h2>통합 OBS 오버레이</h2>
      <div class="row">
        <input class="in mono" id="lyUrl" value="${esc(url)}" readonly style="flex:1;min-width:220px">
        <button class="btn sm" id="lyCopy">복사</button>
        <a class="btn ghost sm" href="${esc('/xylem/overlay.html?demo=1')}" target="_blank">미리보기 창 열기</a>
      </div>
      <div class="hint" style="margin-top:6px">OBS 브라우저 소스 <b>하나</b>만 추가해 주세요 — <b>1920 × 1080</b> · 배경 투명 · <b>"OBS를 통해 오디오 제어"</b> 켜기. 기능마다 따로 소스를 추가하지 않아도 돼요. 위치·크기·표시는 아래에서 바로 바꿔요.</div>
      <div id="lyWarn"></div>
    </section>
    <section class="card">
      <div class="lay-bar">
        <label class="check"><input type="checkbox" id="lyPrev"> 미리보기 켜기</label>
        <label class="check"><input type="checkbox" id="lySnap"> 스냅 켜기</label>
        <label class="check"><input type="checkbox" id="lyHid"> 숨긴 레이어 표시</label>
        <label class="check"><input type="checkbox" id="lyGuides"> 격자·안내선</label>
        <button class="btn ghost sm danger" id="lyResetAll" style="margin-left:auto">전체 초기화</button>
      </div>
      <div class="lay-canvas" id="lyCanvas"></div>
      <div class="hint" style="margin-top:6px">끌어서 옮기고, 모서리·변 손잡이로 크기를 바꿔요. <span class="mono">Alt</span>를 누르면 스냅이 잠시 꺼져요 · 방향키 1px (<span class="mono">Shift</span> 10px) · <span class="mono">V</span> 표시/숨김. 기본은 상자만 보여줘서 가벼워요 — "미리보기 켜기"를 누르면 실제 화면이 상자 뒤에 나와요.</div>
    </section>
    <div class="lay-cols">
      <section class="card"><h2>레이어 <span class="muted small">위쪽일수록 앞에 보여요</span></h2><div id="lyList"></div></section>
      <section class="card" id="lyInsp"></section>
    </div>`;
  const $ = (id) => el.querySelector(`#${id}`);
  const canvas = $('lyCanvas');
  for (const [id, k] of [['lyPrev', 'preview'], ['lySnap', 'snap'], ['lyHid', 'hidden'], ['lyGuides', 'guides']]) {
    $(id).checked = opt[k];
    $(id).onchange = () => { opt[k] = $(id).checked; setPref(k, opt[k]); if (k === 'preview') buildCanvas(); else if (k === 'guides') buildCanvas(); else syncBoxes(); };
  }
  $('lyCopy').onclick = () => x.copy(url);

  const byId = (id) => layers.find((l) => l.id === id);
  const nameOf = (l) => l.label || defs.find((d) => d.id === l.id)?.label || l.id;
  const moduleOf = (l) => (x.state?.pack?.modules || []).find((m) => (m.layers || []).some((d) => d.type === l.type));
  const defOf = (l) => (moduleOf(l)?.layers || []).find((d) => d.type === l.type) || null;
  const minOf = (l) => ({ w: defOf(l)?.minSize?.w ?? 64, h: defOf(l)?.minSize?.h ?? 64 });
  const scale = () => canvas.clientWidth / W || 1;

  // ---------- talking to Allmind ----------
  // `force`: after a refused edit; otherwise a reload must not overwrite a drag or edits still on their way
  async function load({ force = false } = {}) {
    if (!force && (drag || pending.size || flushTimer || inflight)) return;
    const r = await fetch('/api/xylem/overlay/layout', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    if (!r?.ok || (!force && (drag || pending.size || flushTimer || inflight))) return;
    defs = r.defaults || [];
    const d = r.layout;
    layers = JSON.parse(JSON.stringify(d.profiles[d.activeProfile].layers));
    lastSig = JSON.stringify(layers);
    if (!sel || !byId(sel)) sel = layers.length ? [...layers].sort((a, b) => b.z - a.z)[0].id : null;
    buildAll();
  }
  // throttled: while dragging, ~20 POSTs a second at most; the local copy is already updated (optimistic)
  function push(id, patch) {
    pending.set(id, { ...(pending.get(id) || {}), ...patch });
    if (!flushTimer) flushTimer = setTimeout(flush, 50);
  }
  // send the drag edits that are still waiting before a POST that depends on them (reset, z-order)
  let inflight = null; // the POSTs being sent right now
  async function settle() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    if (pending.size) await flush();
    if (inflight) await inflight;
  }
  async function flush() {
    flushTimer = 0;
    const jobs = [...pending.entries()];
    pending.clear();
    const prev = inflight; // edits go out in order, even if an earlier batch is still on the wire
    const run = (async () => {
      await prev?.catch(() => {});
      for (const [id, patch] of jobs) {
        const r = await x.post('/api/xylem/overlay/layer', { id, patch });
        if (!r.ok) load({ force: true }); // the server refused (a bad value): go back to what it has
      }
    })();
    inflight = run;
    try { await run; } finally { if (inflight === run) inflight = null; }
  }
  function edit(id, patch, { render = true } = {}) {
    const l = byId(id);
    if (!l) return;
    Object.assign(l, patch);
    lastSig = JSON.stringify(layers);
    push(id, patch);
    if (render) { syncBoxes(); buildInspector(); }
  }

  // ---------- canvas ----------
  const iframe = () => canvas.querySelector('iframe');
  function buildCanvas() {
    canvas.innerHTML = '';
    canvas.classList.toggle('grid', opt.guides);
    if (opt.preview) {
      const f = document.createElement('iframe');
      f.src = '/xylem/overlay.html?preview=1';
      f.title = '오버레이 미리보기';
      canvas.append(f);
    }
    if (opt.guides) {
      const add = (cls, css) => { const g = document.createElement('div'); g.className = `lay-guide ${cls}`; Object.assign(g.style, css); canvas.append(g); };
      add('v', { left: '50%' }); add('h', { top: '50%' });
      add('safe', { left: `${SAFE / W * 100}%`, top: `${SAFE / H * 100}%`, right: `${SAFE / W * 100}%`, bottom: `${SAFE / H * 100}%` });
    }
    for (const l of layers) {
      const b = document.createElement('div');
      b.className = 'lay-box';
      b.dataset.id = l.id;
      b.style.setProperty('--c', `hsl(${hue(l.type)} 70% 58%)`);
      canvas.append(b);
    }
    const fr = document.createElement('div');
    fr.className = 'lay-frame';
    fr.id = 'lyFrame';
    fr.innerHTML = HANDLES.map((h) => `<div class="lay-h" data-h="${h}"></div>`).join('');
    canvas.append(fr);
    syncBoxes();
  }
  const pc = (v, total) => `${v / total * 100}%`;
  function syncBoxes() {
    const k = scale();
    canvas.style.setProperty('--gx', `${GRID * k}px`);
    canvas.style.setProperty('--gy', `${GRID * k}px`);
    const f = iframe();
    if (f) f.style.transform = `scale(${k})`;
    for (const b of canvas.querySelectorAll('.lay-box')) {
      const l = byId(b.dataset.id);
      if (!l) { b.remove(); continue; }
      b.hidden = !l.visible && !opt.hidden;
      b.classList.toggle('hid', !l.visible);
      b.style.pointerEvents = l.visible ? '' : 'none'; // a hidden full-canvas box must not take the pointer from the layers under it (pick it in the list)
      b.classList.toggle('lock', !!l.locked);
      b.classList.toggle('sel', l.id === sel);
      Object.assign(b.style, { left: pc(l.x, W), top: pc(l.y, H), width: pc(l.w, W), height: pc(l.h, H), zIndex: String(l.z) });
      b.innerHTML = `${l.locked ? '🔒 ' : ''}${esc(nameOf(l))}<small>${l.w}×${l.h}</small>`;
      b.title = `${nameOf(l)} (${l.x}, ${l.y})`;
    }
    const s = byId(sel), fr = $('lyFrame');
    if (fr) {
      fr.hidden = !s || (!s.visible && !opt.hidden);
      fr.style.pointerEvents = s && !s.locked ? 'auto' : 'none';
      fr.style.cursor = 'move';
      if (s) Object.assign(fr.style, { left: pc(s.x, W), top: pc(s.y, H), width: pc(s.w, W), height: pc(s.h, H), zIndex: '1003' });
      for (const h of fr.querySelectorAll('.lay-h')) h.hidden = !!s?.locked;
    }
  }
  const ro = new ResizeObserver(() => syncBoxes());
  ro.observe(canvas);

  // ---------- snapping ----------
  const snapTargets = (skip) => {
    const xs = [0, W / 2, W, SAFE, W - SAFE], ys = [0, H / 2, H, SAFE, H - SAFE];
    for (const o of layers) {
      if (o.id === skip || !o.visible) continue;
      xs.push(o.x, o.x + o.w / 2, o.x + o.w); ys.push(o.y, o.y + o.h / 2, o.y + o.h);
    }
    return { xs, ys };
  };
  // nearest target to any of `vals` within SNAP; returns the shift to apply and the line to draw
  function pull(vals, targets, grid) {
    let best = null;
    for (const v of vals) for (const t of targets) {
      const d = t - v;
      if (Math.abs(d) <= SNAP && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, line: t };
    }
    if (!best && grid) { const g = Math.round(vals[0] / GRID) * GRID - vals[0]; if (Math.abs(g) <= SNAP / 2) best = { d: g, line: null }; }
    return best;
  }
  function drawSnap(sx, sy) {
    for (const n of canvas.querySelectorAll('.lay-snap')) n.remove();
    const add = (cls, css) => { const g = document.createElement('div'); g.className = `lay-snap ${cls}`; Object.assign(g.style, css); canvas.append(g); };
    if (sx?.line != null) add('v', { left: pc(sx.line, W) });
    if (sy?.line != null) add('h', { top: pc(sy.line, H) });
  }

  // ---------- pointer: move and resize ----------
  canvas.addEventListener('pointerdown', (ev) => {
    const hnd = ev.target.closest('.lay-h');
    const onFrame = !hnd && ev.target.closest('.lay-frame'); // the selected layer's frame sits above every box: it takes the pointer, whatever covers or hides the layer
    const box = ev.target.closest('.lay-box');
    const id = hnd || onFrame ? sel : box?.dataset.id;
    if (!id) return;
    const l = byId(id);
    if (!l) return;
    if (id !== sel) { sel = id; syncBoxes(); buildList(); buildInspector(); }
    if (l.locked) return;
    canvas.setPointerCapture(ev.pointerId);
    drag = { id, mode: hnd ? hnd.dataset.h : 'move', px: ev.clientX, py: ev.clientY, o: { x: l.x, y: l.y, w: l.w, h: l.h }, ratio: l.w / l.h };
    ev.preventDefault();
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    const l = byId(drag.id);
    if (!l) return;
    const k = scale();
    const dx = (ev.clientX - drag.px) / k, dy = (ev.clientY - drag.py) / k;
    const o = drag.o, min = minOf(l);
    const snapOn = opt.snap && !ev.altKey;
    const T = snapTargets(l.id);
    let { x: nx, y: ny, w: nw, h: nh } = o;
    let sx = null, sy = null;
    if (drag.mode === 'move') {
      nx = o.x + dx; ny = o.y + dy;
      if (snapOn) {
        sx = pull([nx, nx + o.w / 2, nx + o.w], T.xs, opt.guides); sy = pull([ny, ny + o.h / 2, ny + o.h], T.ys, opt.guides);
        if (sx) nx += sx.d;
        if (sy) ny += sy.d;
      }
    } else {
      const m = drag.mode;
      let left = o.x, right = o.x + o.w, top = o.y, bottom = o.y + o.h;
      if (m.includes('w')) left = o.x + dx;
      if (m.includes('e')) right = o.x + o.w + dx;
      if (m.includes('n')) top = o.y + dy;
      if (m.includes('s')) bottom = o.y + o.h + dy;
      if (snapOn) {
        if (m.includes('w')) { sx = pull([left], T.xs, opt.guides); if (sx) left += sx.d; }
        if (m.includes('e')) { sx = pull([right], T.xs, opt.guides); if (sx) right += sx.d; }
        if (m.includes('n')) { sy = pull([top], T.ys, opt.guides); if (sy) top += sy.d; }
        if (m.includes('s')) { sy = pull([bottom], T.ys, opt.guides); if (sy) bottom += sy.d; }
      }
      if (right - left < min.w) { if (m.includes('w')) left = right - min.w; else right = left + min.w; }
      if (bottom - top < min.h) { if (m.includes('n')) top = bottom - min.h; else bottom = top + min.h; }
      if (right - left > W) { if (m.includes('w')) left = right - W; else right = left + W; }
      if (bottom - top > H) { if (m.includes('n')) top = bottom - H; else bottom = top + H; }
      nw = right - left; nh = bottom - top; nx = left; ny = top;
      if (ev.shiftKey && m.length === 2) { // corner + Shift keeps the shape
        const loW = Math.max(min.w, min.h * drag.ratio);
        const hiW = Math.min(W, H * drag.ratio);
        nw = clamp(nw, loW, Math.max(loW, hiW));
        nh = nw / drag.ratio;
        nw = Math.round(clamp(nw, min.w, W));
        nh = Math.round(clamp(nh, min.h, H));
        if (m.includes('w')) nx = o.x + o.w - nw;
        if (m.includes('n')) ny = o.y + o.h - nh;
      }
    }
    nx = Math.round(clamp(nx, -W, W)); ny = Math.round(clamp(ny, -H, H));
    nw = Math.round(clamp(nw, min.w, W)); nh = Math.round(clamp(nh, min.h, H));
    drawSnap(sx, sy);
    edit(l.id, { x: nx, y: ny, w: nw, h: nh }, { render: false });
    syncBoxes();
    fillNumbers();
  });
  const endDrag = () => { if (!drag) return; drag = null; drawSnap(null, null); };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  const onKey = (ev) => {
    const t = ev.target;
    if (t?.closest?.('input, textarea, select, button, a, [contenteditable]') || ev.ctrlKey || ev.metaKey || !sel) return;
    const l = byId(sel);
    if (!l) return;
    const step = ev.shiftKey ? 10 : 1;
    const arrows = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (arrows[ev.key] && !l.locked) { const [dx, dy] = arrows[ev.key]; edit(l.id, { x: clamp(l.x + dx, -W, W), y: clamp(l.y + dy, -H, H) }); ev.preventDefault(); }
    else if (ev.key === ' ' || ev.key.toLowerCase() === 'v') { edit(l.id, { visible: !l.visible }); buildList(); ev.preventDefault(); }
  };
  document.addEventListener('keydown', onKey);

  // ---------- layer list ----------
  function buildList() {
    const list = [...layers].sort((a, b) => b.z - a.z);
    $('lyList').innerHTML = list.map((l, i) => `
      <div class="lay-row ${l.id === sel ? 'sel' : ''} ${l.visible ? '' : 'hid'}" data-id="${esc(l.id)}">
        <button data-act="vis" title="${l.visible ? '숨기기' : '보이기'}">${l.visible ? '👁' : '🚫'}</button>
        <button data-act="lock" title="${l.locked ? '잠금 해제' : '잠그기'}">${l.locked ? '🔒' : '🔓'}</button>
        <span class="nm">${esc(defOf(l)?.icon || moduleOf(l)?.icon || '▫')} ${esc(nameOf(l))}</span>
        <button data-act="up" title="앞으로" ${i === 0 ? 'disabled' : ''}>▲</button>
        <button data-act="down" title="뒤로" ${i === list.length - 1 ? 'disabled' : ''}>▼</button>
        ${moduleOf(l) ? '<button data-act="open" title="이 기능의 설정">설정 →</button>' : ''}
      </div>`).join('') || '<p class="muted">레이어가 없어요.</p>';
  }
  $('lyList').addEventListener('click', async (ev) => {
    const row = ev.target.closest('.lay-row');
    if (!row) return;
    const l = byId(row.dataset.id);
    const act = ev.target.closest('button[data-act]')?.dataset.act;
    if (!l) return;
    if (act === 'vis') edit(l.id, { visible: !l.visible });
    else if (act === 'lock') edit(l.id, { locked: !l.locked });
    else if (act === 'open') return x.go(moduleOf(l).id);
    else if (act === 'up' || act === 'down') {
      const list = [...layers].sort((a, b) => b.z - a.z);
      const i = list.findIndex((o) => o.id === l.id), j = act === 'up' ? i - 1 : i + 1;
      const other = list[j];
      if (!other) return;
      let zl = other.z, zo = l.z;
      if (zl === zo) zl = clamp(zl + (act === 'up' ? 1 : -1), 0, 999); // equal z: just step past the neighbour
      l.z = zl; other.z = zo === l.z ? other.z : zo;
      lastSig = JSON.stringify(layers);
      await settle();
      const r = await x.post('/api/xylem/overlay/layout', { layers: [{ id: l.id, z: l.z }, { id: other.id, z: other.z }] });
      if (!r.ok) load();
    } else sel = l.id;
    syncBoxes(); buildList(); buildInspector();
  });

  // ---------- inspector ----------
  function buildInspector() {
    const l = byId(sel);
    const box = $('lyInsp');
    if (!l) { box.innerHTML = '<h2>선택한 레이어</h2><p class="muted">왼쪽 목록이나 캔버스에서 레이어를 골라 주세요.</p>'; return; }
    const d = defOf(l);
    const fitable = !!d?.fitable;
    box.innerHTML = `
      <h2>${esc(nameOf(l))}</h2>
      <div class="lay-num">
        ${[['X', 'x', -W, W], ['Y', 'y', -H, H], ['너비', 'w', minOf(l).w, W], ['높이', 'h', minOf(l).h, H], ['순서 (Z)', 'z', 0, 999]].map(([lab, k, lo, hi]) =>
          `<label class="field">${lab}<input class="in" type="number" data-k="${k}" min="${lo}" max="${hi}" value="${l[k]}"></label>`).join('')}
      </div>
      <label class="field" style="margin-top:10px">투명도 <span class="muted small" id="lyOpV">${Math.round(l.opacity * 100)}%</span><input type="range" id="lyOp" min="0" max="100" value="${Math.round(l.opacity * 100)}"></label>
      <div class="row" style="margin-top:10px;flex-wrap:wrap">
        <button class="btn ghost sm" data-q="full">전체 화면</button>
        <button class="btn ghost sm" data-q="cx">가로 가운데</button>
        <button class="btn ghost sm" data-q="cy">세로 가운데</button>
        <button class="btn ghost sm" data-q="reset">기본값으로 되돌리기</button>
      </div>
      ${fitable ? `<label class="field" style="margin-top:10px">맞춤 방식<select class="in" id="lyFit">${[['contain', '비율 유지'], ['cover', '꽉 채우기 (넘치는 부분은 잘려요)'], ['stretch', '늘려서 맞추기'], ['native', '원본 크기']].map(([v, t]) => `<option value="${v}" ${l.fit === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>` : ''}
      ${d?.hasAudio ? '<div class="hint" style="margin-top:8px">🔊 이 레이어는 소리가 나요. 볼륨은 이 기능의 설정에서 바꿔요.</div>' : ''}`;
  }
  function fillNumbers() {
    const l = byId(sel);
    if (!l) return;
    for (const i of $('lyInsp').querySelectorAll('input[data-k]')) if (document.activeElement !== i) i.value = l[i.dataset.k];
  }
  $('lyInsp').addEventListener('change', (ev) => {
    const l = byId(sel);
    const t = ev.target;
    if (!l) return;
    if (t.dataset.k) {
      if (t.value.trim() === '') { t.value = l[t.dataset.k]; return; }
      const n = Number(t.value);
      if (!Number.isFinite(n)) { t.value = l[t.dataset.k]; return; }
      edit(l.id, { [t.dataset.k]: Math.round(n) });
      if (t.dataset.k === 'z') buildList();
    } else if (t.id === 'lyFit') edit(l.id, { fit: t.value });
  });
  $('lyInsp').addEventListener('input', (ev) => {
    const l = byId(sel);
    if (l && ev.target.id === 'lyOp') { $('lyOpV').textContent = `${ev.target.value}%`; edit(l.id, { opacity: Number(ev.target.value) / 100 }, { render: false }); }
  });
  $('lyInsp').addEventListener('click', async (ev) => {
    const q = ev.target.closest('button[data-q]')?.dataset.q;
    const l = byId(sel);
    if (!q || !l) return;
    if (q === 'full') edit(l.id, { x: 0, y: 0, w: W, h: H });
    else if (q === 'cx') edit(l.id, { x: Math.round((W - l.w) / 2) });
    else if (q === 'cy') edit(l.id, { y: Math.round((H - l.h) / 2) });
    else if (q === 'reset') {
      await settle();
      const r = await x.post('/api/xylem/overlay/reset', { id: l.id });
      if (r.ok) { layers = JSON.parse(JSON.stringify(r.layers)); lastSig = JSON.stringify(layers); buildAll(); x.toast('기본값으로 되돌렸어요'); }
    }
  });
  $('lyResetAll').onclick = async () => {
    if (!confirm('모든 레이어의 위치·크기·표시를 처음 상태로 되돌릴까요?')) return;
    await settle();
    const r = await x.post('/api/xylem/overlay/reset', {});
    if (r.ok) { layers = JSON.parse(JSON.stringify(r.layers)); lastSig = JSON.stringify(layers); buildAll(); x.toast('처음 배치로 되돌렸어요'); }
  };

  function buildAll() { buildCanvas(); buildList(); buildInspector(); }

  // ---------- live state (polled by the Xylem page) ----------
  off = x.onState((s) => {
    const n = s.overlay?.unified || 0;
    $('lyState').className = `pill ${n ? 'ok' : ''}`;
    $('lyState').textContent = n ? `통합 오버레이 ${n}개 연결됨` : '연결 안 됨';
    const w = s.overlay?.legacyWarnings || [];
    const html = w.map((e) => `<div class="lay-warn">⚠ ${esc(e.name)} 구버전 오버레이와 통합 오버레이가 동시에 열려 있어요 — 소리·연출이 두 번 나올 수 있으니 OBS에서 옛날 소스를 꺼 주세요.</div>`).join('');
    if ($('lyWarn').dataset.html !== html) { $('lyWarn').innerHTML = html; $('lyWarn').dataset.html = html; }
    // a change made on another device: take it unless a drag or a pending push is in progress
    const remote = s.overlay?.layout?.layers;
    if (remote && !drag && !pending.size && !flushTimer && JSON.stringify(remote) !== lastSig) {
      layers = JSON.parse(JSON.stringify(remote));
      lastSig = JSON.stringify(layers);
      if (!byId(sel)) sel = layers[0]?.id || null;
      buildAll();
    }
  });

  load();
  return () => {
    ro.disconnect();
    off();
    document.removeEventListener('keydown', onKey);
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    // Xylem can unmount this panel during navigation or pack refresh; don't lose the last drag edit.
    if (pending.size) void flush();
  };
}
