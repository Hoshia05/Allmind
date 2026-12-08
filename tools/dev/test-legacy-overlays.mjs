// Characterization of the six legacy per-feature OBS pages (/roulette, /roulette-board, /text, /draw, /dogfight, /pets).
// They must keep working unchanged for 2 releases after 0.54.0: same URLs, same query options, same SSE endpoints
// (so Channel.legacySize still tells the double-overlay warning). Written to pass on the original pages AND on the shims.
// Start the mock first (`sh tools/dev/up.sh`), then:  node tools/dev/test-legacy-overlays.mjs   (Playwright via `npm install --no-save playwright`)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const B = process.env.ALLMIND_URL || 'http://127.0.0.1:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, b = {}) => fetch(B + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
const state = () => fetch(`${B}/api/xylem/state`).then((r) => r.json());
const browser = await chromium.launch();
after(() => browser.close());

// helpers injected into every page: find an element in the document or in any (nested) open shadow root
const INIT = () => {
  const find = (sel, root = document) => {
    const r = root.querySelector(sel);
    if (r) return r;
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) { const x = find(sel, el.shadowRoot); if (x) return x; }
    return null;
  };
  const findAll = (sel, root = document, out = []) => {
    out.push(...root.querySelectorAll(sel));
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) findAll(sel, el.shadowRoot, out);
    return out;
  };
  window.__find = find;
  window.__findAll = findAll;
  // painted (non-transparent) canvas pixels, optionally within a rectangle
  window.__px = (x0, y0, x1, y1) => {
    const c = find('canvas');
    if (!c || !c.width) return 0;
    const g = c.getContext('2d');
    const d = g.getImageData(x0 ?? 0, y0 ?? 0, (x1 ?? c.width) - (x0 ?? 0), (y1 ?? c.height) - (y0 ?? 0)).data;
    let n = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
    return n;
  };
  window.__ac = 0;
  const A = window.AudioContext;
  window.AudioContext = function (...a) { window.__ac++; return new A(...a); };
};

async function open(path, { viewport = { width: 1920, height: 1080 } } = {}) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(INIT);
  await page.goto(B + path);
  return { ctx, page, errors, close: () => ctx.close() };
}
const until = async (fn, ms = 6000, what = 'condition') => {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) assert.fail(`timed out waiting for ${what}`);
    await sleep(150);
  }
};
const painted = (page, ...r) => page.evaluate((r) => window.__px(...r), r);

// ---------- 치즈 룰렛 ----------
test('/roulette animates a test spin, acknowledges it, and ?sound=0 stays silent', async () => {
  await post('/api/roulette/skip');
  const mute = await open('/roulette?sound=0');
  try {
    await sleep(800);
    await post('/api/roulette/test', { spins: 1 });
    await until(async () => (await painted(mute.page)) > 0, 6000, 'the wheel to be drawn');
    await sleep(2500);
    assert.equal(await mute.page.evaluate(() => window.__ac), 0, '?sound=0 makes no sound');
    assert.deepEqual(mute.errors, []);
  } finally { await mute.close(); await post('/api/roulette/skip'); }

  const loud = await open('/roulette');
  try {
    await sleep(800);
    const ack = loud.page.waitForRequest((r) => r.url().includes('/api/roulette/shown'), { timeout: 30000 });
    await post('/api/roulette/test', { spins: 1 });
    await until(async () => (await painted(loud.page)) > 0, 6000, 'the wheel to be drawn');
    await sleep(2000);
    assert.ok(await loud.page.evaluate(() => window.__ac) >= 1, 'the ticks use WebAudio');
    assert.equal((await state()).overlays.roulette, 1, 'the legacy page counts as one overlay');
    await ack; // the page reports the finished spin back
    assert.deepEqual(loud.errors, []);
  } finally { await loud.close(); await post('/api/roulette/skip'); }
});

test('/roulette?demo=1 spins by itself and never connects to the server', async () => {
  const p = await open('/roulette?demo=1');
  try {
    await until(async () => (await painted(p.page)) > 0, 6000, 'the demo wheel');
    assert.equal((await state()).overlays.roulette, 0);
    assert.deepEqual(p.errors, []);
  } finally { await p.close(); }
});

// ---------- 룰렛 안내판 ----------
test('/roulette-board: ?always=1 shows the odds, a plain page waits for a show request, ?demo=1 uses samples', async () => {
  // A prior test/e2e run may leave roulette entries pending; they hide the board while spinning.
  await post('/api/roulette/skip');
  const always = await open('/roulette-board?always=1');
  try {
    await until(() => always.page.evaluate(() => /치즈 룰렛/.test(window.__find('#card')?.textContent || '')), 5000, 'the card');
    await until(() => always.page.evaluate(() => window.__find('#wrap').classList.contains('on')), 3000, 'the board to fade in');
    assert.ok(await always.page.evaluate(() => window.__findAll('li').length) >= 2, 'items listed');
    assert.equal((await state()).overlays.rouletteBoard, 1);
    assert.deepEqual(always.errors, []);
  } finally { await always.close(); }

  const plain = await open('/roulette-board');
  try {
    await until(async () => (await state()).overlays.rouletteBoard === 1, 5000, 'the plain board SSE connection');
    assert.equal(await plain.page.evaluate(() => window.__find('#wrap').classList.contains('on')), false, 'hidden until asked');
    await post('/api/roulette/board-show');
    await until(() => plain.page.evaluate(() => window.__find('#wrap').classList.contains('on')), 4000, 'the board to show');
  } finally { await plain.close(); }

  const demo = await open('/roulette-board?demo=1');
  try {
    await until(() => demo.page.evaluate(() => /큰 룰렛|치즈 룰렛/.test(window.__find('#card')?.textContent || '')), 4000, 'the demo card');
    await until(() => demo.page.evaluate(() => window.__find('#wrap').classList.contains('on')), 3000, 'the demo board to fade in');
    assert.equal((await state()).overlays.rouletteBoard, 0, 'demo does not connect');
  } finally { await demo.close(); }
});

// ---------- 텍스트 ----------
test('/text shows the first box, ?id=N a chosen box, ?preview=1 is not counted as an overlay', async () => {
  const added = await post('/api/text/add', {});
  const id2 = added.box.id;
  try {
    await post('/api/text/set', { id: '1', patch: { text: '첫째 칸', visible: true } });
    await post('/api/text/set', { id: id2, patch: { text: '둘째 칸', visible: true } });
    const before = (await state()).overlays.text;
    const first = await open('/text');
    const second = await open(`/text?id=${id2}`);
    try {
      await until(async () => (await first.page.evaluate(() => window.__find('#txt')?.textContent)) === '첫째 칸', 5000, 'box 1 text');
      await until(async () => (await second.page.evaluate(() => window.__find('#txt')?.textContent)) === '둘째 칸', 5000, 'box 2 text');
      assert.equal((await state()).overlays.text, before + 2);
      await post('/api/text/set', { id: id2, patch: { text: '둘째 바뀜' } });
      await until(async () => (await second.page.evaluate(() => window.__find('#txt')?.textContent)) === '둘째 바뀜', 5000, 'live change');
      assert.equal(await first.page.evaluate(() => window.__find('#txt')?.textContent), '첫째 칸', 'the other box is not touched');
      const preview = await open(`/text?id=${id2}&preview=1`);
      try {
        await until(async () => (await preview.page.evaluate(() => window.__find('#txt')?.textContent)) === '둘째 바뀜', 5000, 'preview text');
        assert.equal((await state()).overlays.text, before + 2, 'a preview does not count as an overlay');
        assert.deepEqual(preview.errors, []);
      } finally { await preview.close(); }
      assert.deepEqual(first.errors.concat(second.errors), []);
    } finally { await first.close(); await second.close(); }
  } finally {
    await post('/api/text/remove', { id: id2 });
    await post('/api/text/set', { id: '1', patch: { text: '' } });
  }
});

// ---------- 시청자 추첨 ----------
test('/draw: demo screens paint without the server, a live page paints a test run and counts as an overlay', async () => {
  const demo = await open('/draw?demo=1&n=10&w=2&phase=winners');
  try {
    await until(async () => (await painted(demo.page)) > 5000, 5000, 'the winners card');
    assert.equal((await state()).overlays.draw, 0);
    assert.deepEqual(demo.errors, []);
  } finally { await demo.close(); }
  const staging = await open('/draw?demo=1&n=12&w=1&phase=drawing&t=3');
  try {
    await until(async () => (await painted(staging.page)) > 5000, 5000, 'the frozen staging');
  } finally { await staging.close(); }

  const live = await open('/draw');
  try {
    await sleep(800);
    assert.equal((await state()).overlays.draw, 1);
    await post('/api/draw/test-run', { n: 5 });
    await until(async () => (await painted(live.page)) > 5000, 6000, 'the entry banner');
    assert.deepEqual(live.errors, []);
  } finally { await live.close(); await post('/api/draw/reset'); }
});

// ---------- 공중전 ----------
test('/dogfight: demo paints, a live page counts, and ?help=0 hides the command list', async () => {
  const demo = await open('/dogfight?demo=1');
  try {
    await until(async () => (await painted(demo.page)) > 5000, 5000, 'the demo game');
    assert.equal((await state()).overlays.dogfight, 0);
    assert.deepEqual(demo.errors, []);
  } finally { await demo.close(); }

  const region = async (path) => {
    const p = await open(path);
    try {
      await sleep(900);
      assert.equal((await state()).overlays.dogfight, 1);
      await post('/api/dogfight/cmd', { nick: '조종사', text: '!출격' });
      await sleep(1500);
      const n = await painted(p.page, 460, 700, 1460, 1040);
      assert.deepEqual(p.errors, []);
      return n;
    } finally { await p.close(); }
  };
  const withHelp = await region('/dogfight');
  const noHelp = await region('/dogfight?help=0');
  assert.ok(withHelp > noHelp + 2000, `the lobby command list is drawn by default (${withHelp}) and not with ?help=0 (${noHelp})`);
});

// ---------- 화면 펫 ----------
test('/pets: ?demo spawns pets by itself, a live page spawns one pet per chatter', async () => {
  const demo = await open('/pets?demo');
  try {
    await until(() => demo.page.evaluate(() => window.__findAll('.pet').length >= 1), 5000, 'demo pets');
    assert.equal((await state()).overlays.pets, 0);
    assert.deepEqual(demo.errors, []);
  } finally { await demo.close(); }

  const live = await open('/pets');
  try {
    await sleep(800);
    assert.equal((await state()).overlays.pets, 1);
    await post('/api/pets/test-chat', { nick: '펫주인', text: '안녕' });
    // the mock chat adds its own chatters, so look for ours by name
    await until(() => live.page.evaluate(() => window.__findAll('.pet-name').some((n) => n.textContent === '펫주인')), 4000, 'our pet');
    assert.deepEqual(live.errors, []);
  } finally { await live.close(); await post('/api/pets/clear'); }
});

// ---------- the double-overlay warning ----------
test('a legacy page and the unified overlay open together raise the warning for that feature only', async () => {
  const legacy = await open('/roulette');
  const unified = await open('/xylem/overlay.html?only=roulette,draw');
  try {
    await until(async () => {
      const s = await state();
      return s.overlays.roulette > 0 && s.overlay.unified > 0
        && s.overlay.legacyWarnings.some((e) => e.topic === 'roulette');
    }, 5000, 'the test pages to establish their overlay state');
    const w = (await state()).overlay.legacyWarnings.map((e) => e.topic);
    assert.deepEqual(w, ['roulette']);
  } finally { await legacy.close(); await unified.close(); }
});
