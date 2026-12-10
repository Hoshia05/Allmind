// Chat votes for the poker team: command parsing, one vote per viewer, and the winning action.
const COMMANDS = { '!체크': 'check', '!콜': 'call', '!폴드': 'fold', '!올인': 'allin' };
const RAISE_SIZES = { '2배': 'raise2x', '팟': 'raisepot' };

// '!레이즈' → raise, '!레이즈 2배' → raise2x, '!레이즈 팟' → raisepot, anything else → null
export function parseVote(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim().split(/\s+/);
  if (t.length === 1) return t[0] === '!레이즈' ? 'raise' : COMMANDS[t[0]] || null;
  if (t.length === 2 && t[0] === '!레이즈') return RAISE_SIZES[t[1]] || null;
  return null;
}

export class VoteBox {
  constructor(legal) {
    this.legal = new Set(legal);
    this.votes = new Map(); // viewer id → action
  }
  // true only when the vote changed something; false when the viewer has no id, the action is not legal right now (an earlier vote then stays) or it is the same vote again
  cast(uid, action) {
    if (!uid || !this.legal.has(action)) return false;
    const id = String(uid);
    if (this.votes.get(id) === action) return false;
    this.votes.set(id, action);
    return true;
  }
  get total() { return this.votes.size; }
  counts() {
    const out = {};
    for (const a of this.votes.values()) out[a] = (out[a] || 0) + 1;
    return out;
  }
}

// the most voted legal action; a tie at the top or no votes → the fallback ('passive': check, else call · 'checkfold': check, else fold)
export function resolveVote(counts, legal, fallback) {
  const live = Object.entries(counts).filter(([a, n]) => legal.includes(a) && n > 0).sort((a, b) => b[1] - a[1]);
  if (live.length && (live.length === 1 || live[0][1] > live[1][1])) return live[0][0];
  if (legal.includes('check')) return 'check';
  return fallback === 'checkfold' ? 'fold' : 'call';
}
