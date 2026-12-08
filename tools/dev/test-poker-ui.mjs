// Poker in a real (headless) browser: Classic Vegas Felt theme across Stan's panel, the public team page, and the OBS overlay.
// Needs the mock up: sh tools/dev/up.sh && node --test tools/dev/test-poker-ui.mjs   (Playwright: npm install --no-save playwright)
// Screenshots go to .dev/poker-logs/casino/ and .dev/poker-logs/felt/. Sounds are recorded by a stand-in poker-sounds.js.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { FELTS } from '../../public/xylem/poker-felt.js';

const BASE = 'http://127.0.0.1:8080';
const PUB = 'http://127.0.0.1:8788';
const OUT = new URL('../../.dev/poker-logs/casino/', import.meta.url);
const shot = (name) => new URL(name, OUT).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SUIT = { c: '♣', d: '♦', h: '♥', s: '♠' };
const show = (c) => (c[0] === 'T' ? '10' : c[0]) + SUIT[c[1]];
const compact = (s) => String(s || '').replace(/\s+/g, '');
const api = async (p, body) => (await fetch(`${BASE}${p}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();

async function firstState(url) {
  const res = await fetch(url);
  const reader = res.body.getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) throw new Error('feed closed');
    buf += Buffer.from(value).toString('utf8');
    const m = /event: state\ndata: (.*)\n\n/.exec(buf);
    if (m) { await reader.cancel(); return JSON.parse(m[1]); }
  }
}

let browser;
after(async () => { await browser?.close(); await api('/api/poker/stop', {}).catch(() => {}); });

test('the panel shows only Stan\'s cards, the team page only chat\'s and the 우리 팀만 보여요 badge; the page ends cleanly with the session', async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { betting: 'fixed', endMode: 'either', hands: 10, voteSec: 20, teamPage: true } });
  await api('/api/poker/public-url', { url: 'https://poker.example.com' });
  const started = await api('/api/poker/start', {});
  assert.ok(started.ok, 'session started');
  const stan = (await api('/api/poker/stan')).poker.view;
  const base = stan.teamLink.replace('https://poker.example.com', '');
  assert.ok(stan.teamLink.length <= 100, 'the link fits one chat message');
  const team = await firstState(`${PUB}${base}events`);
  assert.equal((await fetch(`${PUB}${base}state`)).status, 404, 'there is one update route only');
  assert.equal(stan.me.length, 2);
  assert.equal(team.me.length, 2);
  assert.ok(stan.me.every((c) => !team.me.includes(c)), 'the two hands differ');

  browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  const panel = await ctx.newPage();
  await panel.goto(`${BASE}/xylem#poker`);
  await panel.waitForSelector('#pkTable .pk-card', { timeout: 15000 });
  assert.equal(await panel.locator('#s_rewardSound').evaluate((el) => el.tagName), 'SELECT', 'reward sound is a soundboard picker');
  const panelText = compact(await panel.locator('#pkTable').innerText());
  for (const c of stan.me) assert.ok(panelText.includes(show(c)), `panel shows Stan's ${c}`);
  for (const c of team.me) assert.ok(!panelText.includes(show(c)), `panel never shows chat's ${c}`);
  await panel.screenshot({ path: shot('panel-390-full.png'), fullPage: true });

  const wideCtx = await browser.newContext({ viewport: { width: 1024, height: 900 }, deviceScaleFactor: 1 });
  const widePanel = await wideCtx.newPage();
  await widePanel.goto(`${BASE}/xylem#poker`);
  await widePanel.waitForSelector('#pkTable .pk-card', { timeout: 15000 });
  await widePanel.screenshot({ path: shot('panel-1024-full.png'), fullPage: true });
  await wideCtx.close();

  const page = await ctx.newPage();
  const feedRequests = [];
  page.on('request', (r) => { if (r.url().includes('/events')) feedRequests.push(Date.now()); });
  await page.goto(`${PUB}${base}`);
  await page.waitForSelector('.card', { timeout: 15000 });
  const rawBody = await page.locator('body').innerText();
  const pageText = compact(rawBody);
  for (const c of team.me) assert.ok(pageText.includes(show(c)), `team page shows chat's ${c}`);
  for (const c of stan.me) assert.ok(!pageText.includes(show(c)), `team page never shows Stan's ${c}`);
  assert.ok(rawBody.includes('우리 팀만 보여요'), 'the team badge reads 우리 팀만 보여요');
  assert.ok(!rawBody.includes('비밀 공개'), 'old 비밀 공개 badge is gone');
  assert.ok(rawBody.includes('카드 얘기는 채팅 금지!'), 'the rule line is on the page');
  await page.screenshot({ path: shot('team-390x844.png'), fullPage: true });

  await api('/api/poker/stop', {});
  await page.waitForFunction(() => document.body.innerText.includes('세션이 끝났어요'), null, { timeout: 8000 });
  await page.screenshot({ path: shot('team-ended-390x844.png'), fullPage: true });
  const n = feedRequests.length;
  await page.waitForTimeout(4000);
  assert.equal(feedRequests.length, n, 'no reconnect attempts after the end signal');
  await panel.close();
  await ctx.close();
});

test('Start plays the saved rules; themed overlay hides cards before showdown and glows winning 5 cards at showdown', async () => {
  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { betting: 'nolimit', endMode: 'hands', hands: 3, voteSec: 20, teamPage: true } });
  await api('/api/xylem/overlay/layer', { id: 'roulette', patch: { visible: false } });
  await api('/api/xylem/overlay/layer', { id: 'poker', patch: { visible: true, x: 480, y: 576, w: 960, h: 480 } });

  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const panel = await ctx.newPage();
  await panel.goto(`${BASE}/xylem#poker`);
  await panel.waitForSelector('#s_voteSec', { timeout: 15000 });

  await panel.fill('#s_voteSec', '5');
  await panel.dispatchEvent('#s_voteSec', 'change');
  await panel.waitForFunction(async () => (await (await fetch('/api/poker/stan')).json()).poker.settings.voteSec === 5);
  await panel.click('#pkStart');
  await panel.waitForSelector('#pkTable .pk-card', { timeout: 15000 });
  assert.equal(await panel.inputValue('#s_voteSec'), '5', 'the rule edit survives Start');
  assert.equal((await api('/api/poker/stan')).poker.settings.voteSec, 5);

  await panel.selectOption('#pkPresetList', { index: 1 });
  await panel.click('#pkDefault');
  await panel.waitForTimeout(300);
  assert.equal((await api('/api/poker/stan')).poker.settings.voteSec, 5, '기본으로 leaves the rules alone');

  const ovCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const ov = await ovCtx.newPage();
  await ov.goto(`${BASE}/overlay`);
  await ov.waitForFunction(() => {
    const h = document.querySelector('.xy-layer[data-layer-id="poker"]');
    return !!h?.shadowRoot?.querySelector('.poker-layer');
  }, null, { timeout: 15000 });

  const preflopInfo = await ov.evaluate(() => {
    const sr = document.querySelector('.xy-layer[data-layer-id="poker"]').shadowRoot;
    return {
      backs: sr.querySelectorAll('.seat-cards .card.back').length,
      seatFaces: sr.querySelectorAll('.seat-cards .card:not(.back)').length,
      text: sr.querySelector('.poker-layer').innerText,
    };
  });
  assert.equal(preflopInfo.backs, 4, 'overlay shows 4 card backs before showdown');
  assert.equal(preflopInfo.seatFaces, 0, 'no face-up hole cards in overlay DOM before showdown');
  await ov.screenshot({ path: shot('overlay-1920x1080.png') });

  // Stan shoves; chat's fallback calls after the vote window; both hands + win-glow show at showdown
  await panel.waitForSelector('button[data-act="allin"]', { timeout: 20000 });
  await panel.click('button[data-act="allin"]');
  await panel.waitForFunction(() => document.querySelector('#pkTable')?.innerText.includes('채팅 팀 카드'), null, { timeout: 40000 });

  await ov.waitForFunction(() => {
    const sr = document.querySelector('.xy-layer[data-layer-id="poker"]')?.shadowRoot;
    return !!sr?.querySelector('.showdown-banner') && sr.querySelectorAll('.card.win-glow').length >= 5;
  }, null, { timeout: 15000 });
  const sdInfo = await ov.evaluate(() => {
    const sr = document.querySelector('.xy-layer[data-layer-id="poker"]').shadowRoot;
    return {
      glows: sr.querySelectorAll('.card.win-glow').length,
      dimmed: sr.querySelectorAll('.card.dimmed').length,
      backs: sr.querySelectorAll('.seat-cards .card.back').length,
      banner: sr.querySelector('.showdown-banner')?.innerText || '',
    };
  });
  assert.ok(sdInfo.glows >= 5, 'winning 5 cards glow at showdown');
  assert.ok(sdInfo.dimmed >= 1, 'unused cards are dimmed at showdown');
  assert.equal(sdInfo.backs, 0, 'both hands are revealed at showdown');
  assert.match(sdInfo.banner, /SHOWDOWN/, 'showdown banner shown');
  await ov.screenshot({ path: shot('overlay-showdown-1920x1080.png') });

  await api('/api/poker/stop', {});
  await api('/api/xylem/overlay/layer', { id: 'poker', patch: { visible: false } });
  await api('/api/xylem/overlay/layer', { id: 'roulette', patch: { visible: true } });
  await ovCtx.close();
  await ctx.close();
});

const FELT_OUT = new URL('../../.dev/poker-logs/felt/', import.meta.url);
const feltShot = (name) => new URL(name, FELT_OUT).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const rgbOf = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const FAKE_SYNTH = `export function createPokerSynth() {
  window.__made = (window.__made || 0) + 1; window.__sounds = window.__sounds || [];
  return { play: (n, v) => window.__sounds.push([n, v]), stopAll: () => { window.__stopped = (window.__stopped || 0) + 1; }, close: () => { window.__closed = (window.__closed || 0) + 1; } };
}`;
async function soundContext(viewport) {
  const ctx = await browser.newContext({ viewport });
  await ctx.route('**/xylem/poker-sounds.js*', (r) => r.fulfill({ contentType: 'text/javascript', body: FAKE_SYNTH }));
  await ctx.addInitScript(() => {
    const Real = window.EventSource;
    window.__es = [];
    window.EventSource = class extends Real { constructor(...a) { super(...a); window.__es.push(this); } };
  });
  return ctx;
}
const stanView = async () => (await api('/api/poker/stan')).poker.view;
// Stan shoves whenever he may; chat's fallback calls when its vote runs out, so a showdown follows
async function untilShowdown() {
  for (let i = 0; i < 120; i++) {
    const v = await stanView();
    if (v.result?.reveal) return v;
    if (v.legal) await api('/api/poker/act', { action: v.legal.actions.includes('allin') ? 'allin' : 'call' });
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('no showdown');
}
const heard = (page) => page.evaluate(() => (window.__sounds || []).map((s) => s[0]));
const inLayer = (page, fn, arg) => page.waitForFunction(([f, a]) => {
  const sr = document.querySelector('.xy-layer[data-layer-id="poker"]')?.shadowRoot;
  return !!sr && !!new Function('sr', 'arg', `return ${f}`)(sr, a);
}, [fn, arg], { timeout: 20000 });

test('sounds follow the live overlay (silent on reload and reconnect, closed on hide); 미리듣기 plays in the panel; every felt on all three screens', async () => {
  fs.mkdirSync(FELT_OUT, { recursive: true });
  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { betting: 'nolimit', endMode: 'hands', hands: 10, voteSec: 6, teamPage: true, felt: 'burgundy', sound: { on: true, volume: 35 } } });
  await api('/api/poker/public-url', { url: 'https://poker.example.com' });
  await api('/api/xylem/overlay/layer', { id: 'roulette', patch: { visible: false } });
  await api('/api/xylem/overlay/layer', { id: 'poker', patch: { visible: true, x: 480, y: 576, w: 960, h: 480 } });

  const ovCtx = await soundContext({ width: 1920, height: 1080 });
  const ov = await ovCtx.newPage();
  await ov.goto(`${BASE}/overlay`);
  await ov.waitForFunction(() => window.__made === 1, null, { timeout: 15000 });
  assert.ok((await api('/api/poker/start', {})).ok);
  await ov.waitForFunction(() => window.__sounds.some((s) => s[0] === 'deal'), null, { timeout: 10000 });
  await untilShowdown();
  await ov.waitForFunction(() => window.__sounds.some((s) => ['winChat', 'winStan', 'split'].includes(s[0])), null, { timeout: 10000 });
  const names = await heard(ov);
  for (const n of ['deal', 'raise', 'call', 'tick', 'tickLast', 'flip', 'showdown']) assert.ok(names.includes(n), `${n} in ${names}`);
  assert.ok((await ov.evaluate(() => window.__sounds)).every((s) => s[1] === 0.35));

  // every felt on the overlay while the showdown is still up
  for (const [id, f] of Object.entries(FELTS)) {
    await api('/api/poker/settings', { settings: { felt: id } });
    await inLayer(ov, "sr.querySelector('.poker-layer')?.dataset.felt === arg && sr.querySelector('.showdown-banner')", id);
    assert.equal(await ov.evaluate(() => getComputedStyle(document.querySelector('.xy-layer[data-layer-id="poker"]').shadowRoot.querySelector('.felt-surface')).backgroundColor), rgbOf(f.dark), `overlay ${id}`);
    await ov.screenshot({ path: feltShot(`${id}-overlay.png`) });
  }

  // a long vote from the next hand on, so the table holds still
  await api('/api/poker/settings', { settings: { voteSec: 60, felt: 'burgundy' } });
  for (let i = 0; i < 40; i++) {
    const v = await stanView();
    if (v.handNo === 2 && !v.result) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  // reload: nothing is replayed
  await ov.reload();
  await inLayer(ov, "sr.querySelector('.poker-layer')");
  await ov.waitForTimeout(2000);
  assert.deepEqual(await heard(ov), [], 'silent after a reload');

  // reconnect: the host's hello again, then a state one hand further on; only what follows that baseline is heard
  const view = { ...(await stanView()), me: undefined, legal: undefined, vote: null, result: null };
  const send = (events) => ov.evaluate((list) => {
    const es = window.__es.find((e) => e.url.includes('/overlay/events'));
    for (const [name, data] of list) es.dispatchEvent(new MessageEvent(name, { data: JSON.stringify(data) }));
  }, events);
  const pack = (await (await fetch(`${BASE}/xylem/manifest.json`)).json()).version;
  const topic = (data) => ['topic', { topic: 'poker', event: 'state', data }];
  await send([['hello', { pack }], topic({ ...view, handNo: view.handNo + 1 })]);
  await ov.waitForTimeout(1000);
  assert.deepEqual(await heard(ov), [], 'silent after a reconnect');
  await send([topic({ ...view, handNo: view.handNo + 1, actionNo: view.actionNo + 1, last: { actor: 'stan', action: 'check', amount: 0, label: '' } })]);
  await ov.waitForFunction(() => window.__sounds.length === 1, null, { timeout: 5000 });

  // team page and panel, live, in every felt
  const base = (await stanView()).teamLink.replace('https://poker.example.com', '');
  const teamCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const team = await teamCtx.newPage();
  await team.goto(`${PUB}${base}`);
  await team.waitForSelector('.card', { timeout: 15000 });
  const panelCtx = await soundContext({ width: 1024, height: 900 });
  const panel = await panelCtx.newPage();
  await panel.goto(`${BASE}/xylem#poker`);
  await panel.waitForSelector('#pkTable .pk-card', { timeout: 15000 });
  for (const [id, f] of Object.entries(FELTS)) {
    await panel.selectOption('#s_felt', id);
    await panel.waitForFunction((x) => document.querySelector('.pk-panel')?.dataset.felt === x, id);
    await team.waitForFunction((x) => document.body.dataset.felt === x, id, { timeout: 10000 });
    assert.equal(await panel.locator('.pk-panel').evaluate((el) => getComputedStyle(el).backgroundColor), rgbOf(f.dark), `panel ${id}`);
    assert.equal(await team.locator('.felt-bg').evaluate((el) => getComputedStyle(el).backgroundColor), rgbOf(f.dark), `team ${id}`);
    await team.screenshot({ path: feltShot(`${id}-team.png`) });
    await panel.screenshot({ path: feltShot(`${id}-panel.png`), fullPage: true });
  }

  await panel.fill('#s_volume', '60');
  await panel.dispatchEvent('#s_volume', 'change');
  await panel.waitForFunction(async () => (await (await fetch('/api/poker/stan')).json()).poker.settings.sound.volume === 60);
  await panel.click('#pkPreview');
  await panel.waitForFunction(() => window.__sounds?.some((s) => s[0] === 'winChat'), null, { timeout: 10000 });
  assert.equal((await heard(panel))[0], 'deal');
  assert.ok((await panel.evaluate(() => window.__sounds)).every((s) => s[1] === 0.6));

  const stopped = await ov.evaluate(() => window.__stopped || 0);
  await panel.uncheck('#s_soundOn');
  await ov.waitForFunction((n) => window.__stopped > n, stopped, { timeout: 5000 });
  await api('/api/xylem/overlay/layer', { id: 'poker', patch: { visible: false } });
  await ov.waitForFunction(() => window.__closed === 1, null, { timeout: 5000 });

  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { felt: 'burgundy', sound: { on: true, volume: 35 } } });
  await api('/api/xylem/overlay/layer', { id: 'roulette', patch: { visible: true } });
  await Promise.all([ovCtx.close(), teamCtx.close(), panelCtx.close()]);
});

test('the real poker-sounds.js plays in the overlay and in the panel preview, without errors', async () => {
  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { felt: 'burgundy', sound: { on: true, volume: 35 } } });
  await api('/api/xylem/overlay/layer', { id: 'roulette', patch: { visible: false } });
  await api('/api/xylem/overlay/layer', { id: 'poker', patch: { visible: true, x: 480, y: 576, w: 960, h: 480 } });
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 900 } });
  await ctx.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    window.__started = 0;
    AudioBufferSourceNode.prototype.start = function (...a) { window.__started++; return start.apply(this, a); };
  });
  const errors = [];
  const watch = (page) => {
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && m.text().includes('[poker]')) errors.push(m.text()); });
  };
  const ov = await ctx.newPage();
  watch(ov);
  const loaded = ov.waitForResponse((r) => r.url().includes('/xylem/poker-sounds.js') && r.ok(), { timeout: 15000 });
  await ov.goto(`${BASE}/overlay`);
  await loaded;
  await ov.waitForTimeout(500);
  assert.ok((await api('/api/poker/start', {})).ok);
  await ov.waitForFunction(() => window.__started > 0, null, { timeout: 10000 });
  const panel = await ctx.newPage();
  watch(panel);
  await panel.goto(`${BASE}/xylem#poker`);
  await panel.waitForSelector('#pkTable .pk-card', { timeout: 15000 });
  await panel.click('#pkPreview');
  await panel.waitForFunction(() => window.__started >= 8, null, { timeout: 10000 });
  assert.deepEqual(errors, []);
  await api('/api/poker/stop', {});
  await api('/api/xylem/overlay/layer', { id: 'poker', patch: { visible: false } });
  await api('/api/xylem/overlay/layer', { id: 'roulette', patch: { visible: true } });
  await ctx.close();
});
