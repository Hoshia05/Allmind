// Poker in a real (headless) browser: Stan's panel shows only Stan's cards until a showdown, the public team page only chat's and its "금지" line,
// Start keeps the saved rules, the team page ends cleanly with the session.
// Needs the mock up: sh tools/dev/up.sh && node --test tools/dev/test-poker-ui.mjs   (Playwright: npm install --no-save playwright)
// Screenshots (390×844 phone) go to .dev/poker-logs/final/.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8080';
const PUB = 'http://127.0.0.1:8788';
const OUT = new URL('../../.dev/poker-logs/final/', import.meta.url);
const shot = (name) => new URL(name, OUT).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const SUIT = { c: '♣', d: '♦', h: '♥', s: '♠' };
const show = (c) => (c[0] === 'T' ? '10' : c[0]) + SUIT[c[1]];
const api = async (p, body) => (await fetch(`${BASE}${p}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
// the first "state" event of the public live feed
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

test('the panel shows only Stan\'s cards, the team page only chat\'s and the 금지 line; the page ends cleanly with the session (phone viewport, headless)', async () => {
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
  const panelText = await panel.locator('#pkTable').innerText();
  for (const c of stan.me) assert.ok(panelText.includes(show(c)), `panel shows Stan's ${c}`);
  for (const c of team.me) assert.ok(!panelText.includes(show(c)), `panel never shows chat's ${c}`);
  await panel.screenshot({ path: shot('poker-panel-390x844.png'), fullPage: true });

  const page = await ctx.newPage();
  const feedRequests = [];
  page.on('request', (r) => { if (r.url().includes('/events')) feedRequests.push(Date.now()); });
  await page.goto(`${PUB}${base}`);
  await page.waitForSelector('.card', { timeout: 15000 });
  const pageText = await page.locator('body').innerText();
  for (const c of team.me) assert.ok(pageText.includes(show(c)), `team page shows chat's ${c}`);
  for (const c of stan.me) assert.ok(!pageText.includes(show(c)), `team page never shows Stan's ${c}`);
  assert.ok(pageText.includes('카드 얘기는 채팅 금지!'), 'the rule line is on the page');
  await page.screenshot({ path: shot('poker-team-390x844.png'), fullPage: true });

  // the session ends: the page says so and stops reconnecting
  await api('/api/poker/stop', {});
  await page.waitForFunction(() => document.body.innerText.includes('세션이 끝났어요'), null, { timeout: 8000 });
  await page.screenshot({ path: shot('poker-team-ended-390x844.png'), fullPage: true });
  const n = feedRequests.length;
  await page.waitForTimeout(4000);
  assert.equal(feedRequests.length, n, 'no reconnect attempts after the end signal');
  await panel.close();
});

test('Start plays the saved rules (it never swaps in a preset); a preset only applies on 불러오기; both hands show at the showdown', async () => {
  await api('/api/poker/stop', {});
  await api('/api/poker/settings', { settings: { betting: 'nolimit', endMode: 'hands', hands: 3, voteSec: 20, teamPage: true } });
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

  // setting a default preset does not touch the current rules
  await panel.selectOption('#pkPresetList', { index: 1 });
  await panel.click('#pkDefault');
  await panel.waitForTimeout(300);
  assert.equal((await api('/api/poker/stan')).poker.settings.voteSec, 5, '기본으로 leaves the rules alone');
  assert.equal(await panel.inputValue('#s_voteSec'), '5');

  // Stan shoves; chat's fallback calls after the vote window; both hands show at the showdown
  await panel.waitForSelector('button[data-act="allin"]', { timeout: 20000 });
  await panel.click('button[data-act="allin"]');
  await panel.waitForFunction(() => document.querySelector('#pkTable')?.innerText.includes('채팅 팀 카드'), null, { timeout: 40000 });
  const view = (await api('/api/poker/stan')).poker.view;
  const text = await panel.locator('#pkTable').innerText();
  assert.ok(view.holes.team && view.holes.stan, 'the server revealed both hands');
  for (const c of [...view.holes.team, ...view.holes.stan]) assert.ok(text.includes(show(c)), `the panel shows ${c} at the showdown`);
  await panel.screenshot({ path: shot('poker-panel-showdown-390x844.png'), fullPage: true });
  await api('/api/poker/stop', {});
  await ctx.close();
});
