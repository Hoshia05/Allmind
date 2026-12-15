// Raven's Nest advisory votes: exact chat tokens, one vote per supplied uid, equal weight, tie / no-vote handling.
//   node --test tools/dev/test-ravensnest-votes.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVote, VoteBox, resolveVote, cleanSpec, eligible, PRESETS, SEC_MIN, SEC_MAX } from '../../modules/xylem/ravensnest-votes.js';

test('parseVote accepts only the exact tokens !1..!4 and !투표 1..4', () => {
  for (const [t, n] of [['!1', 1], ['!2', 2], ['!3', 3], ['!4', 4], ['!투표 1', 1], ['!투표 4', 4], ['  !3  ', 3], ['!투표  2', 2]]) assert.equal(parseVote(t), n, t);
  for (const t of ['!5', '!0', '!', '1', '!1 !2', '!1 아니', '이거 !1', '!투표', '!투표 5', '!투표 1 2', '!11', '！1', '!１', '', '!1\n!2', null, undefined, 3, {}, ['!1']]) assert.equal(parseVote(t), null, String(t));
});

test('eligible chat lines: kind chat, not hidden, a uid, not test:, not the streamer; donations and subscriptions never count', () => {
  const ok = { kind: 'chat', uid: 'u1', text: '!1', role: '' };
  assert.equal(eligible(ok), true);
  assert.equal(eligible({ ...ok, role: 'moderator' }), true);
  assert.equal(eligible({ ...ok, sub: true, verified: true, badges: ['x'], amount: 100000 }), true);
  for (const bad of [{ ...ok, kind: 'donation' }, { ...ok, kind: 'subscription' }, { ...ok, kind: 'sub' }, { ...ok, hidden: true }, { ...ok, uid: '' }, { ...ok, uid: undefined }, { ...ok, uid: 'test:1' }, { ...ok, role: 'streamer' }, null, undefined]) assert.equal(eligible(bad), false, JSON.stringify(bad));
});

test('one vote per uid: a new vote replaces the old; unknown choices are ignored; sub/amount never weigh', () => {
  const b = new VoteBox(3);
  assert.equal(b.cast('a', 1), true);
  assert.equal(b.cast('a', 1), false, 'same vote again changes nothing');
  assert.equal(b.cast('a', 2), true, 'changed mind');
  assert.equal(b.cast('b', 4), false, 'option 4 does not exist in a 3-option vote');
  assert.equal(b.cast('', 1), false);
  assert.equal(b.cast('c', 2), true);
  assert.deepEqual(b.counts(), [0, 2, 0]);
  assert.equal(b.total, 2);
});

test('resolveVote: winner, tie and no votes', () => {
  assert.deepEqual(resolveVote([3, 5, 1]), { kind: 'winner', winner: 2, tied: [], total: 9 });
  assert.deepEqual(resolveVote([4, 4, 1]), { kind: 'tie', winner: null, tied: [1, 2], total: 9 });
  assert.deepEqual(resolveVote([2, 2, 2]), { kind: 'tie', winner: null, tied: [1, 2, 3], total: 6 });
  assert.deepEqual(resolveVote([0, 0]), { kind: 'none', winner: null, tied: [], total: 0 });
  assert.deepEqual(resolveVote([0, 1]), { kind: 'winner', winner: 2, tied: [], total: 1 });
});

test('cleanSpec: Stan-authored text is trimmed, stripped of control characters and length-limited; counts and time are checked', () => {
  const s = cleanSpec({ question: '  다음\u0007 행동은?\n', options: [' 돌격 ', '정찰\t'], sec: 30 });
  assert.deepEqual(s, { question: '다음 행동은?', options: ['돌격', '정찰'], sec: 30 });
  assert.throws(() => cleanSpec({ question: '', options: ['a', 'b'], sec: 30 }), /질문/);
  assert.throws(() => cleanSpec({ question: 'q'.repeat(41), options: ['a', 'b'], sec: 30 }), /40자/);
  assert.throws(() => cleanSpec({ question: 'q', options: ['a'], sec: 30 }), /2~4/);
  assert.throws(() => cleanSpec({ question: 'q', options: ['a', 'b', 'c', 'd', 'e'], sec: 30 }), /2~4/);
  assert.throws(() => cleanSpec({ question: 'q', options: ['a', ''], sec: 30 }), /선택지/);
  assert.throws(() => cleanSpec({ question: 'q', options: ['a', 'x'.repeat(25)], sec: 30 }), /24자/);
  assert.throws(() => cleanSpec({ question: 'q', options: ['a', 'b'], sec: SEC_MIN - 1 }), /초/);
  assert.throws(() => cleanSpec({ question: 'q', options: ['a', 'b'], sec: SEC_MAX + 1 }), /초/);
  assert.throws(() => cleanSpec({ question: 'q', options: 'ab', sec: 30 }), /선택지/);
  assert.throws(() => cleanSpec({ question: { toString: () => 'q' }, options: ['a', 'b'], sec: 30 }), /질문/);
  assert.equal(cleanSpec({ question: 'q', options: ['a', 'b'], sec: '45' }).sec, 45);
});

test('presets: tactics, target (live enemies), style, either', () => {
  const ids = PRESETS.map((p) => p.id);
  assert.deepEqual(ids, ['tactics', 'target', 'style', 'either']);
  const by = Object.fromEntries(PRESETS.map((p) => [p.id, p]));
  assert.equal(by.tactics.sec, 30);
  assert.deepEqual(by.tactics.options, ['정면 돌파', '고지대 점령', '마커 조사', '정비·보급']);
  assert.equal(by.target.sec, 20);
  assert.equal(by.target.options, null, 'filled from the live enemies');
  assert.equal(by.style.options.length, 3);
  assert.deepEqual(by.either.options, ['A', 'B']);
  for (const p of PRESETS) if (p.options) assert.ok(cleanSpec({ question: p.question, options: p.options, sec: p.sec }));
});
