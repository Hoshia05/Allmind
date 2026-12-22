// Ornaments, star and lights must be drawn where the tree puts them, also while their CSS animations run or hold.
// Needs Playwright; serves public/xylem itself, so no stack or port is used.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const PUB = new URL('../../public/xylem/', import.meta.url);
const HTML = `<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="host"></div>
<script type="module">
import { createTreeView, TREE_CSS, TREE_SLOTS } from '/christmas-tree.view.js';
const style = document.createElement('style'); style.textContent = TREE_CSS; document.head.append(style);
window.slots = TREE_SLOTS;
window.view = createTreeView(document.getElementById('host'));
// centre of an element in the tree's own 420×600 coordinates
window.centre = (sel) => [...document.querySelectorAll(sel)].map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
window.ready = true;
</script>`;

let browser, page;
before(async () => {
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 420, height: 600 } });
  await page.route('http://tree.test/**', async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!name) return route.fulfill({ contentType: 'text/html', body: HTML });
    return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL(name, PUB)) });
  });
  await page.goto('http://tree.test/');
  await page.waitForFunction(() => window.ready);
  await page.evaluate(() => window.view.setState({ star: true, ornaments: [{ id: 'a', slot: 0, icon: '공' }, { id: 'b', slot: 60, icon: '공' }] }));
});
after(async () => { await browser?.close(); });

const near = (got, want, slack, what) => assert.ok(Math.hypot(got[0] - want[0], got[1] - want[1]) <= slack, `${what} at ${got.map(Math.round)}, expected near ${want}`);

test('ornaments stay on their slots after the pop-in', async () => {
  await page.waitForTimeout(900);
  const slots = await page.evaluate(() => [window.slots[0], window.slots[60]]);
  const got = await page.evaluate(() => window.centre('.tree-ornament'));
  got.forEach((c, i) => near(c, [slots[i].x, slots[i].y], 8, `ornament ${i}`));
});

test('the lit star sits on top of the tree', async () => {
  await page.evaluate(() => window.view.triggerStar());
  await page.waitForTimeout(900);
  near((await page.evaluate(() => window.centre('.tree-star')))[0], [210, 94], 8, 'star');
});

test('twinkling lights pulse in place', async () => {
  const still = await page.evaluate(() => window.centre('.tree-light'));
  await page.evaluate(() => window.view.triggerTwinkle());
  await page.waitForTimeout(500);
  const lit = await page.evaluate(() => window.centre('.tree-light'));
  lit.forEach((c, i) => near(c, still[i].map(Math.round), 2, `light ${i}`));
  const orn = await page.evaluate(() => window.centre('.tree-ornament'));
  near(orn[0], await page.evaluate(() => [window.slots[0].x, window.slots[0].y]), 8, 'ornament during twinkle');
});
