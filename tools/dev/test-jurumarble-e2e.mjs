// Mock e2e test for Xylem Jurumarble: full 3-player game driven by mock chat (!1-!6, !벌칙) + mock donation burst.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import { Jurumarble } from '../../modules/xylem/jurumarble.js';
import { cleanSettings } from '../../modules/xylem/jurumarble-settings.js';
import { mapDonation } from '../../src/chzzkofficial.js';

function makeRng(seed = 2026) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

test('full 3-player game with mock chat (!벌칙, !1-!6) and donation burst guardrails', () => {
  const chat = new EventEmitter();
  let now = 2_000_000;
  const store = {};
  const rouletteAmounts = new Set([1000, 5000]);
  const jm = new Jurumarble({
    chat,
    pack: { channel: () => ({ size: 0, send() {}, attach() {} }) },
    load: (k, d) => store[k] ?? d,
    save: (k, v) => { store[k] = v; },
    clock: () => now,
    rng: makeRng(20261221),
    isRouletteDonation: (d) => rouletteAmounts.has(Number(d.amount)),
    log: () => {},
  });

  jm.startGame({
    mode: 'mixed',
    endCondition: 'rounds',
    endValue: 2,
    players: [
      { id: 'p1', name: '호시아', color: '#ff6b6b' },
      { id: 'p2', name: '루나', color: '#4fc3f7' },
      { id: 'p3', name: '민수', color: '#5be37d' },
    ],
  });

  // Enable donation effects with cap=2, cooldown=60s, guest targeting OFF
  jm.updateSettings(cleanSettings({
    ...jm.settings,
    donationEffects: {
      enabled: true,
      paused: false,
      allowGuestTarget: false,
      maxPerGame: 2,
      effects: {
        reroll: { enabled: true, minAmount: 4000, cooldownSec: 60 },
        oneshot: { enabled: true, minAmount: 10000, cooldownSec: 60 },
        chance: { enabled: true, minAmount: 3000, cooldownSec: 60 },
      },
    },
  }));

  // Seed !벌칙 queue via mock chat
  chat.emit('live-chat', [
    { kind: 'chat', uid: 'v1', nick: '별빛', text: '!벌칙 윙크 3번 하기' },
    { kind: 'chat', uid: 'v2', nick: '구름', text: '!벌칙 사투리로 한 마디' },
    { kind: 'chat', uid: 'v3', nick: '달님', text: '!벌칙 애교 손하트' },
  ]);
  assert.equal(jm.penaltyQueue.list().length, 3);

  // Fire a donation burst: roulette-priced donation MUST be skipped, 1 valid hits immediately, others queue (at most 1 at a time)
  chat.emit('live-chat', [
    mapDonation({ donatorChannelId: 'd0', donatorNickname: '룰렛팬', payAmount: 5000, donationText: '다시 굴리기', donationType: 'CHAT' }, now),
    mapDonation({ donatorChannelId: 'd1', donatorNickname: '후원왕', payAmount: 12000, donationText: '원샷 3', donationType: 'CHAT' }, now),
    mapDonation({ donatorChannelId: 'd2', donatorNickname: '연타왕', payAmount: 12000, donationText: '원샷 2', donationType: 'CHAT' }, now),
    mapDonation({ donatorChannelId: 'd3', donatorNickname: '연타왕2', payAmount: 12000, donationText: '원샷 1', donationType: 'CHAT' }, now),
  ]);
  assert.equal(jm.donationStats.skippedRoulette, 1);
  assert.equal(jm.donationStats.used, 1);
  assert.equal(jm.donationQueue.length, 2, 'burst queued instead of firing all in one tick');
  assert.equal(jm.engine.state.players[0].shots, 1, 'Stan only (guest targeting OFF)');
  assert.equal(jm.engine.state.players[1].shots, 0);
  assert.equal(jm.engine.state.players[2].shots, 0);

  // Play through to game end with mock chat votes whenever a vote opens
  let safety = 0;
  while (jm.engine.state.phase !== 'ended' && safety < 40) {
    safety++;
    if (jm.engine.state.phase === 'rolling') jm.rollDice();
    if (jm.engine.state.activeVote) {
      chat.emit('live-chat', [
        { kind: 'chat', uid: 'v1', nick: '별빛', text: '!2' },
        { kind: 'chat', uid: 'v2', nick: '구름', text: '!2' },
        { kind: 'chat', uid: 'v3', nick: '달님', text: '!1' },
      ]);
      jm.closeVote();
    }
    if (jm.engine.state.phase === 'tile_result') jm.confirmTile();
  }
  assert.equal(jm.engine.state.phase, 'ended');
  const sum = jm.engine.summary();
  assert.equal(sum.players.length, 3);
  assert.ok(sum.players.some((p) => p.drinks + p.missions + p.penalties > 0));
  jm.dispose();
});
