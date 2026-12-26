// Settings, presets, validation and JSON import/export helpers for Xylem Jurumarble.
import { DEFAULT_BOARD, CHANCE_DECK, toSober, validateBoard } from './jurumarble-boards.js';

const CHANCE_KINDS = ['move', 'goto', 'swap', 'pass', 'allDrink', 'pick', 'mission'];
const AMOUNTS = ['sip', 'glass', 'shot'];

export function validateChanceDeck(deck) {
  const errors = [];
  if (!Array.isArray(deck) || deck.length < 1) return ['찬스 카드가 1장 이상 필요합니다.'];
  const ids = new Set();
  for (let i = 0; i < deck.length; i++) {
    const c = deck[i];
    if (!c || typeof c !== 'object') { errors.push(`${i}번 카드가 비어 있습니다.`); continue; }
    if (!c.id || ids.has(c.id)) errors.push(`${i}번 카드 id가 없거나 중복됩니다.`);
    else ids.add(c.id);
    if (typeof c.text !== 'string' || !c.text.trim()) errors.push(`${i}번 카드 문구가 비어 있습니다.`);
    const e = c.effect;
    if (!e || !CHANCE_KINDS.includes(e.kind)) errors.push(`${i}번 카드 effect.kind가 잘못되었습니다.`);
    if (e?.kind === 'move' && (!Number.isInteger(e.steps) || e.steps === 0 || e.steps < -6 || e.steps > 6)) errors.push(`${i}번 카드 move.steps는 -6~6 (0 제외) 정수여야 합니다.`);
    if (e?.kind === 'goto' && (!Number.isInteger(e.index) || e.index < 0 || e.index > 27)) errors.push(`${i}번 카드 goto.index는 0~27 정수여야 합니다.`);
    if (e?.kind === 'allDrink' && !AMOUNTS.includes(e.amount)) errors.push(`${i}번 카드 allDrink.amount가 잘못되었습니다.`);
    if (e?.kind === 'allDrink' && (typeof c.soberText !== 'string' || !c.soberText.trim())) errors.push(`${i}번 마시기 카드에 soberText가 없습니다.`);
  }
  return errors;
}

export const PLAYER_COLORS = ['#ff6b6b', '#4fc3f7', '#5be37d', '#ffd34d', '#b388ff', '#ff9f43'];
export const FX_LEVELS = ['off', 'normal', 'fancy'];
export const PRESET_MODES = ['mixed', 'sober', 'custom'];
export const END_CONDITIONS = ['manual', 'laps', 'rounds'];

const num = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

export function defaultPlayers() {
  return [
    { id: 'p1', name: '호시아', color: PLAYER_COLORS[0] },
    { id: 'p2', name: '게스트 1', color: PLAYER_COLORS[1] },
    { id: 'p3', name: '게스트 2', color: PLAYER_COLORS[2] },
  ];
}

export function cloneJson(v) {
  return JSON.parse(JSON.stringify(v));
}

export function defaultSettings() {
  return {
    fx: 'normal', // off (끔) | normal (보통) | fancy (화려)
    mode: 'mixed', // mixed (혼합) | sober (무알콜) | custom (커스텀)
    voteSec: 20,
    endCondition: 'manual', // manual | laps | rounds
    endValue: 3,
    chatEnabled: true,
    noticesEnabled: true,
    penaltyMaxLen: 40,
    players: defaultPlayers(),
    customBoard: cloneJson(DEFAULT_BOARD),
    chanceDeck: cloneJson(CHANCE_DECK),
    donationEffects: {
      enabled: false, // OFF by default (Stan override guardrail)
      paused: false,
      allowGuestTarget: false, // OFF by default -> Stan only (player 0)
      maxPerGame: 5,
      effects: {
        reroll: { enabled: false, minAmount: 5000, cooldownSec: 60 },
        oneshot: { enabled: false, minAmount: 10000, cooldownSec: 60 },
        chance: { enabled: false, minAmount: 3000, cooldownSec: 60 },
      },
    },
  };
}

function cleanPlayers(list) {
  const raw = Array.isArray(list) ? list : defaultPlayers();
  const items = raw.slice(0, 6);
  const ownId = (p) => String(p?.id || '').slice(0, 16);
  // Explicit ids are reserved first, so a filled-in id never takes one that appears later in the list.
  const reserved = new Set(items.map(ownId).filter(Boolean));
  const used = new Set();
  const claim = (own, i) => {
    let id = own;
    if (!id || used.has(id)) {
      id = `p${i + 1}`;
      for (let n = 1; used.has(id) || reserved.has(id); n++) id = `p${n}`;
    }
    used.add(id);
    return id;
  };
  const out = items.map((p, i) => ({
    id: claim(ownId(p), i),
    name: String(p?.name || '').trim().slice(0, 16) || `참가자 ${i + 1}`,
    color: /^#[0-9a-f]{6}$/i.test(p?.color || '') ? p.color : PLAYER_COLORS[i % PLAYER_COLORS.length],
  }));
  while (out.length < 2) {
    const i = out.length;
    out.push({ id: claim('', i), name: i === 0 ? '호시아' : `참가자 ${i + 1}`, color: PLAYER_COLORS[i % PLAYER_COLORS.length] });
  }
  return out;
}

function cleanEffectCfg(raw, fallback) {
  return {
    enabled: raw?.enabled === undefined ? fallback.enabled : !!raw.enabled,
    minAmount: Math.round(num(raw?.minAmount, 100, 10_000_000, fallback.minAmount)),
    cooldownSec: Math.round(num(raw?.cooldownSec, 10, 3600, fallback.cooldownSec)),
  };
}

export function cleanSettings(input, prev = defaultSettings()) {
  const base = prev || defaultSettings();
  const s = { ...base, ...(input || {}) };
  const dBase = base.donationEffects || defaultSettings().donationEffects;
  const dIn = s.donationEffects || {};
  const eBase = dBase.effects || defaultSettings().donationEffects.effects;
  const eIn = dIn.effects || {};

  let customBoard = base.customBoard || cloneJson(DEFAULT_BOARD);
  if (input?.customBoard) {
    const errs = validateBoard(input.customBoard);
    if (errs.length) throw new Error(errs[0]);
    customBoard = cloneJson(input.customBoard);
  }
  let chanceDeck = base.chanceDeck || cloneJson(CHANCE_DECK);
  if (input?.chanceDeck) {
    const errs = validateChanceDeck(input.chanceDeck);
    if (errs.length) throw new Error(errs[0]);
    chanceDeck = cloneJson(input.chanceDeck);
  }

  return {
    fx: FX_LEVELS.includes(s.fx) ? s.fx : 'normal',
    mode: PRESET_MODES.includes(s.mode) ? s.mode : 'mixed',
    voteSec: Math.round(num(s.voteSec, 5, 120, 20)),
    endCondition: END_CONDITIONS.includes(s.endCondition) ? s.endCondition : 'manual',
    endValue: Math.round(num(s.endValue, 1, 20, 3)),
    chatEnabled: s.chatEnabled !== false,
    noticesEnabled: s.noticesEnabled !== false,
    penaltyMaxLen: Math.round(num(s.penaltyMaxLen, 10, 60, 40)),
    players: cleanPlayers(s.players),
    customBoard,
    chanceDeck,
    donationEffects: {
      enabled: !!dIn.enabled,
      paused: !!dIn.paused,
      allowGuestTarget: !!dIn.allowGuestTarget,
      maxPerGame: Math.round(num(dIn.maxPerGame, 1, 50, dBase.maxPerGame)),
      effects: {
        reroll: cleanEffectCfg(eIn.reroll, eBase.reroll),
        oneshot: cleanEffectCfg(eIn.oneshot, eBase.oneshot),
        chance: cleanEffectCfg(eIn.chance, eBase.chance),
      },
    },
  };
}

export function activeBoardFor(settings) {
  if (settings.mode === 'sober') return toSober(settings.customBoard || DEFAULT_BOARD);
  if (settings.mode === 'custom') return cloneJson(settings.customBoard || DEFAULT_BOARD);
  return cloneJson(DEFAULT_BOARD);
}

export function exportPack(settings) {
  return {
    version: 1,
    board: cloneJson(settings.customBoard || DEFAULT_BOARD),
    chanceDeck: cloneJson(settings.chanceDeck || CHANCE_DECK),
  };
}

export function validateImportPack(data) {
  if (!data || typeof data !== 'object') return { ok: false, errors: ['JSON 형식이 올바르지 않습니다.'] };
  const board = data.board || (Array.isArray(data.tiles) ? data : null);
  const deck = data.chanceDeck;
  const errors = [];
  if (board) errors.push(...validateBoard(board));
  if (deck !== undefined) errors.push(...validateChanceDeck(deck));
  if (!board && deck === undefined) errors.push('가져올 보드(board)나 찬스 카드(chanceDeck)가 없습니다.');
  if (errors.length) return { ok: false, errors };
  return { ok: true, board: board ? cloneJson(board) : null, chanceDeck: deck ? cloneJson(deck) : null };
}
