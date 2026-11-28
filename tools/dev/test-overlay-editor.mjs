// Browser check for the C2b layout editor. Start the mock first with `sh tools/dev/up.sh`, then run:
//   node tools/dev/test-overlay-editor.mjs
// Requires Playwright to be available in the local development environment.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = process.env.ALLMIND_TEST_URL || 'http://127.0.0.1:8080';
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
let original;

try {
  const layoutRes = await page.request.get(`${base}/api/xylem/overlay/layout`);
  assert.equal(layoutRes.status(), 200, 'layout endpoint should be available');
  const layoutDoc = await layoutRes.json();
  assert.equal(layoutDoc.ok, true);
  original = layoutDoc.layout.profiles[layoutDoc.layout.activeProfile].layers.find((layer) => layer.id === 'draw');
  assert.ok(original, 'draw layer should exist in the contract fixture');

  await page.goto(`${base}/xylem#layout`);
  await page.locator('.lay-box[data-id="draw"]').waitFor();
  await page.locator('.lay-row[data-id="draw"] .nm').click(); // the selected layer's frame takes the drag, so select draw first
  const box = page.locator('.lay-box[data-id="draw"]');
  const rect = await box.boundingBox();
  assert.ok(rect && rect.width > 0, 'editor should render the draw bounding box');

  const save = page.waitForResponse((response) =>
    response.url().endsWith('/api/xylem/overlay/layer') && response.request().method() === 'POST');
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2 + 32, rect.y + rect.height / 2 + 16, { steps: 4 });
  await page.mouse.up();
  const saveResponse = await save;
  assert.equal(saveResponse.status(), 200, 'drag should save through the layer API');
  const saved = await saveResponse.json();
  assert.equal(saved.ok, true);
  assert.ok(saved.layer.x !== original.x || saved.layer.y !== original.y, 'drag should change saved coordinates');

  await page.reload();
  await page.locator('.lay-box[data-id="draw"]').waitFor();
  const roundTripRes = await page.request.get(`${base}/api/xylem/overlay/layout`);
  const roundTrip = await roundTripRes.json();
  const persisted = roundTrip.layout.profiles[roundTrip.layout.activeProfile].layers.find((layer) => layer.id === 'draw');
  assert.equal(persisted.x, saved.layer.x, 'X should survive panel reload');
  assert.equal(persisted.y, saved.layer.y, 'Y should survive panel reload');
  console.log('overlay editor: 1 drag/save/reload round-trip passed');
} finally {
  if (original) {
    const { x, y, w, h, z, visible, opacity, locked, fit } = original;
    await page.request.post(`${base}/api/xylem/overlay/layer`, {
      data: { id: 'draw', patch: { x, y, w, h, z, visible, opacity, locked, fit } },
    }).catch(() => {});
  }
  await browser.close();
}
