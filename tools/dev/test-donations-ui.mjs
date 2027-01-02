// 후원 popover in the top bar + 채팅/영상 후원 switches on the phone 홈 tab, headless, against the mock.
//   node tools/dev/test-donations-ui.mjs     starts and stops the mock itself, once per phase (Playwright: npm install --no-save playwright)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const base = 'http://127.0.0.1:8080/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mockLog = () => { try { return fs.readFileSync(path.join(ROOT, '.dev/mock.log'), 'utf8'); } catch { return ''; } };
const puts = (type) => (mockLog().match(new RegExp(`PUT [^\\n]*"donationType":"${type}"`, 'g')) || []).length;
const ctl = (qs) => new Promise((resolve, reject) => http.get(`http://127.0.0.1:9222/mock/remote?${qs}`, (r) => { r.resume(); r.on('end', resolve); }).on('error', reject));
const up = (...env) => assert.equal(spawnSync('sh', ['tools/dev/up.sh', ...env], { cwd: ROOT, stdio: 'ignore' }).status, 0, 'up.sh failed');
const down = () => spawnSync('sh', ['tools/dev/down.sh'], { cwd: ROOT, stdio: 'ignore' });

const browser = await chromium.launch();
const open = async (width = 1366) => {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof S !== 'undefined' && S?.remote?.connected, null, { timeout: 15000 });
  return page;
};
const waitText = (page, t) => page.waitForFunction((t) => document.getElementById('remoteBtn').textContent === t, t, { timeout: 8000 });
const phone = (page) => page.evaluate(() => { document.body.classList.add('phone-mode'); document.getElementById('homePanel').hidden = false; });
const click = (page, sel) => page.evaluate((sel) => document.querySelector(sel).click(), sel);

try {
  // ---------- phase 1: state known ----------
  up();
  let page = await open();
  await page.waitForFunction(() => S.remote.donations?.chat === true && S.remote.donations?.video === true, null, { timeout: 15000 });
  const btn = page.locator('#remoteBtn');
  const text = () => btn.textContent();

  // every switch has an accessible name: its aria-labelledby points at the visible 채팅 후원 / 영상 후원
  for (const [id, name] of [['donChat', '채팅 후원'], ['donVideo', '영상 후원'], ['homeDonChat', '채팅 후원'], ['homeDonVideo', '영상 후원']]) {
    const got = await page.evaluate((id) => { const i = document.getElementById(id); const n = document.getElementById(i.getAttribute('aria-labelledby') || ''); return n ? n.textContent.trim() : null; }, id);
    assert.equal(got, name, `#${id} accessible name`);
  }

  assert.equal(await text(), '후원');
  assert.ok(!(await btn.evaluate((e) => e.classList.contains('don-warn'))), 'quiet while everything is on');
  assert.ok(await page.locator('#donPop').isHidden());

  await btn.click();
  assert.ok(await page.locator('#donPop').isVisible(), 'popover opens');
  assert.ok(await page.locator('#donChat').isChecked() && await page.locator('#donVideo').isChecked());
  assert.ok(await page.locator('#donPop button[data-don]').first().isHidden(), 'known state shows switches, not 켜기/끄기');
  await page.mouse.click(5, 450);
  assert.ok(await page.locator('#donPop').isHidden(), 'closes on outside click');
  await btn.click();
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#donPop').isHidden(), 'closes on Escape');

  await btn.click();
  await page.locator('#donChatRow label').click({ force: true });
  await waitText(page, '후원 · 채팅 OFF');
  assert.ok(await btn.evaluate((e) => e.classList.contains('don-warn')), 'highlighted while 채팅 후원 is off');
  assert.ok(!(await page.locator('#donChat').isChecked()));
  await page.locator('#donVideoRow label').click({ force: true });
  await waitText(page, '후원 · OFF');
  await phone(page);
  assert.ok(!(await page.locator('#homeDonChat').isChecked()) && !(await page.locator('#homeDonVideo').isChecked()), 'phone switches follow the state');
  await click(page, '#homeDonVideo');
  await waitText(page, '후원 · 채팅 OFF');
  await click(page, '#homeDonChat');
  await waitText(page, '후원');

  await page.evaluate(() => document.body.classList.remove('phone-mode'));
  if (await page.locator('#donPop').isHidden()) await btn.click();
  await click(page, '#donPopPause');
  await waitText(page, '후원 · 정지중');
  await click(page, '#donPopPause');
  await waitText(page, '후원');
  assert.equal(await page.locator('#rcSkip').isVisible() && await page.locator('#rcPause').isVisible() && await page.locator('#rcStop').isVisible(), true, 'viewer toolbar buttons stay');

  // rapid second tap while the PUT is in flight: one request only, and the control is locked meanwhile (popover and phone 홈 tab)
  await ctl('putDelay=1500');
  for (const where of ['popover', 'phone']) {
    if (where === 'phone') await phone(page);
    const [sel, other] = where === 'popover' ? ['#donChat', '#homeDonChat'] : ['#homeDonChat', '#donChat'];
    const before = puts('CHAT');
    await page.evaluate((sel) => { const i = document.querySelector(sel); i.click(); i.click(); i.click(); }, sel);
    await page.waitForFunction((sel) => document.querySelector(sel).disabled, other, { timeout: 2000 });
    assert.ok(await page.locator(sel).isDisabled() && await page.locator(other).isDisabled(), `${where}: both CHAT controls locked while the PUT is in flight`);
    assert.ok(!(await page.locator('#donVideo').isDisabled()), 'the other type stays usable');
    await sleep(300);
    assert.equal(puts('CHAT') - before, 1, `${where}: a rapid second tap sent a duplicate PUT`);
    await page.waitForFunction((sel) => !document.querySelector(sel).disabled, sel, { timeout: 6000 });
    await sleep(100);
    await click(page, sel); // flip back, one more request
    await page.waitForFunction((sel) => !document.querySelector(sel).disabled, sel, { timeout: 6000 });
  }
  await ctl('putDelay=0');
  await page.evaluate(() => document.body.classList.remove('phone-mode'));

  // the longest badge must not overflow the live bar or change its height
  await page.evaluate(() => { document.getElementById('remoteBtn').textContent = '후원 · 영도 OFF'; });
  for (const width of [1920, 1366, 1024, 820]) {
    await page.setViewportSize({ width, height: 900 });
    const o = await page.evaluate(() => { const b = document.getElementById('livebar'); return b.scrollWidth - b.clientWidth; });
    assert.ok(o <= 0, `${width}px: live bar overflows by ${o}px`);
  }
  await page.close();
  down();

  // ---------- phase 2: state unknown (GET 404), desktop popover ----------
  up('MOCK_DONATION_GET=404');
  page = await open();
  await sleep(1500);
  assert.equal(await page.evaluate(() => S.remote.donations.chat), null);
  await page.locator('#remoteBtn').click();
  assert.ok(await page.locator('#donChatRow label').isHidden() && await page.locator('#donVideoRow label').isHidden(), 'unknown state is not drawn as an ON switch');
  assert.match(await page.locator('#donChatState').textContent(), /확인 안 됨/);
  for (const [t, on] of [['CHAT', 1], ['CHAT', 0], ['VIDEO', 1], ['VIDEO', 0]]) {
    assert.ok(await page.locator(`#donPop button[data-don="${t}"][data-on="${on}"]`).isVisible(), `popover: ${t} ${on ? '켜기' : '끄기'} visible`);
  }

  for (const [row, name, state] of [["donChatRow","채팅 후원","donChatState"],["donVideoRow","영상 후원","donVideoState"]]) {
    const n = page.locator(`#${row} .don-name`), st = page.locator(`#${state}`);
    assert.ok(await n.isVisible() && (await n.textContent()).trim() === name, `${name} stays visible in the unknown state`);
    assert.ok(await st.isVisible() && /확인 안 됨/.test(await st.textContent()), `${name}: 확인 안 됨 is visible`);
    const box = await page.locator(`#${row}`).boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0);
  }
  const c0 = puts('CHAT'), v0 = puts('VIDEO');
  await page.locator('#donPop button[data-don="CHAT"][data-on="1"]').click(); // first tap, ON
  await page.waitForFunction(() => { const i = document.getElementById('donChat'); return !i.closest('label').hidden && i.checked === true && !i.disabled; });
  assert.ok(await page.locator('#donChatRow label').isVisible() && await page.locator('#donChat').isChecked(), 'known now: a normal switch, ON');
  await page.locator('#donPop button[data-don="VIDEO"][data-on="0"]').click(); // first tap, OFF
  await page.waitForFunction(() => { const i = document.getElementById('donVideo'); return !i.closest('label').hidden && i.checked === false && !i.disabled; });
  assert.ok(await page.locator('#donVideoRow label').isVisible() && !(await page.locator('#donVideo').isChecked()), 'known now: a normal switch, OFF');
  assert.equal(puts('CHAT') - c0, 1);
  assert.equal(puts('VIDEO') - v0, 1);
  assert.match(mockLog(), /"donationType":"CHAT","active":true/);
  assert.match(mockLog(), /"donationType":"VIDEO","active":false/);
  await page.close();
  down();

  // ---------- phase 3: state unknown, phone 홈 tab (the other action on each type) ----------
  up('MOCK_DONATION_GET=404');
  page = await open();
  await sleep(1500);
  await phone(page);
  assert.ok(await page.locator('#homeDonChatRow label').isHidden() && await page.locator('#homeDonVideoRow label').isHidden(), 'phone: unknown state is not drawn as an ON switch');
  for (const [t, on] of [['CHAT', 1], ['CHAT', 0], ['VIDEO', 1], ['VIDEO', 0]]) {
    assert.ok(await page.locator(`#homePanel button[data-don="${t}"][data-on="${on}"]`).isVisible(), `phone: ${t} ${on ? '켜기' : '끄기'} visible`);
  }

  for (const [row, name, state] of [["homeDonChatRow","채팅 후원","homeDonChatState"],["homeDonVideoRow","영상 후원","homeDonVideoState"]]) {
    const n = page.locator(`#${row} .don-name`), st = page.locator(`#${state}`);
    assert.ok(await n.isVisible() && (await n.textContent()).trim() === name, `${name} stays visible in the unknown state`);
    assert.ok(await st.isVisible() && /확인 안 됨/.test(await st.textContent()), `${name}: 확인 안 됨 is visible`);
    const box = await page.locator(`#${row}`).boundingBox();
    assert.ok(box && box.width > 0 && box.height > 0);
  }
  await click(page, '#homePanel button[data-don="CHAT"][data-on="0"]');
  await page.waitForFunction(() => { const i = document.getElementById('homeDonChat'); return !i.closest('label').hidden && i.checked === false && !i.disabled; });
  await click(page, '#homePanel button[data-don="VIDEO"][data-on="1"]');
  await page.waitForFunction(() => { const i = document.getElementById('homeDonVideo'); return !i.closest('label').hidden && i.checked === true && !i.disabled; });
  assert.ok(await page.locator('#homeDonChatRow label').isVisible() && !(await page.locator('#homeDonChat').isChecked()));
  assert.ok(await page.locator('#homeDonVideoRow label').isVisible() && await page.locator('#homeDonVideo').isChecked());
  await waitText(page, '후원 · 채팅 OFF');
  assert.ok(await page.locator('#homeDonChatState').isHidden() && await page.locator('#homeDonVideoState').isHidden(), 'phone: 확인 안 됨 disappears once known');
  assert.ok(await page.locator('#homeDonChatRow .don-name').isVisible());
  await page.close();

  console.log('donation popover UI: all checks passed (mock only)');
} finally {
  try {
    await browser.close();
  } finally {
    down();
  }
}
