// Xylem page shell: sidebar of modules (from the pack manifest), pack status/update in the header,
// and one panel module per feature (<id>.panel.js → export function mount(el, x) → optional unmount()).
// Everything here is part of the hot-swappable pack; the server parts live in Allmind.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let state = null;
// shown inside the Allmind dashboard (?embed=1; the dashboard's own button switches back): a "새 창" button,
// and no polling while the dashboard is on top
const EMBED = new URLSearchParams(location.search).has('embed') && window.parent !== window;
let embedVisible = true;
const listeners = new Set();
let current = null; // { id, params, unmount }
let navGen = 0;     // each open() owns one generation; a slow panel import that resolves after a newer open() must not touch the page
let packVersion = null;

function toast(text, bad = false) {
  // a burst of the same message shows once (the earlier one is refreshed instead of stacking)
  for (const old of $('xToasts').children) if (old.textContent === text && old.classList.contains('bad') === bad) { clearTimeout(old._t); old._t = setTimeout(() => old.remove(), bad ? 6000 : 2600); return; }
  const el = document.createElement('div');
  el.className = 'x-toast' + (bad ? ' bad' : '');
  el.textContent = text;
  $('xToasts').append(el);
  el._t = setTimeout(() => el.remove(), bad ? 6000 : 2600);
}

async function post(p, body = {}) {
  try {
    const r = await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!j.ok) toast(j.error || '실패했어요', true);
    return j;
  } catch {
    toast('Allmind에 연결할 수 없어요', true);
    return { ok: false };
  }
}

// Overlay addresses for OBS: always localhost (the browser source runs on the stream PC).
const overlayUrl = (p) => `http://localhost:${location.port || 80}${p}`;
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('복사했어요'); }
  catch { prompt('복사하세요 (Ctrl+C)', text); }
}

// what panels get
const x = {
  get state() { return state; },
  onState(fn) { listeners.add(fn); if (state) fn(state); return () => listeners.delete(fn); },
  post, toast, esc, copy, overlayUrl,
  get params() { return current?.params || {}; }, // the panel's ?key=value part of the address (#layout?select=roulette)
  go: (id, params) => open(id, params), // jump to another panel
  refresh: () => poll(true),
};

async function poll(force) {
  if ((document.hidden || !embedVisible) && !force) return;
  try {
    const r = await fetch('/api/xylem/state', { cache: 'no-store' });
    const j = await r.json();
    if (!j.ok) return;
    state = j;
    renderHeader();
    renderNav();
    for (const fn of listeners) { try { fn(state); } catch (e) { console.error(e); } }
  } catch {}
}

function renderHeader() {
  const p = state.pack;
  const parts = [`<span>팩 <b class="mono">v${esc(p.version)}</b>${p.active ? '' : ' (내장)'}</span>`];
  if (p.available) parts.push(`<span class="new">새 팩 v${esc(p.remote.version)}</span><button class="btn accent sm" data-act="apply">지금 적용</button>`);
  else if (p.needsAllmind) parts.push(`<span class="pill warn">새 팩 v${esc(p.remote.version)} — Allmind ${esc(p.needsAllmind)} 필요</span>`);
  const controls = [];
  controls.push(`<button class="btn ghost sm" data-act="check" ${p.checking ? 'disabled' : ''}>${p.checking ? '확인 중…' : '팩 확인'}</button>`);
  if (p.active || p.rollback.length) {
    const opts = [`<option value="">되돌리기…</option>`, ...p.rollback.map((v) => `<option value="${esc(v)}">v${esc(v)}</option>`), p.active ? `<option value="builtin">내장 팩 v${esc(p.builtin)}</option>` : ''].join('');
    controls.push(`<select class="in" data-act="use" style="padding:3px 6px">${opts}</select>`);
  }
  parts.push(`<details class="x-pack-options"><summary>\ud329 \uad00\ub9ac</summary><div class="row">${controls.join('')}</div></details>`);
  if (p.error) parts.push(`<span class="pill warn" title="${esc(p.error)}">확인 실패</span>`);
  parts.push(`<span class="small">Allmind ${esc(state.allmind)}</span>`);
  const html = parts.join('');
  if ($('xPack').dataset.html !== html) {
    const opened = $('xPack').querySelector('details')?.open;
    const active = document.activeElement?.closest('#xPack [data-act]')?.dataset.act;
    const summaryFocused = document.activeElement === $('xPack').querySelector('summary');
    $('xPack').innerHTML = html; $('xPack').dataset.html = html;
    if (opened) $('xPack').querySelector('details').open = true;
    if (active) [...$('xPack').querySelectorAll('[data-act]')].find(el => el.dataset.act === active)?.focus({ preventScroll: true });
    else if (summaryFocused) $('xPack').querySelector('summary')?.focus({ preventScroll: true });
  }
}

$('xPack').addEventListener('click', async (ev) => {
  const b = ev.target.closest('button[data-act]');
  if (!b) return;
  b.disabled = true;
  if (b.dataset.act === 'check') { const r = await post('/api/xylem/check'); if (r.ok && !r.pack.available && !r.pack.error) toast('최신 팩이에요'); }
  if (b.dataset.act === 'apply') { const r = await post('/api/xylem/apply'); if (r.ok) toast(`팩 v${r.pack.version} 적용 — 오버레이가 새로고침돼요`); }
  poll(true);
});
$('xPack').addEventListener('change', async (ev) => {
  const s = ev.target.closest('select[data-act=use]');
  if (!s || !s.value) return;
  const v = s.value === 'builtin' ? null : s.value;
  if (!confirm(`${v ? `팩 v${v}` : '내장 팩'}(으)로 되돌릴까요? 열려 있는 오버레이가 새로고침돼요.`)) { s.value = ''; return; }
  const r = await post('/api/xylem/use', { version: v });
  if (r.ok) toast('되돌렸어요');
});

function renderNav() {
  const mods = state.pack.modules || [];
  // the dot is green while an OBS overlay for the feature is connected: its old page or the unified overlay (both count in state.overlays)
  const live = (m) => (m.id === 'layout' ? state.overlay?.unified : state.overlays?.[m.id]) || 0;
  const html = mods.map((m) => `<button data-id="${esc(m.id)}" ${current?.id === m.id ? 'class="on" aria-current="page"' : ''}><span aria-hidden="true">${esc(m.icon || '')}</span><span>${esc(m.name)}</span>${live(m) ? '<span class="live-label">연결됨</span>' : ''}<span class="dot ${live(m) ? 'live' : ''}" aria-hidden="true"></span></button>`).join('');
  if ($('xNav').dataset.html !== html) {
    const focused = document.activeElement?.closest('#xNav button')?.dataset.id;
    const scroll = $('xNav').scrollLeft;
    $('xNav').innerHTML = html; $('xNav').dataset.html = html;
    $('xNav').scrollLeft = scroll;
    if (focused) [...$('xNav').querySelectorAll('button')].find(b => b.dataset.id === focused)?.focus({ preventScroll: true });
  }
  if (!current && mods.length) {
    const [hid, hq] = location.hash.slice(1).split('?');
    if (hid && mods.some((m) => m.id === hid)) open(hid, Object.fromEntries(new URLSearchParams(hq || '')));
    else open(mods[0].id);
  }
}
$('xNav').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-id]');
  if (b) open(b.dataset.id);
});

// Every feature with its own OBS page (m.overlay): the unified overlay replaces those addresses (docs/plans/unified-overlay.md §8)
function legacyNotice() {
  const d = document.createElement('details');
  d.className = 'card';
  d.innerHTML = `<summary style="cursor:pointer"><b>📺 OBS 소스는 통합 오버레이 하나로 충분해요</b> <span class="muted small">— 아래 개별 오버레이 주소는 곧 사라져요</span></summary>
    <div class="hint" style="margin-top:8px">통합 오버레이 주소 하나만 OBS 브라우저 소스(1920 × 1080)로 추가하면 모든 기능이 나와요. 위치·크기는 <b>오버레이 배치</b>에서 바꾸고, 기능이 늘어나도 소스를 더 추가하지 않아도 돼요. 이 개별 주소는 앞으로 1~2번 업데이트 동안만 유지돼요. 통합 오버레이와 옛날 소스를 동시에 켜 두면 소리·연출이 두 번 나올 수 있으니 하나만 켜 주세요.</div>
    <div class="row" style="margin-top:8px"><input class="in mono" value="${esc(overlayUrl('/xylem/overlay.html'))}" readonly style="flex:1;min-width:220px"><button class="btn sm" type="button">복사</button></div>`;
  d.querySelector('button').onclick = () => copy(overlayUrl('/xylem/overlay.html'));
  return d;
}

async function open(id, params = {}) {
  const m = (state.pack.modules || []).find((x) => x.id === id);
  if (!m) return;
  try { current?.unmount?.(); } catch {}
  listeners.clear();
  const gen = ++navGen;
  current = { id, params };
  const q = new URLSearchParams(params).toString();
  history.replaceState(null, '', `#${id}${q ? `?${q}` : ''}`);
  renderNav();
  const selected = [...$('xNav').querySelectorAll('button')].find(b => b.dataset.id === id);
  if (selected && $('xNav').scrollWidth > $('xNav').clientWidth) {
    const nav = $('xNav').getBoundingClientRect(), rect = selected.getBoundingClientRect();
    if (rect.left < nav.left) $('xNav').scrollLeft += rect.left - nav.left;
    else if (rect.right > nav.right) $('xNav').scrollLeft += rect.right - nav.right;
  }
  $('xBody').innerHTML = '<p class="muted">불러오는 중…</p>';
  try {
    const mod = await import(`/xylem/${m.panel}?v=${encodeURIComponent(state.pack.version)}`);
    if (gen !== navGen) return;   // navigated away while importing: never mounted, so there is nothing to clean up
    $('xBody').innerHTML = '';
    // every visit gets its own container: panels hang listeners on the element they are given, and #xBody lives for the whole session
    const host = document.createElement('div');
    $('xBody').append(host);
    current.unmount = mod.mount(host, x, m) || null;
    if (m.overlay) $('xBody').prepend(legacyNotice());
  } catch (e) {
    if (gen !== navGen) return;
    $('xBody').innerHTML = `<div class="card"><b>이 패널을 불러오지 못했어요.</b><div class="hint">${esc(e.message)}</div><div class="hint">팩을 되돌리거나 다시 적용해 보세요.</div></div>`;
  }
}

// reload when the pack changes (applied here or from another device)
function listen() {
  const es = new EventSource('/api/xylem/events');
  es.addEventListener('hello', (e) => {
    const v = JSON.parse(e.data).pack;
    if (packVersion && v !== packVersion) location.reload();
    packVersion = v;
  });
  es.addEventListener('reload', () => location.reload());
}

if (EMBED) {
  document.body.classList.add('embed');
  const pop = document.createElement('a');
  pop.className = 'btn ghost sm x-pop';
  pop.href = '/xylem' + location.hash;
  pop.target = 'allmind-xylem';
  pop.title = '새 창으로 열기';
  pop.textContent = '↗';
  pop.onclick = () => window.parent.postMessage({ allmind: 'xylem-close' }, location.origin);
  document.querySelector('.x-brand').append(pop);
  addEventListener('message', (ev) => {
    if (ev.origin !== location.origin || ev.data?.allmind !== 'xylem-visible') return;
    const was = embedVisible;
    embedVisible = !!ev.data.visible;
    if (embedVisible && !was) poll(true);
  });
  window.parent.postMessage({ allmind: 'xylem-ready' }, location.origin);
}

listen();
poll(true);
setInterval(poll, 2000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(true); });

// On the stream PC this page is an Allmind app window: keep it grouped under the pinned Allmind taskbar icon
// (Allmind ≥ 0.36.6 tags windows titled "Xylem"; older ones just answer 404, which is fine)
if (!EMBED && /^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname)) {
  const taskbar = () => fetch('/api/launcher/taskbar', { method: 'POST' }).catch(() => {});
  taskbar();
  addEventListener('focus', taskbar);
}

addEventListener('hashchange', () => {
  const [id, query] = location.hash.slice(1).split('?');
  if (state?.pack.modules?.some(m => m.id === id)) open(id, Object.fromEntries(new URLSearchParams(query || '')));
});
