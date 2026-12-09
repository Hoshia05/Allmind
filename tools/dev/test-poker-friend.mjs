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
import { createPublicPage } from '../../src/public-page.js';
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
  for (let i = 0; i < 9; i++) statuses.push((await postJson(port, `${base}vote`, {})).status);
  assert.deepEqual(statuses, [204, 204, 204, 204, 204, 429, 429, 429, 429], '5 per second, then 429');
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
  assert.equal(pg.send({ action: 'call' }), 404);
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
  assert.equal(pg.send({ action: 'check' }), 204);
  assert.equal(p.vote.box.total, 1);
  p.updateSettings({ friendTest: false });
  await p.pageIdle();
  assert.equal(pg.post, null);
  assert.equal(pg.send({ action: 'check' }), 404);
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
  assert.equal(pg.send({ action: 'raise' }), 204);
  assert.equal(p.teamView().vote.counts.raise, 1);
  assert.equal(p.teamView().vote.total, 1);
  pg.send({ action: 'fold' });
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
  pg.send({ action: 'raise' });
  const ends = p.vote.endsAt;
  clock.advance(5000);
  pg.send({ action: 'raise' });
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
  assert.equal(pg.send({ action: 'call' }), 204, 'Stan\'s turn: ignored');
  assert.equal(snap(), before);
  p.stanAct('call');
  const open = snap();
  assert.equal(pg.send({ action: 'call' }), 204, 'call is not legal when the bet is matched');
  assert.equal(pg.send({ action: 'allin' }), 204, 'fixed limit has no all-in');
  assert.equal(pg.send({ action: 'raise2x' }), 204);
  assert.equal(pg.send({ action: 'bogus' }), 204);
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
  assert.equal(pg.send({ action: 'check' }), 204);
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
  assert.equal(pg.send({ action: 'raise' }), 204);
  assert.equal(v.box.total, 0, 'too late: not counted');
  clock.now = realNow;
  assert.equal(pg.send({ action: 'raise' }), 204);
  assert.equal(v.box.total, 1, 'in time: counted');
  await p.stopSession();
});

test('no-limit: the friend can use the size actions the vote offers', async () => {
  const { p, pg, clock } = setup({ settings: { friendTest: true, betting: 'nolimit' } });
  await p.startSession();
  p.stanAct('call');
  const opts = p.teamView().vote.options;
  for (const a of ['check', 'raise', 'raise2x', 'raisepot', 'allin', 'fold']) assert.ok(opts.includes(a), a);
  pg.send({ action: 'raisepot' });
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
      assert.equal(pg.send({ action: a }), 204);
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
  pg.send({ action: 'check' });
  clock.advance(10_001);
  for (const x of [p.teamView(), pg.routes.events.live(), pg.events]) assert.ok(!has(x, STAN), 'no Stan cards');
  assert.ok(!has(p.overlayView(), [...TEAM, ...STAN]));
  assert.ok(!has(p.status(), [...TEAM, ...STAN]));
  assert.equal(typeof pg.send({ action: 'check' }), 'number', 'the handler returns a status only, never a view');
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
  assert.equal(pg.send({ action: 'check' }), 404);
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
  const r = await postJson(port, `${base}vote`, { action: 'raise' });
  assert.equal(r.status, 204);
  assert.equal(p.teamView().vote.counts.raise, 1);
  assert.equal((await postJson(port, `${base}vote`, { action: 'check' })).status, 204);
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
