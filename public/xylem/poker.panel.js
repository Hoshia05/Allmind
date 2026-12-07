// 포커 panel on the Xylem page: start/stop a session, Stan's own cards and action buttons, the rules (settings + named presets) and
// the public tunnel address. Stan's cards come only from the PIN-protected /api/poker/* routes; the OBS overlay and the team page never get them.
const LABEL = { check: '체크', call: '콜', raise: '레이즈', raise2x: '레이즈 2배', raisepot: '레이즈 팟', fold: '폴드', allin: '올인' };
const SUIT = { c: '♣', d: '♦', h: '♥', s: '♠' };
const STREET = { preflop: '프리플랍', flop: '플랍', turn: '턴', river: '리버' };
const num = (n) => Number(n || 0).toLocaleString('en-US');

export function mount(el, x) {
  const { esc } = x;
  let data = null;          // { view, settings, presets, defaultName, activeName, publicUrl }
  let es = null;
  let clock = null;
  let formDirty = false;

  el.innerHTML = `
    <h1>🃏 포커 <span class="pill" id="pkState"></span></h1>
    <div class="grid2">
      <section class="card">
        <h2>세션</h2>
        <div class="row">
          <button class="btn accent" id="pkStart">시작</button>
          <button class="btn danger" id="pkStop">끝내기</button>
        </div>
        <div class="hint" id="pkWarn" style="margin-top:8px;color:var(--warn)"></div>
        <div class="copy" id="pkLinkRow" style="margin-top:8px" hidden><code id="pkLink"></code><button class="btn sm" id="pkCopy">복사</button></div>
        <div class="hint" style="margin-top:8px">채팅 팀 vs 나. 채팅은 팀 카드 페이지(링크)에서 자기 카드를 보고, 방송 채팅에 <b>!콜 !체크 !레이즈 !폴드</b>로 투표해요. 내 카드는 이 화면에만 나와요. 시작하면 아래 <b>지금 룰</b>로 해요 (프리셋은 아래에서 <b>불러오기</b>를 눌러야 적용돼요). 룰은 다음 판부터 바뀌고, 팀 카드 페이지 켜기·끄기만 바로 적용돼요.</div>
      </section>
      <section class="card">
        <h2>팀 카드 공개 주소</h2>
        <label class="field">터널 주소 (예: https://내이름.ts.net 또는 https://poker.example.com)
          <input class="in" id="pkUrl" placeholder="https://…" maxlength="200">
        </label>
        <div class="row"><button class="btn sm" id="pkUrlSave">저장</button><span class="hint" id="pkPort"></span></div>
        <div class="hint" style="margin-top:6px">Tailscale Funnel / Cloudflare Tunnel이 이 컴퓨터의 <b>공개 페이지 포트</b>(기본 8788)로 이어지게 해 주세요. 세션을 시작할 때마다 새 링크가 생기고, 끝나면 닫혀요. 대시보드(8787)는 터널에 연결하지 마세요.</div>
      </section>
    </div>
    <section class="card">
      <h2>내 판 <span class="muted small" id="pkHand"></span></h2>
      <div id="pkTable"></div>
    </section>
    <section class="card">
      <h2>룰 <span class="muted small">바꾸면 바로 저장돼요 · 다음 판부터 적용</span></h2>
      <div class="grid2">
        <label class="field">베팅 방식<select class="in" id="s_betting"><option value="fixed">고정 한도 (레이즈 한 단위)</option><option value="nolimit">노 리밋 (2배 · 팟 · 올인)</option></select></label>
        <label class="field">스트리트당 레이즈 한도 (고정)<input id="s_maxRaises" type="number" min="1" max="6"></label>
        <label class="field">시작 칩 (양쪽)<input id="s_stack" type="number" min="4"></label>
        <label class="field">스몰 블라인드<input id="s_sb" type="number" min="1"></label>
        <label class="field">빅 블라인드<input id="s_bb" type="number" min="2"></label>
        <label class="field">채팅 투표 시간 (초)<input id="s_voteSec" type="number" min="5" max="60"></label>
        <label class="field">동률·무투표일 때<select class="in" id="s_fallback"><option value="passive">체크, 안 되면 콜</option><option value="checkfold">체크, 안 되면 폴드</option></select></label>
        <label class="field">끝나는 조건<select class="in" id="s_endMode"><option value="either">먼저 닿는 쪽 (판 수 또는 한 쪽 파산)</option><option value="hands">정해진 판 수 (칩이 떨어지면 리바이)</option><option value="bust">한 쪽이 파산할 때까지 (판 수 무시)</option></select></label>
        <label class="field">판 수<input id="s_hands" type="number" min="1" max="500"></label>
        <label class="field">이긴 쪽 보상<select class="in" id="s_reward"><option value="none">없음</option><option value="tts">음성</option><option value="sound">효과음</option><option value="both">음성 + 효과음</option></select></label>
        <label class="field">보상 음성 문장<input class="in" id="s_rewardText" maxlength="100" placeholder="예: 채팅 팀 만세!"></label>
        <label class="field">보상 효과음 (사운드보드 id)<input class="in" id="s_rewardSound" maxlength="200"></label>
      </div>
      <div class="row" style="margin-top:8px">
        <label class="check"><input type="checkbox" id="s_notices"> 채팅에 진행 알림 보내기</label>
        <label class="check"><input type="checkbox" id="s_teamPage"> 팀 카드 페이지 열기 (끄면 채팅은 카드를 못 봐요)</label>
      </div>
    </section>
    <section class="card">
      <h2>프리셋</h2>
      <div class="row"><select class="in" id="pkPresetList"></select>
        <button class="btn sm" id="pkLoad">불러오기</button><button class="btn sm" id="pkDefault">기본으로</button><button class="btn sm danger" id="pkDelete">지우기</button></div>
      <div class="row" style="margin-top:8px"><input class="in" id="pkName" maxlength="20" placeholder="새 이름"><button class="btn sm" id="pkSave">지금 룰을 저장</button></div>
    </section>`;
  const $ = (id) => el.querySelector(`#${id}`);
  const FIELDS = ['betting', 'maxRaises', 'stack', 'sb', 'bb', 'voteSec', 'fallback', 'endMode', 'hands', 'reward', 'rewardText', 'rewardSound'];
  const BOOLS = ['notices', 'teamPage'];

  const card = (c) => `<span class="pk-card${c[1] === 'd' || c[1] === 'h' ? ' red' : ''}">${esc((c[0] === 'T' ? '10' : c[0]) + (SUIT[c[1]] || ''))}</span>`;
  const cardRow = (list, slots) => `<span class="pk-cards">${Array.from({ length: Math.max(slots, list.length) }, (_, i) => (list[i] ? card(list[i]) : '<span class="pk-card empty"></span>')).join('')}</span>`;

  function renderTable() {
    const v = data?.view;
    const idle = !v || v.phase === 'idle';
    $('pkState').textContent = idle ? '쉬는 중' : v.session?.over ? '끝남' : '진행 중';
    $('pkHand').textContent = !idle && v.handNo ? `${v.handNo}${v.hands ? ` / ${v.hands}` : ''}번째 판 · ${STREET[v.street] || ''}` : '';
    $('pkStart').disabled = !idle;
    $('pkStop').disabled = idle;
    $('pkWarn').textContent = v?.warning || '';
    const link = v?.teamLink;
    $('pkLinkRow').hidden = !link;
    $('pkLink').textContent = link || '';
    if (idle) { $('pkTable').innerHTML = '<p class="muted">세션을 시작하면 여기에 판이 나와요.</p>'; return; }
    const seat = (side, name) => `<div class="pk-seat${v.toAct === side ? ' turn' : ''}"><b>${name}${v.button === side && v.hasHand ? ' (딜러)' : ''}</b><span>${num(v.stacks?.[side])}${v.bets?.[side] ? ` · 베팅 ${num(v.bets[side])}` : ''}${v.rebuys?.[side] ? ` · 리바이 ${v.rebuys[side]}` : ''}</span></div>`;
    let html = `<div class="pk-label">내 카드</div>${v.me ? cardRow(v.me, 2) : cardRow([], 2)}`
      + `<div class="pk-label">보드 · 팟 ${num(v.pot)}</div>${cardRow(v.board || [], 5)}`
      + seat('team', '채팅 팀') + seat('stan', '나');
    if (v.vote) {
      const left = Math.max(0, Math.ceil(((v.vote.endsAt || 0) - Date.now()) / 1000));
      html += `<div class="pk-label">채팅 투표 ${v.vote.endsAt ? `${left}초` : ''} · ${v.vote.total || 0}명</div><div>${(v.vote.options || []).map((o) => `<span class="pill">!${esc(LABEL[o] || o)} ${v.vote.counts?.[o] || 0}</span>`).join(' ')}</div>`;
    }
    if (v.legal) {
      html += `<div class="pk-label">내 차례</div><div class="row">${v.legal.actions.map((a) => {
        const extra = a === 'call' ? ` ${num(v.legal.callAmount)}` : v.legal.raiseTo?.[a] ? ` → ${num(v.legal.raiseTo[a])}` : '';
        return `<button class="btn ${a === 'fold' ? 'danger' : 'accent'}" data-act="${esc(a)}">${esc(LABEL[a] || a)}${extra}</button>`;
      }).join('')}</div>`;
    }
    if (v.result) {
      const who = v.result.split ? '무승부' : v.result.winners[0] === 'stan' ? '내가 이겼어요' : '채팅 팀이 이겼어요';
      if (v.holes?.team) html += `<div class="pk-label">채팅 팀 카드</div>${cardRow(v.holes.team, 2)}`;
      html += `<p class="pk-result">${who} · 팟 ${num(v.result.pot)}${v.result.desc ? ` (${esc(v.result.desc.team)} vs ${esc(v.result.desc.stan)})` : ''}</p>`;
    } else if (v.last?.label) html += `<p class="muted small">${esc(v.last.label)}</p>`;
    if (v.session?.over) html += `<p class="pk-result">세션 끝${v.session.reason === 'error' ? ' (오류로 멈췄어요)' : ''} — ${v.session.winner === 'stan' ? '내가 이겼어요' : v.session.winner === 'team' ? '채팅 팀이 이겼어요' : '무승부'}</p>`;
    $('pkTable').innerHTML = html;
  }
  function fillForm() {
    const s = data?.settings;
    if (!s) return;
    for (const k of FIELDS) $(`s_${k}`).value = s[k];
    for (const k of BOOLS) $(`s_${k}`).checked = !!s[k];
    $('pkUrl').value = data.publicUrl || '';
    const names = Object.keys(data.presets || {});
    const opts = names.map((n) => `<option value="${esc(n)}"${n === data.activeName ? ' selected' : ''}>${esc(n)}${n === data.defaultName ? ' (기본)' : ''}</option>`).join('');
    $('pkPresetList').innerHTML = opts;
    formDirty = false;
  }
  function apply(r) {
    if (!r?.ok || !r.poker) return false;
    data = r.poker;
    renderTable();
    return true;
  }
  async function act(path, body, form) {
    const r = await x.post(path, body);
    if (apply(r) && form) fillForm();
    return r;
  }
  async function load() {
    try { const r = await (await fetch('/api/poker/stan', { cache: 'no-store' })).json(); if (apply(r)) fillForm(); } catch {}
  }

  $('pkStart').onclick = () => act('/api/poker/start', {}, true);
  $('pkStop').onclick = () => { if (confirm('포커 세션을 끝낼까요? 팀 카드 링크도 닫혀요.')) act('/api/poker/stop', {}); };
  $('pkCopy').onclick = () => x.copy($('pkLink').textContent);
  $('pkUrlSave').onclick = () => act('/api/poker/public-url', { url: $('pkUrl').value }, true).then((r) => { if (r.ok) x.toast('저장했어요'); });
  $('pkLoad').onclick = () => act('/api/poker/preset-load', { name: $('pkPresetList').value }, true);
  $('pkDefault').onclick = () => act('/api/poker/preset-default', { name: $('pkPresetList').value }, true);
  $('pkDelete').onclick = () => { if (confirm(`프리셋 "${$('pkPresetList').value}"을(를) 지울까요?`)) act('/api/poker/preset-delete', { name: $('pkPresetList').value }, true); };
  $('pkSave').onclick = () => act('/api/poker/preset-save', { name: $('pkName').value || data?.activeName || '' }, true).then((r) => { if (r.ok) { $('pkName').value = ''; x.toast('저장했어요'); } });
  $('pkTable').onclick = (ev) => { const b = ev.target.closest('button[data-act]'); if (b) act('/api/poker/act', { action: b.dataset.act }); };
  el.addEventListener('change', (ev) => {
    if (!ev.target.id?.startsWith('s_')) return;
    const settings = {};
    for (const k of FIELDS) settings[k] = $(`s_${k}`).value;
    for (const k of BOOLS) settings[k] = $(`s_${k}`).checked;
    act('/api/poker/settings', { settings }, true);
  });

  // Stan's own live feed (his cards; PIN-protected route). The countdown redraws once a second while a vote is open.
  es = new EventSource('/api/poker/stan-events');
  es.addEventListener('state', (e) => {
    try { if (data) { data.view = JSON.parse(e.data); renderTable(); syncClock(); } } catch {}
  });
  function syncClock() {
    const need = !!data?.view?.vote?.endsAt;
    if (need && clock === null) clock = setInterval(() => { if (data?.view?.vote) renderTable(); }, 1000);
    else if (!need && clock !== null) { clearInterval(clock); clock = null; }
  }
  const style = document.createElement('style');
  style.textContent = `.pk-cards{display:inline-flex;gap:6px}.pk-card{display:inline-flex;align-items:center;justify-content:center;width:44px;height:62px;border-radius:7px;background:#fff;color:#1b1f2a;font-weight:800;font-size:20px;box-shadow:0 2px 5px rgba(0,0,0,.4)}
    .pk-card.red{color:#d23a3a}.pk-card.empty{background:transparent;border:2px dashed var(--line);box-shadow:none}.pk-label{font-size:12.5px;color:var(--muted);margin:10px 0 4px}
    .pk-seat{display:flex;justify-content:space-between;padding:6px 10px;margin-top:6px;border-radius:9px;background:var(--panel-2)}.pk-seat.turn{outline:2px solid var(--accent)}.pk-result{font-weight:800;margin-top:8px}`;
  el.append(style);
  $('pkPort').textContent = '공개 페이지 포트: 기본 8788';
  load();

  return () => { es?.close(); if (clock !== null) clearInterval(clock); };
}
