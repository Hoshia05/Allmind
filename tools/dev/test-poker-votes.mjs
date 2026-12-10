// Chat votes for the poker team (modules/xylem/poker-votes.js).   node --test tools/dev/test-poker-votes.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVote, VoteBox, resolveVote } from '../../modules/xylem/poker-votes.js';

test('commands: !체크 !콜 !레이즈 !폴드 !올인, with 2배 / 팟 after !레이즈', () => {
  assert.equal(parseVote('!체크'), 'check');
  assert.equal(parseVote('!콜'), 'call');
  assert.equal(parseVote('!레이즈'), 'raise');
  assert.equal(parseVote('!폴드'), 'fold');
  assert.equal(parseVote('!올인'), 'allin');
  assert.equal(parseVote('!레이즈 2배'), 'raise2x');
  assert.equal(parseVote('!레이즈 팟'), 'raisepot');
  assert.equal(parseVote('  !콜  '), 'call');
  assert.equal(parseVote('!레이즈   팟'), 'raisepot');
});

test('anything else is not a vote', () => {
  for (const t of ['콜', 'call', '!call', '!콜콜', '!레이즈 3배', '!레이즈 팟 팟', '안녕 !콜', '!', '', '!체크해', null, undefined, 42, '!레이즈2배']) assert.equal(parseVote(t), null, String(t));
});

test('one vote per viewer; a later vote replaces an earlier one', () => {
  const b = new VoteBox(['fold', 'call', 'raise']);
  assert.equal(b.cast('u1', 'call'), true);
  assert.equal(b.cast('u1', 'call'), false, 'the same vote again changes nothing');
  assert.deepEqual(b.counts(), { call: 1 });
  assert.equal(b.cast('u1', 'fold'), true);
  assert.deepEqual(b.counts(), { fold: 1 });
  b.cast('u2', 'fold');
  b.cast('u3', 'raise');
  assert.deepEqual(b.counts(), { fold: 2, raise: 1 });
  assert.equal(b.total, 3);
});

test('a vote for something illegal now is ignored and keeps the earlier vote', () => {
  const b = new VoteBox(['fold', 'call', 'raise']);
  b.cast('u1', 'call');
  assert.equal(b.cast('u1', 'check'), false);
  assert.equal(b.cast('u1', 'allin'), false);
  assert.deepEqual(b.counts(), { call: 1 });
  assert.equal(b.cast('', 'call'), false, 'no viewer id → no vote');
  assert.equal(b.cast(undefined, 'call'), false);
});

test('winner: the most voted action; a tie or no votes uses the fallback', () => {
  const legalBet = ['fold', 'call', 'raise'];
  const legalFree = ['fold', 'check', 'raise'];
  assert.equal(resolveVote({ call: 3, fold: 1 }, legalBet, 'passive'), 'call');
  assert.equal(resolveVote({ raise: 2, call: 1 }, legalBet, 'passive'), 'raise');
  // tie
  assert.equal(resolveVote({ raise: 2, fold: 2 }, legalBet, 'passive'), 'call', 'passive: facing a bet → call');
  assert.equal(resolveVote({ raise: 2, fold: 2 }, legalFree, 'passive'), 'check', 'passive: check when free');
  assert.equal(resolveVote({ raise: 2, fold: 2 }, legalBet, 'checkfold'), 'fold', 'check-or-fold: facing a bet → fold');
  assert.equal(resolveVote({ raise: 2, fold: 2 }, legalFree, 'checkfold'), 'check');
  // nobody voted
  assert.equal(resolveVote({}, legalBet, 'passive'), 'call');
  assert.equal(resolveVote({}, legalFree, 'passive'), 'check');
  assert.equal(resolveVote({}, legalBet, 'checkfold'), 'fold');
  assert.equal(resolveVote({}, legalFree, 'checkfold'), 'check');
  // a tie below the top does not matter
  assert.equal(resolveVote({ raise: 3, fold: 1, call: 1 }, legalBet, 'checkfold'), 'raise');
  // a winner that is not legal any more is never picked
  assert.equal(resolveVote({ check: 5 }, legalBet, 'passive'), 'call');
});
