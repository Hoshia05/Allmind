// 주루마블판: what chat may put into a penalty vote, and undo around an open vote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PenaltyQueue } from '../../modules/xylem/jurumarble-votes.js';
import { Jurumarble } from '../../modules/xylem/jurumarble.js';

test('hidden characters and full-width letters do not get a blocked word through', () => {
  const q = new PenaltyQueue();
  for (const text of ['씨\u200B발 외치기', 'ｆｕｃｋ 외치기', '병\u2060신 흉내']) {
    assert.equal(q.add('u1', 'n', text).ok, false, JSON.stringify(text));
  }
});

test('links are not accepted as a penalty', () => {
  const q = new PenaltyQueue();
  for (const text of ['bit.ly/abc 들어가기', 'https://x 읽기', 'www.naver 검색']) {
    assert.equal(q.add('u1', 'n', text).ok, false, text);
  }
  assert.equal(q.add('u1', 'n', '윙크 3번. 그리고 ㅋㅋㅋ').entry.text, '윙크 3번. 그리고 ㅋㅋㅋ');
});

test('undoing a 면제권 used during a vote leaves the vote running', () => {
  const channel = () => ({ send() {}, size: 0 });
  const jm = new Jurumarble({ pack: { channel }, load: () => null, save() {}, rng: () => 0.5, log() {} });
  jm.startGame();
  jm.penaltyQueue.add('v1', 'v', '윙크 3번 하기');
  const p = jm.engine.state.players[0];
  p.pos = (jm.engine.state.board.tiles.findIndex((t) => t.type === 'penalty') + 20) % 28;
  p.passes = 1;
  jm.rollDice();
  assert.ok(jm.overlayView().vote);
  jm.usePass(0);
  jm.undo();
  const vote = jm.overlayView().vote;
  assert.ok(vote.endsAt > Date.now(), 'the vote has no running timer');
  jm.onChat({ uid: 'v2', nick: 'w', text: '!1' });
  assert.equal(jm.overlayView().vote.total, 1);
  jm.dispose();
});

test('punctuation and symbols between letters do not get a blocked word through', () => {
  const q = new PenaltyQueue();
  for (const text of ['f/u/c/k', '씨!발', '씨! 발', '씨🎄발', 'f*u*c*k you', '병~신 흉내', 's,h,i,t']) {
    assert.equal(q.add('u1', 'n', text).ok, false, text);
  }
});

test('links on any domain are refused', () => {
  const q = new PenaltyQueue();
  for (const text of ['example.xyz', 'abc.shop 들어가기', 'discord.gg/abc', '예시.com 검색', '192.168.0.1 접속']) {
    assert.equal(q.add('u1', 'n', text).ok, false, text);
  }
});

test('ordinary Korean text with punctuation and decimals is accepted', () => {
  const q = new PenaltyQueue();
  for (const text of ['다시, 발라드 부르기', '역시! 발연기 하기', '1.5초 참고 웃기', '3.14 외우기', '노래... 그리고 춤!', '"안녕~" 3번 (크게)', '50.5% 확률로 윙크']) {
    assert.equal(q.add('u1', 'n', text).ok, true, text);
  }
});

test('sober mode refuses drinks but not words that only contain 병 or 술', () => {
  const q = new PenaltyQueue();
  const add = (text) => q.add('u1', 'n', text, 0, { sober: true }).ok;
  for (const text of ['병아리 흉내', '병원놀이 하기', '유리병 그리기', '착한 병사 연기', '한 병아리처럼 울기', '마술 보여주기', '성대모사 기술', '입술 내밀기', '술래잡기']) {
    assert.equal(add(text), true, text);
  }
  for (const text of ['한 병 비우기', '2병 마시기', '병나발 불기', '병째 들기', '술 한 모금', '소.주 따르기', '맥주!']) {
    assert.equal(add(text), false, text);
  }
});

function voting() {
  let now = 1_000_000;
  const jm = new Jurumarble({ pack: { channel: () => ({ send() {}, size: 0 }) }, load: () => null, save() {}, rng: () => 0.5, clock: () => now, log() {} });
  jm.startGame();
  jm.penaltyQueue.add('v1', 'v', '윙크 3번 하기');
  const p = jm.engine.state.players[0];
  p.pos = (jm.engine.state.board.tiles.findIndex((t) => t.type === 'penalty') + 20) % 28;
  p.passes = 1;
  jm.rollDice(); // 20 s vote
  const left = () => jm.overlayView().vote.endsAt - now;
  return { jm, left, wait: (ms) => { now += ms; } };
}

test('되돌리기 during a vote keeps the time that was left', () => {
  const { jm, left, wait } = voting();
  wait(12_000);
  jm.usePass(0);
  jm.undo();
  assert.equal(left(), 8000);
  jm.dispose();
});

test('되돌리기 after a vote was closed reopens it with its time and votes', () => {
  const { jm, left, wait } = voting();
  jm.usePass(0); // closing a vote is not an undo step: 되돌리기 returns to the last one, taken during the vote
  jm.onChat({ uid: 'v2', nick: 'w', text: '!1' });
  wait(13_000);
  jm.closeVote();
  wait(60_000);
  jm.undo();
  assert.equal(left(), 7000);
  assert.equal(jm.overlayView().vote.total, 1);
  wait(1000);
  jm.engine.state.players[0].passes = 1;
  jm.usePass(0);
  jm.confirmTile();
  jm.undo();
  assert.equal(left(), 6000);
  jm.dispose();
});

test('a vote that ran out reopens long enough to be used', () => {
  const { jm, left, wait } = voting();
  jm.usePass(0);
  wait(20_000);
  jm.closeVote();
  jm.undo();
  assert.equal(left(), 5000);
  jm.dispose();
});

test('되돌리기 while paused keeps the time left for resume', () => {
  const { jm, wait } = voting();
  wait(5000);
  jm.usePass(0);
  jm.pause();
  wait(30_000);
  jm.undo();
  if (jm.engine.state.phase !== 'paused') jm.pause();
  assert.equal(jm.overlayView().vote.leftMs, 15_000);
  jm.dispose();
});
