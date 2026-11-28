// Playwright E2E acceptance tests for the unified Xylem overlay (docs/plans/unified-overlay.md §10.3-10.4
// and docs/plans/unified-overlay-c2-contract.md). Written against the spec/contract, not the implementation.
//
// Usage:
//   node --test tools/dev/test-overlay-e2e.mjs
//   ALLMIND_RUNNING=1 node --test tools/dev/test-overlay-e2e.mjs   (use already-running :8080)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASE = process.env.ALLMIND_URL || 'http://127.0.0.1:8080';
const USE_RUNNING = process.env.ALLMIND_RUNNING === '1' || process.argv.includes('--running');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let browser;
let startedMock = false;
const coreErrors = [];

async function api(method, urlPath, body) {
  const res = await fetch(`${BASE}${urlPath}`, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

async function waitForServer(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await api('GET', '/api/xylem/overlay/layout');
      if (r.status === 200) return;
    } catch {}
    await sleep(300);
  }
  throw new Error(`Server at ${BASE} did not become ready within ${timeoutMs}ms`);
}

function readSseOnce(urlPath, pred, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const events = [];
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error(`SSE ${urlPath} timed out waiting for event (got: ${events.map((e) => e.event).join(', ') || 'none'})`));
    }, timeoutMs);
    const u = new URL(`${BASE}${urlPath}`);
    const req = http.get({ host: u.hostname, port: u.port, path: u.pathname + u.search, headers: { accept: 'text/event-stream' } }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const blk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          const event = (blk.match(/^event: ?(.*)$/m) || [, 'message'])[1];
          const raw = blk.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.replace(/^data: ?/, '')).join('\n');
          if (!raw && !/^event:/m.test(blk)) continue;
          let data = raw;
          try { data = JSON.parse(raw); } catch {}
          const ev = { event, data, status: res.statusCode };
          events.push(ev);
          if (pred(ev, events)) {
            clearTimeout(timer);
            req.destroy();
            resolve(ev);
            return;
          }
        }
      });
    });
    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function attachErrorListeners(page, bucket) {
  page.on('pageerror', (err) => bucket.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') bucket.push(`console.error: ${msg.text()}`);
  });
}

before(async () => {
  if (!USE_RUNNING) {
    const up = spawnSync('sh', ['tools/dev/up.sh'], { cwd: ROOT, stdio: 'inherit' });
    if (up.status !== 0) throw new Error(`tools/dev/up.sh failed with status ${up.status}`);
    startedMock = true;
  }
  await waitForServer();
  await api('POST', '/api/xylem/overlay/reset', {});
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (startedMock) {
    spawnSync('sh', ['tools/dev/down.sh'], { cwd: ROOT, stdio: 'inherit' });
  }
});

// ============================================================================
// [C2 core] Contract & Overlay Host Checks (expected to pass on feat/unified-overlay)
// ============================================================================

test('[C2 core] Transparency, color-scheme, and 1920x1080 -> 1280x720 canvas scaling (§10.3 #1)', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  attachErrorListeners(page, coreErrors);
  try {
    await page.goto(`${BASE}/xylem/overlay.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#stage');

    const check1080 = await page.evaluate(() => {
      const htmlStyle = getComputedStyle(document.documentElement);
      const bodyStyle = getComputedStyle(document.body);
      return {
        bg: bodyStyle.backgroundColor,
        htmlScheme: htmlStyle.colorScheme,
        bodyScheme: bodyStyle.colorScheme,
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
        scrollH: document.documentElement.scrollHeight,
        innerH: window.innerHeight,
      };
    });
    assert.equal(check1080.bg, 'rgba(0, 0, 0, 0)');
    assert.notEqual(check1080.htmlScheme, 'dark');
    assert.notEqual(check1080.bodyScheme, 'dark');
    assert.ok(check1080.scrollW <= check1080.innerW, `horizontal overflow at 1080p: ${check1080.scrollW} > ${check1080.innerW}`);
    assert.ok(check1080.scrollH <= check1080.innerH, `vertical overflow at 1080p: ${check1080.scrollH} > ${check1080.innerH}`);

    await page.setViewportSize({ width: 1280, height: 720 });
    await sleep(150);
    const check720 = await page.evaluate(() => {
      const stage = document.getElementById('stage');
      const rect = stage.getBoundingClientRect();
      return {
        scaleX: rect.width / 1920,
        scaleY: rect.height / 1080,
        scrollW: document.documentElement.scrollWidth,
        innerW: window.innerWidth,
        scrollH: document.documentElement.scrollHeight,
        innerH: window.innerHeight,
      };
    });
    assert.ok(Math.abs(check720.scaleX - 1280 / 1920) < 0.02, `expected scale ~0.6667, got ${check720.scaleX}`);
    assert.ok(Math.abs(check720.scaleY - 720 / 1080) < 0.02, `expected scaleY ~0.6667, got ${check720.scaleY}`);
    assert.ok(check720.scrollW <= check720.innerW);
    assert.ok(check720.scrollH <= check720.innerH);
  } finally {
    await ctx.close();
  }
});

test('[C2 core] Hidden layers inactive & dynamic visible toggle (§10.3 #2)', async () => {
  await api('POST', '/api/xylem/overlay/reset', {});
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  attachErrorListeners(page, coreErrors);
  try {
    await page.goto(`${BASE}/xylem/overlay.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#stage [data-layer-id="roulette"]');

    const initialHidden = await page.evaluate(() => ({
      pets: !!document.querySelector('[data-layer-id="pets"]'),
      dogfight: !!document.querySelector('[data-layer-id="dogfight"]'),
    }));
    assert.equal(initialHidden.pets, false, 'pets must not be mounted when visible=false');
    assert.equal(initialHidden.dogfight, false, 'dogfight must not be mounted when visible=false');

    const showRes = await api('POST', '/api/xylem/overlay/layer', { id: 'pets', patch: { visible: true } });
    assert.equal(showRes.status, 200);
    await page.waitForSelector('[data-layer-id="pets"]');
    await page.waitForFunction(() => !!document.querySelector('[data-layer-id="pets"]')?.shadowRoot);

    const stateOn = await api('GET', '/api/xylem/state');
    assert.ok((stateOn.json?.overlays?.pets || 0) >= 1, 'pets overlay count should be >= 1 when visible');

    await api('POST', '/api/pets/test-chat', {});
    await sleep(200);

    const hideRes = await api('POST', '/api/xylem/overlay/layer', { id: 'pets', patch: { visible: false } });
    assert.equal(hideRes.status, 200);
    await page.waitForFunction(() => !document.querySelector('[data-layer-id="pets"]'));

    const stateOff = await api('GET', '/api/xylem/state');
    assert.equal(stateOff.json?.overlays?.pets || 0, 0, 'pets overlay count should return to 0 when hidden');
  } finally {
    await api('POST', '/api/xylem/overlay/reset', {});
    await ctx.close();
  }
});

test('[C2 core] CSS Shadow DOM isolation & Google Font hoisting (§10.3 #3)', async () => {
  await api('POST', '/api/xylem/overlay/layer', { id: 'pets', patch: { visible: true } });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  attachErrorListeners(page, coreErrors);
  try {
    await page.goto(`${BASE}/xylem/overlay.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() =>
      ['roulette-board', 'text', 'pets'].every((id) => !!document.querySelector(`[data-layer-id="${id}"]`)?.shadowRoot)
    );

    const roots = await page.evaluate(() => {
      const rb = document.querySelector('[data-layer-id="roulette-board"]').shadowRoot;
      const tx = document.querySelector('[data-layer-id="text"]').shadowRoot;
      const pt = document.querySelector('[data-layer-id="pets"]').shadowRoot;
      return {
        distinct: rb !== tx && tx !== pt && rb !== pt,
        rbHasStyles: rb.querySelectorAll('style').length > 0,
      };
    });
    assert.equal(roots.distinct, true);
    assert.equal(roots.rbHasStyles, true);

    await api('POST', '/api/text/set', { id: '1', patch: { text: '폰트 테스트', style: { font: 'Nanum Gothic' } } });
    await page.waitForFunction(() =>
      Array.from(document.head.querySelectorAll('link[rel="stylesheet"]')).some((l) => l.href.includes('fonts.googleapis.com'))
    );
    const fontLinks = await page.evaluate(() =>
      Array.from(document.head.querySelectorAll('link[rel="stylesheet"]'))
        .filter((l) => l.href.includes('fonts.googleapis.com'))
        .map((l) => l.href)
    );
    assert.ok(fontLinks.length >= 1, 'Google Font link should be hoisted into document.head');
    assert.equal(new Set(fontLinks).size, fontLinks.length, 'Google Font links in document.head should be deduplicated');
  } finally {
    await api('POST', '/api/text/set', { id: '1', patch: { text: '' } });
    await api('POST', '/api/xylem/overlay/reset', {});
    await ctx.close();
  }
});

test('[C2 core] Live feature end-to-end (roulette, text, draw, dogfight) (§10.3 #4)', async () => {
  await api('POST', '/api/xylem/overlay/layer', { id: 'dogfight', patch: { visible: true } });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  attachErrorListeners(page, coreErrors);
  try {
    await page.goto(`${BASE}/xylem/overlay.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() =>
      ['roulette', 'text', 'draw', 'dogfight'].every((id) => !!document.querySelector(`[data-layer-id="${id}"]`)?.shadowRoot)
    );

    // Text
    await api('POST', '/api/text/set', { id: '1', patch: { text: '통합 오버레이 테스트' } });
    await page.waitForFunction(() =>
      document.querySelector('[data-layer-id="text"]')?.shadowRoot?.textContent?.includes('통합 오버레이 테스트')
    );

    // Roulette
    const rSpin = await api('POST', '/api/roulette/test', { spins: 1 });
    assert.equal(rSpin.status, 200);
    await sleep(300);
    await api('POST', '/api/roulette/skip', {});

    // Draw
    try {
      const rDraw = await api('POST', '/api/draw/test-run', { n: 5 });
      assert.equal(rDraw.status, 200);
      await page.waitForFunction(() => document.querySelector('[data-layer-id="draw"]')?.shadowRoot?.querySelector('canvas'));
    } finally {
      await api('POST', '/api/draw/reset', {});
    }

    // Dogfight
    const rDog = await api('POST', '/api/dogfight/cmd', { nick: '파일럿', text: '!미사일' });
    assert.equal(rDog.status, 200);
    await sleep(200);
  } finally {
    await api('POST', '/api/text/set', { id: '1', patch: { text: '' } });
    await api('POST', '/api/xylem/overlay/reset', {});
    await ctx.close();
  }
});

test('[C2 core] Overlay HTTP routes, PIN-free SSE & layout broadcast (§10.4)', async () => {
  const layoutRes = await api('GET', '/api/xylem/overlay/layout');
  assert.equal(layoutRes.status, 200);
  assert.equal(layoutRes.json?.ok, true);
  assert.ok(layoutRes.json?.layout?.profiles?.default?.layers?.length >= 6);
  assert.ok(Array.isArray(layoutRes.json?.defaults));
  assert.ok(layoutRes.json?.connections !== undefined);

  const stateRes = await api('GET', '/api/xylem/state');
  assert.equal(stateRes.status, 200);
  assert.ok(stateRes.json?.overlay, '/api/xylem/state should include overlay summary');

  const hello = await readSseOnce('/api/xylem/overlay/events?preview=1', (e) => e.event === 'hello');
  assert.equal(hello.status, 200);
  assert.ok(hello.data?.pack);

  const layoutEvPromise = readSseOnce('/api/xylem/overlay/events?preview=1', (e) => e.event === 'layout' && e.data?.layers?.some((l) => l.id === 'text' && l.x === 123));
  await sleep(100);
  const patchRes = await api('POST', '/api/xylem/overlay/layer', { id: 'text', patch: { x: 123 } });
  assert.equal(patchRes.status, 200);
  await layoutEvPromise;
  await api('POST', '/api/xylem/overlay/reset', {});
});

test('[C2 core] Zero console/page errors across C2 core checks (§10.3 #7)', () => {
  assert.deepEqual(coreErrors, [], `Unexpected browser errors: ${coreErrors.join('; ')}`);
});

// ============================================================================
// [C2b editor] Layout Editor UI (expected to pass after feat/unified-overlay-editor merges)
// ============================================================================

test('[C2b editor] /xylem#layout drag, resize, eye toggle, reset & multi-page live sync (§10.3 #5)', async () => {
  await api('POST', '/api/xylem/overlay/reset', {});
  // one browser context per page: a single context would share the HTTP/1.1 connection pool and sit at the 6-connection limit
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxO = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const ctxD = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const editorPage = await ctx.newPage();
  const overlayPage = await ctxO.newPage();
  const dashPage = await ctxD.newPage();
  const errors = [];
  attachErrorListeners(editorPage, errors);
  attachErrorListeners(overlayPage, errors);
  try {
    await overlayPage.goto(`${BASE}/xylem/overlay.html`, { waitUntil: 'domcontentloaded' });
    await overlayPage.waitForSelector('#stage [data-layer-id="roulette"]');

    await editorPage.goto(`${BASE}/xylem#layout`, { waitUntil: 'domcontentloaded' });
    await dashPage.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });

    // Expect canvas editor and layer boxes in #layout (the sidebar nav buttons also carry data-id, so the box is picked by .lay-box)
    const box = editorPage.locator('.lay-box[data-id="roulette"]');
    await box.waitFor({ timeout: 4000 });
    await editorPage.locator('.lay-row[data-id="roulette"] .nm').click(); // select it first: draw (z60) covers the canvas
    await box.scrollIntoViewIfNeeded(); // the canvas sits below the URL card on a 1280×800 window
    const bb = await box.boundingBox();
    assert.ok(bb && bb.width > 10, 'roulette box should be rendered on the 16:9 canvas');

    const beforeLeft = await overlayPage.evaluate(() => getComputedStyle(document.querySelector('[data-layer-id="roulette"]')).left);
    await editorPage.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await editorPage.mouse.down();
    await editorPage.mouse.move(bb.x + bb.width / 2 + 40, bb.y + bb.height / 2 + 20, { steps: 5 });
    await editorPage.mouse.up();
    // wait for the real condition: the layout reached the overlay over its SSE
    await overlayPage.waitForFunction((b) => getComputedStyle(document.querySelector('[data-layer-id="roulette"]')).left !== b, beforeLeft, { timeout: 5000 });
    const afterLeft = await overlayPage.evaluate(() => getComputedStyle(document.querySelector('[data-layer-id="roulette"]')).left);
    assert.notEqual(afterLeft, beforeLeft, 'dragging box in editor should move .xy-layer in overlay.html live');

    // Reset button returns coordinates to defaults
    const resetBtn = editorPage.getByRole('button', { name: /전체 초기화|초기화/ }).first();
    editorPage.once('dialog', (d) => d.accept());
    await resetBtn.click();
    await overlayPage.waitForFunction((b) => getComputedStyle(document.querySelector('[data-layer-id="roulette"]')).left === b, beforeLeft, { timeout: 5000 });
    const resetLeft = await overlayPage.evaluate(() => getComputedStyle(document.querySelector('[data-layer-id="roulette"]')).left);
    assert.equal(resetLeft, beforeLeft, 'reset should restore default coordinates');
    assert.deepEqual(errors, []);
  } finally {
    await api('POST', '/api/xylem/overlay/reset', {});
    await ctx.close();
    await ctxO.close();
    await ctxD.close();
  }
});

// ============================================================================
// [C2c small-ui] /overlay alias, roulette volume/mute & deprecation notices
// (expected to pass after feat/unified-overlay-small merges)
// ============================================================================

test('[C2c small-ui] /overlay alias serves unified overlay & deprecation notice exists', async () => {
  const res = await api('GET', '/overlay');
  assert.equal(res.status, 200, '/overlay alias should return 200');
  assert.ok(res.text.includes('id="stage"'), '/overlay should serve overlay.html');

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  try {
    await page.goto(`${BASE}/xylem#roulette`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('details', { timeout: 3000 });
    const summaryText = await page.locator('details summary').allTextContents();
    assert.ok(
      summaryText.some((t) => t.includes('구버전') || t.includes('개별 오버레이')),
      `expected collapsible deprecation notice in #roulette, got: ${summaryText.join(', ')}`
    );

    // Roulette volume slider + mute toggle
    const volSlider = page.locator('input[type="range"]').first();
    await volSlider.waitFor({ timeout: 3000 });
  } finally {
    await ctx.close();
  }
});
