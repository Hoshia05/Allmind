// 겨울 공중전 in a real (headless) browser: the real dogfight.layer.js, its update loop fast-forwarded through the ?demo hook (window.__dogfight).
//   node --test tools/dev/test-dogfight-santa.mjs     (Playwright: npm install --no-save playwright; Chromium from the Playwright cache)
// Self-contained: the pack files are served by page.route, no mock or Allmind process. Screenshots go to .dev/winter-dogfight/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';

const ORIGIN = 'http://dogfight.test';
const SHOTS = new URL('../../.dev/winter-dogfight/', import.meta.url);
let browser;
before(async () => { browser = await chromium.launch({ headless: true }); fs.mkdirSync(SHOTS, { recursive: true }); });
after(async () => { await browser?.close(); });

async function open(opts = {}, preview = false) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#16222c"><div id="root" style="position:relative;width:1920px;height:1080px"></div>' });
    if (url.pathname.startsWith('/xylem/')) return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: fs.readFileSync(new URL(`../../public/xylem/${url.pathname.slice(7)}`, import.meta.url)) });
    return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(async ([o, pv]) => {
    const api = { id: 'dogfight', type: 'dogfight', size: { w: 1920, h: 1080 }, fit: 'contain', opts: Object.freeze(o), demo: true, preview: pv, on() { return () => {}; }, post: async () => ({ ok: true }), loadFont: async () => {}, assetUrl: (r) => `/xylem/${r}` };
    window.__layer = (await import('/xylem/dogfight.layer.js')).mount(document.getElementById('root').attachShadow({ mode: 'open' }), api);
    window.__api = api;
  }, [opts, preview]);
  return { page, errors };
}
const state = (page) => page.evaluate(() => window.__dogfight.state());

// runs until `pred(state)` or `max` seconds of game time; chat commands from `chat` every 2 s
const runUntil = (page, pred, max = 400) => page.evaluate(([src, max]) => {
  const d = window.__dogfight, f = new Function('s', `return (${src})(s)`);
  for (let i = 0; i < max * 30; i++) { d.step(1 / 30); if (f(d.state())) return d.state(); }
  return d.state();
}, [pred.toString(), max]);

test('a queued Santa round: min 4 escorts, bandits come in waves, a result follows, the lobby recovers clean', async () => {
  const { page, errors } = await open({ fighters: 4 });
  try {
    await page.evaluate(() => { const d = window.__dogfight; d.onCmd({ uid: 'h1', nick: '호시아', text: '!출격' }); d.onCmd({ uid: 's', nick: 'Allmind', role: 'streamer', text: '!산타' }); });
    assert.equal((await state(page)).nextSpecial, 'santa');
    const fight = await runUntil(page, (s) => s.phase === 'fight', 60);
    assert.equal(fight.kind, 'santa'); assert.equal(fight.winter, true, 'a Santa round turns the winter look on by itself');
    assert.ok(fight.jets >= 4, `at least 4 escorts, got ${fight.jets}`);
    assert.equal(fight.nextSpecial, null, 'the queue is consumed');
    const seen = await page.evaluate(() => { const d = window.__dogfight; let max = 0, caps = { parts: 0, bullets: 0, missiles: 0, floats: 0 }; while (d.state().phase === 'fight') { d.step(1 / 30); const s = d.state(); max = Math.max(max, s.bandits); for (const k in caps) caps[k] = Math.max(caps[k], s.counts[k]); } return { max, caps, end: d.state() }; });
    assert.ok(seen.max >= 3, `bandits appeared (max ${seen.max})`);
    assert.ok(seen.caps.parts <= 240 && seen.caps.bullets <= 160 && seen.caps.missiles <= 48 && seen.caps.floats <= 32, JSON.stringify(seen.caps));
    assert.equal(seen.end.phase, 'result');
    const lobby = await runUntil(page, (s) => s.phase === 'lobby', 30);
    assert.equal(lobby.winter, false, 'winter reverts in the lobby');
    assert.equal(lobby.kind, 'solo'); assert.equal(lobby.bandits, 0);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('!보스 then !산타 (and back): the last order wins and the next round after it is normal', async () => {
  const { page, errors } = await open({ fighters: 4 });
  try {
    await page.evaluate(() => { const d = window.__dogfight, s = { uid: 's', nick: 'A', role: 'streamer' }; d.onCmd({ uid: 'h1', nick: 'x', text: '!출격' }); d.onCmd({ ...s, text: '!보스' }); d.onCmd({ ...s, text: '!산타' }); });
    assert.equal((await state(page)).nextSpecial, 'santa');
    await page.evaluate(() => window.__dogfight.onCmd({ uid: 's', nick: 'A', role: 'streamer', text: '!보스' }));
    assert.equal((await state(page)).nextSpecial, 'boss');
    const f = await runUntil(page, (s) => s.phase === 'fight', 60);
    assert.equal(f.kind, 'boss');
    await runUntil(page, (s) => s.phase === 'lobby', 400);
    const n = await runUntil(page, (s) => s.phase === 'fight', 60);
    assert.equal(n.kind, 'solo'); assert.equal(n.winter, false);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('a viewer cannot queue it, and ?santa=1 (demo / legacy address) does', async () => {
  const a = await open({});
  try {
    await a.page.evaluate(() => window.__dogfight.onCmd({ uid: 'v', nick: 'viewer', role: '', text: '!산타' }));
    assert.equal((await state(a.page)).nextSpecial, null);
  } finally { await a.page.close(); }
  const b = await open({ santa: true });
  try { assert.equal((await state(b.page)).nextSpecial, 'santa'); } finally { await b.page.close(); }
});

test('winter off: no flakes, no winter look; on: capped flakes (48 live, 16 in a preview)', async () => {
  for (const [opts, preview, want] of [[{}, false, 0], [{ winter: true }, false, 48], [{ winter: true }, true, 16], [{ winter: true, weather: false }, false, 0]]) {
    const { page, errors } = await open(opts, preview);
    try {
      await page.evaluate(() => window.__dogfight.step(1 / 30, 300));
      const s = await state(page);
      assert.equal(s.flakes, want, JSON.stringify([opts, preview]));
      assert.equal(s.winter, !!opts.winter);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }
});

test('winter and Santa rounds draw without errors (screenshots for the real-OBS check)', async () => {
  const lobby = await open({ winter: true });
  try {
    await lobby.page.evaluate(() => { const d = window.__dogfight; for (const [i, n] of ['호시아', '별빛조종사', 'Cipher'].entries()) d.onCmd({ uid: `h${i}`, nick: n, text: '!출격' }); d.step(1 / 30, 90); });
    await lobby.page.waitForTimeout(150);
    await lobby.page.screenshot({ path: new URL('lobby-winter.png', SHOTS).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
    assert.deepEqual(lobby.errors, []);
  } finally { await lobby.page.close(); }
  const { page, errors } = await open({ winter: true, santa: true });
  try {
    await page.evaluate(() => { const d = window.__dogfight; for (const [i, n] of ['호시아', '별빛조종사', 'Cipher'].entries()) d.onCmd({ uid: `h${i}`, nick: n, text: '!출격' }); });
    await runUntil(page, (s) => s.phase === 'fight', 60);
    await page.evaluate(() => window.__dogfight.step(1 / 30, 30 * 30));
    await page.waitForTimeout(150);
    await page.screenshot({ path: new URL('santa-fight.png', SHOTS).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

// ---------- balance in the real layer ----------
// n escorts = n/2 viewers + AI wingmen (the 최소 기체 수 setting). Active viewers fire something every ~2 s; idle ones only join.
async function winRate(n, active, rounds) {
  const { page, errors } = await open({ fighters: n, lobby: 5 });
  try {
    const won = await page.evaluate(([n, active, rounds]) => {
      const d = window.__dogfight, humans = Math.max(1, Math.floor(n / 2)), CMDS = ['!미사일', '!플레어', '!회피', '!특수', '!미사일'];
      let wins = 0; const why = {};
      for (let r = 0; r < rounds; r++) {
        let seed = r + 1;
        Math.random = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
        for (let i = 0; i < humans; i++) d.onCmd({ uid: `h${i}`, nick: `P${i}`, text: '!출격' });
        d.onCmd({ uid: 's', nick: 'A', role: 'streamer', text: '!산타' });
        let guard = 0;
        while (d.state().phase !== 'fight' && guard++ < 4000) d.step(1 / 30);
        if (d.state().allies !== n) throw new Error(`expected ${n} allies, got ${d.state().allies}`);
        let tick = 0;
        while (d.state().phase === 'fight') {
          d.step(1 / 30);
          if (active && ++tick % 60 === 0) for (let i = 0; i < humans; i++) d.onCmd({ uid: `h${i}`, nick: `P${i}`, text: CMDS[Math.floor(Math.random() * CMDS.length)] });
        }
        const e = d.state(); if (e.santaWon) wins++; why[e.santaWhy] = (why[e.santaWhy] || 0) + 1;
        guard = 0;
        while (d.state().phase !== 'lobby' && guard++ < 4000) d.step(1 / 30);
      }
      return { wins, why };
    }, [n, active, rounds]);
    assert.deepEqual(errors, []);
    return { rate: won.wins / rounds, why: won.why };
  } finally { await page.close(); }
}
const ROUNDS = Number(process.env.SANTA_ROUNDS || 120);
for (const n of [4, 6, 12]) {
  test(`balance in the real layer, n=${n}: active chat beats idle chat and neither is a lock`, { timeout: 600000 }, async () => {
    const A = await winRate(n, true, ROUNDS), I = await winRate(n, false, ROUNDS), active = A.rate, idle = I.rate;
    console.log(`  layer n=${n}: active ${(active * 100).toFixed(0)} %  idle ${(idle * 100).toFixed(0)} %  (${ROUNDS} rounds each; active ends ${JSON.stringify(A.why)}, idle ends ${JSON.stringify(I.why)})`);
    assert.ok(active > idle, 'active is higher');
    assert.ok(active >= 0.65 && active <= 0.90, `active ${active}`);
    assert.ok(active - idle >= 0.25, `gap ${active - idle}`);
    assert.ok(idle >= 0.15 && idle <= 0.50, `idle ${idle}`);
  });
}
