import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  FAIRNESS_VERSION,
  FAIRNESS_PREFIX,
  fairnessPreimage,
  validateDeckStr,
  sha256HexSync,
  sha256Hex,
  verifyFairness,
} from '../../public/xylem/poker-fairness.js';
import { Poker } from '../../modules/xylem/poker.js';
import { makeDeck } from '../../modules/xylem/poker-engine.js';
import { cardStr, parseCard } from '../../modules/xylem/poker-eval.js';
import { fakeClock, fakeHost, fakeChat, fakePublicPage, fakePack } from './poker-test-kit.mjs';

const nodeSha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

const deckOf = (teamStr, stanStr, boardStr) => {
  const fixed = [...teamStr.split(' '), ...stanStr.split(' '), ...boardStr.split(' ')].map(parseCard);
  const used = new Set(fixed.map(cardStr));
  const rest = makeDeck().filter((c) => !used.has(cardStr(c)));
  return [...fixed, ...rest];
};

const DELAYS = { between: 500, runout: 200, end: 1000, notice: 0, state: 0, page: 0 };

function makePoker(opts = {}) {
  const store = fakeHost(opts.hostInitial);
  const clock = fakeClock();
  const chat = fakeChat();
  const publicPage = opts.publicPage ?? fakePublicPage();
  const pack = fakePack();
  const sentChats = [];
  const chatSender = opts.chatSender ?? {
    configured: () => true,
    loggedIn: () => true,
    sendChat: async (text) => { sentChats.push(text); },
  };
  const p = new Poker({
    chat,
    pack,
    chatSender,
    publicPage,
    clock,
    delays: DELAYS,
    firstButton: 'stan',
    ...opts.pokerOpts,
  });
  return { p, store, clock, chat, publicPage, pack, sentChats };
}

test('sha256HexSync matches Node crypto across vectors and UTF-8', async () => {
  const vectors = [
    '',
    'abc',
    'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
    'a'.repeat(55),
    'a'.repeat(56),
    'a'.repeat(64),
    'a'.repeat(128),
    '한글 테스트 UTF-8 🃏♠♥♦♣',
    fairnessPreimage(1, '0'.repeat(64), makeDeck().map(cardStr).join(' ')),
  ];
  for (const v of vectors) {
    assert.equal(sha256HexSync(v), nodeSha256(v), `sync sha256 mismatch for len ${v.length}`);
    assert.equal(await sha256Hex(v), nodeSha256(v), `async sha256 mismatch for len ${v.length}`);
  }
  assert.equal(FAIRNESS_VERSION, 1);
  assert.equal(FAIRNESS_PREFIX, 'allmind-poker-v1');
});

test('validateDeckStr and verifyFairness accept valid reveals and reject tampering', async () => {
  const deck = deckOf('As Ah', 'Kd Qc', '2c 7d 9h Js 3d');
  const deckStr = deck.map(cardStr).join(' ');
  const salt = 'ab'.repeat(32);
  const handNo = 1;
  const commit = nodeSha256(fairnessPreimage(handNo, salt, deckStr));

  assert.equal(validateDeckStr(deckStr).ok, true);
  assert.equal(validateDeckStr(deckStr).cards.length, 52);

  // Valid showdown
  const okRes = await verifyFairness({
    handNo,
    commit,
    salt,
    deck: deckStr,
    holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] },
    board: ['2c', '7d', '9h', 'Js', '3d'],
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.hashMatch, true);
  assert.equal(okRes.deckValid, true);
  assert.equal(okRes.cardsMatch, true);
  assert.deepEqual(okRes.dealt, {
    team: ['As', 'Ah'],
    stan: ['Kd', 'Qc'],
    board: ['2c', '7d', '9h', 'Js', '3d'],
  });

  // Valid fold (no holes, partial 3-card board)
  const foldOk = await verifyFairness({
    handNo,
    commit,
    salt,
    deck: deckStr,
    holes: null,
    board: ['2c', '7d', '9h'],
  });
  assert.equal(foldOk.ok, true);

  // Tampered commit
  const badCommit = await verifyFairness({
    handNo, commit: '0'.repeat(64), salt, deck: deckStr,
    holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, board: ['2c', '7d', '9h', 'Js', '3d'],
  });
  assert.equal(badCommit.ok, false);
  assert.equal(badCommit.hashMatch, false);

  // Tampered salt
  const badSalt = await verifyFairness({
    handNo, commit, salt: 'cd'.repeat(32), deck: deckStr,
    holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, board: ['2c', '7d', '9h', 'Js', '3d'],
  });
  assert.equal(badSalt.ok, false);
  assert.equal(badSalt.hashMatch, false);

  // Swapped card in deck (with matching commit, but dealt cards mismatch)
  const swappedDeck = [...deck];
  [swappedDeck[0], swappedDeck[10]] = [swappedDeck[10], swappedDeck[0]];
  const swappedStr = swappedDeck.map(cardStr).join(' ');
  const swappedCommit = nodeSha256(fairnessPreimage(handNo, salt, swappedStr));
  const badCards = await verifyFairness({
    handNo, commit: swappedCommit, salt, deck: swappedStr,
    holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, board: ['2c', '7d', '9h', 'Js', '3d'],
  });
  assert.equal(badCards.ok, false);
  assert.equal(badCards.hashMatch, true);
  assert.equal(badCards.deckValid, true);
  assert.equal(badCards.cardsMatch, false);

  // Duplicate card / 51-card deck
  const dupDeck = ['As', 'As', ...deck.slice(2).map(cardStr)].join(' ');
  const dupCommit = nodeSha256(fairnessPreimage(handNo, salt, dupDeck));
  const badDeck = await verifyFairness({ handNo, commit: dupCommit, salt, deck: dupDeck });
  assert.equal(badDeck.ok, false);
  assert.equal(badDeck.deckValid, false);

  const shortDeck = deck.slice(0, 51).map(cardStr).join(' ');
  const shortCommit = nodeSha256(fairnessPreimage(handNo, salt, shortDeck));
  assert.equal((await verifyFairness({ handNo, commit: shortCommit, salt, deck: shortDeck })).deckValid, false);

  // Wrong handNo
  const badHandNo = await verifyFairness({ handNo: 2, commit, salt, deck: deckStr });
  assert.equal(badHandNo.ok, false);
  assert.equal(badHandNo.hashMatch, false);
});

test('full session flow: pre-settlement lock, showdown reveal, fold secrecy, ended unlock', async () => {
  const d1 = deckOf('As Ah', 'Kd Qc', '2c 7d 9h Js 3d');
  const d2 = deckOf('Ac Ad', 'Ks Qh', '4c 5d 6h 8s Td');
  const { p, store, clock } = makePoker({
    pokerOpts: {
      deal: (n) => (n === 1 ? d1 : d2),
      makeSalt: (n) => String(n).padStart(64, 'a'),
    },
  });
  p.updateSettings({ hands: 2, endMode: 'hands', voteSec: 10 });
  p.setPublicUrl('https://poker.example.com');

  await p.startSession();
  clock.advance(10);

  // Hand 1 preflop (actionNo === 0): commit present, reveal === null across all views
  for (const v of [p.overlayView(), p.teamView(), p.stanView(), p.status()]) {
    assert.ok(v.fairness, 'fairness present preflop');
    assert.equal(v.fairness.handNo, 1);
    assert.match(v.fairness.commit, /^[0-9a-f]{64}$/);
    assert.equal(v.fairness.short, v.fairness.commit.slice(0, 12));
    assert.equal(v.fairness.reveal, null, 'reveal must be null during hand');
    assert.equal(v.fairness.holes, null);
    assert.equal(v.fairness.board, null);
  }
  assert.equal(p.status().link, null, 'status().link always null');

  // Hand 1: Stan folds -> phase === 'between', fold secrecy preserved
  p.stanAct('fold', 0);
  clock.advance(10);
  assert.equal(p.phase, 'between');
  for (const v of [p.overlayView(), p.teamView(), p.stanView()]) {
    assert.equal(v.fairness.outcome, 'fold');
    assert.equal(v.fairness.reveal, null, 'fold hand stays unrevealed mid-session');
    assert.equal(v.fairness.holes, null);
  }
  // Ensure Stan's mucked cards ('Kd', 'Qc') do not appear in teamView JSON
  assert.ok(!JSON.stringify(p.teamView()).includes('Kd'));
  assert.ok(!JSON.stringify(p.teamView()).includes('Qc'));

  // Advance to Hand 2
  clock.advance(DELAYS.between);
  assert.equal(p.handNo, 2);
  assert.equal(p.phase, 'hand');

  // Play Hand 2 to showdown (check/call down)
  while (p.phase === 'hand') {
    if (p.hand.toAct === 'stan') {
      const legal = p.hand.legal().actions;
      p.stanAct(legal.includes('check') ? 'check' : 'call', p.actionNo);
    } else {
      clock.advance(10_001);
    }
  }

  // Because hands=2, _handOver calls _endSession immediately!
  assert.equal(p.phase, 'ended');
  // link is immediately null when phase === 'ended'
  assert.equal(p.link, null);
  assert.equal(p.overlayView().link, null);
  assert.equal(p.stanView().teamLink, null);

  // On ended, BOTH Hand 1 (fold) and Hand 2 (showdown) are revealed in fairnessLog
  const tv = p.teamView();
  assert.equal(tv.fairnessLog.length, 2);
  for (const entry of tv.fairnessLog) {
    assert.ok(entry.reveal, `hand ${entry.handNo} revealed on natural end`);
    const res = await verifyFairness({
      handNo: entry.handNo,
      commit: entry.commit,
      salt: entry.reveal.salt,
      deck: entry.reveal.deck,
      holes: entry.holes,
      board: entry.board,
    });
    assert.equal(res.ok, true, `hand ${entry.handNo} verified`);
  }

  // Nothing secret written to data/poker.json
  const saved = JSON.stringify(store.get('poker'));
  assert.ok(!saved.includes('fairnessHistory'));
  assert.ok(!saved.includes(d1.map(cardStr).join(' ')));
  assert.ok(!saved.includes('a'.repeat(63) + '1'));

  await p.stopSession();
});

test('showdown between hands reveals immediately before session ends', async () => {
  const d1 = deckOf('As Ah', 'Kd Qc', '2c 7d 9h Js 3d');
  const { p, clock } = makePoker({
    pokerOpts: {
      deal: () => d1,
      makeSalt: () => 'b'.repeat(64),
    },
  });
  p.updateSettings({ hands: 3, endMode: 'hands', voteSec: 10 });
  await p.startSession();

  while (p.phase === 'hand') {
    if (p.hand.toAct === 'stan') {
      const legal = p.hand.legal().actions;
      p.stanAct(legal.includes('check') ? 'check' : 'call', p.actionNo);
    } else {
      clock.advance(10_001);
    }
  }

  assert.equal(p.phase, 'between');
  for (const v of [p.overlayView(), p.teamView(), p.stanView()]) {
    assert.equal(v.fairness.outcome, 'showdown');
    assert.ok(v.fairness.reveal, 'showdown reveals immediately in between');
    const res = await verifyFairness({
      handNo: v.fairness.handNo,
      commit: v.fairness.commit,
      salt: v.fairness.reveal.salt,
      deck: v.fairness.reveal.deck,
      holes: v.fairness.holes,
      board: v.fairness.board,
    });
    assert.equal(res.ok, true);
  }
  await p.stopSession();
});

test('stopSession mid-hand and _fail() never reveal unsettled hand', async () => {
  const d1 = deckOf('As Ah', 'Kd Qc', '2c 7d 9h Js 3d');
  const { p, publicPage } = makePoker({
    pokerOpts: { deal: () => d1, makeSalt: () => 'c'.repeat(64) },
  });
  p.updateSettings({ hands: 5 });
  await p.startSession();
  await p.stopSession();
  assert.equal(p.phase, 'idle');
  assert.equal(p.fairness, null);
  assert.deepEqual(p.fairnessHistory, []);
  const leaked = publicPage.events.some(([, data]) => data?.fairness?.reveal || data?.fairnessLog?.some((e) => e.reveal));
  assert.equal(leaked, false, 'stopSession mid-hand must not leak reveal');

  // _fail mid-hand
  const { p: p2, publicPage: pg2 } = makePoker({
    pokerOpts: { deal: () => d1, makeSalt: () => 'd'.repeat(64) },
  });
  p2.updateSettings({ hands: 5 });
  await p2.startSession();
  p2._fail(new Error('boom'));
  assert.equal(p2.phase, 'ended');
  const tv2 = p2.teamView();
  assert.equal(tv2.fairness.reveal, null, 'aborted hand stays unrevealed');
  assert.equal(pg2.events.some(([, data]) => data?.fairness?.reveal), false);
  await p2.stopSession();
});

test('fairnessLog is capped at 20 entries in teamView and stanView across 25-hand session', async () => {
  const { p, clock } = makePoker({
    pokerOpts: { deal: () => makeDeck(), makeSalt: (n) => String(n).padStart(64, 'e') },
  });
  p.updateSettings({ hands: 25, endMode: 'hands', voteSec: 5, fallback: 'checkfold' });
  await p.startSession();

  for (let i = 0; i < 25; i++) {
    while (p.phase === 'hand') {
      if (p.hand.toAct === 'stan') p.stanAct('fold', p.actionNo);
      else clock.advance(5001);
    }
    if (i < 24) clock.advance(DELAYS.between);
  }
  assert.equal(p.phase, 'ended');
  const tv = p.teamView();
  const sv = p.stanView();
  assert.equal(tv.fairnessLog.length, 20);
  assert.equal(sv.fairnessLog.length, 20);
  assert.equal(tv.fairnessLog[0].handNo, 25);
  assert.equal(tv.fairnessLog[19].handNo, 6);
  assert.equal(p.overlayView().fairnessLog, undefined, 'overlayView omits fairnessLog');
  assert.equal(p.status().fairnessLog, undefined, 'status() omits fairnessLog');
  await p.stopSession();
});

test('link gating, showQr persistence, and hand-start chat notice hash prefix', async () => {
  const { p, store, sentChats } = makePoker();
  p.setPublicUrl('https://poker.example.com');
  assert.equal(p.settings.showQr, true);

  p.updateSettings({ notices: true, hands: 5 });
  await p.startSession();
  assert.ok(p.link);
  assert.ok(sentChats.some((t) => /\(해시 [0-9a-f]{8}\)/.test(t)), 'chat notice includes 8-char hash prefix');

  // showQr applies immediately mid-hand and survives loadPreset
  p.updateSettings({ showQr: false });
  assert.equal(p.overlayView().showQr, false);
  p.loadPreset('빠른 판');
  assert.equal(p.settings.showQr, false);
  assert.equal(JSON.parse(JSON.stringify(store.get('poker'))).settings.showQr, false);

  // teamPage: false -> link null immediately
  p.updateSettings({ teamPage: false });
  await p.pageIdle();
  assert.equal(p.link, null);

  // teamPage: true -> link restored
  p.updateSettings({ teamPage: true });
  await p.pageIdle();
  assert.ok(p.link);

  // publicUrl cleared -> link null
  p.setPublicUrl('');
  assert.equal(p.link, null);
  await p.stopSession();
});
