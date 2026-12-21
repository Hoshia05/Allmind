// Poker overlay effects (효과 끔 / 보통 / 화려): the pure event mapping, the layer's DOM with a stub DOM and a fake clock, the privacy rule
// for hole-card faces, the off switch, the count-up and the winner text.   node --test tools/dev/test-poker-fx.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fxEvents, fxLevel, rollValue, winText, makeBurst, PARTICLE_CAP, FX_LEVELS } from '../../public/xylem/poker-fx.js';

const MANIFEST = JSON.parse(fs.readFileSync(new URL('../../public/xylem/manifest.json', import.meta.url), 'utf8'));
const FLOP = ['2c', '7d', '9h'];
const base = {
  phase: 'hand', hasHand: true, handNo: 2, actionNo: 4, board: [], pot: 40, stacks: { team: 900, stan: 900 }, bets: { team: 0, stan: 0 },
  holes: { team: null, stan: null }, result: null, vote: null, last: null, toAct: 'team', button: 'stan', street: 'preflop',
  session: { over: false, reason: null, winner: null }, sound: { on: false, volume: 0 }, link: null,
};
const result = (extra) => ({ reason: 'showdown', winners: ['team'], split: false, pot: 400, reveal: true, desc: { team: '풀하우스', stan: '투 페어' }, winCards: ['2c', '7d', '9h', 'As', 'Ah'], ...extra });

// ---------------------------------------------------------------------------------------------------------------------------------
// pure part
test('fxLevel: only 끔 / 보통 / 화려 are accepted, 화려 is the default', () => {
  assert.deepEqual(FX_LEVELS, ['off', 'normal', 'fancy']);
  assert.equal(fxLevel(undefined), 'fancy');
  assert.equal(fxLevel('nonsense'), 'fancy');
  assert.equal(fxLevel('off'), 'off');
  assert.equal(fxLevel('normal'), 'normal');
});

test('fxEvents: a baseline, an unchanged state, vote counts, idle and errors make no effects', () => {
  assert.deepEqual(fxEvents(null, base), []);
  assert.deepEqual(fxEvents(base, null), []);
  assert.deepEqual(fxEvents(base, { ...base }), []);
  assert.deepEqual(fxEvents(base, { ...base, vote: { endsAt: 1, counts: { call: 4 }, total: 4, options: ['call'] } }), []);
  assert.deepEqual(fxEvents(base, { phase: 'idle', hasHand: false }), []);
  assert.deepEqual(fxEvents(base, { ...base, phase: 'ended', session: { over: true, reason: 'error' }, result: result() }), []);
});

test('fxEvents: deal, flop, turn, river, pot change, all-in and result', () => {
  assert.deepEqual(fxEvents({ ...base, handNo: 1, result: result() }, { ...base, handNo: 2, pot: 30 }).map((e) => e.type), ['deal', 'pot']);
  assert.deepEqual(fxEvents(base, { ...base, board: FLOP }).filter((e) => e.type === 'board'), [{ type: 'board', from: 0, to: 3 }]);
  assert.deepEqual(fxEvents({ ...base, board: FLOP }, { ...base, board: [...FLOP, 'Js'] }), [{ type: 'board', from: 3, to: 4 }]);
  assert.deepEqual(fxEvents({ ...base, board: [...FLOP, 'Js'] }, { ...base, board: [...FLOP, 'Js', '3d'] }), [{ type: 'board', from: 4, to: 5 }]);
  assert.deepEqual(fxEvents(base, { ...base, pot: 140 }), [{ type: 'pot', from: 40, to: 140 }]);
  const allin = fxEvents(base, { ...base, actionNo: 5, pot: 1800, last: { actor: 'team', action: 'allin', amount: 900 }, stacks: { team: 0, stan: 900 } });
  assert.deepEqual(allin.map((e) => e.type), ['allin', 'pot']);
  assert.equal(allin[0].actor, 'team');
  const called = fxEvents({ ...base, actionNo: 5, stacks: { team: 0, stan: 900 } }, { ...base, actionNo: 6, last: { actor: 'stan', action: 'call', amount: 900 }, stacks: { team: 0, stan: 0 } });
  assert.deepEqual(called.map((e) => e.type), [], 'the call of an all-in is not a second all-in banner');
  const shove = fxEvents(base, { ...base, actionNo: 5, last: { actor: 'stan', action: 'call', amount: 900 }, stacks: { team: 900, stan: 0 } });
  assert.deepEqual(shove.map((e) => e.type), ['allin'], 'a call that puts a stack at 0 is an all-in');
  const win = fxEvents(base, { ...base, board: [...FLOP, 'Js', '3d'], result: result() }).find((e) => e.type === 'result');
  assert.deepEqual(win, { type: 'result', winners: ['team'], split: false, reveal: true, hand: '풀하우스', pot: 400 });
  const split = fxEvents(base, { ...base, result: result({ split: true, winners: ['team', 'stan'] }) }).find((e) => e.type === 'result');
  assert.equal(split.split, true);
  const fold = fxEvents(base, { ...base, result: result({ reason: 'fold', reveal: false, desc: null, winCards: null, winners: ['stan'] }) }).find((e) => e.type === 'result');
  assert.deepEqual(fold, { type: 'result', winners: ['stan'], split: false, reveal: false, hand: null, pot: 400 });
  assert.deepEqual(fxEvents({ ...base, result: result() }, { ...base, result: result() }), [], 'the same result is not celebrated twice');
});

test('winText: the hand name in large Korean, 무승부 for a split pot, 승리 for a fold', () => {
  assert.equal(winText({ split: false, reveal: true, hand: '풀하우스' }), '풀하우스!');
  assert.equal(winText({ split: false, reveal: true, hand: '플러시' }), '플러시!');
  assert.equal(winText({ split: true, reveal: true, hand: '원 페어' }), '무승부');
  assert.equal(winText({ split: false, reveal: false, hand: null }), '승리!');
});

test('rollValue: counts up from the old number to the new one and lands exactly', () => {
  assert.equal(rollValue(100, 400, 0), 100);
  assert.equal(rollValue(100, 400, 1), 400);
  assert.equal(rollValue(100, 400, 2), 400);
  let last = 100;
  for (let t = 0; t <= 1; t += 0.1) { const n = rollValue(100, 400, t); assert.ok(n >= last && n <= 400); last = n; }
  assert.ok(rollValue(100, 400, 0.5) > 100 && rollValue(100, 400, 0.5) < 400);
  assert.equal(rollValue(400, 100, 1), 100, 'counts down too');
});

test('makeBurst: a hard cap on particles, whatever is asked', () => {
  assert.ok(PARTICLE_CAP <= 120);
  assert.equal(makeBurst(500, 0, Math.random, 0, 0).length, PARTICLE_CAP);
  assert.equal(makeBurst(60, PARTICLE_CAP - 10, Math.random, 0, 0).length, 10, 'only the room that is left');
  assert.equal(makeBurst(60, PARTICLE_CAP, Math.random, 0, 0).length, 0);
  assert.ok(makeBurst(30, 0, Math.random, 5, 6).every((p) => Number.isFinite(p.x) && Number.isFinite(p.vy) && p.life > 0));
});

test('the pack lists poker-fx.js and is >= 2.2.9 with a Korean note', () => {
  assert.ok(MANIFEST.files['poker-fx.js'], 'poker-fx.js is in the pack file list');
  const [maj, min, pat] = MANIFEST.version.split('.').map(Number);
  assert.ok(maj > 2 || (maj === 2 && (min > 2 || (min === 2 && pat >= 9))), `expected >= 2.2.9, got ${MANIFEST.version}`);
  assert.match(MANIFEST.notes, /포커/);
  assert.match(MANIFEST.notes, /[가-힣]/);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// the layer: a stub DOM, a fake clock that drives Date.now, timeouts and intervals
function world() {
  let now = 1_800_000_000_000;
  let seq = 0;
  const timeouts = new Map(), intervals = new Map(), rafs = new Map();
  const realNow = Date.now;
  Date.now = () => now;
  const el = () => ({
    style: {}, dataset: {}, children: [], _html: '', textContent: '', className: '',
    set innerHTML(v) { this._html = String(v); this.children = []; }, get innerHTML() { return this._html; },
    append(...c) { this.children.push(...c); }, remove() { this.removed = true; }, replaceChildren() { this.children = []; this._html = ''; },
    addEventListener() {}, removeEventListener() {},
  });
  const canvases = [];
  globalThis.document = { createElement: (tag) => { const e = el(); e.tag = tag; if (tag === 'canvas') { e.getContext = () => ctxStub; canvases.push(e); } return e; } };
  const draws = { clear: 0, shapes: 0 };
  const ctxStub = new Proxy({}, { get: (_, k) => (k === 'clearRect' ? () => { draws.clear++; } : (k === 'fillRect' || k === 'arc' || k === 'fill') ? () => { draws.shapes++; } : () => {}), set: () => true });
  globalThis.window = {
    setTimeout: (fn, ms) => { const id = ++seq; timeouts.set(id, { at: now + ms, fn }); return id; }, clearTimeout: (id) => timeouts.delete(id),
    setInterval: (fn, ms) => { const id = ++seq; intervals.set(id, { every: ms, next: now + ms, fn }); return id; }, clearInterval: (id) => intervals.delete(id),
    requestAnimationFrame: (fn) => { const id = ++seq; rafs.set(id, fn); return id; }, cancelAnimationFrame: (id) => rafs.delete(id),
    devicePixelRatio: 1,
  };
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame; globalThis.clearInterval = window.clearInterval; globalThis.clearTimeout = window.clearTimeout;
  function advance(ms) {
    const end = now + ms;
    for (;;) {
      const cand = [];
      for (const [id, t] of timeouts) cand.push([t.at, id, 'to']);
      for (const [id, t] of intervals) cand.push([t.next, id, 'iv']);
      for (const [id] of rafs) cand.push([now + 16, id, 'raf']);
      cand.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const nx = cand[0];
      if (!nx || nx[0] > end) break;
      now = Math.max(now, nx[0]);
      if (nx[2] === 'to') { const t = timeouts.get(nx[1]); timeouts.delete(nx[1]); t.fn(); }
      else if (nx[2] === 'iv') { const t = intervals.get(nx[1]); t.next += t.every; t.fn(); }
      else { const f = rafs.get(nx[1]); rafs.delete(nx[1]); f(now); }
    }
    now = end;
  }
  return { advance, el, timers: { timeouts, intervals, rafs }, canvases, draws, restore: () => { Date.now = realNow; }, now: () => now };
}
async function mountLayer(opts = {}, extra = {}) {
  const w = world();
  const { mount } = await import('../../public/xylem/poker.layer.js');
  const handlers = new Map();
  const api = { on: (ev, fn) => { (handlers.get(ev) || handlers.set(ev, []).get(ev)).push(fn); }, size: { w: 960, h: 480 }, fit: 'contain', opts, demo: false, assetUrl: (r) => r, ...extra };
  const root = w.el();
  const inst = mount(root, api);
  const emit = (ev, data) => { for (const fn of handlers.get(ev) || []) fn(data); };
  const html = () => JSON.stringify([root.innerHTML, ...(root.children || []).map((c) => [c.innerHTML, ...(c.children || []).map((d) => d.innerHTML)])]);
  const fxStyle = () => (root.children || []).find((c) => c.tag === 'style');
  const done = () => { try { inst.unmount(); } catch {} w.restore(); };
  return { w, inst, emit, html, root, api, fxStyle, done };
}
const FXCLS = /fx-[a-z]/;
const withNow = (o) => ({ now: Date.now(), ...o });

test('효과 끔: no effect elements, no canvas, no animation, no timers beyond the vote countdown', async () => {
  const L = await mountLayer({ fx: 'off' });
  L.emit('state', withNow({ ...base }));
  L.emit('state', withNow({ ...base, handNo: 3, pot: 30 }));
  L.emit('state', withNow({ ...base, handNo: 3, pot: 30, actionNo: 5, board: FLOP, last: { actor: 'team', action: 'allin', amount: 900 }, stacks: { team: 0, stan: 900 } }));
  L.emit('state', withNow({ ...base, handNo: 3, pot: 1800, actionNo: 6, board: [...FLOP, 'Js', '3d'], stacks: { team: 0, stan: 0 }, holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result({ pot: 1800 }) }));
  const h = L.html();
  assert.ok(!FXCLS.test(h), 'no fx- class anywhere');
  assert.ok(!/animation/.test(h), 'no inline animation');
  assert.ok(!h.includes('canvas'));
  assert.equal(L.w.canvases.length, 0);
  assert.equal(L.fxStyle(), undefined, 'the effect stylesheet is not even added');
  assert.match(h, /1,800/, 'the pot jumps straight to its number');
  assert.equal(L.w.timers.intervals.size, 0, 'no roll timer, no vote timer here');
  assert.equal(L.w.timers.rafs.size, 0);
  L.w.advance(5000);
  assert.equal(L.w.timers.timeouts.size, 0);
  L.done();
});

test('hole-card faces never exist in the DOM before the showdown, and appear (flipping in) only after it', async () => {
  const L = await mountLayer({ fx: 'fancy' });
  const states = [
    base,
    { ...base, handNo: 3, pot: 30 },
    { ...base, handNo: 3, pot: 30, actionNo: 5, board: FLOP },
    { ...base, handNo: 3, pot: 600, actionNo: 6, board: [...FLOP, 'Js'], last: { actor: 'team', action: 'allin', amount: 500 }, stacks: { team: 0, stan: 500 } },
    { ...base, handNo: 3, pot: 1000, actionNo: 7, board: [...FLOP, 'Js'], stacks: { team: 0, stan: 0 }, last: { actor: 'stan', action: 'call', amount: 500 } },
  ];
  for (const s of states) {
    L.emit('state', withNow(s));
    L.w.advance(120);
    const h = L.html();
    for (const c of ['As', 'Ah', 'Kd', 'Qc']) assert.ok(!h.includes(c), `${c} stays out of the DOM`);
    assert.ok(!h.includes('hole-face'), 'no hole-card face element');
    assert.equal((h.match(/class=\\?"pip-center/g) || []).length, (s.board || []).length, 'the only faces are the public board cards');
    assert.ok(L.w.canvases.every((c) => c.width !== undefined), 'a canvas holds no card faces: it only paints particles');
  }
  L.emit('state', withNow({ ...base, handNo: 3, pot: 1000, actionNo: 7, board: [...FLOP, 'Js', '3d'], stacks: { team: 0, stan: 0 }, holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result({ pot: 1000 }) }));
  const atFlipStart = L.html();
  assert.equal((atFlipStart.match(/class=\\?"card back/g) || []).length, 4, 'all 4 slots keep a generic card back as the flip starts (no gap)');
  assert.equal((atFlipStart.match(/hole-face/g) || []).length, 0, 'no face DOM exists during the first half of the flip');
  assert.match(atFlipStart, /fx-flip-out/, 'backs rotate out first');
  L.w.advance(300);
  const midFlip = L.html();
  const midFaces = (midFlip.match(/hole-face/g) || []).length;
  const midBacks = (midFlip.match(/class=\\?"card back/g) || []).length;
  assert.ok(midFaces > 0 && midBacks > 0, `mid-flip mixes revealed faces and remaining backs (faces=${midFaces}, backs=${midBacks})`);
  assert.equal(midFaces + midBacks, 4, 'every seat slot always has either a back or a face (zero empty gap)');
  assert.match(midFlip, /fx-flip-in/, 'revealed cards rotate in');
  L.w.advance(500);
  const after = L.html();
  assert.equal((after.match(/hole-face/g) || []).length, 4, 'four faces once each flip completes');
  for (const c of ['As', 'Ah', 'Kd', 'Qc']) assert.match(after, new RegExp('rank\\\\?">' + (c[0] === 'T' ? '10' : c[0]) + '<'));
  assert.ok(!/class=\\?"card back/.test(after), 'zero card backs once each flip completes');
  L.w.advance(1000);
  L.emit('state', withNow({ ...base, handNo: 3, pot: 1000, actionNo: 7, board: [...FLOP, 'Js', '3d'], stacks: { team: 0, stan: 0 }, holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result({ pot: 1000 }) }));
  assert.ok(!/fx-flip-in|fx-flip-out/.test(L.html()), 'a later render does not replay the flip');
  assert.equal((L.html().match(/hole-face/g) || []).length, 4, 'and the faces stay');
  L.done();
});

test('a reload during the showdown draws the faces without replaying the flip', async () => {
  const L = await mountLayer({ fx: 'fancy' });
  L.emit('state', withNow({ ...base, handNo: 3, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result() }));
  const h = L.html();
  assert.equal((h.match(/hole-face/g) || []).length, 0, 'no flip slot on a baseline');
  assert.ok(!/fx-flip|fx-banner|fx-chip|fx-deal|fx-slide/.test(h), 'and no one-shot animation');
  assert.match(h, /win-glow/);
  L.done();
});

test('보통: card animations, count-up, banners and glow, but no canvas, shake, chips or shimmer; 화려 adds them', async () => {
  const seq = [
    base,
    { ...base, handNo: 3, pot: 30 },
    { ...base, handNo: 3, pot: 30, actionNo: 5, board: FLOP, last: { actor: 'team', action: 'allin', amount: 900 }, stacks: { team: 0, stan: 900 }, pot2: 0 },
  ];
  const run = async (fx) => {
    const L = await mountLayer({ fx });
    for (const s of seq) L.emit('state', withNow(s));
    L.emit('state', withNow({ ...base, handNo: 3, pot: 1800, actionNo: 6, board: [...FLOP, 'Js', '3d'], stacks: { team: 0, stan: 0 }, holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result({ pot: 1800 }) }));
    const h0 = L.html();
    L.w.advance(700);
    const h = L.html();
    L.w.advance(400);
    const out = { h0, h, canvases: L.w.canvases.length, style: L.fxStyle()?.textContent || '' };
    L.done();
    return out;
  };
  const normal = await run('normal');
  const fancy = await run('fancy');
  for (const r of [normal, fancy]) { assert.match(r.h0, /fx-deal|fx-slide|fx-flip-in/); assert.match(r.h0, /fx-banner/); assert.match(r.h0, /fx-turn|fx-glow/); }
  assert.ok(!/fx-shake|fx-chip|fx-shimmer/.test(normal.h0 + normal.h), 'no shake, chips or shimmer on 보통');
  assert.equal(normal.canvases, 0, 'no particle canvas on 보통');
  assert.match(fancy.h0, /fx-shake/);
  assert.match(fancy.h, /fx-chip/);
  assert.match(fancy.h0, /fx-shimmer/);
  assert.equal(fancy.canvases, 1, 'exactly one particle canvas on 화려');
  assert.ok(fancy.style.length > 200, 'the effect stylesheet is a separate element');
});

test('the count-up: the pot number rolls to the new value and lands exactly, then the roll timer is gone', async () => {
  const L = await mountLayer({ fx: 'fancy' });
  const shown = () => Number(/pot-amount num\\?">([\d,]+)</.exec(L.html())[1].replace(/,/g, ''));
  L.emit('state', withNow({ ...base, pot: 100 }));
  assert.equal(shown(), 100, 'a baseline shows the number as it is');
  L.emit('state', withNow({ ...base, pot: 400, actionNo: 5, last: { actor: 'team', action: 'raise', amount: 300 } }));
  assert.equal(shown(), 100, 'starts from the old number');
  assert.equal(L.w.timers.intervals.size, 1, 'one roll timer');
  let last = 100;
  const seen = new Set();
  for (let i = 0; i < 12; i++) { L.w.advance(50); const n = shown(); assert.ok(n >= last && n <= 400, `monotonic: ${n}`); seen.add(n); last = n; }
  assert.ok(seen.size > 3, `it really rolls (${[...seen]})`);
  L.w.advance(1000);
  assert.equal(shown(), 400, 'lands exactly');
  assert.equal(L.w.timers.intervals.size, 0, 'roll timer stopped');
  L.emit('state', withNow({ ...base, pot: 400, actionNo: 5, last: { actor: 'team', action: 'raise', amount: 300 }, toAct: 'stan' }));
  assert.equal(L.w.timers.intervals.size, 0, 'a state with the same pot starts no timer');
  L.done();
});

test('winner text: the hand name in Korean for a showdown, 무승부 for a split, 올인 for an all-in', async () => {
  const win = async (res, extra = {}) => {
    const L = await mountLayer({ fx: 'fancy' });
    L.emit('state', withNow(base));
    L.emit('state', withNow({ ...base, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: res, ...extra }));
    if (res.reveal) L.w.advance(700);
    const h = L.html();
    L.done();
    return h;
  };
  assert.match(await win(result()), /fx-win-text[^>]*>풀하우스!</);
  assert.match(await win(result({ desc: { team: '플러시', stan: '투 페어' } })), />플러시!</);
  assert.match(await win(result({ split: true, winners: ['team', 'stan'], desc: { team: '스트레이트', stan: '스트레이트' } })), /fx-win-text[^>]*>무승부</);
  assert.match(await win(result({ reason: 'fold', reveal: false, desc: null, winCards: null, winners: ['stan'] }), { holes: { team: null, stan: null } }), />승리!</);
  const L = await mountLayer({ fx: 'normal' });
  L.emit('state', withNow(base));
  L.emit('state', withNow({ ...base, actionNo: 5, last: { actor: 'team', action: 'allin', amount: 900 }, stacks: { team: 0, stan: 900 } }));
  assert.match(L.html(), /fx-banner[^>]*>올인!</);
  L.done();
});

test('the winner celebration: one burst on one canvas, capped, idle afterwards; nothing runs after unmount', async () => {
  const L = await mountLayer({ fx: 'fancy' });
  L.emit('state', withNow(base));
  assert.equal(L.w.timers.rafs.size, 0, 'idle: no animation frame');
  L.emit('state', withNow({ ...base, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result() }));
  assert.equal(L.w.canvases.length, 0, 'the burst waits for the flip');
  L.w.advance(1200);
  assert.equal(L.w.canvases.length, 1);
  assert.ok(L.w.draws.shapes > 0, 'particles were painted');
  assert.ok(L.w.draws.shapes <= PARTICLE_CAP * 400, 'bounded work');
  L.w.advance(6000);
  assert.equal(L.w.timers.rafs.size, 0, 'the loop stops by itself when the particles are gone');
  L.emit('state', withNow({ ...base, handNo: 3, pot: 30 }));
  L.emit('state', withNow({ ...base, handNo: 3, pot: 30, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result({ winners: ['stan'] }) }));
  L.w.advance(300);
  L.inst.unmount();
  assert.equal(L.w.timers.rafs.size + L.w.timers.intervals.size + L.w.timers.timeouts.size, 0, 'nothing left after hiding the layer');
  L.w.restore();
});

test('switching 효과 to 끔 while running stops everything and drops the effect elements', async () => {
  const L = await mountLayer({ fx: 'fancy' });
  L.emit('state', withNow(base));
  L.emit('state', withNow({ ...base, pot: 400, actionNo: 5, last: { actor: 'team', action: 'allin', amount: 900 }, stacks: { team: 0, stan: 900 } }));
  assert.match(L.html(), FXCLS);
  L.inst.update({ fx: 'off' });
  const h = L.html();
  assert.ok(!FXCLS.test(h), 'no fx- class left');
  assert.equal(L.w.timers.intervals.size + L.w.timers.rafs.size + L.w.timers.timeouts.size, 0);
  assert.ok(L.fxStyle() === undefined || L.fxStyle().removed, 'the effect stylesheet is removed');
  L.inst.update({ fx: 'fancy' });
  assert.match(L.html(), /fx-shimmer/, 'and back on');
  L.done();
});

test('the countdown ring turns red in the last 5 s (보통 and 화려), never on 끔', async () => {
  const left = (ms, fx) => mountLayer({ fx }).then((L) => {
    const now = Date.now();
    L.emit('state', { ...base, now, vote: { endsAt: now + ms, counts: { call: 1 }, total: 1, options: ['call', 'fold'] } });
    const h = L.html();
    L.done();
    return h;
  });
  assert.match(await left(4000, 'fancy'), /timer-ring[^"]*fx-hot/);
  assert.match(await left(4000, 'normal'), /timer-ring[^"]*fx-hot/);
  assert.ok(!/fx-hot/.test(await left(9000, 'fancy')), 'not before the last 5 s');
  assert.ok(!/fx-hot/.test(await left(4000, 'off')));
});

test('delayed celebration is cancelled on 효과 off -> fancy toggle and never replays', async () => {
  const L = await mountLayer({ fx: 'fancy' });
  L.emit('state', withNow(base));
  L.emit('state', withNow({ ...base, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result() }));
  L.w.advance(300);
  L.inst.update({ fx: 'off' });
  assert.equal(L.w.timers.timeouts.size, 0, 'switching to 끔 cancels queued celebration timeouts');
  L.inst.update({ fx: 'fancy' });
  L.w.advance(2500);
  assert.equal(L.w.canvases.length, 0, 'old celebration burst does not replay after switching 끔 -> 화려');
  assert.equal(L.w.draws.shapes, 0, 'no particles painted from cancelled burst');
  L.done();
});

test('reconnect mid-celebration cancels pending burst and does not replay finished hand', async () => {
  const L = await mountLayer({ fx: 'fancy' });
  L.emit('state', withNow(base));
  L.emit('state', withNow({ ...base, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result() }));
  L.w.advance(300);
  L.emit('reconnect', {});
  assert.equal(L.w.timers.timeouts.size, 0, 'reconnect cancels queued celebration timeouts');
  L.emit('state', withNow({ ...base, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result() }));
  L.w.advance(2500);
  assert.equal(L.w.canvases.length, 0, 'replaying the finished hand after reconnect triggers no burst');
  assert.equal(L.w.draws.shapes, 0);
  L.done();
});

test('result and session-over headers are Korean only (쇼다운 / 결과 / 게임 종료)', async () => {
  const L = await mountLayer({ fx: 'fancy' });
  L.emit('state', withNow(base));
  L.emit('state', withNow({ ...base, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result() }));
  L.w.advance(700);
  assert.match(L.html(), /showdown-kicker\\?">쇼다운</);
  assert.ok(!/SHOWDOWN/.test(L.html()), 'no English SHOWDOWN label');
  L.emit('state', withNow({ ...base, handNo: 3, board: [], holes: { team: null, stan: null }, result: result({ reason: 'fold', reveal: false, desc: null, winCards: null, winners: ['stan'] }) }));
  assert.match(L.html(), /showdown-kicker\\?">결과</);
  assert.ok(!/RESULT/.test(L.html()), 'no English RESULT label');
  L.emit('state', withNow({ ...base, phase: 'ended', session: { over: true, reason: 'hands', winner: 'team' }, result: null }));
  assert.match(L.html(), /showdown-kicker\\?">게임 종료</);
  assert.ok(!/GAME OVER/.test(L.html()), 'no English GAME OVER label');
  L.done();
});

const markupOf = (L) => { const s = L.html(); const i = s.indexOf('<section'); return i >= 0 ? s.slice(i) : s; };

test('showdown reveal timing: 보통/화려 hold back winner cues, hand names, panel ranks/suits, badge/glow and win-glow until the last flip completes', async () => {
  for (const fx of ['normal', 'fancy']) {
    const L = await mountLayer({ fx });
    L.emit('state', withNow(base));
    L.emit('state', withNow({
      ...base, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] },
      result: result({ pot: 1960, winners: ['team'], split: false, desc: { team: '풀하우스', stan: '투 페어' }, winCards: ['As', 'Ah', '2c', '9h', 'Js'] }),
    }));
    // Check both immediately at flip start (0 ms) and mid-flip (300 ms)
    for (const dt of [0, 300]) {
      if (dt) L.w.advance(dt);
      const h = markupOf(L);
      assert.ok(!h.includes('채팅 팀 승리'), `${fx}@${dt}ms: winner line held back`);
      assert.ok(!h.includes('풀하우스'), `${fx}@${dt}ms: winner hand name held back`);
      assert.ok(!h.includes('투 페어'), `${fx}@${dt}ms: loser hand name held back`);
      assert.ok(!h.includes('A♠'), `${fx}@${dt}ms: panel hole rank/suit held back`);
      assert.ok(!h.includes('K♦'), `${fx}@${dt}ms: panel opponent hole rank/suit held back`);
      assert.ok(!h.includes('badge-gold'), `${fx}@${dt}ms: winner badge held back`);
      assert.ok(!h.includes('fx-glow win'), `${fx}@${dt}ms: winner seat glow held back`);
      assert.ok(!h.includes('compare-row winner'), `${fx}@${dt}ms: compare-row winner highlight held back`);
      assert.ok(!h.includes('win-glow'), `${fx}@${dt}ms: winning-card glow held back`);
      assert.ok(!h.includes('dimmed'), `${fx}@${dt}ms: losing-card dim held back`);
    }
    // Just before last flip completes (630 ms -> currently at 300 ms, advance 300 ms -> 600 ms)
    L.w.advance(300);
    assert.ok(!markupOf(L).includes('win-glow'), `${fx}@600ms: still held back before last flip ends`);
    // After last flip completes (advance 60 ms -> 660 ms)
    L.w.advance(60);
    const done = markupOf(L);
    assert.ok(done.includes('채팅 팀 승리'), `${fx}@660ms: winner line shown`);
    assert.ok(done.includes('풀하우스'), `${fx}@660ms: winner hand name shown`);
    assert.ok(done.includes('투 페어'), `${fx}@660ms: loser hand name shown`);
    assert.ok(done.includes('A♠'), `${fx}@660ms: panel hole rank/suit shown`);
    assert.ok(done.includes('K♦'), `${fx}@660ms: panel opponent hole rank/suit shown`);
    assert.ok(done.includes('badge-gold'), `${fx}@660ms: winner badge shown`);
    assert.ok(done.includes('fx-glow win'), `${fx}@660ms: winner seat glow shown`);
    assert.ok(done.includes('compare-row winner'), `${fx}@660ms: compare-row winner highlight shown`);
    assert.ok(done.includes('win-glow'), `${fx}@660ms: winning-card glow shown`);
    L.done();
  }
});

test('showdown reveal timing: split pot and final-session (게임 종료) hold back until last flip completes', async () => {
  // Split pot
  const L1 = await mountLayer({ fx: 'fancy' });
  L1.emit('state', withNow(base));
  L1.emit('state', withNow({
    ...base, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Ad', 'Ac'] },
    result: result({ split: true, winners: ['team', 'stan'], desc: { team: '스트레이트', stan: '스트레이트' } }),
  }));
  L1.w.advance(300);
  const sMid = markupOf(L1);
  assert.ok(!sMid.includes('무승부'), 'split mid-flip holds back 무승부');
  assert.ok(!sMid.includes('스트레이트'), 'split mid-flip holds back hand names');
  assert.ok(!sMid.includes('compare-row winner'), 'split mid-flip holds back winner row');
  assert.ok(!sMid.includes('win-glow'), 'split mid-flip holds back win-glow');
  L1.w.advance(400);
  const sDone = markupOf(L1);
  assert.ok(sDone.includes('무승부'), 'split after flip shows 무승부');
  assert.ok(sDone.includes('스트레이트'), 'split after flip shows hand names');
  L1.done();

  // Final session (게임 종료) ending on a showdown
  const L2 = await mountLayer({ fx: 'fancy' });
  L2.emit('state', withNow(base));
  L2.emit('state', withNow({
    ...base, phase: 'ended', session: { over: true, reason: 'hands', winner: 'team' },
    board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] },
    result: result({ winners: ['team'] }),
  }));
  L2.w.advance(300);
  const eMid = markupOf(L2);
  assert.ok(!eMid.includes('게임 종료'), 'final-session mid-flip holds back 게임 종료');
  assert.ok(!eMid.includes('채팅 팀 승리'), 'final-session mid-flip holds back winner');
  assert.ok(!eMid.includes('badge-gold'), 'final-session mid-flip holds back winner badge');
  assert.ok(!eMid.includes('win-glow'), 'final-session mid-flip holds back win-glow');
  L2.w.advance(400);
  const eDone = markupOf(L2);
  assert.ok(eDone.includes('게임 종료'), 'final-session after flip shows 게임 종료');
  assert.ok(eDone.includes('채팅 팀 승리'), 'final-session after flip shows winner');
  assert.ok(eDone.includes('badge-gold'), 'final-session after flip shows winner badge');
  assert.ok(eDone.includes('win-glow'), 'final-session after flip shows win-glow');
  L2.done();
});

test('showdown reveal timing: immediate results for 효과 끔, fold wins, and baseline/reconnect', async () => {
  // 효과 = 끔
  const off = await mountLayer({ fx: 'off' });
  off.emit('state', withNow(base));
  off.emit('state', withNow({ ...base, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result() }));
  const hOff = markupOf(off);
  assert.ok(hOff.includes('채팅 팀 승리') && hOff.includes('풀하우스') && hOff.includes('win-glow'), '효과 끔 shows immediately');
  off.done();

  // Fold win
  const fold = await mountLayer({ fx: 'fancy' });
  fold.emit('state', withNow(base));
  fold.emit('state', withNow({ ...base, result: result({ reason: 'fold', reveal: false, desc: null, winCards: null, winners: ['stan'] }) }));
  const hFold = markupOf(fold);
  assert.ok(hFold.includes('호시아 승리') && hFold.includes('badge-gold'), 'fold win shows immediately');
  fold.done();

  // Baseline / reconnect (no active flip)
  const bl = await mountLayer({ fx: 'fancy' });
  bl.emit('state', withNow({ ...base, board: [...FLOP, 'Js', '3d'], holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result() }));
  const hBl = markupOf(bl);
  assert.ok(hBl.includes('채팅 팀 승리') && hBl.includes('풀하우스') && hBl.includes('win-glow'), 'baseline shows immediately');
  bl.done();
});

const seatStacksOf = (html) => {
  const matches = [...html.matchAll(/seat-stack-row.*?<span class=\\?"num\\?">([\d,]+)</g)];
  return matches.map((m) => Number(m[1].replace(/,/g, '')));
};

test('showdown reveal timing: 보통/화려 hold back post-award seat stacks until the last flip completes (all-in and split)', async () => {
  // All-in showdown (both stacks 0 before award; team gets 1960 after award)
  for (const fx of ['normal', 'fancy']) {
    const L = await mountLayer({ fx });
    L.emit('state', withNow({ ...base, pot: 1960, stacks: { team: 0, stan: 0 }, bets: { team: 0, stan: 0 } }));
    L.emit('state', withNow({
      ...base, pot: 1960, board: [...FLOP, 'Js', '3d'], stacks: { team: 1960, stan: 0 }, bets: { team: 0, stan: 0 },
      holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] },
      result: result({ pot: 1960, winners: ['team'], split: false }),
    }));
    // Seat order in DOM: top = stan, bottom = team
    assert.deepEqual(seatStacksOf(markupOf(L)), [0, 0], `${fx}@0ms: pre-award stacks held`);
    L.w.advance(300);
    assert.deepEqual(seatStacksOf(markupOf(L)), [0, 0], `${fx}@300ms: pre-award stacks held mid-flip`);
    L.w.advance(360);
    assert.deepEqual(seatStacksOf(markupOf(L)), [0, 1960], `${fx}@660ms: post-award stacks shown after last flip`);
    L.done();
  }

  // Direct call -> showdown where pre-award stacks differ (e.g. stan=990, team=0 -> stan=0, team=1960)
  {
    const L = await mountLayer({ fx: 'fancy' });
    L.emit('state', withNow({ ...base, pot: 1960, stacks: { team: 0, stan: 990 }, bets: { team: 900, stan: 0 } }));
    L.emit('state', withNow({
      ...base, pot: 1960, board: [...FLOP, 'Js', '3d'], stacks: { team: 1960, stan: 0 }, bets: { team: 0, stan: 0 },
      holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] },
      result: result({ pot: 1960, winners: ['team'], split: false }),
    }));
    L.w.advance(280);
    assert.deepEqual(seatStacksOf(markupOf(L)), [990, 0], 'direct-showdown mid-flip holds pre-award stacks [stan=990, team=0]');
    L.w.advance(420);
    assert.deepEqual(seatStacksOf(markupOf(L)), [0, 1960], 'direct-showdown after flip shows [stan=0, team=1960]');
    L.done();
  }

  // Split pot (pre-award 0/0 -> post-award 980/980)
  {
    const L = await mountLayer({ fx: 'fancy' });
    L.emit('state', withNow({ ...base, pot: 1960, stacks: { team: 0, stan: 0 }, bets: { team: 0, stan: 0 } }));
    L.emit('state', withNow({
      ...base, pot: 1960, board: [...FLOP, 'Js', '3d'], stacks: { team: 980, stan: 980 }, bets: { team: 0, stan: 0 },
      holes: { team: ['As', 'Ah'], stan: ['Ad', 'Ac'] },
      result: result({ pot: 1960, split: true, winners: ['team', 'stan'], desc: { team: '스트레이트', stan: '스트레이트' } }),
    }));
    L.w.advance(300);
    assert.deepEqual(seatStacksOf(markupOf(L)), [0, 0], 'split mid-flip holds pre-award stacks');
    L.w.advance(400);
    assert.deepEqual(seatStacksOf(markupOf(L)), [980, 980], 'split after flip shows split totals');
    L.done();
  }

  // Immediate stacks for 효과 = 끔, fold win, and baseline/reconnect
  {
    const off = await mountLayer({ fx: 'off' });
    off.emit('state', withNow({ ...base, pot: 1960, stacks: { team: 0, stan: 0 } }));
    off.emit('state', withNow({ ...base, pot: 1960, board: [...FLOP, 'Js', '3d'], stacks: { team: 1960, stan: 0 }, holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result({ pot: 1960 }) }));
    assert.deepEqual(seatStacksOf(markupOf(off)), [0, 1960], '효과 끔 shows post-award stacks immediately');
    off.done();

    const fold = await mountLayer({ fx: 'fancy' });
    fold.emit('state', withNow({ ...base, pot: 400, stacks: { team: 800, stan: 800 } }));
    fold.emit('state', withNow({ ...base, pot: 400, stacks: { team: 800, stan: 1200 }, result: result({ reason: 'fold', reveal: false, desc: null, winCards: null, winners: ['stan'], pot: 400 }) }));
    assert.deepEqual(seatStacksOf(markupOf(fold)), [1200, 800], 'fold win shows post-award stacks immediately');
    fold.done();

    const bl = await mountLayer({ fx: 'fancy' });
    bl.emit('state', withNow({ ...base, pot: 1960, board: [...FLOP, 'Js', '3d'], stacks: { team: 1960, stan: 0 }, holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, result: result({ pot: 1960 }) }));
    assert.deepEqual(seatStacksOf(markupOf(bl)), [0, 1960], 'baseline/reconnect shows post-award stacks immediately');
    bl.done();
  }
});
