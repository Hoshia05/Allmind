// Browser regression tests for the review blockers of the unified overlay (feat/unified-overlay review, 2026-11-29).
// Start the mock first (`sh tools/dev/up.sh`), then: node tools/dev/test-overlay-fixes.mjs   (Playwright installed with --no-save)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const B = process.env.ALLMIND_URL || 'http://127.0.0.1:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, b = {}) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const state = () => fetch(`${B}/api/xylem/state`).then((r) => r.json());
const layerOf = async (id) => (await fetch(`${B}/api/xylem/overlay/layout`).then((r) => r.json())).layout.profiles.default.layers.find((l) => l.id === id);
const browser = await chromium.launch();
after(() => browser.close());

test('1: a layer selected in the list can be dragged even when draw (z60) covers it, and when it is hidden', async () => {
  await post('/api/xylem/overlay/reset', {});
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  try {
    await p.goto(`${B}/xylem#layout`);
    await p.locator('.lay-box[data-id="roulette"]').waitFor();
    const dragSelected = async (id) => {
      await p.locator(`.lay-row[data-id="${id}"] .nm`).click();
      const frame = p.locator('#lyFrame');
      await frame.scrollIntoViewIfNeeded();
      const bb = await frame.boundingBox();
      await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
      await p.mouse.down();
      await p.mouse.move(bb.x + bb.width / 2 + 60, bb.y + bb.height / 2 + 30, { steps: 5 });
      await p.mouse.up();
      await sleep(400);
    };
    const r0 = await layerOf('roulette'), d0 = await layerOf('draw');
    await dragSelected('roulette');
    const r1 = await layerOf('roulette'), d1 = await layerOf('draw');
    assert.notEqual(r1.x, r0.x, 'roulette moved');
    assert.equal(d1.x, d0.x, 'draw (on top) did not steal the drag');
    const q0 = await layerOf('pets');
    assert.equal(q0.visible, false);
    await dragSelected('pets');
    assert.notEqual((await layerOf('pets')).x, q0.x, 'a hidden layer selected in the list can be moved');
  } finally { await post('/api/xylem/overlay/reset', {}); await ctx.close(); }
});

test('2: a ?preview=1 draw layer never plays the voice', async () => {
  await post('/api/xylem/overlay/reset', {});
  const ctx = await browser.newContext();
  const count = (page) => page.evaluate(() => window.__plays || 0);
  const spy = () => {
    const orig = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { window.__plays = (window.__plays || 0) + 1; return orig.call(this).catch(() => {}); };
  };
  const live = await ctx.newPage(), prev = await ctx.newPage();
  await live.addInitScript(spy);
  await prev.addInitScript(spy);
  try {
    await live.goto(`${B}/xylem/overlay.html?only=draw`);
    await prev.goto(`${B}/xylem/overlay.html?only=draw&preview=1`);
    await sleep(1200);
    await post('/api/draw/tts-test', { text: '안녕하세요' });
    await sleep(1500);
    assert.ok(await count(live) >= 1, 'the live overlay speaks (sanity)');
    assert.equal(await count(prev), 0, 'the preview stays silent');
  } finally { await ctx.close(); }
});

test('3: ?only= reaches the server, so unlisted features stay off', async () => {
  await post('/api/xylem/overlay/reset', {});
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  try {
    await p.goto(`${B}/xylem/overlay.html?only=roulette`);
    await sleep(1200);
    const s = await state();
    assert.equal(s.overlays.roulette, 1);
    assert.equal(s.overlays.draw, 0, 'draw is not subscribed');
    assert.equal(s.overlays.text, 0, 'text is not subscribed');
  } finally { await ctx.close(); }
});

test('4: the dogfight panel saves its options on the server', async () => {
  const defaults = { lobby: 25, fighters: 4, boss: 0, board: true, help: true, weather: true };
  await post('/api/dogfight/mode', defaults);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  try {
    await p.goto(`${B}/xylem#dogfight`);
    await p.locator('#oLobby').waitFor();
    await p.fill('#oLobby', '40');
    await p.fill('#oFighters', '6');
    await p.fill('#oBoss', '3');
    await p.uncheck('#oWeather');
    await p.click('#dfOptSave');
    await sleep(600);
    const d = (await state()).dogfight;
    assert.deepEqual([d.lobby, d.fighters, d.boss, d.weather, d.board], [40, 6, 3, false, true]);
    assert.match(await p.locator('#dfUrl').textContent(), /lobby=40/, 'the old address builder still works');
    await p.reload();
    await p.locator('#oLobby').waitFor();
    await sleep(2500);
    assert.equal(await p.inputValue('#oLobby'), '40', 'the saved value is shown again');
  } finally { await post('/api/dogfight/mode', defaults); await ctx.close(); }
});

test('5: a reset right after a drag waits for the drag POSTs that are still on the wire', async () => {
  await post('/api/xylem/overlay/reset', {});
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  await p.route('**/api/xylem/overlay/layer', async (route) => { await sleep(700); await route.continue(); }); // a slow Wi-Fi
  try {
    await p.goto(`${B}/xylem#layout`);
    await p.locator('.lay-box[data-id="roulette"]').waitFor();
    await p.locator('.lay-row[data-id="roulette"] .nm').click();
    const frame = p.locator('#lyFrame');
    await frame.scrollIntoViewIfNeeded();
    const bb = await frame.boundingBox();
    await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await p.mouse.down();
    await p.mouse.move(bb.x + bb.width / 2 + 60, bb.y + bb.height / 2 + 30, { steps: 5 });
    await p.mouse.up();
    await sleep(120); // the first POST is now held up on the wire
    p.once('dialog', (d) => d.accept());
    await p.getByRole('button', { name: /전체 초기화/ }).click();
    await sleep(3000);
    const r = await layerOf('roulette');
    assert.equal(r.x, 560, 'the reset came last: the slow drag POST did not land after it');
  } finally { await post('/api/xylem/overlay/reset', {}); await ctx.close(); }
});
