// Raven's Nest → Xylem wire contract v1 (vault note "M2 Snapshot Contract v1"). Everything the bridge sends is untrusted here:
// every object is closed (an unknown key at any depth is an error), every string is length-limited plain text, every enum is closed.
// validateEnvelope(obj) → { ok: true, value } | { ok: false, path } where path is the JSON pointer of the first offending value ('' = the body itself).
// No pack text, no rule text: the Korean labels for the ids live in public/xylem/ravensnest-labels.js.
import crypto from 'node:crypto';

export const MAX_BODY = 65536;
export const STALE_MS = 45000;

export function canonicalJSON(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJSON).join(',')}]`;
  return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJSON(v[k])}`).join(',')}}`;
}
export const hashState = (state) => crypto.createHash('sha256').update(canonicalJSON(state), 'utf8').digest('hex').slice(0, 16);

const PHASES = ['BRIEFING', 'BATTLE', 'SERVICE', 'ENDING', 'FAILED', 'SETTLED'];
const PENDING = ['en_overflow', 'check_reroll', 'reaction', 'service'];
const UNITS = ['pilot', 'W1', 'W2'];
const PILOT_PARTS = ['head', 'core', 'arm_r', 'arm_l', 'legs'];
const BOSS_PARTS = ['core', 'wing_r', 'wing_l', 'tail'];
const TOAST_KINDS = ['attack', 'check', 'reaction', 'stagger', 'marker', 'phase', 'info'];

// ---- tiny closed-schema kit: each check returns null (fine) or the JSON pointer of the problem ----
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ptr = (p, k) => `${p}/${String(k).replaceAll('~', '~0').replaceAll('/', '~1')}`;
const int = (min, max) => (v, p) => (Number.isSafeInteger(v) && v >= min && v <= max ? null : p);
const bool = (v, p) => (typeof v === 'boolean' ? null : p);
const str = (max) => (v, p) => (typeof v === 'string' && v.length >= 1 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? null : p);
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
    for (const [k, f] of Object.entries(shape)) {
      if (!Object.hasOwn(v, k)) return ptr(p, k);
      const bad = f(v[k], ptr(p, k));
      if (bad) return bad;
    }
    for (const k of Object.keys(v)) if (!Object.hasOwn(shape, k)) return ptr(p, k);
    return null;
  };
}

const lines = arr(int(0, 999), 1, 8);
const area = str(4);
const part = (ids) => obj({ id: oneOf(ids), lines, maxPerLine: int(0, 999), destroyed: bool });
const count = int(0, 99999);

const pilot = (v, p) => {
  const bad = obj({
    area, highGround: bool, retired: bool, enPool: arr(int(1, 6), 0, 12), enMax: int(1, 12),
    parts: arr(part(PILOT_PARTS), 0, 5),
    weapons: arr(obj({ id: str(32), slot: str(16), used: bool, ammoLeft: nullable(count), ammoMax: nullable(count), disabled: bool }), 0, 6),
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
const state = obj({
  empty: bool,
  attempt: nullable(obj({ id: int(0, 2 ** 31), missionId: str(32), phase: oneOf(PHASES), round: int(0, 99), revision: int(0, 2 ** 31) })),
  campaign: obj({ coam: int(-(2 ** 40), 2 ** 40), level: int(1, 99), callsign: nullable(str(24)) }),
  squad: nullable(squad),
  enemies: nullable(enemies),
  markers: arr(obj({ id: oneOf([1, 2, 3, 4]), area, done: bool }), 0, 4),
  order: arr(obj({ unit: oneOf([...UNITS, 'boss', 'mobs']), card: str(4), played: bool, active: bool }), 0, 8),
  activeTurn: nullable(oneOf(UNITS)),
  pending: nullable(oneOf(PENDING)),
  toasts: arr(obj({ seq: int(0, 2 ** 31), kind: oneOf(TOAST_KINDS), text: str(120) }), 0, 5),
  settlement: nullable(obj({ success: bool, rounds: int(0, 99), signedTotal: int(-(2 ** 40), 2 ** 40), credit: int(-(2 ** 40), 2 ** 40), coam: int(-(2 ** 40), 2 ** 40), level: int(1, 99) })),
});

// rules that need two fields at once
function crossChecks(s, p) {
  if (s.empty) {
    if (s.attempt !== null) return ptr(p, 'attempt');
    if (s.squad !== null) return ptr(p, 'squad');
    if (s.enemies !== null) return ptr(p, 'enemies');
    if (s.settlement !== null) return ptr(p, 'settlement');
    if (s.pending !== null) return ptr(p, 'pending');
    if (s.activeTurn !== null) return ptr(p, 'activeTurn');
    for (const k of ['markers', 'order', 'toasts']) if (s[k].length) return ptr(p, k);
  } else if (s.attempt === null) return ptr(p, 'attempt');
  if (s.settlement !== null && s.attempt?.phase !== 'SETTLED') return ptr(p, 'settlement');
  const i = s.order.findIndex((o) => o.unit === 'boss');
  if (i >= 0 && !s.enemies?.boss) return ptr(ptr(ptr(p, 'order'), i), 'unit'); // no boss slot before the boss has arrived
  const b = s.enemies?.boss;
  if (b && !b.analyzed && b.baseEvasion !== null) return ptr(ptr(ptr(p, 'enemies'), 'boss'), 'baseEvasion'); // the hidden value must not exist before the analysis
  return null;
}

const envelope = (v, p) => {
  if (!isObj(v)) return p;
  if (v.v !== 1) return ptr(p, 'v');
  const head = { v: int(1, 1), kind: oneOf(['snapshot', 'heartbeat']), sentAt: int(0, 2 ** 53 - 1), seq: int(0, 2 ** 53 - 1), hash: (h, q) => (typeof h === 'string' && /^[0-9a-f]{16}$/.test(h) ? null : q) };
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
