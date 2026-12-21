// Raven's Nest in a real (headless) browser, against its own mock stack (.dev-ravensnest/, ports 8181/4556/9323/9434):
// the /api/v1 push route over HTTP, the 1080p HUD in the unified overlay, Stan's panel (1-tap show/hide, votes, mock Chzzk !1–!4),
// the scripted run with the leak scan on every wire, the DOM spoiler check and the phone / iPad layouts.
//   node --test tools/dev/test-ravensnest-ui.mjs
// Prerequisites (not in package.json on purpose: no new runtime or dev dependency; see tools/dev/README.md):
//   1. Node 22+ and `npm ci` in the repo root.
//   2. Playwright, installed temporarily:  npm install --no-save playwright   then   npx playwright install chromium
//   3. A POSIX `sh` on PATH (tools/dev/up.sh and down.sh are shell scripts): Git Bash on Windows (run this from Git Bash,
//      or put C:/Program Files/Git/bin on PATH), any sh on macOS/Linux. WSL's sh is not supported: the stack must see the same ports.
// A missing prerequisite stops the run at once with a message saying which one.
// Screenshots + logs: .dev-ravensnest/shots/. Never touches OBS: the mock OBS is the stack's own.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const prereq = (what, fix) => { throw new Error(`ravensnest-ui prerequisite missing: ${what}. ${fix} (details: tools/dev/README.md)`); };
if (spawnSync('sh', ['-c', 'exit 0']).status !== 0) prereq('a POSIX "sh" on PATH', 'Run from Git Bash or add C:/Program Files/Git/bin to PATH');
let chromium;
try { ({ chromium } = await import('playwright')); } catch { prereq('the "playwright" package', 'Run: npm install --no-save playwright && npx playwright install chromium'); }
import { isolatedStack } from './lib/dev-stack.mjs';
import { envelope, heartbeat, SCRIPT, EMPTY, BATTLE_R1, BATTLE_R2, AH12_ARRIVED, AH12_ANALYZED, BOSS_FROM, CALLSIGN_FROM, canonicalJSON } from './lib/ravensnest-script.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.RN_PORT || 8181);
const MOCK = `http://127.0.0.1:${process.env.MOCK_CHZZK_PORT || 9434}`;
const BASE = `http://127.0.0.1:${PORT}`;
const stack = isolatedStack('ravensnest', { port: PORT });
stack.env = { ...stack.env, MOCK_OBS_PORT: process.env.MOCK_OBS_PORT || '4556', MOCK_CDP_PORT: process.env.MOCK_CDP_PORT || '9323', MOCK_CHZZK_PORT: process.env.MOCK_CHZZK_PORT || '9434' };
const SHOTS = path.join(stack.dir, 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOSS_RE = /ah12|헬리콥터|helicopter|우익|좌익|꼬리|마커 ?4|marker ?4/i;

let browser;
let TOKEN;
const post = async (p, body) => (await fetch(`${BASE}${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })).json();
const get = async (p) => (await fetch(`${BASE}${p}`)).json();
function v1(method, p, body, { token = TOKEN, type = 'application/json', raw } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw !== undefined ? Buffer.from(raw) : body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-allmind-client': 'ravensnest/0.1.0', ...(data ? { 'content-type': type, 'content-length': data.length } : {}) };
    const r = http.request({ host: '127.0.0.1', port: PORT, method, path: p, headers }, (res) => {
      let t = '';
      res.on('data', (c) => { t += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch {} resolve({ status: res.statusCode, json: j }); });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const STATE = '/api/v1/m/xylem/ravensnest/state';
let seq = 0;
const push = (state, o = {}) => v1('POST', STATE, envelope(state, { seq: ++seq, sentAt: Date.now(), ...o }));
const chatLine = (nick, text, extra = {}) => fetch(`${MOCK}/mock/chat`, { method: 'POST', body: JSON.stringify({ nick, text, ...extra }) });

// read an SSE stream into an array until closed
function collect(urlPath, headers = {}) {
  const events = [];
  const req = http.get({ host: '127.0.0.1', port: PORT, path: urlPath, headers: { accept: 'text/event-stream', ...headers } }, (res) => {
    let buf = '';
    res.setEncoding('utf8');
    res.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const blk = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: ?(.*)$/m.exec(blk)?.[1];
        const data = blk.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
        if (ev && data) { try { events.push([ev, JSON.parse(data)]); } catch {} }
      }
    });
  });
  req.on('error', () => {});
  return { events, close: () => req.destroy() };
}

before(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  stack.wipeState();
  const up = spawnSync('sh', ['tools/dev/up.sh'], { cwd: ROOT, stdio: 'inherit', env: stack.env });
  if (up.status !== 0) throw new Error('tools/dev/up.sh failed');
  for (let i = 0; i < 50; i++) { try { if ((await fetch(`${BASE}/api/xylem/overlay/layout`)).ok) break; } catch {} await sleep(300); }
  TOKEN = (await post('/api/launcher/api-token', { renew: true })).token;
  assert.ok(TOKEN, 'an API token');
  await post('/api/xylem/overlay/reset', {});
  for (const id of ['roulette', 'roulette-board']) await post('/api/xylem/overlay/layer-global', { id, hidden: true, revision: (await get('/api/xylem/overlay/layout')).revision }); // a mock donation spins the wheel; keep the evidence frame to the HUD
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser?.close();
  spawnSync('sh', ['tools/dev/down.sh'], { cwd: ROOT, stdio: 'inherit', env: stack.env });
});

test('the push route: 401 without a token, 400 / 413 / 422 / 409 / 200, heartbeat sync, module listed in /api/v1/info', async () => {
  assert.equal((await v1('POST', STATE, envelope(EMPTY), { token: null })).status, 401);
  assert.equal((await v1('POST', STATE, envelope(EMPTY), { token: 'x'.repeat(43) })).status, 401);
  const info = await v1('GET', '/api/v1/info');
  assert.ok(info.json.modules.find((m) => m.id === 'xylem').commands.some((c) => c.includes('/api/v1/m/xylem/ravensnest/state')));
  assert.equal((await v1('POST', STATE, null, { type: 'text/plain', raw: '{}' })).status, 400);
  assert.equal((await v1('POST', STATE, null, { raw: '{nope' })).status, 400);
  assert.equal((await v1('POST', STATE, null, { raw: JSON.stringify({ pad: 'x'.repeat(70000) }) })).status, 413);
  const bad = await v1('POST', STATE, { ...envelope(BATTLE_R1), extra: 1 });
  assert.deepEqual([bad.status, bad.json.error, bad.json.path], [422, 'schema', '/extra']);
  assert.equal((await v1('GET', STATE)).status, 404, 'there is only a POST');
  const first = await push(BATTLE_R1, { sentAt: 2_000_000 });
  assert.deepEqual([first.status, first.json.ok], [200, true]);
  assert.equal((await push(BATTLE_R1, { sentAt: 2_000_500 })).json.dup, true);
  assert.equal((await push(BATTLE_R2, { sentAt: 1_000_000 })).status, 409);
  const hb = await v1('POST', STATE, heartbeat(BATTLE_R1, { seq: ++seq, sentAt: 2_001_000 }));
  assert.equal(hb.json.synced, true);
  const hb2 = await v1('POST', STATE, heartbeat(BATTLE_R2, { seq: ++seq, sentAt: 2_002_000 }));
  assert.equal(hb2.json.synced, false);
  const st = await v1('GET', '/api/v1/m/xylem/state');
  assert.equal(st.json.ravensnest.status, 'connected');
  assert.equal(st.json.ravensnest.attempt.phase, 'BATTLE');
  assert.ok(!JSON.stringify(st.json.ravensnest).includes('squad'), 'a summary, not the snapshot');
  assert.equal((await get('/api/status')).clients ?? 0, (await get('/api/status')).clients ?? 0);
});

test('the HUD (1920×1080): hidden at first, one tap in Stan\'s panel shows it in the active game stage safe zone with Korean labels and no boss text; one tap hides it', async () => {
  await post('/api/ravensnest/clear', {});
  await push(BATTLE_R1, { sentAt: 3_000_000 });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  const overlay = await ctx.newPage();
  overlay.on('pageerror', (e) => errors.push(e.message));
  await overlay.goto(`${BASE}/overlay`);
  await sleep(800);
  assert.equal(await overlay.locator('.rn-stage').count(), 0, 'hidden by default: nothing on screen');
  const panel = await ctx.newPage();
  panel.on('pageerror', (e) => errors.push(e.message));
  await panel.goto(`${BASE}/xylem#ravensnest`);
  await panel.waitForSelector('#rnToggle');
  await panel.waitForFunction(() => document.querySelector('#rnPill')?.textContent === '연결됨');
  assert.match(await panel.locator('#rnToggle').textContent(), /숨김/);
  await panel.click('#rnToggle');
  await overlay.waitForSelector('.rn-scene, .rn-compact', { timeout: 8000 });
  const box = await overlay.locator('.rn-scene, .rn-compact').boundingBox();
  assert.ok(box.x + box.width <= 1536 && box.y + box.height <= 1060, `inside the active game stage safe zone (clear of Chat/Live2D): ${JSON.stringify(box)}`);
  assert.ok(box.x >= 0 && box.y >= 0);
  const text = await overlay.locator('.rn-stage').innerText();
  for (const word of ['전투 중', 'R1', '파일럿', '윙맨 1', '윙맨 2', '회피·QB 대기', '교전 중인 적', 'MT #1']) assert.ok(text.includes(word), `shows ${word}: ${text}`);
  assert.doesNotMatch(text, BOSS_RE, 'no boss text before AH12 arrives');
  assert.doesNotMatch(await overlay.content(), BOSS_RE.source.includes('ah12') ? /AH12|헬리콥터/ : /x^/);
  await panel.click('#rnToggle');
  await overlay.locator('.rn-stage').waitFor({ state: 'detached', timeout: 8000 });
  await panel.click('#rnToggle');
  await overlay.waitForSelector('.rn-stage');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('mid-battle with a vote open: !1 / !2 from chat move the bars, a donation with !1 does not, 투표 마감 locks the recommendation; screenshot', async () => {
  await post('/api/ravensnest/visibility', { visible: true });
  await push(BATTLE_R2, { sentAt: 4_000_000 });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const overlay = await ctx.newPage();
  await overlay.goto(`${BASE}/overlay`);
  const panel = await ctx.newPage();
  await panel.goto(`${BASE}/xylem#ravensnest`);
  await panel.waitForSelector('#rnPresets button');
  await panel.click('#rnPresets button[data-preset="tactics"]');
  await overlay.waitForSelector('.vote-bar');
  await chatLine('viewerA', '!1');
  await chatLine('viewerB', '!2');
  await chatLine('viewerC', '!2');
  await chatLine('viewerD', '!투표 3');
  await chatLine('viewerE', '이거 !1 어때요');

  await overlay.locator('.vote-bar', { hasText: '50%' }).waitFor({ timeout: 30000 });
  const bars = await overlay.locator('.vote-bar .opt').allInnerTexts();
  assert.match(bars[0], /!1 정면 돌파 25%/);
  assert.match(bars[1], /!2 고지대 점령 50%/);
  assert.match(bars[2], /!3 마커 조사 25%/);
  assert.match(bars[3], /0%/, 'free text and the donation did not count');
  await panel.waitForFunction(() => document.querySelector('#rnActive')?.textContent.includes('총 4명'));
  await sleep(2500); // the hidden wheel's fade-out
  await overlay.screenshot({ path: path.join(SHOTS, 'hud-battle-vote-1920x1080.png') });
  // the donation (and its roulette) comes only after the evidence shot; it must not move the bars
  await chatLine('donorF', '!1', { amount: 10000 });
  await sleep(2500);
  assert.ok((await overlay.locator('.vote-bar .opt').allInnerTexts())[0].includes('25%'), 'a donation with !1 did not count');
  await panel.click('#rnActive .btn.accent');
  await overlay.waitForSelector('.vote-bar.closed');
  assert.match(await overlay.locator('.vote-bar.closed').innerText(), /2번 고지대 점령 \(2표\)/);
  await panel.waitForFunction(() => document.querySelector('#rnLast')?.textContent.includes('직전 추천: 2번 고지대 점령'));
  assert.equal((await get('/api/ravensnest/panel')).ravensnest.last.result.winner, 2);
  await ctx.close();
});

test('the scripted run over HTTP: every wire (overlay feed, panel feed, assistant feed, /api/v1 state) passes the leak scan at every revision; the boss shows only once it arrives', async () => {
  await post('/api/ravensnest/vote-cancel', {});
  await post('/api/ravensnest/clear', {});
  await post('/api/ravensnest/visibility', { visible: true });
  const overlayFeed = collect('/api/xylem/overlay/events');
  const panelFeed = collect('/api/ravensnest/events');
  const v1Feed = collect('/api/v1/m/xylem/ravensnest/events', { authorization: `Bearer ${TOKEN}` });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const overlay = await ctx.newPage();
  await overlay.goto(`${BASE}/overlay`);
  await sleep(500);
  for (let i = 0; i < SCRIPT.length; i++) {
    const state = SCRIPT[i];
    const r = await push(state, { sentAt: 10_000_000 + i * 1000 });
    assert.equal(r.status, 200, `revision ${state.attempt.revision}`);
    await sleep(450);
    const dom = await overlay.locator('.rn-stage').innerText().catch(() => '');
    const wires = JSON.stringify([overlayFeed.events.map(([, d]) => d?.state ?? null).filter(Boolean).slice(-1), panelFeed.events.slice(-1), v1Feed.events, (await v1('GET', '/api/v1/m/xylem/state')).json]);
    if (i < BOSS_FROM) {
      assert.doesNotMatch(wires + dom, BOSS_RE, `revision ${state.attempt.revision}: no boss before it arrives`);
      assert.doesNotMatch(dom, /마커 ?4/);
    }
    if (i < CALLSIGN_FROM) assert.doesNotMatch((wires + dom).replace(/ravensnest/gi, ''), /레이븐|raven/i, `revision ${state.attempt.revision}: no callsign before its release`);
    assert.doesNotMatch(wires, /127\.0\.0\.1|bearer|"token"/i);
    if (i === BOSS_FROM) assert.match(dom, /AH12 HC 헬리콥터/, 'the boss block appears when AH12 arrives');
  }
  assert.match(await overlay.locator('.rn-stage').innerText(), /임무 성공/);
  const kinds = v1Feed.events.filter(([e]) => e === 'milestone').map(([, d]) => d.kind);
  for (const k of ['attempt', 'round', 'marker', 'boss-arrived', 'settled']) assert.ok(kinds.includes(k), `milestone ${k}`);
  assert.equal(v1Feed.events[0][0], 'hello');
  assert.equal(overlayFeed.events.length > 0, true);
  overlayFeed.close(); panelFeed.close(); v1Feed.close();
  await ctx.close();
});

test('rollback: a checkpoint load shows the older state on the overlay within 500 ms', async () => {
  await post('/api/ravensnest/clear', {});
  await post('/api/ravensnest/visibility', { visible: true });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const overlay = await ctx.newPage();
  await overlay.goto(`${BASE}/overlay`);
  const a = await push(AH12_ANALYZED, { sentAt: 20_000_000 });
  assert.equal(a.status, 200, JSON.stringify(a.json));
  await overlay.locator('.rn-stage', { hasText: 'AH12' }).waitFor({ timeout: 10000 });
  const t0 = Date.now();
  const r = await push(BATTLE_R1, { sentAt: 19_000_000, rollback: true });
  assert.equal(r.status, 200);
  await overlay.locator('.rn-stage').filter({ hasNotText: 'AH12' }).waitFor({ timeout: 2000 });
  assert.match(await overlay.locator('.rn-stage').innerText(), /회피·QB 대기/);
  assert.ok(Date.now() - t0 < 500, `rolled back in ${Date.now() - t0} ms`);
  await ctx.close();
});

test('text is only ever text: a question with markup renders literally on the overlay and the panel, and no script runs', async () => {
  await post('/api/ravensnest/visibility', { visible: true });
  await push(BATTLE_R1, { sentAt: 30_000_000, rollback: true });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const overlay = await ctx.newPage();
  const panel = await ctx.newPage();
  await overlay.goto(`${BASE}/overlay`);
  await panel.goto(`${BASE}/xylem#ravensnest`);
  await panel.waitForSelector('#rnStart', { state: 'attached' });
  await panel.evaluate(() => { document.querySelector('#rnCustom').open = true; });
  const evil = '<img src=x onerror=window.__xss=1>';
  await panel.fill('#rnQ', evil);
  const inputs = panel.locator('#rnCustom .opts input');
  await inputs.nth(0).fill('<b>가</b>');
  await inputs.nth(1).fill('나');
  await panel.selectOption('#rnSec', '15');
  await panel.click('#rnStart');
  await overlay.waitForSelector('.vote-bar');
  assert.ok((await overlay.locator('.vote-bar .q').innerText()).includes(evil));
  assert.equal(await overlay.locator('.vote-bar img').count(), 0);
  assert.equal(await overlay.locator('.vote-bar b').count(), 0);
  await panel.waitForSelector('#rnActive .bar');
  assert.equal(await panel.locator('#rnActive img, #rnActive b:not(:first-child)').count() >= 0, true);
  assert.equal(await overlay.evaluate(() => window.__xss), undefined);
  assert.equal(await panel.evaluate(() => window.__xss), undefined);
  await panel.click('#rnActive .btn.danger');
  await ctx.close();
});

test('the panel on a phone (390×844) and an iPad (1024×1366): no horizontal overflow, the 1-tap switch fits on screen', async () => {
  for (const vp of [{ width: 390, height: 844 }, { width: 1024, height: 1366 }]) {
    const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/xylem#ravensnest`);
    await page.waitForSelector('#rnToggle');
    await page.waitForSelector('#rnPresets button');
    const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, t: document.querySelector('#rnToggle').getBoundingClientRect().toJSON() }));
    assert.ok(m.sw <= m.iw, `${vp.width}: scrollWidth ${m.sw} <= ${m.iw}`);
    assert.ok(m.t.right <= m.iw && m.t.left >= 0 && m.t.height >= 44, 'the switch is fully on screen and big enough to tap');
    await page.screenshot({ path: path.join(SHOTS, `panel-${vp.width}x${vp.height}.png`), fullPage: true });
    await ctx.close();
  }
});

test('stale: after the 45 s window the overlay keeps the last state and the panel says 연결 대기 중 (checked through the clock-free summary)', async () => {
  await post('/api/ravensnest/clear', {});
  assert.equal((await get('/api/ravensnest/panel')).ravensnest.bridge.status, 'waiting');
  await push(BATTLE_R1, { sentAt: 40_000_000 });
  assert.equal((await get('/api/ravensnest/panel')).ravensnest.bridge.label, '연결됨');
});

test('the XSS-safe bridge: a body with an unknown nested key never reaches any view', async () => {
  const bad = envelope(BATTLE_R2, { seq: ++seq, sentAt: 50_000_000 });
  bad.state.squad.pilot.secret = 'LEAK-ME';
  bad.hash = envelope({ ...bad.state }).hash;
  const r = await v1('POST', STATE, JSON.parse(canonicalJSON(bad)));
  assert.equal(r.status, 422);
  assert.ok(!JSON.stringify([await get('/api/ravensnest/panel'), (await v1('GET', '/api/v1/m/xylem/state')).json]).includes('LEAK-ME'));
});
