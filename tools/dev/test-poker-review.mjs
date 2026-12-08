// Poker review fixes (Codex Sol review of ebf9c2b): the team-page switch controls a running session, a hand-limit edit between hands never
// throws, Start keeps the saved rules, the team link always fits chat's 100-character limit, one live route on the public port,
// the assistant state carries no link token, rebuy / end modes, the end signal.   node --test tools/dev/test-poker-review.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Poker } from '../../modules/xylem/poker.js';
import { Session, makeDeck } from '../../modules/xylem/poker-engine.js';
import { parseCard } from '../../modules/xylem/poker-eval.js';
import { createPublicPage } from '../../src/public-page.js';
import { ChzzkOpen } from '../../src/chzzkopen.js';
import { setHost } from '../../modules/xylem/host.js';
import { fakeClock, fakeHost, fakeChat, fakePublicPage, fakePack } from './poker-test-kit.mjs';

const deckOf = (team, stan, board) => {
  const given = `${team} ${stan} ${board}`.split(' ').map(parseCard);
  return [...given, ...makeDeck().filter((c) => !given.includes(c))];
};
const TEAM_WINS = deckOf('As Ah', 'Kd Qc', '2c 7d 9h Js 3d');
const DELAYS = { between: 5000, runout: 1500, end: 10000, notice: 2500, state: 100 };

function setup({ settings = {}, publicPage = fakePublicPage(), deal = () => TEAM_WINS, url = 'https://poker.example.com', sender, log = () => {} } = {}) {
  fakeHost({});
  const clock = fakeClock();
  const chat = fakeChat();
  const said = [];
  const chatSender = sender || { configured: () => true, loggedIn: () => true, sendChat: async (t) => { said.push(t); } };
  const p = new Poker({ chat, pack: fakePack(), chatSender, publicPage, clock, deal, firstButton: 'stan', delays: DELAYS, log });
  p.updateSettings({ voteSec: 10, ...settings });
  p.setPublicUrl(url);
  return { p, clock, chat, pg: publicPage, said };
}
const raw = (port, path) => new Promise((resolve, reject) => {
  const req = http.get({ host: '127.0.0.1', port, path, agent: false }, (res) => {
    const out = [];
    res.on('data', (c) => out.push(c));
    res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(out).toString('utf8') }));
  });
  req.on('error', reject);
  req.setTimeout(4000, () => req.destroy(new Error('timeout')));
});
const reachable = (port, path) => raw(port, path).then((r) => r.status, () => 'down');
const tick = () => new Promise((r) => setImmediate(r));

// ---------------------------------------------------------------------------------------------------------------------------------
// blocker 1: the team-page switch
test('1: turning 팀 페이지 off closes a running session\'s listener and kills the link; turning it on opens a fresh one', async () => {
  const pg = createPublicPage({ port: 0, log: () => {} });
  const { p, said, clock } = setup({ publicPage: pg });
  await p.startSession();
  const first = { port: p.pageInfo.port, base: p.pageInfo.base, link: p.link };
  assert.equal(await reachable(first.port, first.base), 200);

  p.updateSettings({ teamPage: false });
  await p.pageIdle();
  assert.equal(await reachable(first.port, first.base), 'down', 'the listener is closed');
  assert.equal(p.link, null, 'no link any more');
  assert.equal(p.stanView().teamLink, null);
  assert.equal(p.overlayView().link, null);

  p.updateSettings({ teamPage: true });
  await p.pageIdle();
  assert.notEqual(p.pageInfo.base, first.base, 'a fresh token');
  assert.equal(await reachable(p.pageInfo.port, p.pageInfo.base), 200);
  assert.equal(await reachable(p.pageInfo.port, first.base), 404, 'the old link stays dead');
  clock.advance(10 * DELAYS.notice);
  assert.ok(said.includes(p.link), 'the new link is announced in chat');
  await p.stopSession();
});

test('1: a session started with the team page off opens it when the switch is turned on', async () => {
  const pg = createPublicPage({ port: 0, log: () => {} });
  const { p } = setup({ publicPage: pg, settings: { teamPage: false } });
  await p.startSession();
  assert.equal(p.pageInfo, null);
  assert.equal(pg.running, false);
  p.updateSettings({ teamPage: true });
  await p.pageIdle();
  assert.equal(await reachable(p.pageInfo.port, p.pageInfo.base), 200);
  await p.stopSession();
  assert.equal(pg.running, false);
});

test('1: when the session ends the listener closes at once (the overlay keeps its own result timer) and the page gets an end signal', async () => {
  const pg = fakePublicPage();
  const { p, clock } = setup({ publicPage: pg, settings: { endMode: 'hands', hands: 1 } });
  await p.startSession();
  p.stanAct('fold');
  await p.pageIdle();
  assert.equal(p.phase, 'ended');
  assert.equal(pg.running, false, 'closed at completion, not after the result window');
  const ev = pg.events.map((e) => e[0]);
  assert.ok(ev.includes('end'), 'the team page is told the session is over');
  assert.ok(ev.lastIndexOf('state') < ev.indexOf('end'), 'the final state comes before the end signal');
  assert.equal(p.overlayView().session.over, true, 'the overlay still shows the result');
  clock.advance(DELAYS.end + 1);
  assert.equal(p.phase, 'idle');
});

// ---------------------------------------------------------------------------------------------------------------------------------
// blocker 2: hand limit edited between hands
test('2: lowering the hand limit during the pause ends the session cleanly instead of throwing', async () => {
  const logs = [];
  const { p, clock } = setup({ settings: { endMode: 'hands', hands: 4 }, log: (m) => logs.push(m) });
  await p.startSession();
  p.stanAct('fold');
  assert.equal(p.phase, 'between');
  p.updateSettings({ hands: 1 });
  assert.doesNotThrow(() => clock.advance(DELAYS.between + 1));
  assert.equal(p.phase, 'ended');
  assert.equal(p.overlayView().session.reason, 'hands');
  assert.equal(p.overlayView().handNo, 1, 'no further hand was dealt');
  await p.stopSession();
});

test('2: an engine error inside a scheduled transition ends the session with a log line, it never escapes the timer', async () => {
  const logs = [];
  let n = 0;
  const { p, clock } = setup({ settings: { endMode: 'hands', hands: 4 }, deal: () => { if (++n === 2) throw new Error('boom'); return TEAM_WINS; }, log: (m) => logs.push(m) });
  await p.startSession();
  p.stanAct('fold');
  assert.doesNotThrow(() => clock.advance(DELAYS.between + 1));
  assert.equal(p.phase, 'ended');
  assert.ok(logs.some((l) => /boom/.test(l)), 'logged');
  assert.equal(clock.pending >= 0, true);
  await p.stopSession();
});

// ---------------------------------------------------------------------------------------------------------------------------------
// blocker 3 (server side): starting uses the saved rules; a preset is applied only when asked for
test('3: startSession() with no preset keeps the saved rule edits; only an explicit preset replaces them', async () => {
  const a = setup();
  a.p.updateSettings({ voteSec: 7, bb: 40, sb: 20 });
  await a.p.startSession();
  assert.equal(a.p.cfg.voteSec, 7);
  assert.equal(a.p.cfg.bb, 40);
  assert.equal(a.p.settings.voteSec, 7);
  await a.p.stopSession();
  a.p.setDefaultPresetForTest?.();
  await a.p.startSession({ preset: '빠른 판' });
  assert.equal(a.p.cfg.voteSec, 10, 'the named preset was loaded');
  await a.p.stopSession();
});

// ---------------------------------------------------------------------------------------------------------------------------------
// blocker 4: the team link reaches chat (real sender validation, real token length)
function realSender(accepted, rejected) {
  const s = Object.create(ChzzkOpen.prototype);
  s.api = async (m, path, body) => { accepted.push(body.message); return {}; };
  return {
    configured: () => true, loggedIn: () => true,
    sendChat: async (t) => { try { return await s.sendChat(t); } catch (e) { rejected.push(`${e.message}: ${t}`); throw e; } },
  };
}
test('4: with a long Funnel hostname the link still goes out, intact, as its own message', async () => {
  const accepted = [], rejected = [];
  const pg = createPublicPage({ port: 0, log: () => {} });
  const url = 'https://desktop-streaming-pc.tail1a2b3c.ts.net';
  const { p, clock } = setup({ publicPage: pg, url, sender: realSender(accepted, rejected) });
  await p.startSession();
  clock.advance(10 * DELAYS.notice);
  await tick();
  assert.deepEqual(rejected, [], 'the sender rejected nothing');
  assert.ok(accepted.includes(p.link), 'a message that is exactly the link');
  assert.ok(accepted.every((m) => [...m].length <= 100));
  assert.ok(accepted.some((m) => m !== p.link && /포커/.test(m) && !m.includes('https://')), 'the announcement is separate');
  assert.ok(Buffer.from(p.pageInfo.token, 'base64url').length >= 12, 'token keeps at least 96 bits');
  await p.stopSession();
});
test('4: a link that can never fit is not sent; the panel is told to copy it', async () => {
  const accepted = [], rejected = [];
  const pg = createPublicPage({ port: 0, log: () => {} });
  const url = `https://${'a'.repeat(90)}.example.com`;
  const { p, clock } = setup({ publicPage: pg, url, sender: realSender(accepted, rejected) });
  await p.startSession();
  clock.advance(10 * DELAYS.notice);
  await tick();
  assert.deepEqual(rejected, []);
  assert.ok(!accepted.some((m) => m.includes('https://')));
  assert.match(p.stanView().warning || '', /복사/);
  assert.equal(p.phase, 'hand', 'the session still runs');
  await p.stopSession();
});

// ---------------------------------------------------------------------------------------------------------------------------------
// blocker 5: exactly one live-update route
test('5: the team page serves its page, two assets and one update route (the live feed) — no state read', async () => {
  const pg = fakePublicPage();
  const { p } = setup({ publicPage: pg });
  await p.startSession();
  assert.deepEqual(Object.keys(pg.routes).sort(), ['', 'app.css', 'app.js', 'events']);
  await p.stopSession();
});

// ---------------------------------------------------------------------------------------------------------------------------------
// notes
test('assistant state carries no link token', async () => {
  const { p } = setup();
  await p.startSession();
  assert.ok(p.overlayView().link, 'the overlay shows the link');
  assert.equal(p.status().link, null);
  assert.ok(!JSON.stringify(p.status()).includes('TESTTOKEN'));
  await p.stopSession();
});

test('team-page assets that cannot be read: no listener, a visible warning, the session still runs', async () => {
  const pg = fakePublicPage();
  const { p } = setup({ publicPage: pg });
  setHost({ state: { load: (n, fb) => fb, save() {} }, assets: { read: () => null }, services: {}, dataDir: '.' });
  await p.startSession();
  assert.equal(pg.starts, 0, 'nothing was opened');
  assert.match(p.stanView().warning || '', /팀 페이지/);
  await p.stopSession();
});

test('end modes differ: "after N hands" rebuys a busted side, "when one side busts" ignores the count, "either" ends on whichever first', () => {
  const nl = (endMode, hands) => ({ sb: 10, bb: 20, betting: 'nolimit', maxRaises: 4, endMode, hands });
  const bustTeam = () => {
    const s = new Session({ stack: 100, firstButton: 'stan' });
    const h = s.startHand(nl('hands', 5), TEAM_WINS_FOR_STAN());
    h.act(h.toAct, 'allin'); h.act(h.toAct, 'call');
    while (h.status === 'runout') h.runoutStep();
    s.finishHand(h);
    return s;
  };
  const s = bustTeam();
  assert.equal(s.stacks.team, 0);
  assert.equal(s.over(nl('bust', 99)).reason, 'bust');
  assert.equal(s.over(nl('either', 5)).reason, 'bust');
  assert.equal(s.over(nl('hands', 5)), null, 'hands mode plays on');
  s.startHand(nl('hands', 5));
  assert.deepEqual(s.rebuys, { team: 1, stan: 0 });
  assert.equal(s.stacks.team + s.stacks.stan, 300, 'the busted side got the starting stack again');
  // bust mode ignores the hand count, hands mode ignores a bust until the count
  const t = new Session({ stack: 1000, firstButton: 'stan' });
  const h = t.startHand(nl('bust', 1)); h.act(h.toAct, 'fold'); t.finishHand(h);
  assert.equal(t.over(nl('bust', 1)), null);
  assert.equal(t.over(nl('hands', 1)).reason, 'hands');
  assert.equal(t.over(nl('either', 1)).reason, 'hands');
});
function TEAM_WINS_FOR_STAN() { return deckOf('Kd Qc', 'As Ah', '2c 7d 9h Js 3d'); }

test('rebuys are shown in the public view', async () => {
  const { p, clock } = setup({ settings: { endMode: 'hands', hands: 3, betting: 'nolimit', stack: 100 }, deal: () => deckOf('Kd Qc', 'As Ah', '2c 7d 9h Js 3d') });
  await p.startSession();
  p.stanAct('allin');
  clock.advance(10_001);
  for (let i = 0; i < 4; i++) clock.advance(DELAYS.runout);
  assert.equal(p.phase, 'between');
  clock.advance(DELAYS.between + 1);
  assert.equal(p.phase, 'hand');
  assert.deepEqual(p.overlayView().rebuys, { team: 1, stan: 0 });
  await p.stopSession();
});

test('stopping while the public listener is starting leaves the session idle and restartable', async () => {
  const pg = fakePublicPage();
  const start = pg.start.bind(pg);
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  pg.start = async (...args) => { await waiting; return start(...args); };
  const { p } = setup({ publicPage: pg });
  const starting = p.startSession();
  await tick();
  const stopping = p.stopSession();
  release();
  await Promise.all([starting, stopping]);
  assert.equal(p.phase, 'idle');
  assert.equal(pg.running, false);
  await p.startSession();
  assert.equal(p.phase, 'hand');
  await p.stopSession();
});

test('a stopped startup never announces its newly retired team link', async () => {
  const pg = fakePublicPage();
  const open = pg.start.bind(pg);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  pg.start = async (...args) => { await gate; return open(...args); };
  const { p, said, clock } = setup({ publicPage: pg });
  const starting = p.startSession();
  await tick();
  const stopping = p.stopSession();
  release();
  await Promise.all([starting, stopping]);
  clock.advance(60000);
  assert.ok(!said.some((s) => s.includes('TESTTOKEN')), 'retired link was announced after Stop');
});

// the start notice delays the link in the test above; with notices off (or a slow open) nothing held it back
test('a stopped startup never announces its retired team link with chat notices off', async () => {
  const pg = fakePublicPage();
  const open = pg.start.bind(pg);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  pg.start = async (...args) => { await gate; return open(...args); };
  const { p, said, clock } = setup({ publicPage: pg, settings: { notices: false } });
  const starting = p.startSession();
  await tick();
  const stopping = p.stopSession();
  release();
  await Promise.all([starting, stopping]);
  clock.advance(60000);
  assert.deepEqual(said, [], 'retired link was announced after Stop');
});
