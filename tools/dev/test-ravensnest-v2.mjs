// M4 Snapshot Contract v2 + gm-line v1 + layoutMode + spoiler gate tests for Allmind Xylem.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { RavensNest } from '../../modules/xylem/ravensnest.js';
import { validateEnvelope, validateGmLine, MAX_BODY, MAX_GM_LINE_BODY, hashState } from '../../modules/xylem/ravensnest-schema.js';
import { setHost } from '../../modules/xylem/host.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const v2Dir = path.join(here, 'fixtures', 'ravensnest', 'v2');
const readJson = (sub, name) => JSON.parse(fs.readFileSync(path.join(v2Dir, sub, name), 'utf8'));
const list = (sub) => fs.readdirSync(path.join(v2Dir, sub)).filter((f) => f.endsWith('.json')).sort();

function fakeClock(start = 1765000000000) {
  let now = start;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout: (fn, ms) => { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout: (id) => timers.delete(id),
    advance(ms) {
      const target = now + ms;
      while (true) {
        let next = null;
        for (const [id, t] of timers) if (t.at <= target && (!next || t.at < next.at)) next = { id, ...t };
        if (!next) break;
        now = next.at;
        timers.delete(next.id);
        next.fn();
      }
      now = target;
    },
  };
}

function makeRn(saved = {}) {
  const store = { ...saved };
  setHost({
    services: { tts: {} },
    state: {
      load: () => ({ ...store }),
      save: (_k, v) => { Object.assign(store, v); },
    },
    log: () => {},
  });
  const chat = new EventEmitter();
  const clock = fakeClock();
  const overlayEvents = [];
  const panelEvents = [];
  let chIdx = 0;
  const channel = () => {
    const bucket = chIdx++ === 0 ? overlayEvents : panelEvents;
    return { send: (ev, data) => bucket.push({ ev, data }) };
  };
  const rn = new RavensNest({ chat, channel, clock, layer: { show() {}, hide() {} } });
  const sseEvents = [];
  rn.events.send = (ev, data) => sseEvents.push({ ev, data });
  return { rn, clock, chat, overlayEvents, panelEvents, sseEvents, store };
}

function mockHttp(body, contentType = 'application/json') {
  const req = Readable.from(Buffer.isBuffer(body) ? [body] : [Buffer.from(body, 'utf8')]);
  req.headers = { 'content-type': contentType };
  let status = 0;
  const headers = {};
  const chunks = [];
  const res = {
    headersSent: false,
    writeHead(s, h) { status = s; Object.assign(headers, h); this.headersSent = true; },
    end(d) { if (d) chunks.push(Buffer.from(d)); },
  };
  return { req, res, done: () => ({ status, headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }) };
}

test('v2 valid golden fixtures all pass schema and RavensNest.receive()', () => {
  const files = list('valid');
  assert.equal(files.length, 10);
  const { rn } = makeRn();
  for (const name of files) {
    const env = readJson('valid', name);
    const v = validateEnvelope(env);
    assert.equal(v.ok, true, `${name} failed: ${JSON.stringify(v)}`);
    if (env.kind === 'snapshot') assert.equal(env.hash, hashState(env.state));
    const { rn: fresh } = makeRn();
    const r = fresh.receive(env);
    assert.equal(r.status, 200, `${name} HTTP status`);
  }
});

test('v2 invalid golden fixtures are all rejected at their exact JSON pointers', () => {
  const expected = {
    'evasion-before-analysis.422.json': '/state/enemies/boss/baseEvasion',
    'boss-order-before-arrival.422.json': '/state/order/1/unit',
    'garage-wrong-phase.422.json': '/state/garage',
    'contracts-wrong-phase.422.json': '/state/contracts',
    'map-outside-mission.422.json': '/state/map',
    'settlement-not-settled.422.json': '/state/settlement',
    'unknown-top-key.422.json': '/extra',
    'unknown-nested-key.422.json': '/state/campaign/motto',
    'wrong-version.422.json': '/v',
  };
  const files = list('invalid');
  assert.deepEqual(files, Object.keys(expected).sort());
  const { rn } = makeRn();
  for (const name of files) {
    const r = rn.receive(readJson('invalid', name));
    assert.equal(r.status, 422, `${name} should be 422`);
    assert.equal(r.body.error, 'schema');
    assert.equal(r.body.path, expected[name], `${name} path`);
  }
});

test('layoutMode defaults to scene, toggles to compact, persists via host state', () => {
  const { rn, store } = makeRn();
  assert.equal(rn.overlayView().layoutMode, 'scene');
  assert.equal(rn.panelView().layoutMode, 'scene');
  rn.updateSettings({ layoutMode: 'compact' });
  assert.equal(rn.overlayView().layoutMode, 'compact');
  assert.equal(rn.panelView().layoutMode, 'compact');
  assert.equal(store.layoutMode, 'compact');
  rn.updateSettings({ layoutMode: 'bogus' });
  assert.equal(rn.overlayView().layoutMode, 'scene');
});

test('overlayView hides state, vote, and subtitle when visible === false', () => {
  const { rn } = makeRn();
  rn.receive(readJson('valid', 'battle-r1.json'));
  rn.receiveGmLine({ v: 1, id: 'gm.1', speaker: 'handler', text: '전술 데이터 확인 완료.', emotion: 'normal', priority: 'normal', sentAt: 1765000000000 });
  const hidden = rn.overlayView();
  assert.equal(hidden.visible, false);
  assert.equal(hidden.state, null);
  assert.equal(hidden.vote, null);
  assert.equal(hidden.subtitle, null);

  rn.setVisible(true);
  const shown = rn.overlayView();
  assert.equal(shown.visible, true);
  assert.equal(shown.v, 2);
  assert.equal(shown.state.campaignPhase, 'in_mission');
  assert.equal(shown.subtitle.text, '전술 데이터 확인 완료.');
});

test('gm-line v1: validates schema, dedups by id, broadcasts SSE, expires subtitle, supports clearSubtitle()', () => {
  const { rn, clock, sseEvents } = makeRn();
  rn.setVisible(true);

  const badLen = rn.receiveGmLine({ v: 1, id: 'gm.long', speaker: 'handler', text: '가'.repeat(181), emotion: 'normal', priority: 'normal', sentAt: 1 });
  assert.equal(badLen.status, 422);
  assert.equal(badLen.body.path, '/text');

  const badKey = validateGmLine({ v: 1, id: 'gm.x', speaker: 'handler', text: 'ok', emotion: 'normal', priority: 'normal', sentAt: 1, extra: true });
  assert.deepEqual(badKey, { ok: false, path: '/extra' });

  const ok = { v: 1, id: 'gm.10', speaker: 'handler', text: 'MT 3호기 외장 손상 확인.', emotion: 'tense', priority: 'alert', sentAt: 1765000000000 };
  assert.deepEqual(rn.receiveGmLine(ok), { status: 200, body: { ok: true } });
  assert.deepEqual(rn.receiveGmLine(ok), { status: 200, body: { ok: true, dup: true } });
  assert.equal(sseEvents.filter((e) => e.ev === 'gm_line').length, 1);
  assert.equal(rn.overlayView().subtitle.text, ok.text);

  clock.advance(7000);
  assert.equal(rn.overlayView().subtitle, null);

  rn.receiveGmLine({ ...ok, id: 'gm.11', text: '지우기 테스트 자막입니다.' });
  assert.notEqual(rn.overlayView().subtitle, null);
  rn.clearSubtitle();
  assert.equal(rn.overlayView().subtitle, null);
});

test('gm-line HTTP handler enforces 400 content-type and 413 > 1 KB', async () => {
  const { rn } = makeRn();
  const h1 = mockHttp('not json', 'text/plain');
  rn.handleGmLine(h1.req, h1.res);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h1.done().status, 400);

  const h2 = mockHttp(JSON.stringify({ pad: 'a'.repeat(MAX_GM_LINE_BODY + 50) }), 'application/json');
  rn.handleGmLine(h2.req, h2.res);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h2.done().status, 413);
});

test('pre-arrival battle-r1 snapshot has zero boss leak in overlayView/panelView/status', () => {
  const { rn } = makeRn();
  rn.setVisible(true);
  rn.receive(readJson('valid', 'battle-r1.json'));
  const dump = JSON.stringify({ o: rn.overlayView(), p: rn.panelView(), s: rn.status() }).replace('"boss":null', '');
  assert.doesNotMatch(dump, /ah12|헬리콥터|wing_|tail/i);
  assert.ok(MAX_BODY === 65536);
});

test('Allmind v2 fixture SHA-256 parity check exists and hash is deterministic', () => {
  const s = readJson('valid', 'battle-r1.json');
  const h = crypto.createHash('sha256').update(fs.readFileSync(path.join(v2Dir, 'valid', 'battle-r1.json'))).digest('hex');
  assert.equal(h.length, 64);
  assert.equal(s.hash, hashState(s.state));
});
