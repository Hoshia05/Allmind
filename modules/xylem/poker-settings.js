// Poker settings and named presets (saved in data/poker.json, so they travel with the settings export).
// Every rule is a setting; a change applies from the next hand, never mid-hand (poker.js reads a fresh copy per hand).
import { loadState, saveState } from './host.js';
import { DEFAULT_FELT, feltId } from '../../public/xylem/poker-felt.js';

// a preset holds rules; the test switch is never one of them
const rules = (v) => { const { friendTest, ...r } = clean(v); return r; };

export const DEFAULTS = {
  betting: 'fixed',       // 'fixed' (fixed limit) | 'nolimit' (no limit with preset sizes: 2배, 팟, 올인)
  maxRaises: 4,           // fixed limit: raises per street, 1-6
  stack: 1000,            // starting chips for each side (a session's chips reset)
  sb: 10,
  bb: 20,
  voteSec: 20,            // chat's vote window, 5-60 s
  fallback: 'passive',    // tie or no votes: 'passive' (check, else call) | 'checkfold' (check, else fold)
  endMode: 'either',      // 'hands' | 'bust' | 'either'
  hands: 10,
  reward: 'none',         // 'none' | 'tts' | 'sound' | 'both' (for the session winner; play-money only, nothing of value)
  rewardText: '',
  rewardSound: '',
  notices: true,          // chat notices (hand start, chat's decision, result)
  teamPage: true,         // false = no public listener, chat plays blind
  friendTest: false,      // test mode: one friend votes with buttons on the team page (POST <link>vote); applies at once, never part of a preset's rules
  sound: { on: true, volume: 35 }, // overlay sound effects, volume 0-100; applies at once
  felt: DEFAULT_FELT,     // table color (public/xylem/poker-felt.js); applies at once
  showQr: true,           // show join QR code on OBS overlay; applies at once
};
const BETTING = ['fixed', 'nolimit'];
const FALLBACKS = ['passive', 'checkfold'];
const END_MODES = ['hands', 'bust', 'either'];
const REWARDS = ['none', 'tts', 'sound', 'both'];
const MAX_PRESETS = 20;
const NAME_MAX = 20;

const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
// an emptied field is "not given", not zero: the old value stays
const NUMBERS = ['maxRaises', 'stack', 'sb', 'bb', 'voteSec', 'hands'];
const blank = (v) => v === null || (typeof v === 'string' && !v.trim());
const bool = (v, d) => (v === undefined ? d : !!v);

export function clean(input, old = DEFAULTS) {
  const s = { ...old, ...(input || {}) };
  for (const k of NUMBERS) if (blank(s[k])) s[k] = old[k];
  const sound = { ...old.sound, ...input?.sound };
  if (blank(sound.volume)) sound.volume = old.sound.volume;
  const bb = num(s.bb, 2, 100000, DEFAULTS.bb);
  const sb = Math.min(num(s.sb, 1, 100000, DEFAULTS.sb), bb);
  return {
    betting: BETTING.includes(s.betting) ? s.betting : DEFAULTS.betting,
    maxRaises: num(s.maxRaises, 1, 6, DEFAULTS.maxRaises),
    stack: num(s.stack, bb * 2, 10_000_000, Math.max(DEFAULTS.stack, bb * 2)),
    sb,
    bb,
    voteSec: num(s.voteSec, 5, 60, DEFAULTS.voteSec),
    fallback: FALLBACKS.includes(s.fallback) ? s.fallback : DEFAULTS.fallback,
    endMode: END_MODES.includes(s.endMode) ? s.endMode : DEFAULTS.endMode,
    hands: num(s.hands, 1, 500, DEFAULTS.hands),
    reward: REWARDS.includes(s.reward) ? s.reward : DEFAULTS.reward,
    rewardText: String(s.rewardText ?? '').trim().slice(0, 100),
    rewardSound: String(s.rewardSound ?? '').slice(0, 200),
    notices: bool(s.notices, DEFAULTS.notices),
    teamPage: bool(s.teamPage, DEFAULTS.teamPage),
    friendTest: bool(s.friendTest, DEFAULTS.friendTest),
    sound: { on: bool(sound.on, DEFAULTS.sound.on), volume: num(sound.volume, 0, 100, DEFAULTS.sound.volume) },
    felt: feltId(s.felt),
    showQr: bool(s.showQr, DEFAULTS.showQr),
  };
}

const BUILTIN = () => ({
  '정석': rules(DEFAULTS),
  '빠른 판': rules({ ...DEFAULTS, stack: 400, sb: 20, bb: 40, voteSec: 10, hands: 5 }),
});
const cleanName = (n) => String(n ?? '').trim().slice(0, NAME_MAX);

// https://host[:port][/path] only: no credentials, query or fragment; what Stan's tunnel answers on
export function cleanPublicUrl(v) {
  let u;
  try { u = new URL(String(v || '').trim()); } catch { return ''; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return '';
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
}

export class PokerStore {
  constructor() {
    const st = loadState('poker', {});
    const presets = {};
    if (st.presets && typeof st.presets === 'object') {
      for (const [name, v] of Object.entries(st.presets).slice(0, MAX_PRESETS)) {
        const n = cleanName(name);
        if (n && !(n in presets)) presets[n] = rules(v);
      }
    }
    this.presets = Object.keys(presets).length ? presets : BUILTIN();
    this.defaultName = cleanName(st.defaultName) in this.presets ? cleanName(st.defaultName) : Object.keys(this.presets)[0];
    this.settings = { ...clean(st.settings ?? this.presets[this.defaultName]), friendTest: false }; // the test switch never comes back from a file or a preset
    this.activeName = cleanName(st.activeName) in this.presets ? cleanName(st.activeName) : this.defaultName;
    this.publicUrl = cleanPublicUrl(st.publicUrl);
  }

  _save() {
    const { friendTest, ...settings } = this.settings; // the test switch is never written (it is never read back either)
    saveState('poker', { settings, presets: this.presets, defaultName: this.defaultName, activeName: this.activeName, publicUrl: this.publicUrl });
  }
  presetNames() { return Object.keys(this.presets); }
  preset(name) { return this.presets[name] ? { ...this.presets[name] } : null; }

  update(input) { this.settings = clean(input, this.settings); this._save(); return this.settings; }
  savePreset(name) {
    const n = cleanName(name);
    if (!n) throw new Error('프리셋 이름을 적어 주세요');
    if (!(n in this.presets) && Object.keys(this.presets).length >= MAX_PRESETS) throw new Error(`프리셋은 ${MAX_PRESETS}개까지 만들 수 있어요`);
    this.presets[n] = rules(this.settings);
    this.activeName = n;
    this._save();
    return n;
  }
  loadPreset(name) {
    const p = this.presets[cleanName(name)];
    if (!p) throw new Error('그 프리셋이 없어요');
    this.settings = clean({ ...p, sound: this.settings.sound, felt: this.settings.felt, showQr: this.settings.showQr, friendTest: this.settings.friendTest }); // look, sound and the test switch aren't rules
    this.activeName = cleanName(name);
    this._save();
    return this.settings;
  }
  deletePreset(name) {
    const n = cleanName(name);
    if (!this.presets[n]) throw new Error('그 프리셋이 없어요');
    if (Object.keys(this.presets).length <= 1) throw new Error('마지막 프리셋은 지울 수 없어요');
    delete this.presets[n];
    if (this.defaultName === n) this.defaultName = Object.keys(this.presets)[0];
    if (this.activeName === n) this.activeName = this.defaultName;
    this._save();
  }
  setDefault(name) {
    const n = cleanName(name);
    if (!this.presets[n]) throw new Error('그 프리셋이 없어요');
    this.defaultName = n;
    this._save();
  }
  setPublicUrl(v) {
    const url = cleanPublicUrl(v);
    if (!url && String(v ?? '').trim()) throw new Error('주소가 올바르지 않아요. https://로 시작하게 적어 주세요 (저장된 주소는 그대로예요)');
    this.publicUrl = url;
    this._save();
    return url;
  }
}
