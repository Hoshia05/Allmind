// 레이븐즈 네스트 HUD — a 1120×280 OBS layer (top-left) for the AC6 TRPG on Raven's Nest.
// Renders only what the server sends (modules/xylem/ravensnest-views.js, the public overlay view): round, order, pilot + wingmen AP/EN, live
// enemies, engine-summary toasts and Stan's advisory vote. The boss block exists only while the snapshot carries a boss. Every string goes in with
// textContent (the snapshot and the vote labels are untrusted text). No idle loop: the DOM changes on a state event, and one 250 ms timer runs only
// while a vote countdown is showing; a toast is hidden by one timeout. unmount() stops everything.
import { createKit } from './layer-kit.js';
import { PHASE, UNIT, PART, PENDING, SHARED, WORD, BOSS, mobLabel, resultText } from './ravensnest-labels.js';

const W = 1120, H = 280;
const TOAST_MS = 8000;
const CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  .rn { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; font-family: 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif; color: #e8edf5;
    font-variant-numeric: tabular-nums; user-select: none; word-break: keep-all; display: flex; flex-direction: column; gap: 4px;
    background: rgba(11, 15, 22, 0.86); border: 1px solid rgba(76, 201, 240, 0.35); border-radius: 10px; padding: 6px 10px; overflow: hidden; }
  .rn.bare { background: none; border: 0; justify-content: flex-end; }
  .row1 { height: 34px; flex: none; display: flex; align-items: center; gap: 12px; font-size: 20px; font-weight: 700; }
  .pill { padding: 2px 10px; border-radius: 999px; background: #f08a3c; color: #1a1006; font-size: 17px; font-weight: 800; white-space: nowrap; }
  .pill.pending { background: #4cc9f0; color: #06222b; margin-left: auto; }
  .pill.retired { background: #ef476f; color: #fff; font-size: 14px; padding: 0 8px; }
  .order { display: flex; gap: 6px; align-items: center; font-size: 18px; font-weight: 600; overflow: hidden; white-space: nowrap; }
  .order .u { color: #aeb9c9; } .order .u.active { color: #f08a3c; } .order .u.played { opacity: 0.45; }
  .row2 { flex: 1; min-height: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .col { min-width: 0; display: flex; flex-direction: column; gap: 3px; font-size: 17px; }
  .col h3 { font-size: 16px; font-weight: 800; color: #4cc9f0; }
  .line { display: flex; align-items: center; gap: 8px; white-space: nowrap; overflow: hidden; }
  .line.dim { opacity: 0.45; }
  .name { font-weight: 800; min-width: 70px; } .area { color: #4cc9f0; font-weight: 700; }
  .ap { display: inline-flex; gap: 3px; align-items: center; } .ap b { font-weight: 600; font-size: 14px; color: #aeb9c9; margin-left: 4px; }
  .chip { min-width: 30px; padding: 0 4px; text-align: center; border-radius: 4px; background: #1f6f8b; color: #fff; font-size: 15px; font-weight: 700; }
  .chip.zero { background: #3a2a30; color: #7d6a70; text-decoration: line-through; }
  .en { color: #f08a3c; letter-spacing: 1px; }
  .sub { font-size: 14px; color: #aeb9c9; }
  .boss { margin-top: 2px; padding: 2px 6px; border-left: 3px solid #ef476f; background: rgba(239, 71, 111, 0.12); display: flex; flex-direction: column; gap: 1px; }
  .boss .line { font-size: 16px; }
  .debrief { grid-column: 1 / 3; display: flex; align-items: center; justify-content: center; gap: 36px; font-size: 26px; font-weight: 800; }
  .debrief .ok { color: #4cc9f0; } .debrief .ng { color: #ef476f; } .debrief small { font-size: 20px; color: #e8edf5; font-weight: 700; }
  .toast { flex: none; height: 30px; display: flex; align-items: center; padding: 0 10px; border-radius: 6px; background: rgba(240, 138, 60, 0.18); border-left: 4px solid #f08a3c; font-size: 18px; font-weight: 700; white-space: nowrap; overflow: hidden; }
  .vote { flex: none; height: 54px; display: flex; align-items: center; gap: 10px; padding: 0 10px; border-radius: 6px; background: rgba(76, 201, 240, 0.14); border-left: 4px solid #4cc9f0; font-size: 18px; font-weight: 700; overflow: hidden; }
  .vote .q { white-space: nowrap; max-width: 280px; overflow: hidden; text-overflow: ellipsis; }
  .vote .opts { flex: 1; min-width: 0; display: flex; gap: 8px; }
  .opt { position: relative; flex: 1; min-width: 0; height: 34px; border-radius: 5px; background: rgba(255, 255, 255, 0.08); overflow: hidden; display: flex; align-items: center; padding: 0 8px; white-space: nowrap; font-size: 16px; }
  .opt i { position: absolute; left: 0; top: 0; bottom: 0; background: rgba(76, 201, 240, 0.5); }
  .opt span { position: relative; overflow: hidden; text-overflow: ellipsis; }
  .opt.win { outline: 2px solid #f08a3c; }
  .vote .t { font-size: 20px; color: #f08a3c; min-width: 52px; text-align: right; }
  .vote.closed { background: rgba(240, 138, 60, 0.2); border-left-color: #f08a3c; }
`;

const DEMO_STATE = {
  empty: false, attempt: { id: 1, missionId: 'demo', phase: 'BATTLE', round: 3, revision: 9 },
  campaign: { coam: 125000, level: 11, callsign: null },
  squad: {
    pilot: { area: 'C3', highGround: true, retired: false, enPool: [3, 5, 2, 6], enMax: 5, parts: [{ id: 'head', lines: [40], maxPerLine: 40, destroyed: false }, { id: 'core', lines: [50, 50, 20], maxPerLine: 50, destroyed: false }, { id: 'arm_r', lines: [40], maxPerLine: 40, destroyed: false }, { id: 'arm_l', lines: [0], maxPerLine: 40, destroyed: true }, { id: 'legs', lines: [40], maxPerLine: 40, destroyed: false }], weapons: [] },
    wingmen: [{ id: 'W1', area: 'E5', highGround: false, lines: [50, 50, 50, 50, 50], maxPerLine: 50, movesLeft: 1, acted: false, retired: false }, { id: 'W2', area: 'D6', highGround: false, lines: [50, 50, 50, 20, 0], maxPerLine: 50, movesLeft: 0, acted: true, retired: false }],
    shared: { kits: 5, refills: 5, mentalLoad: 10, destructions: 1 },
  },
  enemies: { mobs: [{ n: 1, area: 'B2', highGround: false, lines: [20, 20], maxPerLine: 20, alive: true }, { n: 3, area: 'C5', highGround: false, lines: [20, 0], maxPerLine: 20, alive: true }, { n: 5, area: 'D3', highGround: false, lines: [0, 0], maxPerLine: 20, alive: false }], mobsAnalyzed: true, boss: null },
  markers: [], order: [{ unit: 'pilot', card: 'K♠', played: false, active: true }, { unit: 'W1', card: '9♥', played: false, active: false }, { unit: 'mobs', card: '7+', played: false, active: false }, { unit: 'W2', card: '4♣', played: true, active: false }],
  activeTurn: 'pilot', pending: 'reaction', toasts: [{ seq: 1, kind: 'attack', text: 'RF-024 → MT #3 · 2히트 · 코어 파괴!' }], settlement: null,
};

export function mount(root, api) {
  const kit = createKit(api);
  const style = document.createElement('style');
  style.textContent = CSS;
  root.append(style);
  const st = kit.stage(root, W, H);
  let view = null;
  let skew = 0;           // server clock − this clock
  let tick = null;        // the 250 ms countdown timer, only while a vote is showing
  let toastSeq = -1;      // the newest toast seq already shown
  let toastUntil = 0;
  let toastTimer = null;

  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = String(text); return e; };
  const add = (parent, ...kids) => { for (const k of kids) if (k) parent.append(k); return parent; };
  const chips = (lines) => add(h('span', 'ap'), ...lines.map((n) => h('span', n === 0 ? 'chip zero' : 'chip', n)));
  const unitName = (id, s) => (id === 'pilot' ? (s.campaign.callsign || UNIT.pilot) : UNIT[id] || id);

  function head(s) {
    const a = s.attempt;
    const row = h('div', 'row1');
    add(row, h('span', 'pill', PHASE[a.phase] || a.phase), h('span', '', `${WORD.round} ${a.round}`));
    if (s.order.length) {
      const o = h('div', 'order');
      add(o, h('span', 'u', `${WORD.order}:`));
      s.order.forEach((u, i) => {
        if (i) o.append(h('span', 'u', '→'));
        o.append(h('span', `u${u.active ? ' active' : ''}${u.played ? ' played' : ''}`, `${u.active ? '▶ ' : ''}${unitName(u.unit, s)}(${u.card})`));
      });
      row.append(o);
    }
    if (s.pending) row.append(h('span', 'pill pending', PENDING[s.pending] || s.pending));
    return row;
  }

  function squadCol(s) {
    const col = h('div', 'col');
    const p = s.squad.pilot;
    const pl = h('div', `line${p.retired ? ' dim' : ''}`);
    add(pl, h('span', 'name', unitName('pilot', s)), h('span', 'area', `${p.area}${p.highGround ? ` ${WORD.highGround}` : ''}`));
    const en = h('span', 'en', '●'.repeat(p.enPool.length) + '○'.repeat(Math.max(0, p.enMax - p.enPool.length)));
    add(pl, en, h('span', 'sub', `(${p.enPool.length}/${p.enMax})`));
    if (p.retired) pl.append(h('span', 'pill retired', WORD.retired));
    col.append(pl);
    const parts = h('div', `line${p.retired ? ' dim' : ''}`);
    for (const part of p.parts) add(parts, h('span', 'sub', PART[part.id] || part.id), chips(part.lines));
    col.append(parts);
    const sh = s.squad.shared;
    col.append(h('div', 'line sub', `${SHARED.kits} ${sh.kits} · ${SHARED.refills} ${sh.refills} · ${SHARED.mentalLoad} ${sh.mentalLoad}`));
    for (const w of s.squad.wingmen) {
      const l = h('div', `line${w.retired ? ' dim' : ''}`);
      add(l, h('span', 'name', unitName(w.id, s)), h('span', 'area', `${w.area}${w.highGround ? ` ${WORD.highGround}` : ''}`), chips(w.lines), h('span', 'sub', w.retired ? WORD.retired : w.acted ? WORD.acted : WORD.waiting));
      col.append(l);
    }
    return col;
  }

  function enemyCol(s) {
    const col = h('div', 'col');
    const e = s.enemies;
    const mobs = e?.mobs || [];
    col.append(h('h3', '', `${WORD.enemies} (${WORD.alive} ${mobs.filter((m) => m.alive).length} / ${mobs.length})`));
    for (const m of mobs) {
      const l = h('div', `line${m.alive ? '' : ' dim'}`);
      add(l, h('span', 'name', mobLabel(m)), h('span', 'area', `${m.area}${m.highGround ? ` ${WORD.highGround}` : ''}`), chips(m.lines));
      col.append(l);
    }
    const b = e?.boss;
    if (b) {
      const box = h('div', 'boss');
      const t = h('div', 'line');
      add(t, h('span', 'name', `★ ${BOSS}`), h('span', 'area', `${b.area ?? '?'}${b.highGround ? ` ${WORD.highGround}` : ''}`));
      if (b.baseEvasion !== null) t.append(h('span', 'sub', `${WORD.evasion} ${b.baseEvasion}`));
      box.append(t);
      const pl = h('div', 'line');
      for (const part of b.parts) add(pl, h('span', 'sub', PART[part.id] || part.id), chips(part.lines));
      box.append(pl);
      if (b.revealedFaces.length) box.append(h('div', 'line sub', b.revealedFaces.map((f) => `${f.face}→${PART[f.part] || f.part}`).join(' · ')));
      col.append(box);
    }
    return col;
  }

  function debrief(s) {
    const d = s.settlement;
    const box = h('div', 'debrief');
    add(box, h('span', d.success ? 'ok' : 'ng', d.success ? WORD.success : WORD.failure), h('small', '', `${WORD.total} ${d.rounds}${WORD.rounds}`),
      h('small', '', `${WORD.credit} ${d.credit >= 0 ? '+' : ''}${d.credit.toLocaleString('en-US')} ${WORD.coam}`), h('small', '', `${d.coam.toLocaleString('en-US')} ${WORD.coam} · ${WORD.level} ${d.level}`));
    if (s.campaign.callsign) box.append(h('small', '', s.campaign.callsign));
    return box;
  }

  function voteRow(v) {
    const closed = v.state === 'closed';
    const row = h('div', `vote${closed ? ' closed' : ''}`);
    row.append(h('span', 'q', `🗳 ${WORD.vote}: ${v.question}`));
    const opts = h('div', 'opts');
    const total = Math.max(1, v.total);
    for (const o of v.options) {
      const win = closed && v.result && (v.result.winner === o.n || v.result.tied.includes(o.n));
      const b = h('div', `opt${win ? ' win' : ''}`);
      const bar = h('i');
      bar.style.width = `${v.total ? Math.round((o.count / total) * 100) : 0}%`;
      add(b, bar, h('span', '', `!${o.n} ${o.label} ${v.total ? Math.round((o.count / total) * 100) : 0}% (${o.count})`));
      opts.append(b);
    }
    row.append(opts);
    row.append(h('span', 't', closed ? resultText(v.result, v.options) : `${Math.max(0, Math.ceil((v.endsAt - (Date.now() + skew)) / 1000))}초`));
    return row;
  }

  function toastRow(s) {
    const t = s.toasts[s.toasts.length - 1];
    if (!t) { toastSeq = -1; return null; }
    if (t.seq !== toastSeq) { toastSeq = t.seq; toastUntil = Date.now() + TOAST_MS; armToast(); }
    return Date.now() < toastUntil ? h('div', 'toast', t.text) : null;
  }
  function armToast() {
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = kit.setTimeout(() => { toastTimer = null; render(); }, Math.max(0, toastUntil - Date.now()) + 20);
  }

  function render() {
    if (kit.dead) return;
    st.el.replaceChildren();
    const s = view?.visible ? view.state : null;
    const v = view?.visible ? view.vote : null;
    const live = s && !s.empty && s.attempt;
    if (!live && !v) { syncTimer(); return; }
    const box = h('div', live ? 'rn' : 'rn bare');
    if (live) {
      box.append(head(s));
      const row2 = h('div', 'row2');
      if (s.attempt.phase === 'SETTLED' && s.settlement) row2.append(debrief(s));
      else if (s.squad) add(row2, squadCol(s), enemyCol(s));
      box.append(row2);
      const toast = toastRow(s);
      if (toast) box.append(toast);
    }
    if (v) box.append(voteRow(v));
    st.el.append(box);
    syncTimer();
  }

  function syncTimer() {
    const need = !!view?.visible && !!view.vote && !kit.dead;
    if (need && tick === null) tick = kit.setInterval(() => { if (view?.vote) render(); }, 250);
    else if (!need && tick !== null) { window.clearInterval(tick); tick = null; }
  }

  function onState(v) {
    if (kit.dead) return;
    if (v?.now) skew = v.now - Date.now();
    view = v;
    render();
  }

  if (api.demo) {
    const now = Date.now();
    onState({ v: 1, now, visible: true, status: 'connected', state: DEMO_STATE, vote: { id: 1, state: 'open', question: '다음 행동은?', options: [{ n: 1, label: '정면 돌파', count: 9 }, { n: 2, label: '고지대 점령', count: 7 }, { n: 3, label: '마커 조사', count: 4 }], total: 20, startedAt: now, endsAt: now + 18000 } });
  } else {
    kit.es().addEventListener('state', (e) => onState(e.data));
  }

  return {
    resize: () => st.resize(),
    unmount: () => { if (tick !== null) { window.clearInterval(tick); tick = null; } kit.unmount(); view = null; st.el.replaceChildren?.(); },
  };
}
