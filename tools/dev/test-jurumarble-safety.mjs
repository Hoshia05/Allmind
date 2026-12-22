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
