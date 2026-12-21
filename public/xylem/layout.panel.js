// 오버레이 배치 — where every overlay feature sits on the ONE unified OBS overlay, per OBS scene (docs/plans/unified-overlay.md §7.1 + the per-scene layouts hand-off).
// A scaled 16:9 canvas with drag / resize / rotate / snap, a layer list and a numeric inspector. Edits go to the SELECTED layout
// (기본 배치 or one scene's own copy), never to "whatever is on air": the profile id is captured when a gesture or edit starts.
// Nothing here opens an EventSource: layout revision and connection state come from the Xylem page's polling (x.onState); the opt-in
// preview is ONE muted <iframe> of the overlay pinned to the selected profile (/xylem/overlay.html?preview=1&profile=<id>).
import { createHistory } from './undo.js';

const W = 1920, H = 1080;
const SNAP = 8;          // canvas px
const SAFE = 40;         // title-safe margin
const GRID = 20;
const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const ANCH = [['tl', '↖'], ['tc', '↑'], ['tr', '↗'], ['ml', '←'], ['mc', '•'], ['mr', '→'], ['bl', '↙'], ['bc', '↓'], ['br', '↘']];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; };
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k); // scene names are user data: "__proto__" must stay a plain key
// Module scope: switching Xylem tabs keeps the undo steps. histRev = the revision our own last write produced; a history is only
// valid while the saved layout is still at it, so an edit from another device (a different revision) drops it.
const hist = createHistory();
let histRev = null;
const sameVal = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const rad = (d) => d * Math.PI / 180;
const wrapDeg = (d) => { let r = ((d + 180) % 360 + 360) % 360 - 180; if (r === -180 && d > 0) r = 180; return Math.round(r); };

export function mount(el, x) {
  const { esc } = x;
  const url = x.overlayUrl('/xylem/overlay.html');
  const pref = (k, d) => { try { const v = localStorage.getItem(`xylem.layout.${k}`); return v == null ? d : v === '1'; } catch { return d; } };
  const setPref = (k, v) => { try { localStorage.setItem(`xylem.layout.${k}`, v ? '1' : '0'); } catch {} };
  const opt = { preview: pref('preview', false), snap: pref('snap', true), hidden: pref('hidden', true), guides: pref('guides', false), keep: false };

  let view = null;      // last GET: { layout, defaults, obs, revision }; layer edits are applied to it in place (optimistic)
  let rev = null;       // opaque revision: the last loaded one, advanced only by successful write responses
  let target = { scene: null }; // what is being edited: { scene: null } = 기본 배치, else an exact OBS scene name
  let started = false;  // the first load picks the target (Program's own layout, else 기본 배치); after that it only changes when Stan chooses
  let sel = x.params.select || null;
  let drag = null;      // { pid, id, mode, … } while a pointer is down
  let obs = null;       // live connection / Program scene, from the poll
  let globSig = '';
  let lastPollRev = null;
  let loadSeq = 0;
  let broken = false;   // a refused write: further queued writes are dropped until the refetch lands
  let off = () => {};
  const pending = new Map(); // `${pid}\0${id}` → { pid, id, patch } waiting for the next throttled POST
  let flushTimer = 0;
  let tail = Promise.resolve(); // writes go out strictly one after another
  let inflightN = 0;
  let stepping = false; // an undo / redo is on its way to the server
  let opGesture = null; // the opacity slider: snapshot taken at its first input, pushed on change
  let msgTimer = 0;

  el.innerHTML = `
    <h1>🖼 오버레이 배치 <span class="pill" id="lyState"></span></h1>
    <section class="card">
      <h2>통합 OBS 오버레이</h2>
      <div class="row">
        <input class="in mono" id="lyUrl" value="${esc(url)}" readonly style="flex:1;min-width:220px">
        <button class="btn sm" id="lyCopy">복사</button>
        <a class="btn ghost sm" href="${esc('/xylem/overlay.html?demo=1')}" target="_blank">미리보기 창 열기</a>
      </div>
      <div class="hint" style="margin-top:6px">OBS 브라우저 소스 <b>하나</b>만 추가해 주세요 — <b>1920 × 1080</b> · 배경 투명 · <b>"OBS를 통해 오디오 제어"</b> 켜기 · <b>"표시되지 않을 때 소스 종료"</b>와 <b>"장면이 활성화되면 브라우저 새로고침"</b>은 끄기. 장면마다 같은 소스를 쓰면, 장면을 바꿀 때 아래에서 정한 배치로 바로 바뀌어요.</div>
      <div id="lyWarn"></div>
    </section>
    <section class="card">
      <div class="lay-scene">
        <span class="pill" id="lyLive"></span>
        <label class="field" style="margin:0;flex:1;min-width:200px">편집할 배치<select class="in" id="lyTarget"></select></label>
        <span class="muted small" id="lyObs"></span>
      </div>
      <div class="lay-scene" id="lyActs" hidden>
        <label class="field" style="margin:0;flex:1;min-width:180px">복사할 원본<select class="in" id="lyCopySrc"></select></label>
        <button class="btn sm" id="lyMake">장면 배치 만들기</button>
        <button class="btn ghost sm" id="lyCopyBtn">이 장면에 복사</button>
        <button class="btn ghost sm danger" id="lyUseDefault">기본 배치 사용</button>
      </div>
      <div class="hint" id="lyScope" style="margin-bottom:8px"></div>
      <div class="lay-warn" id="lyErr" role="alert" hidden></div>
      <div class="lay-bar">
        <label class="check"><input type="checkbox" id="lyPrev"> 미리보기 켜기</label>
        <label class="check"><input type="checkbox" id="lySnap"> 스냅 켜기</label>
        <label class="check"><input type="checkbox" id="lyHid"> 숨긴 레이어 표시</label>
        <label class="check"><input type="checkbox" id="lyGuides"> 격자·안내선</label>
        <label class="check"><input type="checkbox" id="lyKeep"> 비율 유지</label>
        <button class="btn ghost sm" id="lyUndo" title="Ctrl+Z" disabled>되돌리기</button>
        <button class="btn ghost sm" id="lyRedo" title="Ctrl+Shift+Z" disabled>다시 하기</button>
        <span class="muted small" id="lyHistMsg" role="status"></span>
        <button class="btn ghost sm danger" id="lyResetAll" style="margin-left:auto">이 배치 전체 초기화</button>
      </div>
      <div class="hint" id="lyPrevNote" hidden></div>
      <div class="lay-canvas" id="lyCanvas"></div>
      <div class="hint" style="margin-top:6px">끌어서 옮기고, 모서리·변 손잡이로 크기를, 위쪽 동그란 손잡이로 각도를 바꿔요. 아이패드에서는 아래 숫자 칸과 ±15° 버튼도 쓸 수 있어요. <span class="mono">Alt</span>를 누르면 스냅이 잠시 꺼져요 · 방향키 1px (<span class="mono">Shift</span> 10px) · <span class="mono">V</span> 표시/숨김. 기본은 상자만 보여줘서 가벼워요 — "미리보기 켜기"를 누르면 선택한 배치의 실제 화면이 상자 뒤에 나와요.</div>
    </section>
    <div class="lay-cols">
      <section class="card"><h2>레이어 <span class="muted small">위쪽일수록 앞에 보여요</span></h2><div id="lyList"></div></section>
      <section class="card" id="lyInsp"></section>
    </div>`;
  const $ = (id) => el.querySelector(`#${id}`);
  const canvas = $('lyCanvas');
  for (const [id, k] of [['lyPrev', 'preview'], ['lySnap', 'snap'], ['lyHid', 'hidden'], ['lyGuides', 'guides'], ['lyKeep', 'keep']]) {
    $(id).checked = opt[k];
    $(id).onchange = () => {
      opt[k] = $(id).checked;
      if (k !== 'keep') setPref(k, opt[k]);
      if (k === 'preview') { $('lyPrevNote').hidden = true; syncPreview(); } else if (k === 'guides') buildCanvas(); else if (k !== 'keep') syncBoxes();
    };
  }
  $('lyCopy').onclick = () => x.copy(url);

  // ---------- model helpers ----------
  const profiles = () => view?.layout?.profiles || {};
  const prof = (id) => (own(profiles(), id) ? profiles()[id] : null);
  const sceneMap = () => view?.layout?.sceneMap || {};
  const mappedId = (scene) => (own(sceneMap(), scene) ? sceneMap()[scene] : null);
  const pidOf = (t) => (t.scene == null ? 'default' : mappedId(t.scene));
  const readonly = () => pidOf(target) == null;            // an unmapped scene: shows default's geometry, edits nothing
  const effId = () => pidOf(target) ?? 'default';
  const layers = () => prof(effId())?.layers || [];
  const layerIn = (pid, id) => (prof(pid)?.layers || []).find((l) => l.id === id);
  const byId = (id) => layers().find((l) => l.id === id);
  const catalog = () => (obs?.scenes || view?.obs?.scenes || []);
  const sceneNames = () => { const c = catalog(); return [...c, ...Object.keys(sceneMap()).filter((n) => !c.includes(n))]; };
  const boxIdOf = (l) => String(l.binding?.boxId ?? l.binding?.id ?? '');
  const featureBox = (l) => (x.state?.text?.boxes || []).find((b) => String(b.id) === boxIdOf(l));
  // the text panel's own anchor / offsets: what a box uses until a layout overrides them (기본 위치 사용)
  const basePlacement = (l) => { const s = featureBox(l)?.style || {}; return { anchor: s.anchor || 'bc', offsetX: Number.isFinite(s.offsetX) ? s.offsetX : 0, offsetY: Number.isFinite(s.offsetY) ? s.offsetY : 80 }; };
  const hiddenSet = () => new Set(view?.layout?.hiddenLayers || []);
  // the all-scenes switch: text and decor own theirs (their feature panels), everything else lives in the layout document
  const globalHidden = (l) => (l.type === 'text-box' ? featureBox(l)?.visible === false : l.type === 'decor' ? x.state?.decor?.enabled === false : hiddenSet().has(l.id));
  const nameOf = (l) => l.label || (l.type === 'text-box' ? `텍스트 ${boxIdOf(l) || ''}`.trim() : '') || (view?.defaults || []).find((d) => d.id === l.id)?.label || l.id;
  // a v2 text-box layer is one instance of the pack's `text` layer definition (sizing, fit, settings link) when it has no definition of its own
  const typeIs = (l, d) => d.type === l.type || (l.type === 'text-box' && d.type === 'text');
  const moduleOf = (l) => (x.state?.pack?.modules || []).find((m) => (m.layers || []).some((d) => d.type === l.type)) || (x.state?.pack?.modules || []).find((m) => (m.layers || []).some((d) => typeIs(l, d)));
  const defOf = (l) => (moduleOf(l)?.layers || []).find((d) => d.type === l.type) || (moduleOf(l)?.layers || []).find((d) => typeIs(l, d)) || null;
  const minOf = (l) => ({ w: defOf(l)?.minSize?.w ?? 64, h: defOf(l)?.minSize?.h ?? 64 });
  const scale = () => canvas.clientWidth / W || 1;
  const targetName = () => (target.scene == null ? '기본 배치' : target.scene);
  const busy = () => !!(drag || pending.size || flushTimer || inflightN);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  // stacking: back → front by z; layers with the same z keep their saved order (a later layer is in front)
  const stack = () => layers().map((l, i) => [l, i]).sort((a, b) => a[0].z - b[0].z || a[1] - b[1]).map((e) => e[0]);
  const front = () => stack().reverse();
  // one step toward the front (dir +1) or back (-1) → the z changes to send, or null at the end of the stack.
  // Two layers whose z values are unique swap them; if either shares its z with another layer (migrated text boxes do) the whole stack
  // is renumbered 0..n-1 in its new order, so ties, 0 and 999 can never leave a move without effect or reshuffle other layers.
  function planMove(l, dir) {
    const s = stack(), i = s.indexOf(l), j = i + dir, o = s[j];
    if (!o) return null;
    const unique = (m) => s.filter((n) => n.z === m.z).length === 1;
    if (unique(l) && unique(o)) return [{ id: l.id, z: o.z }, { id: o.id, z: l.z }];
    const t = [...s]; t[i] = o; t[j] = l;
    return t.map((m, r) => ({ id: m.id, z: r })).filter((u) => s.find((m) => m.id === u.id).z !== u.z);
  }

  // ---------- talking to Allmind ----------
  const showErr = (msg) => { const e = $('lyErr'); e.textContent = msg; e.hidden = false; };
  const clearErr = () => { $('lyErr').hidden = true; };
  // every write: one after another, each with the revision the previous response returned; a refusal drops what is still queued,
  // then (once the in-flight writes have settled) the authoritative state is fetched again
  function write(route, body) {
    inflightN++;
    const p = tail.then(async () => {
      if (broken) return { ok: false, skipped: true };
      const r = await x.post(`/api/xylem/overlay/${route}`, { ...body, revision: rev });
      if (r.ok) { if (r.revision) { rev = r.revision; histRev = rev; } clearErr(); } else fail(r.error);
      return r;
    }).finally(() => { inflightN--; });
    tail = p.catch(() => {});
    return p;
  }
  function fail(msg) {
    broken = true;
    hist.clear();
    pending.clear();
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    showErr(`저장하지 못했어요. ${msg || '연결을 확인해 주세요.'} 최신 배치를 다시 불러왔어요 — 한 번 더 시도해 주세요.`);
    tail.then(() => load({ force: true }));
  }
  async function load({ force = false } = {}) {
    if (!force && busy()) return;
    const seq = ++loadSeq;
    const r = await fetch('/api/xylem/overlay/layout', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
    if (seq !== loadSeq) return;                  // a selection change or a newer load overtook this reply
    if (force) { await tail; if (seq !== loadSeq) return; broken = false; }
    if (!r?.ok || (!force && busy())) { if (force) broken = false; return; }
    view = r;
    if (r.revision !== histRev) hist.clear();
    rev = r.revision;
    lastPollRev = r.revision;
    obs = r.obs || obs;
    if (!started) { started = true; const pg = obs?.programScene; target = pg != null && mappedId(pg) != null ? { scene: pg } : { scene: null }; }
    if (target.scene != null && !sceneNames().includes(target.scene)) target = { scene: null };
    if (!sel || !byId(sel)) sel = layers().length ? front()[0].id : null;
    buildAll();
  }
  // throttled: while dragging, ~20 POSTs a second at most; the local copy is already updated (optimistic)
  function push(pid, id, patch) {
    if (broken) return;
    const k = `${pid}\0${id}`;
    const cur = pending.get(k);
    pending.set(k, { pid, id, patch: { ...(cur?.patch || {}), ...patch } });
    if (!flushTimer) flushTimer = setTimeout(flush, 50);
  }
  function flush() {
    flushTimer = 0;
    const jobs = [...pending.values()];
    pending.clear();
    for (const j of jobs) write('layer', { profile: j.pid, id: j.id, patch: j.patch });
  }
  // send what is still waiting before an action that depends on it (selection change, copy, reorder, reset)
  async function settle() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    if (pending.size) flush();
    await tail;
  }
  function record(pid, key = null) {
    const p = prof(pid);
    if (p) hist.push({ pid, layers: clone(p.layers) }, key);
  }
  function edit(id, patch, { render = true, pid = effId(), rec = true, key = null } = {}) {
    const l = layerIn(pid, id);
    if (!l || stepping || (pid === effId() && readonly())) return;
    if (rec && Object.keys(patch).some((k) => !sameVal(l[k], patch[k]))) record(pid, key);
    Object.assign(l, patch);
    push(pid, id, patch);
    if (render) { syncBoxes(); buildInspector(); }
  }

  // ---------- canvas ----------
  const iframe = () => canvas.querySelector('iframe');
  function buildCanvas() {
    for (const n of [...canvas.children]) if (n.tagName !== 'IFRAME') n.remove();
    canvas.classList.toggle('grid', opt.guides);
    if (opt.guides) {
      const add = (cls, css) => { const g = document.createElement('div'); g.className = `lay-guide ${cls}`; Object.assign(g.style, css); canvas.append(g); };
      add('v', { left: '50%' }); add('h', { top: '50%' });
      add('safe', { left: `${SAFE / W * 100}%`, top: `${SAFE / H * 100}%`, right: `${SAFE / W * 100}%`, bottom: `${SAFE / H * 100}%` });
    }
    for (const l of layers()) {
      const b = document.createElement('div');
      b.className = 'lay-box';
      b.dataset.id = l.id;
      b.style.setProperty('--c', `hsl(${hue(l.type)} 70% 58%)`);
      canvas.append(b);
    }
    const fr = document.createElement('div');
    fr.className = 'lay-frame';
    fr.id = 'lyFrame';
    fr.innerHTML = `<div class="lay-rot" title="돌리기"></div>${HANDLES.map((h) => `<div class="lay-h" data-h="${h}"></div>`).join('')}`;
    canvas.append(fr);
    syncPreview();
    syncBoxes();
  }
  // one iframe, pinned to the effective profile; a geometry edit never touches it (the server pushes the layout to it)
  function syncPreview() {
    const f = iframe();
    if (!opt.preview || !view) { f?.remove(); return; }
    const src = `/xylem/overlay.html?preview=1&profile=${encodeURIComponent(effId())}`;
    if (f) { if (f.getAttribute('src') !== src) f.setAttribute('src', src); return; }
    const n = document.createElement('iframe');
    n.src = src;
    n.title = '오버레이 미리보기';
    canvas.prepend(n);
    n.style.transform = `scale(${scale()})`;
  }
  const onMessage = (ev) => {
    const f = iframe(), d = ev.data;
    if (!f || ev.source !== f.contentWindow || ev.origin !== location.origin || d?.source !== 'xylem-overlay' || d?.type !== 'preview-profile-removed') return;
    opt.preview = false; $('lyPrev').checked = false; f.remove();
    $('lyPrevNote').textContent = '미리보기하던 배치가 지워져서 미리보기를 껐어요. 다시 켜면 지금 고른 배치를 보여줘요.';
    $('lyPrevNote').hidden = false;
    load({ force: true });
  };
  window.addEventListener('message', onMessage);
  const pc = (v, total) => `${v / total * 100}%`;
  function syncBoxes() {
    const k = scale();
    canvas.style.setProperty('--gx', `${GRID * k}px`);
    canvas.style.setProperty('--gy', `${GRID * k}px`);
    const f = iframe();
    if (f) f.style.transform = `scale(${k})`;
    const ro2 = readonly();
    canvas.classList.toggle('ro', ro2);
    for (const b of canvas.querySelectorAll('.lay-box')) {
      const l = byId(b.dataset.id);
      if (!l) { b.remove(); continue; }
      const gh = globalHidden(l);
      const shown = l.visible && !gh;
      b.hidden = !shown && !opt.hidden;
      b.classList.toggle('hid', !shown);
      b.style.pointerEvents = shown ? '' : 'none'; // a hidden full-canvas box must not take the pointer from the layers under it (pick it in the list)
      b.classList.toggle('lock', !!l.locked || ro2);
      b.classList.toggle('sel', l.id === sel);
      Object.assign(b.style, { left: pc(l.x, W), top: pc(l.y, H), width: pc(l.w, W), height: pc(l.h, H), zIndex: String(l.z), transform: l.rotation ? `rotate(${l.rotation}deg)` : '' });
      b.innerHTML = `${l.locked ? '🔒 ' : ''}${gh ? '🚫 ' : ''}${esc(nameOf(l))}<small>${l.w}×${l.h}${l.rotation ? ` · ${l.rotation}°` : ''}</small>`;
      b.title = `${nameOf(l)} (${l.x}, ${l.y})`;
    }
    const s = byId(sel), fr = $('lyFrame');
    if (fr) {
      fr.hidden = !s || ((!s.visible || globalHidden(s)) && !opt.hidden);
      fr.style.pointerEvents = s && !s.locked && !ro2 ? 'auto' : 'none';
      fr.style.cursor = 'move';
      if (s) Object.assign(fr.style, { left: pc(s.x, W), top: pc(s.y, H), width: pc(s.w, W), height: pc(s.h, H), zIndex: '1003', transform: s.rotation ? `rotate(${s.rotation}deg)` : '' });
      for (const h of fr.querySelectorAll('.lay-h, .lay-rot')) h.hidden = !!s?.locked || ro2;
    }
  }
  const ro = new ResizeObserver(() => syncBoxes());
  ro.observe(canvas);

  // ---------- snapping (only for unrotated moves/resizes; a rotated rectangle has no meaningful edges to snap) ----------
  const snapTargets = (skip) => {
    const xs = [0, W / 2, W, SAFE, W - SAFE], ys = [0, H / 2, H, SAFE, H - SAFE];
    for (const o of layers()) {
      if (o.id === skip || !o.visible || o.rotation) continue;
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

  // ---------- pointer: move, resize (local axes), rotate ----------
  canvas.addEventListener('pointerdown', (ev) => {
    if (drag) return;
    const rot = ev.target.closest('.lay-rot');
    const hnd = !rot && ev.target.closest('.lay-h');
    const onFrame = !hnd && !rot && ev.target.closest('.lay-frame'); // the selected layer's frame sits above every box: it takes the pointer, whatever covers or hides the layer
    const box = ev.target.closest('.lay-box');
    const id = hnd || rot || onFrame ? sel : box?.dataset.id;
    if (!id) return;
    const l = byId(id);
    if (!l) return;
    if (id !== sel) { sel = id; syncBoxes(); buildList(); buildInspector(); }
    if (l.locked || readonly() || stepping) return;
    try { canvas.setPointerCapture(ev.pointerId); } catch {}
    drag = { pid: effId(), id, mode: rot ? 'rotate' : hnd ? hnd.dataset.h : 'move', pointerId: ev.pointerId, px: ev.clientX, py: ev.clientY, o: { x: l.x, y: l.y, w: l.w, h: l.h, rotation: l.rotation || 0 }, ratio: l.w / l.h, snap: { pid: effId(), layers: clone(layers()) }, gen: hist.generation };
    ev.preventDefault();
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!drag || ev.pointerId !== drag.pointerId) return;
    const l = layerIn(drag.pid, drag.id);
    if (!l) return;
    const k = scale();
    const dx = (ev.clientX - drag.px) / k, dy = (ev.clientY - drag.py) / k;
    const o = drag.o, min = minOf(l);
    if (drag.mode === 'rotate') {
      const r = canvas.getBoundingClientRect();
      const cx = r.left + (o.x + o.w / 2) * k, cy = r.top + (o.y + o.h / 2) * k;
      let a = Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180 / Math.PI + 90;
      if (ev.shiftKey) a = Math.round(a / 15) * 15;
      edit(l.id, { rotation: clamp(wrapDeg(a), -180, 180) }, { render: false, pid: drag.pid, rec: false });
      syncBoxes(); fillNumbers();
      return;
    }
    const keepCorner = ev.shiftKey || opt.keep, keepEdge = opt.keep; // Shift keeps the shape on corners (as in 0.56); the 비율 유지 switch also covers the edges
    const snapOn = opt.snap && !ev.altKey && !o.rotation;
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
      const t = rad(o.rotation);
      const c = Math.cos(t), s = Math.sin(t);
      const ldx = dx * c + dy * s, ldy = -dx * s + dy * c; // the pointer's move in the layer's own (rotated) axes
      const sgx = m.includes('e') ? 1 : m.includes('w') ? -1 : 0, sgy = m.includes('s') ? 1 : m.includes('n') ? -1 : 0;
      nw = o.w + sgx * ldx; nh = o.h + sgy * ldy;
      if (keepCorner && sgx && sgy) { // corner: keep the shape (the larger change wins); one scale factor limited by BOTH axes' min/max
        const lo = Math.max(min.w / o.w, min.h / o.h), hi = Math.max(lo, Math.min(W / o.w, H / o.h));
        const f = clamp(Math.max(nw / o.w, nh / o.h), lo, hi);
        nw = o.w * f; nh = o.h * f;
      } else if (keepEdge && (sgx || sgy)) { // an edge: derive the other side from the one being dragged, again within both axes' limits
        if (sgx) { const lo = Math.max(min.w, min.h * drag.ratio), hi = Math.max(lo, Math.min(W, H * drag.ratio)); nw = clamp(nw, lo, hi); nh = nw / drag.ratio; }
        else { const lo = Math.max(min.h, min.w / drag.ratio), hi = Math.max(lo, Math.min(H, W / drag.ratio)); nh = clamp(nh, lo, hi); nw = nh * drag.ratio; }
      }
      nw = Math.round(clamp(nw, min.w, W)); nh = Math.round(clamp(nh, min.h, H));
      // the opposite edge / corner (local point (-sgx*w/2, -sgy*h/2); the middle for an unchanged axis) stays where it was in canvas space
      const ocx = o.x + o.w / 2, ocy = o.y + o.h / 2;
      const ax = -sgx * o.w / 2, ay = -sgy * o.h / 2;
      const wx = ocx + ax * c - ay * s, wy = ocy + ax * s + ay * c;
      const bx = -sgx * nw / 2, by = -sgy * nh / 2;
      const ncx = wx - (bx * c - by * s), ncy = wy - (bx * s + by * c);
      nx = ncx - nw / 2; ny = ncy - nh / 2;
      if (snapOn && !keepCorner) { // unrotated only: pull the moving edges to guides
        let left = nx, right = nx + nw, top = ny, bottom = ny + nh;
        if (m.includes('w')) { sx = pull([left], T.xs, opt.guides); if (sx) left += sx.d; }
        if (m.includes('e')) { sx = pull([right], T.xs, opt.guides); if (sx) right += sx.d; }
        if (m.includes('n')) { sy = pull([top], T.ys, opt.guides); if (sy) top += sy.d; }
        if (m.includes('s')) { sy = pull([bottom], T.ys, opt.guides); if (sy) bottom += sy.d; }
        nx = left; ny = top; nw = Math.round(clamp(right - left, min.w, W)); nh = Math.round(clamp(bottom - top, min.h, H));
      }
    }
    nx = Math.round(clamp(nx, -W, W)); ny = Math.round(clamp(ny, -H, H));
    drawSnap(sx, sy);
    edit(l.id, { x: nx, y: ny, w: nw, h: nh }, { render: false, pid: drag.pid, rec: false });
    syncBoxes();
    fillNumbers();
  });
  // a gesture that changed something is one history step (the snapshot was taken at pointerdown)
  const endDrag = (commit = true) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    drawSnap(null, null);
    const l = layerIn(d.pid, d.id);
    if (commit && l && ['x', 'y', 'w', 'h', 'rotation'].some((k) => (l[k] || 0) !== (d.o[k] || 0))) hist.push(d.snap, null, d.gen);
  };
  // a cancelled gesture (palm rejection, a system gesture) goes back to where it started
  const cancelDrag = (ev) => {
    if (!drag || (ev.pointerId != null && ev.pointerId !== drag.pointerId)) return;
    const { pid, id, o } = drag;
    endDrag(false);
    edit(id, { x: o.x, y: o.y, w: o.w, h: o.h, rotation: o.rotation }, { pid, rec: false });
  };
  canvas.addEventListener('pointerup', (ev) => { if (drag && ev.pointerId === drag.pointerId) endDrag(); });
  canvas.addEventListener('pointercancel', cancelDrag);
  canvas.addEventListener('lostpointercapture', (ev) => { if (drag && ev.pointerId === drag.pointerId) endDrag(); }); // a lost capture ends it where it is

  // Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo; text fields, selects and number boxes keep the browser's own undo
  const histKey = (ev) => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return false;
    const k = ev.key.toLowerCase();
    const dir = k === 'z' ? (ev.shiftKey ? 'redo' : 'undo') : k === 'y' && ev.ctrlKey ? 'redo' : null;
    if (!dir) return false;
    if (ev.target?.closest?.('input:not([type=checkbox]):not([type=range]), textarea, select, [contenteditable]')) return true;
    if (hist.peek(dir)) { ev.preventDefault(); step(dir); }
    return true;
  };
  const onKey = (ev) => {
    if (histKey(ev)) return;
    const t = ev.target;
    if (t?.closest?.('input, textarea, select, button, a, [contenteditable]') || ev.ctrlKey || ev.metaKey || !sel || readonly()) return;
    const l = byId(sel);
    if (!l) return;
    const step = ev.shiftKey ? 10 : 1;
    const arrows = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (arrows[ev.key] && !l.locked) { const [dx, dy] = arrows[ev.key]; edit(l.id, { x: clamp(l.x + dx, -W, W), y: clamp(l.y + dy, -H, H) }, { key: `nudge\0${effId()}\0${l.id}` }); ev.preventDefault(); }
    else if (ev.key === ' ' || ev.key.toLowerCase() === 'v') { edit(l.id, { visible: !l.visible }); buildList(); ev.preventDefault(); }
  };
  document.addEventListener('keydown', onKey);

  // ---------- scene / profile selection ----------
  function buildTarget() {
    const names = sceneNames();
    const c = catalog();
    const opts = [`<option value="default">기본 배치 (배치가 없는 장면이 써요)</option>`, ...names.map((n) => {
      const has = mappedId(n) != null, gone = !c.includes(n);
      return `<option value="scene:${esc(n)}">${esc(n)}${has ? ' · 따로 배치함' : ' · 기본 배치 사용'}${gone ? ' · 사용 불가' : ''}</option>`;
    })];
    const v = target.scene == null ? 'default' : `scene:${target.scene}`;
    $('lyTarget').innerHTML = opts.join('');
    $('lyTarget').value = v;
    const pg = obs?.programScene;
    $('lyLive').textContent = `방송 중: ${pg || '알 수 없음'}`;
    $('lyLive').className = `pill ${pg ? 'ok' : ''}`;
    $('lyObs').textContent = obs?.connected ? 'OBS 연결됨' : 'OBS 연결 안 됨 — 기본 배치와 저장된 배치는 그대로 고칠 수 있어요';
    // actions
    const isScene = target.scene != null, has = isScene && mappedId(target.scene) != null, gone = isScene && !c.includes(target.scene);
    $('lyActs').hidden = !isScene;
    $('lyMake').hidden = !isScene || has;
    $('lyCopyBtn').hidden = !isScene || !has || gone;
    $('lyCopySrc').parentElement.hidden = !isScene || gone;
    $('lyUseDefault').hidden = !has;
    $('lyUseDefault').textContent = gone ? '이 배치 지우기' : '기본 배치 사용';
    $('lyUseDefault').title = gone ? '지금은 없는 장면의 배치예요. 지워도 다른 곳엔 영향이 없어요.' : `${target.scene} 장면의 따로 만든 배치를 지우고 기본 배치를 써요`;
    const own2 = pidOf(target);
    const srcs = [['default', '기본 배치'], ...Object.keys(profiles()).filter((id) => id !== 'default' && id !== own2).map((id) => [id, profiles()[id].name || id])];
    const cur = $('lyCopySrc').value;
    $('lyCopySrc').innerHTML = srcs.map(([id, n]) => `<option value="${esc(id)}">${esc(n)}</option>`).join('');
    if (srcs.some(([id]) => id === cur)) $('lyCopySrc').value = cur;
    $('lyScope').textContent = target.scene == null
      ? '기본 배치를 고치는 중이에요. 따로 배치하지 않은 모든 장면에 적용돼요.'
      : readonly() ? `${target.scene} 장면은 기본 배치를 그대로 써요. 아래는 기본 배치의 모습이고, "장면 배치 만들기"를 눌러야 이 장면만 따로 고칠 수 있어요.`
        : gone ? `${target.scene} 장면은 지금 OBS에 없어요. 저장된 배치는 그대로 두었어요.` : `${target.scene} 장면의 배치를 고치는 중이에요. 이 장면이 방송에 나올 때만 적용돼요.`;
  }
  async function selectTarget(t) {
    if (drag) return;
    await settle();
    loadSeq++;                       // anything still on its way for the old selection is stale now
    target = t; started = true;
    if (!sel || !byId(sel)) sel = layers().length ? front()[0].id : null;
    buildAll();
    load();                          // take the authoritative copy of what was just selected
  }
  $('lyTarget').onchange = () => { const v = $('lyTarget').value; selectTarget(v === 'default' ? { scene: null } : { scene: v.slice(6) }); };
  async function sceneAction(body, msg) {
    await settle();
    const r = await write('scene-layout', body);
    if (r.ok) { hist.clear(); loadSeq++; await load({ force: true }); if (msg) x.toast(msg); }
    return r;
  }
  $('lyMake').onclick = () => sceneAction({ scene: target.scene, action: 'copy', sourceProfile: $('lyCopySrc').value || 'default' }, `${target.scene} 장면 배치를 만들었어요`);
  $('lyCopyBtn').onclick = () => {
    const src = $('lyCopySrc').value || 'default', name = $('lyCopySrc').selectedOptions[0]?.textContent || src;
    if (!confirm(`${target.scene} 장면의 지금 배치를 "${name}" 배치로 덮어쓸까요? 되돌릴 수 없어요.`)) return;
    sceneAction({ scene: target.scene, action: 'copy', sourceProfile: src, replace: true }, `${target.scene} 장면에 복사했어요`);
  };
  $('lyUseDefault').onclick = () => {
    if (!confirm(`${target.scene} 장면의 따로 만든 배치를 지우고 기본 배치를 쓸까요? 지운 배치는 되돌릴 수 없어요.`)) return;
    sceneAction({ scene: target.scene, action: 'clear' }, `${target.scene} 장면은 이제 기본 배치를 써요`);
  };

  // ---------- layer list ----------
  function buildList() {
    const active = document.activeElement;
    const focusedRow = active?.closest?.('.lay-row');
    const focusId = $('lyList').contains(active) ? focusedRow?.dataset.id : null;
    const focusAct = active?.dataset?.act || (active?.classList?.contains('nm') ? 'name' : null);
    const list = front();
    const ro2 = readonly();
    $('lyList').innerHTML = list.map((l, i) => {
      const gh = globalHidden(l);
      return `
      <div class="lay-row ${l.id === sel ? 'sel' : ''} ${l.visible && !gh ? '' : 'hid'}" data-id="${esc(l.id)}">
        <button data-act="vis" title="${l.visible ? '이 배치에서 숨기기' : '이 배치에서 보이기'}" ${ro2 ? 'disabled' : ''}>${l.visible ? '👁' : '🚫'}</button>
        <button data-act="lock" title="${l.locked ? '잠금 해제' : '잠그기'}" ${ro2 ? 'disabled' : ''}>${l.locked ? '🔒' : '🔓'}</button>
        <button type="button" class="nm" title="${esc(nameOf(l))}">${esc(defOf(l)?.icon || moduleOf(l)?.icon || '▫')} ${esc(nameOf(l))}${gh ? ' <span class="muted small">(전체 숨김)</span>' : ''}</button>
        <button data-act="up" title="앞으로" ${i === 0 || ro2 ? 'disabled' : ''}>▲</button>
        <button data-act="down" title="뒤로" ${i === list.length - 1 || ro2 ? 'disabled' : ''}>▼</button>
        ${moduleOf(l) ? '<button data-act="open" title="이 기능의 설정">설정 →</button>' : ''}
      </div>`;
    }).join('') || '<p class="muted">레이어가 없어요.</p>';
    for (const row of $('lyList').querySelectorAll('.lay-row')) for (const button of row.querySelectorAll('button[data-act]')) button.setAttribute('aria-label', `${button.title}: ${row.querySelector('.nm')?.textContent?.trim() || ''}`);
    if (focusId && focusAct) {
      const row = [...$('lyList').querySelectorAll('.lay-row')].find(el => el.dataset.id === focusId);
      (focusAct === 'name' ? row?.querySelector('.nm') : row?.querySelector(`[data-act="${focusAct}"]`))?.focus({preventScroll:true});
    }
  }
  $('lyList').addEventListener('click', async (ev) => {
    const row = ev.target.closest('.lay-row');
    if (!row) return;
    const l = byId(row.dataset.id);
    const btn = ev.target.closest('button[data-act]');
    const act = btn?.dataset.act;
    if (!l || btn?.disabled) return;
    if (act === 'vis') edit(l.id, { visible: !l.visible });
    else if (act === 'lock') edit(l.id, { locked: !l.locked });
    else if (act === 'open') return x.go(moduleOf(l).id);
    else if (act === 'up' || act === 'down') {
      const pid = effId();
      const upd = planMove(l, act === 'up' ? 1 : -1);
      if (!upd || stepping) return;
      record(pid);
      for (const u of upd) byId(u.id).z = u.z;
      syncBoxes(); buildList(); buildInspector();
      await settle();
      await write('layout', { profile: pid, layers: upd });
      return;
    } else sel = l.id;
    syncBoxes(); buildList(); buildInspector();
  });

  // ---------- inspector ----------
  function buildInspector() {
    const l = byId(sel);
    const box = $('lyInsp');
    const focused = box.contains(document.activeElement) ? document.activeElement : null;
    const focusKey = focused?.dataset?.q || focused?.id;
    if (!l) { box.innerHTML = '<h2>선택한 레이어</h2><p class="muted">목록이나 캔버스에서 레이어를 골라 주세요.</p>'; return; }
    const d = defOf(l);
    const fitable = !!d?.fitable;
    const ro2 = readonly() ? 'disabled' : '';
    const gh = globalHidden(l);
    const isText = l.type === 'text-box';
    const tp = l.textPlacement, shownTp = tp || basePlacement(l);
    box.innerHTML = `
      <h2>${esc(nameOf(l))}</h2>
      <div class="lay-num">
        ${[['X', 'x', -W, W], ['Y', 'y', -H, H], ['너비', 'w', minOf(l).w, W], ['높이', 'h', minOf(l).h, H], ['각도 (°)', 'rotation', -180, 180], ['순서 (Z)', 'z', 0, 999]].map(([lab, k, lo, hi]) =>
          `<label class="field">${lab}<input class="in" type="number" data-k="${k}" min="${lo}" max="${hi}" value="${l[k] ?? 0}" ${ro2}></label>`).join('')}
      </div>
      <div class="row lay-touch" style="margin-top:8px;flex-wrap:wrap">
        <button class="btn ghost sm" data-q="rot-15" ${ro2}>↺ −15°</button>
        <button class="btn ghost sm" data-q="rot+15" ${ro2}>↻ +15°</button>
        <button class="btn ghost sm" data-q="rot0" ${ro2}>각도 0°</button>
      </div>
      <label class="field" style="margin-top:10px">투명도 <span class="muted small" id="lyOpV">${Math.round(l.opacity * 100)}%</span><input type="range" id="lyOp" min="0" max="100" value="${Math.round(l.opacity * 100)}" ${ro2}></label>
      <div class="row" style="margin-top:10px;flex-wrap:wrap">
        <button class="btn ghost sm" data-q="full" ${ro2}>전체 화면</button>
        <button class="btn ghost sm" data-q="cx" ${ro2}>가로 가운데</button>
        <button class="btn ghost sm" data-q="cy" ${ro2}>세로 가운데</button>
        <button class="btn ghost sm" data-q="reset" ${ro2}>기본값으로 되돌리기</button>
      </div>
      ${fitable ? `<label class="field" style="margin-top:10px">맞춤 방식<select class="in" id="lyFit" ${ro2}>${[['contain', '비율 유지'], ['cover', '꽉 채우기 (넘치는 부분은 잘려요)'], ['stretch', '늘려서 맞추기'], ['native', '원본 크기']].map(([v, t]) => `<option value="${v}" ${l.fit === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>` : ''}
      ${isText ? `<div class="field" style="margin-top:10px">글상자 위치 <span class="muted small">${tp ? '이 배치만의 위치' : '텍스트 설정의 기본 위치를 써요'}</span>
        <div class="t-anchor" id="lyAnchor">${ANCH.map(([k, t]) => `<button data-anchor="${k}" class="${shownTp.anchor === k ? 'on' : ''} ${tp ? '' : 'inh'}" title="${k}" ${ro2}>${t}</button>`).join('')}</div>
        <div class="row" style="margin-top:6px;flex-wrap:wrap">
          <label class="field" style="margin:0">가로 오프셋<input class="in" type="number" data-po="offsetX" value="${shownTp.offsetX}" ${tp && !ro2 ? '' : 'disabled'}></label>
          <label class="field" style="margin:0">세로 오프셋<input class="in" type="number" data-po="offsetY" value="${shownTp.offsetY}" ${tp && !ro2 ? '' : 'disabled'}></label>
          <button class="btn ghost sm" data-q="placement-default" ${tp && !ro2 ? '' : 'disabled'}>기본 위치 사용</button>
        </div></div>` : ''}
      ${l.type === 'poker' ? `<label class="field" style="margin-top:10px">효과<select class="in" id="lyFx" ${ro2}>${[['off', '끔'], ['normal', '보통'], ['fancy', '화려']].map(([v, t]) => `<option value="${v}" ${(l.opts?.fx || 'fancy') === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label><div class="hint">카드 움직임, 올인·승리 연출, 팟 숫자 올라가기. 끔은 예전 모습 그대로예요.</div>` : ''}
      ${d?.hasAudio ? '<div class="hint" style="margin-top:8px">🔊 이 레이어는 소리가 나요. 볼륨은 이 기능의 설정에서 바꿔요.</div>' : ''}
      <div class="lay-scopebox">
        <div class="hint"><b>${esc(targetName())}</b> 배치에서는 목록의 👁 눈으로 켜고 꺼요. ${gh ? '지금은 <b>모든 장면에서 숨겨져 있어요.</b>' : ''}</div>
        <button class="btn ${gh ? '' : 'ghost'} sm" data-q="gvis" style="margin-top:6px">${gh ? '모든 장면에서 보이기' : '모든 장면에서 숨기기'}</button>
        <div class="hint">${isText ? '글상자 설정의 표시 스위치와 같아요.' : l.type === 'decor' ? '시즌 장식의 "장식 켜기"와 같아요.' : '장면마다 켜 둔 눈 설정은 그대로 남아요.'} 숨겨도 배치 상자는 여기서 계속 고칠 수 있어요.</div>
      </div>`;
    if (focusKey) [...box.querySelectorAll('[data-q], [id]')].find(el => (el.dataset.q || el.id) === focusKey)?.focus({preventScroll:true});
  }
  function fillNumbers() {
    const l = byId(sel);
    if (!l) return;
    for (const i of $('lyInsp').querySelectorAll('input[data-k]')) if (document.activeElement !== i) i.value = l[i.dataset.k] ?? 0;
  }
  $('lyInsp').addEventListener('change', (ev) => {
    const l = byId(sel);
    const t = ev.target;
    if (!l || readonly()) return;
    if (t.dataset.k) {
      const k = t.dataset.k;
      if (t.value.trim() === '' || !Number.isFinite(Number(t.value))) { t.value = l[k] ?? 0; return; }
      let n = Math.round(Number(t.value));
      if (k === 'rotation') n = clamp(n, -180, 180);
      edit(l.id, { [k]: n });
      if (k === 'z') buildList();
    } else if (t.dataset.po) {
      const tp = l.textPlacement;
      if (!tp) return;
      const n = Math.round(Number(t.value));
      if (!Number.isFinite(n)) { t.value = tp[t.dataset.po]; return; }
      edit(l.id, { textPlacement: { ...tp, [t.dataset.po]: clamp(n, -W, W) } });
    } else if (t.id === 'lyFit') edit(l.id, { fit: t.value });
    else if (t.id === 'lyFx') edit(l.id, { opts: { ...(l.opts || {}), fx: t.value } });
    else if (t.id === 'lyOp' && opGesture) {
      const g = opGesture;
      opGesture = null;
      if (layerIn(g.pid, g.id)?.opacity !== g.from) hist.push(g.snap, null, g.gen);
    }
  });
  $('lyInsp').addEventListener('input', (ev) => {
    const l = byId(sel);
    if (l && !readonly() && !stepping && ev.target.id === 'lyOp') {
      $('lyOpV').textContent = `${ev.target.value}%`;
      opGesture ||= { pid: effId(), id: l.id, snap: { pid: effId(), layers: clone(layers()) }, from: l.opacity, gen: hist.generation };
      edit(l.id, { opacity: Number(ev.target.value) / 100 }, { render: false, rec: false });
    }
  });
  async function setGlobal(l) {
    const hide = !globalHidden(l);
    if (l.type === 'text-box') { await x.post('/api/text/set', { id: boxIdOf(l), patch: { visible: !hide } }); await x.refresh?.(); return; }
    if (l.type === 'decor') { await x.post('/api/xylem/decor/enabled', { on: !hide }); await x.refresh?.(); return; }
    await settle();
    const r = await write('layer-global', { id: l.id, hidden: hide });
    if (r.ok) { view.layout.hiddenLayers = r.hiddenLayers; syncBoxes(); buildList(); buildInspector(); }
  }
  $('lyInsp').addEventListener('click', async (ev) => {
    const l = byId(sel);
    if (!l) return;
    const a = ev.target.closest('button[data-anchor]');
    if (a && !readonly()) { const tp = l.textPlacement || basePlacement(l); edit(l.id, { textPlacement: { ...tp, anchor: a.dataset.anchor } }); return; }
    const q = ev.target.closest('button[data-q]');
    if (!q || q.disabled) return;
    const k = q.dataset.q;
    if (k === 'gvis') return setGlobal(l);
    if (readonly()) return;
    if (k === 'full') edit(l.id, { x: 0, y: 0, w: W, h: H });
    else if (k === 'cx') edit(l.id, { x: Math.round((W - l.w) / 2) });
    else if (k === 'cy') edit(l.id, { y: Math.round((H - l.h) / 2) });
    else if (k === 'rot+15') edit(l.id, { rotation: wrapDeg((l.rotation || 0) + 15) });
    else if (k === 'rot-15') edit(l.id, { rotation: wrapDeg((l.rotation || 0) - 15) });
    else if (k === 'rot0') edit(l.id, { rotation: 0 });
    else if (k === 'placement-default') edit(l.id, { textPlacement: null });
    else if (k === 'reset') {
      const pid = effId();
      await settle();
      record(pid);
      const r = await write('reset', { profile: pid, id: l.id });
      if (r.ok) { applyLayers(pid, r.layers); buildAll(); x.toast('기본값으로 되돌렸어요'); }
    }
  });
  // merge the server's answer (reset) into a profile's layers
  function applyLayers(pid, ls) {
    const p = prof(pid);
    if (!p || !Array.isArray(ls)) return;
    const next = clone(p.layers);
    for (const n of ls) { const i = next.findIndex((o) => o.id === n.id); if (i >= 0) next[i] = n; else next.push(n); }
    p.layers = next;
  }
  $('lyResetAll').onclick = async () => {
    if (readonly()) return;
    if (!confirm(`"${targetName()}" 배치의 모든 레이어를 처음 상태로 되돌릴까요? 장면 연결과 "모든 장면에서 숨기기"는 그대로예요.`)) return;
    const pid = effId();
    await settle();
    const r = await write('reset', { profile: pid });
    if (r.ok) { hist.clear(); applyLayers(pid, r.layers); buildAll(); x.toast('처음 배치로 되돌렸어요'); }
  };

  // ---------- undo / redo ----------
  const syncHist = () => { $('lyUndo').disabled = !hist.canUndo || stepping; $('lyRedo').disabled = !hist.canRedo || stepping; };
  const offHist = hist.on(syncHist);
  const say = (t) => {
    $('lyHistMsg').textContent = t;
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => { $('lyHistMsg').textContent = ''; }, 2500);
  };
  // Snapshot-based: the profile's layers as they were are written back through the bulk `layout` route (with the latest revision,
  // so a layout another device changed in the meantime is refused, never overwritten).
  async function step(dir) {
    if (drag || stepping || broken || !hist.peek(dir)) return;
    stepping = true; syncHist();
    try {
      await settle();
      const e = hist.peek(dir);
      if (broken || !e) return;
      const p = prof(e.pid);
      if (!p) { hist.clear(); return; }
      hist[dir]({ pid: e.pid, layers: clone(p.layers) });
      if (e.pid !== effId()) { // show Stan what changed: the scene that owns that layout
        const scene = e.pid === 'default' ? null : Object.keys(sceneMap()).find((n) => sceneMap()[n] === e.pid);
        if (scene !== undefined) target = { scene };
      }
      const r = await write('layout', { profile: e.pid, layers: e.layers });
      if (r.ok) { applyLayers(e.pid, r.layers || e.layers); buildAll(); say(dir === 'undo' ? '되돌렸어요' : '다시 했어요'); }
    } finally { stepping = false; syncHist(); }
  }
  $('lyUndo').onclick = () => step('undo');
  $('lyRedo').onclick = () => step('redo');
  syncHist();

  function buildAll() { buildTarget(); buildCanvas(); buildList(); buildInspector(); }

  // ---------- live state (polled by the Xylem page) ----------
  off = x.onState((s) => {
    const n = s.overlay?.unified || 0;
    $('lyState').className = `pill ${n ? 'ok' : ''}`;
    $('lyState').textContent = n ? `통합 오버레이 ${n}개 연결됨` : '연결 안 됨';
    const w = s.overlay?.legacyWarnings || [];
    const html = w.map((e) => `<div class="lay-warn">⚠ ${esc(e.name)} 구버전 오버레이와 통합 오버레이가 동시에 열려 있어요 — 소리·연출이 두 번 나올 수 있으니 OBS에서 옛날 소스를 꺼 주세요.</div>`).join('');
    if ($('lyWarn').dataset.html !== html) { $('lyWarn').innerHTML = html; $('lyWarn').dataset.html = html; }
    if (!view) return;
    // Program / connection status only moves the labels; it never retargets or writes
    if (s.overlay?.obs && JSON.stringify(s.overlay.obs) !== JSON.stringify(obs)) {
      obs = s.overlay.obs;
      if (target.scene != null && !sceneNames().includes(target.scene)) { target = { scene: null }; buildAll(); } else buildTarget();
    }
    // the all-scenes switches of text / decor live in their feature panels: follow them
    const sig = JSON.stringify([view.layout.hiddenLayers, (s.text?.boxes || []).map((b) => [b.id, b.visible]), s.decor?.enabled]);
    if (sig !== globSig) { globSig = sig; syncBoxes(); buildList(); const ae = document.activeElement; if (!($('lyInsp').contains(ae) && ae?.matches?.('input, select, textarea'))) buildInspector(); }
    // an edit from another device: refetch (never under a gesture or while our own writes are still on their way)
    const pr = s.overlay?.revision;
    if (pr && pr !== rev && pr !== lastPollRev && !busy()) load();
  });

  load();
  return () => {
    ro.disconnect();
    off();
    offHist();
    clearTimeout(msgTimer);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('message', onMessage);
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    // Xylem can unmount this panel during navigation or pack refresh; don't lose the last drag edit.
    if (pending.size) flush();
  };
}
