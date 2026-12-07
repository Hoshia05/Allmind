// Poker hand evaluator (modules/xylem/poker-eval.js): every rank, kickers, split pots, the wheel, seeded random checks
// against an independent brute-force reference.   node --test tools/dev/test-poker-eval.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, bestFive, categoryOf, parseCard, cardStr, CATEGORIES } from '../../modules/xylem/poker-eval.js';

const hand = (s) => s.split(' ').map(parseCard);
const score = (s) => evaluate(hand(s));
const cat = (s) => categoryOf(score(s));

test('card round trip', () => {
  for (let c = 0; c < 52; c++) assert.equal(parseCard(cardStr(c)), c);
  assert.equal(cardStr(parseCard('Td')), 'Td');
});

test('every category is recognised (5 and 7 cards)', () => {
  const table = [
    ['High', 'As Kd 9c 5h 3s', 0], ['Pair', 'As Ad 9c 5h 3s', 1], ['TwoPair', 'As Ad 9c 9h 3s', 2], ['Trips', 'As Ad Ac 5h 3s', 3],
    ['Straight', '5s 6d 7c 8h 9s', 4], ['Flush', 'As Ks 9s 5s 3s', 5], ['Full', 'As Ad Ac 5h 5s', 6], ['Quads', 'As Ad Ac Ah 3s', 7],
    ['StraightFlush', '5s 6s 7s 8s 9s', 8],
  ];
  for (const [name, h, want] of table) assert.equal(cat(h), want, name);
  assert.equal(cat('Ah Kh Qh Jh Th 2c 3d'), 8, 'royal flush in 7');
  assert.equal(cat('Ah Ad 2c 2d 2s Kc 9d'), 6, 'full house from trips + pair in 7');
  assert.equal(cat('Ah Ad Kc Kd Qs Qc 9d'), 2, 'three pairs play as two pair');
  assert.equal(CATEGORIES.length, 9);
});

test('ordering between categories', () => {
  const order = ['As Kd 9c 5h 3s', 'As Ad 9c 5h 3s', 'As Ad 9c 9h 3s', 'As Ad Ac 5h 3s', '5s 6d 7c 8h 9s', 'As Ks 9s 5s 3s', 'As Ad Ac 5h 5s', 'As Ad Ac Ah 3s', '5s 6s 7s 8s 9s'];
  for (let i = 1; i < order.length; i++) assert.ok(score(order[i]) > score(order[i - 1]), `${order[i]} beats ${order[i - 1]}`);
});

test('kickers decide, and equal hands tie', () => {
  assert.ok(score('As Ad Kc 5h 3s') > score('As Ad Qc 5h 3s'));
  assert.ok(score('As Ad Kc Qh 3s') > score('As Ad Kc Jh 9s'));
  assert.ok(score('Ks Kd Ac 5h 3s') < score('As Ad 2c 4h 3s'), 'higher pair beats kickers');
  assert.equal(score('As Ad Kc 5h 3s'), score('Ac Ah Kd 5s 3h'), 'same ranks, different suits tie');
  assert.ok(score('As Ad 9c 9h 3s') > score('Ks Kd 9c 9h Ac'), 'aces up beat kings up');
  assert.ok(score('As Ad 9c 9h Ks') > score('As Ad 9c 9h 3s'), 'kicker under two pair');
  assert.equal(score('Ah Ad Kc Kd Qs 2c 3d'), score('Ac As Kh Ks Qd 7c 8d'), 'board plays, kicker Q');
});

test('A-2-3-4-5 is the lowest straight; T-J-Q-K-A the highest; no wrap-around', () => {
  assert.equal(cat('As 2d 3c 4h 5s'), 4);
  assert.ok(score('6s 2d 3c 4h 5s') > score('As 2d 3c 4h 5s'), '6-high beats the wheel');
  assert.ok(score('Ts Jd Qc Kh As') > score('9s Td Jc Qh Ks'));
  assert.equal(cat('Qs Kd As 2c 3h'), 0, 'Q-K-A-2-3 is not a straight');
  assert.equal(cat('Ah 2h 3h 4h 5h'), 8, 'steel wheel is a straight flush');
  assert.ok(score('2h 3h 4h 5h 6h') > score('Ah 2h 3h 4h 5h'));
  assert.equal(score('As 2d 3c 4h 5s 9c Kd'), score('As 2h 3d 4c 5d 8c Qd'), 'wheel ties regardless of side cards');
});

test('flush compares all five cards; the 6th suited card does not count', () => {
  assert.ok(score('As Ks Qs Js 9s') > score('As Ks Qs Js 8s'));
  assert.equal(score('As Ks Qs Js 9s 2s 3s'), score('As Ks Qs Js 9s 4d 5d'));
});

// ---- reference: sorted-groups classifier written differently from the production code
function ref5(cs) {
  const r = cs.map((c) => (c >> 2) + 2).sort((a, b) => b - a);
  const flush = new Set(cs.map((c) => c & 3)).size === 1;
  const uniq = [...new Set(r)];
  let high = 0;
  if (uniq.length === 5) { if (r[0] - r[4] === 4) high = r[0]; else if (r.join() === '14,5,4,3,2') high = 5; }
  const groups = {};
  for (const x of r) groups[x] = (groups[x] || 0) + 1;
  const g = Object.entries(groups).map(([k, n]) => [n, Number(k)]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  let c;
  let key;
  if (high && flush) { c = 8; key = [high]; } else if (g[0][0] === 4) { c = 7; key = g.map((x) => x[1]); } else if (g[0][0] === 3 && g[1][0] === 2) { c = 6; key = g.map((x) => x[1]); }
  else if (flush) { c = 5; key = r; } else if (high) { c = 4; key = [high]; } else if (g[0][0] === 3) { c = 3; key = g.map((x) => x[1]); }
  else if (g[0][0] === 2 && g[1][0] === 2) { c = 2; key = g.map((x) => x[1]); } else if (g[0][0] === 2) { c = 1; key = g.map((x) => x[1]); } else { c = 0; key = r; }
  return [c, ...key];
}
const cmp = (a, b) => { for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] || 0) - (b[i] || 0); if (d) return d < 0 ? -1 : 1; } return 0; };
function refBest(cards) {
  let best = null;
  const n = cards.length;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) for (let e = d + 1; e < n; e++) {
    const v = ref5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
    if (!best || cmp(v, best) > 0) best = v;
  }
  return best;
}
function lcg(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

test('2000 seeded random 7-card hands agree with the brute-force reference (category and pairwise order)', () => {
  const rnd = lcg(20261207);
  const draw = () => { const d = [...Array(52).keys()]; for (let i = 51; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; } return d; };
  let prev = null;
  const seen = new Set();
  for (let i = 0; i < 2000; i++) {
    const cards = draw().slice(0, 7);
    const ref = refBest(cards);
    const s = evaluate(cards);
    assert.equal(categoryOf(s), ref[0], `category of ${cards.map(cardStr)}`);
    seen.add(ref[0]);
    if (prev) assert.equal(Math.sign(s - prev.s), cmp(ref, prev.ref), `order ${cards.map(cardStr)} vs ${prev.cards.map(cardStr)}`);
    prev = { s, ref, cards };
  }
  assert.ok(seen.size >= 5, `random sample covered ${seen.size} categories`);
});

test('seeded hands rich in made hands (paired ranks) agree with the reference', () => {
  const rnd = lcg(7);
  const seen = new Set();
  for (let i = 0; i < 1500; i++) {
    const r1 = Math.floor(rnd() * 13), r2 = Math.floor(rnd() * 13);
    const pick = [];
    while (pick.length < 7) { const rr = rnd() < 0.6 ? (rnd() < 0.5 ? r1 : r2) : Math.floor(rnd() * 13); const c = rr * 4 + Math.floor(rnd() * 4); if (!pick.includes(c)) pick.push(c); }
    const ref = refBest(pick);
    seen.add(ref[0]);
    assert.equal(categoryOf(evaluate(pick)), ref[0]);
  }
  assert.ok(seen.has(6) || seen.has(7), 'full houses / quads were generated');
});

test('bestFive returns the exact 5 cards forming the winning hand', () => {
  const flush = bestFive(hand('Ks 9s Qs As 5h 2s 7s')).map(cardStr).sort();
  assert.deepEqual(flush, ['7s', '9s', 'As', 'Ks', 'Qs'].sort(), '6-card flush drops the lowest suited card');
  const fh = bestFive(hand('Ac Ad Ah Kc Kd 2s 3h')).map(cardStr).sort();
  assert.deepEqual(fh, ['Ac', 'Ad', 'Ah', 'Kc', 'Kd'].sort(), 'full house keeps trips + pair');
  const wheel = bestFive(hand('As 2d 3c 4h 5s Kd Qs')).map(cardStr).sort();
  assert.deepEqual(wheel, ['2d', '3c', '4h', '5s', 'As'].sort(), 'wheel keeps A-2-3-4-5');
});
