// Heads-up hold'em state machine + session (modules/xylem/poker-engine.js).   node --test tools/dev/test-poker-engine.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hand, Session, makeDeck, shuffle } from '../../modules/xylem/poker-engine.js';
import { parseCard } from '../../modules/xylem/poker-eval.js';
import { overlayView } from '../../modules/xylem/poker-views.js';

const cards = (s) => s.split(' ').map(parseCard);
// deal order: team hole ×2, stan hole ×2, board ×5 (flop 3, turn, river). Filler keeps the deck 52 long.
function deckOf(team, stan, board) {
  const given = cards(`${team} ${stan} ${board}`);
  return [...given, ...makeDeck().filter((c) => !given.includes(c))];
}
const BOARD_LOW = '2c 7d 9h Js 3d';
// team: pair of aces beats stan: king high
const TEAM_WINS = deckOf('As Ah', 'Kd Qc', BOARD_LOW);
const STAN_WINS = deckOf('Kd Qc', 'As Ah', BOARD_LOW);
const base = { stacks: { team: 1000, stan: 1000 }, button: 'stan', sb: 10, bb: 20, betting: 'fixed', maxRaises: 4 };
const mk = (o = {}) => new Hand({ ...base, deck: TEAM_WINS, ...o });
const act = (h, ...steps) => { for (const s of steps) { const [who, a] = s.split(':'); h.act(who, a); } return h; };
const sum = (h) => h.players.team.stack + h.players.stan.stack;

test('deck: 52 distinct cards, shuffle keeps them all and uses the given RNG', () => {
  const d = makeDeck();
  assert.equal(new Set(d).size, 52);
  const s = shuffle(d, () => 0); // deterministic rng
  assert.equal(new Set(s).size, 52);
  assert.notDeepEqual(s, d);
  assert.deepEqual(shuffle(d, () => 0), s, 'same rng, same order');
  const s2 = shuffle(makeDeck());
  assert.equal(new Set(s2).size, 52);
});

test('blinds: the button is the small blind, acts first preflop; the other side acts first after the flop', () => {
  const h = mk();
  assert.equal(h.players.stan.bet, 10);
  assert.equal(h.players.team.bet, 20);
  assert.equal(h.pot, 30);
  assert.equal(h.toAct, 'stan');
  assert.deepEqual(h.legal().actions.sort(), ['call', 'fold', 'raise']);
  assert.equal(h.legal().callAmount, 10);
  act(h, 'stan:call');
  assert.equal(h.toAct, 'team', 'big blind has the option');
  assert.deepEqual(h.legal().actions.sort(), ['check', 'fold', 'raise']);
  act(h, 'team:check');
  assert.equal(h.street, 'flop');
  assert.equal(h.board.length, 3);
  assert.equal(h.toAct, 'team');
  act(h, 'team:check', 'stan:check');
  assert.equal(h.street, 'turn');
  assert.equal(h.board.length, 4);
});

test('fold on every street: the other side wins the pot, chips are conserved, hidden hands stay hidden', () => {
  for (const [street, steps] of [
    ['preflop', ['stan:fold']],
    ['flop', ['stan:call', 'team:check', 'team:check', 'stan:fold']],
    ['turn', ['stan:call', 'team:check', 'team:check', 'stan:check', 'team:check', 'stan:fold']],
    ['river', ['stan:call', 'team:check', 'team:check', 'stan:check', 'team:check', 'stan:check', 'team:check', 'stan:fold']],
  ]) {
    const h = mk();
    // stan folds → team wins; (a fold by stan is always last in these lines; the actor before a fold can be either side)
    act(h, ...steps.map((s) => s));
    assert.equal(h.status, 'over', street);
    assert.equal(h.result.reason, 'fold');
    assert.deepEqual(h.result.winners, ['team']);
    assert.equal(sum(h), 2000, `${street}: chips conserved`);
    assert.equal(h.players.team.stack > 1000, true);
    assert.equal(h.result.reveal, false, 'no showdown, no reveal');
  }
});

test('fold by the team on the flop gives stan the pot', () => {
  const h = mk();
  act(h, 'stan:call', 'team:check', 'team:raise', 'stan:raise', 'team:fold');
  assert.deepEqual(h.result.winners, ['stan']);
  assert.equal(h.players.stan.stack, 1040, 'stan wins the 20 preflop + the 20 flop bet of the team');
  assert.equal(h.players.team.stack, 960);
  assert.equal(sum(h), 2000);
});

test('checked to showdown: best hand wins, board revealed, hands revealed', () => {
  const h = mk();
  act(h, 'stan:call', 'team:check', 'team:check', 'stan:check', 'team:check', 'stan:check', 'team:check', 'stan:check');
  assert.equal(h.status, 'over');
  assert.equal(h.result.reason, 'showdown');
  assert.equal(h.result.reveal, true);
  assert.deepEqual(h.result.winners, ['team']);
  assert.equal(h.players.team.stack, 1020);
  assert.equal(h.players.stan.stack, 980);
  assert.equal(h.board.length, 5);
  assert.ok(h.result.desc.team && h.result.desc.stan);
});

test('stan wins when his cards are better; split pot when the board plays', () => {
  const s = mk({ deck: STAN_WINS });
  act(s, 'stan:call', 'team:check', 'team:check', 'stan:check', 'team:check', 'stan:check', 'team:check', 'stan:check');
  assert.deepEqual(s.result.winners, ['stan']);
  const split = mk({ deck: deckOf('2c 3d', '2d 3c', 'As Ks Qs Js Ts') });
  act(split, 'stan:call', 'team:check', 'team:check', 'stan:check', 'team:check', 'stan:check', 'team:check', 'stan:check');
  assert.equal(split.result.split, true);
  assert.deepEqual(split.result.winners.sort(), ['stan', 'team']);
  assert.equal(split.players.team.stack, 1000);
  assert.equal(split.players.stan.stack, 1000);
});

test('fixed limit: raise sizes are the big blind on preflop/flop and double on turn/river', () => {
  const h = mk();
  act(h, 'stan:raise');
  assert.equal(h.players.stan.bet, 40, 'preflop raise to 2 big blinds');
  act(h, 'team:call', );
  assert.equal(h.street, 'flop');
  act(h, 'team:raise');
  assert.equal(h.players.team.bet, 20, 'flop bet = small bet');
  act(h, 'stan:call');
  assert.equal(h.street, 'turn');
  act(h, 'team:raise');
  assert.equal(h.players.team.bet, 40, 'turn bet = big bet');
  act(h, 'stan:raise');
  assert.equal(h.players.stan.bet, 80, 'turn raise to 2 big bets');
});

test('fixed limit: raise cap per street (maxRaises) and no all-in key', () => {
  const h = mk({ maxRaises: 2 });
  act(h, 'stan:raise', 'team:raise');
  assert.ok(!h.legal().actions.includes('raise'), 'cap of 2 raises reached preflop');
  assert.deepEqual(h.legal().actions.sort(), ['call', 'fold']);
  assert.throws(() => h.act('stan', 'raise'), /not legal|할 수 없/);
  assert.throws(() => h.act('stan', 'allin'));
  const f = mk({ maxRaises: 4 });
  act(f, 'stan:call', 'team:check');
  act(f, 'team:raise', 'stan:raise', 'team:raise', 'stan:raise');
  assert.ok(!f.legal().actions.includes('raise'), 'bet + 3 raises = 4 on the flop');
  const one = mk({ maxRaises: 1 });
  act(one, 'stan:raise');
  assert.ok(!one.legal().actions.includes('raise'));
});

test('illegal actions throw and change nothing: wrong turn, check facing a bet, call with nothing to call', () => {
  const h = mk();
  assert.throws(() => h.act('team', 'check'), /차례|turn/);
  assert.throws(() => h.act('stan', 'check'));
  const before = JSON.stringify(h.players);
  assert.throws(() => h.act('stan', 'banana'));
  assert.equal(JSON.stringify(h.players), before);
  act(h, 'stan:call', 'team:check');
  assert.throws(() => h.act('team', 'call'), 'nothing to call');
});

test('no-limit: raise = min raise, 2배 = double the bet, 팟 = pot-sized, 올인 = everything', () => {
  const h = mk({ betting: 'nolimit' });
  assert.deepEqual(h.legal().actions.sort(), ['allin', 'call', 'fold', 'raise', 'raise2x', 'raisepot']);
  act(h, 'stan:call', 'team:check');
  const l = h.legal(); // flop, team to act, pot 40, nothing bet
  assert.equal(l.raiseTo.raise, 20, 'min bet = big blind');
  assert.equal(l.raiseTo.raise2x, 40);
  assert.equal(l.raiseTo.raisepot, 40);
  assert.equal(l.raiseTo.allin, 1000 - 20);
  act(h, 'team:raisepot');
  assert.equal(h.players.team.bet, 40);
  const l2 = h.legal(); // stan: facing 40 into a pot of 80 → pot raise = 40 + (80 + 40) = 160
  assert.equal(l2.callAmount, 40);
  assert.equal(l2.raiseTo.raisepot, 160);
  assert.equal(l2.raiseTo.raise, 80, 'min raise = call + the last raise size');
  assert.equal(l2.raiseTo.raise2x, 80);
  act(h, 'stan:raise2x');
  assert.equal(h.players.stan.bet, 80);
  act(h, 'team:allin');
  assert.equal(h.players.team.stack, 0);
  assert.equal(h.players.team.allIn, true);
});

test('no-limit has no raise cap', () => {
  const h = mk({ betting: 'nolimit', maxRaises: 1 });
  act(h, 'stan:raise', 'team:raise', 'stan:raise', 'team:raise', 'stan:raise');
  assert.ok(h.legal().actions.includes('raise'));
});

test('preflop all-in: the board runs out step by step and the best hand takes everything', () => {
  const h = mk({ betting: 'nolimit' });
  act(h, 'stan:allin', 'team:call');
  assert.equal(h.status, 'runout');
  assert.equal(h.board.length, 0, 'nothing revealed yet, still preflop');
  h.runoutStep();
  assert.equal(h.board.length, 3);
  h.runoutStep(); assert.equal(h.board.length, 4);
  h.runoutStep(); assert.equal(h.board.length, 5);
  assert.equal(h.status, 'over');
  assert.deepEqual(h.result.winners, ['team']);
  assert.equal(h.players.team.stack, 2000);
  assert.equal(h.players.stan.stack, 0);
  assert.throws(() => h.act('team', 'check'));
});

test('uneven stacks: the part of a bet nobody can call goes back to its owner', () => {
  const h = mk({ betting: 'nolimit', stacks: { team: 1000, stan: 100 } });
  act(h, 'stan:call', 'team:allin');
  assert.equal(h.toAct, 'stan');
  assert.equal(h.legal().callAmount, 80, 'stan can only put in what he has left');
  act(h, 'stan:call');
  assert.equal(h.status, 'runout');
  assert.equal(h.players.team.stack, 900);
  assert.equal(h.pot, 200, 'only the matched 100 each is in the pot');
  while (h.status === 'runout') h.runoutStep();
  assert.deepEqual(h.result.winners, ['team']);
  assert.equal(h.players.team.stack, 1100);
  assert.equal(h.players.stan.stack, 0);
  assert.equal(sum(h), 1100);
});

test('a short call ends the betting without a side pot, a lost all-in stack loses only what it had', () => {
  const h = mk({ betting: 'nolimit', stacks: { team: 100, stan: 1000 }, deck: STAN_WINS });
  act(h, 'stan:allin'); // stan shoves, team calls all-in for less
  act(h, 'team:call');
  while (h.status === 'runout') h.runoutStep();
  assert.equal(h.result.winners[0], 'stan');
  assert.equal(h.players.team.stack, 0);
  assert.equal(h.players.stan.stack, 1100);
});

test('blinds larger than a stack: the player is all-in on posting and the hand runs out', () => {
  const h = mk({ stacks: { team: 15, stan: 1000 } });
  assert.equal(h.players.team.allIn, true);
  assert.equal(h.players.team.bet, 15);
  assert.equal(h.toAct, 'stan');
  act(h, 'stan:call');
  while (h.status === 'runout') h.runoutStep();
  assert.equal(h.status, 'over');
  assert.equal(sum(h), 1015);
});

test('legal() gives the actor and nothing when the hand is over', () => {
  const h = mk();
  assert.equal(h.legal().actor, 'stan');
  act(h, 'stan:fold');
  assert.equal(h.legal(), null);
  assert.equal(h.toAct, null);
});

test('Session: button alternates, stacks carry over, chips are conserved over many random hands', () => {
  let seed = 20261207;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const s = new Session({ stack: 500, firstButton: 'team' });
  const cfg = { sb: 10, bb: 20, betting: 'fixed', maxRaises: 4, endMode: 'either', hands: 200 };
  const buttons = [];
  let guard = 0;
  while (!s.over(cfg) && guard++ < 250) {
    const h = s.startHand(cfg, shuffle(makeDeck(), rnd));
    buttons.push(h.button);
    let n = 0;
    while (h.status !== 'over' && n++ < 200) {
      if (h.status === 'runout') { h.runoutStep(); continue; }
      const a = h.legal().actions;
      h.act(h.toAct, a[Math.floor(rnd() * a.length)]);
    }
    assert.equal(h.status, 'over');
    s.finishHand(h);
    assert.equal(s.stacks.team + s.stacks.stan, 1000, 'chips are conserved');
  }
  for (let i = 1; i < buttons.length; i++) assert.notEqual(buttons[i], buttons[i - 1]);
  assert.equal(buttons[0], 'team');
  assert.ok(s.over(cfg), 'deterministic session ends within hand/bust limit');
});

test('Session end modes: hands / bust / whichever first', () => {
  const play = (s, cfg, winner = 'team') => {
    const h = s.startHand(cfg);
    h.act(h.toAct, 'fold'); // the button folds the blinds away
    s.finishHand(h);
    return h;
  };
  const cfgOf = (endMode, hands) => ({ sb: 10, bb: 20, betting: 'fixed', maxRaises: 4, endMode, hands });
  const a = new Session({ stack: 1000, firstButton: 'stan' });
  assert.equal(a.over(cfgOf('hands', 2)), null);
  play(a, cfgOf('hands', 2));
  assert.equal(a.over(cfgOf('hands', 2)), null);
  play(a, cfgOf('hands', 2));
  assert.equal(a.over(cfgOf('hands', 2)).reason, 'hands');
  assert.equal(a.over(cfgOf('bust', 2)), null, 'bust mode ignores the hand count');
  assert.equal(a.over(cfgOf('either', 2)).reason, 'hands');
  // bust: one side has nothing left
  const shove = (s, cfg) => {
    const h = s.startHand(cfg);
    h.act(h.toAct, 'allin'); h.act(h.toAct, 'call');
    while (h.status === 'runout') h.runoutStep();
    s.finishHand(h);
  };
  const nl = (endMode, hands) => ({ ...cfgOf(endMode, hands), betting: 'nolimit' });
  const b = new Session({ stack: 40, firstButton: 'stan' });
  const bc = nl('bust', 99);
  let n = 0;
  while (!b.over(bc) && n++ < 200) shove(b, bc);
  assert.equal(b.over(bc).reason, 'bust');
  assert.ok(['team', 'stan'].includes(b.over(bc).winner));
  assert.equal(b.over(cfgOf('either', 99)).reason, 'bust', 'whichever comes first: a bust ends it');
  assert.equal(b.over(cfgOf('hands', 99)), null, 'after N hands: a busted side buys in again instead (see test-poker-review.mjs)');
  const c = new Session({ stack: 1000, firstButton: 'stan' });
  for (let i = 0; i < 3; i++) play(c, cfgOf('either', 3));
  assert.equal(c.over(cfgOf('either', 3)).reason, 'hands');
  assert.equal(c.over(cfgOf('either', 4)), null, 'a larger count set for the next hand keeps it going');
});

test('Session: a hand cannot start when the session is over, or while the previous hand is unfinished', () => {
  const s = new Session({ stack: 1000, firstButton: 'stan' });
  const cfg = { sb: 10, bb: 20, betting: 'fixed', maxRaises: 4, endMode: 'hands', hands: 1 };
  const h = s.startHand(cfg);
  assert.throws(() => s.startHand(cfg), /끝나지|unfinished/);
  h.act('stan', 'fold');
  s.finishHand(h);
  assert.throws(() => s.startHand(cfg), /끝났|over/);
});

test('Showdown winCards highlights: wheel, flush > straight, split pot (board plays & both sides), kicker, full house > flush', () => {
  const showdown = (team, stan, board) => {
    const h = mk({ deck: deckOf(team, stan, board), betting: 'nolimit' });
    act(h, 'stan:allin', 'team:call');
    while (h.status === 'runout') h.runoutStep();
    assert.equal(h.status, 'over');
    assert.equal(h.result.reveal, true);
    return overlayView({ phase: 'between', handNo: 1, cfg: { endMode: 'hands', hands: 1, betting: 'nolimit' }, session: null, hand: h, vote: null, last: null, sessionEnd: null, link: null, warning: null, now: 0 });
  };

  // 1. A-2-3-4-5 wheel straight
  const wheel = showdown('As 2d', 'Kh Qd', '3c 4h 5s Jc 9d');
  assert.deepEqual(wheel.result.winners, ['team']);
  assert.deepEqual([...wheel.result.winCards].sort(), ['2d', '3c', '4h', '5s', 'As'].sort());

  // 2. Flush beating a straight
  const flushVsStr = showdown('Ks 9s', '6h 3c', 'As Qs 2s 4d 5c');
  assert.deepEqual(flushVsStr.result.winners, ['team']);
  assert.deepEqual([...flushVsStr.result.winCards].sort(), ['2s', '9s', 'As', 'Ks', 'Qs'].sort());

  // 3a. Split pot where the board plays
  const splitBoard = showdown('2c 3d', '2h 4c', 'As Ks Qs Js Ts');
  assert.equal(splitBoard.result.split, true);
  assert.deepEqual([...splitBoard.result.winCards].sort(), ['As', 'Js', 'Ks', 'Qs', 'Ts'].sort());

  // 3b. Split pot where both sides contribute a hole card
  const splitHoles = showdown('Ah 2d', 'As 2c', 'Ac Kd Qs Js 9h');
  assert.equal(splitHoles.result.split, true);
  assert.deepEqual([...splitHoles.result.winCards].sort(), ['Ac', 'Ah', 'As', 'Js', 'Kd', 'Qs'].sort());

  // 4. Kicker decides
  const kicker = showdown('Ah Kd', 'As Qc', 'Ac 9s 7h 5d 2c');
  assert.deepEqual(kicker.result.winners, ['team']);
  assert.deepEqual([...kicker.result.winCards].sort(), ['7h', '9s', 'Ac', 'Ah', 'Kd'].sort());

  // 5. Full house vs flush
  const fhVsFlush = showdown('Kd Kc', 'As 9s', 'Kh Qs 2s 3s Qc');
  assert.deepEqual(fhVsFlush.result.winners, ['team']);
  assert.deepEqual([...fhVsFlush.result.winCards].sort(), ['Kc', 'Kd', 'Kh', 'Qc', 'Qs'].sort());
});
