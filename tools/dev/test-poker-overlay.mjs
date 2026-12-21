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
import { fakeClock, fakeHost, fakeChat, fakePublicPage, fakeSynth, record } from './poker-test-kit.mjs';
import { soundsFor, SOUND_GAP } from '../../public/xylem/poker-sound-events.js';
import { FELTS } from '../../public/xylem/poker-felt.js';

const MANIFEST = JSON.parse(fs.readFileSync(new URL('../../public/xylem/manifest.json', import.meta.url), 'utf8'));
const deckOf = (team, stan, board) => {
  const given = `${team} ${stan} ${board}`.split(' ').map(parseCard);
  return [...given, ...makeDeck().filter((c) => !given.includes(c))];
};
const DECK = deckOf('As Ah', 'Kd Qc', '2c 7d 9h Js 3d');
const DELAYS = { between: 5000, runout: 1500, end: 10000, notice: 2500, state: 100 };

function env({ deck = DECK } = {}) {
  const store = {};
  fakeHost();
  const clock = fakeClock();
  const channels = new Set();
  const pack = {
    manifest: () => MANIFEST, version: () => MANIFEST.version, file: () => null,
    channel(getHello = () => []) { const ch = new Channel(() => [['hello', { pack: MANIFEST.version }], ...getHello()]); channels.add(ch); return ch; },
  };
  const chat = fakeChat();
  const p = new Poker({ chat, pack, chatSender: null, publicPage: fakePublicPage(), clock, deal: () => deck, firstButton: 'stan', delays: DELAYS, log: () => {} });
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
  for (const f of [def.script, mod.panel, 'poker-team.js', 'poker-team.css', 'poker-qr.js', 'poker-fairness.js']) assert.ok(MANIFEST.files[f], `${f} is in the pack file list`);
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
// the layer with a fake synth and timers that really fire (window timers run on a fake clock)
async function soundLayer(extra = {}) {
  const synth = fakeSynth();
  const t = fakeClock();
  const L = await mountLayer({ createPokerSynth: () => synth, ...extra });
  window.setTimeout = (fn, ms) => t.setTimeout(fn, ms);
  window.clearTimeout = (id) => t.clearTimeout(id);
  return { ...L, synth, t };
}

test('layer: renders the public state (board, pot, stacks, face-down hands, link, vote bar), cards only after the showdown', async () => {
  const { p, clock } = env();
  await p.startSession();
  clock.advance(200);
  p.stanAct('call');
  clock.advance(200);
  const L = await mountLayer({ opts: { fx: 'off' } });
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
  const L = await mountLayer({ opts: { fx: 'off' } });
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
  const L = await mountLayer({ opts: { fx: 'off' } });
  L.emit('state', { phase: 'hand', hasHand: true, link: 'https://x.example/"><img src=x onerror=alert(1)>', board: [], stacks: { team: 1, stan: 1 }, bets: {}, pot: 2, holes: { team: null, stan: null }, vote: null, last: { label: '<b>x</b>' }, session: null });
  assert.ok(!L.html().includes('<img src=x'), 'markup in the link is escaped');
  assert.ok(!L.html().includes('<b>x</b>'));
  L.inst.unmount();
});

// ---------------------------------------------------------------------------------------------------------------------------------
// sounds: the pure event mapping
const base = {
  phase: 'hand', hasHand: true, handNo: 2, actionNo: 4, board: [], result: null, vote: null, last: null,
  session: { over: false, reason: null, winner: null }, sound: { on: true, volume: 35 },
};
const act = (action, extra = {}) => soundsFor(base, { ...base, actionNo: 5, last: { actor: 'stan', action, amount: 0 }, ...extra });
const FLOP = ['2c', '7d', '9h'];
const result = (extra) => ({ reason: 'showdown', winners: ['team'], split: false, pot: 40, reveal: true, ...extra });

test('soundsFor: one name per public event, bets and all-ins use the raise sound', () => {
  assert.deepEqual(soundsFor({ ...base, handNo: 0, hasHand: false, actionNo: 0 }, { ...base, handNo: 1, actionNo: 0 }), ['deal']);
  assert.deepEqual(soundsFor({ ...base, result: result() }, { ...base, handNo: 3 }), ['deal']);
  assert.deepEqual(act('check'), ['check']);
  assert.deepEqual(act('call'), ['call']);
  for (const a of ['raise', 'raise2x', 'raisepot', 'allin']) assert.deepEqual(act(a), ['raise']);
  assert.deepEqual(act('call', { board: FLOP }), ['call', 'flip']);
  assert.deepEqual(soundsFor({ ...base, board: FLOP }, { ...base, board: [...FLOP, 'Js'] }), ['flip']);
  assert.deepEqual(act('fold', { phase: 'between', result: result({ reason: 'fold', reveal: false, winners: ['stan'] }) }), ['fold', 'winStan']);
  assert.deepEqual(soundsFor(base, { ...base, result: result() }), ['showdown', 'winChat']);
  assert.deepEqual(soundsFor(base, { ...base, result: result({ winners: ['stan'] }) }), ['showdown', 'winStan']);
  assert.deepEqual(soundsFor(base, { ...base, result: result({ split: true, winners: ['team', 'stan'] }) }), ['showdown', 'split']);
  assert.deepEqual(soundsFor(base, { ...base, phase: 'ended', session: { over: true, reason: 'hands' }, result: result() }), ['showdown', 'winChat'], 'the last hand is still heard');
});

test('soundsFor: nothing for a baseline, an unchanged state, vote counts, idle, errors or a jump over missed events', () => {
  assert.deepEqual(soundsFor(null, { ...base, result: result() }), []);
  assert.deepEqual(soundsFor(base, null), []);
  assert.deepEqual(soundsFor(base, { ...base }), []);
  assert.deepEqual(soundsFor(base, { ...base, vote: { endsAt: 1, counts: { call: 3 }, total: 3, options: ['call'] } }), []);
  assert.deepEqual(soundsFor(base, { phase: 'idle', handNo: 0, actionNo: 0 }), []);
  assert.deepEqual(soundsFor(base, { ...base, phase: 'ended', session: { over: true, reason: 'error' }, result: result() }), []);
  assert.deepEqual(act('call', { actionNo: 6 }), [], 'two actions in one jump');
  assert.deepEqual(soundsFor(base, { ...base, board: [...FLOP, 'Js'] }), [], 'two streets in one jump');
  assert.deepEqual(soundsFor({ ...base, result: result() }, { ...base, handNo: 4 }), [], 'a whole hand missed');
  assert.deepEqual(soundsFor(base, { ...base, handNo: 3 }), [], 'the end of the previous hand was missed');
  assert.deepEqual(soundsFor({ ...base, handNo: 9, actionNo: 30, result: result() }, { ...base, handNo: 1, actionNo: 0 }), [], 'another session');
});

test('soundsFor over real hands: a split pot, a fold and every action in order', async () => {
  const { p, clock } = env({ deck: deckOf('2c 3d', '4c 5d', 'As Ks Qs Js Ts') });
  const heard = record(p, soundsFor);
  await p.startSession();
  clock.advance(200);
  p.stanAct('fold');
  clock.advance(5200);
  clock.advance(10_200); // chat's turn first now: it calls
  p.stanAct('raise');
  for (let i = 0; i < 40 && p.phase === 'hand'; i++) {
    clock.advance(200);
    if (p.hand.toAct === 'stan') p.stanAct('check'); else clock.advance(10_001);
  }
  clock.advance(200);
  const names = heard.flatMap((h) => h.sounds);
  for (const n of ['deal', 'raise', 'call', 'check', 'flip', 'showdown', 'split', 'fold']) assert.ok(names.includes(n), `${n} in ${names}`);
  assert.equal(names.filter((n) => n === 'flip').length, 3);
  assert.equal(names.filter((n) => n === 'deal').length, 2);
  await p.stopSession();
});

// ---------------------------------------------------------------------------------------------------------------------------------
// sounds: the layer
test('layer: the first state is silent, later events play at the set volume, spaced apart', async () => {
  const L = await soundLayer();
  L.emit('state', { ...base, result: result() });
  L.t.advance(5000);
  assert.deepEqual(L.synth.names(), [], 'mounting (or reloading) mid-show plays nothing');
  L.emit('state', { ...base, handNo: 3 });
  L.emit('state', { ...base, handNo: 3, actionNo: 5, last: { action: 'call' }, board: FLOP });
  L.t.advance(0);
  assert.deepEqual(L.synth.names(), ['deal', 'call']);
  L.t.advance(SOUND_GAP.call);
  assert.deepEqual(L.synth.names(), ['deal', 'call', 'flip']);
  assert.ok(L.synth.calls.every((c) => c[1] === 0.35), 'volume 35%');
  L.inst.unmount();
  assert.equal(L.synth.closed, 1, 'unmount closes the synth');
});

test('layer: after a reconnect the first state is a baseline again, and queued sounds are dropped', async () => {
  const L = await soundLayer();
  L.emit('state', base);
  L.emit('state', { ...base, result: result() });
  L.emit('reconnect');
  L.emit('state', { ...base, handNo: 3, actionNo: 5 });
  L.t.advance(10_000);
  assert.deepEqual(L.synth.names(), ['showdown'], 'the queued win cue and the new state stay silent');
  L.emit('state', { ...base, handNo: 3, actionNo: 6, last: { action: 'check' } });
  assert.deepEqual(L.synth.names(), ['showdown', 'check']);
  L.inst.unmount();
});

const voting = (now, left, extra = {}) => ({ ...base, now, vote: { endsAt: now + left, counts: {}, total: 0, options: ['call', 'fold'] }, ...extra });

test('layer: ticks at 5..2 s left and a last tick at 1 s, once per vote', async () => {
  const L = await soundLayer();
  L.emit('state', base);
  const now = 1000;
  L.emit('state', voting(now, 8000));
  L.emit('state', voting(now, 8000));
  L.t.advance(2900); // the layer reads the real clock twice, so a few ms of slack
  assert.deepEqual(L.synth.names(), []);
  L.t.advance(100);
  assert.deepEqual(L.synth.names(), ['tick']);
  L.t.advance(10_000);
  assert.deepEqual(L.synth.names(), ['tick', 'tick', 'tick', 'tick', 'tickLast']);
  L.inst.unmount();
});

test('layer: a reload mid-vote plays no burst, only the ticks still ahead', async () => {
  const L = await soundLayer();
  L.emit('state', voting(1000, 2500));
  assert.deepEqual(L.synth.names(), []);
  L.t.advance(400);
  assert.deepEqual(L.synth.names(), []);
  L.t.advance(5000);
  assert.deepEqual(L.synth.names(), ['tick', 'tickLast']);
  L.inst.unmount();
});

for (const [name, stop] of [
  ['the vote resolves', (L) => L.emit('state', { ...base, actionNo: 5, last: { action: 'call' } })],
  ['the session is stopped', (L) => L.emit('state', { phase: 'idle', handNo: 0, actionNo: 0, sound: { on: true, volume: 35 } })],
  ['the session fails', (L) => L.emit('state', voting(1000, 8000, { phase: 'ended', session: { over: true, reason: 'error' } }))],
  ['sound is turned off', (L) => L.emit('state', voting(1000, 8000, { sound: { on: false, volume: 35 } }))],
  ['the layer is hidden', (L) => L.inst.unmount()],
]) {
  test(`layer: no tick or queued sound after ${name}`, async () => {
    const L = await soundLayer();
    L.emit('state', base);
    L.emit('state', voting(1000, 8000, { board: FLOP }));
    L.emit('state', voting(1000, 8000, { board: [...FLOP, 'Js'], result: result() }));
    const before = L.synth.names().length;
    stop(L);
    const after = L.synth.names().slice(before);
    L.t.advance(20_000);
    const later = L.synth.names().slice(before + after.length);
    if (name === 'the vote resolves') assert.ok(!later.some((n) => n.startsWith('tick')), String(later));
    else {
      assert.deepEqual(later, []);
      assert.ok(L.synth.stopped > 0 || L.synth.closed > 0, 'what is already playing is stopped');
    }
    L.inst.unmount();
  });
}

// a one-hand session played to its natural end; every frame the overlay was sent
async function finalHand() {
  const { p, clock } = env();
  p.updateSettings({ endMode: 'hands', hands: 1 });
  const frames = [];
  p.ch.send = (ev, data) => { if (ev === 'state') frames.push(structuredClone(data)); };
  await p.startSession();
  for (let i = 0; i < 40 && p.phase === 'hand'; i++) {
    clock.advance(200);
    if (p.hand.toAct === 'stan') p.stanAct(p.hand.legal().actions.includes('check') ? 'check' : 'call'); else clock.advance(10_001);
  }
  assert.equal(p.phase, 'ended');
  clock.advance(500);
  const final = frames.findIndex((f) => f.phase === 'ended');
  assert.ok(final > 0 && frames[final].result?.reveal);
  await p.stopSession();
  return { frames, final };
}

test('layer: a natural session end cuts what is playing and queued, plays only the final result cues, then nothing', async () => {
  const { frames, final } = await finalHand();
  const L = await soundLayer();
  for (const f of frames.slice(0, final)) L.emit('state', f); // the layer's clock stands still: later sounds stay queued
  assert.ok(L.synth.names().length > 0, 'something is already playing');
  assert.ok(L.t.pending > 0, 'and something is queued');
  const mark = L.synth.log.length;
  L.emit('state', frames[final]);
  L.t.advance(SOUND_GAP.showdown);
  for (const f of frames.slice(final + 1).filter((x) => x.phase === 'ended')) L.emit('state', f);
  L.emit('state', { ...frames[final], felt: 'green' });
  L.t.advance(60_000);
  assert.deepEqual(L.synth.log.slice(mark), ['stopAll', 'showdown', 'winChat']);
  L.inst.unmount();
});

for (const [name, next] of [
  ['Stop', (f) => ({ phase: 'idle', handNo: 0, actionNo: 0, sound: f.sound })],
  ['sound off', (f) => ({ ...f, sound: { on: false, volume: 35 } })],
]) {
  test(`layer: ${name} right after the session ended drops the final win cue`, async () => {
    const { frames, final } = await finalHand();
    const L = await soundLayer();
    for (const f of frames.slice(0, final + 1)) L.emit('state', f);
    const mark = L.synth.log.length;
    L.emit('state', next(frames[final]));
    L.t.advance(60_000);
    assert.deepEqual(L.synth.log.slice(mark), ['stopAll']);
    L.inst.unmount();
  });
}

test('layer: an ended session seen first (reload) is silent; ending without a new result plays nothing', async () => {
  const { frames, final } = await finalHand();
  const L = await soundLayer();
  L.emit('state', frames[final]);
  L.t.advance(60_000);
  assert.deepEqual(L.synth.names(), []);
  L.inst.unmount();
  const M = await soundLayer();
  M.emit('state', { ...base, phase: 'between', result: result() });
  M.emit('state', { ...base, phase: 'ended', result: result(), session: { over: true, reason: 'hands' } });
  M.t.advance(60_000);
  assert.deepEqual(M.synth.names(), []);
  M.inst.unmount();
});

test('layer: audio is unlocked at mount, before any event', async () => {
  const L = await soundLayer();
  assert.equal(L.synth.unlocks, 1);
  assert.deepEqual(L.synth.names(), []);
  L.inst.unmount();
});

test('unused cards are dimmed on an opaque card, so no felt color shows through', () => {
  for (const f of ['poker.layer.js', 'poker.panel.js', 'poker-team.css']) {
    const css = fs.readFileSync(new URL(`../../public/xylem/${f}`, import.meta.url), 'utf8');
    const rule = /\.(?:pk-)?card\.dimmed\s*\{([^}]*)\}/.exec(css)?.[1];
    assert.ok(rule, f);
    assert.doesNotMatch(rule, /opacity/, f);
    assert.match(rule, /grayscale\(/, f);
    assert.match(rule, /brightness\(/, f);
  }
});

test('layer: sound off stays silent; the demo and the editor preview never make a synth', async () => {
  const L = await soundLayer();
  L.emit('state', { ...base, sound: { on: false, volume: 35 } });
  L.emit('state', voting(1000, 4000, { actionNo: 5, last: { action: 'call' }, sound: { on: false, volume: 35 } }));
  L.t.advance(10_000);
  assert.deepEqual(L.synth.names(), []);
  L.inst.unmount();
  for (const extra of [{ demo: true }, { preview: true }]) {
    let made = 0;
    const M = await mountLayer({ createPokerSynth: () => { made++; return fakeSynth(); }, ...extra });
    assert.equal(made, 0);
    M.inst.unmount();
  }
});

test('layer: the felt color from the feed is applied to the table; burgundy when none is sent', async () => {
  const L = await mountLayer({ createPokerSynth: () => fakeSynth() });
  for (const id of Object.keys(FELTS)) {
    L.emit('state', { ...base, felt: id, stacks: { team: 1, stan: 1 }, bets: {}, holes: {} });
    const h = L.html();
    assert.ok(h.includes(`--felt-mid:${FELTS[id].mid}`), id);
    assert.ok(h.includes(`data-felt=\\"${id}\\"`) || h.includes(`data-felt=\\\\\\"${id}\\\\\\"`), `data-felt ${id}`);
  }
  L.emit('state', { ...base, stacks: { team: 1, stan: 1 }, bets: {}, holes: {} });
  assert.ok(L.html().includes(`--felt-mid:${FELTS.burgundy.mid}`));
  L.inst.unmount();
});

test('feeds: felt and sound apply at once to the overlay and team feeds, and the action counter is public', async () => {
  const { p, clock } = env();
  await p.startSession();
  assert.deepEqual(p.overlayView().sound, { on: true, volume: 35 });
  assert.equal(p.overlayView().felt, 'burgundy');
  assert.equal(p.overlayView().actionNo, 0);
  p.stanAct('call');
  assert.equal(p.overlayView().actionNo, 1);
  p.updateSettings({ felt: 'midnight', sound: { on: false } });
  clock.advance(200);
  for (const v of [p.overlayView(), p.teamView(), p.stanView()]) {
    assert.equal(v.felt, 'midnight', 'mid-hand, not from the next hand');
    assert.deepEqual(v.sound, { on: false, volume: 35 });
  }
  assert.equal(p.teamView().feltVars['--felt-mid'], FELTS.midnight.mid);
  await p.stopSession();
  assert.equal(p.overlayView().felt, 'midnight', 'idle too');
  assert.equal(p.overlayView().actionNo, 0);
});

test('layer: QR join box and fairness strip follow showQr, link, and reveal state', async () => {
  const L = await mountLayer({ createPokerSynth: () => fakeSynth() });
  const fairnessLocked = {
    v: 1,
    handNo: 2,
    commit: 'a1b2c3d4e5f6' + '0'.repeat(52),
    short: 'a1b2c3d4e5f6',
    outcome: null,
    board: null,
    holes: null,
    reveal: null,
  };
  L.emit('state', {
    ...base,
    showQr: true,
    link: 'https://poker.example.com/TESTTOKEN/',
    fairness: fairnessLocked,
    stacks: { team: 1000, stan: 1000 },
    bets: {},
    holes: {},
  });
  let h = L.html();
  assert.ok(h.includes('<svg'), 'renders QR svg when showQr && link');
  assert.ok(h.includes('팀 카드 참가'), 'renders QR card title');
  assert.ok(h.includes('fairness-strip') && h.includes('a1b2c3d4e5f6'), 'renders fairness strip with short hash');
  assert.ok(h.includes('덱 해시'));

  L.emit('state', {
    ...base,
    showQr: false,
    link: 'https://poker.example.com/TESTTOKEN/',
    fairness: fairnessLocked,
    stacks: { team: 1000, stan: 1000 },
    bets: {},
    holes: {},
  });
  h = L.html();
  assert.ok(!h.includes('<svg'), 'omits QR svg when showQr is false');
  assert.ok(h.includes('team-link-box') && h.includes('poker.example.com/TESTTOKEN/'), 'keeps compact text link');

  L.emit('state', {
    ...base,
    phase: 'between',
    showQr: true,
    link: null,
    fairness: { ...fairnessLocked, outcome: 'showdown', reveal: { salt: 's'.repeat(64), deck: 'As Ah' } },
    result: { reason: 'showdown', winners: ['team'], pot: 100, reveal: true },
    stacks: { team: 1050, stan: 950 },
    bets: {},
    holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] },
  });
  h = L.html();
  assert.ok(!h.includes('<svg'), 'omits QR when link is null');
  assert.ok(!h.includes('<div class="team-link-box"'), 'omits link box when link is null');
  assert.ok(h.includes('해시 공개됨'), 'shows revealed status after showdown');
  assert.ok(!h.includes('s'.repeat(64)), 'never renders raw salt on overlay');
  L.inst.unmount();
});
