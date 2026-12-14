// Playwright E2E for Xylem Poker QR Code Join + Provable Fairness Hash.
// Needs the mock up: sh tools/dev/up.sh && node --test tools/dev/test-poker-qr-fairness-ui.mjs
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';

const BASE = 'http://127.0.0.1:8080';
const PUB = 'http://127.0.0.1:8788';
const OUT = new URL('../../.dev/poker-logs/qr-fairness/', import.meta.url);
const shot = (name) => new URL(name, OUT).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const api = async (p, body) => (await fetch(`${BASE}${p}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();

// Minimal ISO/IEC 18004 Level-M SVG QR decoder for E2E verification of live DOM SVGs
const VERSION_TABLE = [
  null,
  { size: 21, totalCw: 26, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, align: [] },
  { size: 25, totalCw: 44, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, align: [6, 18] },
  { size: 29, totalCw: 70, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, align: [6, 22] },
  { size: 33, totalCw: 100, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, align: [6, 26] },
  { size: 37, totalCw: 134, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, align: [6, 30] },
  { size: 41, totalCw: 172, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, align: [6, 34] },
  { size: 45, totalCw: 196, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, align: [6, 22, 38] },
  { size: 49, totalCw: 242, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, align: [6, 24, 42] },
  { size: 53, totalCw: 292, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, align: [6, 26, 46] },
  { size: 57, totalCw: 346, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, align: [6, 28, 50] },
  { size: 61, totalCw: 404, ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51, align: [6, 30, 54] },
  { size: 65, totalCw: 466, ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37, align: [6, 32, 58] },
];

function maskFn(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function decodeQrSvg({ viewBox, d }) {
  const N = Number(viewBox.split(/\s+/)[2]);
  const quiet = 4;
  const size = N - quiet * 2;
  const version = (size - 17) / 4;
  const spec = VERSION_TABLE[version];
  assert.ok(spec, `unexpected QR size ${size}`);
  const mat = new Uint8Array(size * size);
  const re = /M(\d+) (\d+)h(\d+)v1h-(\d+)z/g;
  let m;
  while ((m = re.exec(d)) !== null) {
    const x = Number(m[1]) - quiet;
    const y = Number(m[2]) - quiet;
    const run = Number(m[3]);
    for (let dx = 0; dx < run; dx++) mat[y * size + (x + dx)] = 1;
  }
  const get = (r, c) => mat[r * size + c];
  const fmtCoords = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  let fmt = 0;
  for (const [r, c] of fmtCoords) fmt = (fmt << 1) | get(r, c);
  const mask = ((fmt ^ 0x5412) >> 10) & 0b111;

  const fn = new Uint8Array(size * size);
  const setFn = (r, c) => { if (r >= 0 && r < size && c >= 0 && c < size) fn[r * size + c] = 1; };
  for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) { setFn(r, c); setFn(r, size - 8 + c); setFn(size - 8 + r, c); }
  for (let i = 8; i < size - 8; i++) { setFn(6, i); setFn(i, 6); }
  setFn(4 * version + 9, 8);
  for (let i = 0; i < 9; i++) { setFn(8, i); setFn(i, 8); }
  for (let i = 0; i < 8; i++) setFn(8, size - 8 + i);
  for (let i = 0; i < 7; i++) setFn(size - 7 + i, 8);
  for (const ar of spec.align) for (const ac of spec.align) {
    if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 8) || (ar >= size - 8 && ac <= 8)) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) setFn(ar + dr, ac + dc);
  }
  if (version >= 7) for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) { setFn(size - 11 + j, i); setFn(i, size - 11 + j); }

  const bits = [];
  let dir = -1;
  let col = size - 1;
  while (col > 0) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = dir === -1 ? size - 1 - i : i;
      for (const c of [col, col - 1]) if (!fn[r * size + c]) bits.push(get(r, c) ^ (maskFn(mask, r, c) ? 1 : 0));
    }
    col -= 2;
    dir *= -1;
  }
  const cws = [];
  for (let i = 0; i + 8 <= bits.length && cws.length < spec.totalCw; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    cws.push(b);
  }
  const totalBlocks = spec.g1Blocks + spec.g2Blocks;
  const blocks = [];
  for (let i = 0; i < spec.g1Blocks; i++) blocks.push(new Array(spec.g1Data));
  for (let i = 0; i < spec.g2Blocks; i++) blocks.push(new Array(spec.g2Data));
  let idx = 0;
  for (let ci = 0; ci < Math.max(spec.g1Data, spec.g2Data); ci++) {
    for (let b = 0; b < totalBlocks; b++) if (ci < blocks[b].length) blocks[b][ci] = cws[idx++];
  }
  const dataBits = [];
  for (const b of blocks) for (const byte of b) for (let i = 7; i >= 0; i--) dataBits.push((byte >> i) & 1);
  const readBits = (off, n) => { let v = 0; for (let i = 0; i < n; i++) v = (v << 1) | dataBits[off + i]; return v; };
  const countBits = version <= 9 ? 8 : 16;
  const len = readBits(4, countBits);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = readBits(4 + countBits + i * 8, 8);
  return new TextDecoder().decode(out);
}

let savedLayout = null;
async function pokerLayer(visible) {
  const now = (await api('/api/xylem/overlay/layout')).layout;
  savedLayout ||= structuredClone(now);
  if (now.hiddenLayers?.includes('poker')) await api('/api/xylem/overlay/layer-global', { id: 'poker', hidden: false });
  for (const [profile, p] of Object.entries(now.profiles)) {
    for (const l of p.layers) {
      const patch = l.id === 'poker' ? { visible, x: 480, y: 576, w: 960, h: 480 } : { visible: false };
      await api('/api/xylem/overlay/layer', { id: l.id, profile, patch });
    }
  }
}
async function restoreLayout() {
  if (!savedLayout) return;
  for (const [profile, p] of Object.entries(savedLayout.profiles)) {
    for (const { id, visible, x, y, w, h } of p.layers) await api('/api/xylem/overlay/layer', { id, profile, patch: { visible, x, y, w, h } });
  }
  if (savedLayout.hiddenLayers?.includes('poker')) await api('/api/xylem/overlay/layer-global', { id: 'poker', hidden: true });
}

let browser;
after(async () => {
  await browser?.close();
  await api('/api/poker/stop', {}).catch(() => {});
  await restoreLayout().catch(() => {});
});

test('QR join & provable fairness E2E across overlay, panel, and team page', async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await api('/api/poker/stop', {});
  await pokerLayer(true);
  await api('/api/poker/public-url', { url: 'https://poker.example.com' });
  await api('/api/poker/settings', {
    settings: { betting: 'fixed', stack: 1000, sb: 10, bb: 20, voteSec: 5, hands: 2, endMode: 'hands', teamPage: true, showQr: true, notices: false, fallback: 'passive', friendTest: true },
  });

  browser = await chromium.launch();
  const externalReqs = [];
  const trackExternal = (page) => {
    page.on('request', (req) => {
      const u = req.url();
      if (!u.startsWith('http://127.0.0.1:') && !u.startsWith('data:') && !u.startsWith('blob:')) externalReqs.push(u);
    });
  };

  const overlayCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const overlayPage = await overlayCtx.newPage();
  trackExternal(overlayPage);
  await overlayPage.goto(`${BASE}/overlay`);

  const panelCtx = await browser.newContext({ viewport: { width: 1024, height: 900 } });
  const panelPage = await panelCtx.newPage();
  trackExternal(panelPage);
  await panelPage.goto(`${BASE}/xylem#poker`);
  await panelPage.locator('#pkStart').waitFor();

  // Start session
  await panelPage.locator('#pkStart').click();
  await panelPage.waitForFunction(() => document.querySelector('#pkLink')?.value?.includes('https://poker.example.com/'));
  const teamLink1 = await panelPage.locator('#pkLink').inputValue();
  const token1 = teamLink1.split('/').filter(Boolean).pop();

  // 1. Overlay QR bounding box, crisp SVG, no overflow, exact URL decode (fixed limit)
  const overlayQr = overlayPage.locator('.team-join-box svg');
  await overlayQr.waitFor();
  const box = await overlayQr.boundingBox();
  assert.ok(box && box.width >= 118 && box.height >= 118, `QR box >= 118px: ${JSON.stringify(box)}`);
  const svgData = await overlayQr.evaluate((el) => ({
    viewBox: el.getAttribute('viewBox'),
    d: el.querySelector('path')?.getAttribute('d') || '',
    bg: getComputedStyle(el.closest('.team-qr-wrap')).backgroundColor,
  }));
  assert.equal(decodeQrSvg(svgData), teamLink1);

  // Check zero overflow inside 960x480 hud-console
  const overflowFixed = await overlayPage.locator('.hud-console').evaluate((c) => c.scrollHeight > c.clientHeight + 1);
  assert.equal(overflowFixed, false, 'no overflow in fixed-limit overlay');
  await overlayPage.locator('.poker-layer').screenshot({ path: shot('overlay-qr-fixed.png') });

  // 2. Toggle #pkOverlayQr OFF -> overlay QR disappears while text link remains; toggle ON -> QR returns
  await panelPage.locator('#pkOverlayQr').click();
  await overlayPage.locator('.team-join-box svg').waitFor({ state: 'detached' });
  await overlayPage.locator('.team-link-box').waitFor();
  await panelPage.locator('#pkOverlayQr').click();
  await overlayPage.locator('.team-join-box svg').waitFor();

  // 3. Toggle teamPage OFF -> QR & link disappear; toggle ON -> rotated token URL decodes from overlay QR
  await panelPage.locator('#s_teamPage').uncheck();
  await overlayPage.locator('.team-join-box').waitFor({ state: 'detached' });
  await overlayPage.locator('.team-link-box').waitFor({ state: 'detached' });
  await panelPage.locator('#s_teamPage').check();
  await panelPage.waitForFunction((old) => {
    const v = document.querySelector('#pkLink')?.value || '';
    return v.includes('https://poker.example.com/') && v !== old;
  }, teamLink1);
  const teamLink2 = await panelPage.locator('#pkLink').inputValue();
  const token2 = teamLink2.split('/').filter(Boolean).pop();
  assert.notEqual(token2, token1, 'token rotated on teamPage OFF->ON');
  await overlayPage.locator('.team-join-url', { hasText: token2 }).waitFor();
  const svgData2 = await overlayQr.evaluate((el) => ({ viewBox: el.getAttribute('viewBox'), d: el.querySelector('path')?.getAttribute('d') || '' }));
  assert.equal(decodeQrSvg(svgData2), teamLink2);

  // 4. Panel QR preview on 1024x900 and 390x844 (collapsed by default)
  assert.equal(await panelPage.locator('#pkPanelQrBox').isHidden(), true, 'panel QR collapsed by default');
  await panelPage.locator('#pkPanelQrBtn').click();
  await panelPage.locator('#pkPanelQrBox svg').waitFor();
  const panelQrData = await panelPage.locator('#pkPanelQrBox svg').evaluate((el) => ({ viewBox: el.getAttribute('viewBox'), d: el.querySelector('path')?.getAttribute('d') || '' }));
  assert.equal(decodeQrSvg(panelQrData), teamLink2);
  await panelPage.locator('#pkPanelQrBox').screenshot({ path: shot('panel-qr.png') });
  await panelPage.setViewportSize({ width: 390, height: 844 });
  assert.equal(await panelPage.locator('#pkPanelQrBox svg').isVisible(), true);
  await panelPage.setViewportSize({ width: 1024, height: 900 });

  // 5. Team page live fairness + fold secrecy + showdown verify + offline ended verify
  const teamCtx = await browser.newContext({ viewport: { width: 420, height: 880 } });
  const teamPage = await teamCtx.newPage();
  teamPage.on('pageerror', (e) => console.error('TEAM PAGEERROR:', e));
  trackExternal(teamPage);
  await teamPage.goto(`${PUB}/${token2}/`);
  await teamPage.locator('.fairness-card').waitFor();

  const preflopText = await teamPage.locator('body').innerText();
  assert.ok(preflopText.includes('공정성 해시') && preflopText.includes('진행 중 (잠금)'));
  const commitMatch = (await teamPage.locator('.fairness-card').innerText()).match(/[0-9a-f]{12}/);
  assert.ok(commitMatch, '12-char short commit displayed');
  const commitShort1 = commitMatch[0];

  // Reload team page mid-hand -> same commit hash shown
  await teamPage.reload();
  await teamPage.locator('.fairness-card').waitFor();
  assert.ok((await teamPage.locator('.fairness-card').innerText()).includes(commitShort1));

  // Hand 1: Play to fold (Stan acts or team votes depending on button)
  const stanActFoldOrCall = async () => {
    const foldBtn = panelPage.locator('#pkTable button[data-act="fold"]');
    if (await foldBtn.count()) { await foldBtn.click(); return; }
    // Team to act first -> friend vote call, then Stan folds
    const callBtn = teamPage.locator('.friend-btn', { hasText: '콜' });
    if (await callBtn.count()) await callBtn.click();
    await panelPage.locator('#pkTable button[data-act="fold"]').waitFor({ timeout: 20000 });
    await panelPage.locator('#pkTable button[data-act="fold"]').click();
  };
  await stanActFoldOrCall();
  await teamPage.waitForFunction(() => document.body.innerText.includes('폴드 비공개'));
  const stanState = await api('/api/poker/stan');
  const stanCards = stanState.poker.view.me || [];
  assert.equal(stanCards.length, 2);

  // Advance to Hand 2 (between delay is 8s) and also test no-limit 6-option overlay layout
  await api('/api/poker/settings', { settings: { betting: 'nolimit', voteSec: 5 } });
  await teamPage.waitForFunction(() => document.body.innerText.includes('2 / 2번째 판'), null, { timeout: 15000 });

  // Wait for team vote in no-limit (6 options) and screenshot overlay
  if (await panelPage.locator('#pkTable button[data-act="call"]').count()) {
    await panelPage.locator('#pkTable button[data-act="call"]').click();
  }
  await overlayPage.locator('.vote-list.dense').waitFor({ timeout: 10000 });
  const overflowNl = await overlayPage.locator('.hud-console').evaluate((c) => c.scrollHeight > c.clientHeight + 1);
  assert.equal(overflowNl, false, 'no overflow in no-limit 6-option overlay');
  await overlayPage.locator('.poker-layer').screenshot({ path: shot('overlay-qr-nolimit.png') });

  // Play Hand 2 to showdown -> session ends (hands: 2)
  for (let guard = 0; guard < 40; guard++) {
    const st = (await api('/api/poker/stan')).poker.view;
    if (st.phase === 'ended' || st.phase === 'idle') break;
    if (st.legal) {
      const act = st.legal.actions.includes('check') ? 'check' : 'call';
      await panelPage.locator(`#pkTable button[data-act="${act}"]`).click();
    } else if (st.vote && (await teamPage.locator('.friend-btn').count())) {
      const chk = teamPage.locator('.friend-btn', { hasText: '체크' });
      if (await chk.count()) await chk.click();
      else await teamPage.locator('.friend-btn', { hasText: '콜' }).click();
      await teamPage.waitForTimeout(300);
    }
    await teamPage.waitForTimeout(500);
  }

  // Wait for ended screen on team page (port 8788 stops) and QR gone on overlay
  await teamPage.waitForFunction(() => document.body.innerText.includes('세션이 끝났어요'), null, { timeout: 15000 });
  await overlayPage.locator('.team-join-box').waitFor({ state: 'detached' });

  // Verify ALL hands offline on ended screen (including unlocked fold hand 1!)
  const verifyAllBtn = teamPage.locator('.fairness-verify-all');
  await verifyAllBtn.waitFor();
  await verifyAllBtn.click();
  await teamPage.waitForFunction(() => (document.body.innerText.match(/일치 확인/g) || []).length >= 2);
  await teamPage.screenshot({ path: shot('team-ended-fairness.png'), fullPage: true });

  assert.deepEqual(externalReqs, [], `zero external requests allowed, got: ${externalReqs.join(', ')}`);

  await overlayCtx.close();
  await panelCtx.close();
  await teamCtx.close();
});
