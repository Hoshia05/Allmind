// The `poker` overlay layer: placed in 배치 through the real manifest + OverlayHub (mock OBS side: a fake SSE client), the layer's DOM
// output with a minimal DOM stub, and "no timers left after hide / session end".   node --test tools/dev/test-poker-overlay.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Channel } from '../../modules/xylem/pack.js';
import { OverlayHub, layerDefs, defaultLayoutFromManifest } from '../../modules/xylem/overlay.js';
import { Poker } from '../../modules/xylem/poker.js';
import { makeDeck } from '../../modules/xylem/poker-engine.js';
import { parseCard } from '../../modules/xylem/poker-eval.js';
import { fakeClock, fakeHost, fakeChat, fakePublicPage } from './poker-test-kit.mjs';

const MANIFEST = JSON.parse(fs.readFileSync(new URL('../../public/xylem/manifest.json', import.meta.url), 'utf8'));
const deckOf = (team, stan, board) => {
  const given = `${team} ${stan} ${board}`.split(' ').map(parseCard);
  return [...given, ...makeDeck().filter((c) => !given.includes(c))];
};
const DECK = deckOf('As Ah', 'Kd Qc', '2c 7d 9h Js 3d');
const DELAYS = { between: 5000, runout: 1500, end: 10000, notice: 2500, state: 100 };

function env() {
  const store = {};
  fakeHost();
  const clock = fakeClock();
  const channels = new Set();
  const pack = {
    manifest: () => MANIFEST, version: () => MANIFEST.version, file: () => null,
    channel(getHello = () => []) { const ch = new Channel(() => [['hello', { pack: MANIFEST.version }], ...getHello()]); channels.add(ch); return ch; },
  };
  const chat = fakeChat();
  const p = new Poker({ chat, pack, chatSender: null, publicPage: fakePublicPage(), clock, deal: () => DECK, firstButton: 'stan', delays: DELAYS, log: () => {} });
  p.updateSettings({ voteSec: 10 });
  p.setPublicUrl('https://poker.example.com');
  const hub = new OverlayHub(pack, { load: (k, d) => (k in store ? store[k] : d), save: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); }, saveDelay: 0 });
  hub.registerTopic('poker', p.ch);
  return { p, hub, clock, chat };
}
function sseClient(hub) {
  const out = [];
  const res = { writeHead() {}, write(s) { for (const blk of String(s).split('\n\n')) { const ev = /^event: (.*)$/m.exec(blk); const data = /^data: (.*)$/m.exec(blk); if (ev && data) out.push({ event: ev[1], data: JSON.parse(data[1]) }); } } };
  const listeners = {};
  const req = { on: (e, fn) => { listeners[e] = fn; } };
  hub.attach(req, res, new URL('http://x/api/xylem/overlay/events'));
  return { out, close: () => listeners.close?.() };
}

test('the manifest declares a `poker` layer with a script file and a panel, and the hash list covers them', () => {
  const def = layerDefs(MANIFEST).get('poker');
  assert.ok(def, 'layer type poker');
  assert.equal(def.topic, 'poker');
  assert.equal(def.multi, false);
  assert.equal(def.hasAudio, true, 'the winner reward can speak');
  assert.ok(fs.existsSync(new URL(`../../public/xylem/${def.script}`, import.meta.url)));
  const mod = MANIFEST.modules.find((m) => m.id === 'poker');
  assert.ok(mod?.panel && fs.existsSync(new URL(`../../public/xylem/${mod.panel}`, import.meta.url)));
  for (const f of [def.script, mod.panel, 'poker-team.js', 'poker-team.css']) assert.ok(MANIFEST.files[f], `${f} is in the pack file list`);
  assert.ok(defaultLayoutFromManifest(MANIFEST).profiles.default.layers.some((l) => l.id === 'poker'), '배치 offers it');
});

test('placed in 배치: a visible poker layer gets the public state; a hidden one costs nothing', async () => {
  const { p, hub } = env();
  const hidden = sseClient(hub);
  assert.ok(hub.activeLayout().layers.find((l) => l.id === 'poker'));
  assert.equal(p.ch.size, 0, 'hidden by default: the overlay does no work for it');
  assert.ok(!hidden.out.some((e) => e.event === 'topic' && e.data.topic === 'poker'));
  hub.patchLayer('poker', { visible: true });
  assert.equal(p.ch.size, 1, 'visible: subscribed');
  const snap = hidden.out.filter((e) => e.event === 'topic' && e.data.topic === 'poker');
  assert.ok(snap.some((e) => e.data.event === 'state'), 'a state snapshot arrives when the layer becomes visible');
  hub.patchLayer('poker', { visible: false });
  assert.equal(p.ch.size, 0, 'hidden again: unsubscribed');
  hidden.close();
});

test('hidden cards never travel to the OBS overlay, snapshot or live', async () => {
  const { p, hub, clock } = env();
  hub.patchLayer('poker', { visible: true });
  const c = sseClient(hub);
  await p.startSession();
  clock.advance(500);
  p.stanAct('call');
  clock.advance(500);
  const poker = c.out.filter((e) => e.event === 'topic' && e.data.topic === 'poker');
  assert.ok(poker.length > 0);
  const dump = JSON.stringify(poker);
  for (const card of ['As', 'Ah', 'Kd', 'Qc']) assert.ok(!dump.includes(`"${card}"`), `${card} stays off the overlay`);
  await p.stopSession();
  c.close();
});

// ---------------------------------------------------------------------------------------------------------------------------------
// the layer itself, with a DOM stub that records what it renders
function fakeDom() {
  const timers = { intervals: new Set(), timeouts: new Set(), rafs: new Set() };
  let seq = 0;
  const el = () => ({ style: {}, dataset: {}, children: [], _html: '', set innerHTML(v) { this._html = String(v); this.children = []; }, get innerHTML() { return this._html; }, append(...c) { this.children.push(...c); }, remove() {}, replaceChildren() { this.children = []; this._html = ''; }, addEventListener() {}, removeEventListener() {} });
  globalThis.document = { createElement: () => el() };
  globalThis.window = {
    setInterval: (fn) => { const id = ++seq; timers.intervals.add(id); return id; }, clearInterval: (id) => timers.intervals.delete(id),
    setTimeout: (fn) => { const id = ++seq; timers.timeouts.add(id); return id; }, clearTimeout: (id) => timers.timeouts.delete(id),
    requestAnimationFrame: () => { const id = ++seq; timers.rafs.add(id); return id; }, cancelAnimationFrame: (id) => timers.rafs.delete(id),
  };
  globalThis.cancelAnimationFrame = globalThis.window.cancelAnimationFrame;
  globalThis.clearInterval = globalThis.window.clearInterval;
  globalThis.clearTimeout = globalThis.window.clearTimeout;
  return { timers, el };
}
async function mountLayer(extra = {}) {
  const dom = fakeDom();
  const { mount } = await import('../../public/xylem/poker.layer.js');
  const handlers = new Map();
  const api = { on: (ev, fn) => { (handlers.get(ev) || handlers.set(ev, []).get(ev)).push(fn); }, size: { w: 1280, h: 720 }, fit: 'contain', opts: {}, demo: false, assetUrl: (r) => r, ...extra };
  const root = dom.el();
  const inst = mount(root, api);
  const emit = (ev, data) => { for (const fn of handlers.get(ev) || []) fn(data); };
  const html = () => JSON.stringify([root.innerHTML, ...(root.children || []).map((c) => [c.innerHTML, ...(c.children || []).map((d) => d.innerHTML)])]);
  return { dom, inst, emit, html, root };
}

test('layer: renders the public state (board, pot, stacks, face-down hands, link, vote bar), cards only after the showdown', async () => {
  const { p, clock } = env();
  await p.startSession();
  clock.advance(200);
  p.stanAct('call');
  clock.advance(200);
  const L = await mountLayer();
  L.emit('state', p.overlayView());
  const h = L.html();
  assert.match(h, /poker\.example\.com\/TESTTOKEN/, 'link shown');
  assert.match(h, /1,?000|980/, 'stacks shown');
  for (const c of ['As', 'Ah', 'Kd', 'Qc']) assert.ok(!h.includes(c), `no ${c} in the DOM before the showdown`);
  assert.match(h, /back|뒷면|face-down|facedown/i, 'cards are drawn face-down');
  // run to the showdown
  for (let i = 0; i < 60 && p.phase === 'hand'; i++) { if (p.hand.toAct === 'stan') p.stanAct(p.hand.legal().actions.includes('check') ? 'check' : 'call'); else clock.advance(10_001); }
  L.emit('state', p.overlayView());
  const after = L.html();
  for (const c of ['A', 'K']) assert.ok(after.includes(c));
  assert.match(after, /원 페어|하이카드/, 'result text');
  assert.match(after, /win-glow/, 'winning 5 cards highlighted from server data');
  assert.match(after, /dimmed/, 'unused cards dimmed at showdown');
  L.inst.unmount();
  await p.stopSession();
});

test('layer: a countdown timer runs only while a vote is open; none after the session ends or on unmount; never requestAnimationFrame', async () => {
  const { p, clock } = env();
  await p.startSession();
  p.stanAct('call');
  const L = await mountLayer();
  assert.equal(L.dom.timers.intervals.size, 0, 'idle layer: no timer');
  L.emit('state', p.overlayView());
  assert.ok(L.dom.timers.intervals.size <= 1 && L.dom.timers.intervals.size >= 1, 'one countdown while chat votes');
  assert.equal(L.dom.timers.rafs.size, 0, 'no animation frames');
  L.emit('state', { ...p.overlayView(), vote: null, toAct: 'stan' });
  assert.equal(L.dom.timers.intervals.size, 0, 'Stan\'s turn: countdown stopped');
  L.emit('state', p.overlayView());
  assert.equal(L.dom.timers.intervals.size, 1);
  L.emit('state', { phase: 'idle', session: null, vote: null, hasHand: false });
  assert.equal(L.dom.timers.intervals.size, 0, 'session over: no timers');
  L.emit('state', p.overlayView());
  L.inst.unmount();
  assert.equal(L.dom.timers.intervals.size + L.dom.timers.timeouts.size + L.dom.timers.rafs.size, 0, 'hidden: nothing left running');
  L.emit('state', p.overlayView());
  assert.equal(L.dom.timers.intervals.size, 0, 'events after unmount are ignored');
  await p.stopSession();
});

test('layer: text from the server is escaped (nicknames never reach the poker view, but the link and result text still are)', async () => {
  const L = await mountLayer();
  L.emit('state', { phase: 'hand', hasHand: true, link: 'https://x.example/"><img src=x onerror=alert(1)>', board: [], stacks: { team: 1, stan: 1 }, bets: {}, pot: 2, holes: { team: null, stan: null }, vote: null, last: { label: '<b>x</b>' }, session: null });
  assert.ok(!L.html().includes('<img src=x'), 'markup in the link is escaped');
  assert.ok(!L.html().includes('<b>x</b>'));
  L.inst.unmount();
});
