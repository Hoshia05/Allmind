// Chat votes and !벌칙 suggestion queue for Xylem Jurumarble.
// Pure, deterministic when an rng function is passed.

const DEFAULT_BAD_WORDS = [
  '씨발', '시발', 'ㅅㅂ', 'ㅆㅂ', '병신', 'ㅂㅅ', '개새끼', '좆', 'ㅈㄹ', '지랄',
  '미친놈', '미친년', '꺼져', '죽어', '자살', '느금', '엠창', 'fuck', 'shit', 'bitch',
];

const DRINK_WORDS = [
  '술', '소주', '맥주', '와인', '위스키', '보드카', '막걸리', '하이볼',
  '원샷', '반샷', '마시', '마셔', '건배', '한잔', '두잔', '세잔', '음주',
];

// any latin domain ending (never a decimal), common endings after a Korean name, or an IP address
const LINK = /(?:https?:|www\.|[a-z\d-]+\.(?:[a-z]{2,}|한국)|[\p{L}\p{N}-]+\.(?:com|net|org|kr|xyz)(?![a-z])|(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d))/iu;

// What a filter should read: full-width letters folded, invisible characters gone.
const readable = (s) => s.normalize('NFKC').replace(/[\p{Cc}\p{Cf}\p{M}\u115F\u1160\u3164]/gu, '').toLowerCase();
// Spaces, punctuation and symbols are dropped, so "f/u/c/k" reads as one word. Punctuation followed by a space after a
// word of two or more letters ends a phrase and is kept apart, so "다시, 발라드" is not read as one.
const squash = (s) => readable(s)
  .replace(/(?<=[\p{L}\p{N}]{2})[\p{P}\p{S}]+\s+/gu, '\n')
  .replace(/(?:(?!\n)\s|[\p{P}\p{S}])+/gu, '');
// 술 and 병 sit inside ordinary words (마술, 병아리): skip those words, and count 병 only as a bottle being counted or drunk
const NOT_DRINK = /마술|미술|예술|기술|수술|무술|검술|입술|술래/g;
const BOTTLE = /(?:^|[^가-힣])(?:\d+|[한두세네몇반]|다섯|여러)\s*병(?![아원사])|병\s*(?:째|나발|샷|비우|따(?!개))/;

export function parseChoice(text, maxOption = 6) {
  if (typeof text !== 'string') return null;
  const m = /^!([1-9])$/.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= maxOption ? n : null;
}

export function parsePenaltyCommand(text) {
  if (typeof text !== 'string') return null;
  const m = /^!벌칙\s+(.+)$/s.exec(text.trim());
  if (!m) return null;
  return m[1].replace(/\s+/g, ' ').trim();
}

export class VoteBox {
  constructor(options = []) {
    this.options = new Set(options);
    this.votes = new Map();
  }
  cast(uid, option) {
    if (!uid || !this.options.has(option)) return false;
    const key = String(uid);
    if (this.votes.get(key) === option) return false;
    this.votes.set(key, option);
    return true;
  }
  get total() { return this.votes.size; }
  counts() {
    const out = {};
    for (const o of this.options) out[o] = 0;
    for (const o of this.votes.values()) out[o] = (out[o] || 0) + 1;
    return out;
  }
}

export function resolveVote(counts, optionIds, rng = Math.random) {
  if (!optionIds.length) return null;
  let best = -1;
  let tied = [];
  for (const id of optionIds) {
    const n = Number(counts?.[id] || 0);
    if (n > best) { best = n; tied = [id]; }
    else if (n === best) tied.push(id);
  }
  if (tied.length === 1) return tied[0];
  const idx = Math.floor(rng() * tied.length);
  return tied[Math.max(0, Math.min(tied.length - 1, idx))];
}

export class PenaltyQueue {
  constructor({ maxLen = 40, maxSize = 50, badWords = DEFAULT_BAD_WORDS } = {}) {
    this.maxLen = maxLen;
    this.maxSize = maxSize;
    this.badWords = badWords.map(squash);
    this.items = []; // { id, uid, nick, text, at }
    this._seq = 1;
  }
  _hasBadWord(text) {
    const norm = squash(text);
    return this.badWords.some((w) => norm.includes(w));
  }
  _hasDrinkWord(text) {
    const norm = squash(text).replace(NOT_DRINK, ' ');
    return DRINK_WORDS.some((w) => norm.includes(w)) || BOTTLE.test(readable(text));
  }
  add(uid, nick, rawText, now = Date.now(), { sober = false } = {}) {
    const idKey = String(uid || '').trim();
    if (!idKey) return { ok: false, reason: '시청자 정보가 없어요' };
    const text = String(rawText || '').replace(/\s+/g, ' ').trim();
    if (!text) return { ok: false, reason: '벌칙 내용을 입력해 주세요' };
    if ([...text].length > this.maxLen) return { ok: false, reason: `벌칙은 ${this.maxLen}자까지예요` };
    if (this._hasBadWord(text)) return { ok: false, reason: '사용할 수 없는 단어가 포함되어 있어요' };
    if (LINK.test(readable(text))) return { ok: false, reason: '링크는 벌칙으로 등록할 수 없어요' };
    if (sober && this._hasDrinkWord(text)) return { ok: false, reason: '무알콜 모드에서는 음주 관련 벌칙을 등록할 수 없어요' };

    // One active suggestion per viewer: replace existing entry instead of duplicating.
    const existingIdx = this.items.findIndex((it) => it.uid === idKey);
    if (existingIdx >= 0) this.items.splice(existingIdx, 1);
    else if (this.items.length >= this.maxSize) return { ok: false, reason: '벌칙 대기열이 가득 찼어요' };

    const entry = {
      id: `pq-${this._seq++}`,
      uid: idKey,
      nick: String(nick || '익명').slice(0, 24),
      text,
      at: now,
    };
    this.items.push(entry);
    return { ok: true, entry };
  }
  remove(id) {
    const idx = this.items.findIndex((it) => it.id === id);
    if (idx < 0) return false;
    this.items.splice(idx, 1);
    return true;
  }
  clear() {
    this.items = [];
  }
  purgeDrinkWords() {
    this.items = this.items.filter((it) => !this._hasDrinkWord(it.text));
  }
  list() {
    return this.items.map((it) => ({ ...it }));
  }
  pickThree(rng = Math.random, { sober = false } = {}) {
    const source = sober ? this.items.filter((it) => !this._hasDrinkWord(it.text)) : this.items;
    if (source.length <= 3) return source.map((it) => ({ ...it }));
    const pool = [...source];
    const out = [];
    for (let i = 0; i < 3 && pool.length; i++) {
      const idx = Math.floor(rng() * pool.length);
      const clamped = Math.max(0, Math.min(pool.length - 1, idx));
      out.push({ ...pool.splice(clamped, 1)[0] });
    }
    return out;
  }
}
