// 겨울 공중전 · 오퍼레이션 레드 노즈: the pure rules (public/xylem/dogfight-winter.js) the overlay layer runs.
//   node --test tools/dev/test-dogfight-winter.mjs
// No DOM, no server. The balance simulation drives the same specs the layer uses (santaMaxHp, santaWaveSpec, SANTA_*_TIMES, applySupplyDrop).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  SANTA_NAME, SANTA_LIMIT, SANTA_MIN_ESCORTS, SANTA_CMDS, BOSS_CMDS, SANTA_WAVE_TIMES, SANTA_DROP_TIMES, BANDIT_NAMES, WINTER_PALETTE, SANTA_RADIO,
  queueSpecial, resolveRoundKind, santaMaxHp, santaWaveSpec, santaPathTarget, pickEscortTarget, applySupplyDrop, evalSantaOutcome, pickSantaMvp,
  mulberry32, simulateSantaRound,
} from '../../public/xylem/dogfight-winter.js';

test('constants match the spec', () => {
  assert.equal(SANTA_NAME, '산타 1호기 (RED-NOSE-01)');
  assert.equal(SANTA_LIMIT, 75);
  assert.equal(SANTA_MIN_ESCORTS, 4);
  assert.deepEqual([...SANTA_CMDS], ['!산타', '!산타호위', '!레드노즈', '!santa']);
  assert.deepEqual([...BOSS_CMDS], ['!보스', '!보스전', '!boss']);
  assert.deepEqual([...SANTA_WAVE_TIMES], [2, 20, 39, 57]);
  assert.deepEqual([...SANTA_DROP_TIMES], [22, 48]);
  assert.equal(BANDIT_NAMES.length, 8);
  assert.ok(Object.isFrozen(SANTA_CMDS) && Object.isFrozen(BOSS_CMDS) && Object.isFrozen(SANTA_WAVE_TIMES) && Object.isFrozen(SANTA_DROP_TIMES) && Object.isFrozen(BANDIT_NAMES));
  assert.equal(WINTER_PALETTE.hud, '#7fe3ff'); assert.equal(WINTER_PALETTE.crimson, '#ff5a6b'); assert.equal(WINTER_PALETTE.gold, '#ffd34d');
  for (const k of ['queued', 'start', 'wave', 'supplyDrop', 'lowHp', 'victory', 'defeat']) assert.ok(SANTA_RADIO[k], `radio line ${k}`);
});

test('queueSpecial: the last order wins and !산타 / !보스 exclude each other', () => {
  assert.equal(queueSpecial(null, '!산타'), 'santa');
  assert.equal(queueSpecial('boss', '!산타호위'), 'santa');
  assert.equal(queueSpecial('santa', '!보스'), 'boss');
  assert.equal(queueSpecial('boss', '!boss'), 'boss');
  assert.equal(queueSpecial('santa', '!레드노즈'), 'santa');
  assert.equal(queueSpecial('santa', '!santa'), 'santa');
  assert.equal(queueSpecial('santa', '!미사일'), 'santa', 'other commands change nothing');
  assert.equal(queueSpecial(null, '!출격'), null);
});

test('resolveRoundKind: santa > boss > team > solo, and the queue is cleared', () => {
  assert.deepEqual(resolveRoundKind({ nextSpecial: 'santa', roundNo: 3, bossEvery: 3, teamsOn: true }), { kind: 'santa', nextSpecial: null });
  assert.deepEqual(resolveRoundKind({ nextSpecial: 'boss', roundNo: 1, bossEvery: 0, teamsOn: true }), { kind: 'boss', nextSpecial: null });
  assert.deepEqual(resolveRoundKind({ nextSpecial: null, roundNo: 6, bossEvery: 3, teamsOn: false }), { kind: 'boss', nextSpecial: null });
  assert.deepEqual(resolveRoundKind({ nextSpecial: null, roundNo: 5, bossEvery: 3, teamsOn: true }), { kind: 'team', nextSpecial: null });
  assert.deepEqual(resolveRoundKind({ nextSpecial: null, roundNo: 5, bossEvery: 0, teamsOn: false }), { kind: 'solo', nextSpecial: null });
});

test('a queued santa round takes the slot of an automatic boss round', () => {
  // bossEvery lands on this round, but the streamer queued santa: santa runs now, boss waits for its next turn
  assert.equal(resolveRoundKind({ nextSpecial: 'santa', roundNo: 4, bossEvery: 2, teamsOn: false }).kind, 'santa');
  assert.equal(resolveRoundKind({ nextSpecial: null, roundNo: 6, bossEvery: 2, teamsOn: false }).kind, 'boss');
});

test('santa path stays in the safe bounds for two minutes', () => {
  for (let t = 0; t <= 120; t += 0.1) {
    const { x, y } = santaPathTarget(t, 1920, 1080);
    assert.ok(x >= 200 && x <= 1720 && y >= 160 && y <= 920, `t=${t.toFixed(1)} → ${x.toFixed(0)},${y.toFixed(0)}`);
  }
  const a = santaPathTarget(10, 1920, 1080), b = santaPathTarget(10.5, 1920, 1080);
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 135, 'a smooth path (Santa flies 135 px/s)');
});

test('santaMaxHp and santaWaveSpec escalate and respect the caps', () => {
  assert.equal(santaMaxHp(4), 660);
  assert.equal(santaMaxHp(12), 1140);
  let prev = 0;
  for (let w = 0; w < 4; w++) {
    const s = santaWaveSpec(w, 6);
    assert.ok(s.count > prev || w === 0, 'later waves are bigger'); prev = s.count;
    assert.equal(s.maxActive, Math.min(12, 3 + 6));
    assert.equal(typeof s.ace, 'boolean');
  }
  assert.equal(santaWaveSpec(1, 4).ace, true); assert.equal(santaWaveSpec(1, 4).aceName, 'KRAMPUS');
  assert.equal(santaWaveSpec(2, 4).ace, true); assert.equal(santaWaveSpec(2, 4).aceName, 'GRINCH-1');
  assert.equal(santaWaveSpec(0, 4).ace, false); assert.equal(santaWaveSpec(0, 4).aceName, null);
  assert.equal(santaWaveSpec(3, 20).maxActive, 12);
});

test('pickEscortTarget: 호위형 screens Santa, the others take the nearest bandit', () => {
  const santa = { x: 1000, y: 500, alive: true };
  const near = { id: 'near', x: 200, y: 200, alive: true, target: null };
  const onSanta = { id: 'onSanta', x: 1100, y: 540, alive: true, target: santa };
  const deadOne = { id: 'dead', x: 1001, y: 501, alive: false, target: santa };
  const escort = { style: 'escort', x: 210, y: 210 };
  assert.equal(pickEscortTarget(escort, [near, onSanta, deadOne], santa).id, 'onSanta');
  const farFromSanta = { id: 'far', x: 100, y: 100, alive: true, target: santa };
  assert.equal(pickEscortTarget(escort, [farFromSanta, onSanta], santa).id, 'onSanta', 'the one closest to Santa among those attacking her');
  assert.equal(pickEscortTarget(escort, [near, { id: 'idle', x: 900, y: 480, alive: true, target: null }], santa).id, 'idle', 'nobody on Santa: closest to Santa');
  assert.equal(pickEscortTarget({ style: 'attack', x: 210, y: 210 }, [near, onSanta], santa).id, 'near');
  assert.equal(pickEscortTarget(escort, [deadOne], santa), null);
});

test('applySupplyDrop heals +25 up to 100, resets 특수 and skips the dead', () => {
  const a = [{ alive: true, hp: 60, spCd: 20 }, { alive: true, hp: 90, spCd: 3 }, { alive: false, hp: 0, spCd: 9 }];
  assert.equal(applySupplyDrop(a), 2);
  assert.deepEqual(a.map((j) => [j.hp, j.spCd]), [[85, 0], [100, 0], [0, 9]]);
});

test('evalSantaOutcome', () => {
  assert.equal(evalSantaOutcome({ roundT: 30, santaLimit: 75, santaAlive: true, aliveAllies: 3 }), null);
  assert.deepEqual(evalSantaOutcome({ roundT: 75, santaLimit: 75, santaAlive: true, aliveAllies: 2 }), { won: true, reason: 'delivered' });
  assert.deepEqual(evalSantaOutcome({ roundT: 75, santaLimit: 75, santaAlive: true, aliveAllies: 0 }), { won: true, reason: 'delivered' }, 'she made it');
  assert.deepEqual(evalSantaOutcome({ roundT: 40, santaLimit: 75, santaAlive: false, aliveAllies: 4 }), { won: false, reason: 'santa-down' });
  assert.deepEqual(evalSantaOutcome({ roundT: 40, santaLimit: 75, santaAlive: true, aliveAllies: 0 }), { won: false, reason: 'escorts-down' });
});

test('pickSantaMvp orders by santaDmg, then kills, then hp', () => {
  const j = (n, santaDmg, kills, hp) => ({ nick: n, santaDmg, kills, hp });
  assert.equal(pickSantaMvp([j('a', 10, 5, 90), j('b', 30, 0, 10), j('c', 30, 2, 5)]).nick, 'c');
  assert.equal(pickSantaMvp([j('a', 30, 2, 5), j('b', 30, 2, 50)]).nick, 'b');
  assert.equal(pickSantaMvp([]), null);
});

test('mulberry32 is deterministic and in [0,1)', () => {
  const a = mulberry32(7), b = mulberry32(7);
  for (let i = 0; i < 50; i++) { const v = a(); assert.equal(v, b()); assert.ok(v >= 0 && v < 1); }
  assert.notEqual(mulberry32(7)(), mulberry32(8)());
});

test('donations never reach the game: the server relays chat commands only', () => {
  const src = fs.readFileSync(new URL('../../modules/xylem/dogfight.js', import.meta.url), 'utf8');
  assert.match(src, /m\.kind === 'chat'/);
  assert.doesNotMatch(src, /kind === 'donation'/);
  for (const f of ['dogfight.layer.js', 'dogfight-winter.js']) {
    const code = fs.readFileSync(new URL(`../../public/xylem/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(code, /donation|후원/i, `${f} must not read donations`);
  }
});

test('no shadowBlur anywhere in the dogfight layer or the winter rules', () => {
  for (const f of ['dogfight.layer.js', 'dogfight-winter.js']) {
    assert.doesNotMatch(fs.readFileSync(new URL(`../../public/xylem/${f}`, import.meta.url), 'utf8'), /shadowBlur/, f);
  }
});

// ---------- balance: ≥100 seeds each ----------
const SEEDS = 120;
function rate(n, active) {
  let won = 0;
  for (let s = 1; s <= SEEDS; s++) if (simulateSantaRound({ seed: s * 7919 + n, n, active }).won) won++;
  return won / SEEDS;
}
for (const n of [4, 6, 12]) {
  test(`balance n=${n}: an active chat usually delivers Santa, an idle one usually does not`, () => {
    const active = rate(n, true), idle = rate(n, false);
    console.log(`  n=${n}: active ${(active * 100).toFixed(1)} %  idle ${(idle * 100).toFixed(1)} %  (${SEEDS} seeds)`);
    assert.ok(active >= 0.65 && active <= 0.90, `active ${active}`);
    assert.ok(idle >= 0.15 && idle <= 0.50, `idle ${idle}`);
    assert.ok(idle < active, 'idle is strictly lower');
  });
}

test('the simulation is deterministic per seed and honours the round clock', () => {
  const a = simulateSantaRound({ seed: 5, n: 6, active: true }), b = simulateSantaRound({ seed: 5, n: 6, active: true });
  assert.deepEqual(a, b);
  assert.ok(a.t <= SANTA_LIMIT + 0.5);
});
