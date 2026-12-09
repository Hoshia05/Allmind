// 이미지 띄우기 panel: copy a picture, open this tab, press Ctrl+V (or drop a file, or pick one) and it shows on the current OBS
// Program scene through the normal /overlay Browser Source. One picture per OBS scene; the server keeps it in memory only.
// Every write carries the scene, epoch and revision this panel last saw, so a cut or another device in between is a conflict, never a
// picture in the wrong scene. Nothing here calls OBS.
const BASE = '/api/xylem/image-paste';
const MAX_BYTES = 8 * 1024 * 1024;
const TYPE_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' };
const REFUSED = {
  'image/svg+xml': 'SVG는 올릴 수 없어요. PNG나 JPEG로 바꿔 주세요',
  'image/gif': '움직이는 이미지(GIF, APNG)는 올릴 수 없어요. PNG나 JPEG 한 장을 골라 주세요',
  'image/webp': 'WebP는 아직 지원하지 않아요. PNG나 JPEG로 바꿔 주세요',
};
const CHIP = {
  empty: '비어 있어요',
  uploading: '올리는 중이에요',
  shown: '표시 중이에요',
  hidden: '숨겨 뒀어요',
  expired: '시간이 끝나서 숨겼어요',
  failed: '올리지 못했어요',
  offline: 'OBS 장면을 확인할 수 없어요',
};
const ANCHORS = [['tl', '↖ 왼쪽 위'], ['tr', '↗ 오른쪽 위'], ['mc', '◎ 가운데'], ['bl', '↙ 왼쪽 아래'], ['br', '↘ 오른쪽 아래']];
const DURATIONS = [[0, '계속 표시'], [5, '5초'], [15, '15초'], [30, '30초'], [60, '60초']];

export function mount(el, x) {
  const { esc } = x;
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const paste = mac ? '⌘V' : 'Ctrl+V';
  el.innerHTML = `
    <div data-ip="root">
      <style>
        [data-ip="root"] .ip-surface{border:2px dashed var(--line,#3a4150);border-radius:12px;padding:26px 16px;text-align:center;outline:none}
        [data-ip="root"] .ip-surface.over{border-color:var(--accent,#7aa2ff)}
        [data-ip="root"] .ip-surface:focus-visible{border-color:var(--accent,#7aa2ff)}
        [data-ip="root"] .ip-key{font-size:20px;font-weight:700}
        [data-ip="root"] .ip-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
        [data-ip="root"] .ip-anchors{display:flex;flex-wrap:wrap;gap:6px}
        [data-ip="root"] .ip-anchors .btn[aria-pressed="true"]{outline:2px solid var(--accent,#7aa2ff)}
        [data-ip="root"] .ip-msg{min-height:1.3em}
      </style>
      <h1>🖼️ 이미지 띄우기 <span class="pill" data-ip="state" data-state="empty">${CHIP.empty}</span></h1>

      <section class="card">
        <h2>현재 방송 장면</h2>
        <div data-ip="scene" aria-live="polite">확인하는 중이에요…</div>
        <div class="hint" style="margin-top:6px">장면마다 이미지를 하나씩 띄울 수 있어요. 다른 장면으로 넘어가면 그 장면의 이미지가 나오고, Allmind를 다시 켜면 모두 비워져요.</div>
      </section>

      <section class="card">
        <h2>이미지 올리기</h2>
        <div class="ip-surface" data-ip="surface" tabindex="0" role="group" aria-label="이미지를 붙여넣거나 끌어다 놓는 곳">
          <div class="ip-key">${paste}</div>
          <div>이미지를 복사한 뒤 이 탭에서 <b>${paste}</b>를 눌러 붙여넣어 주세요. 파일을 여기로 끌어다 놓아도 돼요.</div>
          <div class="row" style="justify-content:center;margin-top:12px">
            <button class="btn" type="button" data-ip="pick">이미지 선택</button>
            <input type="file" data-ip="file" accept="image/png,image/jpeg" hidden>
          </div>
        </div>
        <div class="hint" style="margin-top:8px">PNG, JPEG 한 장 · 8MB 이하 · 한 변 8192px 이하. 주소(URL)만 복사하면 올릴 수 없어요. 인터넷 주소 대신 이미지를 직접 복사하거나 <b>이미지 선택</b>을 써 주세요. 휴대폰·태블릿처럼 주소가 http인 기기에서는 <b>이미지 선택</b>이 가장 확실해요.</div>
        <div class="ip-msg hint" data-ip="msg" role="status" aria-live="polite" style="margin-top:6px"></div>
      </section>

      <section class="card">
        <h2>표시</h2>
        <div class="row" style="flex-wrap:wrap;gap:8px">
          <button class="btn accent" type="button" data-ip="show" aria-label="이미지 표시">표시</button>
          <button class="btn" type="button" data-ip="hide" aria-label="이미지 숨기기">숨기기</button>
          <button class="btn ghost" type="button" data-ip="clear" aria-label="이미지 지우기">지우기</button>
          <label class="small muted" style="margin-left:auto">표시 시간
            <select class="in" data-ip="duration">${DURATIONS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>
          </label>
        </div>
        <div class="hint" data-ip="info" style="margin-top:8px"></div>
      </section>

      <section class="card">
        <h2>위치와 크기 <span class="muted small">1920×1080 화면 기준</span></h2>
        <div class="ip-anchors" role="group" aria-label="위치 프리셋">
          ${ANCHORS.map(([a, t]) => `<button class="btn ghost sm" type="button" data-ip="anchor" data-anchor="${a}" aria-pressed="false">${t}</button>`).join('')}
        </div>
        <div class="ip-grid" style="margin-top:10px">
          <label class="field">크기 (%) <span class="muted small">10~100</span><input class="in" type="number" data-ip="size" min="10" max="100" step="1"></label>
          <label class="field">X (px)<input class="in" type="number" data-ip="x" step="1"></label>
          <label class="field">Y (px)<input class="in" type="number" data-ip="y" step="1"></label>
        </div>
        <div class="hint" style="margin-top:8px">이미지는 이 크기의 상자 안에 비율을 지켜서 들어가요. 처음에는 화면 가운데에 50% 크기로 나와요.</div>
      </section>

      <section class="card">
        <h2>OBS 설정</h2>
        <div class="hint">새 소스를 만들 필요 없이, 이미 쓰고 있는 통합 오버레이(<span class="mono">${esc(x.overlayUrl('/overlay'))}</span>)에 그대로 나와요. 브라우저 소스 주소는 꼭 <b>localhost</b>여야 해요. 다른 기기의 주소로는 이미지가 나오지 않아요.</div>
      </section>
    </div>`;

  const q = (name) => el.querySelector(`[data-ip="${name}"]`);
  const all = (name) => [...el.querySelectorAll(`[data-ip="${name}"]`)];
  let st = null;         // last status from the server (or the answer of our last write)
  let polledAt = 0;
  let busy = false;      // an upload is on the wire
  let lastFail = false;  // the last upload failed (shown only while the scene has no picture)
  let dead = false;
  let chain = Promise.resolve(); // writes go one after another so each carries the revision the previous one produced
  let gen = 0;           // bumps on unmount: late answers are dropped

  let sayTimer = null;
  // an error stays until the next action; a confirmation fades by itself
  const say = (text, bad = false) => {
    const m = q('msg');
    m.textContent = text || ''; m.style.color = bad ? 'var(--bad,#ff8a8a)' : '';
    clearTimeout(sayTimer);
    if (text && !bad) sayTimer = setTimeout(() => { if (!dead) m.textContent = ''; }, 4000);
  };
  const entry = () => st?.entry || null;

  async function request(path, init) {
    try {
      const r = await fetch(`${BASE}${path}`, { cache: 'no-store', ...init });
      let j = null;
      try { j = await r.json(); } catch { /* not JSON */ }
      return { status: r.status, json: j };
    } catch {
      return { status: 0, json: { ok: false, error: 'Allmind에 연결할 수 없어요. 연결을 확인해 주세요' } };
    }
  }
  // Revisions only grow within one scene and epoch, so an answer that is older than what we already hold (a poll that was on the wire
  // while a write completed) is dropped instead of sending the next write with a revision that is already gone.
  const apply = (j) => {
    if (!j || typeof j.epoch !== 'string') return;
    if (st && st.epoch === j.epoch && st.scene === j.scene && j.rev < st.rev) return;
    st = { ...(st || {}), ...j };
    polledAt = Date.now();
  };

  function render() {
    const e = entry();
    const offline = !st || !st.canUse;
    let chip = offline ? 'offline' : busy ? 'uploading' : e ? e.state : lastFail ? 'failed' : 'empty';
    const c = q('state');
    c.dataset.state = chip;
    c.textContent = CHIP[chip];
    q('scene').textContent = !st ? '확인하는 중이에요…' : st.canUse ? `현재 방송 장면: ${st.scene}` : 'OBS에 연결돼 있지 않거나 프로그램 장면을 아직 확인하지 못했어요. 이미지를 올릴 수 없어요';
    const lock = offline || busy;
    q('pick').disabled = lock;
    q('show').disabled = lock || !e;
    q('hide').disabled = lock || !e || e.state === 'hidden';
    q('clear').disabled = lock || !e;
    q('duration').disabled = lock || !e;
    for (const b of all('anchor')) { b.disabled = lock || !e; b.setAttribute('aria-pressed', String(!!e && e.anchor === b.dataset.anchor)); }
    for (const n of ['size', 'x', 'y']) q(n).disabled = lock || !e;
    if (e) {
      q('duration').value = String(e.duration);
      for (const [n, v] of [['size', e.size], ['x', e.x], ['y', e.y]]) if (el.ownerDocument.activeElement !== q(n)) q(n).value = String(v);
    }
    const left = e && e.state === 'shown' && e.remainingMs != null ? Math.max(0, Math.ceil((e.remainingMs - (Date.now() - polledAt)) / 1000)) : null;
    q('info').textContent = !e ? (offline ? '' : '이 장면에는 아직 올린 이미지가 없어요.')
      : `원본 ${e.w}×${e.h}px${left != null ? ` · ${left}초 뒤에 숨겨요` : e.state === 'shown' ? ' · 계속 표시해요' : ''}`;
  }

  async function refresh() {
    const g = gen;
    const r = await request('/state');
    if (dead || g !== gen) return;
    if (r.status === 200 && r.json?.ok) {
      const before = st?.scene;
      apply(r.json);
      if (before !== undefined && before !== st.scene) lastFail = false;
    } else if (r.status === 403) {
      st = null;
      say(r.json?.error || '이 기기에서는 이미지 띄우기를 쓸 수 없어요', true);
    } else if (r.status === 401) {
      say('PIN 확인이 필요해요. 페이지를 새로고침해 PIN을 입력해 주세요', true);
    }
    render();
  }

  // ---- writes ----
  function failWith(r, uploading) {
    const msg = r.json?.error || '처리하지 못했어요. 다시 시도해 주세요';
    say(msg, true);
    if (uploading && !entry()) lastFail = true;
    if (r.status === 409 || r.status === 503 || r.status === 404) refresh(); // the scene or the picture changed: show what is true now
  }
  function action(name, value) {
    if (dead || !st?.canUse || busy) return Promise.resolve();
    const sent = { scene: st.scene, epoch: st.epoch, rev: st.rev };
    busy = true;
    render();
    chain = chain.then(async () => {
      if (dead) return;
      const g = gen;
      const r = await request('/action', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scene: sent.scene, epoch: sent.epoch, rev: sent.rev, action: name, ...(value !== undefined ? { value } : {}) }),
      });
      if (dead || g !== gen) return;
      busy = false;
      if (r.status === 200 && r.json?.ok) { apply(r.json); lastFail = false; say(''); }
      else failWith(r, false);
      render();
    });
    return chain;
  }

  function typeOf(file) {
    if (file.type) return file.type;
    return TYPE_BY_EXT[String(file.name || '').split('.').pop().toLowerCase()] || '';
  }
  function upload(file) {
    if (!file) return;
    if (busy) { say('다른 이미지를 올리는 중이에요. 잠시만 기다려 주세요', true); return; }
    if (!st?.canUse) { say('OBS 프로그램 장면을 확인할 수 없어서 지금은 올릴 수 없어요', true); return; }
    const type = typeOf(file);
    if (REFUSED[type]) { say(REFUSED[type], true); return; }
    if (type !== 'image/png' && type !== 'image/jpeg') { say('PNG나 JPEG 이미지만 올릴 수 있어요', true); return; }
    if (file.size > MAX_BYTES) { say('이미지가 너무 커요. 8MB 이하만 올릴 수 있어요', true); return; }
    // a picture belongs to the scene on air when it was pasted: if the scene or anything else changed on the way, the server refuses
    const sent = { scene: st.scene, epoch: st.epoch, rev: st.rev };
    busy = true; lastFail = false; say('올리는 중이에요…');
    render();
    chain = chain.then(async () => {
      const g = gen;
      const r = await request(`/upload?${new URLSearchParams({ scene: sent.scene, epoch: sent.epoch, rev: String(sent.rev) })}`, {
        method: 'POST', headers: { 'Content-Type': type }, body: file,
      });
      if (dead || g !== gen) return;
      busy = false;
      if (r.status === 200 && r.json?.ok) { apply(r.json); say(`'${sent.scene}' 장면에 띄웠어요`); }
      else failWith(r, true);
      render();
    });
  }

  // ---- input paths: paste (this tab only), drop, file picker ----
  const editable = (t) => t instanceof Element && (t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') != null);
  function onPaste(ev) {
    if (editable(ev.target)) return; // text paste and typing fields stay the browser's own
    const cd = ev.clipboardData;
    if (!cd) return;
    const files = [...(cd.files || [])];
    const item = files.find((f) => /^image\//.test(f.type)) || [...(cd.items || [])].filter((i) => i.kind === 'file' && /^image\//.test(i.type)).map((i) => i.getAsFile()).find(Boolean);
    if (item) { ev.preventDefault(); upload(item); return; }
    const types = [...(cd.types || [])];
    const text = types.includes('text/plain') ? cd.getData('text/plain').trim() : '';
    if (types.includes('text/uri-list') || types.includes('text/html') || /^https?:\/\/\S+$/i.test(text)) {
      say('이미지 주소만 복사돼서 올릴 수 없어요. 이미지를 직접 복사하거나 이미지 선택으로 파일을 골라 주세요', true);
    }
  }
  document.addEventListener('paste', onPaste);
  const surface = q('surface');
  const over = (on) => surface.classList.toggle('over', on);
  surface.addEventListener('dragover', (ev) => { ev.preventDefault(); over(true); });
  surface.addEventListener('dragleave', () => over(false));
  surface.addEventListener('drop', (ev) => {
    ev.preventDefault(); over(false);
    const f = [...(ev.dataTransfer?.files || [])];
    if (!f.length) { say('끌어다 놓은 것에 이미지 파일이 없어요', true); return; }
    upload(f[0]);
  });
  q('pick').addEventListener('click', () => q('file').click());
  q('file').addEventListener('change', () => { const f = q('file').files?.[0]; q('file').value = ''; upload(f); });

  // ---- controls ----
  q('show').addEventListener('click', () => action('show'));
  q('hide').addEventListener('click', () => action('hide'));
  q('clear').addEventListener('click', () => action('clear'));
  q('duration').addEventListener('change', () => action('duration', Number(q('duration').value)));
  for (const b of all('anchor')) b.addEventListener('click', () => action('geometry', { anchor: b.dataset.anchor }));
  const commit = (name) => {
    const input = q(name), e = entry();
    if (!e || input.value.trim() === '' || !Number.isFinite(Number(input.value)) || Number(input.value) === e[name]) return;
    const sent = input.value;
    // show what the server settled on (it clamps to the canvas) unless the person has typed something else meanwhile
    action('geometry', { [name]: Number(sent) }).then(() => { if (!dead && input.value === sent && entry()) input.value = String(entry()[name]); });
  };
  for (const n of ['size', 'x', 'y']) {
    q(n).addEventListener('change', () => commit(n));
    q(n).addEventListener('keydown', (ev) => { if (ev.key === 'Enter') commit(n); });
  }

  const es = new EventSource(`${BASE}/events`);
  es.addEventListener('state', (ev) => {
    if (dead) return;
    let j = null;
    try { j = JSON.parse(ev.data); } catch { return; }
    if (!j?.ok) return;
    const before = st?.scene;
    apply(j);
    if (before !== undefined && before !== st.scene) lastFail = false;
    render();
  });
  es.addEventListener('error', () => { if (!dead) refresh(); });
  const tick = setInterval(() => { if (st?.entry?.expiresAt && !document.hidden) render(); }, 500);
  refresh();
  render();

  return () => {
    dead = true; gen++;
    es.close(); clearInterval(tick); clearTimeout(sayTimer);
    document.removeEventListener('paste', onPaste);
  };
}
