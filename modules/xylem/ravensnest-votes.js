// Raven's Nest advisory votes: Chzzk chat !1..!4 only. A vote never writes anywhere: chat can only change bounded counts,
// and a result is a recommendation Stan reads out loud. One vote per supplied uid and window (not "per human": Chzzk supplies the uid).
export const SEC_MIN = 10;
export const SEC_MAX = 120;
export const QUESTION_MAX = 40;
export const OPTION_MAX = 24;

export const PRESETS = [
  { id: 'tactics', name: '⚔️ 전술 추천', sec: 30, question: '다음 행동은?', options: ['정면 돌파', '고지대 점령', '마커 조사', '정비·보급'] },
  { id: 'target', name: '🎯 타겟 추천', sec: 20, question: '누구를 노릴까?', options: null }, // up to four live enemies, filled in by ravensnest.js
  { id: 'style', name: '🎭 작전 스타일', sec: 30, question: '작전 스타일은?', options: ['과감하게 돌격', '신중하게 정찰', '윙맨 엄호'] },
  { id: 'either', name: '🧭 이지선다', sec: 30, question: '어느 쪽으로 갈까?', options: ['A', 'B'] },
];

// '!1'..'!4' and '!투표 1'..'!투표 4'; every other text → null (free text is dropped here and never stored or shown)
export function parseVote(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim().split(/\s+/);
  if (t.length === 1) return /^!([1-4])$/.test(t[0]) ? Number(t[0][1]) : null;
  if (t.length === 2 && t[0] === '!투표') return /^[1-4]$/.test(t[1]) ? Number(t[1]) : null;
  return null;
}

// Only plain chat counts: never a donation or subscription line, a hidden line, a streamer line, a test uid or a line without a uid.
export function eligible(m) {
  return !!m && m.kind === 'chat' && !m.hidden && !!m.uid && !String(m.uid).startsWith('test:') && m.role !== 'streamer';
}

export class VoteBox {
  constructor(options) {
    this.n = options;
    this.votes = new Map(); // uid → 1..n
  }
  // true when the vote changed something
  cast(uid, choice) {
    if (!uid || !Number.isInteger(choice) || choice < 1 || choice > this.n) return false;
    const id = String(uid);
    if (this.votes.get(id) === choice) return false;
    this.votes.set(id, choice);
    return true;
  }
  get total() { return this.votes.size; }
  counts() {
    const out = new Array(this.n).fill(0);
    for (const c of this.votes.values()) out[c - 1]++;
    return out;
  }
}

// { kind: 'winner' | 'tie' | 'none', winner: 1..n | null, tied: [1..n], total }; every voter weighs the same
export function resolveVote(counts) {
  const total = counts.reduce((a, b) => a + b, 0);
  const top = Math.max(0, ...counts);
  if (top === 0) return { kind: 'none', winner: null, tied: [], total };
  const lead = counts.map((c, i) => (c === top ? i + 1 : 0)).filter(Boolean);
  return lead.length === 1 ? { kind: 'winner', winner: lead[0], tied: [], total } : { kind: 'tie', winner: null, tied: lead, total };
}

const plain = (v) => String(v).replace(/[\t\n\r]/g, ' ').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();

// what Stan typed → a vote spec, or an Error with a Korean message
export function cleanSpec({ question, options, sec }) {
  if (typeof question !== 'string') throw new Error('질문을 적어 주세요');
  const q = plain(question);
  if (!q) throw new Error('질문을 적어 주세요');
  if (q.length > QUESTION_MAX) throw new Error(`질문은 ${QUESTION_MAX}자까지예요`);
  if (!Array.isArray(options) || options.length < 2 || options.length > 4) throw new Error('선택지는 2~4개예요');
  const opts = options.map((o) => (typeof o === 'string' ? plain(o) : ''));
  if (opts.some((o) => !o)) throw new Error('선택지를 모두 적어 주세요');
  if (opts.some((o) => o.length > OPTION_MAX)) throw new Error(`선택지는 ${OPTION_MAX}자까지예요`);
  const s = Math.round(Number(sec));
  if (!Number.isFinite(s) || s < SEC_MIN || s > SEC_MAX) throw new Error(`시간은 ${SEC_MIN}~${SEC_MAX}초예요`);
  return { question: q, options: opts, sec: s };
}
