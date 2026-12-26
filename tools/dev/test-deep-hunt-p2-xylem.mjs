// Regression tests for Allmind Xylem P2 deep-hunt findings: F6, F7, F9, F10, F12, F17.
// Strictly skips F8 (벌칙두배 — Stan's design pick).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import vm from 'node:vm';
import { JurumarbleEngine } from '../../modules/xylem/jurumarble-engine.js';
import { Jurumarble } from '../../modules/xylem/jurumarble.js';
import { defaultSettings, cleanSettings } from '../../modules/xylem/jurumarble-settings.js';
import { DEFAULT_BOARD } from '../../modules/xylem/jurumarble-boards.js';
import { mount as mountJurumarbleLayer } from '../../public/xylem/jurumarble.layer.js';
import { mount as mountJurumarblePanel } from '../../public/xylem/jurumarble.panel.js';
import { mount as mountPokerPanel } from '../../public/xylem/poker.panel.js';

// ---------- minimal fake DOM ----------
function createFakeDom() {
  class FakeClassList {
    constructor(el) { this.el = el; }
    _set() { return new Set(String(this.el.className || '').split(/\s+/).filter(Boolean)); }
    _save(s) { this.el.className = [...s].join(' '); }
    add(...names) { const s = this._set(); for (const n of names) if (n) s.add(n); this._save(s); }
    remove(...names) { const s = this._set(); for (const n of names) s.delete(n); this._save(s); }
    toggle(name, force) {
      const s = this._set();
      const has = force === undefined ? !s.has(name) : !!force;
      if (has) s.add(name); else s.delete(name);
      this._save(s);
      return has;
    }
    contains(name) { return this._set().has(name); }
  }

  class FakeStyle {
    constructor() { this._vars = new Map(); }
    setProperty(k, v) { this._vars.set(k, String(v)); this[k] = String(v); }
    getPropertyValue(k) { return this._vars.get(k) || ''; }
  }

  function matchSimple(el, sel) {
    sel = sel.trim();
    if (!sel) return false;
    if (sel.includes(',')) return sel.split(',').some((p) => matchSimple(el, p));
    if (sel.includes('>')) {
      const parts = sel.split('>').map((p) => p.trim());
      if (!matchSimple(el, parts[parts.length - 1])) return false;
      let cur = el.parentNode;
      for (let i = parts.length - 2; i >= 0; i--) {
        if (!cur || !matchSimple(cur, parts[i])) return false;
        cur = cur.parentNode;
      }
      return true;
    }
    if (sel.includes(' ')) {
      const parts = sel.split(/\s+/).filter(Boolean);
      if (!matchSimple(el, parts[parts.length - 1])) return false;
      let cur = el.parentNode;
      let i = parts.length - 2;
      while (cur && i >= 0) {
        if (matchSimple(cur, parts[i])) i--;
        cur = cur.parentNode;
      }
      return i < 0;
    }
    let rest = sel;
    const tagMatch = /^([a-zA-Z0-9-]+)/.exec(rest);
    if (tagMatch) {
      if (el.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    const idRe = /#([a-zA-Z0-9_-]+)/g;
    let m;
    while ((m = idRe.exec(rest)) !== null) {
      if (el.id !== m[1]) return false;
    }
    rest = rest.replace(idRe, '');
    const clsRe = /\.([a-zA-Z0-9_-]+)/g;
    while ((m = clsRe.exec(rest)) !== null) {
      if (!el.classList.contains(m[1])) return false;
    }
    rest = rest.replace(clsRe, '');
    const attrRe = /\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g;
    while ((m = attrRe.exec(rest)) !== null) {
      const val = el.getAttribute(m[1]);
      if (m[2] !== undefined ? val !== m[2] : val === null) return false;
    }
    return true;
  }

  function parseHtmlInto(parent, html) {
    parent.children = [];
    const stack = [parent];
    const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
    const voids = new Set(['INPUT', 'IMG', 'BR', 'HR', 'META', 'LINK']);
    let m;
    while ((m = tokenRe.exec(String(html || ''))) !== null) {
      if (m[1]) {
        const closeTag = m[1].toUpperCase();
        while (stack.length > 1 && stack[stack.length - 1].tagName !== closeTag) stack.pop();
        if (stack.length > 1) stack.pop();
      } else if (m[2]) {
        const node = new FakeEl(m[2]);
        const attrs = m[3] || '';
        const attrRe = /([a-zA-Z0-9_:-]+)(?:="([^"]*)"|='([^']*)'|=([^\s>]+))?/g;
        let am;
        while ((am = attrRe.exec(attrs)) !== null) {
          if (am[1] === '/') continue;
          const v = am[2] ?? am[3] ?? am[4] ?? '';
          node.setAttribute(am[1], v);
        }
        stack[stack.length - 1].append(node);
        if (!voids.has(node.tagName) && !/\/\s*$/.test(attrs)) stack.push(node);
      } else if (m[4]) {
        const cur = stack[stack.length - 1];
        cur._rawText += m[4];
      }
    }
  }

  class FakeEl {
    constructor(tag = 'div') {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.attrs = new Map();
      this.dataset = {};
      this.className = '';
      this.id = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
      this.type = '';
      this.style = new FakeStyle();
      this.classList = new FakeClassList(this);
      this._listeners = new Map();
      this._rawText = '';
      this.onclick = null;
      this.oninput = null;
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      if (this.children.length === 0) return this._rawText;
      return this._rawText + this.children.map((c) => c.textContent).join('');
    }
    set textContent(v) {
      this.children = [];
      this._rawText = String(v ?? '');
    }
    get innerHTML() { return this._html || this.textContent; }
    set innerHTML(v) {
      this._html = String(v ?? '');
      this._rawText = '';
      parseHtmlInto(this, this._html);
    }
    setAttribute(k, v) {
      const key = String(k).toLowerCase();
      const val = String(v ?? '');
      this.attrs.set(key, val);
      if (key === 'id') this.id = val;
      if (key === 'class') this.className = val;
      if (key === 'value') this.value = val;
      if (key === 'type') this.type = val;
      if (key === 'disabled') this.disabled = true;
      if (key === 'checked') this.checked = true;
      if (key === 'hidden') this.hidden = true;
      if (key.startsWith('data-')) {
        const camel = key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        this.dataset[camel] = val;
      }
    }
    getAttribute(k) {
      const key = String(k).toLowerCase();
      if (key === 'id') return this.id || null;
      if (key === 'class') return this.className || null;
      if (key === 'disabled') return this.disabled ? '' : null;
      return this.attrs.has(key) ? this.attrs.get(key) : null;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') { this._rawText += n; continue; }
        if (!n) continue;
        if (n.parentNode) n.remove();
        n.parentNode = this;
        this.children.push(n);
      }
    }
    appendChild(n) { this.append(n); return n; }
    insertBefore(n, ref) {
      if (n.parentNode) n.remove();
      n.parentNode = this;
      const i = this.children.indexOf(ref);
      if (i === -1) this.children.push(n);
      else this.children.splice(i, 0, n);
      return n;
    }
    replaceChildren(...nodes) {
      for (const c of this.children) c.parentNode = null;
      this.children = [];
      this._rawText = '';
      this.append(...nodes);
    }
    remove() {
      if (!this.parentNode) return;
      const i = this.parentNode.children.indexOf(this);
      if (i !== -1) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i !== -1) list.splice(i, 1);
    }
    dispatchEvent(ev) {
      ev.target ||= this;
      let cur = this;
      while (cur) {
        ev.currentTarget = cur;
        if (ev.type === 'click' && typeof cur.onclick === 'function') cur.onclick(ev);
        const list = cur._listeners.get(ev.type) || [];
        for (const fn of [...list]) fn.call(cur, ev);
        if (ev.bubbles === false) break;
        cur = cur.parentNode;
      }
    }
    click() {
      this.dispatchEvent({ type: 'click', bubbles: true, target: this });
    }
    focus() { doc.activeElement = this; }
    blur() {
      if (doc.activeElement === this) doc.activeElement = doc.body;
      this.dispatchEvent({ type: 'focusout', bubbles: true, target: this, relatedTarget: null });
    }
    closest(sel) {
      let cur = this;
      while (cur) {
        if (matchSimple(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (matchSimple(c, sel)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }

  const body = new FakeEl('body');
  const docEl = new FakeEl('html');
  docEl.append(body);
  const doc = {
    body,
    documentElement: docEl,
    activeElement: body,
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => docEl.querySelector(`#${id}`),
  };
  return { doc, FakeEl };
}

function makeFakeEventSourceClass(registry) {
  return class FakeEventSource extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      registry.push(this);
    }
    addEventListener(type, fn) { this.on(type, fn); }
    close() { this.closed = true; }
    emitEvent(type, payload) {
      this.emit(type, { data: typeof payload === 'string' ? payload : JSON.stringify(payload) });
    }
  };
}

// ---------- F6: poker-team.js fairness buttons during open vote ----------
test('F6: poker-team.js fairness expand button works during an open vote', () => {
  const { doc, FakeEl } = createFakeDom();
  const app = new FakeEl('main');
  app.id = 'app';
  doc.body.append(app);
  const sources = [];
  const src = fs.readFileSync(new URL('../../public/xylem/poker-team.js', import.meta.url), 'utf8');
  const ctx = vm.createContext({
    document: doc,
    window: {},
    globalThis: {},
    navigator: { clipboard: { writeText: async () => {} } },
    EventSource: makeFakeEventSourceClass(sources),
    TextEncoder,
    Uint8Array,
    Uint32Array,
    DataView,
    Array,
    Map,
    Set,
    Math,
    Date,
    JSON,
    Number,
    String,
    Object,
    fetch: async () => ({ ok: true, status: 200 }),
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
  });
  ctx.globalThis = ctx;
  vm.runInContext(src, ctx);
  assert.equal(sources.length, 1);

  const commit = 'a'.repeat(64);
  sources[0].emitEvent('state', {
    now: 1000,
    phase: 'hand',
    handNo: 2,
    hands: 10,
    street: 'flop',
    hasHand: true,
    button: 'team',
    me: ['As', 'Ks'],
    board: ['2c', '7d', 'Jh'],
    pot: 40,
    stacks: { team: 180, stan: 180 },
    bets: { team: 20, stan: 20 },
    rebuys: { team: 0, stan: 0 },
    toAct: 'team',
    vote: { endsAt: 21000, total: 2, counts: { check: 2 }, options: ['check', 'fold'] },
    fairness: { handNo: 2, commit, short: commit.slice(0, 12), outcome: null, reveal: { salt: 's', deck: '2c 3c' } },
    fairnessLog: [{ handNo: 2, commit, short: commit.slice(0, 12), outcome: null, reveal: { salt: 's', deck: '2c 3c' } }],
  });

  // Fairness body starts collapsed
  assert.equal(app.querySelector('.fairness-body'), null);
  const expandBtn = app.querySelector('.fairness-btn');
  assert.ok(expandBtn, 'expected fairness expand button');
  assert.equal(expandBtn.textContent, '자세히');

  expandBtn.click();
  assert.ok(app.querySelector('.fairness-body'), 'fairness body should open even while a vote is active');
});

// ---------- F7: jurumarble.js setDonationPaused(false) reschedules drain ----------
test('F7: setDonationPaused(true) clears timer and setDonationPaused(false) resumes queued donation', async () => {
  const store = {};
  const jm = new Jurumarble({
    chat: new EventEmitter(),
    pack: { channel: () => ({ size: 0, send() {}, attach() {} }) },
    load: (k, d) => store[k] ?? d,
    save: (k, v) => { store[k] = v; },
    donationGapMs: 200,
    log: () => {},
  });
  try {
    const base = defaultSettings();
    jm.updateSettings(cleanSettings({
      ...base,
      donationEffects: {
        ...base.donationEffects,
        enabled: true,
        maxPerGame: 5,
        effects: {
          reroll: { enabled: true, minAmount: 1000, cooldownSec: 1 },
          oneshot: { enabled: true, minAmount: 5000, cooldownSec: 1 },
          chance: { enabled: true, minAmount: 3000, cooldownSec: 1 },
        },
      },
    }));
    jm.startGame();

    const r1 = jm.onDonation({ nick: 'A', amount: 5000, text: '원샷' });
    assert.equal(r1.ok, true);
    const r2 = jm.onDonation({ nick: 'B', amount: 3000, text: '찬스' });
    assert.equal(r2.reason, 'queued');
    assert.equal(jm.donationStats.used, 1);
    assert.equal(jm.donationQueue.length, 1);

    // Pause before gap expires: must clear armed timer so no spurious skippedPaused
    jm.setDonationPaused(true);
    await new Promise((r) => setTimeout(r, 260));
    assert.equal(jm.donationStats.used, 1);
    assert.equal(jm.donationQueue.length, 1);
    assert.equal(jm.donationStats.skippedPaused, 0);

    // Resume: must reschedule _drainDonationQueue() and execute queued donation
    jm.setDonationPaused(false);
    await new Promise((r) => setTimeout(r, 260));
    assert.equal(jm.donationStats.used, 2);
    assert.equal(jm.donationQueue.length, 0);
  } finally {
    jm.dispose();
  }
});

// ---------- F9: jurumarble.layer.js cached board tokens update name/color/number ----------
test('F9: jurumarble.layer.js updates token name, color, and number across games', () => {
  const { doc, FakeEl } = createFakeDom();
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;
  const prevPerf = globalThis.performance;
  globalThis.document = doc;
  globalThis.window = { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {}, setInterval, clearInterval, setTimeout, clearTimeout };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.performance = { now: () => 0 };
  try {
    const root = new FakeEl('div');
    doc.body.append(root);
    const handlers = new Map();
    const layer = mountJurumarbleLayer(root, {
      size: { w: 1920, h: 1080 },
      opts: { fx: 'off' },
      on: (ev, fn) => handlers.set(ev, fn),
    });
    const baseState = {
      fx: 'off',
      phase: 'rolling',
      mode: 'mixed',
      round: 1,
      turnIndex: 0,
      board: DEFAULT_BOARD,
    };
    layer.emitState({
      ...baseState,
      players: [
        { id: 'p1', name: 'Host', color: '#ff0000', pos: 0, drinks: 0, shots: 0, missions: 0, passes: 0, laps: 0 },
        { id: 'p2', name: 'Alice', color: '#111111', pos: 0, drinks: 0, shots: 0, missions: 0, passes: 0, laps: 0 },
      ],
    });
    layer.emitState({
      ...baseState,
      players: [
        { id: 'p2', name: 'Bob', color: '#222222', pos: 3, drinks: 0, shots: 0, missions: 0, passes: 0, laps: 0 },
        { id: 'p1', name: 'Host', color: '#ff0000', pos: 0, drinks: 0, shots: 0, missions: 0, passes: 0, laps: 0 },
      ],
    });

    const tokens = root.querySelectorAll('.jm-token');
    assert.equal(tokens.length, 2);
    const bob = tokens.find((t) => t.querySelector('.jm-token-name')?.textContent === 'Bob');
    assert.ok(bob, 'token p2 name must update to Bob');
    assert.equal(bob.querySelector('.jm-token-dot').style.background, '#222222');
    assert.equal(bob.querySelector('.jm-token-dot').textContent, '1');
    layer.unmount();
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCaf;
    globalThis.performance = prevPerf;
  }
});

// ---------- F10: jurumarble.panel.js keeps unsaved edits without freezing live updates ----------
// Drives the panel like a browser: typing fires `input`, moving focus fires `focusout`,
// and Enter/Space activate whatever currently holds focus.
async function withPanel(run) {
  const { doc, FakeEl } = createFakeDom();
  const prev = { document: globalThis.document, EventSource: globalThis.EventSource, fetch: globalThis.fetch, alert: globalThis.alert };
  const sources = [];
  const server = { settings: defaultSettings(), phase: 'vote_pick', fail: false, posts: [], alerts: [] };
  const state = () => ({
    overlays: 1,
    canUndo: false,
    penaltyQueue: [],
    donationStats: {},
    settings: structuredClone(server.settings),
    overlay: { phase: server.phase, turnIndex: 0, players: [{ id: 'p1', name: '호시아', color: '#ff0000', passes: 0 }] },
  });
  globalThis.document = doc;
  globalThis.EventSource = makeFakeEventSourceClass(sources);
  globalThis.alert = (m) => server.alerts.push(m);
  globalThis.fetch = async (url, opts) => {
    if (opts?.method !== 'POST') return { ok: true, json: async () => ({ ok: true, jurumarble: state() }) };
    const body = JSON.parse(opts.body);
    server.posts.push({ url, body });
    if (server.fail) return { ok: false, json: async () => ({ ok: false, error: '실패' }) };
    if (body.settings) server.settings = body.settings;
    return { ok: true, json: async () => ({ ok: true, jurumarble: state() }) };
  };
  const el = new FakeEl('div');
  doc.body.append(el);
  let unmount;
  try {
    unmount = mountJurumarblePanel(el);
    const tick = () => new Promise((r) => setTimeout(r, 0));
    await tick();
    const q = (sel) => el.querySelector(sel);
    const fire = (node, type, extra = {}) => node.dispatchEvent({ type, bubbles: true, target: node, ...extra });
    const focus = (node) => {
      const from = doc.activeElement;
      node.focus();
      if (from !== node && from !== doc.body) fire(from, 'focusout', { relatedTarget: node });
    };
    await run({
      doc, el, q, fire, focus, tick, server,
      type: (sel, value) => { focus(q(sel)); q(sel).value = value; fire(q(sel), 'input'); },
      blur: () => doc.activeElement.blur(),
      push: (phase) => { server.phase = phase; sources[0].emitEvent('state', state()); },
      enter: () => { const b = doc.activeElement; fire(b, 'keydown', { key: 'Enter' }); b.click(); },
      // 'tile_result' is the only phase here that enables the confirm button.
      live: () => !q('[data-act="confirm"]').disabled,
    });
    await new Promise((r) => setTimeout(r, 0));
  } finally {
    unmount?.();
    Object.assign(globalThis, prev);
  }
}

test('F10: Save click survives an update pending across pointerdown/focusout/pointerup/click', () => withPanel(async (p) => {
  p.type('#jmVoteSec', '42');
  p.push('tile_result');
  assert.equal(p.live(), false, 'DOM is not replaced while typing');

  const save = p.q('#jmSaveBasic');
  p.fire(save, 'pointerdown');
  p.focus(save);
  await p.tick();
  assert.equal(p.q('#jmSaveBasic'), save, 'button must not be replaced mid-press');
  p.fire(save, 'pointerup');
  save.click();
  assert.equal(p.server.posts.length, 1);
  assert.equal(p.server.posts[0].body.settings.voteSec, 42);
  await p.tick();
  assert.equal(p.live(), true);
}));

for (const key of ['Enter', ' ']) {
  const name = key === ' ' ? 'Space' : key;
  for (const when of ['before', 'after']) {
    test(`F10 (keyboard): update arriving ${when} Tab-to-Save, then ${name} saves the edited value`, () => withPanel(async (p) => {
      p.type('#jmVoteSec', '55');
      if (when === 'before') p.push('tile_result');
      p.focus(p.q('#jmSaveBasic'));
      if (when === 'after') p.push('tile_result');
      await p.tick();
      assert.equal(p.live(), true, 'update renders once focus leaves the input');
      assert.equal(p.q('#jmVoteSec').value, '55');
      assert.equal(p.doc.activeElement, p.q('#jmSaveBasic'), 'focus follows the re-rendered Save button');

      if (key === 'Enter') p.enter();
      else {
        const button = p.doc.activeElement;
        p.fire(button, 'keydown', { key });
        p.push('vote_pick'); // mid-press update must not swallow the activation
        await p.tick();
        assert.equal(p.q('#jmSaveBasic'), button);
        p.fire(button, 'keyup', { key });
        button.click();
      }
      assert.equal(p.server.posts.length, 1);
      assert.equal(p.server.posts[0].body.settings.voteSec, 55);
      await p.tick();
      assert.equal(p.live(), key === 'Enter');
    }));
  }
}

test('F10: Add/Remove Player render at once and keep an unsaved vote duration', () => withPanel(async (p) => {
  const before = p.server.settings.players.length;
  p.type('#jmVoteSec', '48');
  p.push('tile_result');
  p.focus(p.q('#jmAddPlayer'));
  p.enter();
  await p.tick();
  assert.equal(p.el.querySelectorAll('[data-pname]').length, before + 1, 'added player is visible');
  assert.equal(p.q('#jmVoteSec').value, '48');
  assert.equal(p.live(), true);
  assert.notEqual(p.server.posts[0].body.settings.voteSec, 48, 'Add Player does not save the draft');

  p.q('#jmRemPlayer').click();
  await p.tick();
  assert.equal(p.el.querySelectorAll('[data-pname]').length, before);
  assert.equal(p.q('#jmVoteSec').value, '48');

  p.q('#jmSaveBasic').click();
  assert.equal(p.server.posts.at(-1).body.settings.voteSec, 48);
}));

test('F10: player list changed while typing is not overwritten by a stale Save', () => withPanel(async (p) => {
  p.type('[data-pname="0"]', '새이름');
  p.server.settings.players.push({ id: 'p9', name: '원격', color: '#000000' });
  p.push('tile_result');
  p.q('#jmSaveBasic').click(); // focus never leaves the input (touch browsers)
  const sent = p.server.posts[0].body.settings.players;
  assert.equal(sent[0].name, '새이름');
  assert.equal(sent.at(-1).id, 'p9');
}));

test('F10: an unsaved draft with nothing focused does not freeze live updates', () => withPanel(async (p) => {
  p.type('#jmVoteSec', '33');
  p.q('#jmDonEn').checked = true;
  p.fire(p.q('#jmDonEn'), 'change');
  p.blur();
  p.push('tile_result');
  assert.equal(p.live(), true);
  assert.equal(p.q('#jmVoteSec').value, '33');
  assert.equal(p.q('#jmDonEn').checked, true);
}));

test('F10: failed Save, invalid JSON and failed Import keep every draft', () => withPanel(async (p) => {
  p.type('#jmVoteSec', '44');
  p.type('#jmDonCap', '9');
  p.type('#jmJsonBox', '{ nope');
  p.blur();

  p.q('#jmImportJson').click();
  assert.equal(p.server.posts.length, 0);
  p.server.fail = true;
  p.q('#jmSaveDon').click();
  await p.tick();
  p.push('tile_result');
  assert.equal(p.q('#jmVoteSec').value, '44');
  assert.equal(p.q('#jmDonCap').value, '9');
  assert.equal(p.q('#jmJsonBox').value, '{ nope');

  p.type('#jmJsonBox', '{}');
  p.q('#jmImportJson').click();
  p.q('#jmSaveBasic').click();
  await p.tick();
  p.blur();
  p.push('vote_pick');
  assert.equal(p.q('#jmVoteSec').value, '44');
  assert.equal(p.q('#jmDonCap').value, '9');
  assert.equal(p.q('#jmJsonBox').value, '{}');
  assert.equal(p.server.alerts.length, 4);
}));

test("F10: a successful Save drops only its own section's drafts", () => withPanel(async (p) => {
  p.type('#jmVoteSec', '44');
  p.type('#jmDonCap', '9');
  p.blur();
  p.q('#jmSaveDon').click();
  await p.tick();
  p.server.settings.donationEffects.maxPerGame = 12;
  p.server.settings.voteSec = 99;
  p.push('tile_result');
  assert.equal(p.q('#jmDonCap').value, '12', 'saved field follows the server again');
  assert.equal(p.q('#jmVoteSec').value, '44', 'other section keeps its draft');
}));

test('F10: a field edited again while its Save is in flight stays a draft', () => withPanel(async (p) => {
  p.type('#jmVoteSec', '44');
  p.q('#jmSaveBasic').click();
  p.type('#jmVoteSec', '45');
  await p.tick();
  assert.equal(p.q('#jmVoteSec').value, '45');
}));

test('F10: disabled button never leaves a pending update stuck', () => withPanel(async (p) => {
  p.type('#jmVoteSec', '21');
  const confirm = p.q('[data-act="confirm"]');
  assert.equal(confirm.disabled, true);
  p.push('tile_result');
  p.focus(confirm);
  await p.tick();
  assert.equal(p.live(), true);
}));

// ---------- F12: poker.panel.js submitted clears on session change / reset ----------
test('F12: poker.panel.js clears submitted dedup map on session change without idle frame', async () => {
  const { doc, FakeEl } = createFakeDom();
  const prevDoc = globalThis.document;
  const prevEs = globalThis.EventSource;
  const prevFetch = globalThis.fetch;
  const sources = [];
  const posts = [];
  const makePokerPayload = (view) => ({
    ok: true,
    poker: {
      view,
      settings: { betting: 'fixed', maxRaises: 4, stack: 200, sb: 1, bb: 2, voteSec: 20, fallback: 'passive', endMode: 'hands', hands: 10, reward: 'none', rewardText: '', rewardSound: '', felt: 'classic', sound: { on: false, volume: 0 }, notices: false, teamPage: false, friendTest: false, showQr: false },
      presets: { 기본: {} },
      defaultName: '기본',
      activeName: '기본',
      publicUrl: '',
      sounds: [],
    },
  });
  const baseView = {
    phase: 'hand',
    handNo: 1,
    actionNo: 1,
    hands: 10,
    street: 'preflop',
    hasHand: true,
    button: 'stan',
    me: ['As', 'Ks'],
    board: [],
    pot: 3,
    stacks: { team: 199, stan: 198 },
    bets: { team: 1, stan: 2 },
    rebuys: { team: 0, stan: 0 },
    toAct: 'stan',
    legal: { actions: ['fold', 'call'], callAmount: 1, raiseTo: {} },
    teamLink: 'https://t.test/s1/',
    fairness: { handNo: 1, commit: '1'.repeat(64), short: '1'.repeat(12), outcome: null, reveal: null },
    fairnessLog: [],
    session: { over: false, reason: null, winner: null },
  };
  globalThis.document = doc;
  globalThis.EventSource = makeFakeEventSourceClass(sources);
  globalThis.fetch = async () => ({ ok: true, json: async () => makePokerPayload(baseView) });
  try {
    const el = new FakeEl('div');
    doc.body.append(el);
    const unmount = mountPokerPanel(el, {
      esc: (s) => String(s ?? ''),
      post: async (path, body) => { posts.push({ path, body }); return { ok: true }; },
      toast: () => {},
      copy: () => {},
    });
    await new Promise((r) => setTimeout(r, 0));

    // First click on actionNo 1 goes through
    el.querySelector('button[data-act="call"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(posts.length, 1);

    // Duplicate click on same session / same actionNo is deduped
    el.querySelector('button[data-act="call"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(posts.length, 1);

    // Changing teamLink mid-hand (same commit/handNo/actionNo) must NOT clear submitted
    sources[0].emitEvent('state', {
      ...baseView,
      teamLink: 'https://t.test/renamed-url/',
    });
    el.querySelector('button[data-act="call"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(posts.length, 1, 'teamLink change mid-hand must not clear submitted dedup guard');

    // New session arrives directly (missed idle frame!) with new commit and reused actionNo 1
    sources[0].emitEvent('state', {
      ...baseView,
      teamLink: 'https://t.test/s2/',
      fairness: { handNo: 1, commit: '2'.repeat(64), short: '2'.repeat(12), outcome: null, reveal: null },
    });
    el.querySelector('button[data-act="call"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(posts.length, 2, 'must allow actionNo 1 in new session');

    // Session restart where actionNo drops below previous (even without commit/teamLink)
    sources[0].emitEvent('state', {
      ...baseView,
      teamLink: null,
      fairness: null,
      actionNo: 0,
    });
    el.querySelector('button[data-act="call"]').click();
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(posts.length, 3, 'must clear submitted when actionNo decreases');

    unmount();
  } finally {
    globalThis.document = prevDoc;
    globalThis.EventSource = prevEs;
    globalThis.fetch = prevFetch;
  }
});

// ---------- F17: chance card goto: 7 after double clears pendingBonusRoll ----------
test('F17: chance card goto: 7 (휴게소) after rolling a double clears pendingBonusRoll', () => {
  // Find a chance tile index on DEFAULT_BOARD
  const chanceIdx = DEFAULT_BOARD.tiles.findIndex((t) => t.type === 'chance');
  assert.ok(chanceIdx >= 2, 'DEFAULT_BOARD should have a chance tile');
  const rngVals = [0.01, 0.01]; // double 1+1 = 2
  const eng = new JurumarbleEngine({ rng: () => (rngVals.length ? rngVals.shift() : 0.1) });
  eng.startGame({
    players: [
      { id: 'p1', name: 'Host', color: '#ff0000' },
      { id: 'p2', name: 'Guest', color: '#00ff00' },
    ],
    board: DEFAULT_BOARD,
    deck: [{ id: 'c13', text: '휴게소로 이동해요.', effect: { kind: 'goto', index: 7 } }],
    mode: 'mixed',
  });
  // Place player 0 two tiles before chance tile so double 1+1 lands on chance
  eng.state.players[0].pos = chanceIdx - 2;
  const roll = eng.rollDice();
  assert.equal(roll.double, true);
  assert.equal(eng.state.players[0].pos, 7);
  assert.equal(eng.state.players[0].skipTurns, 1);
  assert.equal(eng.state.pendingBonusRoll, false, 'goto: 7 must clear pendingBonusRoll');

  eng.confirmTile();
  assert.equal(eng.state.turnIndex, 1, 'turn must advance to next player after goto: 7');
  assert.equal(eng.state.players[0].skipTurns, 1, 'player 0 must still skip their next real turn');
});

// ---------- Q1a: player ids stay unique on non-sequential lists ----------
const player = (id, name = id) => ({ id, name, color: '#112233' });
for (const ids of [['p1', 'p4', 'p9'], ['p1', 'p3'], ['p2', 'p3']]) {
  test(`Q1a: Add Player sends a unique pN id for ${ids.join(',')}`, () => withPanel(async (p) => {
    p.server.settings.players = ids.map((id) => player(id));
    p.push('tile_result');
    p.q('#jmAddPlayer').click();
    await p.tick();
    const sent = p.server.posts[0].body.settings.players.map((x) => x.id);
    assert.deepEqual(sent.slice(0, ids.length), ids, 'existing ids are unchanged');
    assert.equal(sent.length, ids.length + 1);
    assert.equal(new Set(sent).size, sent.length, `duplicate id in ${sent}`);
    assert.match(sent.at(-1), /^p\d+$/);
  }));
}

test('Q1a: cleanSettings reassigns duplicate ids and keeps the first owner', () => {
  const clean = (players) => cleanSettings({ players }).players;
  const out = clean([player('p1', 'a'), player('p4', 'b'), player('p4', 'c'), player('p1', 'd')]);
  assert.deepEqual(out.map((x) => x.name), ['a', 'b', 'c', 'd']);
  assert.deepEqual(out.map((x) => x.id), ['p1', 'p4', 'p3', 'p2']);
  assert.deepEqual(cleanSettings({ players: out }).players, out, 'stable on a second pass');
});

test('Q1a: a filled-in or padded id never takes an explicit one', () => {
  const ids = (players) => cleanSettings({ players }).players.map((x) => x.id);
  assert.deepEqual(ids([player(''), player('p1')]), ['p2', 'p1']);
  assert.deepEqual(ids([player('p2')]), ['p2', 'p1']);
  assert.deepEqual(ids([player('p1'), player('p4'), player('p9')]), ['p1', 'p4', 'p9']);
  const long = ids([player('x'.repeat(16) + 'a'), player('x'.repeat(16) + 'b')]);
  assert.equal(new Set(long).size, 2, 'ids equal after truncation are split');
});
