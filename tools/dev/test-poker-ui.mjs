// Poker in a real (headless) browser: Stan's panel shows only Stan's cards, the public team page only chat's, and its "금지" line.
// Needs the mock up: sh tools/dev/up.sh && node --test tools/dev/test-poker-ui.mjs   (Playwright: npm install --no-save playwright)
// Screenshots (390×844 phone) go to .dev/poker-logs/final/.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8080';
const PUB = 'http://127.0.0.1:8788';
const OUT = new URL('../../.dev/poker-logs/final/', import.meta.url);
const SUIT = { c: '♣', d: '♦', h: '♥', s: '♠' };
const show = (c) => (c[0] === 'T' ? '10' : c[0]) + SUIT[c[1]];
const api = async (p, body) => (await fetch(`${BASE}${p}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();

let browser;
after(async () => { await browser?.close(); await api('/api/poker/stop', {}).catch(() => {}); });

test('the panel shows only Stan\'s cards, the team page only chat\'s and the 금지 line (phone viewport, headless)', async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await api('/api/poker/stop', {});
  await api('/api/poker/public-url', { url: 'https://poker.example.com' });
  const started = await api('/api/poker/start', {});
  assert.ok(started.ok, 'session started');
  const stan = (await api('/api/poker/stan')).poker.view;
  const base = stan.teamLink.replace('https://poker.example.com', '');
  const team = await (await fetch(`${PUB}${base}state`)).json();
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
  await panel.screenshot({ path: new URL('poker-panel-390x844.png', OUT).pathname.replace(/^\/([A-Za-z]:)/, '$1'), fullPage: true });

  const page = await ctx.newPage();
  await page.goto(`${PUB}${base}`);
  await page.waitForSelector('.card', { timeout: 15000 });
  const pageText = await page.locator('body').innerText();
  for (const c of team.me) assert.ok(pageText.includes(show(c)), `team page shows chat's ${c}`);
  for (const c of stan.me) assert.ok(!pageText.includes(show(c)), `team page never shows Stan's ${c}`);
  assert.ok(pageText.includes('카드 얘기는 채팅 금지!'), 'the rule line is on the page');
  await page.screenshot({ path: new URL('poker-team-390x844.png', OUT).pathname.replace(/^\/([A-Za-z]:)/, '$1'), fullPage: true });
});
