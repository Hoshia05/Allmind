// 주루마블판 overlay layer in headless Chromium, mounted the way overlay.js does it, fed by the real controller.
// Needs Playwright (see tools/dev/README.md); serves public/xylem itself, so no stack or port is used.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { Jurumarble } from '../../modules/xylem/jurumarble.js';

const PUB = new URL('../../public/xylem/', import.meta.url);
const HTML = `<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="host" style="width:1920px;height:1080px"></div>
<script type="module">
import { mount } from '/jurumarble.layer.js';
window.frames_ = 0;
const raf = window.requestAnimationFrame.bind(window);
window.requestAnimationFrame = (fn) => raf((t) => { window.frames_++; fn(t); });
const handlers = {};
window.size = { w: 1920, h: 1080 };
const root = document.getElementById('host').attachShadow({ mode: 'open' });
window.layer = mount(root, { size: window.size, fit: 'contain', opts: {}, on: (e, fn) => { handlers[e] = fn; return () => {}; } });
window.send = (s) => handlers.state(s);
window.q = (sel) => root.querySelector(sel);
window.ready = true;
</script>`;

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

async function open() {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.route('http://layer.test/**', async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!name) return route.fulfill({ contentType: 'text/html', body: HTML });
    return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(name, PUB)) });
  });
  await page.goto('http://layer.test/');
  await page.waitForFunction(() => window.ready);
  return page;
}

// rng 0 → every die is 1 (double), rng 0.5 → 4
function game(rng = () => 0.5) {
  const channel = () => ({ send() {}, size: 0 });
  const jm = new Jurumarble({ pack: { channel }, load: () => null, save() {}, rng, log() {} });
  jm.startGame();
  return jm;
}
const send = (page, jm) => page.evaluate((s) => window.send(s), jm.overlayView());

test('dice settle on the rolled values after the tumble', async () => {
  const page = await open();
  const jm = game();
  await send(page, jm);
  jm.rollDice(); // 4 + 4
  await send(page, jm);
  await page.waitForTimeout(1500);
  assert.equal(await page.evaluate(() => window.q('.jm-die.rolling') === null), true, 'a die is still in the rolling pose');
  assert.deepEqual(await page.evaluate(() => [...window.q('.jm-dice-row').children].map((d) => d.children.length)), [4, 4]);
  jm.dispose(); await page.close();
});

test('the result of a roll stays off screen until the dice stop', async () => {
  const page = await open();
  const jm = game();
  await send(page, jm);
  const sideBefore = await page.evaluate(() => window.q('.jm-side').innerHTML);
  jm.rollDice(); // tile 8
  await send(page, jm);
  await page.waitForTimeout(200);
  const during = await page.evaluate(() => ({
    banner: window.q('.jm-center .jm-banner')?.textContent ?? null,
    card: window.q('.jm-center .jm-card')?.textContent ?? null,
    vote: window.q('.jm-center .jm-vote')?.textContent ?? null,
    side: window.q('.jm-side').innerHTML,
  }));
  assert.deepEqual(during, { banner: null, card: null, vote: null, side: sideBefore });
  await page.waitForTimeout(1300);
  assert.equal(await page.evaluate(() => !!window.q('.jm-center .jm-banner')), true);
  jm.dispose(); await page.close();
});

test('a layer shown in the middle of a game does not replay the last roll', async () => {
  const page = await open();
  const jm = game();
  jm.rollDice();
  await send(page, jm);
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => window.q('.jm-die.rolling') === null), true);
  assert.equal(await page.evaluate(() => !!window.q('.jm-center .jm-banner')), true);
  jm.dispose(); await page.close();
});

test('after a piece passes the start line the layer goes idle again', async () => {
  const page = await open();
  const jm = game();
  jm.engine.state.players[0].pos = 24;
  await send(page, jm);
  jm.rollDice(); // 24 + 8 → tile 4
  await send(page, jm);
  await page.waitForTimeout(2500);
  const a = await page.evaluate(() => window.frames_);
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => window.frames_) - a, 0, 'frames keep being requested');
  jm.dispose(); await page.close();
});

test('the vote countdown runs without new votes, and stops while paused', async () => {
  const page = await open();
  const jm = game();
  jm.chat = null;
  await send(page, jm);
  jm.penaltyQueue.add('v1', 'v', '윙크 3번 하기');
  jm.engine.state.players[0].pos = jm.engine.state.board.tiles.findIndex((t) => t.type === 'penalty') - 8 + 28;
  jm.engine.state.players[0].pos %= 28;
  jm.rollDice();
  assert.ok(jm.overlayView().vote, 'no vote opened');
  await send(page, jm);
  const head = () => page.evaluate(() => window.q('.jm-vote-head span:last-child').textContent);
  await page.waitForTimeout(1200);
  const first = parseInt(await head(), 10);
  await page.waitForTimeout(2100);
  assert.ok(parseInt(await head(), 10) <= first - 1, `countdown stayed at ${await head()}`);
  jm.pause();
  await send(page, jm);
  const held = await head();
  assert.match(held, /일시정지/);
  await page.waitForTimeout(1200);
  assert.equal(await head(), held);
  jm.dispose(); await page.close();
});

test('resizing the layer in 배치 rescales the board', async () => {
  const page = await open();
  const jm = game();
  await send(page, jm);
  await page.evaluate(() => { window.size.w = 960; window.size.h = 540; window.layer.resize?.(); });
  assert.equal(Math.round(await page.evaluate(() => window.q('.jm-root').getBoundingClientRect().width)), 960);
  jm.dispose(); await page.close();
});

test('a !벌칙 suggestion does not flip the chance card again', async () => {
  const page = await open();
  const jm = game();
  await send(page, jm);
  jm.engine.drawChanceCard();
  jm.engine.state.activeVote = null;
  await send(page, jm);
  await page.waitForTimeout(700);
  jm.penaltyQueue.add('v1', 'v', '윙크 3번 하기');
  await send(page, jm);
  assert.equal(await page.evaluate(() => !!window.q('.jm-card')), true);
  assert.equal(await page.evaluate(() => !!window.q('.jm-card.chance-flip')), false);
  jm.dispose(); await page.close();
});
