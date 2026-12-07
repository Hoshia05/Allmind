// 포커 — chat vs Stan heads-up hold'em, the public table: board, pot, stacks, face-down hands, the vote bar with its timer, the last action
// and the team-page link. Layer of the unified overlay. It only draws what the server sends (the public view: hole cards appear only
// after a showdown). The countdown timer exists only while chat has a vote open; unmount() stops everything.
import { createKit } from './layer-kit.js';

const W = 560, H = 420;
const CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  .t { position: absolute; inset: 0; font-family: 'Noto Sans KR', 'Pretendard', 'Malgun Gothic', sans-serif; color: #f4f6fb; user-select: none;
    background: rgba(14, 20, 32, .82); border: 2px solid rgba(120, 220, 190, .45); border-radius: 22px; padding: 14px 18px; display: flex; flex-direction: column; gap: 8px; }
  .head { display: flex; justify-content: space-between; align-items: baseline; font-weight: 800; font-size: 20px; }
  .head small { font-size: 14px; opacity: .75; font-weight: 600; }
  .seat { display: flex; align-items: center; gap: 12px; padding: 6px 10px; border-radius: 14px; background: rgba(255,255,255,.07); }
  .seat.turn { outline: 2px solid #ffd76a; background: rgba(255, 215, 106, .12); }
  .seat .who { width: 118px; font-weight: 800; font-size: 17px; }
  .seat .who i { font-style: normal; display: inline-block; margin-left: 4px; padding: 0 6px; border-radius: 999px; background: #ffd76a; color: #222; font-size: 12px; }
  .seat .chips { flex: 1; font-size: 16px; font-variant-numeric: tabular-nums; }
  .seat .chips b { font-size: 12px; opacity: .7; font-weight: 600; margin-left: 6px; }
  .cards { display: flex; gap: 6px; }
  .card { display: inline-flex; align-items: center; justify-content: center; width: 38px; height: 54px; border-radius: 7px; background: #fff; color: #1b1f2a;
    font-weight: 800; font-size: 19px; box-shadow: 0 2px 5px rgba(0,0,0,.45); }
  .card.red { color: #d23a3a; }
  .card.back { background: repeating-linear-gradient(45deg, #2b5fa8, #2b5fa8 5px, #234f8f 5px, #234f8f 10px); border: 2px solid #fff; }
  .card.empty { background: rgba(255,255,255,.08); box-shadow: none; border: 2px dashed rgba(255,255,255,.25); }
  .mid { display: flex; align-items: center; justify-content: space-between; padding: 2px 6px; }
  .pot { font-size: 18px; font-weight: 800; color: #ffd76a; font-variant-numeric: tabular-nums; }
  .vote { display: flex; flex-direction: column; gap: 4px; }
  .vote .row { display: flex; align-items: center; gap: 8px; font-size: 14px; }
  .vote .row span:first-child { width: 78px; }
  .vote .bar { flex: 1; height: 12px; border-radius: 6px; background: rgba(255,255,255,.12); overflow: hidden; }
  .vote .bar i { display: block; height: 100%; background: #6be3c0; }
  .vote .n { width: 28px; text-align: right; font-variant-numeric: tabular-nums; }
  .timer { font-weight: 800; color: #6be3c0; }
  .foot { font-size: 14px; opacity: .9; min-height: 20px; }
  .result { font-weight: 800; color: #ffd76a; font-size: 16px; }
  .link { font-size: 13px; opacity: .8; word-break: break-all; }
`;

const SUIT = { c: '♣', d: '♦', h: '♥', s: '♠' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const face = (c) => `<span class="card${c[1] === 'd' || c[1] === 'h' ? ' red' : ''}">${esc((c[0] === 'T' ? '10' : c[0]) + (SUIT[c[1]] || ''))}</span>`;
const LABEL = { check: '체크', call: '콜', raise: '레이즈', raise2x: '레이즈 2배', raisepot: '레이즈 팟', fold: '폴드', allin: '올인' };
const NAME = { team: '채팅 팀', stan: '호시아' };
const num = (n) => Number(n || 0).toLocaleString('en-US');

const DEMO = {
  phase: 'hand', hasHand: true, handNo: 3, hands: 10, button: 'stan', street: 'turn', board: ['Qh', '7d', '2c', 'Js'], pot: 180,
  stacks: { team: 910, stan: 1090 }, bets: { team: 40, stan: 0 }, toAct: 'team', holes: { team: null, stan: null },
  vote: { endsAt: 0, counts: { call: 7, raise: 3, fold: 1 }, total: 11, options: ['fold', 'call', 'raise'] },
  last: { label: '호시아: 체크' }, result: null, session: { over: false }, link: 'https://example.com/…',
};

export function mount(root, api) {
  const kit = createKit(api);
  root.innerHTML = `<style>${CSS}</style>`;
  const st = kit.stage(root, W, H);
  let view = null;
  let skew = 0;
  let tick = null;

  function cardsHtml(side) {
    const v = view;
    if (!v.hasHand) return '';
    const cs = v.holes?.[side];
    return `<span class="cards">${cs ? cs.map(face).join('') : '<span class="card back"></span><span class="card back"></span>'}</span>`;
  }
  function seat(side) {
    const v = view;
    const bet = (v.bets?.[side] ? `<b>베팅 ${num(v.bets[side])}</b>` : '') + (v.rebuys?.[side] ? `<b>리바이 ${v.rebuys[side]}</b>` : '');
    return `<div class="seat${v.toAct === side ? ' turn' : ''}"><span class="who">${NAME[side]}${v.button === side && v.hasHand ? '<i>D</i>' : ''}</span>`
      + `<span class="chips">${num(v.stacks?.[side])}${bet}</span>${cardsHtml(side)}</div>`;
  }
  function boardHtml() {
    const b = view.board || [];
    return `<div class="cards">${Array.from({ length: 5 }, (_, i) => (b[i] ? face(b[i]) : '<span class="card empty"></span>')).join('')}</div>`;
  }
  function voteHtml() {
    const vt = view.vote;
    if (!vt) return '';
    const left = Math.max(0, Math.ceil(((vt.endsAt || 0) - (Date.now() + skew)) / 1000));
    const max = Math.max(1, ...Object.values(vt.counts || {}));
    const rows = (vt.options || []).map((o) => {
      const n = vt.counts?.[o] || 0;
      return `<div class="row"><span>!${esc(LABEL[o] || o)}</span><span class="bar"><i style="width:${Math.round((n / max) * 100)}%"></i></span><span class="n">${n}</span></div>`;
    }).join('');
    return `<div class="vote"><div class="row"><span>채팅 투표 <span class="timer">${vt.endsAt ? left : ''}</span></span><span class="n" style="flex:1;text-align:right;width:auto">${vt.total || 0}명</span></div>${rows}</div>`;
  }
  function footHtml() {
    const v = view;
    if (v.session?.over) return `<div class="result">${v.session.reason === 'error' ? '포커가 오류로 멈췄어요' : `포커 끝! ${v.session.winner ? `${NAME[v.session.winner]} 승리` : '무승부'}`}</div>`;
    if (v.result) {
      const d = v.result.desc ? ` (${esc(v.result.desc.team)} vs ${esc(v.result.desc.stan)})` : '';
      return `<div class="result">${v.result.split ? '무승부' : `${NAME[v.result.winners[0]]} 승리`} · 팟 ${num(v.result.pot)}${d}</div>`;
    }
    return `<div class="foot">${esc(v.last?.label || '')}</div>`;
  }
  function render() {
    if (!view || view.phase === 'idle') { st.el.innerHTML = ''; return; }
    const v = view;
    st.el.innerHTML = `<div class="t"><div class="head"><span>🃏 포커</span><small>${v.handNo ? `${v.handNo}${v.hands ? ` / ${v.hands}` : ''}번째 판` : ''}</small></div>`
      + seat('team') + `<div class="mid">${boardHtml()}<span class="pot">팟 ${num(v.pot)}</span></div>` + seat('stan')
      + voteHtml() + footHtml()
      + (v.link ? `<div class="link">팀 카드: ${esc(v.link)}</div>` : '') + '</div>';
  }
  // the countdown runs only while a vote is open
  function syncTimer() {
    const need = !!view?.vote?.endsAt && !kit.dead;
    if (need && tick === null) tick = kit.setInterval(() => { if (view?.vote) render(); }, 250);
    else if (!need && tick !== null) { window.clearInterval(tick); tick = null; }
  }
  function onState(v) {
    if (kit.dead) return;
    if (v?.now) skew = v.now - Date.now();
    view = v;
    render();
    syncTimer();
  }

  if (api.demo) {
    const now = Date.now();
    onState({ ...DEMO, now, vote: { ...DEMO.vote, endsAt: now + 15000 } });
  } else {
    const es = kit.es();
    es.addEventListener('state', (e) => onState(e.data));
    es.addEventListener('reward', (e) => {
      if (kit.dead || !e.data?.url) return;
      try { const a = kit.audio(new Audio(e.data.url)); a.volume = 0.8; a.play().catch(() => {}); } catch {}
    });
  }

  return {
    resize: () => st.resize(),
    unmount: () => { if (tick !== null) { window.clearInterval(tick); tick = null; } kit.unmount(); view = null; st.el.replaceChildren?.(); },
  };
}
