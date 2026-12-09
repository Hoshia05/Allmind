// Panel mount race regression (needs the mock: `sh tools/dev/up.sh`, Playwright).
//   node --test tools/dev/test-xylem-panel-race.mjs
// Bug (0.57.1 candidate a8aa54d): open() awaited a dynamic import and then mounted whatever it found, so a slow import (Text) that resolved
// after the user had moved on (Draw) replaced Draw's panel and left Draw's countdown interval running with nothing to clear it.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';

const B = process.env.ALLMIND_URL || 'http://127.0.0.1:8080';
let browser;
after(async () => { await browser?.close(); });

test('a delayed panel import that resolves after navigation neither replaces the new panel nor leaks its intervals', async () => {
  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.addInitScript(() => {
    const live = new Set();
    const si = window.setInterval.bind(window), ci = window.clearInterval.bind(window);
    window.setInterval = (...a) => { const id = si(...a); live.add(id); return id; };
    window.clearInterval = (id) => { live.delete(id); return ci(id); };
    window.__liveIntervals = () => live.size;
  });
  if (process.env.XYLEM_ISOLATED) {
    await page.route('**/*', async (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p === '/api/xylem/state') return route.fulfill({ json: { ok:true, allmind:'test', pack:{ version:'1', rollback:[], modules:[{id:'roulette',name:'Roulette',panel:'race-empty.js'},{id:'text',name:'Text',panel:'text.panel.js'},{id:'draw',name:'Draw',panel:'draw.panel.js'}] }, overlays:{} } });
      if (p.endsWith('events')) return route.fulfill({ contentType:'text/event-stream', body:'' });
      if (p === '/xylem/race-empty.js') return route.fulfill({contentType:'text/javascript',body:'export function mount() {}'});
      if (p.startsWith('/xylem/')) { try { return route.fulfill({contentType:p.endsWith('.css')?'text/css':p.endsWith('.js')?'text/javascript':'text/html',body:await readFile('public'+p)}); } catch {} }
      return route.fulfill({status:404,body:''});
    });
  }
  let release;
  const gate = new Promise((r) => { release = r; });
  let held = 0;
  await page.route('**/xylem/text.panel.js*', async (route) => { held++; await gate; if (process.env.XYLEM_ISOLATED) await route.fulfill({contentType:'text/javascript',body:await readFile('public/xylem/text.panel.js')}); else await route.continue(); });
  try {
    await page.goto(`${B}/xylem/index.html#roulette`);
    await page.waitForSelector('#xNav [data-id="draw"]');
    await page.waitForTimeout(500);
    const base = await page.evaluate(() => window.__liveIntervals());   // the shell's own timers
    await page.click('#xNav [data-id="text"]');                         // import held
    await page.click('#xNav [data-id="draw"]');
    await page.waitForSelector('#dwState');
    await page.waitForTimeout(800);
    const withDraw = await page.evaluate(() => window.__liveIntervals());
    assert.ok(withDraw > base, 'draw panel started its interval');
    release();
    await page.waitForTimeout(800);
    assert.ok(held >= 1, 'text import was held');
    assert.equal(await page.evaluate(() => location.hash.split('?')[0]), '#draw');
    assert.equal(await page.$('#tPresets') !== null, false, 'stale Text panel must not replace Draw');
    assert.equal(await page.$('#dwState') !== null, true, 'Draw is still the mounted panel');
    await page.click('#xNav [data-id="roulette"]');
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => window.__liveIntervals()), base, 'no interval outlives its panel');
  } finally {
    release();
  }
});
