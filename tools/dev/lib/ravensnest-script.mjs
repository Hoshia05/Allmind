// Mock Raven's Nest sender for the Allmind tests: builds envelopes of the M2 Snapshot Contract v1 (vault note
// "M2 Snapshot Contract v1") and a scripted run, briefing → battle → markers → AH12 → settlement. It does not import
// anything from the RavensNest repo; the golden files in tools/dev/fixtures/ravensnest/ are Builder A's, copied verbatim (not generated here)
import crypto from 'node:crypto';
import fs from 'node:fs';

export function canonicalJSON(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJSON).join(',')}]`;
  return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJSON(v[k])}`).join(',')}}`;
}
export const hashState = (state) => crypto.createHash('sha256').update(canonicalJSON(state), 'utf8').digest('hex').slice(0, 16);

export const T0 = 1765800000000;

export function envelope(state, { seq = 1, sentAt = T0 + seq * 1000, rollback = false } = {}) {
  return { v: 2, kind: 'snapshot', sentAt, seq, hash: hashState(state), rollback, state };
}
export function heartbeat(state, { seq = 1, sentAt = T0 + seq * 1000 } = {}) {
  return { v: 2, kind: 'heartbeat', sentAt, seq, hash: hashState(state) };
}
export const fileText = (env) => `${canonicalJSON(env)}\n`;

// ---------- states ----------
const part = (id, lines, maxPerLine, destroyed = false) => ({ id, lines, maxPerLine, destroyed });
const pilotParts = () => [part('head', [40], 40), part('core', [50, 50, 50], 50), part('arm_r', [40], 40), part('arm_l', [40], 40), part('legs', [40], 40)];
const weapons = () => [
  { id: 'RF-024', slot: 'R-ARM', used: false, ammoLeft: 8, ammoMax: 8, disabled: false },
  { id: 'BML-G1', slot: 'R-BACK', used: false, ammoLeft: 4, ammoMax: 4, disabled: false },
];
const wingman = (id, area, o = {}) => ({ id, area, highGround: false, lines: [50, 50, 50, 50, 50], maxPerLine: 50, movesLeft: 2, acted: false, retired: false, ...o });
const mob = (n, area, lines, o = {}) => ({ n, area, highGround: false, lines, maxPerLine: 20, alive: lines.some((x) => x > 0), ...o });
const bossParts = (core = [50, 50, 50], wing = [70]) => [part('core', core, 50, !core.some((x) => x > 0)), part('wing_r', wing, 70), part('wing_l', wing, 70), part('tail', [70], 70)];
const MAP = { cols: 6, rows: 6, open: ['B2', 'C3', 'C5', 'D3', 'D4', 'D6', 'E5', 'F3', 'F4'], highGround: ['F3'] };

export const EMPTY = {
  campaignPhase: 'contracts',
  empty: true,
  attempt: null,
  campaign: { coam: 125000, level: 11, callsign: null, step: 1, selectedBuild: 'stock' },
  map: null,
  squad: null,
  enemies: null,
  markers: [],
  order: [],
  activeTurn: null,
  pending: null,
  toasts: [],
  settlement: null,
  garage: null,
  contracts: null,
  oracle: null,
  recap: [],
};

function base(revision, o = {}) {
  return {
    campaignPhase: 'in_mission',
    empty: false,
    attempt: { id: 7, missionId: 'illegal-entry', sourceType: 'pack', phase: 'BATTLE', round: 1, revision },
    campaign: { coam: 125000, level: 11, callsign: null, step: 1, selectedBuild: 'stock' },
    map: MAP,
    squad: {
      pilot: { area: 'C3', highGround: false, retired: false, enPool: [3, 5, 2, 6], enMax: 5, parts: pilotParts(), weapons: weapons(), disabledReasons: [] },
      wingmen: [wingman('W1', 'D3'), wingman('W2', 'D4')],
      shared: { kits: 5, refills: 5, mentalLoad: 10, destructions: 0 },
    },
    enemies: { mobs: [mob(1, 'B2', [20, 20]), mob(3, 'C5', [20, 20]), mob(5, 'D6', [20, 20]), mob(7, 'F4', [20, 20])], mobsAnalyzed: false, boss: null },
    markers: [{ id: 1, area: 'B2', kind: 'standard', done: false }, { id: 2, area: 'C5', kind: 'standard', done: false }, { id: 3, area: 'E5', kind: 'standard', done: false }],
    order: [
      { unit: 'pilot', card: 'K♠', played: false, active: true },
      { unit: 'W1', card: '9♥', played: false, active: false },
      { unit: 'mobs', card: '7+', played: false, active: false },
      { unit: 'W2', card: '4♣', played: false, active: false },
    ],
    activeTurn: 'pilot',
    pending: null,
    toasts: [],
    settlement: null,
    garage: null,
    contracts: null,
    oracle: null,
    recap: [],
    ...o,
  };
}
const toast = (seq, kind, text) => ({ seq, kind, text });

export const BRIEFING = base(1, {
  attempt: { id: 7, missionId: 'illegal-entry', sourceType: 'pack', phase: 'BRIEFING', round: 0, revision: 1 },
  enemies: { mobs: [], mobsAnalyzed: false, boss: null }, order: [], activeTurn: null,
  toasts: [toast(1, 'phase', '브리핑 시작')],
});
export const BATTLE_START = base(2, { toasts: [toast(2, 'phase', '라운드 1 시작')] });
export const BATTLE_R1 = base(3, {
  pending: 'reaction',
  toasts: [toast(3, 'attack', 'RF-024 → MT #3 · 2히트 · 코어 파괴!'), toast(4, 'reaction', 'MT #1 공격 · 회피·QB 대기')],
});
const R2_MOBS = [mob(1, 'B2', [20, 20]), mob(3, 'C5', [0, 0]), mob(5, 'D6', [20, 20]), mob(7, 'F4', [20, 20])];
export const BATTLE_R2 = base(4, {
  attempt: { id: 7, missionId: 'illegal-entry', sourceType: 'pack', phase: 'BATTLE', round: 2, revision: 4 },
  enemies: { mobs: R2_MOBS, mobsAnalyzed: false, boss: null },
  markers: [{ id: 1, area: 'B2', kind: 'standard', done: true }, { id: 2, area: 'C5', kind: 'standard', done: false }, { id: 3, area: 'E5', kind: 'standard', done: false }],
  toasts: [toast(5, 'marker', '마커 1 완료')],
});
export const BATTLE_R3 = base(5, {
  attempt: { id: 7, missionId: 'illegal-entry', sourceType: 'pack', phase: 'BATTLE', round: 3, revision: 5 },
  enemies: { mobs: R2_MOBS.map((m) => ({ ...m, lines: m.n === 5 ? [0, 0] : m.lines, alive: m.n === 1 || m.n === 7 })), mobsAnalyzed: true, boss: null },
  markers: [{ id: 1, area: 'B2', kind: 'standard', done: true }, { id: 2, area: 'C5', kind: 'standard', done: true }, { id: 3, area: 'E5', kind: 'standard', done: true }, { id: 4, area: 'F3', kind: 'standard', done: false }],
  toasts: [toast(6, 'marker', '마커 3 완료'), toast(7, 'info', '새 목표 확인')],
});
const bossArrived = (revision, o = {}) => base(revision, {
  attempt: { id: 7, missionId: 'illegal-entry', sourceType: 'pack', phase: 'BATTLE', round: 4, revision },
  enemies: {
    mobs: [mob(1, 'B2', [20, 20]), mob(7, 'F4', [0, 0])], mobsAnalyzed: true,
    boss: { id: 'ah12', level: 9, area: 'F3', highGround: true, parts: bossParts(), turnBonus: 2, analyzed: false, baseEvasion: null, revealedFaces: [], ...(o.boss || {}) },
  },
  markers: [{ id: 1, area: 'B2', kind: 'standard', done: true }, { id: 2, area: 'C5', kind: 'standard', done: true }, { id: 3, area: 'E5', kind: 'standard', done: true }, { id: 4, area: 'F3', kind: 'standard', done: true }],
  order: [
    { unit: 'pilot', card: 'Q♦', played: false, active: true },
    { unit: 'boss', card: '10♣', played: false, active: false },
    { unit: 'W1', card: '6♥', played: false, active: false },
    { unit: 'W2', card: '3♠', played: false, active: false },
  ],
  toasts: o.toasts || [toast(8, 'phase', 'AH12 도착')],
});
export const AH12_ARRIVED = bossArrived(6);
export const AH12_ANALYZED = bossArrived(7, {
  boss: { analyzed: true, baseEvasion: 6, revealedFaces: [{ face: 2, part: 'core' }, { face: 5, part: 'wing_r' }] },
  toasts: [toast(9, 'check', 'AH12 해석 성공'), toast(10, 'attack', 'RF-024 → AH12 · 1히트 · 우익 명중')],
});
export const SETTLED = base(8, {
  attempt: { id: 7, missionId: 'illegal-entry', sourceType: 'pack', phase: 'SETTLED', round: 5, revision: 8 },
  campaign: { coam: 158300, level: 12, callsign: '레이븐', step: 1, selectedBuild: 'stock' },
  enemies: { mobs: [], mobsAnalyzed: true, boss: { id: 'ah12', level: 9, area: 'F3', highGround: true, parts: bossParts([0, 0, 0], [0]).map((p) => ({ ...p, lines: p.lines.map(() => 0), destroyed: true })), turnBonus: 2, analyzed: true, baseEvasion: 6, revealedFaces: [{ face: 2, part: 'core' }] } },
  markers: [{ id: 1, area: 'B2', kind: 'standard', done: true }, { id: 2, area: 'C5', kind: 'standard', done: true }, { id: 3, area: 'E5', kind: 'standard', done: true }, { id: 4, area: 'F3', kind: 'standard', done: true }],
  order: [], activeTurn: null, pending: null,
  toasts: [toast(11, 'phase', '임무 성공')],
  settlement: { success: true, rounds: 5, signedTotal: 33300, credit: 33300, coam: 158300, level: 12 },
});

// the scripted run the leak scan and the cross-process tests replay (revision order)
export const SCRIPT = [BRIEFING, BATTLE_START, BATTLE_R1, BATTLE_R2, BATTLE_R3, AH12_ARRIVED, AH12_ANALYZED, SETTLED];
// the first script index at which the boss, Marker 4 and the callsign may be shown (the arrival / the release)
export const BOSS_FROM = SCRIPT.indexOf(AH12_ARRIVED);
export const CALLSIGN_FROM = SCRIPT.indexOf(SETTLED);

// The golden files are Builder A's (RavensNest/test/fixtures/overlay/v2), copied verbatim: nothing here writes them.
export const FIXTURE_DIR = new URL('../fixtures/ravensnest/v2/', import.meta.url);
