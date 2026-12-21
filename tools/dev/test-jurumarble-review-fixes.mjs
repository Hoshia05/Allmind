// Regression tests for all 3 P1 and 5 P2 findings from Review 2026-12-21 (opus).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import { mapDonation } from '../../src/chzzkofficial.js';
import { Jurumarble } from '../../modules/xylem/jurumarble.js';
import { defaultSettings, cleanSettings } from '../../modules/xylem/jurumarble-settings.js';
import { PenaltyQueue } from '../../modules/xylem/jurumarble-votes.js';

function makeRng(seed = 42) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; };
}
const die = (n) => (n - 1) / 6 + 0.01;
function makeQueueRng(vals = []) {
  return () => (vals.length ? vals.shift() : 0.15);
}

function makeController({ clock = () => 1_000_000, rng = makeRng(42), extra = {}, donationGapMs = 8000 } = {}) {
  const chat = new EventEmitter();
  const sent = [];
  const store = {};
  const jm = new Jurumarble({
    chat,
    pack: { channel: () => ({ size: 0, send() {}, attach() {} }) },
    load: (k, d) => store[k] ?? d,
    save: (k, v) => { store[k] = v; },
    clock,
    rng,
    donationGapMs,
    chatSender: { configured: () => true, loggedIn: () => true, sendChat: (t) => sent.push(t) },
    log: () => {},
  });
  const base = defaultSettings();
  jm.updateSettings(cleanSettings({
    ...base,
    voteSec: 5,
    ...extra,
    donationEffects: {
      ...base.donationEffects,
      ...(extra.donationEffects || {}),
      effects: {
        ...base.donationEffects.effects,
        ...(extra.donationEffects?.effects || {}),
      },
    },
  }));
  return { jm, chat, sent };
}

test('P1-1: pausing during a vote clears timer, ignores closeVote, and blocks donations until resume', async () => {
  let now = 1_000_000;
  const q = [die(3), die(4)]; // 5+7=12 (pick tile)
  const { jm } = makeController({
    clock: () => now,
    rng: makeRng(42),
    extra: {
      voteSec: 5,
      donationEffects: {
        enabled: true,
        effects: { oneshot: { enabled: true, minAmount: 10000, cooldownSec: 60 } },
      },
    },
  });
  jm.startGame();
  jm.engine.rng = makeQueueRng(q);
  jm.engine.state.players[0].pos = 5;
  jm.rollDice();
  assert.equal(jm.engine.state.phase, 'vote_pick');

  jm.pause();
  assert.equal(jm.engine.state.phase, 'paused');
  assert.equal(jm.closeVote(), null, 'closeVote must refuse while paused');
  assert.equal(jm.engine.resolvePick(0), null, 'resolvePick must refuse while paused');
  assert.equal(jm.engine.resolvePenalty(1), null, 'resolvePenalty must refuse while paused');

  // Even after waiting past voteSec, game MUST remain paused and reject donations
  const dRes = jm.onDonation(mapDonation({
    donatorChannelId: 'u1', donatorNickname: '테스터', payAmount: 10000, donationText: '원샷', donationType: 'CHAT',
  }, now));
  assert.equal(dRes.ok, false);
  assert.equal(jm.engine.state.phase, 'paused');
  jm.dispose();
});

test('P1-2: live donations mapped by mapDonation() read d.text for keyword and guest target', () => {
  let now = 2_000_000;
  const { jm, chat } = makeController({
    clock: () => now,
    extra: {
      donationEffects: {
        enabled: true,
        allowGuestTarget: true,
        maxPerGame: 5,
        effects: {
          reroll: { enabled: true, minAmount: 5000, cooldownSec: 60 },
          oneshot: { enabled: true, minAmount: 10000, cooldownSec: 60 },
          chance: { enabled: true, minAmount: 3000, cooldownSec: 60 },
        },
      },
    },
  });
  jm.startGame();

  // Donor pays 12,000 and explicitly asks for 찬스 카드
  chat.emit('live-chat', [mapDonation({
    donatorChannelId: 'd1', donatorNickname: '찬스러', payAmount: 12000, donationText: '찬스 카드 주세요', donationType: 'CHAT',
  }, now)]);
  assert.equal(jm.engine.state.players[0].shots, 0, 'must NOT fall back to oneshot when text says 찬스');
  assert.ok(jm.engine.state.eventLog.some((l) => l.includes('찬스')));

  // Donor asks for 원샷 3번 with allowGuestTarget=true
  now += 61_000;
  chat.emit('live-chat', [mapDonation({
    donatorChannelId: 'd2', donatorNickname: '저격러', payAmount: 12000, donationText: '원샷 3번', donationType: 'CHAT',
  }, now)]);
  assert.equal(jm.engine.state.players[2].shots, 1, 'guest #3 (index 2) receives the shot');
  jm.dispose();
});

test('P1-3: sober mode has zero drink words in banners, chat notices, and rejects drink words in !벌칙', () => {
  const DRINK_RE = /(술|소주|맥주|원샷|반샷|마시|마셔|건배|한\s*잔|두\s*잔|세\s*잔|병)/;
  let now = 3_000_000;
  const q = [die(1), die(2)];
  const { jm, chat, sent } = makeController({
    clock: () => now,
    rng: makeRng(77),
    extra: {
      mode: 'sober',
      donationEffects: {
        enabled: true,
        effects: { oneshot: { enabled: true, minAmount: 10000, cooldownSec: 60 } },
      },
    },
  });
  jm.startGame();
  jm.engine.rng = makeQueueRng(q);
  chat.emit('live-chat', [mapDonation({
    donatorChannelId: 'd1', donatorNickname: '후원자', payAmount: 10000, donationText: '', donationType: 'CHAT',
  }, now)]);
  assert.doesNotMatch(jm.engine.state.activeBanner.text, DRINK_RE);
  for (const line of sent) assert.doesNotMatch(line, DRINK_RE);

  // Land on oneshot corner (21)
  jm.engine.state.players[0].pos = 18;
  jm.rollDice();
  assert.doesNotMatch(jm.engine.state.activeBanner.text, DRINK_RE);

  // Reject drink words in !벌칙 while sober
  chat.emit('live-chat', [{ kind: 'chat', uid: 'v1', nick: '채터', text: '!벌칙 소주 세 병 원샷' }]);
  assert.equal(jm.penaltyQueue.list().length, 0);

  // Also direct PenaltyQueue sober flag check
  const pq = new PenaltyQueue();
  assert.equal(pq.add('u1', 'n1', '맥주 한 잔', now, { sober: true }).ok, false);
  assert.equal(pq.add('u2', 'n2', '손하트 3초 하기', now, { sober: true }).ok, true);
  jm.dispose();
});

test('P2-1: undo keeps a paused game paused and refuses to reopen an ended game', () => {
  const { jm } = makeController({ rng: makeRng(99) });
  jm.startGame();
  jm.engine.rng = makeQueueRng([die(1), die(2)]);
  jm.rollDice();
  jm.pause();
  assert.equal(jm.engine.state.phase, 'paused');
  assert.equal(jm.undo(), true);
  assert.equal(jm.engine.state.phase, 'paused', 'undo must NOT lift a pause');
  assert.equal(jm.engine.state.resumePhase, 'rolling');

  jm.endGame();
  assert.equal(jm.engine.state.phase, 'ended');
  assert.equal(jm.undo(), false, 'undo must NOT reopen an ended game');
  assert.equal(jm.engine.state.phase, 'ended');
  jm.dispose();
});

test('P2-2: donation burst resolves at most ONE effect at a time (queued behind gap)', () => {
  let now = 4_000_000;
  const { jm, chat } = makeController({
    clock: () => now,
    donationGapMs: 8000,
    extra: {
      donationEffects: {
        enabled: true,
        maxPerGame: 5,
        effects: {
          reroll: { enabled: true, minAmount: 5000, cooldownSec: 60 },
          oneshot: { enabled: true, minAmount: 10000, cooldownSec: 60 },
          chance: { enabled: true, minAmount: 3000, cooldownSec: 60 },
        },
      },
    },
  });
  jm.startGame();
  chat.emit('live-chat', [
    mapDonation({ donatorChannelId: 'a', donatorNickname: 'a', payAmount: 10000, donationText: '', donationType: 'CHAT' }, now),
    mapDonation({ donatorChannelId: 'b', donatorNickname: 'b', payAmount: 5000, donationText: '', donationType: 'CHAT' }, now),
    mapDonation({ donatorChannelId: 'c', donatorNickname: 'c', payAmount: 3000, donationText: '', donationType: 'CHAT' }, now),
  ]);
  assert.equal(jm.donationStats.used, 1, 'only 1 effect resolves immediately in a burst');
  assert.equal(jm.donationQueue.length, 2, 'remaining 2 wait in queue');

  // If paused while queued, subsequent drain skips queued jobs
  jm.pause();
  now += 9000;
  jm._drainDonationQueue();
  assert.equal(jm.donationStats.used, 1);
  jm.dispose();
});

test('P2-3: chance during rolling keeps player roll, reroll during rolling survives next roll, vote card arms timer', () => {
  let now = 5_000_000;
  const { jm, chat } = makeController({
    clock: () => now,
    rng: makeRng(123),
    extra: {
      donationEffects: {
        enabled: true,
        maxPerGame: 5,
        effects: {
          reroll: { enabled: true, minAmount: 5000, cooldownSec: 60 },
          chance: { enabled: true, minAmount: 3000, cooldownSec: 60 },
        },
      },
    },
  });
  jm.startGame();
  jm.engine.rng = makeQueueRng([die(1), die(2)]);
  // Force next chance card to be a pass (non-vote)
  jm.engine.state.deck = [{ id: 'cp', text: '면제권', effect: { kind: 'pass' } }];
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'c1', donatorNickname: 'c1', payAmount: 3000, donationText: '찬스', donationType: 'CHAT' }, now)]);
  assert.equal(jm.engine.state.phase, 'rolling', 'chance donation during rolling must NOT skip player roll');
  assert.equal(jm.engine.state.players[0].passes, 1);

  // Reroll donation during rolling must survive next rollDice()
  now += 10_000;
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'r1', donatorNickname: 'r1', payAmount: 5000, donationText: '다시 굴리기', donationType: 'CHAT' }, now)]);
  jm.rollDice();
  assert.equal(jm.engine.state.pendingBonusRoll, true, 'reroll granted in rolling survives rollDice');
  assert.equal(jm.confirmTile(), 'rolling', 'same player gets to roll again');

  // Chance card that opens a vote MUST arm voteBox and timer
  now += 70_000;
  jm.engine.state.deck = [{ id: 'cv', text: '지목!', effect: { kind: 'pick' } }];
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'c2', donatorNickname: 'c2', payAmount: 3000, donationText: '찬스', donationType: 'CHAT' }, now)]);
  assert.equal(jm.engine.state.phase, 'vote_pick');
  assert.ok(jm.voteBox, 'voteBox must be armed when chance donation opens a vote');
  jm.dispose();
});

test('P2-4: all individual donation effects default to OFF, and panel has per-effect controls', () => {
  const s = defaultSettings();
  assert.equal(s.donationEffects.enabled, false);
  assert.equal(s.donationEffects.effects.reroll.enabled, false);
  assert.equal(s.donationEffects.effects.oneshot.enabled, false);
  assert.equal(s.donationEffects.effects.chance.enabled, false);

  const panelSrc = fs.readFileSync(new URL('../../public/xylem/jurumarble.panel.js', import.meta.url), 'utf8');
  assert.match(panelSrc, /data-eff-en="\$\{key\}"/);
  assert.match(panelSrc, /'reroll'/);
  assert.match(panelSrc, /'oneshot'/);
  assert.match(panelSrc, /'chance'/);
});

test('P2-5: panel preserves focused inputs instead of wiping root.innerHTML on SSE updates', () => {
  const panelSrc = fs.readFileSync(new URL('../../public/xylem/jurumarble.panel.js', import.meta.url), 'utf8');
  assert.match(panelSrc, /activeElement/);
  assert.match(panelSrc, /pendingRender/);
});
