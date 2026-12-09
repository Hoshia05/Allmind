// Shared helpers for the poker tests: a fake clock, a fake chat, an in-memory host (state store) and a fake public-page service.
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { setHost } from '../../modules/xylem/host.js';

export function fakeClock() {
  let now = 1_700_000_000_000;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    get pending() { return timers.size; },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        timers.delete(next[0]);
        now = Math.max(now, next[1].at);
        next[1].fn();
      }
      now = end;
    },
  };
}

export function fakeHost(initial = {}) {
  const store = new Map(Object.entries(initial));
  setHost({
    state: { load: (n, fb) => (store.has(n) ? structuredClone(store.get(n)) : fb), save: (n, v) => store.set(n, structuredClone(v)) },
    assets: { read: (rel) => { try { return fs.readFileSync(new URL(`../../${rel}`, import.meta.url)); } catch { return null; } } }, services: { tts: null }, dataDir: '.',
  });
  return store;
}

export function fakeChat() {
  const chat = Object.assign(new EventEmitter(), { chat: [], users: new Map(), addExternal() {}, chatState: 'connected' });
  chat.say = (uid, text, role = '') => chat.emit('live-chat', [{ kind: 'chat', uid, nick: `n-${uid}`, text, role }]);
  return chat;
}

// stands in for the platform's public-page service (src/public-page.js): records what the module registers
export function fakePublicPage() {
  const pg = {
    running: false, starts: 0, stops: 0, token: 'TESTTOKEN', port: 8788, events: [], routes: null, post: null,
    async start(routes) {
      pg.starts++; pg.running = true;
      const info = { token: pg.token, base: `/${pg.token}/`, port: pg.port };
      pg.routes = typeof routes === 'function' ? routes(info) : routes;
      return info;
    },
    async stop() { pg.stops++; pg.running = false; pg.routes = null; pg.post = null; },
    broadcast(event, data) { pg.events.push([event, data]); },
    // the one POST action route (src/public-page.js setPost); pg.send(body) = what a visitor's POST would do: the handler's status, or 404 when none is registered
    setPost(name, handler) { pg.post = handler ? { name, handler } : null; },
    send(body) { return pg.running && pg.post ? (pg.post.handler(body) ?? 204) : 404; },
  };
  return pg;
}

export function fakePack() {
  const sent = [];
  return { sent, channel: (hello) => ({ size: 1, send: (ev, data) => sent.push([ev, data]), attach() {}, snapshot: () => hello?.() || [] }) };
}

// the {unlock, play, stopAll, close} shape of public/xylem/poker-sounds.js, recording what it was asked to do
export function fakeSynth() {
  const s = {
    calls: [], log: [], stopped: 0, closed: 0, unlocks: 0,
    names: () => s.calls.map((c) => c[0]),
    async unlock() { s.unlocks++; return !s.closed; },
    play(name, volume) { if (!s.closed) { s.calls.push([name, volume]); s.log.push(name); } },
    stopAll() { s.stopped++; s.log.push('stopAll'); },
    close() { s.closed++; },
  };
  return s;
}

// every overlay frame the server pushes, with its time and the sounds it causes after the one before it
export function record(p, soundsFor) {
  const frames = [];
  let prev = p.overlayView();
  p.ch.send = (ev, data) => {
    if (ev !== 'state') return;
    const frame = structuredClone(data);
    frames.push({ at: frame.now, frame, sounds: soundsFor(prev, frame) });
    prev = frame;
  };
  return frames;
}
