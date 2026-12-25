// Live bar layout: a warn/bad stream-health chip must not change the bar's line count (0.54.2).
// Wide screens (>= 1760 px) stay on one line and nothing overflows; narrower ones keep the same height for ok/warn/bad.
// Run with the mock up: sh tools/dev/up.sh && node tools/dev/test-livebar.mjs   (Playwright: npm install --no-save playwright)
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = 'http://127.0.0.1:8080/';
const health = {
  ok: { live: true, level: 'ok', kbps: 6000, dropPct: 0, dropTotal: 0, dropTotalPct: 0, encPct: 0, renPct: 0 },
  warn: { live: true, level: 'warn', kbps: 6000, dropPct: 1.2, dropTotal: 0, dropTotalPct: 0, encPct: 3, renPct: 4 },
  bad: { live: true, level: 'bad', kbps: 6000, dropPct: 12.5, dropTotal: 0, dropTotalPct: 0, encPct: 15, renPct: 22, reconnecting: true },
};
const browser = await chromium.launch();
try {
  for (const width of [1920, 1882, 1760, 1759, 1366, 1024, 820]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof renderHealth === 'function');
    const r = await page.evaluate((health) => {
      document.getElementById('markGrp').hidden = false; // the busiest live bar: recording + long title
      document.getElementById('liveTitle').textContent = '합방 전에 트릭컬 스토리 보기 — 오늘은 길게 이야기해요';
      const bar = document.getElementById('livebar');
      const out = {};
      for (const [k, h] of Object.entries(health)) {
        renderHealth(h);
        out[k] = { h: bar.getBoundingClientRect().height, over: bar.scrollWidth - bar.clientWidth };
      }
      out.scLive = !document.getElementById('scBtn').hidden;
      renderHealth({ live: false });
      out.scOffAir = !document.getElementById('scBtn').hidden;
      return out;
    }, health);
    assert.equal(r.warn.h, r.ok.h, `${width}px: warn changed the live bar height`);
    assert.equal(r.bad.h, r.ok.h, `${width}px: bad changed the live bar height`);
    assert.deepEqual([r.scLive, r.scOffAir], [false, true], `${width}px: 소리 확인 shows only off air`);
    for (const k of Object.keys(health)) assert.ok(r[k].over <= 0, `${width}px ${k}: live bar overflows by ${r[k].over}px`);
    if (width >= 1760) assert.ok(r.ok.h < 60, `${width}px: live bar should be one line`);
    console.log(`ok ${width}px`, JSON.stringify(r));
    await page.close();
  }
} finally {
  await browser.close();
}
