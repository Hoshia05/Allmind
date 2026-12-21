// Poker overlay effects: the pure part. Which effects a change of the overlay's public feed starts, and the small helpers the layer
// uses for them. It reads public fields only (the feed never carries a hole card before the showdown), so a hidden card can't
// be animated. The layer (poker.layer.js) owns the DOM and the timers.
export const FX_LEVELS = ['off', 'normal', 'fancy']; // 끔 / 보통 / 화려
export const FX_DEFAULT = 'fancy';
export const fxLevel = (v) => (FX_LEVELS.includes(v) ? v : FX_DEFAULT);

export const PARTICLE_CAP = 90; // the only particle canvas never holds more than this
export const ROLL_MS = 600;

// the pot number counting from the old value to the new one (t = 0..1), ease-out, exact at the end
export function rollValue(from, to, t) {
  if (!(t > 0)) return from;
  if (t >= 1) return to;
  const e = 1 - (1 - t) ** 3;
  return Math.round(from + (to - from) * e);
}

export function winText(e) {
  if (e.split) return '무승부';
  return e.reveal && e.hand ? `${e.hand}!` : '승리!';
}

const broke = (s) => !!s && (s.team === 0 || s.stan === 0);

export function fxEvents(prev, next) {
  if (!prev || !next || next.phase === 'idle' || !next.hasHand || next.session?.reason === 'error') return [];
  const out = [];
  const newHand = next.handNo !== prev.handNo;
  if (newHand) out.push({ type: 'deal', handNo: next.handNo });
  const from = newHand ? 0 : prev.board?.length || 0;
  const to = next.board?.length || 0;
  if (to > from) out.push({ type: 'board', from, to });
  if (!newHand && next.actionNo !== prev.actionNo && (next.last?.action === 'allin' || (broke(next.stacks) && !broke(prev.stacks)))) {
    out.push({ type: 'allin', actor: next.last?.actor || null });
  }
  const potFrom = newHand ? 0 : prev.pot || 0;
  if ((next.pot || 0) !== potFrom) out.push({ type: 'pot', from: potFrom, to: next.pot || 0 });
  const r = next.result;
  if (r && (newHand || !prev.result)) {
    out.push({ type: 'result', winners: [...(r.winners || [])], split: !!r.split, reveal: !!r.reveal, hand: r.reveal && !r.split ? r.desc?.[r.winners?.[0]] || null : null, pot: r.pot || 0 });
  }
  return out;
}

const COIN = ['#f7df96', '#e8c46a', '#d6a338'];
const CONFETTI = ['#c8323a', '#f7df96', '#1d8a4e', '#225ca8', '#ffffff'];
// n particles from (x, y), never more than the room that is left under PARTICLE_CAP. rnd() is Math.random in the layer.
export function makeBurst(n, live, rnd, x, y, dir = -1) { // dir -1 fans upward (the bottom seat), +1 downward (the top seat)
  const count = Math.max(0, Math.min(Math.floor(n), PARTICLE_CAP - live));
  const out = [];
  for (let i = 0; i < count; i++) {
    const coin = i % 3 === 0;
    const a = (dir > 0 ? Math.PI / 2 : -Math.PI / 2) + (rnd() - 0.5) * Math.PI * 1.4;
    const s = 160 + rnd() * 320;
    out.push({
      x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, rot: rnd() * 6.28, vr: (rnd() - 0.5) * 14,
      size: coin ? 7 + rnd() * 3 : 5 + rnd() * 4, color: (coin ? COIN : CONFETTI)[Math.floor(rnd() * (coin ? COIN : CONFETTI).length)],
      coin, life: 1.1 + rnd() * 0.9, age: 0,
    });
  }
  return out;
}
