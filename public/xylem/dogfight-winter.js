// 공중전 겨울 테마 + 오퍼레이션 레드 노즈 (산타 1호기 호위) — the pure rules. No DOM, no imports.
// dogfight.layer.js runs the mission with these; tools/dev/test-dogfight-winter.mjs tests and balances the same code.
// Equal stats for everyone: nothing here can be bought.

export const SANTA_NAME = '산타 1호기 (RED-NOSE-01)';
export const SANTA_LIMIT = 75;          // seconds Santa has to be kept alive
export const SANTA_MIN_ESCORTS = 4;     // viewers + AI wingmen
export const SANTA_CMDS = Object.freeze(['!산타', '!산타호위', '!레드노즈', '!santa']);
export const BOSS_CMDS = Object.freeze(['!보스', '!보스전', '!boss']);
export const SANTA_WAVE_TIMES = Object.freeze([2, 20, 39, 57]);
export const SANTA_DROP_TIMES = Object.freeze([22, 48]);
export const BANDIT_NAMES = Object.freeze(['GRINCH', 'COAL-1', 'FROST', 'KRAMPUS', 'BLIZZARD', 'ICICLE', 'SLEET', 'SCROOGE']);

// one palette for contrails, aurora, snow clouds, sparkler flares and the HUD trim
export const WINTER_PALETTE = Object.freeze({
  hud: '#7fe3ff', crimson: '#ff5a6b', gold: '#ffd34d',
  contrail: 'rgba(170,225,255,', cloud: ['rgba(214,236,255,.62)', 'rgba(190,220,250,.4)', 'rgba(170,205,245,0)'],
  aurora: ['rgba(120,255,220,.40)', 'rgba(110,170,255,.22)', 'rgba(150,120,255,0)'],
  flare: ['255,226,140', '255,120,140', '140,230,255'],
  banditBody: '#1f4a35', banditTrim: '#ff5a6b',
});

// AWACS-style radio lines (해요체)
export const SANTA_RADIO = Object.freeze({
  queued: '🎄 다음 판은 오퍼레이션 레드 노즈 — 산타 1호기를 호위해요!',
  start: '🎅 산타 1호기 이륙! 75초 동안 지켜 주세요 — ESCORT!',
  wave: (n) => `⚠ 그린치 편대 ${n}파 접근 중!`,
  supplyDrop: '🎁 보급 투하! 체력 회복 + 특수무기 재장전',
  lowHp: '⚠ 산타 1호기 손상 심각 — 막아 주세요!',
  victory: '🎅 산타 1호기 배달 성공! 메리 크리스마스!',
  defeat: '💥 산타 1호기 추락… 작전 실패',
});

// ---------- round selection ----------
// the last order from the streamer / a manager wins; !산타 and !보스 exclude each other
export function queueSpecial(current, cmd) {
  if (SANTA_CMDS.includes(cmd)) return 'santa';
  if (BOSS_CMDS.includes(cmd)) return 'boss';
  return current;
}
export function resolveRoundKind({ nextSpecial, roundNo, bossEvery, teamsOn }) {
  if (nextSpecial === 'santa') return { kind: 'santa', nextSpecial: null };
  if (nextSpecial === 'boss' || (bossEvery && roundNo % bossEvery === 0)) return { kind: 'boss', nextSpecial: null };
  return { kind: teamsOn ? 'team' : 'solo', nextSpecial: null };
}

// ---------- mission numbers ----------
export const santaMaxHp = (escortCount) => 420 + 60 * escortCount;

const WAVE_BASE = [3, 4, 5, 6];
export function santaWaveSpec(waveIndex, escortCount) {
  const w = Math.max(0, Math.min(3, waveIndex | 0));
  const ace = w === 1 || w === 2;
  const count = WAVE_BASE[w] + Math.floor(escortCount / 2);
  // a wave's total toughness grows with the escort count (more jets, more to chew through) and with the wave number
  const total = (60 + 150 * escortCount) * (1 + 0.1 * (escortCount - 4) + 0.06 * Math.min(2, Math.max(0, escortCount - 4)) * Math.max(0, (12 - escortCount) / 6)) * (0.85 + 0.1 * w);
  return {
    count,
    hp: Math.round(total / count),
    ace,
    aceName: ace ? (w === 1 ? 'KRAMPUS' : 'GRINCH-1') : null,
    aceHp: ace ? 120 + 15 * escortCount : 0,
    maxActive: Math.min(12, 3 + escortCount),
  };
}

// a smooth figure-8 inside [260..W-260, 220..H-240]
export function santaPathTarget(t, W, H) {
  const ax = (W - 520) / 2, ay = (H - 460) / 2;
  return { x: W / 2 + ax * Math.sin(t * 0.13), y: (220 + (H - 240)) / 2 + ay * Math.sin(t * 0.26) };
}

const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export function pickEscortTarget(jet, bandits, santa) {
  const alive = bandits.filter((b) => b.alive);
  if (!alive.length) return null;
  if (jet.style === 'escort') {
    const onSanta = alive.filter((b) => b.target === santa);
    const pool = onSanta.length ? onSanta : alive;
    return pool.reduce((best, b) => (d2(b, santa) < d2(best, santa) ? b : best));
  }
  return alive.reduce((best, b) => (d2(b, jet) < d2(best, jet) ? b : best));
}

export function applySupplyDrop(allies) {
  let n = 0;
  for (const j of allies) if (j.alive) { j.hp = Math.min(100, j.hp + 25); j.spCd = 0; n++; }
  return n;
}

export function evalSantaOutcome({ roundT, santaLimit, santaAlive, aliveAllies }) {
  if (!santaAlive) return { won: false, reason: 'santa-down' };
  if (roundT >= santaLimit) return { won: true, reason: 'delivered' };
  if (aliveAllies <= 0) return { won: false, reason: 'escorts-down' };
  return null;
}

export function pickSantaMvp(allies) {
  return allies.slice().sort((a, b) => (b.santaDmg || 0) - (a.santaDmg || 0) || (b.kills || 0) - (a.kills || 0) || (b.hp || 0) - (a.hp || 0))[0] || null;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- headless balance model ----------
// A rate model of the same mission (not the canvas), fitted over 120 seeds so that an active chat (humans fire !미사일 / !특수 / !회피)
// delivers Santa about three rounds in four and an idle one about one in three, at 4, 6 and 12 escorts. `miss` is the share of damage
// that never lands (misses, overkill, flares), `luck` the round-to-round spread (weather, ace placement). The test keeps the bands honest.
// Half the escorts (at least one) are viewers; the rest are AI wingmen, one in four on 호위형.
export const SIM = Object.freeze({ dps: 8.7, humanBonus: 21.3, bonusExp: -0.2, banditDps: 4.26, onSantaShare: 0.9, idleHumanTaken: 1.15, activeHumanTaken: 0.75, engagePerEscort: 1.04, miss: 1.7, luckLo: 0.41, luckW: 1.48 });
export function simulateSantaRound({ seed, n, active, dt = 0.25, sim = SIM }) {
  const S = sim;
  const rnd = mulberry32(seed);
  const humans = Math.max(1, Math.floor(n / 2));
  const luck = S.luckLo + S.luckW * rnd(); // how hard this round's bandits come in: weather, ace placement, chat luck
  const escorts = Array.from({ length: n }, (_, i) => ({ hp: 100, human: i < humans, escort: i % 4 === 3, spCd: 6 + rnd() * 10 }));
  const santa = { hp: santaMaxHp(n), max: santaMaxHp(n) };
  const queue = [], field = [];
  let wave = 0, drop = 0, kills = 0, t = 0;
  while (t < SANTA_LIMIT) {
    t += dt;
    while (wave < SANTA_WAVE_TIMES.length && t >= SANTA_WAVE_TIMES[wave]) {
      const s = santaWaveSpec(wave, n);
      if (s.ace) queue.push({ hp: s.aceHp * S.miss, ace: true });
      for (let i = 0; i < s.count; i++) queue.push({ hp: s.hp * S.miss });
      wave++;
    }
    const cap = santaWaveSpec(Math.max(0, wave - 1), n).maxActive;
    while (queue.length && field.length < cap) field.push(queue.shift());
    while (drop < SANTA_DROP_TIMES.length && t >= SANTA_DROP_TIMES[drop]) { applySupplyDrop(escorts.map((e) => Object.assign(e, { alive: e.hp > 0 }))); drop++; }
    const live = escorts.filter((e) => e.hp > 0);
    if (!live.length) break;
    // escorts shoot
    let dmg = 0;
    for (const e of live) dmg += S.dps * (0.8 + 0.4 * rnd()) + (active && e.human ? S.humanBonus * Math.pow(4 / n, S.bonusExp) * (0.6 + 0.8 * rnd()) : 0);
    dmg *= dt;
    while (dmg > 0 && field.length) {
      const b = field[0];
      if (b.hp > dmg) { b.hp -= dmg; dmg = 0; } else { dmg -= b.hp; field.shift(); kills++; }
    }
    // bandits shoot
    const B = field.length;
    if (B) {
      const engaged = Math.min(B, live.length * S.engagePerEscort), free = B - engaged;
      const screen = 1 - Math.min(0.3, 0.1 * live.filter((e) => e.escort).length);
      santa.hp -= (free + engaged * 0.15) * S.banditDps * luck * S.onSantaShare * screen * dt;
      const each = (engaged * S.banditDps * luck * (1 - S.onSantaShare * 0.5) * dt) / live.length;
      for (const e of live) e.hp -= each * (e.human ? (active ? S.activeHumanTaken : S.idleHumanTaken) : 1);
    }
    if (santa.hp <= 0) return { won: false, reason: 'santa-down', t, kills, santaHp: 0 };
  }
  const alive = escorts.filter((e) => e.hp > 0).length;
  const out = evalSantaOutcome({ roundT: t, santaLimit: SANTA_LIMIT, santaAlive: santa.hp > 0, aliveAllies: alive }) || { won: false, reason: 'escorts-down' };
  return { ...out, t, kills, santaHp: Math.max(0, santa.hp) };
}
