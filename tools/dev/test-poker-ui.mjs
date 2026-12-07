// Poker in a real (headless) browser: Classic Vegas Felt theme across Stan's panel, the public team page, and the OBS overlay.
// Needs the mock up: sh tools/dev/up.sh && node --test tools/dev/test-poker-ui.mjs   (Playwright: npm install --no-save playwright)
// Screenshots go to .dev/poker-logs/casino/.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';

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
