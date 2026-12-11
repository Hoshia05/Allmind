// The editor uses OBS canvas coordinates even when the preview is scaled to an iPad or phone.
import { createHistory } from './undo.js';

const BASE = '/api/xylem/decor';
const W = 1920, H = 1080;
const clamp = (v, min, max) => Math.min(max, Math.max(min, Math.round(v)));
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('');
// Module scope: switching Xylem tabs keeps the undo steps. histRev = the revision our own last write produced; a history is only valid
// while the saved decor is still at it. Undo / redo writes carry ifRev, so the server itself refuses them once anything else has written.
const hist = createHistory();
let histRev = null;
const clone = (o) => JSON.parse(JSON.stringify(o));
const SNOW_FIELDS = { 'snow-density': 'density', 'snow-size': 'size' };
const mapsOf = (d, id) => ({ scenes: Object.keys(d.sceneMap).filter((k) => d.sceneMap[k] === id), fallback: d.fallback === id });
const src = (image) => BASE + '/img/' + image.file;
const rectStyle = ({ x, y, w, h }) => 'left:' + x / W * 100 + '%;top:' + y / H * 100 +
  '%;width:' + w / W * 100 + '%;height:' + h / H * 100 + '%';

const CSS = [
  '.dec-status{margin-left:auto}',
  '.dec-fields{margin:0;padding:0;border:0;min-width:0}',
  '.dec-fields label{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;max-width:100%}',
  '.dec-fields select{max-width:min(100%,16rem)}',
  '.dec-scenes,.dec-controls{display:flex;gap:8px 14px;flex-wrap:wrap;margin-top:8px}',
  '.dec-preview{position:relative;aspect-ratio:16/9;overflow:hidden;isolation:isolate;background:#151b24;border-radius:8px;margin:10px 0}',
  '.dec-reference{position:absolute;inset:0;width:100%;height:100%;object-fit:fill;opacity:.6;pointer-events:none}',
  '.dec-piece{position:absolute;box-sizing:border-box;touch-action:none;user-select:none;cursor:move}',
  '.dec-piece{border:1px solid transparent;background:transparent;padding:0;color:inherit;min-width:0}',
  '.dec-piece.selected{border-color:#8ed9ff}',
  '.dec-art,.dec-art img{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}',
  '.dec-art.blink img{animation:dec-preview-blink var(--blink) steps(1) infinite}',
  '.dec-art.blink img:first-child{--first:1;--second:0}',
  '.dec-art.blink img:last-child{--first:0;--second:1}',
  '@keyframes dec-preview-blink{0%,100%{opacity:var(--first)}50%{opacity:var(--second)}}',
  '.dec-handle{display:none;position:absolute;right:0;bottom:0;width:34px;height:34px;box-sizing:border-box;z-index:1;cursor:nwse-resize;background:#8ed9ff;border:3px solid #1b2432;border-radius:5px}',
  '.dec-piece>.dec-handle{right:auto;bottom:auto;left:max(75%,calc(100% - 12px));top:max(75%,calc(100% - 12px))}',
  '.dec-piece.selected>.dec-handle{display:block}',
  '.dec-library{display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:8px;margin-top:8px}',
  '.dec-thumb{min-width:0;padding:6px;border:1px solid #66718555;border-radius:8px}',
  '.dec-thumb button{width:100%;overflow-wrap:anywhere}',
  '.dec-thumb img{display:block;width:100%;height:64px;object-fit:contain;margin-bottom:3px}',
  '.dec-thumb [data-action="image-delete"]{margin-top:4px}',
].join('\n');

export function mount(el, x) {
  const view = document.createElement('div');
  const css = document.createElement('style');
  css.textContent = CSS;
  const esc = x.esc;
  view.innerHTML = '<section class="card"><div class="row"><b>시즌 장식</b>' +
    '<button class="btn ghost sm" type="button" data-hist="undo" title="Ctrl+Z" disabled>되돌리기</button>' +
    '<button class="btn ghost sm" type="button" data-hist="redo" title="Ctrl+Shift+Z" disabled>다시 하기</button>' +
    '<span class="muted small dec-histmsg" role="status"></span><span class="muted dec-status"></span></div></section>' +
    '<div class="dec-content"><p class="muted">불러오는 중…</p></div>';
  el.append(css, view);
  const content = view.querySelector('.dec-content');
  const status = view.querySelector('.dec-status');
  let doc, selected = '', selectedItem = '', showRef = true;
  let snowTimer = null, snowDirty = false, snowGesture = null, msgTimer = 0;
  const msg = view.querySelector('.dec-histmsg');
  let savedStatus = x.state?.decor;
  let closed = false, busy = false, drag = null, timer = null, pending = null;
  let wire = Promise.resolve();
  let rev = null;       // the server revision after the last response we saw (GET or one of our own writes)
  let dirty = false;    // a write failed or was refused: the history is gone and the server state is reloaded

  const set = () => doc?.sets[selected];
  const item = () => set()?.items.find((i) => i.id === selectedItem);
  const currentImage = (id) => typeof id === 'string' && Object.hasOwn(doc.images, id) ? doc.images[id] : null;
  const btn = (action, text, extra = '') => '<button class="btn sm" type="button" data-action="' + action + '" ' + extra + '>' + text + '</button>';
  const check = (name, text, on) => '<label><input type="checkbox" data-field="' + name + '"' + (on ? ' checked' : '') + '> ' + text + '</label>';
  const option = (id, name, value) => '<option value="' + esc(id) + '"' + (id === value ? ' selected' : '') + '>' + esc(name) + '</option>';
  const options = (group, value, empty = '없음') => option('', empty, value || '') +
    Object.entries(group).map(([id, record]) => option(id, record.name, value)).join('');
  const slider = (field, label, value, min, max, step = 1) =>
    '<label>' + label + ' <input type="range" data-field="' + field + '" value="' + value +
    '" min="' + min + '" max="' + max + '" step="' + step + '"> <output>' + value + '</output></label>';

  function updateStatus() {
    const s = savedStatus;
    status.textContent = s ? (s.scene || 'OBS 장면 없음') + ' · ' + (s.set || '표시 중인 장식 없음') : '';
  }

  // Our own write answers with prevRev, the revision just before it was applied. If that is not what we last knew, someone else wrote
  // in between: the steps we hold are no longer ours, so drop them and reload (the write itself stays applied); histRev never crosses a gap.
  function track(data, own) {
    if (data?.rev == null) return;
    const gap = own && rev != null && data.prevRev !== rev;
    rev = data.rev;
    if (!own) return;
    if (gap) fail();
    else histRev = rev;
  }
  // a write that did not land: the steps we hold no longer describe the server, so drop them and load what it has
  function fail() {
    hist.clear();
    dirty = true;
  }

  async function request(rel, opts) {
    const write = opts?.method === 'POST';
    try {
      const res = await fetch(BASE + rel, { cache: 'no-store', ...opts });
      const data = await res.json();
      if (!res.ok || data.ok === false) { x.toast(data.error || '시즌 장식 요청이 실패했어요', true); if (write) fail(); }
      else { track(data, write); return data; }
    } catch {
      x.toast('시즌 장식을 불러오거나 저장할 수 없어요', true);
      if (write) fail();
    }
    return null;
  }

  async function post(path, body) {
    let r = null;
    try { r = await x.post(path, body); } catch { x.toast('시즌 장식을 저장할 수 없어요', true); }
    if (r?.ok) { track(r, true); return r; }
    fail();
    return r || { ok: false };
  }

  const artTransform = (i) => 'rotate(' + i.rot + 'deg) scaleX(' + (i.flip ? -1 : 1) + ')';

  function renderEditor() {
    const s = set();
    if (!s) return '';
    const i = item();
    const ref = currentImage(s.ref);
    const pieces = s.items.map((piece) => {
      const image = currentImage(piece.img);
      const frame = currentImage(piece.frames?.[0]);
      const transform = artTransform(piece);
      const pos = rectStyle(piece) + ';z-index:' + piece.z;
      const active = piece.id === selectedItem;
      return '<button type="button" class="dec-piece' + (active ? ' selected' : '') + '" data-piece="' + esc(piece.id) +
        '" aria-label="' + esc(image?.name || '누락된 이미지') + '" aria-pressed="' + active + '" style="' + pos + '">' +
        (image ? '<span class="dec-art' + (frame ? ' blink' : '') + '" style="transform:' + transform +
          ';opacity:' + piece.opacity + ';--blink:' + piece.blinkMs * 2 + 'ms">' +
          [image, ...(frame ? [frame] : [])].map((asset) => '<img alt="" draggable="false" src="' + esc(src(asset)) + '">').join('') + '</span>' : '⚠') +
        '<span class="dec-handle" data-resize aria-hidden="true"></span></button>';
    }).join('');
    const pieceOptions = Object.fromEntries(s.items.map((piece) => [piece.id, { name: currentImage(piece.img)?.name || '누락된 이미지' }]));
    return '<section class="card"><div class="row"><b>세트 편집</b>' + check('show-ref', '배경 참고 이미지', showRef) +
      '<label>참고 이미지 <select class="in" data-field="ref">' + options(doc.images, s.ref) + '</select></label></div>' +
      '<div class="dec-preview" aria-label="장식 미리보기">' +
      (showRef && ref ? '<img class="dec-reference" alt="" src="' + esc(src(ref)) + '">' : '') + pieces +
      '</div><div class="dec-controls"><label>선택한 장식 <select class="in" data-field="selection">' +
      options(pieceOptions, selectedItem) + '</select></label>' +
      (i ? slider('rot', '회전', i.rot, -180, 180) + slider('opacity', '불투명도', i.opacity, 0, 1, 0.01) +
        check('flip', '좌우 반전', i.flip) +
        '<label>깜빡임 프레임 <select class="in" data-field="frame">' + options(
          Object.fromEntries(Object.entries(doc.images).filter(([id]) => id !== i.img)), i.frames?.[0]) + '</select></label>' +
        slider('blinkMs', '깜빡임 간격 (ms)', i.blinkMs, 200, 5000, 10) +
        btn('raise', '앞으로') + btn('lower', '뒤로') + btn('item-delete', '장식 삭제') : '') +
      '</div></section>';
  }

  function render() {
    if (closed || !doc) return;
    if (!Object.hasOwn(doc.sets, selected)) selected = Object.keys(doc.sets)[0] || '';
    if (!item()) selectedItem = '';
    const sceneNames = [...new Set([...doc.scenes, ...Object.keys(doc.sceneMap)])];
    const sceneMenu = sceneNames.map((scene) => '<label>' + esc(scene) + ' <select class="in" data-field="map" data-scene="' +
      esc(scene) + '">' + options(doc.sets, Object.hasOwn(doc.sceneMap, scene) ? doc.sceneMap[scene] : '') + '</select></label>').join('');
    const library = Object.entries(doc.images).map(([id, image]) => '<div class="dec-thumb">' +
      btn('image-add', '<img loading="lazy" alt="" src="' + esc(src(image)) + '">' + esc(image.name),
        'data-id="' + esc(id) + '" ' + (selected ? '' : 'disabled')) +
      btn('image-delete', '이미지 삭제', 'data-id="' + esc(id) + '" aria-label="' + esc(image.name + ' 삭제') + '"') + '</div>').join('');
    const snow = doc.snow || { density: 120, size: 100 };
    content.innerHTML = '<fieldset class="dec-fields"' + (busy ? ' disabled' : '') + '>' +
      '<section class="card"><div class="row">' + check('enabled', '장식 켜기', doc.enabled) +
      btn('import', '프리셋 가져오기') + btn('export', '프리셋 내보내기') +
      '<input hidden type="file" data-file="import" accept=".json,application/json"></div></section>' +
      '<section class="card dec-snowcard"><div class="row"><b>눈 내리기</b></div><div class="dec-controls">' +
      slider('snow-density', '양', snow.density, 0, 300) + slider('snow-size', '크기 (%)', snow.size, 50, 300) +
      '</div><div class="hint">위치·크기·장면별 표시는 배치에서</div></section>' +
      '<section class="card"><div class="row"><b>장면 연결</b>' + btn('refresh', 'OBS 장면 새로고침') +
      (doc.obs ? '' : '<span class="muted">OBS 연결을 기다리고 있어요</span>') + '</div><div class="dec-scenes">' +
      sceneMenu + '<label>연결되지 않은 장면 <select class="in" data-field="fallback">' + options(doc.sets, doc.fallback) +
      '</select></label></div></section>' +
      '<section class="card"><div class="row"><label>장식 세트 <select class="in" data-field="set">' +
      options(doc.sets, selected, '세트 선택') + '</select></label>' + btn('set-add', '새 세트') +
      (selected ? btn('set-rename', '이름 바꾸기') + btn('set-copy', '복제') + btn('set-delete', '세트 삭제') : '') +
      '</div></section>' + renderEditor() +
      '<section class="card"><div class="row"><b>장식 이미지</b>' + btn('upload', '이미지 올리기') +
      '<input hidden type="file" data-file="upload" accept="image/png,image/webp,image/gif,image/jpeg" multiple></div>' +
      '<div class="dec-library">' + library + '</div></section></fieldset>';
  }

  function flushPatch() {
    clearTimeout(timer);
    timer = null;
    if (!pending) return;
    const patch = pending;
    pending = null;
    queue(() => post(BASE + '/item', patch));
  }

  async function recover() {
    if (!dirty) return;
    dirty = false;
    if (!closed) await reload();
  }
  // live saves (item patches, snow): one after another; a failure reloads the server state and redraws unless something else is going on
  function queue(fn) {
    wire = wire.then(fn).catch(() => { x.toast('변경 내용을 저장할 수 없어요', true); fail(); }).then(async () => {
      if (!dirty) return;
      await recover();
      if (!closed && !busy && !drag) render();
    });
  }

  // the snow sliders are live: one POST shortly after the last input
  function queueSnow() {
    snowDirty = true;
    clearTimeout(snowTimer);
    snowTimer = setTimeout(flushSnow, 120);
  }
  function flushSnow() {
    clearTimeout(snowTimer);
    snowTimer = null;
    if (!snowDirty) return;
    snowDirty = false;
    const body = { ...doc.snow };
    queue(() => post(BASE + '/snow', body));
  }

  function patchItem(id, fields) {
    const i = set().items.find((record) => record.id === id);
    Object.assign(i, fields);
    if (pending && (pending.id !== id || pending.setId !== selected)) flushPatch();
    pending ||= { setId: selected, id, patch: {} };
    Object.assign(pending.patch, fields);
    if (!timer) timer = setTimeout(flushPatch, 70);
  }

  // A whole-set save, import or delete waits behind the last live edit so a slow POST cannot land after it.
  function mutate(fn) {
    if (busy || closed) return;
    flushPatch();
    flushSnow();
    busy = true;
    const fields = view.querySelector('.dec-fields');
    if (fields) fields.disabled = true;
    wire = wire.then(fn).catch(() => { x.toast('변경 내용을 저장할 수 없어요', true); fail(); }).then(recover).finally(() => {
      busy = false;
      render();
      if (!closed) x.refresh();
    });
  }

  async function reload() {
    const fresh = await request('');
    if (fresh) doc = fresh;
    if (!doc && !closed) content.innerHTML = '<p class="muted">장식을 불러오지 못했어요.</p>' + btn('refresh', '다시 불러오기');
  }

  async function storeSet(id, s, ifRev) {
    const r = await post(BASE + '/set', { setId: id, set: s, ...(ifRev !== undefined ? { ifRev } : {}) });
    if (!r.ok) return false;
    doc.sets[id] = r.set;
    return true;
  }

  // an edit that is one undo step: the set as it was is kept, and pushed once the save has succeeded
  const snap = () => ({ kind: 'set', setId: selected, set: clone(set()) });
  function recorded(save) {
    const before = snap(), gen = hist.generation;
    mutate(async () => { if (await save()) hist.push(before, null, gen); });
  }

  function reorder(direction) {
    const items = [...set().items].sort((a, b) => a.z - b.z);
    const i = items.findIndex((piece) => piece.id === selectedItem);
    const j = i + direction;
    if (i < 0 || j < 0 || j >= items.length) return;
    [items[i], items[j]] = [items[j], items[i]];
    recorded(() => storeSet(selected, { ...set(), items: items.map((piece, z) => ({ ...piece, z })) }));
  }

  const actions = {
    refresh: () => mutate(reload),
    upload: () => view.querySelector('[data-file="upload"]').click(),
    import: () => view.querySelector('[data-file="import"]').click(),
    export: () => mutate(async () => {
      const preset = await request('/export');
      if (!preset) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(preset)], { type: 'application/json' }));
      // Use a real link in Safari, then release its temporary URL when the download has started.
      const a = document.createElement('a');
      a.href = url;
      a.download = 'allmind-decor-preset.json';
      view.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }),
    'set-add': () => editName('add'),
    'set-rename': () => editName('rename'),
    'set-copy': () => editName('copy'),
    'set-delete': () => {
      if (!confirm('이 장식 세트를 삭제할까요?')) return;
      const before = { ...snap(), maps: mapsOf(doc, selected) }, gen = hist.generation;
      mutate(async () => {
        if ((await post(BASE + '/set-delete', { setId: selected })).ok) { hist.push(before, null, gen); await reload(); }
      });
    },
    'image-add': (id) => {
      const image = currentImage(id);
      if (!set() || !image) return;
      if (set().items.length >= 80) { x.toast('장식은 한 세트에 80개까지 넣을 수 있어요', true); return; }
      const scale = Math.min(300 / image.w, 240 / image.h, 1);
      const w = clamp(image.w * scale, 8, W), h = clamp(image.h * scale, 8, H);
      const piece = { id: newId(), img: id, x: (W - w) / 2, y: (H - h) / 2, w, h,
        z: Math.min(999, 1 + Math.max(9, ...set().items.map((i) => i.z))) };
      recorded(async () => {
        if (!(await storeSet(selected, { ...set(), items: [...set().items, piece] }))) return false;
        selectedItem = piece.id;
        return true;
      });
    },
    'image-delete': (id) => {
      if (!confirm('이미지와 이 이미지를 사용하는 장식을 삭제할까요?')) return;
      mutate(async () => { if ((await post(BASE + '/image-delete', { id })).ok) { hist.clear(); await reload(); } });
    },
    'item-delete': () => recorded(() => storeSet(selected, { ...set(), items: set().items.filter((i) => i.id !== selectedItem) })),
    raise: () => reorder(1),
    lower: () => reorder(-1),
  };

  function editName(mode) {
    const old = set();
    const initial = mode === 'rename' ? old.name : mode === 'copy' ? old.name.slice(0, 29) + ' 복제' : '';
    const name = prompt('장식 세트 이름을 적어 주세요', initial)?.trim().slice(0, 32);
    if (!name) return;
    const id = mode === 'rename' ? selected : newId();
    const before = mode === 'rename' ? snap() : null, gen = hist.generation;
    mutate(async () => {
      if (await storeSet(id, { ...(mode === 'add' ? {} : old), name })) {
        if (before) hist.push(before, null, gen);
        else { selected = id; selectedItem = ''; }
      }
    });
  }

  view.addEventListener('click', (event) => {
    const h = event.target.closest('[data-hist]');
    if (h) { step(h.dataset.hist); return; }
    const button = event.target.closest('[data-action]');
    if (button && !busy && !drag) actions[button.dataset.action]?.(button.dataset.id);
    const piece = event.target.closest('[data-piece]');
    if (piece && event.detail === 0 && !busy && !drag) {
      selectedItem = piece.dataset.piece;
      render();
      view.querySelector('.dec-piece.selected')?.focus();
    }
  });

  view.addEventListener('input', ({ target }) => {
    if (target.type === 'range') target.nextElementSibling.value = target.value;
    const k = SNOW_FIELDS[target.dataset.field];
    if (k && doc && !busy) {
      snowGesture ||= { snow: { ...doc.snow }, gen: hist.generation };
      doc.snow = { ...doc.snow, [k]: Number(target.value) };
      queueSnow();
    }
  });

  const itemFields = { rot: Number, opacity: Number, blinkMs: Number, flip: (_, input) => input.checked };
  view.addEventListener('change', ({ target }) => {
    if (busy || drag) return;
    const field = target.dataset.field;
    const value = target.value;
    if (SNOW_FIELDS[field]) {
      const g = snowGesture;
      snowGesture = null;
      flushSnow();
      if (g && (g.snow.density !== doc.snow.density || g.snow.size !== doc.snow.size)) hist.push({ kind: 'snow', snow: g.snow }, null, g.gen);
      return;
    }
    if (target.dataset.file) {
      const files = Array.from(target.files);
      target.value = '';
      if (!files.length) return;
      mutate(async () => {
        if (target.dataset.file === 'import') {
          const r = await request('/import', { method: 'POST', body: files[0] });
          if (r) hist.clear(); // older steps would put pre-import copies back over the imported sets
          if (r) x.toast('이미지 ' + r.images + '개 · 새 세트 ' + r.added + '개 · 교체 ' + r.replaced + '개 · 장면 연결 ' + r.mapped + '개');
        } else {
          let count = 0;
          for (const file of files) {
            if (await request('/image?name=' + encodeURIComponent(file.name), { method: 'POST', body: file })) count++;
          }
          if (count) x.toast('이미지 ' + count + '개를 올렸어요');
        }
        await reload();
      });
      return;
    }
    if (field === 'enabled') {
      mutate(async () => {
        const r = await post(BASE + '/enabled', { on: target.checked });
        if (r.ok) doc.enabled = r.enabled;
      });
    } else if (field === 'set' || field === 'selection') {
      flushPatch();
      if (field === 'set') { selected = value; selectedItem = ''; }
      else selectedItem = value;
      render();
    } else if (field === 'map' || field === 'fallback') {
      const sceneMap = { ...doc.sceneMap };
      if (field === 'map') {
        if (value) Object.defineProperty(sceneMap, target.dataset.scene, { value, enumerable: true, configurable: true });
        else delete sceneMap[target.dataset.scene];
      }
      const fallback = field === 'fallback' ? value || null : doc.fallback;
      mutate(async () => {
        const r = await post(BASE + '/map', { sceneMap, fallback });
        if (r.ok) Object.assign(doc, { sceneMap: r.sceneMap, fallback: r.fallback });
      });
    } else if (field === 'show-ref') {
      showRef = target.checked;
      render();
    } else if (field === 'ref') {
      const s = set();
      recorded(() => storeSet(selected, { ...s, ref: value || null }));
    } else if (item() && (Object.hasOwn(itemFields, field) || field === 'frame')) {
      hist.push(snap());
      patchItem(selectedItem, field === 'frame' ? { frames: value ? [value] : [] } : { [field]: itemFields[field](value, target) });
      if (field === 'frame') { render(); return; }
      const art = view.querySelector('.dec-piece.selected .dec-art');
      if (art) {
        art.style.transform = artTransform(item());
        art.style.opacity = String(item().opacity);
        art.style.setProperty('--blink', item().blinkMs * 2 + 'ms');
      }
    }
  });

  view.addEventListener('pointerdown', (event) => {
    const node = event.target.closest('[data-piece]');
    if (!node || busy || drag || !event.isPrimary || event.button !== 0) return;
    // Safari can invalidate the pointer before capture. Only start a drag once capture succeeds.
    try { node.setPointerCapture(event.pointerId); } catch { return; }
    const frame = node.parentElement;
    const rect = frame.getBoundingClientRect();
    selectedItem = node.dataset.piece;
    frame.querySelector('.selected')?.classList.remove('selected');
    node.classList.add('selected');
    const box = item();
    drag = { node, pointer: event.pointerId, initial: { x: box.x, y: box.y, w: box.w, h: box.h },
      startX: event.clientX, startY: event.clientY, scaleX: W / rect.width, scaleY: H / rect.height,
      resize: event.target.hasAttribute('data-resize'), next: null, snap: snap(), gen: hist.generation };
    event.preventDefault();
  });

  view.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { initial, resize } = drag;
    const dx = (event.clientX - drag.startX) * drag.scaleX;
    const dy = (event.clientY - drag.startY) * drag.scaleY;
    if (!drag.next && !dx && !dy) return;
    const { x, y, w, h } = initial;
    let next;
    if (resize) {
      if (event.shiftKey) {
        const ratio = Math.abs(dx / w) >= Math.abs(dy / h) ? 1 + dx / w : 1 + dy / h;
        const fit = Math.max(Math.max(8 / w, 8 / h), Math.min(ratio, W / w, H / h));
        next = { x, y, w: Math.round(w * fit), h: Math.round(h * fit) };
      } else {
        next = { x, y, w: clamp(w + dx, 8, W), h: clamp(h + dy, 8, H) };
      }
    } else {
      next = { x: clamp(x + dx, -W, W), y: clamp(y + dy, -H, H), w, h };
    }
    drag.next = next;
    for (const [prop, size] of [['left', next.x / W], ['top', next.y / H], ['width', next.w / W], ['height', next.h / H]]) {
      drag.node.style[prop] = size * 100 + '%';
    }
    patchItem(selectedItem, next);
  });

  // pointercancel abandons the gesture: the item goes back to where it started and that is what gets sent last, so patches already
  // on their way cannot leave it elsewhere. No undo step.
  function finish(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { next, snap: before, initial, gen } = drag;
    const cancelled = event.type === 'pointercancel';
    drag = null;
    if (cancelled) { if (next) patchItem(selectedItem, initial); }
    else if (next) hist.push(before, null, gen);
    flushPatch();
    render();
    refreshObs();
  }
  view.addEventListener('pointerup', finish);
  view.addEventListener('pointercancel', finish);
  view.addEventListener('lostpointercapture', finish);

  function refreshObs() {
    if (!doc || !savedStatus || busy || drag) return;
    const { obs, scene } = savedStatus;
    if (doc.obs !== obs || (scene && !doc.scenes.includes(scene) && doc.scene !== scene)) mutate(reload);
  }

  // ---------- undo / redo ----------
  const syncHist = () => {
    view.querySelector('[data-hist="undo"]').disabled = !hist.canUndo;
    view.querySelector('[data-hist="redo"]').disabled = !hist.canRedo;
  };
  const offHist = hist.on(syncHist);
  const say = (t) => {
    msg.textContent = t;
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => { msg.textContent = ''; }, 2500);
  };

  // Brings one entry back and returns the entry for the opposite stack, or null (the server refused: a stale ifRev or a failed save).
  // Every write carries the revision of the last response we saw, so anything another device wrote since is a 409 and nothing changes.
  async function restore(e) {
    if (e.kind === 'snow') {
      const cur = { kind: 'snow', snow: { ...doc.snow } };
      const r = await post(BASE + '/snow', { ...e.snow, ifRev: rev });
      if (!r.ok) return null;
      doc.snow = r.snow;
      return cur;
    }
    const now = Object.hasOwn(doc.sets, e.setId) ? doc.sets[e.setId] : null;
    const cur = { kind: 'set', setId: e.setId, set: now && clone(now), ...(e.set === null ? { maps: mapsOf(doc, e.setId) } : {}) };
    if (e.set) {
      if (!(await storeSet(e.setId, e.set, rev))) return null;
      selected = e.setId;
      if (e.maps) { // a deleted set comes back with the scene connections it had, unless those scenes were connected elsewhere since
        const sceneMap = { ...doc.sceneMap };
        let touched = false;
        for (const scene of e.maps.scenes) {
          if (Object.hasOwn(sceneMap, scene)) continue;
          Object.defineProperty(sceneMap, scene, { value: e.setId, enumerable: true, configurable: true, writable: true });
          touched = true;
        }
        const fallback = e.maps.fallback && !doc.fallback ? e.setId : doc.fallback;
        if (touched || fallback !== doc.fallback) {
          const r = await post(BASE + '/map', { sceneMap, fallback, ifRev: rev });
          if (!r.ok) return null;
          Object.assign(doc, { sceneMap: r.sceneMap, fallback: r.fallback });
        }
      }
    } else {
      if (!(await post(BASE + '/set-delete', { setId: e.setId, ifRev: rev })).ok) return null;
      await reload();
    }
    return cur;
  }

  // mutate() first sends the queued item patch and snow value, so ifRev already includes them
  function step(dir) {
    if (busy || drag || closed || !hist.peek(dir)) return;
    mutate(async () => {
      const e = hist.peek(dir);
      const out = e && await restore(e);
      if (out && !dirty) { hist[dir](out); say(dir === 'undo' ? '되돌렸어요' : '다시 했어요'); }
      else hist.clear();
    });
  }
  // Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo; selects and text fields keep the browser's own undo
  const onKey = (ev) => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
    const k = ev.key.toLowerCase();
    const dir = k === 'z' ? (ev.shiftKey ? 'redo' : 'undo') : k === 'y' && ev.ctrlKey ? 'redo' : null;
    if (!dir || ev.target?.closest?.('input:not([type=checkbox]):not([type=range]), textarea, select, [contenteditable]')) return;
    if (hist.peek(dir)) { ev.preventDefault(); step(dir); }
  };
  document.addEventListener('keydown', onKey);
  syncHist();

  const stop = x.onState((s) => {
    savedStatus = s.decor;
    updateStatus();
    refreshObs();
  });
  mutate(async () => {
    await reload();
    if (doc && rev !== histRev) hist.clear();
  });
  return () => {
    closed = true;
    flushPatch();
    flushSnow();
    clearTimeout(msgTimer);
    document.removeEventListener('keydown', onKey);
    offHist();
    stop();
  };
}
