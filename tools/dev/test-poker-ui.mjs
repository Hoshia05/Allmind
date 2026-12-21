// Poker in a real (headless) browser: Classic Vegas Felt theme across Stan's panel, the public team page, and the OBS overlay.
// Needs the mock up: sh tools/dev/up.sh && node --test tools/dev/test-poker-ui.mjs   (Playwright: npm install --no-save playwright)
// Screenshots go to .dev/poker-logs/casino/ and .dev/poker-logs/felt/. Sounds are recorded by a stand-in poker-sounds.js.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { FELTS } from '../../public/xylem/poker-felt.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const BASE = 'http://127.0.0.1:8080';
const PUB = 'http://127.0.0.1:8788';
const MOCK = 'http://127.0.0.1:9333';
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

// Other suites leave per-scene layout profiles in .dev, and the overlay shows the current scene's: set every profile up
// the same way (only the poker layer, at a fixed place) and put them back afterwards.
const layout = async () => (await api('/api/xylem/overlay/layout')).layout;
let saved = null;
async function pokerLayer(visible) {
  const now = await layout();
  saved ||= structuredClone(now);
  if (now.hiddenLayers?.includes('poker')) await api('/api/xylem/overlay/layer-global', { id: 'poker', hidden: false });
  for (const [profile, p] of Object.entries(now.profiles)) {
    for (const l of p.layers) {
      const patch = l.id === 'poker' ? { visible, x: 480, y: 576, w: 960, h: 480 } : { visible: false };
      const r = await api('/api/xylem/overlay/layer', { id: l.id, profile, patch });
      assert.ok(r.ok, `layout ${profile}/${l.id}: ${r.error}`);
    }
  }
}
async function restoreLayout() {
  if (!saved) return;
  for (const [profile, p] of Object.entries(saved.profiles)) {
    for (const { id, visible, x, y, w, h } of p.layers) await api('/api/xylem/overlay/layer', { id, profile, patch: { visible, x, y, w, h } });
  }
  if (saved.hiddenLayers?.includes('poker')) await api('/api/xylem/overlay/layer-global', { id: 'poker', hidden: true });
}

let browser;
after(async () => { await browser?.close(); await api('/api/poker/stop', {}).catch(() => {}); await restoreLayout().catch((e) => console.error(e)); });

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
  await pokerLayer(true);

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
    return !!sr?.querySelector('.showdown-banner') && sr.querySelectorAll('.card.win-glow').length >= 5 && sr.querySelectorAll('.seat-cards .card.back').length === 0;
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
  assert.equal(sdInfo.backs, 0, 'both hands are revealed once each flip completes');
  assert.match(sdInfo.banner, /쇼다운/, 'showdown banner shown');
  await ov.screenshot({ path: shot('overlay-showdown-1920x1080.png') });

  await api('/api/poker/stop', {});
  await pokerLayer(false);
  await ovCtx.close();
  await ctx.close();
});

const FELT_OUT = new URL('../../.dev/poker-logs/felt/', import.meta.url);
const feltShot = (name) => new URL(name, FELT_OUT).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const rgbOf = (hex) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
const FAKE_SYNTH = `export function createPokerSynth() {
  window.__made = (window.__made || 0) + 1; window.__sounds = window.__sounds || [];
  window.__log = window.__log || [];
  return { unlock: async () => { window.__log.push('unlock'); return !window.__blocked; }, play: (n, v) => { window.__sounds.push([n, v]); window.__log.push(n); }, stopAll: () => { window.__stopped = (window.__stopped || 0) + 1; }, close: () => { window.__closed = (window.__closed || 0) + 1; } };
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
  await pokerLayer(true);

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
    const dim = await ov.evaluate(() => { const s = getComputedStyle(document.querySelector('.xy-layer[data-layer-id="poker"]').shadowRoot.querySelector('.card.dimmed')); return [s.opacity, s.filter]; });
    assert.equal(dim[0], '1', 'a dimmed card is opaque');
    assert.match(dim[1], /grayscale.*brightness/);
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
  // chat votes through the mock chat, so every screen has filled bars
  if ((await stanView()).legal) await api('/api/poker/act', { action: (await stanView()).legal.actions.includes('check') ? 'check' : 'call' });
  const legal = (await stanView()).vote.options;
  const words = [legal.includes('check') ? '!체크' : '!콜', '!레이즈', '!폴드'];
  let n = 0;
  for (const [word, count] of [[words[0], 5], [words[1], 3], [words[2], 1]]) {
    for (let i = 0; i < count; i++) await fetch(`${MOCK}/mock/chat`, { method: 'POST', body: JSON.stringify({ nick: `felt${n++}`, text: word }) });
  }
  await panel.waitForFunction(async () => (await (await fetch('/api/poker/stan')).json()).poker.view.vote?.total === 9, null, { timeout: 10000 });
  await inLayer(ov, "[...sr.querySelectorAll('.vote-count')].reduce((a, e) => a + Number(e.textContent), 0) === 9");
  await team.waitForFunction(() => [...document.querySelectorAll('.vote-fill')].some((e) => e.getBoundingClientRect().width > 50), null, { timeout: 10000 });
  for (const [id, f] of Object.entries(FELTS)) {
    await panel.selectOption('#s_felt', id);
    await panel.waitForFunction((x) => document.querySelector('.pk-panel')?.dataset.felt === x, id);
    await team.waitForFunction((x) => document.body.dataset.felt === x, id, { timeout: 10000 });
    assert.equal(await panel.locator('.pk-panel').evaluate((el) => getComputedStyle(el).backgroundColor), rgbOf(f.dark), `panel ${id}`);
    // one evaluate: the team page replaces .felt-bg on every redraw
    assert.equal(await team.evaluate(() => getComputedStyle(document.querySelector('.felt-bg')).backgroundColor), rgbOf(f.dark), `team ${id}`);
    await inLayer(ov, "sr.querySelector('.poker-layer')?.dataset.felt === arg && sr.querySelector('.vote-fill')", id);
    await ov.screenshot({ path: feltShot(`${id}-overlay-vote.png`) });
    await team.screenshot({ path: feltShot(`${id}-team.png`) });
    await panel.screenshot({ path: feltShot(`${id}-panel.png`), fullPage: true });
  }

  await panel.fill('#s_volume', '60');
  await panel.dispatchEvent('#s_volume', 'change');
  await panel.waitForFunction(async () => (await (await fetch('/api/poker/stan')).json()).poker.settings.sound.volume === 60);
  await panel.click('#pkPreview');
  await panel.waitForFunction(() => window.__sounds?.some((s) => s[0] === 'winChat'), null, { timeout: 10000 });
  assert.equal((await heard(panel))[0], 'deal');
  assert.deepEqual(await panel.evaluate(() => window.__log.slice(0, 2)), ['unlock', 'deal'], 'unlocked inside the tap, then played');
  const played = (await heard(panel)).length;
  await panel.evaluate(() => { window.__blocked = true; });
  await panel.click('#pkPreview');
  await panel.waitForTimeout(1500);
  assert.equal((await heard(panel)).length, played, 'nothing is played or queued while audio is blocked');
  assert.ok((await panel.evaluate(() => window.__sounds)).every((s) => s[1] === 0.6));

  const stopped = await ov.evaluate(() => window.__stopped || 0);
  await panel.uncheck('#s_soundOn');
  await ov.waitForFunction((n) => window.__stopped > n, stopped, { timeout: 5000 });
  await pokerLayer(false);
  await ov.waitForFunction(() => window.__closed === 1, null, { timeout: 5000 });

  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { felt: 'burgundy', sound: { on: true, volume: 35 } } });
  await Promise.all([ovCtx.close(), teamCtx.close(), panelCtx.close()]);
});

test('the real poker-sounds.js plays in the overlay and in the panel preview, without errors', async () => {
  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { felt: 'burgundy', sound: { on: true, volume: 35 } } });
  await pokerLayer(true);
  // OBS allows autoplay; headless Chromium does not unless told to
  const audio = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const ctx = await audio.newContext({ viewport: { width: 1024, height: 900 } });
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
  await pokerLayer(false);
  await audio.close();
});

// Friend test mode: the vote card is built once per vote. A button held across a refresh stays the same element, so the tap still counts.
test('team page: a vote button held across the periodic refresh keeps its click, and the counts still update in place', async () => {
  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { betting: 'fixed', endMode: 'either', hands: 10, voteSec: 60, teamPage: true, friendTest: true } });
  await api('/api/poker/public-url', { url: 'https://poker.example.com' });
  assert.ok((await api('/api/poker/start', {})).ok);
  let team = null;
  const base = (await stanView()).teamLink.replace('https://poker.example.com', '');
  for (let i = 0; i < 40 && !team?.vote; i++) {
    const v = await stanView();
    if (v.legal) await api('/api/poker/act', { action: v.legal.actions.includes('call') ? 'call' : 'check' });
    await new Promise((r) => setTimeout(r, 300));
    team = await firstState(`${PUB}${base}events`);
  }
  assert.ok(team?.vote && team.friend, 'chat has an open vote with the buttons on');

  browser ||= await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 400, height: 900 } })).newPage();
  let posts = 0;
  page.on('request', (r) => { if (r.method() === 'POST') posts++; });
  await page.goto(`${PUB}${base}`);
  await page.waitForSelector('.friend-btn');
  await page.evaluate(() => { document.querySelector('.friend-btn').dataset.mark = 'first'; document.querySelector('.vote-card').dataset.mark = 'card'; });

  // press, wait through more than one refresh (the page redraws every 500 ms), release
  const box = await page.locator('.friend-btn').first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1300);
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.equal(posts, 1, 'the held tap sent one vote');
  assert.equal(await page.evaluate(() => document.querySelector('.friend-btn')?.dataset.mark), 'first', 'the button is the same element after the refreshes');

  // the vote lands in the bars without rebuilding the card
  await page.waitForFunction(() => [...document.querySelectorAll('.vote-count')].some((n) => n.textContent === '1'), null, { timeout: 5000 });
  assert.equal(await page.evaluate(() => document.querySelector('.vote-card')?.dataset.mark), 'card', 'the card was updated, not rebuilt');
  assert.ok(await page.evaluate(() => document.querySelector('.friend-btn.picked')), 'the chosen button is marked');
  const ring = await page.evaluate(() => document.querySelector('.timer-ring span').textContent);
  await page.waitForTimeout(1500);
  assert.notEqual(await page.evaluate(() => document.querySelector('.timer-ring span').textContent), ring, 'the timer still counts down');
  await api('/api/poker/stop', {});
});

// Friend test mode: a tap whose answer arrives after the vote window changed must not mark a button on the next window's card.
test('team page: a vote answered after its window has closed does not mark a choice on the next vote', async () => {
  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { betting: 'fixed', endMode: 'either', hands: 10, voteSec: 3, teamPage: true, friendTest: true } });
  await api('/api/poker/public-url', { url: 'https://poker.example.com' });
  assert.ok((await api('/api/poker/start', {})).ok);
  const base = (await stanView()).teamLink.replace('https://poker.example.com', '');
  const drive = async (until) => {
    for (let i = 0; i < 80; i++) {
      const v = await stanView();
      if (v.legal) await api('/api/poker/act', { action: v.legal.actions.includes('call') ? 'call' : 'check' });
      const t = await firstState(`${PUB}${base}events`);
      if (until(t)) return t;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('the expected vote state never came');
  };
  const first = await drive((t) => t.vote && t.friend && t.voteId);

  browser ||= await chromium.launch({ headless: true });
  const page = await (await browser.newContext({ viewport: { width: 400, height: 900 } })).newPage();
  let release;
  const held = new Promise((r) => { release = r; });
  // the server takes the vote in its own window; only the answer is slow
  await page.route('**/vote', async (route) => { const res = await route.fetch(); await held; await route.fulfill({ response: res }); });
  await page.goto(`${PUB}${base}`);
  await page.waitForSelector('.friend-btn');
  await page.locator('.friend-btn').first().click({ noWaitAfter: true });
  const next = await drive((t) => t.vote && t.voteId && t.voteId !== first.voteId);
  assert.notEqual(next.voteId, first.voteId, 'a new vote window is open');
  await page.waitForFunction((id) => !!document.querySelector('.vote-card'), next.voteId);
  release();
  await page.waitForTimeout(800);
  assert.equal(await page.evaluate(() => !!document.querySelector('.friend-btn.picked')), false, 'the old tap is not shown as chosen on the new card');
  await api('/api/poker/stop', {});
});

// A viewer refused while the listener is full keeps retrying (capped backoff) and comes in once a slot frees, without a reload.
// Only a dead link (the page itself answers 404) ends the retrying. The test shortens the page's backoff with window.__retryUnitMs/__retryCapMs.
test('team page: a viewer refused by a full listener reconnects by itself when a slot frees; only a dead link ends the retrying', async () => {
  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { betting: 'fixed', endMode: 'either', hands: 10, voteSec: 20, teamPage: true } });
  await api('/api/poker/public-url', { url: 'https://poker.example.com' });
  assert.ok((await api('/api/poker/start', {})).ok);
  const base = (await stanView()).teamLink.replace('https://poker.example.com', '');
  const streams = [];
  const closeKey = (k) => streams.filter((s) => s.key === k).forEach((s) => s.ctl.abort());
  try {
    // 20 distinct clients x 10 feeds = the 200 slots
    for (let k = 1; k <= 20; k++) {
      for (let i = 0; i < 10; i++) {
        const ctl = new AbortController();
        const res = await fetch(`${PUB}${base}events`, { headers: { 'x-forwarded-for': `198.51.100.${k}` }, signal: ctl.signal });
        assert.equal(res.status, 200, `feed ${k}/${i} admitted`);
        res.body.pipeTo(new WritableStream()).catch(() => {});
        streams.push({ key: k, ctl });
      }
    }
    assert.equal((await fetch(`${PUB}${base}events`, { headers: { 'x-forwarded-for': '203.0.113.1' } })).status, 503, 'the listener is full');

    browser ||= await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 400, height: 900 } });
    await ctx.addInitScript(() => { window.__retryUnitMs = 40; window.__retryCapMs = 250; });
    const page = await ctx.newPage();
    let feedTries = 0;
    page.on('request', (r) => { if (r.url().includes('/events')) feedTries++; });
    await page.goto(`${PUB}${base}`);
    await page.waitForTimeout(3000); // far more than the old seven attempts at this backoff
    assert.ok(feedTries > 8, `still retrying (${feedTries} attempts)`);
    assert.ok(!(await page.locator('body').innerText()).includes('연결이 끊어졌어요'), 'a full listener is not "lost"');
    closeKey(20);
    await page.waitForSelector('.card', { timeout: 10000 });
    await ctx.close();

    // a dead link: the page route answers 404 -> "lost", and no more attempts
    const ctx2 = await browser.newContext({ viewport: { width: 400, height: 900 } });
    await ctx2.addInitScript(() => { window.__retryUnitMs = 40; window.__retryCapMs = 250; });
    const dead = await ctx2.newPage();
    await dead.route('**/events', (route) => route.abort());
    await dead.goto(`${PUB}${base}`);
    await dead.route((u) => u.pathname === base, (route) => route.fulfill({ status: 404, body: 'Not found' }));
    await dead.waitForFunction(() => document.body.innerText.includes('연결이 끊어졌어요'), null, { timeout: 10000 });
    await ctx2.close();
  } finally {
    streams.forEach((s) => s.ctl.abort());
    await api('/api/poker/stop', {});
  }
});

// ---------------------------------------------------------------------------
// Fix round 2: browser privacy matrix, timer paths (hide / scene switch),
// and layout save -> reload persistence of 효과
// ---------------------------------------------------------------------------
async function assertNoHoleLeak(page, secretCodes, label) {
  const secretDisplay = secretCodes.map(show);
  const report = await page.evaluate(({ codes, display }) => {
    const host = document.querySelector('.xy-layer[data-layer-id="poker"]');
    const sr = host?.shadowRoot;
    if (!sr) return { ok: false, reason: 'poker shadowRoot missing' };
    const findings = [];
    // 1. Hole card slots must be backs only, no faces
    const seatFaces = sr.querySelectorAll('.seat-cards .card:not(.back)').length;
    if (seatFaces > 0) findings.push(`seatFaces=${seatFaces}`);
    // 2. DOM text (non-board): seat area, fx layer, and console (excluding random hex hash & URL slug)
    const strictText = [
      ...Array.from(sr.querySelectorAll('.seat-wrap, .fx-layer')).map((el) => el.innerText || el.textContent || ''),
    ].join(' ');
    const consoleClone = sr.querySelector('.hud-console')?.cloneNode(true);
    if (consoleClone) {
      for (const skip of consoleClone.querySelectorAll('.f-hash, .team-join-url, .team-link-box span')) skip.remove();
    }
    const consoleText = consoleClone ? (consoleClone.textContent || '') : '';
    const wordRe = (s) => new RegExp(`(?<![A-Za-z0-9])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`);
    for (const s of display) {
      if (s && (strictText.includes(s) || consoleText.includes(s))) findings.push(`text:${s}`);
    }
    for (const s of codes) {
      if (s && (strictText.includes(s) || wordRe(s).test(consoleText))) findings.push(`text:${s}`);
    }
    // 3. Attributes and data-* across all shadow DOM elements (excluding QR SVG paths, hash, and URL)
    for (const el of sr.querySelectorAll('*')) {
      if (el.closest('.team-qr-wrap')) continue;
      for (const attr of el.attributes) {
        const val = `${attr.name}=${attr.value}`;
        for (const s of display) {
          if (s && attr.value.includes(s)) findings.push(`attr:${val}`);
        }
        for (const s of codes) {
          if (s && wordRe(s).test(attr.value)) findings.push(`attr:${val}`);
        }
      }
    }
    // 4. CSS generated content (::before / ::after)
    for (const el of sr.querySelectorAll('*')) {
      for (const pseudo of ['::before', '::after']) {
        const content = getComputedStyle(el, pseudo).content || '';
        if (!content || content === 'none' || content === 'normal' || content === '""' || content === "''") continue;
        for (const s of [...codes, ...display, '♣', '♦', '♥', '♠']) {
          if (s && content.includes(s)) findings.push(`css:${pseudo}:${content}`);
        }
      }
    }
    // 5. Preloaded / img elements
    const preloads = Array.from(document.querySelectorAll('link[rel="preload"], img'))
      .concat(Array.from(sr.querySelectorAll('img')));
    for (const el of preloads) {
      const ref = el.getAttribute('href') || el.getAttribute('src') || '';
      if (/card|poker/i.test(ref)) findings.push(`preload:${ref}`);
      for (const s of codes) {
        if (ref.includes(s)) findings.push(`preload:${s}`);
      }
    }
    // 6. Canvas: no card-face draw calls before showdown
    const canvasCount = sr.querySelectorAll('canvas').length;
    const drawLog = window.__canvasTextOrImg || [];
    if (drawLog.length > 0) findings.push(`canvasDraw:${drawLog.join(',')}`);
    return { ok: findings.length === 0, findings, canvasCount };
  }, { codes: secretCodes, display: secretDisplay });
  assert.ok(report.ok, `${label}: leak check failed -> ${JSON.stringify(report)}`);
}

test('privacy matrix (browser): no hole-card rank/suit leaks before showdown across fold, all-in runout, reload, reconnect, and 효과 switches', async () => {
  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { betting: 'nolimit', endMode: 'hands', hands: 10, voteSec: 3, teamPage: true } });
  await api('/api/poker/public-url', { url: 'https://poker.example.com' });
  await pokerLayer(true);

  browser ||= await chromium.launch({ headless: true });
  const ctx = await soundContext({ width: 1920, height: 1080 });
  await ctx.addInitScript(() => {
    window.__canvasTextOrImg = [];
    const origFillText = CanvasRenderingContext2D.prototype.fillText;
    const origStrokeText = CanvasRenderingContext2D.prototype.strokeText;
    const origDrawImage = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.fillText = function (t, ...a) { window.__canvasTextOrImg.push(`fillText:${t}`); return origFillText.call(this, t, ...a); };
    CanvasRenderingContext2D.prototype.strokeText = function (t, ...a) { window.__canvasTextOrImg.push(`strokeText:${t}`); return origStrokeText.call(this, t, ...a); };
    CanvasRenderingContext2D.prototype.drawImage = function (...a) { window.__canvasTextOrImg.push('drawImage'); return origDrawImage.apply(this, a); };
  });
  const ov = await ctx.newPage();
  const readSecrets = async () => {
    const stan = await stanView();
    const basePath = stan.teamLink.replace('https://poker.example.com', '');
    const team = await firstState(`${PUB}${basePath}events`);
    return [...(stan.me || []), ...(team.me || [])];
  };
  try {
    // 1. Fold win
    assert.ok((await api('/api/poker/start', {})).ok);
    let secrets = await readSecrets();
    assert.equal(secrets.length, 4);
    await ov.goto(`${BASE}/overlay`);
    await inLayer(ov, "sr.querySelector('.poker-layer')");
    await assertNoHoleLeak(ov, secrets, 'preflop');
    const vBeforeFold = await stanView();
    if (vBeforeFold.legal) {
      const foldRes = await api('/api/poker/act', { action: 'fold' });
      assert.ok(foldRes.ok, `fold action should succeed: ${JSON.stringify(foldRes)}`);
    } else {
      await fetch(`${MOCK}/mock/chat`, { method: 'POST', body: JSON.stringify({ nick: 'foldvoter', text: '!폴드' }) });
    }
    await inLayer(ov, "sr.querySelector('.showdown-banner')?.innerText.includes('폴드')");
    await assertNoHoleLeak(ov, secrets, 'fold-win');

    // 2. All-in runout (deterministic: drive whichever side acts first to shove all-in and the other to call)
    await api('/api/poker/stop', {});
    await api('/api/poker/settings', { settings: { betting: 'nolimit', endMode: 'hands', hands: 10, voteSec: 3, teamPage: true } });
    assert.ok((await api('/api/poker/start', {})).ok);
    secrets = await readSecrets();
    await inLayer(ov, "sr.querySelector('.seat-cards .card.back')");
    await assertNoHoleLeak(ov, secrets, 'hand2-preflop');
    let allinDone = false;
    let callDone = false;
    let chatVoteSentFor = 0;
    const seenStreets = new Set();
    let runoutDone = false;
    for (let i = 0; i < 120; i++) {
      const v = await stanView();
      if (v.result) { runoutDone = true; break; }
      const stackZero = v.stacks?.team === 0 || v.stacks?.stan === 0;
      if (stackZero) allinDone = true;
      if (v.board?.length >= 3 && !v.result?.reveal) {
        const street = v.street || `board-${v.board.length}`;
        if (!seenStreets.has(street)) {
          await inLayer(ov, "sr.querySelectorAll('.board-row .card:not(.empty)').length === arg", v.board.length);
          await assertNoHoleLeak(ov, secrets, `allin-runout-${street}`);
          seenStreets.add(street);
        }
      }
      if (!allinDone) {
        if (v.legal?.actions?.includes('allin')) {
          const r = await api('/api/poker/act', { action: 'allin' });
          assert.ok(r.ok, `stan all-in failed: ${JSON.stringify(r)}`);
          allinDone = true;
        } else if (v.vote?.options?.includes('allin') && v.vote.endsAt !== chatVoteSentFor) {
          chatVoteSentFor = v.vote.endsAt;
          const mr = await fetch(`${MOCK}/mock/chat`, { method: 'POST', body: JSON.stringify({ nick: 'allinvoter', text: '!올인' }) });
          assert.ok(mr.ok, 'mock chat !올인 accepted');
        }
      } else if (!callDone && !v.board?.length) {
        if (v.legal?.actions?.includes('call')) {
          const r = await api('/api/poker/act', { action: 'call' });
          assert.ok(r.ok, `stan call all-in failed: ${JSON.stringify(r)}`);
          callDone = true;
        } else if (v.vote?.options?.includes('call') && v.vote.endsAt !== chatVoteSentFor) {
          chatVoteSentFor = v.vote.endsAt;
          const mr = await fetch(`${MOCK}/mock/chat`, { method: 'POST', body: JSON.stringify({ nick: 'callvoter', text: '!콜' }) });
          assert.ok(mr.ok, 'mock chat !콜 accepted');
          callDone = true;
        }
      }
      await ov.waitForTimeout(250);
    }
    assert.ok(allinDone, 'all-in action must actually happen');
    assert.ok(callDone, 'all-in must be called to trigger runout');
    assert.ok(seenStreets.has('flop') && seenStreets.has('turn'),
      `expected all-in runout through pre-showdown flop/turn before showdown, saw: ${[...seenStreets].join(', ')}`);
    assert.ok(runoutDone, 'all-in runout should reach showdown');

    // Fresh mid-hand for reload / reconnect / 효과 switch checks so they never race a finished runout
    await api('/api/poker/stop', {});
    await api('/api/poker/settings', { settings: { voteSec: 20 } });
    assert.ok((await api('/api/poker/start', {})).ok);
    secrets = await readSecrets();
    await inLayer(ov, "sr.querySelector('.seat-cards .card.back')");
    await assertNoHoleLeak(ov, secrets, 'hand3-preflop');

    // 3. Reload mid-hand
    await ov.reload();
    await inLayer(ov, "sr.querySelector('.poker-layer')");
    await assertNoHoleLeak(ov, secrets, 'reload-mid-hand');

    // 4. Reconnect mid-hand (dispatch hello + state replay with holes null)
    const view = { ...(await stanView()), me: undefined, legal: undefined, holes: { team: null, stan: null }, result: null };
    const pack = (await (await fetch(`${BASE}/xylem/manifest.json`)).json()).version;
    await ov.evaluate(({ packVer, stateData }) => {
      const es = window.__es.find((e) => e.url.includes('/overlay/events'));
      es.dispatchEvent(new MessageEvent('hello', { data: JSON.stringify({ pack: packVer }) }));
      es.dispatchEvent(new MessageEvent('topic', { data: JSON.stringify({ topic: 'poker', event: 'state', data: stateData }) }));
    }, { packVer: pack, stateData: view });
    await ov.waitForTimeout(200);
    await assertNoHoleLeak(ov, secrets, 'reconnect-mid-hand');

    // 5. 효과 switch mid-hand (fancy -> off -> normal -> fancy)
    for (const fx of ['off', 'normal', 'fancy']) {
      const res = await api('/api/xylem/overlay/layer', { id: 'poker', patch: { opts: { fx } } });
      assert.ok(res.ok, `set fx=${fx}`);
      await ov.waitForTimeout(250);
      await assertNoHoleLeak(ov, secrets, `fx-switch-${fx}`);
    }
  } finally {
    await api('/api/poker/stop', {});
    await api('/api/xylem/overlay/layer', { id: 'poker', patch: { opts: { fx: 'fancy' } } });
    await pokerLayer(false);
    await ctx.close();
  }
});

test('timer paths (browser): pending celebration does not fire after layer hide or scene switch', async () => {
  await api('/api/poker/stop', {});
  await pokerLayer(true);
  await api('/api/xylem/overlay/layer', { id: 'poker', patch: { opts: { fx: 'fancy' } } });

  const scene = (name) => {
    const result = spawnSync(process.execPath, ['tools/dev/obs.mjs', 'SetCurrentProgramScene', JSON.stringify({ sceneName: name })],
      { cwd: ROOT, encoding: 'utf8', timeout: 5000 });
    assert.match(result.stdout || '', /SetCurrentProgramScene ok/);
  };
  const baseState = {
    phase: 'hand', hasHand: true, handNo: 9, hands: 10, actionNo: 2, button: 'stan', street: 'river',
    board: ['2c', '7d', '9h', 'Js', '3d'], pot: 1800, stacks: { team: 0, stan: 0 }, bets: { team: 0, stan: 0 },
    holes: { team: null, stan: null }, vote: null, last: null, toAct: null, result: null,
    session: { over: false, reason: null, winner: null }, sound: { on: false, volume: 0 }, link: null,
  };
  const showdownState = {
    ...baseState, actionNo: 3, holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] },
    result: { reason: 'showdown', winners: ['team'], split: false, pot: 1800, reveal: true, desc: { team: '풀하우스', stan: '하이카드' }, winCards: ['As', 'Ah', '2c', '9h', 'Js'] },
  };
  const dispatchShowdown = async (page) => {
    await page.evaluate(({ s1, s2 }) => {
      const es = window.__es.find((e) => e.url.includes('/overlay/events'));
      const send = (d) => es.dispatchEvent(new MessageEvent('topic', { data: JSON.stringify({ topic: 'poker', event: 'state', data: { ...d, now: Date.now() } }) }));
      send(s1);
      send(s2);
    }, { s1: baseState, s2: showdownState });
  };

  browser ||= await chromium.launch({ headless: true });
  const ctx = await soundContext({ width: 1920, height: 1080 });
  await ctx.addInitScript(() => {
    window.__burstShapes = 0;
    const origFillRect = CanvasRenderingContext2D.prototype.fillRect;
    const origArc = CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.fillRect = function (...a) { window.__burstShapes++; return origFillRect.apply(this, a); };
    CanvasRenderingContext2D.prototype.arc = function (...a) { window.__burstShapes++; return origArc.apply(this, a); };
  });
  const ov = await ctx.newPage();

  // Save initial scene layout map so we can clean up BRB override
  let initialLayout = await api('/api/xylem/overlay/layout');
  const hadBrbMap = !!initialLayout.layout?.sceneMap?.BRB;
  try {
    // Path 1: hide layer mid-flip before burst timer fires
    await ov.goto(`${BASE}/overlay`);
    await ov.waitForFunction(() => window.__es?.some((e) => e.url.includes('/overlay/events')), null, { timeout: 15000 });
    await ov.waitForSelector('.xy-layer[data-layer-id="poker"]', { timeout: 15000 });
    await dispatchShowdown(ov);
    await ov.waitForTimeout(200);
    assert.equal(await ov.evaluate(() => window.__burstShapes), 0, 'burst not fired yet before hide');
    await pokerLayer(false);
    await ov.waitForFunction(() => !document.querySelector('.xy-layer[data-layer-id="poker"]'), null, { timeout: 5000 });
    await ov.waitForTimeout(1500);
    assert.equal(await ov.evaluate(() => window.__burstShapes), 0, 'pending burst never fired after layer hide');

    // Path 2: switch OBS scene to BRB (where poker is hidden) mid-flip before burst timer fires
    scene('Main');
    await pokerLayer(true);
    let cur = await api('/api/xylem/overlay/layout');
    const copyRes = await api('/api/xylem/overlay/scene-layout', { scene: 'BRB', action: 'copy', sourceProfile: 'default', replace: true, revision: cur.revision });
    assert.ok(copyRes.ok, `copy BRB scene-layout: ${copyRes.error}`);
    const brbProfile = copyRes.profile.id;
    assert.ok((await api('/api/xylem/overlay/layer', { id: 'poker', profile: brbProfile, patch: { visible: false }, revision: copyRes.revision })).ok);
    await ov.waitForSelector('.xy-layer[data-layer-id="poker"]', { timeout: 15000 });
    await ov.evaluate(() => { window.__burstShapes = 0; });
    await dispatchShowdown(ov);
    await ov.waitForTimeout(200);
    assert.equal(await ov.evaluate(() => window.__burstShapes), 0, 'burst not fired yet before scene switch');
    scene('BRB');
    await ov.waitForFunction(() => !document.querySelector('.xy-layer[data-layer-id="poker"]'), null, { timeout: 5000 });
    await ov.waitForTimeout(1500);
    assert.equal(await ov.evaluate(() => window.__burstShapes), 0, 'pending burst never fired after scene switch');
  } finally {
    scene('Main');
    if (!hadBrbMap) {
      const cur = await api('/api/xylem/overlay/layout');
      if (cur.layout?.sceneMap?.BRB) await api('/api/xylem/overlay/scene-layout', { scene: 'BRB', action: 'clear', revision: cur.revision });
    }
    await pokerLayer(false);
    await ctx.close();
  }
});

test('layout editor persists 효과 (off / normal / fancy) across save and reload', async () => {
  await api('/api/xylem/overlay/layer', { id: 'poker', patch: { opts: { fx: 'fancy' } } });
  browser ||= await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  const selectFx = async (val) => {
    await page.locator('.lay-row[data-id="poker"] .nm').click();
    await page.locator('#lyFx').waitFor({ timeout: 10000 });
    const saved = page.waitForResponse((r) => r.url().endsWith('/api/xylem/overlay/layer') && r.request().method() === 'POST');
    await page.selectOption('#lyFx', val);
    const res = await saved;
    assert.equal(res.status(), 200, `save fx=${val} returned 200`);
    const body = await res.json();
    assert.equal(body.layer?.opts?.fx, val, `saved opts.fx=${val}`);
  };
  try {
    await page.goto(`${BASE}/xylem#layout`);
    for (const val of ['off', 'normal', 'fancy']) {
      await selectFx(val);
      await page.reload();
      await page.locator('.lay-row[data-id="poker"] .nm').click();
      await page.locator('#lyFx').waitFor({ timeout: 10000 });
      assert.equal(await page.inputValue('#lyFx'), val, `fx=${val} survived reload`);
    }
  } finally {
    await api('/api/xylem/overlay/layer', { id: 'poker', patch: { opts: { fx: 'fancy' } } });
    await ctx.close();
  }
});
