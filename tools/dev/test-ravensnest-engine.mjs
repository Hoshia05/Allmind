// The Raven's Nest module in memory (fake clock, fake chat, no server): acceptance, stale, rollback, visibility, votes, the assistant feed.
//   node --test tools/dev/test-ravensnest-engine.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { Channel } from '../../modules/xylem/pack.js';
import { RavensNest } from '../../modules/xylem/ravensnest.js';
import { fakeClock, fakeHost, fakeChat } from './poker-test-kit.mjs';
import { envelope, heartbeat, SCRIPT, BRIEFING, BATTLE_START, BATTLE_R1, BATTLE_R2, AH12_ARRIVED, EMPTY, SETTLED } from './lib/ravensnest-script.mjs';

const golden = (rel) => JSON.parse(fs.readFileSync(new URL(`./fixtures/ravensnest/v2/${rel}`, import.meta.url), 'utf8'));
const DELAYS = { state: 50, banner: 8000, stale: 45000 };

function env(over = {}) {
  fakeHost();
  const clock = fakeClock();
  const chat = fakeChat();
  const sent = [];
  const layerCalls = [];
  const chatSender = { configured: () => true, loggedIn: () => true, sendChat: async (t) => { sent.push(t); } };
  const rn = new RavensNest({
    chat, clock, chatSender, delays: DELAYS, log: () => {},
    channel: (hello) => new Channel(() => hello()),
    layer: { show: () => layerCalls.push('show'), hide: () => layerCalls.push('hide'), ...over.layer },
    ...over.opts,
  });
  const overlay = [];
  const panel = [];
  const feed = [];
  rn.ch.subscribe((ev, d) => overlay.push([ev, d]));
  rn.panelCh.subscribe((ev, d) => panel.push([ev, d]));
  rn.events.subscribe((ev, d) => feed.push([ev, d]));
  let seq = 0;
  const push = (state, o = {}) => rn.receive(envelope(state, { seq: ++seq, sentAt: clock.now(), ...o }));
  return { rn, clock, chat, sent, layerCalls, overlay, panel, feed, push, beat: (state) => rn.receive(heartbeat(state, { seq: ++seq, sentAt: clock.now() })) };
}
const last = (list, ev) => [...list].reverse().find(([e]) => e === ev)?.[1];

// ---------- acceptance ----------
test('a fresh module is waiting; the first snapshot makes it connected and shows up in the views once visible', () => {
  const { rn, push, clock } = env();
  assert.equal(rn.status().status, 'waiting');
  assert.deepEqual(push(BRIEFING), { status: 200, body: { ok: true } });
  assert.equal(rn.status().status, 'connected');
  assert.equal(rn.overlayView().visible, false);
  assert.equal(rn.overlayView().state, null, 'hidden → the overlay gets no state at all');
  rn.setVisible(true);
  assert.equal(rn.overlayView().state.attempt.phase, 'BRIEFING');
  assert.equal(rn.panelView().attempt.phase, 'BRIEFING');
  assert.equal(rn.panelView().bridge.revision, 1);
  assert.equal(rn.panelView().bridge.lastPushAt, clock.now());
});

test('same hash → dup:true and nothing else; a newer sentAt with a new hash replaces; an older sentAt without rollback is 409 stale', () => {
  const { rn, push, overlay, clock } = env();
  rn.setVisible(true);
  push(BATTLE_START, { sentAt: 10_000 });
  clock.advance(200);
  const n = overlay.length;
  assert.deepEqual(push(BATTLE_START, { sentAt: 10_500 }), { status: 200, body: { ok: true, dup: true } });
  clock.advance(200);
  assert.equal(overlay.length, n, 'a dup pushes nothing');
  assert.deepEqual(push(BATTLE_R1, { sentAt: 11_000 }), { status: 200, body: { ok: true } });
  assert.deepEqual(push(BATTLE_R2, { sentAt: 10_999 }), { status: 409, body: { ok: false, code: 'conflict', error: 'stale' } });
  assert.equal(rn.panelView().bridge.revision, 3, 'the cache is still the newer state');
  assert.deepEqual(push(BATTLE_R2, { sentAt: 11_000 }).body, { ok: true }, 'equal sentAt is accepted');
});

test('rollback:true replaces the cache even with an older sentAt (checkpoint load) and shows the older state within one flush', () => {
  const { rn, push, overlay, clock } = env();
  rn.setVisible(true);
  push(BATTLE_R2, { sentAt: 50_000 });
  clock.advance(100);
  const r = push(BATTLE_START, { sentAt: 40_000, rollback: true });
  assert.deepEqual(r, { status: 200, body: { ok: true } });
  clock.advance(DELAYS.state);
  assert.equal(last(overlay, 'state').state.attempt.revision, 2);
});

test('empty:true replaces the cached state: the HUD empties but the module stays connected', () => {
  const { rn, push, clock } = env();
  rn.setVisible(true);
  push(BATTLE_R1);
  clock.advance(10);
  push(EMPTY);
  assert.equal(rn.overlayView().state.empty, true);
  assert.equal(rn.status().status, 'connected');
  assert.equal(rn.status().attempt, null);
});

test('heartbeat: synced:true with the same hash, synced:false otherwise or with an empty cache', () => {
  const { rn, push, beat } = env();
  assert.deepEqual(beat(BATTLE_R1), { status: 200, body: { ok: true, synced: false } }, 'nothing cached yet');
  push(BATTLE_R1);
  assert.deepEqual(beat(BATTLE_R1), { status: 200, body: { ok: true, synced: true } });
  assert.deepEqual(beat(BATTLE_R2), { status: 200, body: { ok: true, synced: false } });
});

test('invalid bodies are 422 {error:"schema", path} and never reach the cache; golden invalid files', () => {
  const { rn, push } = env();
  push(BATTLE_R1);
  for (const f of fs.readdirSync(new URL('./fixtures/ravensnest/v2/invalid/', import.meta.url))) {
    const r = rn.receive(golden(`invalid/${f}`));
    assert.equal(r.status, 422, f);
    assert.equal(r.body.error, 'schema');
    assert.match(r.body.path, /^\//);
  }
  assert.equal(rn.panelView().bridge.revision, 3);
  assert.equal(rn.receive('nope').status, 422);
});

test('the golden valid files are all accepted', () => {
  const { rn } = env();
  for (const f of ['empty', 'garage', 'contracts-oracle', 'briefing', 'battle-r1', 'heartbeat', 'ah12-arrived', 'ah12-analyzed', 'settled', 'rollback'] /* in sentAt order */) {
    assert.equal(rn.receive(golden(`valid/${f}.json`)).status, 200, f);
  }
});

// ---------- stale ----------
test('45 s without a valid message → stale: the overlay keeps the last state, the panel says 연결 대기 중; any message revives it', () => {
  const { rn, push, beat, clock } = env();
  rn.setVisible(true);
  push(BATTLE_R1);
  clock.advance(44_900);
  assert.equal(rn.status().status, 'connected');
  clock.advance(200);
  assert.equal(rn.status().status, 'stale');
  assert.equal(rn.overlayView().state.attempt.revision, 3, 'the overlay keeps the last state');
  assert.equal(rn.panelView().bridge.label, '연결 대기 중');
  beat(BATTLE_R1);
  assert.equal(rn.status().status, 'connected');
  assert.equal(rn.panelView().bridge.label, '연결됨');
  clock.advance(46_000);
  assert.equal(rn.status().status, 'stale');
  push(BATTLE_R2);
  assert.equal(rn.status().status, 'connected');
});

test('a 409 stale answer still proves the bridge is alive; only Stan\'s panel clears a stale state', () => {
  const { rn, push, clock } = env();
  rn.setVisible(true);
  push(BATTLE_R2, { sentAt: 9_000 });
  clock.advance(40_000);
  assert.equal(push(BATTLE_R1, { sentAt: 1_000 }).status, 409);
  clock.advance(40_000);
  assert.equal(rn.status().status, 'connected', 'the 409 reset the 45 s window');
  clock.advance(10_000);
  assert.equal(rn.status().status, 'stale');
  rn.clearBridge();
  assert.equal(rn.status().status, 'waiting');
  assert.equal(rn.overlayView().state, null);
  assert.equal(rn.panelView().attempt, null);
  assert.equal(push(BATTLE_R2, { sentAt: 1 }).status, 200, 'an empty cache accepts any sentAt');
});

// ---------- visibility ----------
test('visibility: the 1-tap switch drives the layer, the views and the status; a failing layer call changes nothing', () => {
  const { rn, layerCalls, push, clock, overlay } = env();
  push(BATTLE_R1);
  clock.advance(60);
  rn.setVisible(true);
  assert.deepEqual(layerCalls, ['show']);
  assert.equal(rn.overlayView().visible, true);
  clock.advance(60);
  assert.equal(last(overlay, 'state').visible, true);
  rn.setVisible(false);
  assert.deepEqual(layerCalls, ['show', 'hide']);
  assert.equal(rn.overlayView().state, null);
  const bad = env({ layer: { show: () => { throw new Error('배치를 바꿀 수 없어요'); } } });
  assert.throws(() => bad.rn.setVisible(true), /배치/);
  assert.equal(bad.rn.overlayView().visible, false);
  assert.throws(() => rn.setVisible('yes'), /true/);
});

test('toasts: 토스트 지우기 hides the toasts shown so far, newer ones appear again', () => {
  const { rn, push, clock } = env();
  rn.setVisible(true);
  push(BATTLE_R1);
  assert.equal(rn.overlayView().state.toasts.length, 2);
  rn.clearToasts();
  assert.equal(rn.overlayView().state.toasts.length, 0);
  clock.advance(10);
  push(BATTLE_R2); // toast seq 5
  assert.deepEqual(rn.overlayView().state.toasts.map((t) => t.seq), [5]);
});

// ---------- votes ----------
const open = (rn, o = {}) => { rn.setVisible(true); return rn.openVote({ question: '다음 행동은?', options: ['정면', '고지대', '마커'], sec: 30, ...o }); };

test('vote lifecycle: open → chat !1/!2 → bars update → close shows the winner for 8 s → last result stays', () => {
  const { rn, chat, push, clock, overlay } = env();
  rn.setVisible(true);
  push(BATTLE_R1);
  open(rn);
  assert.equal(rn.overlayView().vote.state, 'open');
  chat.say('u1', '!1'); chat.say('u2', '!2'); chat.say('u3', '!2'); chat.say('u4', '잘 보고 있어요');
  clock.advance(60);
  const v = last(overlay, 'state').vote;
  assert.deepEqual(v.options.map((o) => o.count), [1, 2, 0]);
  assert.equal(v.total, 3);
  assert.equal(v.options[0].label, '정면');
  rn.closeVote();
  const closed = rn.overlayView().vote;
  assert.equal(closed.state, 'closed');
  assert.deepEqual(closed.result, { kind: 'winner', winner: 2, tied: [], total: 3 });
  clock.advance(7_900);
  assert.equal(rn.overlayView().vote.state, 'closed');
  clock.advance(200);
  assert.equal(rn.overlayView().vote, null, 'the banner is gone after 8 s');
  assert.equal(rn.panelView().last.result.winner, 2);
  assert.equal(rn.panelView().last.options[1].label, '고지대');
});

test('a vote closes by itself at the end; late chat is ignored; +15초 extends from the current end', () => {
  const { rn, chat, clock } = env();
  open(rn, { sec: 20 });
  chat.say('u1', '!1');
  clock.advance(19_000);
  rn.extendVote();
  assert.equal(rn.panelView().vote.endsAt - clock.now(), 16_000);
  clock.advance(15_000);
  chat.say('u2', '!2');
  assert.equal(rn.overlayView().vote.state, 'open');
  clock.advance(2_000);
  assert.equal(rn.overlayView().vote.state, 'closed');
  chat.say('u3', '!3');
  assert.equal(rn.overlayView().vote.total, 2, 'a late vote is not counted');
  assert.throws(() => rn.extendVote(), /열린 투표/);
});

test('cancel aborts without a result banner and without a last result', () => {
  const { rn, chat, clock } = env();
  open(rn);
  chat.say('u1', '!1');
  rn.cancelVote();
  assert.equal(rn.overlayView().vote, null);
  assert.equal(rn.panelView().last, null);
  chat.say('u2', '!1');
  clock.advance(60_000);
  assert.equal(rn.overlayView().vote, null);
});

test('ties and empty votes close as 동률 / 투표 없음, never weighted', () => {
  const { rn, chat } = env();
  open(rn);
  chat.say('a', '!1'); chat.say('b', '!3');
  rn.closeVote();
  assert.deepEqual(rn.overlayView().vote.result, { kind: 'tie', winner: null, tied: [1, 3], total: 2 });
  open(rn);
  rn.closeVote();
  assert.equal(rn.overlayView().vote.result.kind, 'none');
});

test('donations, subscriptions, the streamer, test uids and hidden lines never count; the same uid changes its vote instead of adding one', () => {
  const { rn, chat } = env();
  open(rn);
  chat.emit('live-chat', [
    { kind: 'donation', uid: 'd1', text: '!1', amount: 50000 },
    { kind: 'subscription', uid: 's1', text: '!1' },
    { kind: 'chat', uid: 'st', text: '!1', role: 'streamer' },
    { kind: 'chat', uid: 'test:1', text: '!1' },
    { kind: 'chat', uid: 'h1', text: '!1', hidden: true },
    { kind: 'chat', text: '!1' },
    { kind: 'chat', uid: 'v1', text: '!1', sub: true, verified: true, amount: 99999 },
    { kind: 'chat', uid: 'v1', text: '!투표 2' },
    { kind: 'chat', uid: 'v2', text: '!2' },
  ]);
  assert.deepEqual(rn.overlayView().vote.options.map((o) => o.count), [0, 2, 0]);
});

test('chat is ignored while no vote is open; only one vote at a time; the public vote carries counts, never uids or chat text', () => {
  const { rn, chat } = env();
  chat.say('u1', '!1');
  assert.equal(rn.overlayView().vote, null);
  open(rn);
  assert.throws(() => open(rn), /진행 중/);
  chat.say('nick-secret', '!1');
  assert.ok(!JSON.stringify([rn.overlayView(), rn.panelView(), rn.status()]).includes('nick-secret'));
  assert.ok(!JSON.stringify(rn.overlayView()).includes('n-nick-secret'));
});

test('presets: 전술 / 스타일 / 이지선다 start at once; 타겟 uses the live enemies and refuses when there are none', () => {
  const { rn, push } = env();
  rn.setVisible(true);
  assert.throws(() => rn.openVote({ preset: 'target' }), /적/);
  assert.throws(() => rn.openVote({ preset: 'nope' }), /프리셋/);
  rn.openVote({ preset: 'tactics' });
  const v = rn.overlayView().vote;
  assert.equal(v.options.length, 4);
  assert.equal(v.endsAt - v.startedAt, 30_000);
  rn.cancelVote();
  push(BATTLE_R2); // live mobs: #1 (B2) and #7 (F4)
  rn.openVote({ preset: 'target' });
  assert.deepEqual(rn.overlayView().vote.options.map((o) => o.label), ['MT #1 (B2)', 'MT #5 (D6)', 'MT #7 (F4)']);
  assert.equal(rn.overlayView().vote.endsAt - rn.overlayView().vote.startedAt, 20_000);
  rn.cancelVote();
  push(AH12_ARRIVED);
  rn.openVote({ preset: 'target' });
  assert.deepEqual(rn.overlayView().vote.options.map((o) => o.label), ['AH12 HC 헬리콥터 (F3)', 'MT #1 (B2)']);
  assert.deepEqual(rn.panelView().presets.map((p) => [p.id, p.disabled]), [['tactics', false], ['target', false], ['style', false], ['either', false]]);
});

test('panel presets: 타겟 is disabled while no enemy is alive', () => {
  const { rn, push } = env();
  assert.equal(rn.panelView().presets.find((p) => p.id === 'target').disabled, true);
  push(BRIEFING);
  assert.equal(rn.panelView().presets.find((p) => p.id === 'target').disabled, true);
  push(BATTLE_START);
  assert.equal(rn.panelView().presets.find((p) => p.id === 'target').disabled, false);
});

test('custom votes are validated like the panel form; invalid ones throw Korean errors and open nothing', () => {
  const { rn } = env();
  assert.throws(() => open(rn, { options: ['하나'] }), /2~4/);
  assert.throws(() => open(rn, { sec: 5 }), /초/);
  assert.equal(rn.overlayView().vote, null);
});

test('vote notices in chat are OFF by default; ON sends one line at open and one at close; /api/v1-style quiet opens never send', async () => {
  const a = env();
  open(a.rn);
  a.rn.closeVote();
  assert.deepEqual(a.sent, []);
  assert.equal(a.rn.settings.notices, false);
  const b = env();
  b.rn.updateSettings({ notices: true });
  open(b.rn);
  b.chat.say('u1', '!2');
  b.rn.closeVote();
  b.clock.advance(5_000);
  await Promise.resolve();
  assert.equal(b.sent.length, 2);
  assert.match(b.sent[0], /투표/);
  assert.match(b.sent[1], /2번 고지대/);
  const c = env();
  c.rn.updateSettings({ notices: true });
  c.rn.openVote({ preset: 'tactics' }, { quiet: true });
  c.rn.closeVote();
  c.clock.advance(5_000);
  assert.deepEqual(c.sent, []);
  const reload = env();
  assert.equal(reload.rn.settings.notices, false, 'a fresh module starts OFF; only the saved value persists');
});

// ---------- the assistant feed (/api/v1/m/xylem/ravensnest/events) ----------
test('the assistant feed: hello, milestones from state changes, vote_opened and vote_closed; never chat text or uids', () => {
  const { rn, push, chat, feed, clock } = env();
  assert.equal(rn.events.snapshot()[0][0], 'hello');
  push(BRIEFING);
  push(BATTLE_START);
  push(BATTLE_R2);
  push(AH12_ARRIVED);
  push(SETTLED);
  const kinds = feed.filter(([e]) => e === 'milestone').map(([, d]) => d.kind);
  for (const k of ['attempt', 'phase', 'round', 'marker', 'boss-arrived', 'settled']) assert.ok(kinds.includes(k), k);
  assert.deepEqual(feed.find(([, d]) => d.kind === 'settled')[1], { kind: 'settled', success: true, rounds: 5 });
  open(rn);
  chat.say('someone', '!1');
  rn.closeVote();
  const opened = feed.find(([e]) => e === 'vote_opened')[1];
  assert.deepEqual(opened.options, ['정면', '고지대', '마커']);
  const closed = feed.find(([e]) => e === 'vote_closed')[1];
  assert.equal(closed.result.winner, 1);
  assert.ok(!JSON.stringify(feed).includes('someone'));
  assert.ok(!JSON.stringify(feed).includes('n-someone'));
  clock.advance(10);
});

test('status() is the additive /api/v1 summary: no state body, no link, no token', () => {
  const { rn, push } = env();
  push(AH12_ARRIVED);
  rn.setVisible(true);
  const s = rn.status();
  assert.deepEqual(Object.keys(s).sort(), ['attempt', 'campaignPhase', 'empty', 'lastVote', 'layoutMode', 'status', 'visible', 'vote']);
  assert.equal(s.attempt.phase, 'BATTLE');
  assert.equal(s.visible, true);
  assert.equal('link' in s, false);
});

// ---------- HTTP: the raw route ----------
async function serve(rn) {
  const server = http.createServer((req, res) => rn.handleState(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const call = (body, headers = { 'content-type': 'application/json' }, raw = false) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/x', headers: { ...headers, 'content-length': Buffer.byteLength(body) } }, (res) => {
      let s = '';
      res.on('data', (c) => { s += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: s ? JSON.parse(s) : null }));
    });
    req.on('error', (e) => (raw ? resolve({ status: 0, error: e.code }) : reject(e)));
    req.end(body);
  });
  return { call, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

test('HTTP: 200 / 400 bad content type or bad JSON / 413 over 64 KB / 422 schema / 409 stale', async () => {
  const { rn, clock } = env();
  const s = await serve(rn);
  try {
    const good = JSON.stringify(golden('valid/battle-r1.json'));
    assert.deepEqual(await s.call(good), { status: 200, body: { ok: true } });
    assert.deepEqual(await s.call(good), { status: 200, body: { ok: true, dup: true } });
    assert.equal((await s.call(good, { 'content-type': 'text/plain' })).status, 400);
    assert.equal((await s.call(good, {})).status, 400);
    const badJson = await s.call('{nope');
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.error, 'bad-request');
    const big = await s.call(JSON.stringify({ pad: 'x'.repeat(70_000) }));
    assert.equal(big.status, 413);
    const schema = await s.call(JSON.stringify(golden('invalid/unknown-nested-key.422.json')));
    assert.deepEqual([schema.status, schema.body.error, schema.body.path], [422, 'schema', '/state/campaign/motto']);
    const older = golden('valid/battle-r1.json');
    const stale = { ...older, sentAt: older.sentAt - 1, hash: golden('valid/briefing.json').hash, state: golden('valid/briefing.json').state };
    assert.equal((await s.call(JSON.stringify(stale))).status, 409);
    assert.equal(rn.status().status, 'connected');
    clock.advance(1);
  } finally { await s.close(); }
});

// ---------- review follow-up (terra F1, F2) ----------
test('F2: a duplicate hash changes nothing, not even the cached sentAt: A@100, dupA@300, B@200 → B accepted', () => {
  const { rn, push } = env();
  assert.deepEqual(push(BATTLE_START, { sentAt: 100 }), { status: 200, body: { ok: true } });
  assert.deepEqual(push(BATTLE_START, { sentAt: 300 }), { status: 200, body: { ok: true, dup: true } });
  assert.deepEqual(push(BATTLE_R1, { sentAt: 200 }), { status: 200, body: { ok: true } }, 'judged against 100, not against the duplicate\'s 300');
  assert.equal(rn.panelView().bridge.revision, BATTLE_R1.attempt.revision);
  assert.equal(push(BATTLE_R2, { sentAt: 199 }).status, 409, 'the stale rule still holds against the real cached sentAt (200)');
});

test('F1: analyzed:false with a baseEvasion is a 422 at baseEvasion and no audience view ever carries it', () => {
  const { rn, push, overlay, panel, feed } = env();
  rn.setVisible(true);
  const bad = golden('invalid/evasion-before-analysis.422.json');
  const r = rn.receive(bad);
  assert.deepEqual([r.status, r.body.error, r.body.path], [422, 'schema', '/state/enemies/boss/baseEvasion']);
  push(AH12_ARRIVED);
  assert.equal(rn.receive(bad).status, 422);
  const wires = () => JSON.stringify([rn.overlayView(), rn.panelView(), rn.status(), overlay, panel, feed]);
  assert.ok(!/"baseEvasion":3/.test(wires()) && !wires().includes('회피 3'), 'the hidden value never reached any view or feed');
  assert.equal(rn.overlayView().state.enemies.boss.baseEvasion, null);
});
