// Playwright E2E acceptance tests for the unified Xylem overlay (docs/plans/unified-overlay.md §10.3-10.4
// and the layout/route contract in §3.4 + §4.2). Written against the spec, not the implementation.
//
// Usage:
//   node --test tools/dev/test-overlay-e2e.mjs
//   ALLMIND_RUNNING=1 node --test tools/dev/test-overlay-e2e.mjs   (use already-running :8080)
// It starts its own stack in .dev-overlay-e2e/; ALLMIND_URL + MOCK_OBS_PORT / MOCK_CDP_PORT / MOCK_CHZZK_PORT run it beside another one.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { isolatedStack } from './lib/dev-stack.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BASE = process.env.ALLMIND_URL || 'http://127.0.0.1:8080';
const USE_RUNNING = process.env.ALLMIND_RUNNING === '1' || process.argv.includes('--running');
// Its own folder (.dev-overlay-e2e/), so the layout state this test rewrites never reaches .dev/ (smoke.mjs)
const stack = isolatedStack('overlay-e2e', { port: Number(new URL(BASE).port) || 80 });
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
    stack.wipeState();
    const up = spawnSync('sh', ['tools/dev/up.sh'], { cwd: ROOT, stdio: 'inherit', env: stack.env });
    if (up.status !== 0) throw new Error(`tools/dev/up.sh failed with status ${up.status}`);
    startedMock = true;
  }
  await waitForServer();
  let cur = await api('GET', '/api/xylem/overlay/layout');
  for (const scene of Object.keys(cur.json?.layout?.sceneMap || {})) {
    cur = await api('POST', '/api/xylem/overlay/scene-layout', { scene, action: 'clear', revision: cur.json.revision });
  }
  await api('POST', '/api/xylem/overlay/reset', {});
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  if (browser) await browser.close();
  if (startedMock) {
    spawnSync('sh', ['tools/dev/down.sh'], { cwd: ROOT, stdio: 'inherit', env: stack.env });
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
      ['roulette-board', 'text:box-1', 'pets'].every((id) => !!document.querySelector(`[data-layer-id="${id}"]`)?.shadowRoot)
    );

    const roots = await page.evaluate(() => {
      const rb = document.querySelector('[data-layer-id="roulette-board"]').shadowRoot;
      const tx = document.querySelector('[data-layer-id="text:box-1"]').shadowRoot;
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
      ['roulette', 'text:box-1', 'draw', 'dogfight'].every((id) => !!document.querySelector(`[data-layer-id="${id}"]`)?.shadowRoot)
    );

    // Text
    await api('POST', '/api/text/set', { id: '1', patch: { text: '통합 오버레이 테스트' } });
    await page.waitForFunction(() =>
      document.querySelector('[data-layer-id="text:box-1"]')?.shadowRoot?.textContent?.includes('통합 오버레이 테스트')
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

  const layoutEvPromise = readSseOnce('/api/xylem/overlay/events?preview=1', (e) => e.event === 'layout' && e.data?.layers?.some((l) => l.id === 'text:box-1' && l.x === 123));
  await sleep(100);
  const patchRes = await api('POST', '/api/xylem/overlay/layer', { id: 'text:box-1', patch: { x: 123 } });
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

// ============================================================================
// Regression tests of the review rounds (merged from test-overlay-editor.mjs and test-overlay-fixes.mjs)
// ============================================================================
const post = async (p, b = {}) => (await api('POST', p, b)).json;
const state = async () => (await api('GET', '/api/xylem/state')).json;
const layerOf = async (id) => (await api('GET', '/api/xylem/overlay/layout')).json.layout.profiles.default.layers.find((l) => l.id === id);

test('[review] editor: one drag saves through the layer API and survives a reload', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  let original;

  try {
    const layoutRes = await page.request.get(`${BASE}/api/xylem/overlay/layout`);
    assert.equal(layoutRes.status(), 200, 'layout endpoint should be available');
    const layoutDoc = await layoutRes.json();
    assert.equal(layoutDoc.ok, true);
    original = layoutDoc.layout.profiles[layoutDoc.layout.activeProfile].layers.find((layer) => layer.id === 'draw');
    assert.ok(original, 'draw layer should exist in the contract fixture');

    await page.goto(`${BASE}/xylem#layout`);
    await page.locator('.lay-box[data-id="draw"]').waitFor();
    await page.locator('.lay-row[data-id="draw"] .nm').click(); // the selected layer's frame takes the drag, so select draw first
    const box = page.locator('.lay-box[data-id="draw"]');
    await box.scrollIntoViewIfNeeded();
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
    const roundTripRes = await page.request.get(`${BASE}/api/xylem/overlay/layout`);
    const roundTrip = await roundTripRes.json();
    const persisted = roundTrip.layout.profiles[roundTrip.layout.activeProfile].layers.find((layer) => layer.id === 'draw');
    assert.equal(persisted.x, saved.layer.x, 'X should survive panel reload');
    assert.equal(persisted.y, saved.layer.y, 'Y should survive panel reload');
      } finally {
    if (original) {
      const { x, y, w, h, z, visible, opacity, locked, fit } = original;
      await page.request.post(`${BASE}/api/xylem/overlay/layer`, {
        data: { id: 'draw', patch: { x, y, w, h, z, visible, opacity, locked, fit } },
      }).catch(() => {});
    }
    await page.close();
  }

});

test('1: a layer selected in the list can be dragged even when draw (z60) covers it, and when it is hidden', async () => {
  await post('/api/xylem/overlay/reset', {});
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage();
  try {
    await p.goto(`${BASE}/xylem#layout`);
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
    await live.goto(`${BASE}/xylem/overlay.html?only=draw`);
    await prev.goto(`${BASE}/xylem/overlay.html?only=draw&preview=1`);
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
    await p.goto(`${BASE}/xylem/overlay.html?only=roulette`);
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
    await p.goto(`${BASE}/xylem#dogfight`);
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
    await p.goto(`${BASE}/xylem#layout`);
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

test('layout keeps the opposite corner anchored during Shift resize', async () => {
  await post('/api/xylem/overlay/reset', {});
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  try {
    await p.goto(`${BASE}/xylem#layout`);
    await p.locator('.lay-row[data-id="roulette"] .nm').click();
    const handle = p.locator('#lyFrame [data-h="nw"]');
    await handle.scrollIntoViewIfNeeded();
    const bb = await handle.boundingBox();
    await p.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await p.keyboard.down('Shift');
    await p.keyboard.down('Alt'); // disable snapping
    await p.mouse.down();
    await p.mouse.move(bb.x + bb.width / 2 - 130, bb.y + bb.height / 2 + 30, { steps: 4 });
    await p.mouse.up();
    await p.keyboard.up('Alt');
    await p.keyboard.up('Shift');
    await p.waitForFunction(async () => (await (await fetch('/api/xylem/overlay/layout')).json()).layout.profiles.default.layers.find((l) => l.id === 'roulette')?.h === 1080);
    const l = await layerOf('roulette');
    assert.deepEqual([l.x, l.y, l.w, l.h], [400, -90, 960, 1080]);
  } finally {
    await ctx.close();
    await post('/api/xylem/overlay/reset', {});
  }
});

test('layout ignores cleared numbers', async () => {
  await post('/api/xylem/overlay/reset', {});
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  try {
    await p.goto(`${BASE}/xylem#layout`);
    await p.locator('.lay-row[data-id="roulette"] .nm').click();
    const x = p.locator('#lyInsp [data-k="x"]');
    await x.fill('');
    await x.press('Tab');
    assert.equal(await x.inputValue(), '560');
  } finally {
    await ctx.close();
    await post('/api/xylem/overlay/reset', {});
  }
});

test('zero roulette volume creates no audio context or oscillators', async () => {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  const prior = (await api('GET', '/api/xylem/state')).json.roulette.settings;
  await post('/api/roulette/settings', { settings: { ...prior, sound: true, volume: 0 } });
  await p.addInitScript(() => {
    window.contexts = 0;
    const RealAudioContext = window.AudioContext;
    window.AudioContext = class extends RealAudioContext {
      constructor() { super(); window.contexts++; }
    };
  });
  try {
    await p.goto(`${BASE}/overlay?only=roulette`);
    await p.waitForSelector('[data-layer-id="roulette"] canvas');
    const r = await api('POST', '/api/roulette/test', { spins: 1 });
    assert.equal(r.json.spins.length, 1);
    await sleep(2000); // the wheel enters and starts ticking over slices
    assert.equal(await p.evaluate(() => window.contexts), 0);
    await post('/api/roulette/settings', { settings: { ...prior, sound: true, volume: 80 } });
    await p.waitForFunction(() => window.contexts > 0);
  } finally {
    await ctx.close();
    await post('/api/roulette/skip', {});
    await post('/api/roulette/settings', { settings: prior });
  }
});

test('seasonal decor switches on mock OBS events, replays, and stops all work when disabled or hidden', async () => {
  const base = '/api/xylem/decor';
  const panel = (await api('GET', base)).json;
  assert.ok(panel?.ok, 'the decor API is registered');
  assert.ok(panel.scenes.includes('BRB'));
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  attachErrorListeners(page, errors);
  // Instrument the isolated decor page so the test sees pending work as well as the layer DOM.
  await page.addInitScript(() => {
    const pending = new Set();
    for (const [start, stop, once] of [['requestAnimationFrame', 'cancelAnimationFrame', true],
      ['setTimeout', 'clearTimeout', true], ['setInterval', 'clearInterval', false]]) {
      const begin = window[start].bind(window), end = window[stop].bind(window);
      window[start] = (fn, ...args) => {
        const id = begin((...values) => { if (once) pending.delete(start + id); fn(...values); }, ...args);
        pending.add(start + id);
        return id;
      };
      window[stop] = (id) => { pending.delete(start + id); end(id); };
    }
    window.decorPending = () => pending.size;
  });
  const scene = (name) => {
    const result = spawnSync(process.execPath, ['tools/dev/obs.mjs', 'SetCurrentProgramScene', JSON.stringify({ sceneName: name })],
      { cwd: ROOT, encoding: 'utf8', timeout: 5000 });
    assert.match(result.stdout || '', /SetCurrentProgramScene ok/);
  };
  const items = (id, count) => Array.from({ length: count }, (_, i) => ({ id: 'i' + i, img: id, x: i * 100 }));
  let id;
  try {
    scene('Main');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mMAAQAABQABo3pyYQAAAABJRU5ErkJggg==', 'base64');
    const uploaded = await fetch(BASE + base + '/image?name=dot', { method: 'POST', body: png }).then((r) => r.json());
    assert.ok(uploaded.ok);
    id = uploaded.id;
    assert.ok((await post(base + '/set', { setId: 'test-main', set: { name: 'Main', items: items(id, 1), ref: id } })).ok);
    assert.ok((await post(base + '/set', { setId: 'test-brb', set: { name: 'BRB', items: items(id, 2), snow: {
      on: true, density: 15, region: { x: 0, y: 0, w: 400, h: 200 },
    } } })).ok);
    assert.ok((await post(base + '/map', { sceneMap: { Main: 'test-main', BRB: 'test-brb' } })).ok);
    assert.ok((await post(base + '/enabled', { on: true })).ok);
    await page.goto(BASE + '/overlay?only=decor');
    const layer = page.locator('[data-layer-id="decor"]');
    const img = layer.locator('img');
    await img.waitFor();
    assert.equal(await img.count(), 1, 'editor reference is absent');
    assert.equal(await page.evaluate(() => window.decorPending()), 0, 'static art costs no timers');
    scene('BRB');
    await page.waitForFunction(() => document.querySelector('[data-layer-id="decor"]').shadowRoot.querySelectorAll('img').length === 2);
    const replay = await readSseOnce('/api/xylem/overlay/events?only=decor', (e) => e.data?.topic === 'decor');
    assert.equal(replay.data.data.scene, 'BRB');
    assert.equal(replay.data.data.set.items.length, 2);
    assert.equal(await layer.locator('canvas').count(), 0, 'a set whose old per-set snow is on draws no snow: the snow layer owns it');
    assert.equal(await page.evaluate(() => window.decorPending()), 0, 'the decor layer starts no loop or timer for it');
    scene('Main');
    await page.waitForFunction(() => document.querySelector('[data-layer-id="decor"]').shadowRoot.querySelectorAll('img').length === 1);
    scene('BRB');
    await page.waitForFunction(() => document.querySelector('[data-layer-id="decor"]').shadowRoot.querySelectorAll('img').length === 2);
    assert.ok((await post(base + '/enabled', { on: false })).ok);
    await page.waitForFunction(() => !document.querySelector('[data-layer-id="decor"]').shadowRoot.querySelector('img'));
    assert.equal(await layer.evaluate((el) => el.shadowRoot.childElementCount), 0);
    assert.equal(await page.evaluate(() => window.decorPending()), 0);
    assert.ok((await post(base + '/enabled', { on: true })).ok);
    await page.waitForFunction(() => document.querySelector('[data-layer-id="decor"]').shadowRoot.querySelectorAll('img').length === 2);
    await post('/api/xylem/overlay/layer', { id: 'decor', patch: { visible: false } });
    await layer.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => window.decorPending()), 0);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
    await post(base + '/set-delete', { setId: 'test-main' });
    await post(base + '/set-delete', { setId: 'test-brb' });
    if (id) await post(base + '/image-delete', { id });
    await post(base + '/map', { sceneMap: panel.sceneMap, fallback: panel.fallback });
    await post(base + '/enabled', { on: panel.enabled });
    await post('/api/xylem/overlay/reset', {});
    scene(panel.scene || 'Main');
    await sleep(300); // the host flushes state after 250 ms, before up/down can restart this mock
  }
});

test('snow layer: canvas sized to its rect, live settings, and no timers once decor is off, the layer hidden or density 0', async () => {
  const base = '/api/xylem/decor';
  const panel = (await api('GET', base)).json;
  assert.ok(panel?.ok && panel.snow, 'the decor API carries the global snow settings');
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  attachErrorListeners(page, errors);
  await page.addInitScript(() => {
    const pending = new Set();
    for (const [start, stop, once] of [['requestAnimationFrame', 'cancelAnimationFrame', true],
      ['setTimeout', 'clearTimeout', true], ['setInterval', 'clearInterval', false]]) {
      const begin = window[start].bind(window), end = window[stop].bind(window);
      window[start] = (fn, ...args) => {
        const id = begin((...values) => { if (once) pending.delete(start + id); fn(...values); }, ...args);
        pending.add(start + id);
        return id;
      };
      window[stop] = (id) => { pending.delete(start + id); end(id); };
    }
    window.snowPending = () => pending.size;
  });
  const idle = async (msg) => assert.equal(await page.evaluate(() => window.snowPending()), 0, msg);
  try {
    assert.ok((await post(base + '/enabled', { on: false })).ok);
    assert.ok((await post(base + '/snow', { density: 40, size: 100 })).ok);
    await post('/api/xylem/overlay/reset', {});
    await page.goto(BASE + '/overlay?only=snow');
    const layer = page.locator('[data-layer-id="snow"]');
    await layer.waitFor({ state: 'attached' });
    assert.equal(await layer.locator('canvas').count(), 0, 'nothing while 장식 켜기 is off');
    await idle('no loop while decor is off');
    assert.ok((await post(base + '/enabled', { on: true })).ok);
    const canvas = layer.locator('canvas');
    await canvas.waitFor();
    assert.deepEqual(await canvas.evaluate((c) => [c.width, c.height]), [1920, 1080], 'filled the default full-canvas rect');
    assert.ok(await page.evaluate(() => window.snowPending()) > 0, 'snow is animating');
    // the layer's rectangle is placed in 배치 like any layer
    assert.ok((await post('/api/xylem/overlay/layer', { id: 'snow', patch: { x: 100, y: 50, w: 960, h: 540 } })).ok);
    await page.waitForFunction(() => { const c = document.querySelector('[data-layer-id="snow"]').shadowRoot.querySelector('canvas'); return c && c.width === 960 && c.height === 540; });
    // live settings: the new density replaces the old flakes without a second loop
    assert.ok((await post(base + '/snow', { density: 250, size: 200 })).ok);
    await sleep(300);
    assert.equal(await layer.locator('canvas').count(), 1);
    assert.ok((await page.evaluate(() => window.snowPending())) <= 2, 'one loop, not one per update');
    assert.ok((await post(base + '/snow', { density: 0 })).ok);
    await canvas.waitFor({ state: 'detached' });
    await idle('density 0 stops the loop');
    assert.ok((await post(base + '/snow', { density: 40 })).ok);
    await canvas.waitFor();
    assert.ok((await post(base + '/enabled', { on: false })).ok);
    await canvas.waitFor({ state: 'detached' });
    await idle('decor off stops the loop');
    assert.ok((await post(base + '/enabled', { on: true })).ok);
    await canvas.waitFor();
    assert.ok((await post('/api/xylem/overlay/layer', { id: 'snow', patch: { visible: false } })).ok);
    await layer.waitFor({ state: 'detached' });
    await idle('a hidden layer runs nothing');
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
    await post(base + '/snow', panel.snow);
    await post(base + '/enabled', { on: panel.enabled });
    await post('/api/xylem/overlay/reset', {});
    await sleep(300);
  }
});

test('seasonal decor editor uploads from the browser, saves touch drags, and exchanges presets', async () => {
  const base = '/api/xylem/decor';
  const getDecor = async () => (await api('GET', base)).json;
  const before = await getDecor();
  const token = Date.now().toString(36);
  const priorSnow = before.snow;
  const setName = 'Editor ' + token, first = token + '-tree.png', second = token + '-lights.png';
  const ctx = await browser.newContext({ viewport: { width: 834, height: 1024 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const errors = [];
  attachErrorListeners(page, errors);
  try {
    await page.goto(BASE + '/xylem#decor');
    const setMenu = page.locator('[data-field="set"]');
    await setMenu.waitFor();
    page.once('dialog', (d) => d.accept(setName));
    await page.getByRole('button', { name: '새 세트' }).tap();
    await page.locator('.dec-preview').waitFor();
    const setId = await setMenu.inputValue();
    assert.ok(setId);

    const png = Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 160; canvas.height = 120;
      canvas.getContext('2d').fillRect(0, 0, 160, 120);
      return canvas.toDataURL('image/png').split(',')[1];
    }), 'base64');
    await page.locator('[data-file="upload"]').setInputFiles([first, second].map((name) => ({
      name, mimeType: 'image/png', buffer: png,
    })));
    await page.getByRole('button', { name: first, exact: true }).tap();
    const piece = page.locator('.dec-piece');
    await piece.waitFor();
    const art = piece.locator('img');
    await art.waitFor({ state: 'attached', timeout: 5000 });
    assert.equal(await art.evaluate(async (img) => { await img.decode(); return img.naturalWidth; }), 160);
    const original = (await getDecor()).sets[setId].items[0];

    // CDP sends touch input through pointer capture, including a move with the finger still down.
    const cdp = await ctx.newCDPSession(page);
    await piece.scrollIntoViewIfNeeded();
    const rect = await piece.boundingBox();
    const center = { x: Math.round(rect.x + rect.width / 4), y: Math.round(rect.y + rect.height / 4) };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [center] });
    const patched = page.waitForResponse((r) => r.url() === BASE + base + '/item' && r.ok());
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: center.x + 45, y: center.y + 25 }] });
    await patched;
    assert.ok((await getDecor()).sets[setId].items[0].x > original.x, 'the update reaches the server before touchend');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

    await page.locator('[data-field="frame"]').selectOption({ label: second });
    await page.locator('[data-field="ref"]').selectOption({ label: first });
    await page.locator('.dec-reference').waitFor();
    await page.locator('[data-field="show-ref"]').uncheck();
    await page.locator('.dec-reference').waitFor({ state: 'detached' });
    const set = (await getDecor()).sets[setId];
    assert.equal(set.ref, set.items[0].img);
    assert.equal(set.items[0].frames.length, 1);

    assert.equal(await page.locator('[data-field="snow"], [data-field="edit-snow"], .dec-snow').count(), 0, 'no per-set snow controls');
    const snowSaved = page.waitForResponse((r) => r.url() === BASE + base + '/snow' && r.ok());
    await page.locator('[data-field="snow-density"]').evaluate((el) => {
      el.value = '77'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await snowSaved;
    assert.equal((await getDecor()).snow.density, 77);
    await page.keyboard.press('Control+z');
    await page.waitForFunction(async () => (await (await fetch('/api/xylem/decor')).json()).snow.density !== 77);

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: '프리셋 내보내기' }).tap();
    const stream = await (await download).createReadStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const exported = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.equal(exported.sets[setId].name, setName);
    const preset = { ...exported, sets: { [setId]: exported.sets[setId] },
      images: Object.fromEntries(Object.entries(exported.images).filter(([, image]) => image.name.startsWith(token))) };
    const imported = page.waitForResponse((r) => r.url() === BASE + base + '/import' && r.ok());
    await page.locator('[data-file="import"]').setInputFiles({
      name: 'preset.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(preset)),
    });
    assert.equal((await (await imported).json()).replaced, 1);
    assert.equal((await getDecor()).sets[setId].name, setName);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
    const current = await getDecor();
    for (const id of Object.keys(current.sets)) if (!Object.hasOwn(before.sets, id)) await post(base + '/set-delete', { setId: id });
    for (const id of Object.keys(current.images)) if (!Object.hasOwn(before.images, id)) await post(base + '/image-delete', { id });
    await post(base + '/snow', priorSnow);
    await sleep(300); // leave a clean fixture for the next run
  }
});

async function decorEditorFixture(t) {
  const base = '/api/xylem/decor';
  const page = await browser.newPage();
  t.after(() => page.close());
  const errors = [];
  attachErrorListeners(page, errors);
  const state = {
    enabled: true, obs: true, scene: 'Main', scenes: ['Main'],
    sceneMap: { Main: 'small' }, fallback: null,
    images: { picture: { name: 'Picture', file: 'fixture.png', w: 1, h: 1 } },
    sets: { small: { name: 'Small', ref: null, items: [
      { id: 'one', img: 'picture', x: 650, y: 300, w: 64, h: 64, z: 1, rot: 0, flip: false, opacity: 1, blinkMs: 700 },
    ], snow: { on: false, density: 60, region: { x: 0, y: 0, w: 1920, h: 1080 } } } },
    snow: { density: 120, size: 100 },
  };
  const fixturePath = BASE + '/__decor-panel-test';
  await page.route(fixturePath, (route) => route.fulfill({
    contentType: 'text/html', body: '<meta charset="utf-8"><div id="editor" style="width:600px"></div>',
  }));
  await page.route(BASE + base, (route) => route.fulfill({ json: { ok: true, ...state } }));
  await page.route(BASE + base + '/img/fixture.png', (route) => route.fulfill({
    contentType: 'image/png',
    body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mMAAQAABQABo3pyYQAAAABJRU5ErkJggg==', 'base64'),
  }));
  await page.goto(fixturePath);
  await page.evaluate(async () => {
    const { mount } = await import('/xylem/decor.panel.js');
    const x = {
      state: { decor: { enabled: true, obs: true, scene: 'Main', set: 'Small' } },
      onState(fn) { window.receiveDecorState = (decor) => fn({ decor }); fn(this.state); return () => {}; },
      async post(path, body) { return { ok: true, set: body.set }; },
      refresh() {},
      esc: (value) => String(value ?? ''),
      toast: (error) => { throw new Error(error); },
    };
    mount(document.querySelector('#editor'), x);
  });
  const piece = page.locator('.dec-piece');
  await piece.waitFor();
  return { page, errors, piece, state };
}

test('decor review: stale pointer capture leaves the editor usable', async (t) => {
  const { page, errors, piece } = await decorEditorFixture(t);
  // Synthetic pointer ids aren't active, matching a pointer that Safari invalidated before capture.
  await piece.dispatchEvent('pointerdown', { pointerId: 42, pointerType: 'touch', isPrimary: true, button: 0 });
  assert.deepEqual(errors, []);
  await page.locator('[data-field="selection"]').selectOption('one');
  await page.locator('[data-field="rot"]').waitFor({ timeout: 3000 });
  assert.deepEqual(errors, []);
});

test('decor review: a disconnect during a drag updates the panel after the drag', async (t) => {
  const { page, errors, piece, state } = await decorEditorFixture(t);
  const box = await piece.boundingBox();
  await page.mouse.move(box.x + 4, box.y + 4);
  await page.mouse.down();
  state.obs = false;
  state.scene = null;
  state.scenes = [];
  const emit = () => page.evaluate(() => window.receiveDecorState({ enabled: true, obs: false, scene: null, set: null }));
  const offline = page.getByText('OBS 연결을 기다리고 있어요');
  await emit();
  assert.equal(await offline.count(), 0, 'keep the editor in place during the drag');
  await page.mouse.up();
  await offline.waitFor({ timeout: 3000 });
  assert.deepEqual(errors, []);
});

test('decor review: a small item has separate move and resize targets', async (t) => {
  const { piece } = await decorEditorFixture(t);
  const handle = await piece.evaluate((node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    node.classList.add('selected');
    const hit = document.elementFromPoint(x + width / 2, y + height / 2);
    return { move: hit === node, width: node.querySelector('[data-resize]').getBoundingClientRect().width };
  });
  assert.ok(handle.move, 'the center of a small item remains draggable');
  assert.ok(handle.width >= 32, 'the resize target remains wide enough for touch');
});

test('[v2 per-scene] Program cuts snap layout, preserve DOM identity & rotation, and keep shared text message', async () => {
  const initial = await api('GET', '/api/xylem/overlay/layout');
  assert.equal(initial.status, 200);
  const scenes = initial.json.obs?.scenes || [];
  assert.ok(scenes.length >= 2, 'mock OBS should expose at least 2 scenes');
  const sceneA = scenes[0];
  const sceneB = scenes[1];

  const copyA = await api('POST', '/api/xylem/overlay/scene-layout', { scene: sceneA, action: 'copy', sourceProfile: 'default', replace: true, revision: initial.json.revision });
  assert.equal(copyA.status, 200);
  const profA = copyA.json.profile.id;

  const copyB = await api('POST', '/api/xylem/overlay/scene-layout', { scene: sceneB, action: 'copy', sourceProfile: 'default', replace: true, revision: copyA.json.revision });
  assert.equal(copyB.status, 200);
  const profB = copyB.json.profile.id;

  // Customize sceneA vs sceneB: different text:box-1 y/rotation, roulette visible in A and hidden in B
  const p1 = await api('POST', '/api/xylem/overlay/layer', { profile: profA, id: 'text:box-1', patch: { y: 40, rotation: 0 }, revision: copyB.json.revision });
  assert.equal(p1.status, 200);
  const p2 = await api('POST', '/api/xylem/overlay/layer', { profile: profB, id: 'text:box-1', patch: { y: 600, rotation: 15 }, revision: p1.json.revision });
  assert.equal(p2.status, 200);
  const p3 = await api('POST', '/api/xylem/overlay/layer', { profile: profB, id: 'roulette', patch: { visible: false }, revision: p2.json.revision });
  assert.equal(p3.status, 200);

  const setScene = (name) => {
    const r = spawnSync(process.execPath, ['tools/dev/obs.mjs', 'SetCurrentProgramScene', JSON.stringify({ sceneName: name })], { cwd: ROOT, encoding: 'utf8' });
    assert.match(r.stdout || '', /SetCurrentProgramScene ok/);
  };

  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  const errs = [];
  attachErrorListeners(page, errs);

  try {
    setScene(sceneA);
    await api('POST', '/api/text/set', { id: '1', patch: { text: '공유 메시지 v2', visible: true } });
    await page.goto(`${BASE}/xylem/overlay.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() =>
      document.querySelector('[data-layer-id="text:box-1"]')?.shadowRoot?.textContent?.includes('공유 메시지 v2')
    );

    // Record DOM identity of text:box-1 and verify initial sceneA geometry
    const infoA = await page.evaluate(() => {
      const el = document.querySelector('[data-layer-id="text:box-1"]');
      window.__retainedTextEl = el;
      return {
        top: el.style.top,
        transform: el.style.transform,
        hasRoulette: !!document.querySelector('[data-layer-id="roulette"]'),
      };
    });
    assert.equal(infoA.top, '40px');
    assert.equal(infoA.transform, '');
    assert.equal(infoA.hasRoulette, true);

    // Cut to sceneB: text:box-1 keeps exact DOM node identity, moves to 600px + rotate(15deg), roulette unmounts
    setScene(sceneB);
    await page.waitForFunction(() => document.querySelector('[data-layer-id="text:box-1"]')?.style.top === '600px');
    await page.waitForFunction(() => !document.querySelector('[data-layer-id="roulette"]'));

    const infoB = await page.evaluate(() => {
      const el = document.querySelector('[data-layer-id="text:box-1"]');
      return {
        sameNode: el === window.__retainedTextEl,
        transform: el.style.transform,
        text: el.shadowRoot?.textContent || '',
      };
    });
    assert.equal(infoB.sameNode, true, 'retained layer wrapper must keep DOM identity across Program cuts');
    assert.equal(infoB.transform, 'rotate(15deg)');
    assert.ok(infoB.text.includes('공유 메시지 v2'));

    assert.deepEqual(errs, []);
  } finally {
    await api('POST', '/api/text/set', { id: '1', patch: { text: '' } });
    let cur = await api('GET', '/api/xylem/overlay/layout');
    if (cur.json?.layout?.sceneMap?.[sceneA]) {
      cur = await api('POST', '/api/xylem/overlay/scene-layout', { scene: sceneA, action: 'clear', revision: cur.json.revision });
    }
    if (cur.json?.layout?.sceneMap?.[sceneB]) {
      cur = await api('POST', '/api/xylem/overlay/scene-layout', { scene: sceneB, action: 'clear', revision: cur.json.revision });
    }
    await api('POST', '/api/xylem/overlay/reset', {});
    await ctx.close();
  }
});
