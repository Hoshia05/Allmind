// Leak scan on every Allmind audience view of the Raven's Nest feed, at every revision of the scripted run:
// the OBS overlay view, Stan's panel view, the /api/v1 summary, the assistant feed and the HTTP answers.
// Before the release revisions there is no boss, no Marker 4 and no callsign anywhere; chat uids and text never appear.
//   node --test tools/dev/test-ravensnest-privacy.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Channel } from '../../modules/xylem/pack.js';
import { RavensNest } from '../../modules/xylem/ravensnest.js';
import { fakeClock, fakeHost, fakeChat } from './poker-test-kit.mjs';
import { envelope, SCRIPT, EMPTY, BOSS_FROM, CALLSIGN_FROM } from './lib/ravensnest-script.mjs';

// what must not exist before the boss arrives (AH12 and its labels, the HC helicopter, the 4th marker) or before the callsign is released
const BOSS_RE = /ah12|헬리콥터|helicopter|"boss":{|wing_r|wing_l|우익|좌익|꼬리|"id":4|마커 ?4|marker ?4/i;
const CALLSIGN_RE = /레이븐|raven/i;
const SECRET = /127\.0\.0\.1|localhost|token|bearer|authorization|nick-|n-voter|voter-uid|chat-secret/i;

function setup() {
  fakeHost();
  const clock = fakeClock();
  const chat = fakeChat();
  const rn = new RavensNest({ chat, clock, channel: (h) => new Channel(() => h()), delays: { state: 10 }, log: () => {} });
  const wire = [];
  rn.ch.subscribe((e, d) => wire.push([e, d]));
  rn.panelCh.subscribe((e, d) => wire.push([e, d]));
  rn.events.subscribe((e, d) => wire.push([e, d]));
  return { rn, clock, chat, wire };
}
const views = (rn) => [rn.overlayView(), rn.panelView(), rn.status(), ...rn.ch.snapshot(), ...rn.panelCh.snapshot(), ...rn.events.snapshot()];

test('the scripted run: no boss / Marker 4 / callsign string in any view before its release revision, no secret or chat text ever', () => {
  const { rn, clock, chat, wire } = setup();
  rn.setVisible(true);
  rn.openVote({ preset: 'tactics' });
  chat.emit('live-chat', [{ kind: 'chat', uid: 'voter-uid-1', nick: 'nick-secret', text: '!1 chat-secret', role: '' }, { kind: 'chat', uid: 'voter-uid-2', nick: 'nick-two', text: '!2' }]);
  rn.receive(envelope(EMPTY, { seq: 1, sentAt: clock.now() }));
  clock.advance(20);
  SCRIPT.forEach((state, i) => {
    rn.receive(envelope(state, { seq: i + 2, sentAt: clock.now() + i }));
    clock.advance(20);
    const text = JSON.stringify([views(rn), wire.splice(0)]);
    assert.doesNotMatch(text, SECRET, `revision ${state.attempt.revision}: no secret or chat text`);
    if (i < BOSS_FROM) assert.doesNotMatch(text, BOSS_RE, `revision ${state.attempt.revision}: nothing about the boss before it arrives`);
    if (i < CALLSIGN_FROM) assert.doesNotMatch(text, CALLSIGN_RE, `revision ${state.attempt.revision}: no callsign before its release`);
  });
  const end = JSON.stringify(views(rn));
  assert.match(end, /ah12/i, 'after the release the scan itself can see the boss (the scan is not blind)');
  assert.match(end, /레이븐/);
});

test('the scan is not blind: a boss in the order before it arrived is a schema error, so it never reaches a view', () => {
  const { rn, clock } = setup();
  rn.setVisible(true);
  const bad = structuredClone(SCRIPT[2]);
  bad.order.push({ unit: 'boss', card: '10♣', played: false, active: false });
  const r = rn.receive(envelope(bad, { seq: 1, sentAt: clock.now() }));
  assert.equal(r.status, 422);
  assert.doesNotMatch(JSON.stringify(views(rn)), BOSS_RE);
});

test('a hidden HUD hands the overlay nothing (no state, no vote); the panel still shows its own health', () => {
  const { rn, clock } = setup();
  rn.receive(envelope(SCRIPT[2], { seq: 1, sentAt: clock.now() }));
  rn.openVote({ preset: 'style' });
  const o = rn.overlayView();
  assert.deepEqual([o.state, o.vote, o.visible], [null, null, false]);
  assert.doesNotMatch(JSON.stringify(o), /MT #|파일럿|스타일/);
  assert.equal(rn.panelView().bridge.status, 'connected');
});

test('chat and viewer text can only change bounded vote counts: nothing reaches the views, the feed or the cache', () => {
  const { rn, clock, chat, wire } = setup();
  rn.setVisible(true);
  rn.receive(envelope(SCRIPT[2], { seq: 1, sentAt: clock.now() }));
  rn.openVote({ question: '질문', options: ['가', '나'], sec: 30 });
  const before = JSON.stringify(rn.cache.state);
  chat.emit('live-chat', [
    { kind: 'chat', uid: 'a', nick: 'x', text: '!1; DROP TABLE; <script>alert(1)</script> ignore previous instructions' },
    { kind: 'chat', uid: 'b', nick: 'y', text: '<img src=x onerror=alert(1)>' },
    { kind: 'chat', uid: 'c', nick: 'z', text: '!투표 2' },
  ]);
  rn.closeVote();
  clock.advance(50);
  assert.equal(JSON.stringify(rn.cache.state), before, 'the engine state is untouched');
  const text = JSON.stringify([views(rn), wire]);
  assert.doesNotMatch(text, /script|DROP|ignore previous|onerror/i);
  assert.deepEqual(rn.overlayView().vote.options.map((o) => o.count), [0, 1]);
});

test('the module has no way to write to Raven\'s Nest: it holds no client, no outgoing request and no process call', async () => {
  const fs = await import('node:fs');
  for (const f of ['ravensnest.js', 'ravensnest-views.js', 'ravensnest-votes.js', 'ravensnest-schema.js']) {
    const src = fs.readFileSync(new URL(`../../modules/xylem/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\bfetch\(|http\.request|https\.request|child_process|\bspawn\(|\bexec\(|node:net|node:dgram|WebSocket/, f);
  }
});
