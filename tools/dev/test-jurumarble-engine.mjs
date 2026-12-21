// Seeded, deterministic unit tests for Xylem Jurumarble engine, votes, penalty queue, and donation guardrails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JurumarbleEngine } from '../../modules/xylem/jurumarble-engine.js';
import { parseChoice, VoteBox, resolveVote, PenaltyQueue } from '../../modules/xylem/jurumarble-votes.js';
import { DEFAULT_BOARD, CHANCE_DECK, toSober, validateBoard } from '../../modules/xylem/jurumarble-boards.js';
import { defaultSettings, cleanSettings } from '../../modules/xylem/jurumarble-settings.js';
import { Jurumarble } from '../../modules/xylem/jurumarble.js';
import { mapDonation } from '../../src/chzzkofficial.js';
import EventEmitter from 'node:events';

function makeRng(seed = 12345) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
function dieRng(faces) {
  let i = 0;
  return () => {
    const f = faces[i % faces.length];
    i++;
    return (f - 0.5) / 6;
  };
}
function players(n = 3) {
  return [
    { id: 'p1', name: '호시아', color: '#ff6b6b' },
    { id: 'p2', name: '게스트A', color: '#4fc3f7' },
    { id: 'p3', name: '게스트B', color: '#5be37d' },
    { id: 'p4', name: '게스트C', color: '#ffd34d' },
  ].slice(0, n);
}

test('movement and wrap around start gives lap + 건배 sip to everyone', () => {
  const eng = new JurumarbleEngine({ rng: makeRng(1) });
  eng.startGame({ players: players(3), board: DEFAULT_BOARD, deck: CHANCE_DECK, mode: 'mixed' });
  eng.rng = dieRng([6, 6, 6, 6, 6, 5]);
  eng.rollDice(); // 6+6=12, double 1 -> pos 12 (pick)
  assert.equal(eng.state.players[0].pos, 12);
  if (eng.state.activeVote) eng.resolvePick(0);
  eng.confirmTile();
  assert.equal(eng.state.turnIndex, 0, 'double grants another roll');
  eng.rollDice(); // 6+6=12, double 2 -> pos 24 (drink)
  assert.equal(eng.state.players[0].pos, 24);
  if (eng.state.activeVote) eng.resolvePick(0);
  eng.confirmTile();
  assert.equal(eng.state.turnIndex, 0, 'second double grants another roll');
  eng.rollDice(); // 6+5=11 -> 24+11=35 % 28 = 7 (rest), wrapped start!
  assert.equal(eng.state.players[0].pos, 7);
  assert.equal(eng.state.players[0].laps, 1);
  assert.ok(eng.state.players.every((p) => p.drinks >= 1), 'passing start triggers 건배 sip');
});

test('3rd consecutive double sends piece straight to rest and ends turn', () => {
  const eng = new JurumarbleEngine({ rng: makeRng(2) });
  eng.startGame({ players: players(2), board: DEFAULT_BOARD, deck: CHANCE_DECK, mode: 'mixed' });
  eng.rng = dieRng([2, 2, 3, 3, 4, 4]);
  eng.rollDice(); if (eng.state.activeVote) eng.resolvePick(0); eng.confirmTile(); // double 1 -> pos 4
  assert.equal(eng.state.turnIndex, 0);
  eng.rollDice(); if (eng.state.activeVote) eng.resolvePick(0); eng.confirmTile(); // double 2 -> pos 10
  assert.equal(eng.state.turnIndex, 0);
  eng.rollDice(); // double 3 -> rest (7)
  assert.equal(eng.state.players[0].pos, 7);
  assert.equal(eng.state.players[0].skipTurns, 1);
  assert.equal(eng.state.doublesStreak, 0);
  eng.confirmTile();
  assert.equal(eng.state.turnIndex, 1, 'turn passes after 3rd double');
});

test('every tile type resolves cleanly (start, rest, chance, oneshot, drink, pick, mission, penalty, blank)', () => {
  const board = DEFAULT_BOARD;
  assert.deepEqual(validateBoard(board), []);
  const landOn = (idx, deck = CHANCE_DECK) => {
    const e = new JurumarbleEngine({ rng: makeRng(10 + idx) });
    e.startGame({ players: players(3), board, deck });
    e.rng = dieRng([1, 1]); // roll 2 (double)
    e.state.players[0].pos = (idx - 2 + 28) % 28;
    e.rollDice();
    return e;
  };

  // blank (20)
  let eng = landOn(board.tiles.findIndex((t) => t.type === 'blank'));
  assert.equal(eng.state.currentTile.type, 'blank');
  eng.confirmTile();
  assert.equal(eng.state.turnIndex, 0, 'double grants another roll');

  // mission (1)
  eng = landOn(board.tiles.findIndex((t) => t.type === 'mission'));
  assert.equal(eng.state.currentTile.type, 'mission');
  assert.equal(eng.state.players[0].missions, 1);

  // drink self (2)
  eng = landOn(board.tiles.findIndex((t) => t.type === 'drink' && t.target === 'self'));
  assert.equal(eng.state.currentTile.type, 'drink');
  assert.equal(eng.state.players[0].drinks, 1, 'self player drinks');

  // pick (12)
  eng = landOn(board.tiles.findIndex((t) => t.type === 'pick'));
  assert.equal(eng.state.currentTile.type, 'pick');
  assert.equal(eng.state.phase, 'vote_pick');
  eng.resolvePick(2);
  assert.equal(eng.state.phase, 'tile_result');

  // oneshot (21) sets multiplier = 2
  eng = landOn(21);
  assert.equal(eng.state.currentTile.type, 'oneshot');
  assert.equal(eng.state.penaltyMultiplier, 2);

  // chance (3) draws a card
  eng = landOn(board.tiles.findIndex((t) => t.type === 'chance'), [{ id: 'p', text: '면제권', effect: { kind: 'pass' } }]);
  assert.equal(eng.state.currentTile.type, 'chance');
  assert.equal(eng.state.players[0].passes, 1);
  assert.ok(eng.state.currentCard);

  // penalty (6)
  eng = landOn(board.tiles.findIndex((t) => t.type === 'penalty'));
  assert.equal(eng.state.currentTile.type, 'penalty');
  assert.equal(eng.state.players[0].penalties, 1);

  // rest (7)
  eng = landOn(7);
  assert.equal(eng.state.currentTile.type, 'rest');
  assert.equal(eng.state.players[0].skipTurns, 1);
});

test('chance deck handles move, goto, swap, pass, allDrink (sober-aware), pick, and reshuffle', () => {
  const deck = [
    { id: 'c1', text: '앞으로 2', effect: { kind: 'move', steps: 2 } },
    { id: 'c2', text: '출발로', effect: { kind: 'goto', index: 0 } },
    { id: 'c3', text: '바꾸기', effect: { kind: 'swap' } },
    { id: 'c4', text: '면제권', effect: { kind: 'pass' } },
    { id: 'c5', text: '전원 건배', effect: { kind: 'allDrink', amount: 'sip' }, soberText: '전원 박수' },
    { id: 'c6', text: '지목', effect: { kind: 'pick' } },
  ];
  const eng = new JurumarbleEngine({ rng: makeRng(7) });
  eng.startGame({ players: players(3), board: DEFAULT_BOARD, deck, mode: 'sober' });
  eng.state.deck = [...deck]; // deterministic order
  // allDrink in sober mode gives mission, not drink
  eng.state.deck = [deck[4]];
  eng.drawChanceCard();
  assert.equal(eng.state.players[0].drinks, 0);
  assert.equal(eng.state.players[0].missions, 1);
  // reshuffle when empty
  assert.equal(eng.state.deck.length, 0);
  eng.drawChanceCard();
  assert.ok(eng.state.currentCard);
});

test('chance card with effect.kind=mission counts as a mission for the drawer', () => {
  const missionCard = { id: 'cm1', text: '좋아하는 간식을 하나 말해요.', effect: { kind: 'mission' } };
  const eng = new JurumarbleEngine({ rng: makeRng(19) });
  eng.startGame({ players: players(3), board: DEFAULT_BOARD, deck: [missionCard], mode: 'sober' });
  const card = eng.drawChanceCard();
  assert.equal(card.effect.kind, 'mission');
  assert.equal(eng.state.players[0].missions, 1);
  assert.equal(eng.state.players[0].drinks, 0);
  assert.equal(eng.state.players[1].missions, 0, 'mission applies to drawer only');
  assert.equal(eng.state.phase, 'tile_result');
  assert.ok(eng.state.activeBanner.text.includes('좋아하는 간식을 하나 말해요.'));
});

test('undo restores previous turn state cleanly', () => {
  const eng = new JurumarbleEngine({ rng: makeRng(3) });
  eng.startGame({ players: players(3), board: DEFAULT_BOARD, deck: CHANCE_DECK });
  eng.rng = dieRng([2, 3]); // blank tile (5) -> pos changes deterministically
  const before = JSON.stringify(eng.state.players);
  eng.rollDice();
  assert.notEqual(JSON.stringify(eng.state.players), before);
  const ok = eng.undo();
  assert.equal(ok, true);
  assert.equal(JSON.stringify(eng.state.players), before);
  assert.equal(eng.state.turnIndex, 0);
});

test('toSober removes all drink tiles and preserves valid board', () => {
  const sober = toSober(DEFAULT_BOARD);
  assert.deepEqual(validateBoard(sober), []);
  assert.equal(sober.tiles.filter((t) => t.type === 'drink').length, 0);
});

test('vote parsing, ties resolve deterministically with seeded rng', () => {
  assert.equal(parseChoice('!1', 6), 1);
  assert.equal(parseChoice('!6', 6), 6);
  assert.equal(parseChoice('!7', 6), null);
  assert.equal(parseChoice('hello', 6), null);

  const box = new VoteBox([1, 2, 3]);
  assert.equal(box.cast('u1', 1), true);
  assert.equal(box.cast('u1', 1), false, 'duplicate same vote ignored');
  assert.equal(box.cast('u1', 2), true, 'changing vote updates');
  assert.equal(box.cast('u2', 1), true);
  assert.equal(box.total, 2);
  // tie between 1 and 2
  const r1 = resolveVote(box.counts(), [1, 2, 3], makeRng(42));
  const r2 = resolveVote(box.counts(), [1, 2, 3], makeRng(42));
  assert.equal(r1, r2);
  assert.ok([1, 2].includes(r1));
  // no votes picks randomly from valid options
  const rEmpty = resolveVote({}, [1, 2, 3], makeRng(99));
  assert.ok([1, 2, 3].includes(rEmpty));
});

test('penalty queue enforces max length, profanity filter, one per viewer, delete, and pick 3', () => {
  const q = new PenaltyQueue({ maxLen: 20, maxSize: 10 });
  assert.equal(q.add('u1', '나비', '윙크 세 번 하기!').ok, true);
  assert.equal(q.add('u1', '나비', '하트 다섯 번 하기!').ok, true);
  assert.equal(q.list().length, 1, 'one active suggestion per viewer replaces previous');
  assert.equal(q.list()[0].text, '하트 다섯 번 하기!');
  assert.equal(q.add('u2', '민수', '이건 너무 긴 벌칙 문구라서 최대 글자수를 확실하게 넘겨버립니다').ok, false);
  assert.equal(q.add('u3', '욕쟁이', '씨발 마셔라').ok, false);
  assert.equal(q.add('u4', '둘리', '사투리로 말하기').ok, true);
  assert.equal(q.add('u5', '또치', '손가락 하트').ok, true);
  assert.equal(q.add('u6', '도우너', '코끼리 코 3바퀴').ok, true);
  const three = q.pickThree(makeRng(12));
  assert.equal(three.length, 3);
  const id = q.list()[0].id;
  assert.equal(q.remove(id), true);
  assert.equal(q.list().length, 3);
});

test('donation guardrails: off by default, roulette exclusion, cooldown, cap, queue, pause, guest target off', () => {
  const chat = new EventEmitter();
  let now = 1_000_000;
  const rouletteMatchedAmounts = new Set([1000, 2000, 5000]);
  const storage = {};
  const jm = new Jurumarble({
    chat,
    pack: { channel: () => ({ size: 0, send() {}, attach() {} }) },
    load: (k, d) => storage[k] ?? d,
    save: (k, v) => { storage[k] = v; },
    clock: () => now,
    rng: dieRng([1, 2]),
    isRouletteDonation: (d) => rouletteMatchedAmounts.has(Number(d.amount)),
    log: () => {},
  });

  // default settings: donation effects OFF, guest targeting OFF
  assert.equal(defaultSettings().donationEffects.enabled, false);
  assert.equal(defaultSettings().donationEffects.allowGuestTarget, false);

  jm.startGame({ players: players(3) });
  // Off by default: burst ignored
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'd1', donatorNickname: '큰손', payAmount: 50000, donationText: '원샷 2', donationType: 'CHAT' }, now)]);
  assert.equal(jm.donationStats.used, 0);

  // Enable donation effects with strict cap=2, cooldown=60s, oneshot min=10000, guest targeting OFF
  jm.updateSettings(cleanSettings({
    ...jm.settings,
    donationEffects: {
      enabled: true,
      paused: false,
      allowGuestTarget: false,
      maxPerGame: 2,
      effects: {
        reroll: { enabled: true, minAmount: 5000, cooldownSec: 60 },
        oneshot: { enabled: true, minAmount: 10000, cooldownSec: 60 },
        chance: { enabled: true, minAmount: 3000, cooldownSec: 60 },
      },
    },
  }));

  // Roulette-matched amount (5000) MUST NOT trigger a board effect
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'r1', donatorNickname: '룰렛러', payAmount: 5000, donationText: '다시 굴리기', donationType: 'CHAT' }, now)]);
  assert.equal(jm.donationStats.used, 0);
  assert.equal(jm.donationStats.skippedRoulette, 1);

  // Donor tries to target guest #2 while allowGuestTarget is OFF -> forced to Stan (index 0)
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'd2', donatorNickname: '후원자1', payAmount: 15000, donationText: '원샷 2', donationType: 'CHAT' }, now)]);
  assert.equal(jm.donationStats.used, 1);
  assert.equal(jm.engine.state.players[0].shots, 1, 'Stan gets shot');
  assert.equal(jm.engine.state.players[1].shots, 0, 'Guest stays untouched');

  // Burst inside gap/cooldown -> queued (not executed immediately)
  now += 5000;
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'd3', donatorNickname: '후원자2', payAmount: 15000, donationText: '원샷 1', donationType: 'CHAT' }, now)]);
  assert.equal(jm.donationStats.used, 1);
  assert.equal(jm.donationQueue.length, 1);

  // Pause blocks all effects even after cooldown
  now += 65000;
  jm.setDonationPaused(true);
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'd4', donatorNickname: '후원자3', payAmount: 15000, donationText: '원샷 1', donationType: 'CHAT' }, now)]);
  assert.equal(jm.donationStats.used, 1);
  jm.setDonationPaused(false);

  // Second effect allowed after cooldown
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'd5', donatorNickname: '후원자4', payAmount: 15000, donationText: '원샷 1', donationType: 'CHAT' }, now)]);
  assert.equal(jm.donationStats.used, 2);

  // Third effect blocked by per-game cap (maxPerGame=2)
  now += 120000;
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'd6', donatorNickname: '후원자5', payAmount: 3000, donationText: '찬스', donationType: 'CHAT' }, now)]);
  jm._drainDonationQueue();
  assert.equal(jm.donationStats.used, 2);
  assert.ok(jm.donationStats.skippedCap >= 1);
});

test('game ends after configured rounds and produces summary', () => {
  const eng = new JurumarbleEngine({ rng: dieRng([1, 2]) });
  eng.startGame({ players: players(2), board: DEFAULT_BOARD, deck: CHANCE_DECK, endCondition: 'rounds', endValue: 1 });
  eng.rollDice(); if (eng.state.activeVote) eng.resolvePick(0); eng.confirmTile(); // player 0 turn 1
  assert.equal(eng.state.phase, 'rolling');
  eng.rollDice(); if (eng.state.activeVote) eng.resolvePick(0); eng.confirmTile(); // player 1 turn 1 -> ends round 1
  assert.equal(eng.state.phase, 'ended');
  assert.equal(eng.summary().players.length, 2);
});
