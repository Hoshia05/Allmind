// 후원 popover in the top bar + 채팅/영상 후원 switches on the phone 홈 tab, headless, against the mock.
// Run with the mock up: sh tools/dev/up.sh && node tools/dev/test-donations-ui.mjs   (Playwright: npm install --no-save playwright)
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = 'http://127.0.0.1:8080/';
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => S?.remote?.connected && S.remote.donations?.chat === true && S.remote.donations?.video === true, null, { timeout: 15000 });
  const btn = page.locator('#remoteBtn');
  const text = () => btn.textContent();
  const waitText = (t) => page.waitForFunction((t) => document.getElementById('remoteBtn').textContent === t, t, { timeout: 8000 });

  assert.equal(await text(), '후원');
  assert.ok(!(await btn.evaluate((e) => e.classList.contains('don-warn'))), 'quiet while everything is on');
  assert.ok(await page.locator('#donPop').isHidden());

  await btn.click();
  assert.ok(await page.locator('#donPop').isVisible(), 'popover opens');
  assert.ok(await page.locator('#donChat').isChecked() && await page.locator('#donVideo').isChecked());
  await page.mouse.click(5, 450);
  assert.ok(await page.locator('#donPop').isHidden(), 'closes on outside click');
  await btn.click();
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#donPop').isHidden(), 'closes on Escape');

  await btn.click();
  await page.locator('#donChatRow').click({ force: true });
  await waitText('후원 · 채팅 OFF');
  assert.ok(await btn.evaluate((e) => e.classList.contains('don-warn')), 'highlighted while 채팅 후원 is off');
  assert.ok(!(await page.locator('#donChat').isChecked()));
  await page.locator('#donVideoRow').click({ force: true });
  await waitText('후원 · OFF');
  // the phone 홈 tab shows the same state and flips it too
  await page.evaluate(() => { document.body.classList.add('phone-mode'); document.getElementById('homePanel').hidden = false; });
  assert.ok(!(await page.locator('#homeDonChat').isChecked()) && !(await page.locator('#homeDonVideo').isChecked()), 'phone switches follow the state');
  await page.evaluate(() => document.getElementById('homeDonVideoRow').querySelector('input').click());
  await waitText('후원 · 채팅 OFF');
  await page.evaluate(() => document.getElementById('homeDonChatRow').querySelector('input').click());
  await waitText('후원');

  await page.evaluate(() => document.body.classList.remove('phone-mode'));
  if (await page.locator('#donPop').isHidden()) await btn.click();
  await page.evaluate(() => document.getElementById('donPopPause').click());
  await waitText('후원 · 정지중');
  await page.evaluate(() => document.getElementById('donPopPause').click());
  await waitText('후원');
  assert.equal(await page.locator('#rcSkip').isVisible() && await page.locator('#rcPause').isVisible() && await page.locator('#rcStop').isVisible(), true, 'viewer toolbar buttons stay');

  // the longest badge must not overflow the live bar or change its height
  await page.evaluate(() => { document.getElementById('remoteBtn').textContent = '후원 · 영도 OFF'; });
  for (const width of [1920, 1366, 1024, 820]) {
    await page.setViewportSize({ width, height: 900 });
    const o = await page.evaluate(() => { const b = document.getElementById('livebar'); return b.scrollWidth - b.clientWidth; });
    assert.ok(o <= 0, `${width}px: live bar overflows by ${o}px`);
  }
  console.log('donation popover UI: all checks passed (mock only)');
} finally {
  await browser.close();
}
