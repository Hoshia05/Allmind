// Regressions from the 2026-12-11 bug hunt (server / pure logic); the BH numbers are the findings.
//   node --test tools/dev/test-xylem-regress.mjs
// Mocks only: no OBS, no Chzzk, no windows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { setHost } from '../../modules/xylem/host.js';
import { Channel, XylemPack } from '../../modules/xylem/pack.js';
import { OverlayHub } from '../../modules/xylem/overlay.js';
import { Poker } from '../../modules/xylem/poker.js';
import { Hand, makeDeck } from '../../modules/xylem/poker-engine.js';
import { clean, DEFAULTS } from '../../modules/xylem/poker-settings.js';
import { parseCard } from '../../modules/xylem/poker-eval.js';
import { fakeClock, fakeHost, fakeChat, fakePublicPage, fakePack } from './poker-test-kit.mjs';

const MANIFEST = JSON.parse(fs.readFileSync(new URL('../../public/xylem/manifest.json', import.meta.url), 'utf8'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- overlay ----------
function makeHub({ scenes = [], program = null } = {}) {
  fakeHost();
  const observer = Object.assign(new EventEmitter(), { programScene: program, scenes, snapshot: () => ({ connected: true, programScene: program, scenes }) });
  const pack = { manifest: () => MANIFEST, version: () => MANIFEST.version, channel: (s) => new Channel(s || (() => [])) };
  const hub = new OverlayHub(pack, { observer, load: () => null, save: () => {}, saveDelay: 0 });
  return { hub, observer };
}
function connectOverlay(hub) {
  const events = [];
  const res = { writeHead() {}, write(s) { const m = /^event: (.*)\ndata: (.*)\n\n$/.exec(s); if (m) events.push([m[1], JSON.parse(m[2])]); } };
  const req = new EventEmitter();
  hub.attach(req, res, new URL('http://x/api/xylem/overlay/events'));
  return { events, close: () => req.emit('close') };
}

test('BH1 snow turned back on while 시즌 장식 is shown receives the snow state', () => {
  const { hub } = makeHub();
  const decor = new Channel(() => [['state', { enabled: true, snow: { density: 120, size: 100 } }]]);
  hub.registerTopic('decor', decor); // decor and snow layers share this topic (manifest.json)
  const ov = connectOverlay(hub);
  try {
    hub.patchLayer('snow', { visible: false });
    ov.events.length = 0;
    hub.patchLayer('snow', { visible: true });
    assert.ok(ov.events.some(([e]) => e === 'layout'), 'precondition: the layout reached the overlay');
    assert.ok(ov.events.some(([e, d]) => e === 'topic' && d.topic === 'decor' && d.event === 'state'),
      'the freshly mounted snow layer got no state, so no snow falls until some decor setting changes');
  } finally { ov.close(); }
});

test('BH9 renaming a scene onto the name of a removed scene leaves no orphaned layout', () => {
  const scenes = ['게임', '저챗'];
  const { hub, observer } = makeHub({ scenes });
  hub.sceneLayout({ scene: '게임', action: 'copy', revision: hub.revision });
  hub.sceneLayout({ scene: '저챗', action: 'copy', revision: hub.revision });
  // 저챗 is deleted in OBS (its saved layout is kept on purpose), then 게임 is renamed to 저챗
  scenes.splice(0, scenes.length, '저챗');
  observer.emit('rename', { oldSceneName: '게임', sceneName: '저챗' });
  const { profiles, sceneMap } = hub.view().layout;
  const orphans = Object.keys(profiles).filter((id) => id !== 'default' && !Object.values(sceneMap).includes(id));
  assert.deepEqual(orphans, [], 'an unreachable profile stays in the file for good and counts toward the 128 limit');
});

test('BH1 a new overlay gets the shared decor state once, not once per layer', () => {
  const { hub } = makeHub();
  hub.registerTopic('decor', new Channel(() => [['state', { enabled: true }]]));
  const ov = connectOverlay(hub);
  try {
    assert.equal(ov.events.filter(([e, d]) => e === 'topic' && d.topic === 'decor').length, 1);
  } finally { ov.close(); }
});

// ---------- poker ----------
const deckOf = (cards) => { const given = cards.split(' ').map(parseCard); return [...given, ...makeDeck().filter((c) => !given.includes(c))]; };
const TEAM_WINS = deckOf('As Ah Kd Qc 2c 7d 9h Js 3d');
const DELAYS = { between: 5000, runout: 1500, end: 10000, notice: 2500, state: 100 };
function pokerSetup(settings = {}) {
  fakeHost();
  const clock = fakeClock();
  const p = new Poker({ chat: fakeChat(), pack: fakePack(), publicPage: fakePublicPage(), clock, deal: () => TEAM_WINS, firstButton: 'team', delays: DELAYS });
  p.updateSettings({ voteSec: 10, notices: false, ...settings });
  return { p, clock };
}

test('BH2 raising the hand count during the last hand does not announce the session as over', async () => {
  const { p } = pokerSetup({ endMode: 'hands', hands: 1 });
  await p.startSession();
  p.updateSettings({ hands: 3 }); // "applies from the next hand"
  p._act('team', 'fold');
  p._turn();
  assert.equal(p.phase, 'between', 'precondition: the session goes on');
  assert.equal(p.overlayView().session.over, false, 'the overlay draws GAME OVER · 무승부 although another hand is coming');
  await p.stopSession();
});

test('BH7 a repeated tap on 체크 does not also play the next street', async () => {
  const { p, clock } = pokerSetup(); // team is the button, so Stan (big blind) closes preflop and opens the flop
  await p.startSession();
  clock.advance(10_001); // team: no votes → call
  assert.equal(p.hand.toAct, 'stan');
  const drawnFor = p.stanView().actionNo; // what the panel puts on the button
  p.stanAct('check', drawnFor);
  assert.equal(p.hand.street, 'flop');
  // the second tap (or a second device) sends exactly the same request: POST /api/poker/act {action:'check', actionNo}
  try { p.stanAct('check', drawnFor); } catch { /* refusing it is fine */ }
  assert.equal(p.hand.toAct, 'stan', 'the duplicate was applied to the flop, a decision Stan never saw');
  await p.stopSession();
});

test('BH8 a mistyped public address does not silently erase the saved one', async () => {
  const { p } = pokerSetup();
  p.setPublicUrl('https://poker.example.com');
  try { p.setPublicUrl('poker.example.com'); } catch { /* rejecting with an error is fine */ }
  assert.equal(p.store.publicUrl, 'https://poker.example.com', 'the address is now empty (and the panel says 저장했어요)');
});

test('BH10 a fold does not count the uncalled part of the last bet in the pot', () => {
  const h = new Hand({ stacks: { team: 1000, stan: 1000 }, button: 'stan', sb: 10, bb: 20, betting: 'nolimit', deck: TEAM_WINS });
  h.act('stan', 'allin');
  h.act('team', 'fold');
  assert.equal(h.result.pot, 40, 'only 20 a side was contested; the result line and chat notice say 팟 1020');
});

test('BH11 an emptied number field keeps the old value instead of jumping to the minimum', () => {
  const old = clean({ bb: 100, sb: 50, stack: 5000, hands: 20 }, DEFAULTS);
  const next = clean({ bb: '', hands: '' }, old);
  assert.deepEqual([next.bb, next.sb, next.hands], [100, 50, 20]);
});

// ---------- pack hot-swap ----------
function packSetup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bughunt-pack-'));
  const store = new Map();
  setHost({
    state: { load: (n, fb) => store.get(n) ?? fb, save: (n, v) => store.set(n, structuredClone(v)) },
    assets: { read: () => Buffer.from(JSON.stringify({ version: '1.0.0', modules: [] })) }, services: {}, dataDir,
  });
  const files = { 'a.js': Buffer.from('a'), 'b.js': Buffer.from('b') };
  const remote = { version: '2.0.0', modules: [], files: Object.fromEntries(Object.entries(files).map(([n, b]) => [n, sha(b)])) };
  const pack = new XylemPack({ xylem: {} }, '9.9.9');
  pack._get = async (rel) => { await sleep(20); return rel === 'manifest.json' ? structuredClone(remote) : files[rel]; };
  return { pack, dataDir, cleanup: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}

test('BH4 a second 적용 while one is starting is refused and the pack installs once, complete', async () => {
  const { pack, dataDir, cleanup } = packSetup();
  try {
    await pack.check(); // the page already shows "새 팩이 있어요"
    const first = pack.apply();
    await sleep(5);     // the double tap lands while the first one is still re-checking
    const second = pack.apply();
    const results = await Promise.allSettled([first, second]);
    const refused = results.filter((r) => r.status === 'rejected' && /이미 적용 중/.test(r.reason.message));
    assert.deepEqual([results.filter((r) => r.status === 'fulfilled').length, refused.length], [1, 1],
      `both applies ran side by side in the same temp folder: ${results.map((r) => r.reason?.message || 'ok').join(' | ')}`);
    for (const f of ['a.js', 'b.js']) assert.ok(fs.existsSync(path.join(dataDir, 'xylem-pack', '2.0.0', f)), `${f} is installed`);
  } finally { cleanup(); }
});

test('BH5 적용 during a running update check waits for it instead of reporting no new pack', async () => {
  const { pack, cleanup } = packSetup();
  try {
    const checking = pack.check();
    await assert.doesNotReject(pack.apply());
    await checking;
  } finally { cleanup(); }
});
