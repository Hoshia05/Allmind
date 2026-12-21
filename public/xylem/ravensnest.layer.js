// 레이븐즈 네스트 HUD (M4) — 1920×1080 full-screen tactical game scene (default) + compact top-left fallback.
// Transparent OBS safe zones (kept empty so Stan's other OBS sources show through):
//   Chzzk Chat: x 1560–1920, y 0–640 (360×640)
//   Live2D Avatar: x 1520–1920, y 640–1080 (400×440)
// Active Game Stage: x 24–1536, y 20–1060 (1512×1040).
// Every string uses textContent only. Zero idle RAF loops.
import { createKit } from './layer-kit.js';
import {
  PHASE, CAMPAIGN_PHASE, UNIT, PART, SLOT, PRESET, SPEAKER,
  ORACLE_ODDS, ORACLE_ANSWER, SOURCE_TYPE, PENDING, SHARED, WORD, BOSS,
  mobLabel, resultText,
} from './ravensnest-labels.js';

const W = 1920, H = 1080;
const TOAST_MS = 8000;
const CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  .rn-stage { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; font-family: 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', sans-serif; color: #e8edf5; font-variant-numeric: tabular-nums; user-select: none; word-break: keep-all; pointer-events: none; background: transparent; }
  .rn-scene { position: absolute; left: 24px; top: 20px; width: 1512px; height: 1040px; display: flex; flex-direction: column; gap: 10px; }
  .rn-compact { position: absolute; left: 32px; top: 24px; width: 1120px; height: 280px; display: flex; flex-direction: column; gap: 4px; background: rgba(11, 15, 22, 0.88); border: 1px solid rgba(76, 201, 240, 0.4); border-radius: 10px; padding: 8px 12px; overflow: hidden; }
  .panel { background: rgba(11, 15, 22, 0.90); border: 1px solid rgba(76, 201, 240, 0.35); border-radius: 10px; padding: 12px 16px; }
  .hdr { height: 58px; flex: none; display: flex; align-items: center; gap: 14px; font-size: 22px; font-weight: 800; }
  .pill { padding: 3px 12px; border-radius: 999px; background: #f08a3c; color: #1a1006; font-size: 18px; font-weight: 800; white-space: nowrap; }
  .pill.cyan { background: #4cc9f0; color: #06222b; }
  .pill.pending { background: #4cc9f0; color: #06222b; margin-left: auto; }
  .pill.retired { background: #ef476f; color: #fff; font-size: 15px; padding: 1px 8px; }
  .pill.dim { background: #263142; color: #aeb9c9; font-size: 16px; }
  .order { display: flex; gap: 8px; align-items: center; font-size: 19px; font-weight: 600; overflow: hidden; white-space: nowrap; }
  .order .u { color: #aeb9c9; } .order .u.active { color: #f08a3c; font-weight: 800; } .order .u.played { opacity: 0.45; }
  .main-combat { flex: 1; min-height: 0; display: grid; grid-template-columns: 620px 1fr; gap: 10px; }
  .main-campaign { flex: 1; min-height: 0; display: grid; grid-template-columns: 820px 1fr; gap: 10px; }
  .col-stack { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
  .sec-title { font-size: 17px; font-weight: 800; color: #4cc9f0; margin-bottom: 8px; letter-spacing: 0.3px; }
  .map-wrap { display: flex; flex-direction: column; height: 100%; }
  .grid { flex: 1; display: grid; gap: 4px; align-content: start; margin-top: 4px; }
  .cell-hdr { display: flex; align-items: center; justify-content: center; font-size: 15px; font-weight: 700; color: #8c9bb0; }
  .cell { min-height: 76px; border-radius: 6px; border: 1px solid rgba(76, 201, 240, 0.16); background: rgba(18, 26, 38, 0.85); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; padding: 3px; font-size: 14px; font-weight: 700; }
  .cell.dark { background: rgba(6, 8, 12, 0.72); border-color: rgba(255,255,255,0.05); color: #394454; }
  .cell.hg { background: rgba(45, 58, 74, 0.9); border-color: rgba(240, 138, 60, 0.45); }
  .badge { padding: 1px 6px; border-radius: 4px; font-size: 13px; font-weight: 800; white-space: nowrap; }
  .b-pilot { background: #f08a3c; color: #160c04; }
  .b-w { background: #4cc9f0; color: #052029; }
  .b-mob { background: #5a2a38; color: #ffd6e0; border: 1px solid #ef476f; }
  .b-boss { background: #ef476f; color: #fff; }
  .b-mk { background: rgba(240, 138, 60, 0.25); color: #f6b27c; border: 1px solid #f08a3c; }
  .b-mk.done { background: rgba(76, 201, 240, 0.22); color: #9be4fb; border-color: #4cc9f0; }
  .legend { margin-top: 8px; font-size: 15px; color: #9aa7ba; display: flex; justify-content: space-between; gap: 8px; }
  .line { display: flex; align-items: center; gap: 10px; white-space: nowrap; overflow: hidden; font-size: 18px; }
  .line.dim { opacity: 0.45; }
  .name { font-weight: 800; } .area { color: #4cc9f0; font-weight: 700; } .sub { font-size: 16px; color: #aeb9c9; }
  .dice { display: inline-flex; gap: 5px; }
  .die { min-width: 30px; height: 30px; border-radius: 5px; background: rgba(240, 138, 60, 0.22); border: 1px solid #f08a3c; color: #ffd7b5; display: inline-flex; align-items: center; justify-content: center; font-weight: 800; font-size: 17px; }
  .die.empty { background: rgba(255,255,255,0.04); border-color: rgba(255,255,255,0.16); color: #566375; }
  .parts-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 14px; margin-top: 8px; }
  .part-row { display: flex; align-items: center; gap: 6px; font-size: 16px; }
  .ap { display: inline-flex; gap: 3px; align-items: center; }
  .chip { min-width: 32px; padding: 1px 5px; text-align: center; border-radius: 4px; background: #1f6f8b; color: #fff; font-size: 15px; font-weight: 700; }
  .chip.zero { background: #3a2a30; color: #7d6a70; text-decoration: line-through; }
  .weapons { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 12px; margin-top: 8px; }
  .wpn { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 8px; border-radius: 6px; background: rgba(255,255,255,0.05); font-size: 15px; }
  .wpn.off { opacity: 0.45; }
  .wpn .slot { color: #4cc9f0; font-weight: 800; }
  .boss-box { margin-top: 8px; padding: 8px 10px; border-left: 4px solid #ef476f; background: rgba(239, 71, 111, 0.14); border-radius: 6px; display: flex; flex-direction: column; gap: 4px; }
  .debrief { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; font-size: 32px; font-weight: 800; }
  .debrief .ok { color: #4cc9f0; } .debrief .ng { color: #ef476f; } .debrief .stats { font-size: 24px; color: #e8edf5; display: flex; gap: 28px; }
  .card-item { padding: 10px 12px; border-radius: 8px; border: 1px solid rgba(76, 201, 240, 0.25); background: rgba(255,255,255,0.04); margin-top: 8px; display: flex; flex-direction: column; gap: 4px; }
  .card-item.sel { border-color: #f08a3c; background: rgba(240, 138, 60, 0.12); }
  .kv { display: flex; justify-content: space-between; font-size: 19px; padding: 4px 0; border-bottom: 1px solid rgba(255,255,255,0.07); }
  .recap-li { font-size: 18px; line-height: 1.5; padding: 4px 0; color: #d8e1ee; }
  .oracle-q { font-size: 19px; font-weight: 700; color: #f6fbff; margin-bottom: 8px; }
  .toast-bar { flex: none; height: 44px; display: flex; align-items: center; padding: 0 14px; border-radius: 8px; background: rgba(240, 138, 60, 0.22); border-left: 5px solid #f08a3c; font-size: 20px; font-weight: 700; white-space: nowrap; overflow: hidden; }
  .sub-bar { flex: none; min-height: 82px; max-height: 92px; display: flex; align-items: center; gap: 14px; padding: 10px 16px; border-radius: 10px; background: rgba(8, 12, 18, 0.94); border: 1px solid rgba(240, 138, 60, 0.5); }
  .sub-bar.alert { border-color: #ef476f; background: rgba(34, 10, 18, 0.94); }
  .sub-spk { padding: 4px 12px; border-radius: 999px; background: #f08a3c; color: #160c04; font-size: 18px; font-weight: 800; white-space: nowrap; }
  .sub-bar.alert .sub-spk { background: #ef476f; color: #fff; }
  .sub-txt { font-size: 24px; font-weight: 700; line-height: 1.3; color: #f5f8fc; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .vote-bar { flex: none; height: 64px; display: flex; align-items: center; gap: 12px; padding: 0 14px; border-radius: 10px; background: rgba(11, 15, 22, 0.92); border-left: 5px solid #4cc9f0; font-size: 19px; font-weight: 700; overflow: hidden; }
  .vote-bar.closed { border-left-color: #f08a3c; }
  .vote-bar .q { white-space: nowrap; max-width: 340px; overflow: hidden; text-overflow: ellipsis; }
  .vote-bar .opts { flex: 1; min-width: 0; display: flex; gap: 8px; }
  .opt { position: relative; flex: 1; min-width: 0; height: 40px; border-radius: 6px; background: rgba(255, 255, 255, 0.08); overflow: hidden; display: flex; align-items: center; padding: 0 10px; white-space: nowrap; font-size: 17px; }
  .opt i { position: absolute; left: 0; top: 0; bottom: 0; background: rgba(76, 201, 240, 0.45); }
  .opt span { position: relative; overflow: hidden; text-overflow: ellipsis; }
  .opt.win { outline: 2px solid #f08a3c; }
  .vote-bar .t { font-size: 21px; color: #f08a3c; min-width: 60px; text-align: right; }
`;

const DEMO_COMBAT = {
  campaignPhase: 'in_mission',
  empty: false,
  attempt: { id: 1, missionId: 'demo', sourceType: 'pack', phase: 'BATTLE', round: 3, revision: 9 },
  campaign: { coam: 125000, level: 11, callsign: null, step: 2, selectedBuild: 'stock' },
  map: {
    cols: 6, rows: 6,
    open: ['A1','B1','C1','D1','E1','A2','B2','C2','D2','E2','A3','B3','C3','D3','E3','F3','B4','C4','D4','E4','F4','A5','B5','C5','D5','E5','F5','A6','B6','C6','D6','E6'],
    highGround: ['D1','D2','C3'],
  },
  squad: {
    pilot: {
      area: 'C3', highGround: true, retired: false, enPool: [3, 5, 2, 6], enMax: 5,
      parts: [
        { id: 'head', lines: [41], maxPerLine: 41, destroyed: false },
        { id: 'core', lines: [51, 51, 21], maxPerLine: 51, destroyed: false },
        { id: 'arm_r', lines: [41], maxPerLine: 41, destroyed: false },
        { id: 'arm_l', lines: [0], maxPerLine: 41, destroyed: true },
        { id: 'legs', lines: [41], maxPerLine: 41, destroyed: false },
      ],
      weapons: [
        { id: 'wpn_a', slot: 'arm_r', used: true, ammoLeft: 4, ammoMax: 6, disabled: false },
        { id: 'wpn_b', slot: 'arm_l', used: false, ammoLeft: null, ammoMax: null, disabled: true },
        { id: 'wpn_c', slot: 'shoulder_r', used: false, ammoLeft: 3, ammoMax: 4, disabled: false },
        { id: 'wpn_d', slot: 'shoulder_l', used: false, ammoLeft: 2, ammoMax: 2, disabled: false },
      ],
      disabledReasons: [],
    },
    wingmen: [
      { id: 'W1', area: 'E5', highGround: false, lines: [51, 51, 51, 51, 51], maxPerLine: 51, movesLeft: 1, acted: false, retired: false },
      { id: 'W2', area: 'D6', highGround: false, lines: [51, 51, 51, 21, 0], maxPerLine: 51, movesLeft: 0, acted: true, retired: false },
    ],
    shared: { kits: 5, refills: 5, mentalLoad: 10, destructions: 1 },
  },
  enemies: {
    mobs: [
      { n: 1, area: 'B1', highGround: false, lines: [21, 21], maxPerLine: 21, alive: true },
      { n: 3, area: 'E2', highGround: false, lines: [21], maxPerLine: 21, alive: true },
      { n: 5, area: 'F4', highGround: false, lines: [21, 21], maxPerLine: 21, alive: true },
    ],
    mobsAnalyzed: true,
    boss: null,
  },
  markers: [{ id: 1, area: 'C2', kind: 'required', done: false }, { id: 2, area: 'D4', kind: 'optional', done: true }],
  order: [
    { unit: 'pilot', card: 'K♠', played: false, active: true },
    { unit: 'W1', card: '9♥', played: false, active: false },
    { unit: 'mobs', card: '7+', played: false, active: false },
    { unit: 'W2', card: '4♣', played: true, active: false },
  ],
  activeTurn: 'pilot',
  pending: 'reaction',
  toasts: [{ seq: 1, kind: 'attack', text: '파일럿 → MT #3 · 2히트 · 1라인 전손' }],
  settlement: null,
  garage: null,
  contracts: null,
  oracle: null,
  recap: ['임무 진행 중 #1 (BATTLE, R3)'],
};

const DEMO_CAMPAIGN = {
  campaignPhase: 'garage',
  empty: false,
  attempt: { id: 1, missionId: 'demo', sourceType: 'pack', phase: 'SETTLED', round: 4, revision: 48 },
  campaign: { coam: 125000, level: 11, callsign: null, step: 2, selectedBuild: 'stock' },
  map: null,
  squad: null,
  enemies: null,
  markers: [],
  order: [],
  activeTurn: null,
  pending: null,
  toasts: [],
  settlement: { success: true, rounds: 4, signedTotal: 33311, credit: 33311, coam: 125000, level: 11 },
  garage: {
    lastTitle: '릴레이 조사',
    lastSuccess: true,
    lastCredit: 33311,
    damagedParts: 2,
    spentAmmoLines: 3,
    kitsUsed: 1,
    refillsUsed: 1,
    mentalLoadUsed: 2,
    wingmenRestored: 2,
    serviceCostCoam: 0,
    presets: [
      { id: 'stock', selected: true, removedSlots: [] },
      { id: 'light_shoulder', selected: false, removedSlots: ['shoulder_l'] },
    ],
  },
  contracts: null,
  oracle: {
    anchorId: 'lead.1',
    question: '인접 섹터에 잔존 세력이 매복해 있는가?',
    odds: 'even',
    die: 5,
    answer: 'yes',
  },
  recap: [
    '직전 정산: +33,311 COAM',
    '활성 단서: 릴레이 신호 복구 → 인접 섹터 추적',
    '다음 행동: 정비 확정 또는 프리셋 변경',
  ],
};

export function mount(root, api) {
  const kit = createKit(api);
  const style = document.createElement('style');
  style.textContent = CSS;
  root.append(style);
  const st = kit.stage(root, W, H);
  let view = null;
  let skew = 0;
  let tick = null;
  let toastSeq = -1;
  let toastUntil = 0;
  let toastTimer = null;

  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = String(text); return e; };
  const add = (parent, ...kids) => { for (const k of kids) if (k) parent.append(k); return parent; };
  const chips = (lines) => add(h('span', 'ap'), ...lines.map((n) => h('span', n === 0 ? 'chip zero' : 'chip', n)));
  const unitName = (id, s) => (id === 'pilot' ? (s.campaign.callsign || UNIT.pilot) : UNIT[id] || id);
  const cellName = (x, y) => `${String.fromCharCode(65 + x)}${y + 1}`;

  function renderHeader(s) {
    const hdr = h('div', 'panel hdr');
    if (s.campaignPhase === 'in_mission' && s.attempt) {
      add(hdr, h('span', 'pill', PHASE[s.attempt.phase] || s.attempt.phase), h('span', '', `R${s.attempt.round}`));
      if (s.order.length) {
        const o = h('div', 'order');
        add(o, h('span', 'u', `${WORD.order}:`));
        s.order.forEach((u, i) => {
          if (i) o.append(h('span', 'u', '→'));
          o.append(h('span', `u${u.active ? ' active' : ''}${u.played ? ' played' : ''}`, `${u.active ? '▶ ' : ''}${unitName(u.unit, s)}(${u.card})`));
        });
        hdr.append(o);
      }
      if (s.pending) hdr.append(h('span', 'pill pending', PENDING[s.pending] || s.pending));
    } else {
      add(
        hdr,
        h('span', 'pill cyan', CAMPAIGN_PHASE[s.campaignPhase] || s.campaignPhase),
        h('span', '', `${WORD.step} ${s.campaign.step}`),
        h('span', 'sub', unitName('pilot', s)),
        h('span', '', `${WORD.level} ${s.campaign.level}`),
        h('span', '', `${s.campaign.coam.toLocaleString('en-US')} ${WORD.coam}`),
      );
    }
    return hdr;
  }

  function renderMap(s) {
    const box = h('div', 'panel map-wrap');
    const m = s.map;
    add(box, h('div', 'sec-title', `${WORD.map} (A–${String.fromCharCode(64 + m.cols)} × 1–${m.rows})`));
    const open = new Set(m.open);
    const hg = new Set(m.highGround);
    const grid = h('div', 'grid');
    grid.style.gridTemplateColumns = `28px repeat(${m.cols}, minmax(0, 1fr))`;

    // Column headers
    grid.append(h('div', 'cell-hdr', ''));
    for (let x = 0; x < m.cols; x++) grid.append(h('div', 'cell-hdr', String.fromCharCode(65 + x)));

    // Index units/markers by cell
    const byCell = new Map();
    const put = (area, node) => { if (!byCell.has(area)) byCell.set(area, []); byCell.get(area).push(node); };
    if (s.squad) {
      put(s.squad.pilot.area, h('span', 'badge b-pilot', s.squad.pilot.highGround ? 'P▲' : 'P'));
      for (const w of s.squad.wingmen) put(w.area, h('span', 'badge b-w', w.id));
    }
    if (s.enemies) {
      for (const mob of s.enemies.mobs) if (mob.alive) put(mob.area, h('span', 'badge b-mob', `M${mob.n}`));
      if (s.enemies.boss?.area) put(s.enemies.boss.area, h('span', 'badge b-boss', '★'));
    }
    for (const mk of s.markers) {
      put(mk.area, h('span', `badge b-mk${mk.done ? ' done' : ''}`, mk.done ? `${mk.id}✓` : `${mk.id}`));
    }

    for (let y = 0; y < m.rows; y++) {
      grid.append(h('div', 'cell-hdr', String(y + 1)));
      for (let x = 0; x < m.cols; x++) {
        const name = cellName(x, y);
        const isOpen = open.has(name);
        const isHg = hg.has(name);
        const c = h('div', `cell${!isOpen ? ' dark' : isHg ? ' hg' : ''}`);
        const tokens = byCell.get(name);
        if (tokens && tokens.length) {
          for (const tok of tokens) c.append(tok);
        } else {
          c.textContent = !isOpen ? '■' : isHg ? '▲' : '·';
        }
        grid.append(c);
      }
    }
    box.append(grid);
    const mkText = s.markers.map((mk) => `${mk.id} ${mk.area} ${mk.done ? '완료' : '진행'}`).join(' · ');
    add(box, add(h('div', 'legend'), h('span', '', WORD.legend), mkText ? h('span', '', mkText) : null));
    return box;
  }

  function renderPilotPanel(s) {
    const p = s.squad.pilot;
    const box = h('div', 'panel');
    const top = h('div', 'line');
    add(
      top,
      h('span', 'name', unitName('pilot', s)),
      h('span', 'area', `[${p.area}${p.highGround ? ' ▲' : ''}]`),
      h('span', 'sub', `${WORD.level} ${s.campaign.level}`),
      h('span', 'sub', `${s.campaign.coam.toLocaleString('en-US')} C`),
      p.retired ? h('span', 'pill retired', WORD.retired) : null,
    );
    box.append(top);

    const enRow = h('div', 'line');
    enRow.style.marginTop = '8px';
    const dice = h('span', 'dice');
    for (let i = 0; i < p.enMax; i++) {
      dice.append(i < p.enPool.length ? h('span', 'die', String(p.enPool[i])) : h('span', 'die empty', ''));
    }
    add(enRow, h('span', 'sub', `${WORD.enDice}:`), dice, h('span', 'sub', `(${p.enPool.length}/${p.enMax})`));
    box.append(enRow);

    const pg = h('div', 'parts-grid');
    for (const part of p.parts) {
      pg.append(add(h('div', 'part-row'), h('span', 'sub', PART[part.id] || part.id), chips(part.lines)));
    }
    box.append(pg);

    const wg = h('div', 'weapons');
    for (const w of p.weapons) {
      const item = h('div', `wpn${w.disabled ? ' off' : ''}`);
      const status = w.disabled ? WORD.disabled : w.used ? WORD.used : WORD.waiting;
      const ammo = w.ammoMax !== null ? `${WORD.ammo} ${w.ammoLeft}/${w.ammoMax}` : WORD.melee;
      add(item, h('span', 'slot', SLOT[w.slot] || w.slot), h('span', '', w.id), h('span', 'sub', `[${status}] ${ammo}`));
      wg.append(item);
    }
    box.append(wg);

    const sh = s.squad.shared;
    const shRow = h('div', 'sub');
    shRow.style.marginTop = '8px';
    shRow.textContent = `${WORD.supply}: ${SHARED.kits} ${sh.kits} · ${SHARED.refills} ${sh.refills} · ${SHARED.mentalLoad} ${sh.mentalLoad}`;
    box.append(shRow);
    return box;
  }

  function renderWingmenPanel(s) {
    const box = h('div', 'panel');
    box.append(h('div', 'sec-title', WORD.wingmen));
    for (const w of s.squad.wingmen) {
      const l = h('div', `line${w.retired ? ' dim' : ''}`);
      l.style.marginTop = '4px';
      add(
        l,
        h('span', 'name', unitName(w.id, s)),
        h('span', 'area', `[${w.area}${w.highGround ? ' ▲' : ''}]`),
        chips(w.lines),
        h('span', 'sub', w.retired ? WORD.retired : w.acted ? WORD.acted : WORD.waiting),
      );
      box.append(l);
    }
    return box;
  }

  function renderEnemiesPanel(s) {
    const box = h('div', 'panel');
    const mobs = s.enemies?.mobs || [];
    box.append(h('div', 'sec-title', `${WORD.enemies} (${WORD.alive} ${mobs.filter((m) => m.alive).length}/${mobs.length})`));
    for (const m of mobs) {
      const l = h('div', `line${m.alive ? '' : ' dim'}`);
      l.style.marginTop = '4px';
      add(l, h('span', 'name', mobLabel(m)), h('span', 'area', `[${m.area}${m.highGround ? ' ▲' : ''}]`), chips(m.lines));
      box.append(l);
    }
    const b = s.enemies?.boss;
    if (b) {
      const bb = h('div', 'boss-box');
      const head = h('div', 'line');
      add(head, h('span', 'name', `★ ${BOSS}`), h('span', 'area', `[${b.area ?? '?'}${b.highGround ? ' ▲' : ''}]`));
      if (b.baseEvasion !== null) head.append(h('span', 'sub', `${WORD.evasion} ${b.baseEvasion}${b.turnBonus ? ` (+${b.turnBonus})` : ''}`));
      bb.append(head);
      const pl = h('div', 'line');
      for (const part of b.parts) add(pl, h('span', 'sub', PART[part.id] || part.id), chips(part.lines));
      bb.append(pl);
      if (b.revealedFaces.length) bb.append(h('div', 'sub', b.revealedFaces.map((f) => `${f.face}→${PART[f.part] || f.part}`).join(' · ')));
      box.append(bb);
    }
    return box;
  }

  function renderDebrief(s) {
    const d = s.settlement;
    const box = h('div', 'panel debrief');
    add(
      box,
      h('div', d.success ? 'ok' : 'ng', d.success ? WORD.success : WORD.failure),
      add(
        h('div', 'stats'),
        h('span', '', `${WORD.total} ${d.rounds}${WORD.rounds}`),
        h('span', '', `${WORD.credit} ${d.credit >= 0 ? '+' : ''}${d.credit.toLocaleString('en-US')} ${WORD.coam}`),
        h('span', '', `${d.coam.toLocaleString('en-US')} ${WORD.coam}`),
        h('span', '', `${WORD.level} ${d.level}`),
      ),
      s.campaign.callsign ? h('div', 'pill', s.campaign.callsign) : null,
    );
    return box;
  }

  function renderGarageLeft(s) {
    const g = s.garage;
    const box = h('div', 'panel');
    box.append(h('div', 'sec-title', WORD.garageTitle));
    if (g) {
      const kv = (k, v) => add(h('div', 'kv'), h('span', 'sub', k), h('span', '', v));
      add(
        box,
        kv('직전 의뢰', `${g.lastTitle} — ${g.lastSuccess ? WORD.success : WORD.failure}`),
        kv('획득 크레딧', `+${g.lastCredit.toLocaleString('en-US')} ${WORD.coam}`),
        kv('복구 대상', `손상 부위 ${g.damagedParts} · 소모 탄약 ${g.spentAmmoLines}라인`),
        kv('소모품 복구', `${SHARED.kits} ${g.kitsUsed} · ${SHARED.refills} ${g.refillsUsed} · ${SHARED.mentalLoad} ${g.mentalLoadUsed}`),
        kv('윙맨 복구', `${g.wingmenRestored}기 전원 복구`),
      );
      const pt = h('div', 'sec-title');
      pt.style.marginTop = '16px';
      pt.textContent = WORD.garagePresets;
      box.append(pt);
      for (const pr of g.presets) {
        const card = h('div', `card-item${pr.selected ? ' sel' : ''}`);
        const head = h('div', 'line');
        add(head, h('span', `pill${pr.selected ? '' : ' dim'}`, pr.selected ? WORD.selected : WORD.standby), h('span', 'name', PRESET[pr.id] || pr.id), h('span', 'sub', `(${pr.id})`));
        card.append(head);
        if (pr.removedSlots.length) {
          card.append(h('div', 'sub', `비움 슬롯: ${pr.removedSlots.map((sl) => SLOT[sl] || sl).join(', ')}`));
        }
        box.append(card);
      }
    }
    return box;
  }

  function renderContractsLeft(s) {
    const c = s.contracts;
    const box = h('div', 'panel');
    box.append(h('div', 'sec-title', WORD.contractsTitle));
    if (c?.activeLead) {
      const lead = h('div', 'card-item');
      add(lead, h('div', 'sub', WORD.activeLead), h('div', '', c.activeLead.text));
      box.append(lead);
    }
    if (c && c.offers.length) {
      for (const o of c.offers) {
        const card = h('div', 'card-item');
        add(
          card,
          add(h('div', 'line'), h('span', 'pill cyan', SOURCE_TYPE[o.sourceType] || o.sourceType), h('span', 'name', o.title)),
          h('div', 'sub', o.briefKo),
        );
        box.append(card);
      }
    } else {
      box.append(h('div', 'sub', '준비된 의뢰가 아직 없습니다.'));
    }
    return box;
  }

  function renderCampaignRight(s) {
    const stack = h('div', 'col-stack');
    const recapBox = h('div', 'panel');
    recapBox.append(h('div', 'sec-title', WORD.recap));
    if (s.recap.length) {
      for (const line of s.recap) recapBox.append(h('div', 'recap-li', `· ${line}`));
    } else {
      recapBox.append(h('div', 'sub', '표시할 요약이 없습니다.'));
    }
    stack.append(recapBox);

    const oracleBox = h('div', 'panel');
    oracleBox.append(h('div', 'sec-title', WORD.oracle));
    if (s.oracle) {
      add(
        oracleBox,
        h('div', 'oracle-q', `Q: "${s.oracle.question}"`),
        h('div', 'sub', `확률: ${ORACLE_ODDS[s.oracle.odds] || s.oracle.odds} · 주사위 ${s.oracle.die}`),
        h('div', 'pill cyan', `결과: [${ORACLE_ANSWER[s.oracle.answer] || s.oracle.answer}]`),
      );
    } else {
      oracleBox.append(h('div', 'sub', '최근 오라클 응답이 없습니다.'));
    }
    stack.append(oracleBox);
    return stack;
  }

  function renderSubtitle(sub) {
    if (!sub) return null;
    const bar = h('div', `sub-bar${sub.priority === 'alert' ? ' alert' : ''}`);
    add(bar, h('span', 'sub-spk', SPEAKER[sub.speaker] || sub.speaker), h('div', 'sub-txt', sub.text));
    return bar;
  }

  function renderVote(v) {
    const closed = v.state === 'closed';
    const row = h('div', `vote-bar${closed ? ' closed' : ''}`);
    row.append(h('span', 'q', `🗳 ${WORD.vote}: ${v.question}`));
    const opts = h('div', 'opts');
    const total = Math.max(1, v.total);
    for (const o of v.options) {
      const win = closed && v.result && (v.result.winner === o.n || v.result.tied.includes(o.n));
      const b = h('div', `opt${win ? ' win' : ''}`);
      const bar = h('i');
      bar.style.width = `${v.total ? Math.round((o.count / total) * 100) : 0}%`;
      add(b, bar, h('span', '', `!${o.n} ${o.label} ${v.total ? Math.round((o.count / total) * 100) : 0}%`));
      opts.append(b);
    }
    row.append(opts);
    row.append(h('span', 't', closed ? resultText(v.result, v.options) : `${Math.max(0, Math.ceil((v.endsAt - (Date.now() + skew)) / 1000))}초`));
    return row;
  }

  function toastRow(s) {
    const t = s.toasts?.[s.toasts.length - 1];
    if (!t) { toastSeq = -1; return null; }
    if (t.seq !== toastSeq) { toastSeq = t.seq; toastUntil = Date.now() + TOAST_MS; armToast(); }
    return Date.now() < toastUntil ? h('div', 'toast-bar', t.text) : null;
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
    const sub = view?.visible ? view.subtitle : null;
    const compact = view?.layoutMode === 'compact';
    const live = s && !s.empty;
    if (!live && !v && !sub) { syncTimer(); return; }

    const rootWrap = h('div', 'rn-stage');
    const container = h('div', compact ? 'rn-compact' : 'rn-scene');

    if (live) {
      container.append(renderHeader(s));
      if (compact) {
        if (s.squad) {
          const r = h('div', 'line');
          add(r, h('span', 'name', unitName('pilot', s)), h('span', 'area', s.squad.pilot.area), h('span', 'sub', `EN ${s.squad.pilot.enPool.length}/${s.squad.pilot.enMax}`));
          container.append(r);
        } else if (s.recap?.length) {
          container.append(h('div', 'sub', s.recap[0]));
        }
      } else if (s.campaignPhase === 'in_mission') {
        if (s.attempt?.phase === 'SETTLED' && s.settlement) {
          container.append(renderDebrief(s));
        } else {
          const grid = h('div', 'main-combat');
          if (s.map) grid.append(renderMap(s));
          const right = h('div', 'col-stack');
          if (s.squad) {
            right.append(renderPilotPanel(s));
            right.append(renderWingmenPanel(s));
          }
          if (s.enemies) right.append(renderEnemiesPanel(s));
          grid.append(right);
          container.append(grid);
        }
      } else {
        const grid = h('div', 'main-campaign');
        grid.append(s.campaignPhase === 'garage' ? renderGarageLeft(s) : renderContractsLeft(s));
        grid.append(renderCampaignRight(s));
        container.append(grid);
      }
      const toast = toastRow(s);
      if (toast) container.append(toast);
    }

    const subEl = renderSubtitle(sub);
    if (subEl) container.append(subEl);
    if (v) container.append(renderVote(v));

    rootWrap.append(container);
    st.el.append(rootWrap);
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
    const isCampaign = typeof location !== 'undefined' && location.search.includes('demo=campaign');
    onState({
      v: 2,
      now,
      visible: true,
      status: 'connected',
      layoutMode: 'scene',
      state: isCampaign ? DEMO_CAMPAIGN : DEMO_COMBAT,
      subtitle: {
        id: 'demo.1',
        speaker: 'handler',
        text: isCampaign
          ? '정비 비용은 의뢰에 포함됩니다. 출격 전 무장을 확정하십시오.'
          : 'MT 3호기 외장 손상 확인. 고지대 사선을 확보하십시오.',
        priority: 'normal',
        at: now,
        expiresAt: now + 12000,
      },
      vote: {
        id: 1,
        state: 'open',
        question: isCampaign ? '다음 의뢰는?' : '다음 행동?',
        options: isCampaign
          ? [{ n: 1, label: '생성 의뢰', count: 12 }, { n: 2, label: '정규 의뢰', count: 8 }]
          : [{ n: 1, label: '돌파', count: 9 }, { n: 2, label: '고지대', count: 7 }, { n: 3, label: '마커', count: 4 }],
        total: 20,
        startedAt: now,
        endsAt: now + 18000,
      },
    });
  } else {
    kit.es().addEventListener('state', (e) => onState(e.data));
  }

  return {
    resize: () => st.resize(),
    unmount: () => { if (tick !== null) { window.clearInterval(tick); tick = null; } kit.unmount(); view = null; st.el.replaceChildren?.(); },
  };
}
