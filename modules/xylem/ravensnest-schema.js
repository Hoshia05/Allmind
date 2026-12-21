// Raven's Nest → Xylem wire contract v2 (M4 Stream Mode Spec §1.3) + gm-line v1 (§2.1).
// Everything the bridge/GM sends is untrusted: every object is closed, every string is
// length-limited plain text (no control chars), every enum is closed.
// No pack text, no rule text: Korean display labels live in public/xylem/ravensnest-labels.js.
import crypto from 'node:crypto';

export const MAX_BODY = 65536;
export const MAX_GM_LINE_BODY = 1024;
export const GM_LINE_MAX_CHARS = 180;
export const STALE_MS = 45000;

export function canonicalJSON(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJSON).join(',')}]`;
  return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJSON(v[k])}`).join(',')}}`;
}
export const hashState = (state) => crypto.createHash('sha256').update(canonicalJSON(state), 'utf8').digest('hex').slice(0, 16);

const CAMPAIGN_PHASES = ['in_mission', 'garage', 'contracts'];
const SOURCE_TYPES = ['pack', 'generated'];
const BUILD_PRESETS = ['stock', 'light_shoulder'];
const MARKER_KINDS = ['required', 'optional', 'standard'];
const ORACLE_ODDS = ['unlikely', 'even', 'likely'];
const ORACLE_ANSWERS = ['yes', 'no'];
const PHASES = ['BRIEFING', 'BATTLE', 'SERVICE', 'ENDING', 'FAILED', 'SETTLED'];
const PENDING = ['en_overflow', 'check_reroll', 'reaction', 'service'];
const UNITS = ['pilot', 'W1', 'W2'];
const PILOT_PARTS = ['head', 'core', 'arm_r', 'arm_l', 'legs'];
const BOSS_PARTS = ['core', 'wing_r', 'wing_l', 'tail'];
const TOAST_KINDS = ['attack', 'check', 'reaction', 'stagger', 'marker', 'phase', 'info'];
const GM_SPEAKERS = ['handler', 'gm', 'system'];
const GM_EMOTIONS = ['normal', 'tense', 'calm'];
const GM_PRIORITIES = ['normal', 'alert'];

// ---- tiny closed-schema kit: returns null (ok) or JSON pointer of the first problem ----
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ptr = (p, k) => `${p}/${String(k).replaceAll('~', '~0').replaceAll('/', '~1')}`;
const int = (min, max) => (v, p) => (Number.isSafeInteger(v) && v >= min && v <= max ? null : p);
const bool = (v, p) => (typeof v === 'boolean' ? null : p);
const str = (max, min = 1) => (v, p) => (typeof v === 'string' && v.length >= min && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? null : p);
const oneOf = (list) => (v, p) => (list.includes(v) ? null : p);
const nullable = (f) => (v, p) => (v === null ? null : f(v, p));
const arr = (item, min, max) => (v, p) => {
  if (!Array.isArray(v) || v.length < min || v.length > max) return p;
  for (let i = 0; i < v.length; i++) { const bad = item(v[i], ptr(p, i)); if (bad) return bad; }
  return null;
};
function obj(shape) {
  return (v, p) => {
    if (!isObj(v)) return p;
    for (const k of Object.keys(v)) if (!Object.hasOwn(shape, k)) return ptr(p, k);
    for (const [k, f] of Object.entries(shape)) {
      if (!Object.hasOwn(v, k)) return ptr(p, k);
      const bad = f(v[k], ptr(p, k));
      if (bad) return bad;
    }
    return null;
  };
}

const lines = arr(int(0, 999), 1, 8);
const area = str(4);
const part = (ids) => obj({ id: oneOf(ids), lines, maxPerLine: int(0, 999), destroyed: bool });
const count = int(0, 99999);

const mapCheck = obj({
  cols: int(1, 16),
  rows: int(1, 16),
  open: arr(area, 0, 256),
  highGround: arr(area, 0, 256),
});

const pilot = (v, p) => {
  const bad = obj({
    area, highGround: bool, retired: bool, enPool: arr(int(1, 6), 0, 12), enMax: int(1, 12),
    parts: arr(part(PILOT_PARTS), 0, 5),
    weapons: arr(obj({ id: str(32), slot: str(16), used: bool, ammoLeft: nullable(count), ammoMax: nullable(count), disabled: bool }), 0, 6),
    disabledReasons: arr(str(48), 0, 8),
  })(v, p);
  if (bad) return bad;
  return v.enPool.length > v.enMax ? ptr(p, 'enPool') : null;
};

const squad = obj({
  pilot,
  wingmen: arr(obj({ id: oneOf(['W1', 'W2']), area, highGround: bool, lines, maxPerLine: int(0, 999), movesLeft: count, acted: bool, retired: bool }), 0, 2),
  shared: obj({ kits: count, refills: count, mentalLoad: count, destructions: count }),
});

const boss = obj({
  id: oneOf(['ah12']), level: int(1, 99), area: nullable(area), highGround: bool,
  parts: arr(part(BOSS_PARTS), 0, 4), turnBonus: int(-99, 99), analyzed: bool, baseEvasion: nullable(int(-99, 99)),
  revealedFaces: arr(obj({ face: oneOf([1, 2, 3, 4, 5, 6]), part: oneOf(BOSS_PARTS) }), 0, 6),
});

const enemies = obj({
  mobs: arr(obj({ n: int(1, 20), area, highGround: bool, lines, maxPerLine: int(0, 999), alive: bool }), 0, 20),
  mobsAnalyzed: bool, boss: nullable(boss),
});

const garage = obj({
  lastTitle: str(48, 0),
  lastSuccess: bool,
  lastCredit: int(0, 2 ** 40),
  damagedParts: int(0, 99),
  spentAmmoLines: int(0, 99),
  kitsUsed: int(0, 99),
  refillsUsed: int(0, 99),
  mentalLoadUsed: int(0, 99),
  wingmenRestored: int(0, 9),
  serviceCostCoam: int(0, 0),
  presets: arr(obj({ id: str(32), selected: bool, removedSlots: arr(str(16), 0, 4) }), 0, 4),
});

const contracts = obj({
  step: int(1, 999),
  ready: bool,
  offers: arr(obj({
    offerId: str(48),
    sourceType: oneOf(SOURCE_TYPES),
    contentId: str(32),
    title: str(48),
    briefKo: str(140),
  }), 0, 4),
  activeLead: nullable(obj({ leadId: str(32), text: str(140) })),
});

const oracle = obj({
  anchorId: str(48),
  question: str(100),
  odds: oneOf(ORACLE_ODDS),
  die: int(1, 6),
  answer: oneOf(ORACLE_ANSWERS),
});

const state = obj({
  campaignPhase: oneOf(CAMPAIGN_PHASES),
  empty: bool,
  attempt: nullable(obj({
    id: int(0, 2 ** 31),
    missionId: str(32),
    sourceType: oneOf(SOURCE_TYPES),
    phase: oneOf(PHASES),
    round: int(0, 99),
    revision: int(0, 2 ** 31),
  })),
  campaign: obj({
    coam: int(-(2 ** 40), 2 ** 40),
    level: int(1, 99),
    callsign: nullable(str(24)),
    step: int(1, 999),
    selectedBuild: oneOf(BUILD_PRESETS),
  }),
  map: nullable(mapCheck),
  squad: nullable(squad),
  enemies: nullable(enemies),
  markers: arr(obj({ id: int(1, 8), area, kind: oneOf(MARKER_KINDS), done: bool }), 0, 8),
  order: arr(obj({ unit: oneOf([...UNITS, 'boss', 'mobs']), card: str(4), played: bool, active: bool }), 0, 8),
  activeTurn: nullable(oneOf(UNITS)),
  pending: nullable(oneOf(PENDING)),
  toasts: arr(obj({ seq: int(0, 2 ** 31), kind: oneOf(TOAST_KINDS), text: str(120) }), 0, 5),
  settlement: nullable(obj({ success: bool, rounds: int(0, 99), signedTotal: int(-(2 ** 40), 2 ** 40), credit: int(-(2 ** 40), 2 ** 40), coam: int(-(2 ** 40), 2 ** 40), level: int(1, 99) })),
  garage: nullable(garage),
  contracts: nullable(contracts),
  oracle: nullable(oracle),
  recap: arr(str(120), 0, 5),
});

function crossChecks(s, p) {
  const b = s.enemies?.boss;
  if (b && !b.analyzed && b.baseEvasion !== null) return ptr(ptr(ptr(p, 'enemies'), 'boss'), 'baseEvasion');
  if (s.empty) {
    if (s.attempt !== null) return ptr(p, 'attempt');
    if (s.map !== null) return ptr(p, 'map');
    if (s.squad !== null) return ptr(p, 'squad');
    if (s.enemies !== null) return ptr(p, 'enemies');
    if (s.settlement !== null) return ptr(p, 'settlement');
    if (s.pending !== null) return ptr(p, 'pending');
    if (s.activeTurn !== null) return ptr(p, 'activeTurn');
    if (s.garage !== null) return ptr(p, 'garage');
    if (s.contracts !== null) return ptr(p, 'contracts');
    if (s.oracle !== null) return ptr(p, 'oracle');
    for (const k of ['markers', 'order', 'toasts', 'recap']) if (s[k].length) return ptr(p, k);
  }
  if (s.settlement !== null && s.attempt?.phase !== 'SETTLED') return ptr(p, 'settlement');
  if (s.garage !== null && s.campaignPhase !== 'garage') return ptr(p, 'garage');
  if (s.contracts !== null && s.campaignPhase !== 'contracts') return ptr(p, 'contracts');
  if (s.map !== null && s.campaignPhase !== 'in_mission') return ptr(p, 'map');
  const i = s.order.findIndex((o) => o.unit === 'boss');
  if (i >= 0 && !s.enemies?.boss) return ptr(ptr(ptr(p, 'order'), i), 'unit');
  return null;
}

const envelope = (v, p) => {
  if (!isObj(v)) return p;
  if (v.v !== 2) return ptr(p, 'v');
  const head = { v: int(2, 2), kind: oneOf(['snapshot', 'heartbeat']), sentAt: int(0, 2 ** 53 - 1), seq: int(0, 2 ** 53 - 1), hash: (h, q) => (typeof h === 'string' && /^[0-9a-f]{16}$/.test(h) ? null : q) };
  const shape = v.kind === 'snapshot' ? { ...head, rollback: bool, state } : v.kind === 'heartbeat' ? head : null;
  if (!shape) return ptr(p, 'kind');
  const bad = obj(shape)(v, p);
  if (bad) return bad;
  if (v.kind === 'snapshot') {
    const x = crossChecks(v.state, ptr(p, 'state'));
    if (x) return x;
    if (hashState(v.state) !== v.hash) return ptr(p, 'hash');
  }
  return null;
};

export function validateEnvelope(value) {
  const path = envelope(value, '');
  return path === null ? { ok: true, value } : { ok: false, path };
}

const gmLineShape = obj({
  v: int(1, 1),
  id: str(64),
  speaker: oneOf(GM_SPEAKERS),
  text: str(GM_LINE_MAX_CHARS),
  emotion: oneOf(GM_EMOTIONS),
  priority: oneOf(GM_PRIORITIES),
  sentAt: int(0, 2 ** 53 - 1),
});

export function validateGmLine(value) {
  const path = gmLineShape(value, '');
  return path === null ? { ok: true, value } : { ok: false, path };
}
