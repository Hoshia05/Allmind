// Friend test mode: one friend votes from the team page (POST <secret>/vote) while Stan plays from his panel.
//   node --test tools/dev/test-poker-friend.mjs
// Part 1: the platform listener's single POST action route over real HTTP. Part 2: poker's side (setting, vote, privacy). Part 3: both wired together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { Poker } from '../../modules/xylem/poker.js';
import { makeDeck } from '../../modules/xylem/poker-engine.js';
import { parseCard } from '../../modules/xylem/poker-eval.js';
import { createPublicPage, clientKey } from '../../src/public-page.js';
import { fakeClock, fakeHost, fakeChat, fakePublicPage, fakePack } from './poker-test-kit.mjs';

const deckOf = (team, stan, board) => {
  const given = `${team} ${stan} ${board}`.split(' ').map(parseCard);
  return [...given, ...makeDeck().filter((c) => !given.includes(c))];
};
const TEAM = ['As', 'Ah'];
const STAN = ['Kd', 'Qc'];
const DECK = deckOf(TEAM.join(' '), STAN.join(' '), '2c 7d 9h Js 3d');
const has = (obj, cards) => cards.some((c) => JSON.stringify(obj).includes(`"${c}"`));
const DELAYS = { between: 5000, runout: 1500, end: 10000, notice: 2500, state: 100 };

function freePort() {
  return new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
}
const canConnect = (port) => new Promise((res) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); });
function raw(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const JSON_H = { 'Content-Type': 'application/json' };
const postJson = (port, path, obj, headers = JSON_H) => raw(port, path, { method: 'POST', headers, body: typeof obj === 'string' ? obj : JSON.stringify(obj) });
const ROUTES = () => ({ '': { body: '<!doctype html>', type: 'text/html; charset=utf-8' }, events: { live: () => [['state', { hello: 1 }]] } });

// ---------------------------------------------------------------------------------------------------------------------------------
// Part 1: src/public-page.js
async function openPage(opts = {}) {
  const port = await freePort();
  const page = createPublicPage({ port, log: () => {}, ...opts });
  const info = await page.start(ROUTES());
  return { page, port, base: info.base, token: info.token };
}

test('public page POST: nothing registered → POST is the same 404 as before', async () => {
  const { page, port, base } = await openPage();
  const r = await postJson(port, `${base}vote`, { action: 'call' });
  assert.equal(r.status, 404);
  assert.equal((await raw(port, `${base}nope`)).body, r.body, 'the same empty 404 body');
  await page.stop();
});

test('public page POST: a registered action answers 204, hands over the parsed body, and only on its own path, method and content type', async () => {
  const got = [];
  const { page, port, base, token } = await openPage();
  page.setPost('vote', (body) => { got.push(body); });
  assert.equal((await postJson(port, `${base}vote`, { action: 'call' })).status, 204);
  assert.equal((await postJson(port, `${base}vote`, { action: 'call' }, { 'Content-Type': 'application/json; charset=utf-8' })).status, 204);
  assert.deepEqual(got, [{ action: 'call' }, { action: 'call' }]);
  const before = got.length;
  const misses = [
    ['GET', `${base}vote`], ['PUT', `${base}vote`], ['DELETE', `${base}vote`], ['PATCH', `${base}vote`], ['OPTIONS', `${base}vote`],
    ['POST', base], ['POST', `${base}events`], ['POST', `${base}app.js`], ['POST', `${base}vote/x`], ['POST', `${base}vote/`], ['POST', `${base}VOTE`], ['POST', `${base}%76ote`],
    ['POST', '/vote'], ['POST', '/api/poker/vote'], ['POST', '/api/v1/info'], ['POST', `/${token}x/vote`], ['POST', '/WRONGTOKEN/vote'], ['POST', `${base}..%2fvote`], ['POST', `${base}../vote`],
  ];
  for (const [method, path] of misses) {
    const r = await raw(port, path, { method, headers: JSON_H, body: method === 'GET' ? undefined : '{"action":"call"}' }).catch((e) => ({ status: `error ${e.code}` }));
    assert.ok(r.status === 404 || String(r.status).startsWith('error'), `${method} ${path} → ${r.status}`);
  }
  for (const ct of [undefined, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonx', 'text/html']) {
    const r = await raw(port, `${base}vote`, { method: 'POST', headers: ct ? { 'Content-Type': ct } : {}, body: '{"action":"call"}' });
    assert.equal(r.status, 404, `content type ${ct}`);
  }
  assert.equal(got.length, before, 'none of these reached the handler');
  await page.stop();
});

test('public page POST: oversize bodies are 413 (declared and streamed), bad JSON is 400, nothing reaches the handler', async () => {
  const got = [];
  let now = 1_000_000;
  const { page, port, base } = await openPage({ now: () => (now += 1000) }); // every request in its own rate window
  page.setPost('vote', (b) => { got.push(b); });
  const big = JSON.stringify({ action: 'call', pad: 'x'.repeat(400) });
  assert.equal((await postJson(port, `${base}vote`, big)).status, 413);
  // chunked, no Content-Length: the cap is enforced while reading
  const chunked = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: `${base}vote`, method: 'POST', headers: { ...JSON_H, 'Transfer-Encoding': 'chunked' }, agent: false }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', (e) => resolve(`error ${e.code}`));
    req.write('{"action":"call","pad":"'); req.write('x'.repeat(300)); req.end('"}');
  });
  assert.ok(chunked === 413 || String(chunked).startsWith('error'), `chunked → ${chunked}`);
  for (const bad of ['', 'nope', '{"action":', '[1,2', 'null', '"x"', '123', '[]']) {
    const r = await postJson(port, `${base}vote`, bad);
    assert.equal(r.status, 400, `body ${JSON.stringify(bad)}`);
  }
  assert.deepEqual(got, [], 'only valid JSON objects reach the handler');
  assert.equal((await postJson(port, `${base}vote`, { action: 'call' })).status, 204, 'and it still works afterwards');
  await page.stop();
});

test('public page POST: a handler may answer 400, a throwing handler is 400 (no state, no crash), rate limit 429 then recovers', async () => {
  let now = 5_000_000;
  const logs = [];
  const { page, port, base } = await openPage({ now: () => now, log: (m) => logs.push(m) });
  let mode = 'ok';
  page.setPost('vote', () => { if (mode === 'bad') return 400; if (mode === 'throw') throw new Error('boom'); });
  assert.equal((await postJson(port, `${base}vote`, {})).status, 204);
  mode = 'bad';
  assert.equal((await postJson(port, `${base}vote`, {})).status, 400);
  mode = 'throw';
  assert.equal((await postJson(port, `${base}vote`, {})).status, 400);
  assert.equal(logs.length, 0, 'no log spam for visitor mistakes');
  mode = 'ok';
  now += 2000; // a fresh window
  const statuses = [];
  for (let i = 0; i < 24; i++) statuses.push((await postJson(port, `${base}vote`, {})).status);
  assert.deepEqual(statuses, [...Array(20).fill(204), 429, 429, 429, 429], '20 well-formed per second, then 429');
  now += 1000;
  assert.equal((await postJson(port, `${base}vote`, {})).status, 204, 'the next second is free again');
  // rate-limited or not, requests that are not the action never use it up
  for (let i = 0; i < 20; i++) assert.equal((await raw(port, `${base}nope`)).status, 404);
  await page.stop();
});

test('public page POST: setPost adds and removes the route while running; one POST route at a time; stop() clears it and closes the port', async () => {
  const { page, port, base } = await openPage();
  assert.equal((await postJson(port, `${base}vote`, {})).status, 404);
  page.setPost('vote', () => {});
  assert.equal((await postJson(port, `${base}vote`, {})).status, 204);
  assert.throws(() => page.setPost('other', () => {}), /하나|one/i, 'a second POST route is refused');
  assert.throws(() => page.setPost('../x', () => {}));
  assert.throws(() => page.setPost('a/b', () => {}));
  assert.equal((await postJson(port, `${base}other`, {})).status, 404);
  page.setPost('vote', null);
  assert.equal((await postJson(port, `${base}vote`, {})).status, 404);
  page.setPost('vote', () => {});
  await page.stop();
  assert.equal(await canConnect(port), false);
  assert.doesNotThrow(() => page.setPost('vote', null), 'clearing on a stopped page is harmless');
  const again = await page.start(ROUTES());
  assert.equal((await postJson(port, `${again.base}vote`, {})).status, 404, 'a new start has no POST route');
  await page.stop();
});

test('public page POST: a GET to the action path, existing GET routes and the live cap behave as before', async () => {
  const { page, port, base } = await openPage({ maxLive: 1 });
  page.setPost('vote', () => {});
  assert.equal((await raw(port, base)).status, 200);
  assert.equal((await raw(port, `${base}vote`)).status, 404);
  await page.stop();
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Part 2: poker with the fake page
function setup({ publicPage = fakePublicPage(), settings = {}, deck = DECK } = {}) {
  fakeHost();
  const clock = fakeClock();
  const chat = fakeChat();
  const p = new Poker({ chat, pack: fakePack(), chatSender: null, publicPage, clock, deal: () => deck, firstButton: 'stan', delays: DELAYS, log: () => {} });
  p.updateSettings({ voteSec: 10, ...settings });
  p.setPublicUrl('https://poker.example.com');
  return { p, clock, chat, pg: publicPage };
}

test('setting: 친구 테스트 모드 is off by default and survives preset loads', () => {
  const { p } = setup();
  assert.equal(p.settings.friendTest, false);
  p.updateSettings({ friendTest: true });
  assert.equal(p.settings.friendTest, true);
  p.loadPreset('빠른 판');
  assert.equal(p.settings.friendTest, true, 'a preset holds rules, not the test switch');
  p.updateSettings({ friendTest: false });
  assert.equal(p.settings.friendTest, false);
});

test('mode off: no POST route is registered and the team view looks as today', async () => {
  const { p, pg } = setup();
  await p.startSession();
  p.stanAct('call');
  assert.equal(pg.post, null);
  assert.equal(pg.send({ action: 'call', id: p.teamView().voteId }), 404);
  assert.equal(p.teamView().friend, false);
  assert.equal(p.vote.box.total, 0);
  await p.stopSession();
});

test('mode on: the route exists while the page is open, the team view says so, the overlay and assistant views are unchanged', async () => {
  const { p, pg } = setup({ settings: { friendTest: true } });
  assert.equal(pg.post, null, 'nothing before a session');
  const overlayBefore = Object.keys(p.overlayView()).sort();
  await p.startSession();
  assert.equal(pg.post.name, 'vote');
  assert.equal(p.teamView().friend, true);
  assert.deepEqual(Object.keys(p.overlayView()).sort(), overlayBefore, 'same overlay keys');
  assert.equal('friend' in p.overlayView(), false);
  assert.equal('friend' in p.status(), false);
  assert.equal('friend' in p.stanView(), false);
  await p.stopSession();
  assert.equal(pg.post, null, 'closing the page removes it');
});

test('toggling the mode mid-session adds and removes the route at once, with the same link', async () => {
  const { p, pg, clock } = setup();
  await p.startSession();
  const token = p.pageInfo.token;
  assert.equal(pg.post, null);
  p.updateSettings({ friendTest: true });
  await p.pageIdle();
  assert.equal(pg.post?.name, 'vote');
  assert.equal(pg.starts, 1, 'the listener was not reopened');
  p.stanAct('call');
  clock.advance(1);
  assert.equal(pg.send({ action: 'check', id: p.teamView().voteId }), 204);
  assert.equal(p.vote.box.total, 1);
  p.updateSettings({ friendTest: false });
  await p.pageIdle();
  assert.equal(pg.post, null);
  assert.equal(pg.send({ action: 'check', id: p.teamView().voteId }), 404);
  assert.equal(p.pageInfo.token, token);
  assert.equal(p.teamView().friend, false);
  await p.stopSession();
});

test('turning the team page off closes the page and with it the friend route', async () => {
  const { p, pg } = setup({ settings: { friendTest: true } });
  await p.startSession();
  p.updateSettings({ teamPage: false });
  await p.pageIdle();
  assert.equal(pg.running, false);
  assert.equal(pg.post, null);
  assert.equal(p.teamView().friend, false);
  await p.stopSession();
});

test('a friend vote is counted as one voter, replaces its own earlier vote, and shows in the vote like any vote', async () => {
  const { p, pg, chat, clock } = setup({ settings: { friendTest: true } });
  await p.startSession();
  p.stanAct('call'); // team is BB: check or raise or fold
  assert.equal(p.vote.legal.includes('check'), true);
  assert.equal(pg.send({ action: 'raise', id: p.teamView().voteId }), 204);
  assert.equal(p.teamView().vote.counts.raise, 1);
  assert.equal(p.teamView().vote.total, 1);
  pg.send({ action: 'fold', id: p.teamView().voteId });
  assert.deepEqual(p.teamView().vote.counts, { fold: 1 }, 'replaced, not added');
  assert.equal(p.teamView().vote.total, 1);
  chat.say('u1', '!체크');
  chat.say('u2', '!체크');
  assert.deepEqual(p.teamView().vote.counts, { fold: 1, check: 2 }, 'chat votes count alongside');
  assert.equal(p.teamView().vote.total, 3);
  chat.say('friend', '!폴드'); // a chat viewer called "friend" is a different voter
  assert.equal(p.teamView().vote.total, 4);
  clock.advance(10_001);
  assert.equal(p.last.action, 'check', 'chat plus friend: check wins 2 to 2? no, 2 checks vs 2 folds falls back to check');
  await p.stopSession();
});

test('friend alone decides when nobody else votes; the timer and the fallback are unchanged', async () => {
  const { p, pg, clock } = setup({ settings: { friendTest: true } });
  await p.startSession();
  p.stanAct('call');
  pg.send({ action: 'raise', id: p.teamView().voteId });
  const ends = p.vote.endsAt;
  clock.advance(5000);
  pg.send({ action: 'raise', id: p.teamView().voteId });
  assert.equal(p.vote.endsAt, ends, 'a vote never extends the window');
  clock.advance(5001);
  assert.equal(p.last.actor, 'team');
  assert.equal(p.last.action, 'raise');
  assert.equal(p.vote, null, "Stan's turn now");
  await p.stopSession();
});

test('illegal action, malformed body, no open vote, Stan\'s turn, after the window: ignored, no state change, no log', async () => {
  const logs = [];
  const { p, pg, clock } = setup({ settings: { friendTest: true } });
  p.log = (m) => logs.push(m);
  await p.startSession();
  // Stan acts first (button): not chat's turn
  assert.equal(p.vote, null);
  const snap = () => JSON.stringify([p.teamView().vote, p.actionNo, p.phase, p.overlayView().pot]);
  const before = snap();
  assert.equal(pg.send({ action: 'call', id: p.teamView().voteId }), 204, 'Stan\'s turn: ignored');
  assert.equal(snap(), before);
  p.stanAct('call');
  const open = snap();
  assert.equal(pg.send({ action: 'call', id: p.teamView().voteId }), 204, 'call is not legal when the bet is matched');
  assert.equal(pg.send({ action: 'allin', id: p.teamView().voteId }), 204, 'fixed limit has no all-in');
  assert.equal(pg.send({ action: 'raise2x', id: p.teamView().voteId }), 204);
  assert.equal(pg.send({ action: 'bogus', id: p.teamView().voteId }), 204);
  assert.equal(snap(), open);
  for (const bad of [{}, { action: 5 }, { action: null }, { action: ['check'] }, { action: { x: 1 } }, { action: '__proto__' }, { action: 'constructor' }, { act: 'check' }]) {
    const st = pg.send(bad);
    assert.ok(st === 400 || st === 204, `${JSON.stringify(bad)} → ${st}`);
  }
  assert.equal(snap(), open, 'malformed bodies change nothing');
  assert.equal(pg.send('check'), 400);
  assert.equal(pg.send(null), 400);
  assert.equal(pg.send([]), 400);
  clock.advance(10_001); // preflop window over: team checked (fallback); the flop vote opens
  clock.advance(10_001); // flop window over: team checked; now it is Stan's turn
  assert.equal(p.vote, null);
  const after = snap();
  assert.equal(pg.send({ action: 'check', id: p.teamView().voteId }), 204);
  assert.equal(snap(), after, "Stan's turn after a vote: ignored");
  assert.deepEqual(logs, []);
  await p.stopSession();
});

test('a vote that arrives in the closing moment (after endsAt, before the timer) is ignored like a late chat vote', async () => {
  const { p, pg, clock } = setup({ settings: { friendTest: true } });
  await p.startSession();
  p.stanAct('call');
  const v = p.vote;
  const realNow = clock.now;
  clock.now = () => v.endsAt; // the clock reached the end but the close timer has not run yet
  assert.equal(pg.send({ action: 'raise', id: p.teamView().voteId }), 204);
  assert.equal(v.box.total, 0, 'too late: not counted');
  clock.now = realNow;
  assert.equal(pg.send({ action: 'raise', id: p.teamView().voteId }), 204);
  assert.equal(v.box.total, 1, 'in time: counted');
  await p.stopSession();
});

test('no-limit: the friend can use the size actions the vote offers', async () => {
  const { p, pg, clock } = setup({ settings: { friendTest: true, betting: 'nolimit' } });
  await p.startSession();
  p.stanAct('call');
  const opts = p.teamView().vote.options;
  for (const a of ['check', 'raise', 'raise2x', 'raisepot', 'allin', 'fold']) assert.ok(opts.includes(a), a);
  pg.send({ action: 'raisepot', id: p.teamView().voteId });
  assert.deepEqual(p.teamView().vote.counts, { raisepot: 1 });
  clock.advance(10_001);
  assert.equal(p.last.action, 'raisepot');
  await p.stopSession();
});

test('a full hand: friend votes against Stan\'s panel actions, with chat silent', async () => {
  const { p, pg, clock } = setup({ settings: { friendTest: true } });
  await p.startSession();
  const log = [];
  let guard = 0;
  while (p.phase === 'hand' && guard++ < 40) {
    if (p.hand.status === 'betting' && p.hand.toAct === 'stan') {
      const a = p.hand.legal().actions.includes('check') ? 'check' : 'call';
      p.stanAct(a);
      log.push(`stan ${a}`);
    } else if (p.vote) {
      const a = p.vote.legal.includes('check') ? 'check' : 'call';
      assert.equal(pg.send({ action: a, id: p.teamView().voteId }), 204);
      assert.equal(p.teamView().vote.counts[a], 1);
      clock.advance(p.cfg.voteSec * 1000 - 1000); // early: still open
      assert.ok(p.vote, 'the vote stays open until its timer');
      clock.advance(1001);
      log.push(`friend ${a}`);
    } else clock.advance(DELAYS.runout);
  }
  assert.equal(p.phase, 'between');
  assert.equal(p.handNo, 1);
  assert.ok(log.some((l) => l.startsWith('friend')) && log.some((l) => l.startsWith('stan')), log.join(', '));
  assert.ok(p.hand.result.reveal, 'check-down reaches the showdown');
  await p.stopSession();
});

test('privacy with the mode on: the team feed, the team view and the vote answers never carry Stan\'s hole cards before a showdown', async () => {
  const { p, pg, clock } = setup({ settings: { friendTest: true } });
  await p.startSession();
  assert.ok(!has(p.teamView(), STAN) && has(p.teamView(), TEAM));
  assert.ok(!has(pg.routes.events.live(), STAN));
  p.stanAct('call');
  pg.send({ action: 'check', id: p.teamView().voteId });
  clock.advance(10_001);
  for (const x of [p.teamView(), pg.routes.events.live(), pg.events]) assert.ok(!has(x, STAN), 'no Stan cards');
  assert.ok(!has(p.overlayView(), [...TEAM, ...STAN]));
  assert.ok(!has(p.status(), [...TEAM, ...STAN]));
  assert.equal(typeof pg.send({ action: 'check', id: p.teamView().voteId }), 'number', 'the handler returns a status only, never a view');
  assert.deepEqual(Object.keys(pg.routes).sort(), ['', 'app.css', 'app.js', 'events']);
  await p.stopSession();
});

test('session end: the page and the friend route are gone', async () => {
  const { p, pg, clock } = setup({ settings: { friendTest: true, endMode: 'hands', hands: 1 } });
  await p.startSession();
  p.stanAct('fold');
  clock.advance(100);
  await p.pageIdle();
  assert.equal(p.phase, 'ended');
  assert.equal(pg.running, false);
  assert.equal(pg.send({ action: 'check', id: p.teamView().voteId }), 404);
  await p.stopSession();
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Part 3: poker wired to the real listener
test('end to end over HTTP: friend POSTs vote on the real listener; chat counts alongside; after the session the link is dead', async () => {
  fakeHost();
  const port = await freePort();
  const page = createPublicPage({ port, log: () => {} });
  const clock = fakeClock();
  const chat = fakeChat();
  const p = new Poker({ chat, pack: fakePack(), chatSender: null, publicPage: page, clock, deal: () => DECK, firstButton: 'stan', delays: DELAYS, log: () => {} });
  p.updateSettings({ voteSec: 10, friendTest: true });
  p.setPublicUrl('https://poker.example.com');
  await p.startSession();
  const base = p.pageInfo.base;
  p.stanAct('call');
  const r = await postJson(port, `${base}vote`, { action: 'raise', id: p.teamView().voteId });
  assert.equal(r.status, 204);
  assert.equal(p.teamView().vote.counts.raise, 1);
  assert.equal((await postJson(port, `${base}vote`, { action: 'check', id: p.teamView().voteId })).status, 204);
  assert.deepEqual(p.teamView().vote.counts, { check: 1 });
  chat.say('u1', '!레이즈');
  assert.deepEqual(p.teamView().vote.counts, { check: 1, raise: 1 });
  // the dashboard-ish paths stay shut on this port
  for (const path of ['/api/poker/stan', '/api/poker/vote', '/api/state', `${base}stan`, `${base}state`]) assert.equal((await raw(port, path)).status, 404, path);
  assert.equal((await postJson(port, '/api/poker/stan-act', { action: 'fold' })).status, 404);
  // GET feed: team cards yes, Stan's no
  const feed = await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: `${base}events`, agent: false }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; if (/event: state\ndata: .*\n\n/.test(buf)) { resolve(buf); req.destroy(); } });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    req.setTimeout(4000, () => req.destroy(new Error('timeout')));
  });
  assert.ok(feed.includes('"As"') && feed.includes('"Ah"'), "chat's own cards are in the feed");
  assert.ok(!feed.includes('"Kd"') && !feed.includes('"Qc"'), 'Stan\'s cards are not in the feed');
  p.updateSettings({ friendTest: false });
  await p.pageIdle();
  assert.equal((await postJson(port, `${base}vote`, { action: 'check' })).status, 404, 'switched off at once');
  await p.stopSession();
  assert.equal(await canConnect(port), false, 'listener closed after the session');
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Review fixes: vote identity, fair rate limit, bounded slow bodies, presets never carry the switch
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const closed = (sock) => new Promise((res) => { if (sock.destroyed) res(true); sock.once('close', () => res(true)); });
function slowPost(port, path, head = '{"a') {
  const s = net.connect(port, '127.0.0.1');
  s.on('error', () => {});
  s.write(`POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 40\r\n\r\n${head}`);
  return s;
}
const readStatus = (sock) => new Promise((res) => { let b = ''; sock.on('data', (c) => { b += c; const m = /^HTTP\/1\.1 (\d{3})/.exec(b); if (m) res(Number(m[1])); }); });

test('vote id: the team view carries a fresh id per vote window, only with the mode on, never in the other views', async () => {
  const { p, clock } = setup({ settings: { friendTest: true } });
  await p.startSession();
  assert.equal(p.teamView().voteId, null, 'no open vote, no id');
  p.stanAct('call');
  const first = p.teamView().voteId;
  assert.equal(typeof first, 'string');
  assert.ok(first.length >= 8);
  assert.equal(p.teamView().voteId, first, 'stable inside one window');
  clock.advance(10_001); // the flop vote opens
  const second = p.teamView().voteId;
  assert.equal(typeof second, 'string');
  assert.notEqual(second, first, 'a new window has a new id');
  assert.ok(!JSON.stringify(p.overlayView()).includes(second) && !JSON.stringify(p.stanView()).includes(second));
  p.updateSettings({ friendTest: false });
  assert.equal(p.teamView().voteId, null, 'mode off: no id in the view');
  await p.stopSession();
});

test('vote id: a missing or stale id is a 400 and counts nothing; the current id counts', async () => {
  const { p, pg, clock } = setup({ settings: { friendTest: true } });
  await p.startSession();
  p.stanAct('call');
  const old = p.teamView().voteId;
  assert.equal(pg.send({ action: 'raise' }), 400, 'no id');
  assert.equal(pg.send({ action: 'raise', id: 5 }), 400, 'id is not text');
  assert.equal(pg.send({ action: 'raise', id: 'nope' }), 400, 'wrong id');
  assert.equal(p.vote.box.total, 0);
  assert.equal(pg.send({ action: 'check', id: old }), 204);
  assert.equal(p.vote.box.total, 1);
  clock.advance(10_001); // team checks, the flop window opens
  assert.ok(p.vote, 'the next window is open');
  assert.equal(pg.send({ action: 'raise', id: old }), 400, 'the old window id is stale');
  assert.equal(p.vote.box.total, 0);
  assert.equal(pg.send({ action: 'raise', id: p.teamView().voteId }), 204);
  assert.equal(p.vote.box.total, 1);
  await p.stopSession();
});

test('vote id, over HTTP: a body started in one vote window and finished in the next does not count', async () => {
  fakeHost();
  const port = await freePort();
  const page = createPublicPage({ port, log: () => {} });
  const clock = fakeClock();
  const p = new Poker({ chat: fakeChat(), pack: fakePack(), chatSender: null, publicPage: page, clock, deal: () => DECK, firstButton: 'stan', delays: DELAYS, log: () => {} });
  p.updateSettings({ voteSec: 10, friendTest: true });
  p.setPublicUrl('https://poker.example.com');
  await p.startSession();
  const base = p.pageInfo.base;
  p.stanAct('call');
  const old = p.teamView().voteId;
  const sock = net.connect(port, '127.0.0.1');
  sock.on('error', () => {});
  const status = readStatus(sock);
  const chunk = (s) => `${Buffer.byteLength(s).toString(16)}\r\n${s}\r\n`;
  sock.write(`POST ${base}vote HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n${chunk('{"action":"raise",')}`);
  await sleep(50);
  clock.advance(10_001); // window one closes (fallback), window two opens
  const fresh = p.teamView().voteId;
  assert.notEqual(fresh, old);
  assert.ok(p.vote.legal.includes('raise'), 'the delayed action would be legal in the new window');
  sock.write(`${chunk(`"id":"${old}"}`)}0\r\n\r\n`);
  assert.equal(await status, 400);
  assert.equal(p.vote.box.total, 0, 'the delayed body was not counted');
  sock.destroy();
  assert.equal((await postJson(port, `${base}vote`, { action: 'raise', id: fresh })).status, 204);
  assert.equal(p.vote.box.total, 1);
  await p.stopSession();
});

test('rate limit: malformed and wrong-type requests never use up the budget, so a friend still gets through', async () => {
  const now = 7_000_000;
  const { page, port, base } = await openPage({ now: () => now });
  page.setPost('vote', () => {});
  for (let i = 0; i < 60; i++) assert.equal((await postJson(port, `${base}vote`, '{bad')).status, 400);
  for (let i = 0; i < 30; i++) assert.equal((await raw(port, `${base}vote`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 404);
  assert.equal((await postJson(port, `${base}vote`, { action: 'call' })).status, 204, 'a friend request still passes');
  await page.stop();
});

test('slow POSTs: in-flight bodies are capped (extra get 503), each is cut at its deadline, and GET and the live feed keep answering', async () => {
  const { page, port, base } = await openPage({ postBodyMs: 400, maxPostInflight: 4 });
  page.setPost('vote', () => {});
  const slow = [1, 2, 3, 4].map(() => slowPost(port, `${base}vote`));
  await sleep(100);
  assert.equal((await postJson(port, `${base}vote`, { action: 'call' })).status, 503, 'the cap is full');
  assert.equal((await raw(port, base)).status, 200, 'GET answers');
  const feed = await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: `${base}events`, agent: false }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; if (buf.includes('event: state')) { resolve(buf); req.destroy(); } });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    req.setTimeout(2000, () => req.destroy(new Error('feed timeout')));
  });
  assert.ok(feed.includes('"hello":1'), 'the live feed answers');
  await Promise.all(slow.map(closed)); // every slow body was cut at its deadline
  assert.equal((await postJson(port, `${base}vote`, { action: 'call' })).status, 204, 'slots are free again');
  await page.stop();
});

test('slow POSTs: a body that never finishes has its socket destroyed after the deadline, a finished one is untouched', async () => {
  const { page, port, base } = await openPage({ postBodyMs: 300 });
  page.setPost('vote', () => {});
  const t0 = Date.now();
  const s = slowPost(port, `${base}vote`);
  await closed(s);
  const ms = Date.now() - t0;
  assert.ok(ms >= 250 && ms < 2500, `cut at about the deadline (${ms} ms)`);
  assert.equal((await postJson(port, `${base}vote`, { action: 'call' })).status, 204);
  await page.stop();
});

test('presets never hold the test switch: saving strips it, loading and stored files ignore it, a partial import starts with it off', async () => {
  const { p } = setup();
  p.updateSettings({ friendTest: true });
  const name = p.store.savePreset('에이');
  assert.ok(!('friendTest' in p.store.presets[name]), 'not stored in the preset');
  assert.equal(p.settings.friendTest, true, 'the live switch is untouched');

  // a stored file whose presets carry the switch (older build or hand-edited) and whose settings are missing: the partial import
  fakeHost({ poker: { presets: { 'x': { friendTest: true, stack: 500 }, 'y': { friendTest: true } }, defaultName: 'x', activeName: 'x' } });
  const q = new Poker({ chat: fakeChat(), pack: fakePack(), chatSender: null, publicPage: fakePublicPage(), clock: fakeClock(), deal: () => DECK, delays: DELAYS, log: () => {} });
  assert.equal(q.settings.friendTest, false, 'fell back to a preset: switch off');
  assert.ok(!('friendTest' in q.store.presets.x) && !('friendTest' in q.store.presets.y), 'stripped on load');
  q.loadPreset('y');
  assert.equal(q.settings.friendTest, false, 'loading a preset keeps the (off) switch');

  // settings present but with the switch on in the file: it still starts off
  fakeHost({ poker: { settings: { friendTest: true, stack: 700 }, presets: {} } });
  const r = new Poker({ chat: fakeChat(), pack: fakePack(), chatSender: null, publicPage: fakePublicPage(), clock: fakeClock(), deal: () => DECK, delays: DELAYS, log: () => {} });
  assert.equal(r.settings.stack, 700);
  assert.equal(r.settings.friendTest, false, 'never switched on by a file');
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Part 4: hardening of the public listener's live feed and of what poker pushes to it (poker security audit, 2026-12-10)
function feed(port, path, headers = {}) {
  return new Promise((resolve) => {
    const out = { status: 0, closed: false };
    const req = http.get({ host: '127.0.0.1', port, path, headers, agent: false }, (res) => {
      out.status = res.statusCode;
      res.on('data', () => {});
      res.on('close', () => { out.closed = true; });
      resolve(out);
    });
    out.close = () => req.destroy();
    req.on('error', () => { out.closed = true; });
    req.on('close', () => { out.closed = true; });
  });
}
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));

test('live feeds: one client (by tunnel header, else socket address) is capped; its oldest feed goes first and others are not affected', async () => {
  const { page, port, base } = await openPage({ maxLive: 50, maxPerClient: 3 });
  const a = [];
  for (let i = 0; i < 5; i++) a.push(await feed(port, `${base}events`, { 'Cf-Connecting-IP': '203.0.113.7' }));
  await settle();
  assert.equal(page.live, 3, 'three feeds for that client');
  assert.deepEqual(a.map((f) => f.status), [200, 200, 200, 200, 200], 'nobody is refused');
  assert.deepEqual(a.map((f) => f.closed), [true, true, false, false, false], 'the oldest two were dropped');
  const other = await feed(port, `${base}events`, { 'Cf-Connecting-IP': '203.0.113.8' });
  const xff = await feed(port, `${base}events`, { 'X-Forwarded-For': '198.51.100.1, 203.0.113.9' });
  await settle();
  assert.equal(other.status, 200);
  assert.equal(xff.status, 200);
  assert.equal(page.live, 5, "other clients' feeds are kept");
  const same = [];
  for (let i = 0; i < 6; i++) same.push(await feed(port, `${base}events`)); // no header: the socket address (loopback) is the key
  await settle();
  assert.equal(page.live, 8, 'six header-less feeds from one address keep three');
  assert.deepEqual(same.map((f) => f.closed), [true, true, true, false, false, false]);
  await page.stop();
});

const ip = (n) => `203.0.113.${n}`;
const asKey = (k) => ({ 'X-Forwarded-For': k });

test('live feeds: when the listener is full a client with no feed is refused (503) and nobody else loses a feed', async () => {
  const logs = [];
  let now = 1_000_000;
  const { page, port, base } = await openPage({ maxLive: 6, maxPerClient: 3, log: (m) => logs.push(m), now: () => now });
  const held = [];
  for (const k of [1, 2, 3]) for (let i = 0; i < 2; i++) held.push(await feed(port, `${base}events`, asKey(ip(k))));
  await settle();
  assert.equal(page.live, 6);
  const late = await feed(port, `${base}events`, asKey(ip(4)));
  assert.equal(late.status, 503, 'a newcomer with no feed is refused, not let in over someone else');
  const r = await raw(port, `${base}events`, { headers: { 'X-Forwarded-For': ip(5) } });
  assert.equal(r.status, 503);
  assert.equal(r.headers['retry-after'], '10', 'the page retries slowly');
  await settle();
  assert.equal(page.live, 6);
  assert.ok(held.every((f) => !f.closed), 'every existing viewer is untouched');
  // a client that already has feeds may swap its own oldest one for the new one
  const again = await feed(port, `${base}events`, asKey(ip(1)));
  await settle();
  assert.equal(again.status, 200);
  assert.equal(page.live, 6);
  assert.deepEqual(held.map((f) => f.closed), [true, false, false, false, false, false], "only that client's oldest feed went");
  assert.equal(logs.length, 1, `one log line for the burst: ${JSON.stringify(logs)}`);
  now += 61_000;
  await feed(port, `${base}events`, asKey(ip(9)));
  assert.equal(logs.length, 2, 'and again a minute later');
  await page.stop();
});

test('live feeds: a flooding client reconnecting again and again at the total cap never closes another client\'s feed', async () => {
  const { page, port, base } = await openPage({ maxLive: 20, maxPerClient: 10 });
  const others = [];
  for (let k = 1; k <= 19; k++) others.push(await feed(port, `${base}events`, asKey(ip(k))));
  const flood = [await feed(port, `${base}events`, asKey(ip(200)))];
  await settle();
  assert.equal(page.live, 20, 'full');
  for (let i = 0; i < 40; i++) {
    flood.push(await feed(port, `${base}events`, asKey(ip(200))));
    if (i % 2) flood[flood.length - 2].close?.(); // and it drops some of its own as it goes
  }
  await settle(150);
  assert.ok(others.every((f) => f.status === 200 && !f.closed), 'all 19 other viewers are still connected');
  assert.ok(page.live <= 20);
  // a stranger arriving while the flooder churns is refused cleanly rather than taking somebody's place
  assert.equal((await feed(port, `${base}events`, asKey(ip(201)))).status, 503);
  assert.ok(others.every((f) => !f.closed));
  // and once somebody leaves, a newcomer fits
  others[0].close();
  await settle();
  const free = 20 - page.live;
  if (free > 0) assert.equal((await feed(port, `${base}events`, asKey(ip(202)))).status, 200);
  await page.stop();
});

test('client key: forwarded headers count only on a loopback connection, X-Forwarded-For (last entry) before Cf-Connecting-IP, and only a single valid address', () => {
  const rq = (remote, headers = {}) => ({ socket: { remoteAddress: remote }, headers });
  assert.equal(clientKey(rq('127.0.0.1')), '127.0.0.1', 'no headers: the socket address');
  assert.equal(clientKey(rq('::ffff:127.0.0.1', { 'cf-connecting-ip': ip(1) })), ip(1));
  assert.equal(clientKey(rq('::1', { 'x-forwarded-for': `1.1.1.1, ${ip(2)}` })), ip(2), 'last entry: the one the nearest proxy appended');
  assert.equal(clientKey(rq('127.0.0.1', { 'x-forwarded-for': ip(2), 'cf-connecting-ip': ip(3) })), ip(2), 'both present: always X-Forwarded-For');
  assert.equal(clientKey(rq('127.0.0.1', { 'x-forwarded-for': 'garbage', 'cf-connecting-ip': ip(3) })), ip(3), 'unusable first choice: the next one');
  assert.equal(clientKey(rq('127.0.0.1', { 'x-forwarded-for': 'a, b', 'cf-connecting-ip': 'x'.repeat(500) })), '127.0.0.1', 'nothing usable: the socket address');
  assert.equal(clientKey(rq('127.0.0.1', { 'cf-connecting-ip': `${ip(4)}, ${ip(5)}` })), '127.0.0.1', 'a list in the Cloudflare header is not one address');
  assert.equal(clientKey(rq('127.0.0.1', { 'x-forwarded-for': '2001:DB8::1' })), '2001:db8::1', 'IPv6 is normalised');
  assert.equal(clientKey(rq('::ffff:127.0.0.1', { 'x-forwarded-for': '::ffff:203.0.113.9' })), ip(9), 'IPv4-mapped is the same key');
  // equivalent spellings of one address are one key (header and socket paths)
  const v6 = '2001:db8::1';
  for (const s of ['2001:0db8:0:0:0:0:0:1', '2001:DB8:0000::0001', '2001:db8:0:0::1', '2001:db8::0.0.0.1']) assert.equal(clientKey(rq('127.0.0.1', { 'x-forwarded-for': s })), v6, `header spelling ${s}`);
  assert.equal(clientKey(rq('2001:0db8:0:0:0:0:0:1')), v6, 'socket path: expanded IPv6');
  for (const s of ['::ffff:cb00:7109', '::FFFF:CB00:7109', '0:0:0:0:0:ffff:cb00:7109', '::ffff:203.0.113.9', '203.0.113.9']) {
    assert.equal(clientKey(rq('127.0.0.1', { 'x-forwarded-for': s })), ip(9), `mapped header ${s}`);
    assert.equal(clientKey(rq('127.0.0.1', { 'cf-connecting-ip': s })), ip(9), `mapped Cloudflare header ${s}`);
  }
  assert.equal(clientKey(rq('::ffff:cb00:7109')), ip(9), 'socket path: hex-mapped IPv4');
  assert.equal(clientKey(rq('::ffff:c000:209')), '192.0.2.9', 'socket path: another hex-mapped IPv4');
  assert.equal(clientKey(rq('fe80::1%eth0')), 'fe80::1', 'zone id dropped on the socket path');
  // not from this machine: headers are ignored, whatever they say
  assert.equal(clientKey(rq('192.168.0.50', { 'x-forwarded-for': ip(7), 'cf-connecting-ip': ip(8) })), '192.168.0.50');
  assert.equal(clientKey(rq('::ffff:10.0.0.4', { 'cf-connecting-ip': ip(8) })), '10.0.0.4');
});

test('live feeds: a spoofed header only picks the spoofer\'s own bucket; at worst it displaces the victim\'s feeds, never anyone else\'s', async () => {
  const { page, port, base } = await openPage({ maxLive: 40, maxPerClient: 3 });
  const bystander = await feed(port, `${base}events`, { 'Cf-Connecting-IP': ip(50) });
  const victim = [await feed(port, `${base}events`, { 'Cf-Connecting-IP': ip(7) }), await feed(port, `${base}events`, { 'Cf-Connecting-IP': ip(7) })];
  // rotating keys: each gets its own bucket, nobody's feed is closed, the total just fills
  const rot = [];
  for (let i = 0; i < 10; i++) rot.push(await feed(port, `${base}events`, { 'Cf-Connecting-IP': ip(100 + i) }));
  await settle();
  assert.ok(!bystander.closed && victim.every((f) => !f.closed) && rot.every((f) => !f.closed), 'rotating headers evict nobody');
  // the one case a spoof does hurt: choosing the victim's key (only possible where the tunnel forwards a viewer-supplied Cf-Connecting-IP unchanged)
  for (let i = 0; i < 3; i++) await feed(port, `${base}events`, { 'Cf-Connecting-IP': ip(7) });
  await settle();
  assert.ok(victim.every((f) => f.closed), "feeds under the victim's key are pushed out by the spoofer");
  assert.ok(!bystander.closed && rot.every((f) => !f.closed), 'and nobody under any other key');
  // a proxy-appended X-Forwarded-For wins over a viewer-supplied Cf-Connecting-IP, so that spoof does not move the key
  const real = [];
  for (let i = 0; i < 3; i++) real.push(await feed(port, `${base}events`, { 'X-Forwarded-For': ip(60) }));
  const forged = await feed(port, `${base}events`, { 'X-Forwarded-For': ip(60), 'Cf-Connecting-IP': ip(50) });
  await settle();
  assert.ok(!bystander.closed, 'the forged Cf-Connecting-IP did not reach the bystander key');
  assert.deepEqual([real[0].closed, real[1].closed, real[2].closed, forged.closed], [true, false, false, false]);
  await page.stop();
});

test('live feeds: missing, malformed or duplicated forwarding headers fall back to the socket address bucket', async () => {
  const { page, port, base } = await openPage({ maxLive: 40, maxPerClient: 2 });
  const a = [];
  a.push(await feed(port, `${base}events`));
  a.push(await feed(port, `${base}events`, { 'X-Forwarded-For': 'not an ip' }));
  a.push(await feed(port, `${base}events`, { 'Cf-Connecting-IP': `${ip(1)}, ${ip(2)}` }));
  await settle();
  assert.deepEqual(a.map((f) => f.closed), [true, false, false], 'all three share the loopback bucket (cap 2): the oldest went');
  await page.stop();
});

test('live feeds: a second feed request pipelined on a socket that still has a response pending is refused', async () => {
  const { page, port, base } = await openPage({ maxLive: 50, maxPerClient: 50 });
  const s = net.connect(port, '127.0.0.1');
  await new Promise((r) => s.once('connect', r));
  s.on('error', () => {});
  s.on('data', () => {});
  s.write(`GET ${base}events HTTP/1.1\r\nHost: x\r\n\r\n`.repeat(6));
  await settle(300);
  assert.equal(page.live, 1, 'only the first of six pipelined feeds is served');
  s.destroy();
  await settle(100);
  assert.equal(page.live, 0);
  // an ordinary keep-alive client is unaffected: a page request, then its feed, on one socket
  const k = net.connect(port, '127.0.0.1');
  await new Promise((r) => k.once('connect', r));
  let got = '';
  k.on('data', (c) => { got += c; });
  k.on('error', () => {});
  k.write(`GET ${base} HTTP/1.1\r\nHost: x\r\n\r\n`);
  await settle(150);
  k.write(`GET ${base}events HTTP/1.1\r\nHost: x\r\n\r\n`);
  await settle(150);
  assert.equal(page.live, 1);
  assert.equal((got.match(/HTTP\/1\.1 200/g) || []).length, 2, 'both answered');
  k.destroy();
  await page.stop();
});

test('idle sockets that never send a request are closed soon after the header timeout, not half a minute later', async () => {
  const { page, port } = await openPage();
  const t0 = Date.now();
  const s = net.connect(port, '127.0.0.1');
  s.on('error', () => {});
  s.on('data', () => {});
  await new Promise((r) => s.once('close', r));
  const ms = Date.now() - t0;
  assert.ok(ms < 14000, `closed after ${ms} ms`);
  await page.stop();
});

// poker side: what the team page is sent
const pageStates = (pg) => pg.events.filter(([ev]) => ev === 'state');
function chatTurn(extra = {}) {
  const t = setup({ settings: { friendTest: true, voteSec: 60, ...extra } });
  return t;
}

test('team-page feed: at most one state a second, the last state always goes out, the overlay and panel keep their 120 ms pace', async () => {
  const { p, pg, clock, chat } = chatTurn();
  const overlay = [];
  p.ch.send = (ev, d) => { if (ev === 'state') overlay.push(d); };
  await p.startSession();
  p.stanAct('call');
  clock.advance(1000);
  const before = pageStates(pg).length;
  overlay.length = 0;
  for (let i = 0; i < 40; i++) { chat.say(`u${i}`, i % 2 ? '!체크' : '!레이즈'); clock.advance(100); } // 4 s of steady votes
  const sent = pageStates(pg).length - before;
  assert.ok(sent <= 5, `${sent} page states in 4 s`);
  assert.ok(overlay.length >= 30, `the overlay still gets about every 120 ms (${overlay.length})`);
  clock.advance(1100);
  assert.equal(pageStates(pg).at(-1)[1].vote.total, 40, 'the page ends up with every vote');
  await p.stopSession();
});

test('team-page feed: a change that is only the clock is not sent, and an identical re-vote changes nothing', async () => {
  const { p, pg, clock } = chatTurn();
  await p.startSession();
  p.stanAct('call');
  clock.advance(2000);
  pg.send({ action: 'raise', id: p.teamView().voteId });
  clock.advance(2000);
  const n = pageStates(pg).length;
  for (let i = 0; i < 30; i++) { pg.send({ action: 'raise', id: p.teamView().voteId }); clock.advance(100); }
  p._changed();
  clock.advance(3000);
  assert.equal(pageStates(pg).length, n, 'nothing new to say');
  assert.equal(clock.pending > 0, true);
  await p.stopSession();
});

test('friend test switch: it is off again after the session closes or ends, and the next session has no vote route', async () => {
  const { p, pg, clock } = chatTurn();
  await p.startSession();
  assert.equal(pg.post?.name, 'vote');
  await p.stopSession();
  assert.equal(p.settings.friendTest, false, 'cleared when Stop closes the session');
  await p.startSession();
  assert.equal(pg.post, null, 'the new session starts without the route');
  assert.equal(p.teamView().friend, false);
  await p.stopSession();

  const e = chatTurn({ endMode: 'hands', hands: 1 });
  await e.p.startSession();
  e.p.updateSettings({ friendTest: true });
  e.p.stanAct('fold');
  e.clock.advance(30_000);
  for (let i = 0; i < 20 && e.p.phase !== 'idle'; i++) e.clock.advance(30_000);
  assert.equal(e.p.phase, 'idle');
  assert.equal(e.p.settings.friendTest, false, 'cleared when the session ends by itself');
});

test('friend test switch: it is not written to poker.json (it is never read back either)', () => {
  const store = fakeHost();
  const { p } = (() => { const clock = fakeClock(); const pp = new Poker({ chat: fakeChat(), pack: fakePack(), publicPage: fakePublicPage(), clock, deal: () => DECK, delays: DELAYS, log: () => {} }); return { p: pp }; })();
  p.updateSettings({ friendTest: true, stack: 1234 });
  assert.equal(store.get('poker').settings.stack, 1234);
  assert.equal('friendTest' in store.get('poker').settings, false);
  assert.equal(p.settings.friendTest, true, 'the live switch is untouched');
});
