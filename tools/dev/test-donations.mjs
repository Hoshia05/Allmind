#!/usr/bin/env node
// 채팅 후원 / 영상 후원 ON/OFF (POST /api/remote/donation-active) against the mock 리모컨 dock.
//   node --test tools/dev/test-donations.mjs     (also runs as a plain script)
// Starts and stops the mock itself (tools/dev/up.sh / down.sh), once per scenario. Mock only: the real Chzzk
// GET answer is unverified, so the GET variants (array / object / 404 / unknown shape) are all covered here.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseDonationSettings } from '../../src/remote.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function request(method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port: 8080, method, path: p, headers: { ...(data ? { 'content-type': 'application/json', 'content-length': data.length } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch {} resolve({ status: res.statusCode, json, text }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}
const toggle = (type, active, headers) => request('POST', '/api/remote/donation-active', { body: { type, active }, headers });

// First `state` event from the dashboard stream that satisfies pred (the snapshot arrives on connect and on every change).
function waitState(pred, ms = 8000) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const t = setTimeout(() => { req.destroy(); reject(new Error('no matching state event')); }, ms);
    const req = http.get({ host: '127.0.0.1', port: 8080, path: '/api/events' }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const blk = buf.slice(0, i); buf = buf.slice(i + 2);
          if (!/^event: state$/m.test(blk)) continue;
          const raw = (/^data: (.*)$/m.exec(blk) || [])[1];
          let d; try { d = JSON.parse(raw); } catch { continue; }
          if (pred(d)) { clearTimeout(t); req.destroy(); resolve(d); return; }
        }
      });
    });
    req.on('error', () => {});
  });
}
const remoteState = async (pred) => (await waitState((s) => s.remote?.connected !== undefined && pred(s.remote))).remote;
const mockLog = () => { try { return fs.readFileSync(path.join(ROOT, '.dev/mock.log'), 'utf8'); } catch { return ''; } };
const serverLog = () => { try { return fs.readFileSync(path.join(ROOT, '.dev/server.log'), 'utf8'); } catch { return ''; } };

async function up(...env) {
  assert.equal(spawnSync('sh', ['tools/dev/up.sh', ...env], { cwd: ROOT, stdio: 'ignore' }).status, 0, 'up.sh failed');
  for (let i = 0; i < 40; i++) { try { if ((await request('GET', '/api/ping')).status === 200) return; } catch {} await sleep(250); }
  throw new Error('server did not start');
}
const down = () => spawnSync('sh', ['tools/dev/down.sh'], { cwd: ROOT, stdio: 'ignore' });

describe('parseDonationSettings', () => {
  it('reads an array, flat keys, short keys and a nested activeSettings', () => {
    assert.deepEqual(parseDonationSettings([{ donationType: 'CHAT', active: false }, { donationType: 'VIDEO', active: true }]), { chat: false, video: true });
    assert.deepEqual(parseDonationSettings({ chatDonationActive: true, videoDonationActive: false }), { chat: true, video: false });
    assert.deepEqual(parseDonationSettings({ chat: false, video: false }), { chat: false, video: false });
    assert.deepEqual(parseDonationSettings({ CHAT: true, VIDEO: false }), { chat: true, video: false });
    assert.deepEqual(parseDonationSettings({ activeSettings: [{ donationType: 'VIDEO', active: false }] }), { chat: null, video: false });
  });
  it('returns null for shapes it does not know', () => {
    for (const x of [null, undefined, 5, 'x', {}, { hello: 'world' }, [], [{ foo: 1 }], [{ donationType: 'CHAT', active: 'yes' }]]) assert.equal(parseDonationSettings(x), null, JSON.stringify(x));
  });
});

describe('donation toggles (GET answers with an array)', () => {
  before(() => up());
  after(down);

  it('reads the initial state from the 리모컨 dock', async () => {
    const r = await remoteState((x) => x.connected && x.donations?.chat === true && x.donations?.video === true);
    assert.deepEqual(r.donations, { chat: true, video: true, error: null });
  });

  it('turns 채팅 후원 OFF and ON through PUT, and pushes the change over SSE', async () => {
    const seen = remoteState((x) => x.donations?.chat === false);
    const r = await toggle('CHAT', false);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.donations.chat, false);
    assert.equal(r.json.donations.video, true);
    assert.equal((await seen).donations.chat, false);
    assert.match(mockLog(), /PUT \/manage\/v1\/channels\/0e0fbee493aba6660d50a0ca215ebe10\/donations\/active-setting \{"donationType":"CHAT","active":false\}/);
    const on = await toggle('CHAT', true);
    assert.equal(on.json.donations.chat, true);
  });

  it('turns 영상 후원 OFF and ON without touching 채팅 후원', async () => {
    const off = await toggle('VIDEO', false);
    assert.equal(off.status, 200, off.text);
    assert.deepEqual({ chat: off.json.donations.chat, video: off.json.donations.video }, { chat: true, video: false });
    assert.match(mockLog(), /\{"donationType":"VIDEO","active":false\}/);
    const on = await toggle('VIDEO', true);
    assert.equal(on.json.donations.video, true);
  });

  it('refuses a bad type or a non-boolean active with 400 and sends nothing to Chzzk', async () => {
    const before = (mockLog().match(/active-setting/g) || []).length;
    for (const body of [{ type: 'MISSION', active: true }, { type: 'chat', active: true }, { type: 'CHAT', active: 'true' }, { type: 'CHAT' }, { active: true }, {}]) {
      const r = await request('POST', '/api/remote/donation-active', { body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.ok, false);
    }
    assert.equal((mockLog().match(/active-setting/g) || []).length, before);
  });

  it('refuses a request from another web page (Origin check)', async () => {
    const r = await toggle('CHAT', false, { origin: 'http://evil.example' });
    assert.equal(r.status, 403);
    assert.equal((await toggle('CHAT', true)).json.donations.chat, true);
  });
});

describe('donation toggles (GET answers with an object)', () => {
  before(() => up('MOCK_DONATION_GET=object'));
  after(down);
  it('parses chatDonationActive / videoDonationActive', async () => {
    const r = await remoteState((x) => x.connected && x.donations?.chat === true && x.donations?.video === true);
    assert.equal(r.donations.error, null);
  });
});

for (const variant of ['404', 'weird']) {
  describe(`donation toggles (GET fails: ${variant})`, () => {
    before(() => up(`MOCK_DONATION_GET=${variant}`));
    after(down);

    it('keeps the state unknown, logs once, and does not break the dock', async () => {
      const r = await remoteState((x) => x.connected);
      assert.equal(r.donations.chat, null);
      assert.equal(r.donations.video, null);
      await sleep(5000); // several 2 s dock polls: GET must not be repeated
      assert.equal((serverLog().match(/\[remote\] donation setting/g) || []).length, 1, 'logs the failed GET exactly once');
      assert.equal((mockLog().match(/GET \/manage\/v1\/channels\/[0-9a-f]+\/donations\/active-setting/g) || []).length, 1, 'GET only on connect');
    });

    it('PUT still works and the state follows the PUT', async () => {
      const r = await toggle('VIDEO', false);
      assert.equal(r.status, 200, r.text);
      assert.deepEqual({ chat: r.json.donations.chat, video: r.json.donations.video }, { chat: null, video: false });
      const st = await remoteState((x) => x.donations?.video === false);
      assert.equal(st.donations.chat, null);
      assert.match(mockLog(), /\{"donationType":"VIDEO","active":false\}/);
    });
  });
}

describe('donation toggles without a 리모컨 dock', () => {
  before(() => up('MOCK_NO_REMOTE=1'));
  after(down);
  it('answers 400 with a Korean reason and shows it in the status', async () => {
    const r = await toggle('CHAT', false);
    assert.equal(r.status, 400);
    assert.match(r.json.error, /리모컨/);
    const st = await waitState((s) => s.remote);
    assert.equal(st.remote.connected, false);
    assert.equal(st.remote.donations.chat, null);
  });
});

describe('donation toggles while the 리모컨 dock is logged out', () => {
  before(() => up('MOCK_REMOTE_LOGIN=1'));
  after(down);
  it('answers 400 asking for the Naver login and keeps the state unknown', async () => {
    await remoteState((x) => x.connected);
    const r = await toggle('VIDEO', false);
    assert.equal(r.status, 400);
    assert.match(r.json.error, /로그인/);
    const st = await remoteState((x) => x.connected);
    assert.equal(st.donations.video, null);
    assert.match(st.donations.error || '', /로그인/);
  });
});

// ---- review fixes: ordering of GET vs PUT, and state belongs to one dock connection ----
const ctl = (qs) => new Promise((resolve, reject) => http.get(`http://127.0.0.1:9222/mock/remote?${qs}`, (r) => { r.resume(); r.on('end', resolve); }).on('error', reject));
const mockCount = (re) => (mockLog().match(re) || []).length;
// every `state` snapshot's donations for `ms`, in order
function collectDonations(ms) {
  const seen = [];
  return new Promise((resolve) => {
    let buf = '';
    const req = http.get({ host: '127.0.0.1', port: 8080, path: '/api/events' }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (c) => {
        buf += c;
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const blk = buf.slice(0, i); buf = buf.slice(i + 2);
          if (!/^event: state$/m.test(blk)) continue;
          try { const d = JSON.parse((/^data: (.*)$/m.exec(blk) || [])[1]).remote?.donations; if (d) seen.push({ ...d }); } catch {}
        }
      });
    });
    req.on('error', () => {});
    setTimeout(() => { req.destroy(); resolve(seen); }, ms);
  });
}

describe('a late GET never overwrites a PUT', () => {
  before(() => up());
  after(down);
  it('keeps the PUT value when the GET answer (taken before the PUT) arrives afterwards', async () => {
    await remoteState((x) => x.connected && x.donations?.chat === true);
    await ctl('getDelay=3000&drop=1'); // next dock connection: its GET answers 3 s late
    const gets = mockCount(/GET \/manage\/v1\/channels\/[0-9a-f]+\/donations\/active-setting/g);
    for (let i = 0; i < 60 && mockCount(/GET \/manage\/v1\/channels\/[0-9a-f]+\/donations\/active-setting/g) === gets; i++) await sleep(250);
    const seen = collectDonations(5000);
    await sleep(200);
    const r = await toggle('CHAT', false); // the mock's GET answer already holds chat:true
    assert.equal(r.status, 200, r.text);
    const states = await seen;
    const afterPut = states.slice(states.findIndex((d) => d.chat === false));
    assert.ok(afterPut.length > 0 && afterPut.every((d) => d.chat === false), `reverted: ${JSON.stringify(states)}`);
    assert.equal((await remoteState((x) => x.connected)).donations.chat, false);
    await ctl('getDelay=0');
  });
});

describe('donation state belongs to one dock connection', () => {
  before(() => up());
  after(down);
  it('clears the old channel\'s values when the dock reconnects to another channel and GET fails', async () => {
    await remoteState((x) => x.connected && x.donations?.chat === true && x.donations?.video === true);
    assert.equal((await toggle('CHAT', false)).status, 200);
    assert.equal((await toggle('VIDEO', false)).status, 200);
    await ctl('channel=11111111111111111111111111111111&get=404');
    const r = await remoteState((x) => x.connected && x.donations?.chat === null && x.donations?.video === null);
    assert.deepEqual(r.donations, { chat: null, video: null, error: null });
  });
  it('keeps nothing of the old channel when the new channel\'s GET answers only partly', async () => {
    assert.equal((await toggle('VIDEO', false)).status, 200);
    await ctl('channel=22222222222222222222222222222222&get=partial');
    const r = await remoteState((x) => x.connected && x.donations?.chat === true);
    assert.deepEqual(r.donations, { chat: true, video: null, error: null });
    assert.match(mockLog(), /PUT \/manage\/v1\/channels\/11111111111111111111111111111111\//);
  });
  it('clears the state while the dock is gone', async () => {
    await toggle('CHAT', false);
    await ctl('drop=1&get=404');
    const r = await remoteState((x) => !x.connected);
    assert.deepEqual({ chat: r.donations.chat, video: r.donations.video }, { chat: null, video: null });
  });
});
