// 레이븐즈 네스트 panel on the Xylem page: the bridge's health, a 1-tap switch for the HUD, and Stan's advisory chat vote (!1–!4).
// Data comes from the PIN-protected /api/ravensnest/* routes. Votes never reach the engine: the winner is a recommendation Stan reads out.
// Dynamic text goes in with textContent. A 500 ms timer runs only while a vote is open.
const CSS = `
  .rn-panel { container-type: inline-size; display: flex; flex-direction: column; gap: 14px; }
  .rn-panel .big { width: 100%; min-height: 64px; font-size: 20px; font-weight: 800; }
  .rn-panel .big.on { background: #1f6f4b; border-color: #48c982; color: #eafff3; }
  .rn-panel .presets { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; }
  .rn-panel .presets .btn { min-height: 48px; }
  .rn-panel .opts { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 6px; }
  .rn-panel .bar { position: relative; height: 34px; border-radius: 6px; background: rgba(255,255,255,0.08); overflow: hidden; display: flex; align-items: center; padding: 0 10px; margin-top: 6px; }
  .rn-panel .bar i { position: absolute; left: 0; top: 0; bottom: 0; background: rgba(76, 201, 240, 0.45); }
  .rn-panel .bar span { position: relative; }
  .rn-panel .bar.win { outline: 2px solid #f08a3c; }
  @container (min-width: 760px) { .rn-panel .two { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; align-items: start; } }
  .rn-panel .two { display: flex; flex-direction: column; gap: 14px; }
`;
const PCT = (n, t) => (t ? Math.round((n / t) * 100) : 0);
const WHEN = (ms, now) => { const s = Math.max(0, Math.round((now - ms) / 1000)); return s < 5 ? '방금 전' : s < 60 ? `${s}초 전` : `${Math.floor(s / 60)}분 전`; };

export function mount(el, x) {
  let data = null;
  let es = null;
  let clock = null;
  let skew = 0;

  const style = document.createElement('style');
  style.textContent = CSS;
  el.innerHTML = `<div class="rn-panel">
    <h1>🤖 레이븐즈 네스트 <span class="pill" id="rnPill">대기 중</span></h1>
    <div class="two">
      <section class="card">
        <h2>오버레이 제어</h2>
        <div class="hint" id="rnInfo"></div>
        <div class="row" style="margin-top:8px"><button class="btn big" id="rnToggle">…</button></div>
        <div class="row" style="margin-top:8px">
          <button class="btn ghost sm" id="rnMode">화면 모드: 풀스크린 씬</button>
          <button class="btn ghost sm" id="rnSubClear">자막 지우기</button>
          <button class="btn ghost sm" id="rnToasts">토스트 지우기</button>
          <button class="btn ghost sm" id="rnClear">연결 지우기</button>
        </div>
        <div class="hint" style="margin-top:8px">엔진(<b>npm run bridge</b>)이 보내는 상태를 방송에 보여줘요. 숨기면 오버레이로 아무 정보도 나가지 않아요. 연결이 끊겨도 마지막 화면이 남아요 — 지우려면 <b>연결 지우기</b>.</div>
      </section>
      <section class="card">
        <h2>시청자 추천 투표 <span class="muted small">채팅 !1~!4 · 1인 1표 · 후원 무관 · 추천일 뿐이에요</span></h2>
        <div id="rnActive"></div>
        <div id="rnIdle">
          <div class="presets" id="rnPresets"></div>
          <details style="margin-top:10px" id="rnCustom"><summary class="muted small" style="cursor:pointer">직접 만들기</summary>
            <label class="field" style="margin-top:8px">질문 (40자까지)<input class="in" id="rnQ" maxlength="40"></label>
            <div class="opts" style="margin-top:6px">
              <input class="in" maxlength="24" placeholder="1번 선택지"><input class="in" maxlength="24" placeholder="2번 선택지">
              <input class="in" maxlength="24" placeholder="3번 (선택)"><input class="in" maxlength="24" placeholder="4번 (선택)">
            </div>
            <div class="row" style="margin-top:8px">
              <select class="in" id="rnSec"><option value="15">15초</option><option value="30" selected>30초</option><option value="45">45초</option><option value="60">60초</option></select>
              <button class="btn accent" id="rnStart">투표 시작</button>
            </div>
          </details>
        </div>
        <div id="rnLast" class="hint" style="margin-top:10px"></div>
      </section>
    </div>
    <section class="card">
      <h2>설정</h2>
      <label class="check"><input type="checkbox" id="rnNotices"> 투표 시작/마감 채팅 알림 보내기</label>
      <div class="hint">기본은 꺼짐이에요. 화면에 투표 막대가 보이니 보통은 필요 없어요.</div>
    </section>
  </div>`;
  el.prepend(style);
  const $ = (id) => el.querySelector('#' + id);
  const text = (node, t) => { node.textContent = t; return node; };

  const call = async (path, body) => {
    const j = await x.post(path, body);
    if (j.ok && j.ravensnest) { data = j.ravensnest; render(); }
    return j;
  };

  function renderActive() {
    const box = $('rnActive');
    const v = data.vote;
    box.replaceChildren();
    $('rnIdle').hidden = !!v && v.state === 'open';
    if (!v) return;
    const head = document.createElement('div');
    head.className = 'row';
    const q = document.createElement('b');
    text(q, `${v.question}`);
    const meta = document.createElement('span');
    meta.className = 'muted small';
    meta.id = 'rnMeta';
    head.append(q, meta);
    box.append(head);
    const win = (n) => v.state === 'closed' && v.result && (v.result.winner === n || v.result.tied.includes(n));
    for (const o of v.options) {
      const bar = document.createElement('div');
      bar.className = `bar${win(o.n) ? ' win' : ''}`;
      const fill = document.createElement('i');
      fill.style.width = `${PCT(o.count, v.total)}%`;
      const label = document.createElement('span');
      text(label, `!${o.n} ${o.label} — ${PCT(o.count, v.total)}% (${o.count}표)`);
      bar.append(fill, label);
      box.append(bar);
    }
    const ctl = document.createElement('div');
    ctl.className = 'row';
    ctl.style.marginTop = '8px';
    if (v.state === 'open') {
      for (const [label, path, cls] of [['투표 마감', 'vote-close', 'btn accent'], ['+15초 연장', 'vote-extend', 'btn'], ['취소', 'vote-cancel', 'btn danger sm']]) {
        const b = document.createElement('button');
        b.className = cls;
        text(b, label);
        b.addEventListener('click', () => call(`/api/ravensnest/${path}`));
        ctl.append(b);
      }
    }
    box.append(ctl);
    tickMeta();
  }

  function tickMeta() {
    const m = $('rnMeta');
    const v = data?.vote;
    if (!m || !v) return;
    text(m, v.state === 'open' ? `${Math.max(0, Math.ceil((v.endsAt - (Date.now() + skew)) / 1000))}초 · 총 ${v.total}명` : `마감 · 총 ${v.total}명`);
  }

  function render() {
    if (!data) return;
    skew = data.now - Date.now();
    const b = data.bridge;
    const pill = $('rnPill');
    text(pill, b.label);
    pill.className = `pill${b.status === 'connected' ? ' ok' : b.status === 'stale' ? ' warn' : ''}`;
    const a = data.attempt;
    text($('rnInfo'), a ? `시도 #${a.id} · 라운드 ${a.round} · ${data.phaseLabel}${b.lastPushAt ? ` · 갱신 ${WHEN(b.lastPushAt, data.now)}` : ''}` : data.empty && b.status !== 'waiting' ? '진행 중인 시도가 없어요' : '엔진을 기다리는 중이에요');
    const t = $('rnToggle');
    t.className = `btn big${data.visible ? ' on' : ''}`;
    text(t, data.visible ? '👁 오버레이 표시 중 (누르면 숨기기)' : '🚫 오버레이 숨김 (누르면 표시)');
    const mode = data.layoutMode === 'compact' ? 'compact' : 'scene';
    text($('rnMode'), mode === 'compact' ? '화면 모드: 상단 컴팩트' : '화면 모드: 풀스크린 씬');
    $('rnSubClear').disabled = !data.subtitle;
    $('rnToasts').disabled = !data.toasts;
    $('rnClear').disabled = b.status === 'waiting';
    renderActive();
    const pr = $('rnPresets');
    pr.replaceChildren();
    for (const p of data.presets) {
      const btn = document.createElement('button');
      btn.className = 'btn';
      btn.disabled = p.disabled;
      btn.dataset.preset = p.id;
      text(btn, `${p.name} · ${p.sec}초`);
      btn.title = p.disabled ? '지금 필드에 적이 없어요' : p.options.join(' / ');
      btn.addEventListener('click', () => call('/api/ravensnest/vote-open', { preset: p.id }));
      pr.append(btn);
    }
    const last = data.last;
    $('rnLast').textContent = last
      ? `직전 추천: ${last.result.kind === 'winner' ? `${last.result.winner}번 ${last.options[last.result.winner - 1].label} — ${last.options[last.result.winner - 1].count}표 / 총 ${last.result.total}명` : last.result.kind === 'tie' ? `동률 (${last.result.tied.map((n) => `${n}번`).join('·')}) — 총 ${last.result.total}명` : '투표 없음'} (${last.question})`
      : '';
    $('rnNotices').checked = !!data.settings.notices;
    if (data.vote?.state === 'open' && clock === null) clock = setInterval(() => (data?.vote?.state === 'open' ? tickMeta() : stopClock()), 500);
    if (clock !== null && data.vote?.state !== 'open') stopClock();
  }
  const stopClock = () => { if (clock !== null) { clearInterval(clock); clock = null; } };

  $('rnToggle').addEventListener('click', () => call('/api/ravensnest/visibility', { visible: !data?.visible }));
  $('rnMode').addEventListener('click', () => call('/api/ravensnest/settings', { settings: { layoutMode: data?.layoutMode === 'compact' ? 'scene' : 'compact' } }));
  $('rnSubClear').addEventListener('click', () => call('/api/ravensnest/subtitle-clear'));
  $('rnToasts').addEventListener('click', () => call('/api/ravensnest/toasts-clear'));
  $('rnClear').addEventListener('click', () => call('/api/ravensnest/clear'));
  $('rnNotices').addEventListener('change', (e) => call('/api/ravensnest/settings', { settings: { notices: e.target.checked } }));
  $('rnStart').addEventListener('click', async () => {
    const options = [...el.querySelectorAll('#rnCustom .opts input')].map((i) => i.value.trim()).filter(Boolean);
    const j = await call('/api/ravensnest/vote-open', { question: $('rnQ').value, options, sec: Number($('rnSec').value) });
    if (j.ok) { $('rnQ').value = ''; el.querySelectorAll('#rnCustom .opts input').forEach((i) => { i.value = ''; }); }
  });

  fetch('/api/ravensnest/panel', { cache: 'no-store' }).then((r) => r.json()).then((j) => { if (j.ok) { data = j.ravensnest; render(); } }).catch(() => {});
  es = new EventSource('/api/ravensnest/events');
  es.addEventListener('state', (e) => { data = JSON.parse(e.data); render(); });

  return { unmount() { es?.close(); es = null; stopClock(); data = null; } };
}
