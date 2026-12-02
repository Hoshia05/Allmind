// 텍스트 panel regression: opening the panel repeatedly must not stack event listeners (needs the mock: `sh tools/dev/up.sh`, Playwright).
//   node --test tools/dev/test-text-panel.mjs
// Bug (0.57.0): Xylem mounts every panel into the same #xBody, and a panel's listeners on that element outlived unmount(), so each visit added
// another copy of the click/input handlers. Clicking a preset in 스타일 모음 then fired one write per visit, the stale copies against boxes the
// panel had since deleted → a stack of 「그 텍스트 상자가 없어요」 toasts.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const B = process.env.ALLMIND_URL || 'http://127.0.0.1:8080';
const post = (p, b = {}) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const state = () => fetch(`${B}/api/xylem/state`).then((r) => r.json());
let browser;
after(async () => { await browser?.close(); });

test('applying a style preset writes once to the selected box and shows one toast, however often the panel was opened', async () => {
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('dialog', (d) => d.accept());
  const writes = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/api/text/')) writes.push(`${r.url().replace(B, '')} ${r.postData()}`); });
  const extra = await post('/api/text/add', {});
  try {
    await page.goto(`${B}/xylem/index.html#text`);
    await page.waitForSelector('#tPresets .preset');
    const visit = async () => { await page.click('#xNav [data-id="roulette"]'); await page.click('#xNav [data-id="text"]'); await page.waitForSelector('#tPresets .preset'); };
    await page.click(`#tTabs [data-box="${extra.box.id}"]`);       // the first mount now holds the extra box as its selection
    await visit();
    await page.click(`#tTabs [data-box="${extra.box.id}"]`);
    await page.click('#tDel');                                        // delete it from the latest mount
    await page.waitForFunction((i) => ![...document.querySelectorAll('#tTabs [data-box]')].some((b) => b.dataset.box === i), extra.box.id);
    for (let i = 0; i < 4; i++) await visit();
    await page.click('#tTabs [data-box="1"]');
    writes.length = 0;
    const names = await page.$$eval('#tPresets .preset > span:first-child', (e) => e.map((x) => x.textContent));
    await page.click(`#tPresets [data-p="${names.indexOf('네온')}"]`);
    await page.waitForTimeout(1200);
    const toasts = await page.$$eval('#xToasts > *', (e) => e.map((x) => x.textContent));
    assert.deepEqual(toasts, ['"네온" 스타일'], 'one success toast and no errors');
    assert.equal(writes.filter((w) => w.includes('/api/text/set')).length, 1, `one write, got: ${writes.join(' | ')}`);
    assert.ok(writes.every((w) => w.includes('"id":"1"')), 'only the selected box is written');
  } finally {
    await post('/api/text/remove', { id: extra.box.id }).catch(() => {});
  }
});
