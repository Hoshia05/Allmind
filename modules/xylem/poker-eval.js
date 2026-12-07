// 7-card poker hand evaluator (best 5 of 5..7 cards). Pure: no I/O.
// A card is an integer 0..51: rank index * 4 + suit (rank 2..14 → index 0..12, suit 0..3).
// evaluate() → one integer; a larger one is a better hand, equal ones tie. score = category * 15^5 + five tiebreak ranks (base 15).
export const CATEGORIES = ['하이카드', '원 페어', '투 페어', '트리플', '스트레이트', '플러시', '풀하우스', '포카드', '스트레이트 플러시'];
const RANKS = '23456789TJQKA';
const SUITS = 'cdhs';

export const rankOf = (c) => (c >> 2) + 2;
export const suitOf = (c) => c & 3;
export const cardStr = (c) => RANKS[c >> 2] + SUITS[c & 3];
export function parseCard(s) {
  const r = RANKS.indexOf(s[0]);
  const u = SUITS.indexOf(s[1]);
  if (r < 0 || u < 0 || s.length !== 2) throw new Error(`bad card ${s}`);
  return r * 4 + u;
}
export const categoryOf = (score) => Math.floor(score / 759375); // 15^5

const pack = (cat, ranks) => {
  let v = cat;
  for (let i = 0; i < 5; i++) v = v * 15 + (ranks[i] || 0);
  return v;
};

// highest straight top card in a set of distinct ranks (bit mask by rank 2..14), or 0; the wheel counts as 5
function straightTop(mask) {
  for (let top = 14; top >= 5; top--) {
    let ok = true;
    for (let k = 0; k < 5; k++) {
      const r = top - k === 1 ? 14 : top - k;
      if (!(mask & (1 << r))) { ok = false; break; }
    }
    if (ok) return top;
  }
  return 0;
}

export function evaluate(cards) {
  if (cards.length < 5 || cards.length > 7) throw new Error('5 to 7 cards');
  const count = new Array(15).fill(0);
  const bySuit = [[], [], [], []];
  let mask = 0;
  for (const c of cards) {
    const r = rankOf(c);
    count[r]++;
    mask |= 1 << r;
    bySuit[suitOf(c)].push(r);
  }
  const flushSuit = bySuit.findIndex((s) => s.length >= 5);
  if (flushSuit >= 0) {
    let fm = 0;
    for (const r of bySuit[flushSuit]) fm |= 1 << r;
    const top = straightTop(fm);
    if (top) return pack(8, [top]);
  }
  const quads = [], trips = [], pairs = [], singles = [];
  for (let r = 14; r >= 2; r--) {
    if (count[r] === 4) quads.push(r);
    else if (count[r] === 3) trips.push(r);
    else if (count[r] === 2) pairs.push(r);
    else if (count[r] === 1) singles.push(r);
  }
  const kickers = (n, ...used) => [...quads, ...trips, ...pairs, ...singles].filter((r) => !used.includes(r)).sort((a, b) => b - a).slice(0, n);
  if (quads.length) return pack(7, [quads[0], ...kickers(1, quads[0])]);
  if (trips.length && (trips.length > 1 || pairs.length)) {
    const pairRank = Math.max(trips[1] || 0, pairs[0] || 0);
    return pack(6, [trips[0], pairRank]);
  }
  if (flushSuit >= 0) return pack(5, bySuit[flushSuit].sort((a, b) => b - a).slice(0, 5));
  const top = straightTop(mask);
  if (top) return pack(4, [top]);
  if (trips.length) return pack(3, [trips[0], ...kickers(2, trips[0])]);
  if (pairs.length >= 2) return pack(2, [pairs[0], pairs[1], ...kickers(1, pairs[0], pairs[1])]);
  if (pairs.length === 1) return pack(1, [pairs[0], ...kickers(3, pairs[0])]);
  return pack(0, singles.slice(0, 5));
}

// "A 페어", "스트레이트 …" for the result line
export function describe(score) {
  return CATEGORIES[categoryOf(score)];
}

// Exact 5 cards from 5..7 cards that achieve evaluate(cards)
export function bestFive(cards) {
  if (cards.length <= 5) return cards.slice(0, 5);
  const target = evaluate(cards);
  if (cards.length === 6) {
    for (let a = 0; a < 6; a++) {
      const five = cards.filter((_, i) => i !== a);
      if (evaluate(five) === target) return five;
    }
  }
  for (let a = 0; a < cards.length; a++) {
    for (let b = a + 1; b < cards.length; b++) {
      const five = cards.filter((_, i) => i !== a && i !== b);
      if (evaluate(five) === target) return five;
    }
  }
  return cards.slice(0, 5);
}
