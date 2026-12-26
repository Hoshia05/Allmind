// 포커 panel on the Xylem page — Classic Vegas Felt theme.
// Start/stop a session, Stan's own cards and action buttons, the rules (settings + named presets + soundboard picker) and
// the public tunnel address. Stan's cards come only from the PIN-protected /api/poker/* routes; the OBS overlay and the team page never get them.
import { FELTS, feltId, feltVars } from './poker-felt.js';
import { qrSvg } from './poker-qr.js';
import { verifyFairness, fairnessPreimage } from './poker-fairness.js';

const SAMPLE = [['deal', 0], ['call', 600], ['raise', 1100], ['flip', 1700], ['tick', 2400], ['tickLast', 3400], ['showdown', 4000], ['winChat', 5200]];
const LABEL = { check: '체크', call: '콜', raise: '레이즈', raise2x: '레이즈 2배', raisepot: '레이즈 팟', fold: '폴드', allin: '올인' };
const SUIT = { c: '♣', d: '♦', h: '♥', s: '♠' };
const STREET = { preflop: '프리플랍', flop: '플롭', turn: '턴', river: '리버' };
const num = (n) => Number(n || 0).toLocaleString('en-US');
const rankOf = (c) => (c[0] === 'T' ? '10' : c[0]);
const isRed = (c) => c[1] === 'd' || c[1] === 'h';

const CSS = `
  .pk-panel {
    container-type: inline-size; min-width: 0; overflow-wrap: anywhere;
    --gold: #e8c46a; --gold-bright: #f7df96; --gold-dark: #9c7426;
    --leather-bg: linear-gradient(180deg, #251b15 0%, #16100c 100%);
    --text-main: #f8f5ec; --text-sub: #d7cfb8; --text-muted: #a69c82;
    --suit-red: #c8323a; --suit-black: #171a21;
    --font-ui: 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', -apple-system, BlinkMacSystemFont, sans-serif;
    --font-num: 'Georgia', 'Times New Roman', serif;
    font-family: var(--font-ui); color: var(--text-main); word-break: keep-all;
    border-radius: 16px; padding: 16px;
    background-color: var(--felt-dark);
    background-image:
      radial-gradient(ellipse at 50% 42%, rgba(var(--felt-light-rgb), 0.45) 0%, rgba(var(--felt-mid-rgb), 0.35) 55%, rgba(var(--felt-dark-rgb), 0.85) 100%),
      radial-gradient(circle at 50% 45%, var(--felt-light) 0%, var(--felt-mid) 52%, var(--felt-dark) 100%);
    border: 1.5px solid var(--gold-dark);
  }
  .pk-title-row { display: flex; align-items: center; gap: 10px; margin-bottom: 14px; }
  .pk-title-row h1 { margin: 0; font-size: 20px; font-weight: 900; color: #fff; text-shadow: 0 2px 4px rgba(0,0,0,0.55); }
  .pk-status-pill {
    display: inline-flex; align-items: center; gap: 5px; padding: 3px 10px; border-radius: 999px;
    background: rgba(15, 11, 8, 0.65); border: 1px solid rgba(232, 196, 106, 0.35); color: var(--text-sub); font-size: 12px; font-weight: 800;
  }
  .pk-status-pill.live { background: rgba(15, 45, 27, 0.95); border-color: #48c982; color: #b7ffda; }
  .pk-grid { display: grid; grid-template-columns: 1fr; gap: 14px; align-items: start; }
  .pk-col { min-width: 0; display: flex; flex-direction: column; gap: 14px; }
  @container (min-width: 720px) { .pk-grid { grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr); gap: 16px; } }

  .pk-sec {
    border-radius: 14px; padding: 15px 15px 16px;
    background: linear-gradient(180deg, rgba(var(--felt-mid-rgb), 0.62) 0%, rgba(var(--felt-dark-rgb), 0.94) 100%);
    border: 1.5px solid var(--gold-dark);
    box-shadow: 0 8px 20px rgba(0,0,0,0.45), inset 0 1px 0 rgba(232, 196, 106, 0.22);
    display: flex; flex-direction: column; gap: 11px;
  }
  .pk-sec.leather { background: var(--leather-bg); }
  .pk-sec-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding-bottom: 8px; border-bottom: 1px solid rgba(232, 196, 106, 0.22); }
  .pk-sec-head h2 { margin: 0; font-size: 15px; font-weight: 900; color: var(--gold-bright); letter-spacing: 0.2px; }
  .pk-sec-head small { font-size: 12px; color: var(--text-main); font-weight: 600; }

  .pk-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .pk-in-row { display: flex; align-items: center; gap: 8px; }
  .pk-in-row .pk-in { flex: 1; min-width: 0; }
  .pk-help { font-size: 14px; line-height: 1.5; color: var(--text-sub); }
  .pk-help b { color: var(--gold-bright); }
  .pk-warn { font-size: 12px; font-weight: 700; color: #ffc2ad; }
  .pk-warn:empty { display: none; }

  .pk-in, .pk-sel {
    width: 100%; padding: 8px 11px; border-radius: 8px; background: #120e0b;
    border: 1px solid #f7df96; color: #f7f4ec; font-family: var(--font-ui); font-size: 1rem; font-weight: 600; outline: none;
  }
  .pk-in.mono { font-family: 'Consolas', monospace; font-size: 1rem; }
  .pk-in.num { font-family: var(--font-num); font-variant-numeric: tabular-nums; }
  .pk-rules { display: grid; grid-template-columns: 1fr; gap: 10px; }
  @container (min-width: 720px) { .pk-rules { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; align-items: end; } .pk-span2 { grid-column: span 2; } }
  .pk-field { display: flex; flex-direction: column; gap: 5px; font-size: 14px; font-weight: 700; color: var(--gold-bright); }
  .pk-check { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--text-main); cursor: pointer; }
  .pk-check input { width: 16px; height: 16px; accent-color: var(--gold); }

  /* Casino Buttons */
  .pk-btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 9px 14px; border-radius: 9px;
    font-family: var(--font-ui); font-weight: 800; font-size: 1rem; cursor: pointer;
    border: 1.5px solid rgba(255, 255, 255, 0.22);
    box-shadow: 0 3px 0 rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.28);
    color: #fff; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.55);
  }
  .pk-btn:disabled { opacity: 0.42; cursor: default; box-shadow: none; }
  .pk-btn.sm { padding: 6px 10px; font-size: 1rem; border-radius: 7px; }
  .pk-btn.call { background: linear-gradient(180deg, #1b7b4a 0%, #0f5230 100%); border-color: #7be0a8; }
  .pk-btn.fold { background: linear-gradient(180deg, #c8323a 0%, #8c1b22 100%); border-color: #ffc2c5; }
  .pk-btn.raise { background: linear-gradient(180deg, #efd07e 0%, #b98829 100%); border-color: #fff0bd; color: #211504; text-shadow: 0 1px 0 rgba(255, 255, 255, 0.45); }
  .pk-btn.leather { background: linear-gradient(180deg, #32261d 0%, #1d1510 100%); border-color: var(--gold); color: var(--gold-bright); }

  /* Live Hand */
  .pk-label { font-size: 14px; font-weight: 700; color: var(--gold-bright); margin: 8px 0 5px; }
  .pk-label:first-child { margin-top: 0; }
  .pk-cards { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
  .pk-card {
    position: relative; display: inline-flex; flex-direction: column; justify-content: space-between;
    width: 48px; height: 68px; border-radius: 6px; padding: 3px 5px;
    background: linear-gradient(165deg, #ffffff 0%, #f5f1e6 100%); color: var(--suit-black);
    border: 1px solid #d5ccb8; box-shadow: 0 4px 10px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.9);
    user-select: none; flex-shrink: 0;
  }
  .pk-card.md { width: 58px; height: 82px; border-radius: 7px; padding: 4px 6px; }
  .pk-card.red { color: var(--suit-red); }
  .pk-card .corner { display: flex; flex-direction: column; align-items: center; line-height: 0.92; align-self: flex-start; font-family: var(--font-num); font-weight: 700; }
  .pk-card .corner .rank { font-size: 14px; }
  .pk-card .corner .suit-sm { font-size: 11px; margin-top: 1px; }
  .pk-card .pip-center { position: absolute; top: 54%; left: 53%; transform: translate(-50%, -50%); font-size: 24px; line-height: 1; font-family: var(--font-num); opacity: 0.95; }
  .pk-card.md .corner .rank { font-size: 17px; }
  .pk-card.md .corner .suit-sm { font-size: 12px; }
  .pk-card.md .pip-center { font-size: 30px; }
  .pk-card.empty { background: rgba(var(--felt-dark-rgb), 0.6); border: 1.5px dashed rgba(232, 196, 106, 0.35); box-shadow: inset 0 2px 8px rgba(0,0,0,0.45); }
  .pk-card.win-glow { border: 2px solid var(--gold-bright); box-shadow: 0 0 0 2px rgba(232, 196, 106, 0.85), 0 0 14px 3px rgba(232, 196, 106, 0.7); transform: translateY(-2px); }
  .pk-card.dimmed { filter: grayscale(0.7) brightness(0.66); }

  .pk-plates { display: flex; flex-direction: column; gap: 7px; margin-top: 8px; }
  .pk-seat {
    display: flex; align-items: center; justify-content: space-between; padding: 9px 12px; border-radius: 10px;
    background: var(--leather-bg); border: 1.5px solid var(--gold-dark); box-shadow: 0 4px 12px rgba(0,0,0,0.55);
  }
  .pk-seat.turn { border-color: var(--gold-bright); box-shadow: 0 0 0 1px var(--gold), 0 0 14px rgba(232,196,106,0.38); }
  .pk-seat-l { display: flex; align-items: center; gap: 7px; font-size: 14px; font-weight: 800; }
  .pk-seat-r { font-size: 14px; font-weight: 700; color: var(--gold-bright); font-family: var(--font-num); font-variant-numeric: tabular-nums; }
  .pk-seat-r .bet { font-family: var(--font-ui); font-size: 12px; color: var(--text-sub); font-weight: 600; }
  .pk-d {
    display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 50%;
    background: radial-gradient(circle at 35% 30%, #fff 0%, #e7e1d1 70%, #c8bfa8 100%);
    color: #1c1610; font-family: var(--font-num); font-weight: 800; font-size: 11px; border: 1.5px solid var(--gold-dark);
  }
  .pk-badge {
    display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px;
    background: rgba(40, 29, 10, 0.95); border: 1px solid var(--gold-dark); color: var(--gold-bright); font-size: 14px; font-weight: 700;
  }
  .pk-badge.rebuy { background: rgba(200, 50, 58, 0.25); border-color: #d95b62; color: #ffd5d8; }
  .pk-act-bar { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 110px), 1fr)); gap: 8px; margin-top: 8px; }
  .pk-act-bar .pk-btn { width: 100%; padding: 10px 6px; }
  .pk-vote-pills { display: flex; flex-wrap: wrap; gap: 6px; }
  .pk-vpill {
    padding: 4px 10px; border-radius: 999px; background: rgba(0,0,0,0.35); border: 1px solid rgba(232,196,106,0.28);
    font-size: 12px; font-weight: 700; color: var(--text-sub);
  }
  .pk-vpill.lead { border-color: var(--gold); color: var(--gold-bright); background: rgba(232,196,106,0.14); }
  .pk-vol { display: flex; align-items: center; gap: 10px; }
  .pk-vol input { flex: 1; min-width: 0; accent-color: var(--gold); }
  .pk-vol output { width: 42px; text-align: right; color: var(--text-main); font-family: var(--font-num); }
  .pk-result { font-weight: 800; margin-top: 8px; color: var(--gold-bright); font-size: 14px; }
  .pk-qr-box {
    display: flex; align-items: center; gap: 12px; padding: 10px; border-radius: 10px;
    background: rgba(0, 0, 0, 0.35); border: 1px solid rgba(232, 196, 106, 0.32);
  }
  .pk-qr-box[hidden] { display: none; }
  .pk-qr-svg { width: 160px; height: 160px; border-radius: 6px; border: 2px solid var(--gold); background: #ffffff; overflow: hidden; flex-shrink: 0; }
  .pk-qr-svg svg { width: 100%; height: 100%; display: block; }
  .pk-fairness {
    margin-top: 10px; padding: 9px 11px; border-radius: 10px;
    background: rgba(0, 0, 0, 0.32); border: 1px solid rgba(232, 196, 106, 0.25);
    display: flex; flex-direction: column; gap: 8px;
  }
  .pk-fairness-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
  .pk-fairness-hash { font-family: 'Consolas', monospace; font-size: 12px; color: var(--gold-bright); word-break: break-all; }
  .pk-fairness-list { display: flex; flex-direction: column; gap: 6px; }
  .pk-fairness-item {
    padding: 7px 9px; border-radius: 8px; background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(232, 196, 106, 0.18); display: flex; flex-direction: column; gap: 5px; font-size: 12px;
  }
  .pk-fairness-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
  .pk-fairness-ok { color: #7ef2ad; font-weight: 700; }
  .pk-fairness-fail { color: #ff9c9c; font-weight: 700; }
`;

export function mount(el, x) {
  const { esc } = x;
  let data = null; // { view, settings, presets, defaultName, activeName, publicUrl, sounds }
  let es = null;
  let clock = null;

  el.innerHTML = `<div class="pk-panel">
    <div class="pk-title-row"><h1>🃏 포커</h1><span class="pk-status-pill" id="pkState">쉬는 중</span></div>
    <div class="pk-grid">
      <div class="pk-col">
        <section class="pk-sec">
          <div class="pk-sec-head"><h2>세션</h2></div>
          <div class="pk-row">
            <button class="pk-btn call sm" id="pkStart">시작</button>
            <button class="pk-btn fold sm" id="pkStop">끝내기</button>
          </div>
          <div class="pk-warn" id="pkWarn"></div>
          <div class="pk-in-row" id="pkLinkRow" hidden>
            <input class="pk-in mono" id="pkLink" type="text" readonly>
            <button class="pk-btn leather sm" id="pkCopy" style="flex-shrink:0">복사</button>
            <button class="pk-btn leather sm" id="pkOverlayQr" style="flex-shrink:0">오버레이 QR 켜짐</button>
            <button class="pk-btn leather sm" id="pkPanelQrBtn" style="flex-shrink:0">QR 보기</button>
          </div>
          <div class="pk-qr-box" id="pkPanelQrBox" hidden>
            <div class="pk-qr-svg" id="pkPanelQrSvg"></div>
            <p class="pk-help">시청자 폰으로 스캔하면 팀 카드 페이지가 열려요</p>
          </div>
          <details class="pk-intro"><summary>세션 안내</summary><p class="pk-help">채팅 팀 vs 나. 채팅은 팀 카드 페이지(링크)에서 자기 카드를 보고, 방송 채팅에 <b>!콜 !체크 !레이즈 !폴드</b>로 투표해요. 내 카드는 이 화면에만 나와요. 시작하면 아래 <b>지금 룰</b>로 해요 (프리셋은 아래에서 <b>불러오기</b>를 눌러야 적용돼요). 룰은 다음 판부터 바뀌고, 팀 카드 페이지 켜기·끄기만 바로 적용돼요.</p></details>
        </section>

        <section class="pk-sec">
          <div class="pk-sec-head"><h2>팀 카드 공개 주소</h2></div>
          <label class="pk-field">터널 주소 (예: https://내이름.ts.net 또는 https://poker.example.com)
            <input class="pk-in mono" id="pkUrl" placeholder="https://…" maxlength="200">
          </label>
          <div class="pk-row"><button class="pk-btn leather sm" id="pkUrlSave">저장</button><span class="pk-help" id="pkPort"></span></div>
          <p class="pk-help">Tailscale Funnel / Cloudflare Tunnel이 이 컴퓨터의 <b>공개 페이지 포트</b>(기본 8788)로 이어지게 해 주세요. 세션을 시작할 때마다 새 링크가 생기고, 끝나면 닫혀요. 대시보드(8787)는 터널에 연결하지 마세요.</p>
        </section>

        <section class="pk-sec leather">
          <div class="pk-sec-head"><h2>내 판</h2><small id="pkHand"></small></div>
          <div id="pkTable"></div>
        </section>
      </div>

      <div class="pk-col">
        <section class="pk-sec">
          <div class="pk-sec-head"><h2>룰</h2><small>바꾸면 바로 저장돼요 · 다음 판부터 적용</small></div>
          <div class="pk-rules">
            <label class="pk-field pk-span2">베팅 방식<select class="pk-sel" id="s_betting"><option value="fixed">고정 한도 (레이즈 한 단위)</option><option value="nolimit">노 리밋 (2배 · 팟 · 올인)</option></select></label>
            <label class="pk-field">스트리트당 레이즈 한도 (고정)<input class="pk-in num" id="s_maxRaises" type="number" min="1" max="6"></label>
            <label class="pk-field">시작 칩 (양쪽)<input class="pk-in num" id="s_stack" type="number" min="4"></label>
            <label class="pk-field">스몰 블라인드<input class="pk-in num" id="s_sb" type="number" min="1"></label>
            <label class="pk-field">빅 블라인드<input class="pk-in num" id="s_bb" type="number" min="2"></label>
            <label class="pk-field">채팅 투표 시간 (초)<input class="pk-in num" id="s_voteSec" type="number" min="5" max="60"></label>
            <label class="pk-field">판 수<input class="pk-in num" id="s_hands" type="number" min="1" max="500"></label>
            <label class="pk-field pk-span2">동률·무투표일 때<select class="pk-sel" id="s_fallback"><option value="passive">체크, 안 되면 콜</option><option value="checkfold">체크, 안 되면 폴드</option></select></label>
            <label class="pk-field pk-span2">끝나는 조건<select class="pk-sel" id="s_endMode"><option value="either">먼저 닿는 쪽 (판 수 또는 한 쪽 파산)</option><option value="hands">정해진 판 수 (칩이 떨어지면 리바이)</option><option value="bust">한 쪽이 파산할 때까지 (판 수 무시)</option></select></label>
            <label class="pk-field pk-span2">이긴 쪽 보상<select class="pk-sel" id="s_reward"><option value="none">없음</option><option value="tts">음성</option><option value="sound">효과음</option><option value="both">음성 + 효과음</option></select></label>
            <label class="pk-field pk-span2">보상 음성 문장<input class="pk-in" id="s_rewardText" maxlength="100" placeholder="예: 채팅 팀 만세!"></label>
            <label class="pk-field pk-span2">보상 효과음 (사운드보드)<select class="pk-sel" id="s_rewardSound"><option value="">없음</option></select></label>
            <label class="pk-check pk-span2"><input type="checkbox" id="s_notices"><span>채팅에 진행 알림 보내기</span></label>
            <label class="pk-check pk-span2"><input type="checkbox" id="s_teamPage"><span>팀 카드 페이지 열기 (끄면 채팅은 카드를 못 봐요)</span></label>
            <label class="pk-check pk-span2"><input type="checkbox" id="s_friendTest"><span>친구 테스트 모드 (팀 카드 페이지에 투표 버튼이 생겨요. 방송 없이 친구 한 명과 테스트할 때만 켜요)</span></label>
          </div>
        </section>

        <section class="pk-sec">
          <div class="pk-sec-head"><h2>소리 · 테이블 색</h2><small>바로 적용돼요</small></div>
          <label class="pk-check"><input type="checkbox" id="s_soundOn"><span>소리 켜기 (방송 오버레이)</span></label>
          <label class="pk-field">볼륨<span class="pk-vol"><input type="range" id="s_volume" min="0" max="100" step="5"><output id="pkVolume"></output></span></label>
          <div class="pk-row"><button class="pk-btn leather sm" id="pkPreview">🔊 미리듣기</button><span class="pk-help">이 기기에서만 들려요</span></div>
          <label class="pk-field">테이블 색<select class="pk-sel" id="s_felt">${Object.entries(FELTS).map(([id, f]) => `<option value="${id}">${f.label}</option>`).join('')}</select></label>
          <label class="pk-check"><input type="checkbox" id="s_showQr"><span>오버레이에 참가 QR 코드 표시</span></label>
        </section>

        <section class="pk-sec">
          <div class="pk-sec-head"><h2>프리셋</h2></div>
          <div class="pk-row">
            <select class="pk-sel" id="pkPresetList" style="flex:1;min-width:80px"></select>
            <button class="pk-btn leather sm" id="pkLoad">불러오기</button>
            <button class="pk-btn leather sm" id="pkDefault">기본으로</button>
            <button class="pk-btn fold sm" id="pkDelete">지우기</button>
          </div>
          <div class="pk-in-row">
            <input class="pk-in" id="pkName" maxlength="20" placeholder="새 이름">
            <button class="pk-btn raise sm" id="pkSave" style="flex-shrink:0">지금 룰을 저장</button>
          </div>
        </section>
      </div>
    </div>
  </div>`;

  // Put the current hand before the infrequently used tunnel setup.
  const primary = el.querySelector('.pk-col');
  const sections = primary.querySelectorAll(':scope > section');
  primary.insertBefore(sections[2], sections[1]);

  const $ = (id) => el.querySelector(`#${id}`);
  const FIELDS = ['betting', 'maxRaises', 'stack', 'sb', 'bb', 'voteSec', 'fallback', 'endMode', 'hands', 'reward', 'rewardText', 'rewardSound', 'felt'];

  const root = el.querySelector('.pk-panel');
  function paint(id) {
    for (const [k, v] of Object.entries(feltVars(id))) root.style.setProperty(k, v);
    root.dataset.felt = feltId(id);
  }
  paint();

  // 미리듣기: the module is loaded up front so the first sound starts inside the tap (iPad Safari keeps audio locked otherwise)
  let synth = null;
  let gone = false;
  let run = 0; // a newer tap, sound off or leaving the panel makes an older preview stale
  const preview = new Set();
  import('./poker-sounds.js').then((m) => { if (!gone) synth = m.createPokerSynth(); }).catch((e) => console.error('[poker] sounds', e));
  function stopPreview() {
    run++;
    for (const id of preview) clearTimeout(id);
    preview.clear();
    synth?.stopAll();
  }
  const BOOLS = ['notices', 'teamPage', 'friendTest', 'showQr'];
  let panelQrOpen = false;
  let fairnessOpen = false;
  const verified = new Map();

  function cardCls(c, v) {
    const r = v?.result;
    if (!r?.reveal || !r?.winCards) return '';
    return r.winCards.includes(c) ? 'win-glow' : 'dimmed';
  }
  const card = (c, sizeCls, v) => {
    const u = SUIT[c[1]] || '';
    const extra = cardCls(c, v);
    return `<div class="pk-card${sizeCls ? ` ${sizeCls}` : ''}${isRed(c) ? ' red' : ''}${extra ? ` ${extra}` : ''}">`
      + `<span class="corner"><span class="rank">${esc(rankOf(c))}</span><span class="suit-sm">${u}</span></span>`
      + `<span class="pip-center">${u}</span></div>`;
  };
  const cardRow = (list, slots, sizeCls, v) => `<div class="pk-cards">${Array.from({ length: Math.max(slots, list.length) }, (_, i) => (list[i] ? card(list[i], sizeCls, v) : `<div class="pk-card${sizeCls ? ` ${sizeCls}` : ''} empty"></div>`)).join('')}</div>`;
  const actBtnCls = (a) => (a === 'fold' ? 'fold' : (a === 'raise' || a === 'raise2x' || a === 'raisepot' || a === 'allin') ? 'raise' : 'call');

  let skew = 0; // server clock minus this device's
  const voteLeft = (v) => `${Math.max(0, Math.ceil(((v.vote.endsAt || 0) - (Date.now() + skew)) / 1000))}초`;
  const syncSkew = (view) => { if (view?.now) skew = view.now - Date.now(); };

  function renderTable() {
    const v = data?.view;
    const idle = !v || v.phase === 'idle';
    const stateEl = $('pkState');
    stateEl.textContent = idle ? '쉬는 중' : v.session?.over ? '끝남' : '진행 중';
    stateEl.classList.toggle('live', !idle && !v.session?.over);
    $('pkHand').textContent = !idle && v.handNo ? `${v.handNo}${v.hands ? ` / ${v.hands}` : ''}번째 판 · ${v.result?.reveal ? '쇼다운' : (STREET[v.street] || '')}` : '';
    $('pkStart').disabled = !idle;
    $('pkStop').disabled = idle;
    $('pkWarn').textContent = v?.warning || '';
    const link = v?.teamLink;
    $('pkLinkRow').hidden = !link;
    $('pkLink').value = link || '';
    const qrOn = data?.settings?.showQr ?? v?.showQr ?? true;
    $('pkOverlayQr').textContent = qrOn ? '오버레이 QR 켜짐' : '오버레이 QR 꺼짐';
    $('pkPanelQrBtn').textContent = panelQrOpen ? 'QR 숨기기' : 'QR 보기';
    if (link && panelQrOpen) {
      try { $('pkPanelQrSvg').innerHTML = qrSvg(link); }
      catch { $('pkPanelQrSvg').innerHTML = '<p class="pk-help">주소가 길어서 QR을 만들 수 없어요. 위 링크를 복사해 주세요</p>'; }
      $('pkPanelQrBox').hidden = false;
    } else {
      $('pkPanelQrBox').hidden = true;
      $('pkPanelQrSvg').innerHTML = '';
    }
    if (idle) { $('pkTable').innerHTML = '<p class="pk-help">세션을 시작하면 여기에 판이 나와요.</p>'; return; }

    const seat = (side, name) => {
      const turn = v.toAct === side;
      const badges = [
        v.button === side && v.hasHand ? '<span class="pk-d" title="딜러">D</span>' : '',
        side === 'stan' && turn ? '<span class="pk-badge">내 차례</span>' : '',
        v.rebuys?.[side] ? `<span class="pk-badge rebuy">리바이 ${v.rebuys[side]}</span>` : '',
      ].join('');
      return `<div class="pk-seat${turn ? ' turn' : ''}"><div class="pk-seat-l"><span>${name}</span>${badges}</div>`
        + `<div class="pk-seat-r">${num(v.stacks?.[side])}${v.bets?.[side] ? ` <span class="bet">· 베팅 ${num(v.bets[side])}</span>` : ''}</div></div>`;
    };

    let html = '';
    if (v.legal) {
      html += `<div class="pk-label">내 차례</div><div class="pk-act-bar">${v.legal.actions.map((a) => {
        const extra = a === 'call' ? ` ${num(v.legal.callAmount)}` : v.legal.raiseTo?.[a] ? ` → ${num(v.legal.raiseTo[a])}` : '';
        return `<button class="pk-btn ${actBtnCls(a)}" data-act="${esc(a)}" data-no="${Number(v.actionNo)}">${esc(LABEL[a] || a)}${extra}</button>`;
      }).join('')}</div>`;
    }
    html += `<div class="pk-label">내 카드</div>${v.me ? cardRow(v.me, 2, 'md', v) : cardRow([], 2, 'md', v)}`
      + `<div class="pk-label">보드 · 팟 ${num(v.pot)}</div>${cardRow(v.board || [], 5, '', v)}`
      + `<div class="pk-plates">${seat('team', '채팅 팀')}${seat('stan', '나')}</div>`;

    if (v.vote) {
      const top = Math.max(0, ...Object.values(v.vote.counts || {}));
      html += `<div class="pk-label">채팅 투표 ${v.vote.endsAt ? `<span id="pkVoteLeft">${voteLeft(v)}</span>` : ''} · ${v.vote.total || 0}명</div><div class="pk-vote-pills">${(v.vote.options || []).map((o) => {
        const n = v.vote.counts?.[o] || 0;
        return `<span class="pk-vpill${top > 0 && n === top ? ' lead' : ''}">!${esc(LABEL[o] || o)} ${n}</span>`;
      }).join('')}</div>`;
    }
    if (v.result) {
      const who = v.result.split ? '무승부' : v.result.winners[0] === 'stan' ? '내가 이겼어요' : '채팅 팀이 이겼어요';
      if (v.holes?.team) html += `<div class="pk-label">채팅 팀 카드</div>${cardRow(v.holes.team, 2, '', v)}`;
      html += `<p class="pk-result">${who} · 팟 ${num(v.result.pot)}${v.result.desc ? ` (${esc(v.result.desc.team)} vs ${esc(v.result.desc.stan)})` : ''}</p>`;
    } else if (v.last?.label) html += `<p class="pk-help" style="margin-top:6px">${esc(v.last.label)}</p>`;
    if (v.session?.over) html += `<p class="pk-result">세션 끝${v.session.reason === 'error' ? ' (오류로 멈췄어요)' : ''} — ${v.session.winner === 'stan' ? '내가 이겼어요' : v.session.winner === 'team' ? '채팅 팀이 이겼어요' : '무승부'}</p>`;
    const focusedAction = $('pkTable').contains(document.activeElement) ? document.activeElement?.dataset?.act : null;
    if (v.fairness || v.fairnessLog?.length) {
      const cur = v.fairness || v.fairnessLog[0];
      const entries = v.fairnessLog?.length ? v.fairnessLog : [cur];
      const revealedCount = entries.filter((e) => e.reveal).length;
      html += `<div class="pk-fairness"><div class="pk-fairness-head"><span class="pk-help">덱 해시: <span class="pk-fairness-hash">${esc(cur.short)}</span></span>`
        + `<button class="pk-btn leather sm" id="pkFairnessToggle">${fairnessOpen ? '접기' : '공정성 검증'}</button></div>`;
      if (fairnessOpen) {
        html += `<div class="pk-fairness-list">`;
        if (revealedCount >= 2) {
          html += `<div class="pk-row"><button class="pk-btn leather sm" data-fverify-all="1">전체 검증</button></div>`;
        }
        for (const e of entries) {
          const stText = e.reveal ? '검증 가능' : e.outcome === 'fold' ? '폴드 비공개' : '진행 중';
          const res = verified.get(e.commit);
          html += `<div class="pk-fairness-item"><div class="pk-fairness-row"><strong>#${e.handNo} · ${esc(e.short)}</strong><span>${stText}</span></div>`;
          if (e.reveal) {
            html += `<div class="pk-row"><button class="pk-btn leather sm" data-fverify="${esc(e.commit)}">해시 검증</button>`
              + `<button class="pk-btn leather sm" data-fcopy="${esc(e.commit)}">원문 복사</button></div>`;
          }
          if (res) {
            html += res.ok
              ? `<div class="pk-fairness-ok">✓ 일치 확인 — 52장 덱과 해시가 정확히 같아요</div>`
              : `<div class="pk-fairness-fail">✕ 불일치 (${esc(res.reason || '')})</div>`;
          }
          html += `</div>`;
        }
        html += `</div>`;
      }
      html += `</div>`;
    }
    $('pkTable').innerHTML = html;
    if (focusedAction) [...$('pkTable').querySelectorAll('button[data-act]')].find(b => b.dataset.act === focusedAction)?.focus({preventScroll:true});
  }

  function fillSounds(selected) {
    const list = data?.sounds || [];
    const opts = ['<option value="">없음</option>', ...list.map((s) => `<option value="${esc(s.id)}">${esc(s.title || s.id)}</option>`)];
    if (selected && !list.some((s) => s.id === selected)) {
      opts.push(`<option value="${esc(selected)}">${esc(selected)} (없음)</option>`);
    }
    $('s_rewardSound').innerHTML = opts.join('');
  }

  function fillForm() {
    const s = data?.settings;
    if (!s) return;
    fillSounds(s.rewardSound);
    for (const k of FIELDS) $(`s_${k}`).value = s[k];
    for (const k of BOOLS) $(`s_${k}`).checked = !!s[k];
    $('s_soundOn').checked = !!s.sound?.on;
    $('s_volume').value = s.sound?.volume ?? 0;
    $('pkVolume').textContent = `${$('s_volume').value}%`;
    $('pkUrl').value = data.publicUrl || '';
    const names = Object.keys(data.presets || {});
    $('pkPresetList').innerHTML = names.map((n) => `<option value="${esc(n)}"${n === data.activeName ? ' selected' : ''}>${esc(n)}${n === data.defaultName ? ' (기본)' : ''}</option>`).join('');
    $('pkOverlayQr').textContent = s.showQr ? '오버레이 QR 켜짐' : '오버레이 QR 꺼짐';
  }

  const submitted = new Map();
  function resetActions(view) {
    const prev = data?.view;
    if (!prev || !view) { submitted.clear(); return; }
    const sessionChanged = prev.phase === 'idle'
      || view.phase === 'idle'
      || (prev.fairness?.commit && view.fairness?.commit && prev.fairness.commit !== view.fairness.commit)
      || (prev.session?.over && !view.session?.over)
      || (Number.isFinite(view.actionNo) && Number.isFinite(prev.actionNo) && view.actionNo < prev.actionNo)
      || (Number.isFinite(view.handNo) && Number.isFinite(prev.handNo) && view.handNo < prev.handNo);
    if (sessionChanged) submitted.clear();
  }
  function apply(r) {
    if (!r?.ok || !r.poker) return false;
    resetActions(r.poker.view);
    syncSkew(r.poker.view);
    data = r.poker;
    paint(data.settings?.felt);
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
  $('pkStop').onclick = () => { if (confirm('포커 세션을 끝낼까요? 팀 카드 링크도 닫혀요.')) act('/api/poker/stop', {}, true); };
  $('pkPreview').onclick = async () => {
    if (!synth) { x.toast('소리 파일을 아직 못 불러왔어요'); return; }
    stopPreview();
    const mine = run;
    const ready = await synth.unlock(); // called before anything else is awaited, so it counts as the tap's own
    if (mine !== run) return;
    if (!ready) { x.toast('이 기기에서 소리를 켤 수 없어요. 한 번 더 눌러 주세요'); return; }
    const volume = Number($('s_volume').value) / 100;
    for (const [name, at] of SAMPLE) {
      if (!at) synth.play(name, volume);
      else preview.add(setTimeout(() => synth?.play(name, volume), at));
    }
  };
  $('s_volume').oninput = () => { $('pkVolume').textContent = `${$('s_volume').value}%`; };
  $('pkCopy').onclick = () => x.copy($('pkLink').value);
  $('pkOverlayQr').onclick = () => {
    const cur = !!(data?.settings?.showQr ?? true);
    act('/api/poker/settings', { settings: { showQr: !cur } }, true);
  };
  $('pkPanelQrBtn').onclick = () => {
    panelQrOpen = !panelQrOpen;
    renderTable();
  };
  $('pkUrlSave').onclick = () => act('/api/poker/public-url', { url: $('pkUrl').value }, true).then((r) => { if (r.ok) x.toast('저장했어요'); });
  $('pkLoad').onclick = () => act('/api/poker/preset-load', { name: $('pkPresetList').value }, true);
  $('pkDefault').onclick = () => act('/api/poker/preset-default', { name: $('pkPresetList').value }, true);
  $('pkDelete').onclick = () => { if (confirm(`프리셋 "${$('pkPresetList').value}"을(를) 지울까요?`)) act('/api/poker/preset-delete', { name: $('pkPresetList').value }, true); };
  $('pkSave').onclick = () => act('/api/poker/preset-save', { name: $('pkName').value || data?.activeName || '' }, true).then((r) => { if (r.ok) { $('pkName').value = ''; x.toast('저장했어요'); } });
  // A successful decision stays locked; failures may be retried, and new decisions are independent.
  $('pkTable').onclick = async (ev) => {
    if (ev.target.closest('#pkFairnessToggle')) {
      fairnessOpen = !fairnessOpen;
      renderTable();
      return;
    }
    const fVerifyAll = ev.target.closest('button[data-fverify-all]');
    if (fVerifyAll) {
      const entries = (data?.view?.fairnessLog || []).filter((e) => e.reveal);
      for (const e of entries) {
        verified.set(e.commit, await verifyFairness({ handNo: e.handNo, commit: e.commit, salt: e.reveal.salt, deck: e.reveal.deck, holes: e.holes, board: e.board }));
      }
      renderTable();
      return;
    }
    const fVerify = ev.target.closest('button[data-fverify]');
    if (fVerify) {
      const commit = fVerify.dataset.fverify;
      const entries = data?.view?.fairnessLog?.length ? data.view.fairnessLog : (data?.view?.fairness ? [data.view.fairness] : []);
      const e = entries.find((item) => item.commit === commit);
      if (e?.reveal) {
        verified.set(e.commit, await verifyFairness({ handNo: e.handNo, commit: e.commit, salt: e.reveal.salt, deck: e.reveal.deck, holes: e.holes, board: e.board }));
        renderTable();
      }
      return;
    }
    const fCopy = ev.target.closest('button[data-fcopy]');
    if (fCopy) {
      const commit = fCopy.dataset.fcopy;
      const entries = data?.view?.fairnessLog?.length ? data.view.fairnessLog : (data?.view?.fairness ? [data.view.fairness] : []);
      const e = entries.find((item) => item.commit === commit);
      if (e?.reveal) x.copy(fairnessPreimage(e.handNo, e.reveal.salt, e.reveal.deck));
      return;
    }
    const b = ev.target.closest('button[data-act]');
    if (!b) return;
    const no = Number(b.dataset.no);
    if (submitted.has(no)) return;
    const token = {};
    submitted.set(no, token);
    const unlock = () => { if (submitted.get(no) === token) submitted.delete(no); };
    act('/api/poker/act', { action: b.dataset.act, actionNo: no }).then((r) => { if (!r?.ok) unlock(); }, unlock);
  };
  el.addEventListener('change', (ev) => {
    if (!ev.target.id?.startsWith('s_')) return;
    const settings = {};
    for (const k of FIELDS) settings[k] = $(`s_${k}`).value;
    for (const k of BOOLS) settings[k] = $(`s_${k}`).checked;
    if (ev.target.id !== 's_friendTest') delete settings.friendTest; // the server turns it off by itself: only its own checkbox may send it
    settings.sound = { on: $('s_soundOn').checked, volume: Number($('s_volume').value) };
    if (!settings.sound.on) stopPreview();
    act('/api/poker/settings', { settings }, true);
  });

  es = new EventSource('/api/poker/stan-events');
  es.addEventListener('state', (e) => {
    try {
      if (!data) return;
      const was = data.view?.phase;
      const view = JSON.parse(e.data); syncSkew(view); resetActions(view); data.view = view; paint(data.view.felt); renderTable(); syncClock();
      if (was !== 'idle' && data.view.phase === 'idle') load(); // the session closed (here or elsewhere): settings may have changed with it
    } catch {}
  });
  function syncClock() {
    const need = !!data?.view?.vote?.endsAt;
    if (need && clock === null) clock = setInterval(() => { // only the number changes, so a button under the finger is not replaced
      const left = $('pkVoteLeft');
      if (left && data?.view?.vote) left.textContent = voteLeft(data.view);
    }, 1000);
    else if (!need && clock !== null) { clearInterval(clock); clock = null; }
  }
  const style = document.createElement('style');
  style.textContent = CSS;
  el.append(style);
  $('pkPort').textContent = '공개 페이지 포트: 기본 8788';
  load();

  return () => { gone = true; stopPreview(); synth?.close(); synth = null; es?.close(); if (clock !== null) clearInterval(clock); };
}
