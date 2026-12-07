// Poker session flow with a mock chat (modules/xylem/poker.js): votes, fallbacks, Stan's turn, settings from the next hand,
// session end modes, chat notices, winner reward.   node --test tools/dev/test-poker-session.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Poker } from '../../modules/xylem/poker.js';
import { makeDeck } from '../../modules/xylem/poker-engine.js';
import { parseCard } from '../../modules/xylem/poker-eval.js';
import { fakeClock, fakeHost, fakeChat, fakePublicPage, fakePack } from './poker-test-kit.mjs';

const deckOf = (team, stan, board) => {
  const given = `${team} ${stan} ${board}`.split(' ').map(parseCard);
  return [...given, ...makeDeck().filter((c) => !given.includes(c))];
};
const TEAM_WINS = deckOf('As Ah', 'Kd Qc', '2c 7d 9h Js 3d');
const STAN_WINS = deckOf('Kd Qc', 'As Ah', '2c 7d 9h Js 3d');
const DELAYS = { between: 5000, runout: 1500, end: 10000, notice: 2500, state: 100 };

function setup({ settings = {}, deal = () => TEAM_WINS, publicPage = fakePublicPage(), tts, soundboard, notices = true, firstButton = 'stan', stored } = {}) {
  const store = fakeHost(stored || {});
  const clock = fakeClock();
  const chat = fakeChat();
  const pack = fakePack();
  const said = [];
  const chatSender = { configured: () => true, loggedIn: () => true, sendChat: async (t) => { said.push(t); } };
  const p = new Poker({ chat, pack, chatSender, tts, soundboard, publicPage, clock, deal, firstButton, delays: DELAYS, log: () => {} });
  p.updateSettings({ voteSec: 10, notices, ...settings });
  p.setPublicUrl('https://poker.example.com');
  return { p, clock, chat, pack, pg: publicPage, said, store };
}
// play the current hand to its end with checks/calls, letting the vote window run out (no votes → fallback)
function playOut(env, { until = 'over' } = {}) {
  const { p, clock } = env;
  for (let i = 0; i < 80 && p.phase === 'hand'; i++) {
    const h = p.hand;
    if (h.status === 'runout') { clock.advance(DELAYS.runout); continue; }
    if (h.toAct === 'stan') p.stanAct(h.legal().actions.includes('check') ? 'check' : 'call');
    else clock.advance(p.settings.voteSec * 1000 + 1);
    clock.advance(DELAYS.state + 1);
  }
}

test('a full mock session: start → votes → fallbacks → showdown → next hand → session end → page closed', async () => {
  const env = setup({ settings: { hands: 2, endMode: 'hands' } });
  const { p, clock, chat, pg, said } = env;
  assert.equal(p.phase, 'idle');
  await p.startSession();
  assert.equal(p.phase, 'hand');
  assert.equal(pg.running, true, 'team page listener requested');
  assert.match(said[0], /포커/, 'the announcement goes out first');
  assert.ok(!said[0].includes('https://'), 'and carries no link');
  clock.advance(DELAYS.notice);
  assert.match(said[1], /^https:\/\/poker\.example\.com\/TESTTOKEN\/$/, 'the link is its own message');
  assert.equal(p.hand.toAct, 'stan', 'stan is the small blind and acts first');
  p.stanAct('call');
  assert.equal(p.hand.toAct, 'team');
  assert.equal(p.overlayView().vote.options.includes('check'), true);
  chat.say('u1', '!체크'); chat.say('u2', '!체크'); chat.say('u3', '!레이즈');
  clock.advance(DELAYS.state + 1);
  assert.deepEqual(p.overlayView().vote.counts, { check: 2, raise: 1 });
  assert.equal(p.overlayView().vote.total, 3);
  clock.advance(10_000);
  assert.equal(p.hand.street, 'flop', 'chat checked → flop');
  assert.equal(p.overlayView().last.actor, 'team');
  playOut(env);
  assert.equal(p.phase, 'between');
  const v = p.overlayView();
  assert.equal(v.result.reveal, true);
  assert.deepEqual(v.holes.team.sort(), ['Ah', 'As']);
  assert.deepEqual(v.holes.stan.sort(), ['Kd', 'Qc']);
  assert.deepEqual(v.result.winners, ['team']);
  clock.advance(DELAYS.between + 1);
  assert.equal(p.phase, 'hand');
  assert.equal(p.overlayView().handNo, 2);
  assert.equal(p.hand.button, 'team', 'the button moved');
  playOut(env);
  assert.equal(p.phase, 'ended', 'two hands played');
  assert.equal(p.overlayView().session.over, true);
  assert.equal(p.overlayView().session.winner, 'team');
  await p.pageIdle();
  assert.equal(pg.running, false, 'the public listener closes when the session completes');
  clock.advance(DELAYS.end + 1);
  await p.pageIdle();
  assert.equal(p.phase, 'idle');
  assert.equal(pg.running, false, 'public listener stopped after the session');
  assert.equal(clock.pending, 0, 'no timer left behind');
});

test('only one session at a time; stop ends it and closes the page; start again works', async () => {
  const { p, pg, clock } = setup();
  await p.startSession();
  await assert.rejects(p.startSession(), /이미/);
  await p.stopSession();
  assert.equal(p.phase, 'idle');
  assert.equal(pg.running, false);
  assert.equal(clock.pending, 0);
  await p.startSession();
  assert.equal(p.phase, 'hand');
  await p.stopSession();
});

test('team page off, no service, or a listener that fails to start: the session still runs, chat plays blind', async () => {
  const off = setup({ settings: { teamPage: false } });
  await off.p.startSession();
  assert.equal(off.pg.starts, 0, 'no listener when the team page is off');
  assert.equal(off.p.overlayView().link, null);
  assert.ok(!off.said.some((t) => /https?:/.test(t)), 'and no link posted');
  await off.p.stopSession();

  const none = setup({ publicPage: null });
  await none.p.startSession();
  assert.equal(none.p.phase, 'hand');
  assert.equal(none.p.overlayView().link, null);
  await none.p.stopSession();

  const pg = fakePublicPage();
  pg.start = async () => { throw new Error('포트가 이미 쓰이고 있어요'); };
  const bad = setup({ publicPage: pg });
  await bad.p.startSession();
  assert.equal(bad.p.phase, 'hand');
  assert.match(bad.p.warning, /포트/);
  assert.equal(bad.p.overlayView().link, null);
  await bad.p.stopSession();
});

test('votes: tie and no votes use the fallback (passive / check-or-fold)', async () => {
  for (const [fallback, facingBet, want] of [['passive', true, 'call'], ['checkfold', true, 'fold'], ['passive', false, 'check'], ['checkfold', false, 'check']]) {
    const env = setup({ settings: { fallback } });
    const { p, chat, clock } = env;
    await p.startSession();
    if (facingBet) p.stanAct('raise'); else p.stanAct('call');
    assert.equal(p.hand.toAct, 'team');
    chat.say('a', facingBet ? '!레이즈' : '!레이즈'); chat.say('b', '!폴드'); // a tie
    clock.advance(10_001);
    assert.equal(p.overlayView().last.action, want, `${fallback} tie ${facingBet ? 'facing a bet' : 'free'}`);
    await p.stopSession();
  }
  const env = setup({ settings: { fallback: 'checkfold' } });
  await env.p.startSession();
  env.p.stanAct('raise');
  env.clock.advance(10_001); // nobody voted
  assert.equal(env.p.hand.status, 'over');
  assert.equal(env.p.overlayView().last.action, 'fold');
  await env.p.stopSession();
});

test('votes: illegal commands ignored, changed vote replaces, one per viewer, Stan ignored, hidden/non-chat ignored', async () => {
  const { p, chat, clock } = setup();
  await p.startSession();
  p.stanAct('raise'); // chat faces a bet: check is illegal
  chat.say('u1', '!체크');
  chat.say('u2', '!콜');
  chat.say('u2', '!폴드'); // changed vote
  chat.say('u3', '!폴드');
  chat.say('u3', '!폴드');
  chat.say('stan-acct', '!콜', 'streamer'); // Stan's own chat account
  chat.say('u4', '!올인'); // not in fixed limit
  chat.say('u5', '!레이즈 2배'); // not in fixed limit
  chat.emit('live-chat', [{ kind: 'chat', uid: 'h', nick: 'h', text: '!콜', role: '', hidden: true }, { kind: 'donation', uid: 'd', nick: 'd', text: '!콜' }, { kind: 'chat', nick: 'nouid', text: '!콜' }]);
  chat.say('mgr', '!콜', 'manager');
  clock.advance(DELAYS.state + 1);
  assert.deepEqual(p.overlayView().vote.counts, { fold: 2, call: 1 });
  assert.equal(p.overlayView().vote.total, 3);
  clock.advance(10_001);
  assert.equal(p.overlayView().last.action, 'fold');
  await p.stopSession();
});

test('votes: after the window closes, votes are ignored (Stan\'s turn, and the next window starts empty)', async () => {
  const { p, chat, clock } = setup();
  await p.startSession();
  p.stanAct('call');
  chat.say('u1', '!레이즈');
  clock.advance(9_999);
  chat.say('u2', '!체크'); // just inside the window
  clock.advance(2);
  assert.equal(p.overlayView().last.action, 'check', '1 raise vs 1 check is a tie → passive check');
  chat.say('late', '!레이즈'); // window closed; now it's the flop and chat acts first: a NEW window, vote counts there
  clock.advance(DELAYS.state + 1);
  assert.equal(p.overlayView().vote.counts.raise, 1);
  clock.advance(10_001); // flop window ends: raise is the only vote
  assert.equal(p.overlayView().last.action, 'raise');
  // now it's stan's turn: nobody votes, whatever they type
  assert.equal(p.hand.toAct, 'stan');
  chat.say('late2', '!콜');
  assert.equal(p.overlayView().vote, null);
  await p.stopSession();
});

test('no-limit votes: !레이즈 2배 / 팟 / !올인 count as their own actions', async () => {
  const { p, chat, clock } = setup({ settings: { betting: 'nolimit' } });
  await p.startSession();
  p.stanAct('call');
  chat.say('a', '!레이즈 팟'); chat.say('b', '!레이즈 팟'); chat.say('c', '!올인'); chat.say('d', '!레이즈 2배');
  clock.advance(DELAYS.state + 1);
  assert.deepEqual(p.overlayView().vote.counts, { raisepot: 2, allin: 1, raise2x: 1 });
  clock.advance(10_001);
  assert.equal(p.overlayView().last.action, 'raisepot');
  await p.stopSession();
});

test('Stan can act only on his turn and only legally', async () => {
  const { p } = setup();
  await p.startSession();
  assert.throws(() => p.stanAct('check'), /할 수 없/);
  p.stanAct('call');
  assert.throws(() => p.stanAct('check'), /차례/);
  await p.stopSession();
  assert.throws(() => p.stanAct('check'), /세션/);
});

test('settings apply from the next hand only; the stack only at session start', async () => {
  const env = setup({ settings: { endMode: 'hands', hands: 5 } });
  const { p, clock } = env;
  await p.startSession();
  assert.equal(p.hand.sb, 10);
  p.updateSettings({ betting: 'nolimit', sb: 50, bb: 100, stack: 9999, voteSec: 30, maxRaises: 2 });
  p.stanAct('call');
  assert.equal(p.hand.sb, 10, 'blinds of the running hand do not change');
  assert.equal(p.hand.betting, 'fixed');
  assert.ok(!p.hand.legal().actions.includes('allin'));
  assert.equal(p.overlayView().vote.endsAt - clock.now(), 10_000, 'the open vote window keeps its length');
  playOut(env);
  clock.advance(DELAYS.between + 1);
  assert.equal(p.hand.sb, 50);
  assert.equal(p.hand.bb, 100);
  assert.equal(p.hand.betting, 'nolimit');
  assert.ok(p.overlayView().stacks.team + p.overlayView().stacks.stan <= 2000 + 1, 'starting stack unchanged mid-session');
  await p.stopSession();
});

test('session end modes: hands, bust, whichever first', async () => {
  const hands = setup({ settings: { endMode: 'hands', hands: 1 } });
  await hands.p.startSession();
  playOut(hands);
  assert.equal(hands.p.phase, 'ended');
  assert.equal(hands.p.overlayView().session.reason, 'hands');
  await hands.p.stopSession();

  // bust: a shove each hand until somebody has nothing
  const bust = setup({ settings: { endMode: 'bust', hands: 1, betting: 'nolimit', stack: 100, sb: 10, bb: 20 }, deal: () => STAN_WINS });
  await bust.p.startSession();
  bust.p.stanAct('allin');
  bust.clock.advance(10_001); // nobody voted: the fallback calls
  for (let k = 0; k < 3; k++) bust.clock.advance(DELAYS.runout);
  assert.equal(bust.p.phase, 'ended');
  assert.equal(bust.p.overlayView().session.reason, 'bust');
  assert.equal(bust.p.overlayView().session.winner, 'stan');
  await bust.p.stopSession();

  const either = setup({ settings: { endMode: 'either', hands: 2 } });
  await either.p.startSession();
  playOut(either); either.clock.advance(DELAYS.between + 1); playOut(either);
  assert.equal(either.p.overlayView().session.reason, 'hands');
  await either.p.stopSession();
});

test('all-in: the board runs out on a timer and both hands only flip at the showdown', async () => {
  const { p, clock, chat } = setup({ settings: { betting: 'nolimit' } });
  await p.startSession();
  p.stanAct('allin');
  chat.say('u', '!콜');
  clock.advance(10_001);
  assert.equal(p.hand.status, 'runout');
  assert.equal(p.overlayView().board.length, 0);
  assert.equal(p.overlayView().holes.team, null, 'still hidden during the run-out');
  clock.advance(DELAYS.runout);
  assert.equal(p.overlayView().board.length, 3);
  clock.advance(DELAYS.runout);
  assert.equal(p.overlayView().board.length, 4);
  clock.advance(DELAYS.runout);
  assert.equal(p.overlayView().board.length, 5);
  assert.equal(p.overlayView().result.reveal, true);
  assert.deepEqual(p.overlayView().holes.stan.sort(), ['Kd', 'Qc']);
  await p.stopSession();
});

test('chat notices: link, hand start, chat decision, result; paced; off by the toggle (link still posted)', async () => {
  const on = setup();
  await on.p.startSession();
  on.p.stanAct('call');
  on.clock.advance(10_001);
  for (let i = 0; i < 6; i++) on.clock.advance(DELAYS.notice);
  assert.ok(on.said.length >= 3, `notices: ${JSON.stringify(on.said)}`);
  assert.ok(on.said.some((t) => /판/.test(t)), 'hand start');
  assert.ok(on.said.some((t) => /채팅/.test(t)), 'chat decision');
  await on.p.stopSession();

  const paced = setup();
  await paced.p.startSession();
  paced.p.stanAct('call');
  assert.ok(paced.said.length <= 1, 'notices wait their turn instead of all going out in one tick');
  await paced.p.stopSession();

  const off = setup({ notices: false });
  await off.p.startSession();
  off.p.stanAct('call');
  off.clock.advance(10_001);
  for (let i = 0; i < 6; i++) off.clock.advance(DELAYS.notice);
  assert.equal(off.said.length, 1, 'only the team-page link when notices are off');
  assert.match(off.said[0], /TESTTOKEN/);
  assert.ok(!off.said.some((t) => /포커 시작|번째 판/.test(t)));
  await off.p.stopSession();
});

test('turning teamPage off hides the retired link at once and drops queued announcements for that token', async () => {
  const env = setup();
  await env.p.startSession();
  // start greeting was sent immediately; the link notice is queued for DELAYS.notice
  assert.equal(env.said.length, 1);
  env.p.updateSettings({ teamPage: false });
  assert.equal(env.p.stanView().teamLink, null, 'Off settings immediately hides the retired team link');
  await env.p.pageIdle();
  env.clock.advance(DELAYS.notice * 3);
  assert.ok(!env.said.some((t) => /TESTTOKEN/.test(t)), 'queued link notice for the retired token is dropped');
  await env.p.stopSession();
});

test('winner reward: none / tts / sound / both, at the end of the session', async () => {
  for (const [reward, wantTts, wantSound] of [['none', 0, 0], ['tts', 1, 0], ['sound', 0, 1], ['both', 1, 1]]) {
    const calls = { tts: [], sound: [] };
    const tts = { synth: async (text) => { calls.tts.push(text); return { id: 'a'.repeat(16), ms: 100 }; } };
    const soundboard = { play: async (id) => { calls.sound.push(id); }, has: (id) => id === 's1' };
    const env = setup({ tts, soundboard, settings: { endMode: 'hands', hands: 1, reward, rewardText: '채팅 팀 만세!', rewardSound: 's1' } });
    await env.p.startSession();
    playOut(env);
    await new Promise((r) => setImmediate(r));
    assert.equal(env.p.phase, 'ended');
    assert.equal(calls.tts.length, wantTts, `${reward} tts`);
    assert.equal(calls.sound.length, wantSound, `${reward} sound`);
    if (wantTts) assert.equal(calls.tts[0], '채팅 팀 만세!');
    if (wantSound) assert.equal(calls.sound[0], 's1');
    await env.p.stopSession();
  }
  const env = setup({ tts: null, soundboard: null, settings: { endMode: 'hands', hands: 1, reward: 'both', rewardText: 'x', rewardSound: 'y' } });
  await env.p.startSession();
  playOut(env);
  assert.equal(env.p.phase, 'ended', 'a missing tts/soundboard service never breaks the session');
  await env.p.stopSession();
});

test('no hand state is written to disk (only settings and presets)', async () => {
  const env = setup();
  await env.p.startSession();
  env.p.stanAct('call');
  const dump = JSON.stringify([...env.store.entries()]);
  assert.ok(!/"(As|Ah|Kd|Qc)"/.test(dump), 'no card in any saved state');
  assert.deepEqual([...env.store.keys()], ['poker']);
  await env.p.stopSession();
});
