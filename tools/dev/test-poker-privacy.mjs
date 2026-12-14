// Hidden cards must never reach the wrong audience; the public port serves nothing but the team page.
//   node --test tools/dev/test-poker-privacy.mjs
// Part 1: the three serializers (overlay / team / Stan). Part 2: the platform's public-page listener, attacked over real HTTP on 127.0.0.1.
// Part 3: the team page wired to the real listener.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { Poker } from '../../modules/xylem/poker.js';
import { makeDeck } from '../../modules/xylem/poker-engine.js';
import { parseCard } from '../../modules/xylem/poker-eval.js';
import { createPublicPage } from '../../src/public-page.js';
import { fakeClock, fakeHost, fakeChat, fakePublicPage, fakePack, record } from './poker-test-kit.mjs';
import { soundsFor } from '../../public/xylem/poker-sound-events.js';

const deckOf = (team, stan, board) => {
  const given = `${team} ${stan} ${board}`.split(' ').map(parseCard);
  return [...given, ...makeDeck().filter((c) => !given.includes(c))];
};
const TEAM = ['As', 'Ah'];
const STAN = ['Kd', 'Qc'];
const DECK = deckOf(TEAM.join(' '), STAN.join(' '), '2c 7d 9h Js 3d');
const has = (obj, cards) => cards.some((c) => JSON.stringify(obj).includes(`"${c}"`));
const DELAYS = { between: 5000, runout: 1500, end: 10000, notice: 2500, state: 100 };

function setup({ publicPage = fakePublicPage(), settings = {}, deck = DECK } = {}) {
  fakeHost();
  const clock = fakeClock();
  const chat = fakeChat();
  const p = new Poker({ chat, pack: fakePack(), chatSender: null, publicPage, clock, deal: () => deck, firstButton: 'stan', delays: DELAYS, log: () => {} });
  p.updateSettings({ voteSec: 10, ...settings });
  p.setPublicUrl('https://poker.example.com');
  return { p, clock, chat, pg: publicPage };
}
const views = (p) => ({ overlay: p.overlayView(), team: p.teamView(), stan: p.stanView(), status: p.status() });

test('before the showdown: Stan sees only his cards, the team only its own, the overlay and the assistant state neither', async () => {
  const { p } = setup();
  await p.startSession();
  const v = views(p);
  assert.ok(has(v.team, TEAM) && !has(v.team, STAN), 'team feed: chat\'s cards, never Stan\'s');
  assert.ok(has(v.stan, STAN) && !has(v.stan, TEAM), 'Stan feed: Stan\'s cards, never chat\'s');
  assert.ok(!has(v.overlay, TEAM) && !has(v.overlay, STAN), 'overlay: nobody\'s');
  assert.ok(!has(v.status, TEAM) && !has(v.status, STAN), 'assistant state: nobody\'s');
  assert.equal(v.overlay.holes.team, null);
  assert.equal(v.overlay.holes.stan, null);
  assert.equal(v.overlay.hasHand, true, 'face-down cards are still drawn');
  assert.deepEqual(v.team.me.slice().sort(), TEAM.slice().sort());
  assert.deepEqual(v.stan.me.slice().sort(), STAN.slice().sort());
  assert.equal(v.overlay.me, undefined);
  assert.equal(v.team.holes.stan, null, 'the team feed shows Stan\'s hand face-down too');
  assert.equal(v.stan.holes.team, null);
  await p.stopSession();
});

test('hidden through every street and the all-in run-out; flipped for everyone only at a showdown', async () => {
  const { p, clock, chat } = setup({ settings: { betting: 'nolimit' } });
  await p.startSession();
  p.stanAct('allin');
  chat.say('u', '!콜');
  clock.advance(10_001);
  for (let i = 0; i < 2; i++) {
    clock.advance(DELAYS.runout);
    const v = views(p);
    assert.ok(!has(v.team, STAN) && !has(v.stan, TEAM) && !has(v.overlay, [...TEAM, ...STAN]), `run-out step ${i}`);
  }
  clock.advance(DELAYS.runout);
  const v = views(p);
  for (const [name, x] of Object.entries(v)) assert.ok(has(x, TEAM) && has(x, STAN), `${name} shows both hands at the showdown`);
  await p.stopSession();
});

test('a fold ends the hand without a reveal: nobody\'s mucked cards are published', async () => {
  const { p } = setup();
  await p.startSession();
  p.stanAct('fold');
  assert.equal(p.phase, 'between');
  const v = views(p);
  assert.ok(!has(v.overlay, [...TEAM, ...STAN]), 'overlay');
  assert.ok(!has(v.status, [...TEAM, ...STAN]), 'assistant');
  assert.ok(!has(v.team, STAN), 'team feed has no Stan cards');
  assert.ok(!has(v.stan, TEAM), 'Stan feed has no team cards');
  assert.equal(v.overlay.result.reveal, false);
  await p.stopSession();
});

test('the next hand\'s cards never leak early either: between hands the feeds carry no new hole cards', async () => {
  const { p, clock } = setup();
  await p.startSession();
  p.stanAct('fold');
  const between = views(p);
  clock.advance(DELAYS.between + 1);
  assert.equal(p.phase, 'hand');
  assert.equal(p.overlayView().handNo, 2);
  assert.ok(!has(p.overlayView(), [...TEAM, ...STAN]));
  assert.ok(between.team.me !== null);
  await p.stopSession();
});

test('what is pushed live on the channels follows the same split (overlay channel, Stan channel, team broadcast)', async () => {
  const pg = fakePublicPage();
  const { p, clock } = setup({ publicPage: pg });
  const overlaySent = [];
  const stanSent = [];
  p.ch.send = (ev, d) => overlaySent.push([ev, d]);
  p.stanCh.send = (ev, d) => stanSent.push([ev, d]);
  await p.startSession();
  clock.advance(500);
  p.stanAct('call');
  clock.advance(500);
  assert.ok(overlaySent.length && stanSent.length && pg.events.length);
  assert.ok(!has(overlaySent, [...TEAM, ...STAN]), 'overlay channel');
  assert.ok(!has(stanSent, TEAM) && has(stanSent, STAN), 'Stan channel');
  assert.ok(!has(pg.events, STAN) && has(pg.events, TEAM), 'team broadcast');
  for (const snap of [p.ch.snapshot(), p.stanCh.snapshot()]) assert.ok(Array.isArray(snap));
  assert.ok(!has(p.ch.snapshot(), [...TEAM, ...STAN]), 'a new overlay client is told nothing hidden');
  assert.ok(!has(p.stanCh.snapshot(), TEAM));
  await p.stopSession();
});

test('the team page routes registered with the platform: exactly the page, its files, the live feed and a state read', async () => {
  const pg = fakePublicPage();
  const { p } = setup({ publicPage: pg });
  assert.equal(pg.routes, null, 'nothing registered before a session');
  await p.startSession();
  assert.deepEqual(Object.keys(pg.routes).sort(), ['', 'app.css', 'app.js', 'events']);
  const live = pg.routes.events.live();
  assert.equal(live[0][0], 'state');
  assert.ok(has(live, TEAM) && !has(live, STAN));
  assert.match(pg.routes[''].type, /text\/html/);
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(String(pg.routes[''].body)), 'no inline script (the page CSP forbids it)');
  assert.ok(String(pg.routes[''].body).includes('/TESTTOKEN/app.js'), 'asset URLs are absolute under the session token');
  assert.ok(String(pg.routes[''].body).includes('카드 얘기는 채팅 금지!'), 'the chat rule is on the page');
  await p.stopSession();
  assert.equal(pg.routes, null);
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Part 2: the platform's listener (src/public-page.js)
function freePort() {
  return new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
}
const canConnect = (port) => new Promise((res) => { const s = net.connect(port, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); });
function raw(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers, setHost: !headers.Host && !headers.host, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
// the first "state" event of a live feed, parsed
function firstEvent(port, path) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path, agent: false }, (res) => {
      let buf = '';
      res.on('data', (c) => {
        buf += c;
        const m = /event: state\ndata: (.*)\n\n/.exec(buf);
        if (m) { resolve(JSON.parse(m[1])); req.destroy(); }
      });
    });
    req.on('error', (e) => { if (e.code !== 'ECONNRESET') reject(e); });
    req.setTimeout(4000, () => req.destroy(new Error('timeout')));
  });
}
const SECRET_ROUTES = () => ({
  '': { body: '<!doctype html><title>team</title>', type: 'text/html; charset=utf-8' },
  'app.js': { body: 'console.log(1)', type: 'text/javascript; charset=utf-8' },
  state: { json: () => ({ ok: true }) },
  events: { live: () => [['state', { hello: 1 }]] },
});

test('public page: nothing is bound until a session asks for it, and nothing after it stops', async () => {
  const port = await freePort();
  const page = createPublicPage({ port, log: () => {} });
  assert.equal(page.running, false);
  assert.equal(await canConnect(port), false);
  const info = await page.start(SECRET_ROUTES());
  assert.equal(page.running, true);
  assert.equal(await canConnect(port), true);
  assert.match(info.token, /^[A-Za-z0-9_-]{16,}$/);
  assert.ok(Buffer.from(info.token, 'base64url').length >= 12, 'at least 96 bits');
  assert.equal(info.base, `/${info.token}/`);
  await page.stop();
  assert.equal(page.running, false);
  assert.equal(await canConnect(port), false);
  await page.stop(); // stopping twice is fine
});

test('public page: bound to 127.0.0.1 only, never to all interfaces', async () => {
  const page = createPublicPage({ port: 0, log: () => {} });
  await page.start(SECRET_ROUTES());
  assert.equal(page.address.address, '127.0.0.1');
  await page.stop();
});

test('public page: the token rotates every start; an old token is a 404', async () => {
  const port = await freePort();
  const page = createPublicPage({ port, log: () => {} });
  const a = await page.start(SECRET_ROUTES());
  assert.equal((await raw(port, a.base)).status, 200);
  await page.stop();
  const b = await page.start(SECRET_ROUTES());
  assert.notEqual(a.token, b.token);
  assert.equal((await raw(port, a.base)).status, 404, 'last session\'s link is dead');
  assert.equal((await raw(port, b.base)).status, 200);
  await assert.rejects(page.start(SECRET_ROUTES()), /이미/, 'a second start while running is refused');
  await page.stop();
});

test('public page: serves the registered routes and nothing else; every miss is the same 404', async () => {
  const port = await freePort();
  const page = createPublicPage({ port, log: () => {} });
  const { token, base } = await page.start(SECRET_ROUTES());
  const ok = await raw(port, base);
  assert.equal(ok.status, 200);
  assert.match(ok.headers['content-type'], /text\/html/);
  assert.equal((await raw(port, `/${token}`)).status, 200, 'without the trailing slash too');
  assert.equal((await raw(port, `${base}app.js`)).status, 200);
  const st = await raw(port, `${base}state`);
  assert.equal(st.status, 200);
  assert.deepEqual(JSON.parse(st.body), { ok: true });
  const misses = [
    '/', '/index.html', '/api/state', '/api/v1/info', '/api/xylem/state', '/api/poker/stan', '/api/events', '/xylem', '/xylem/index.html', '/pin',
    '/dogfight', '/deck/events', '/favicon.ico', '/robots.txt', '/api/launcher/ping', '/api/config', '/api/access',
    `/${token}x/`, `/${token.slice(0, -1)}/`, `/${token.toUpperCase()}/`, '/WRONGTOKEN/', `/x${base}`, `${base}nope`, `${base}app.js/`, `${base}state/x`,
    `${base}../`, `${base}..`, `${base}../xylem`, `${base}%2e%2e/`, `${base}%2e%2e%2fxylem`, `${base}..%2f..%2fapi`, `/%2e%2e/${token}/`, `${base}%252e%252e/`,
    `${base}.%2e/`, `${base}%00`, `${base}app.js%00.png`, `${base}app.js%00`, `//${token}/`, `${base}/app.js`, `${base}\\app.js`, `/${token}\\..\\x`,
    `${base}__proto__`, `${base}constructor`, `${base}toString`, `${base}hasOwnProperty`, `${base}app.js?x=../..`.replace('?x=../..', '/../state'),
    `/${token}/%2F`, `/${token}/%5c`, `http://evil.example/${token}/x`, `${base}${'a'.repeat(5000)}`, `/${'a'.repeat(100000)}`,
  ];
  const bodies = new Set();
  for (const m of misses) {
    const r = await raw(port, m).catch((e) => ({ status: `error ${e.code || e.message}`, body: '', headers: {} }));
    assert.ok(r.status === 404 || String(r.status).startsWith('error') || r.status === 414 || r.status === 431, `${m.slice(0, 80)} → ${r.status}`);
    if (r.status === 404) bodies.add(r.body);
  }
  assert.equal(bodies.size, 1, 'one identical 404 body: nothing to tell routes apart');
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'TRACE', 'CONNECT']) {
    const r = await raw(port, base, { method, body: method === 'POST' ? '{}' : undefined }).catch((e) => ({ status: `error ${e.code}` }));
    assert.ok(r.status === 404 || String(r.status).startsWith('error') || r.status === 405 || r.status === 501, `${method} → ${r.status}`);
  }
  assert.equal((await raw(port, base, { method: 'POST', body: '{}' })).status, 404, 'POST is not served');
  await page.stop();
});

test('public page: host and proxy headers change nothing; no cookies, no CORS, a strict CSP on every answer', async () => {
  const port = await freePort();
  const page = createPublicPage({ port, log: () => {} });
  const { base } = await page.start(SECRET_ROUTES());
  for (const headers of [
    {}, { Host: 'evil.example' }, { Host: 'localhost:8080' }, { 'X-Forwarded-Host': 'localhost:8080' }, { 'X-Forwarded-For': '127.0.0.1', 'X-Real-IP': '127.0.0.1' },
    { 'X-Forwarded-Proto': 'https', Forwarded: 'for=127.0.0.1;host=localhost' }, { Origin: 'https://evil.example' }, { Cookie: 'pin=1234; session=abc', Authorization: 'Bearer x' },
    { 'X-Allmind-Client': 'assistant', Referer: 'http://127.0.0.1:8080/' },
  ]) {
    const root = await raw(port, '/', { headers });
    assert.equal(root.status, 404, `/ with ${JSON.stringify(headers)}`);
    const api = await raw(port, '/api/v1/info', { headers });
    assert.equal(api.status, 404);
    const page2 = await raw(port, base, { headers });
    assert.equal(page2.status, 200);
    for (const r of [root, api, page2]) {
      assert.ok(!('set-cookie' in r.headers), 'no cookies');
      assert.ok(!Object.keys(r.headers).some((h) => h.startsWith('access-control-')), 'no CORS headers');
      assert.match(r.headers['content-security-policy'], /default-src 'none'/);
      assert.match(r.headers['content-security-policy'], /frame-ancestors 'none'/);
      assert.doesNotMatch(r.headers['content-security-policy'], /unsafe-inline|unsafe-eval|\*/);
      assert.equal(r.headers['x-content-type-options'], 'nosniff');
      assert.match(r.headers['cache-control'], /no-store/);
      assert.equal(r.headers['referrer-policy'], 'no-referrer');
    }
    assert.ok(!page2.body.includes('evil.example'), 'the Host header is never reflected');
  }
  const pre = await raw(port, base, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' } });
  assert.equal(pre.status, 404, 'no CORS preflight answer');
  assert.ok(!Object.keys(pre.headers).some((h) => h.startsWith('access-control-')));
  await page.stop();
});

test('public page: live feed delivers the hello and later broadcasts; a stopped page drops its clients', async () => {
  const port = await freePort();
  const page = createPublicPage({ port, log: () => {} });
  const { base } = await page.start(SECRET_ROUTES());
  const got = await new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: `${base}events` }, (res) => {
      assert.equal(res.statusCode, 200);
      assert.match(res.headers['content-type'], /text\/event-stream/);
      assert.ok(!('access-control-allow-origin' in res.headers));
      let buf = '';
      res.on('data', (c) => {
        buf += c;
        if (buf.includes('event: state')) page.broadcast('state', { later: true });
        if (buf.includes('"later":true')) { req.destroy(); resolve(buf); }
      });
      res.on('close', () => resolve(buf));
    });
    req.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
    setTimeout(() => { req.destroy(); resolve('timeout'); }, 3000);
  });
  assert.match(got, /event: state\ndata: \{"hello":1\}/);
  assert.match(got, /"later":true/);
  await page.stop();
});

test('public page: at the live connection cap existing viewers keep their feed, a newcomer with none is refused, and one log line a minute says so', async () => {
  const port = await freePort();
  const logs = [];
  let now = 1_000_000;
  const page = createPublicPage({ port, maxLive: 2, maxPerClient: 2, log: (...a) => logs.push(a.join(' ')), now: () => now });
  const { base } = await page.start(SECRET_ROUTES());
  const open = (ip) => new Promise((resolve) => { const req = http.get({ host: '127.0.0.1', port, path: `${base}events`, agent: false, headers: { 'Cf-Connecting-IP': ip } }, (res) => { const o = { req, res, closed: false }; res.on('close', () => { o.closed = true; }); res.resume(); resolve(o); }); });
  const a = await open('203.0.113.1'); const b = await open('203.0.113.2');
  assert.equal(a.res.statusCode, 200); assert.equal(b.res.statusCode, 200);
  assert.equal(page.live, 2);
  for (let i = 0; i < 5; i++) assert.equal((await open(`203.0.113.${10 + i}`)).res.statusCode, 503, 'a newcomer with no feed is refused');
  assert.equal(page.live, 2, 'the cap holds');
  assert.ok(!a.closed && !b.closed, 'nobody who was connected lost their feed');
  assert.equal(logs.length, 1, `one log line for five refusals: ${JSON.stringify(logs)}`);
  now += 61_000;
  await open('203.0.113.99');
  assert.equal(logs.length, 2, 'and again a minute later');
  for (const c of [a, b]) c.req.destroy();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(page.live, 0);
  await page.stop();
});

test('public page: the port being taken is reported, not thrown past the caller', async () => {
  const port = await freePort();
  const blocker = net.createServer().listen(port, '127.0.0.1');
  await new Promise((r) => blocker.once('listening', r));
  const page = createPublicPage({ port, log: () => {} });
  await assert.rejects(page.start(SECRET_ROUTES()), /포트/);
  assert.equal(page.running, false);
  blocker.close();
});

test('public page: a route handler that throws answers the same 404 and keeps serving', async () => {
  const port = await freePort();
  const page = createPublicPage({ port, log: () => {} });
  const { base } = await page.start({ '': { body: 'ok', type: 'text/plain' }, state: { json: () => { throw new Error('boom'); } } });
  const r = await raw(port, `${base}state`);
  assert.equal(r.status, 404);
  assert.ok(!r.body.includes('boom'));
  assert.equal((await raw(port, base)).status, 200);
  await page.stop();
});

// ---------------------------------------------------------------------------------------------------------------------------------
// Part 3: the real listener carrying a real session
test('end to end: the team page over real HTTP carries chat\'s cards and never Stan\'s, before and after the showdown', async () => {
  const port = await freePort();
  const pg = createPublicPage({ port, log: () => {} });
  const { p, clock } = setup({ publicPage: pg, settings: { betting: 'nolimit', endMode: 'hands', hands: 5 } });
  await p.startSession();
  const base = `/${pg.token}/`;
  const html = await raw(port, base);
  assert.equal(html.status, 200);
  assert.ok(!/"?(As|Ah|Kd|Qc)"/.test(html.body), 'the page itself carries no cards');
  const early = await firstEvent(port, `${base}events`);
  assert.ok(has(early, TEAM) && !has(early, STAN));
  assert.equal((await raw(port, `${base}state`)).status, 404, 'there is exactly one update route');
  assert.equal((await raw(port, '/api/poker/stan')).status, 404, 'Stan\'s feed is not on the public port');
  assert.equal((await raw(port, `${base}stan`)).status, 404);
  // run the hand to the showdown
  p.stanAct('allin');
  p.chat.say('u', '!콜');
  clock.advance(10_001);
  for (let i = 0; i < 3; i++) clock.advance(DELAYS.runout);
  const late = await firstEvent(port, `${base}events`);
  assert.ok(has(late, STAN), 'both hands are public after the showdown');
  assert.ok(Array.isArray(late.result?.winCards) && late.result.winCards.length === 5, 'showdown carries the 5 winning cards');
  await p.stopSession();
  assert.equal(await canConnect(port), false, 'listener closed with the session');
});

test('public page: SSE drops a slow client whose write buffer fills up', async () => {
  const port = await freePort();
  const page = createPublicPage({ port, maxBuffer: 4096, log: () => {} });
  const { base } = await page.start(SECRET_ROUTES());
  const slow = net.connect(port, '127.0.0.1');
  const fast = net.connect(port, '127.0.0.1');
  try {
    slow.write(`GET ${base}events HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
    await new Promise((r) => slow.once('data', r));
    slow.pause();

    let fastBuf = '';
    fast.on('data', (d) => { fastBuf += d.toString('utf8'); });
    fast.write(`GET ${base}events HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(page.live, 2);

    const big = 'x'.repeat(65536);
    for (let i = 0; i < 40 && page.live > 1; i++) {
      page.broadcast('state', { pad: big, i });
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(page.live, 1, 'slow client dropped due to write backpressure');
    page.broadcast('state', { ok: 'still-alive' });
    await new Promise((r) => setTimeout(r, 30));
    assert.match(fastBuf, /still-alive/, 'healthy client still receives broadcasts');
  } finally {
    slow.destroy();
    fast.destroy();
    await page.stop();
  }
});

test('reconnect and mid-hand restart: old link stays dead and every snapshot is audience-specific', async () => {
  const port = await freePort();
  const logs = [];
  const pg = createPublicPage({ port, log: (s) => logs.push(s) });
  const { p, clock } = setup({ publicPage: pg });
  try {
    await p.startSession();
    const old = `/${pg.token}/`;
    for (let i = 0; i < 3; i++) {
      const state = await firstEvent(port, `${old}events`);
      assert.ok(has(state, TEAM) && !has(state, STAN));
      assert.ok(!has(p.overlayView(), [...TEAM, ...STAN]));
      assert.ok(has(p.stanView(), STAN) && !has(p.stanView(), TEAM));
    }
    await p.stopSession();
    clock.advance(120000);
    await p.startSession();
    const current = `/${pg.token}/`;
    assert.notEqual(current, old);
    assert.equal((await raw(port, `${old}events`)).status, 404);
    assert.equal((await raw(port, old)).status, 404);
    const state = await firstEvent(port, `${current}events`);
    assert.ok(has(state, TEAM) && !has(state, STAN));
    assert.ok(!has(logs, [...TEAM, ...STAN]), 'listener logs carry no dealt cards');
  } finally { await p.stopSession(); }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// sounds come from the overlay feed alone, so hidden cards can change neither which sound plays nor when
async function playScript(deck, script, settings) {
  const { p, clock } = setup({ deck, settings });
  const frames = record(p, soundsFor);
  await p.startSession();
  for (const step of script) {
    clock.advance(300);
    if (step === 'vote') clock.advance(10_001);
    else if (step === 'wait') clock.advance(DELAYS.runout);
    else p.stanAct(step);
  }
  clock.advance(300);
  await p.stopSession();
  return frames;
}
const HIDDEN_A = deckOf('As Ah', 'Kd Qc', '2c 7d 9h Js 3d');
const HIDDEN_B = deckOf('Ac Ad', '4s 5s', '2c 7d 9h Js 3d'); // same board, same winner, different hands

test('same public actions, different hole cards: identical sounds and identical overlay frame timing', async () => {
  for (const [script, settings] of [
    [['raise', 'vote', 'vote', 'check', 'vote', 'check', 'vote', 'check'], {}],
    [['allin', 'vote', 'wait', 'wait', 'wait'], { betting: 'nolimit' }],
    [['fold'], {}],
  ]) {
    const a = await playScript(HIDDEN_A, script, settings);
    const b = await playScript(HIDDEN_B, script, settings);
    const heard = (f) => f.filter((x) => x.sounds.length).map((x) => [x.at, x.sounds]);
    assert.ok(heard(a).length, `${script}: something was heard`);
    assert.deepEqual(heard(a), heard(b), String(script));
    assert.deepEqual(a.map((x) => x.at), b.map((x) => x.at), `${script}: frame timing`);
    const stripFairness = (frame) => {
      if (!frame.fairness) return frame;
      assert.match(frame.fairness.commit, /^[0-9a-f]{64}$/);
      assert.equal(frame.fairness.short, frame.fairness.commit.slice(0, 12));
      assert.equal(frame.fairness.reveal, null, 'pre-showdown reveal must be null');
      const { commit, short, ...restFairness } = frame.fairness;
      return { ...frame, fairness: restFairness };
    };
    const beforeReveal = (f) => f.filter((x) => !x.frame.result?.reveal).map((x) => stripFairness(x.frame));
    assert.deepEqual(beforeReveal(a), beforeReveal(b), `${script}: identical frames until a showdown`);
  }
});
