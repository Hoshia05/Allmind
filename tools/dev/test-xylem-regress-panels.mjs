// Regressions from the 2026-12-11 bug hunt in the Xylem settings panels; the BH numbers are the findings.
//   node --test tools/dev/test-xylem-regress-panels.mjs     (Playwright: npm install --no-save playwright; npx playwright install chromium)
// Headless, self-contained: the real panel scripts run against a faked server (page.route), no mock or Allmind process needed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { DEFAULTS } from '../../modules/xylem/poker-settings.js';

const ORIGIN = 'http://panel.test';
let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

async function openPanel(script, api) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><div id="root"></div>' });
    if (url.pathname.startsWith('/xylem/')) {
      const file = new URL(`../../public/xylem/${url.pathname.slice(7)}`, import.meta.url);
      return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: fs.readFileSync(file) });
    }
    const req = route.request();
    let body = null;
    try { body = req.postDataJSON(); } catch {}
    const result = api(url.pathname, req.method(), body);
    if (result === 'NETWORK_ERROR') return route.abort();
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(result ?? { ok: true }) });
  });
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(async (name) => {
    window.confirm = () => true;
    window.EventSource = class { addEventListener(n, fn) { (window.sse ||= {})[n] = fn; } close() {} };
    const x = {
      esc: (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`),
      post: async (p, b) => (await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b ?? {}) })).json(),
      toast: () => {}, refresh: () => {}, copy: () => {}, onState: () => () => {}, state: {}, params: {},
    };
    const m = await import(`/xylem/${name}`);
    m.mount(document.getElementById('root'), x);
  }, script);
  return { page, errors };
}

test('BH3 after 끝내기, changing another rule does not switch 친구 테스트 모드 back on', async () => {
  const settings = { ...DEFAULTS, friendTest: false };
  let phase = 'idle';
  const sent = [];
  const panel = () => ({ view: { phase, felt: settings.felt }, settings: { ...settings }, presets: {}, publicUrl: '', sounds: [] });
  const { page, errors } = await openPanel('poker.panel.js', (path, method, body) => {
    if (path === '/api/poker/settings') { sent.push(body.settings); Object.assign(settings, body.settings); }
    if (path === '/api/poker/start') phase = 'between';
    if (path === '/api/poker/stop') { phase = 'idle'; settings.friendTest = false; } // what Poker._closeSession does
    return { ok: true, poker: panel() };
  });
  try {
    await page.waitForSelector('#s_friendTest');
    await page.check('#s_friendTest');
    await page.click('#pkStart');
    await page.waitForFunction(() => !document.getElementById('pkStop').disabled);
    await page.click('#pkStop');
    await page.waitForFunction(() => !document.getElementById('pkStart').disabled);
    assert.equal(settings.friendTest, false, 'precondition: the server turned it off');
    const before = sent.length;
    await page.fill('#s_hands', '7');
    await page.locator('#s_hands').blur();
    while (sent.length === before) await page.waitForTimeout(20);
    assert.deepEqual(errors, []);
    assert.equal(settings.friendTest, false, 'the stale checkbox re-armed it: the next session\'s public page takes votes by button');
    assert.equal(await page.isChecked('#s_friendTest'), false, 'the checkbox shows what the server has');
  } finally { await page.close(); }
});

test('BH3 a session closed from another device refills the form', async () => {
  const settings = { ...DEFAULTS, friendTest: true };
  const panel = () => ({ view: { phase: settings.friendTest ? 'between' : 'idle', felt: settings.felt }, settings: { ...settings }, presets: {}, publicUrl: '', sounds: [] });
  const { page, errors } = await openPanel('poker.panel.js', () => ({ ok: true, poker: panel() }));
  try {
    await page.waitForFunction(() => document.getElementById('s_friendTest')?.checked);
    settings.friendTest = false; // closed elsewhere
    await page.evaluate((v) => window.sse.state({ data: JSON.stringify(v) }), panel().view);
    await page.waitForFunction(() => !document.getElementById('s_friendTest').checked);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('BH7 a double tap sends one action, and a fast legit next action is accepted at once', async () => {
  const sent = [];
  const panel = () => ({
    view: { phase: 'hand', handNo: 1, actionNo: sent.length, street: 'flop', legal: { actions: ['check', 'fold'], callAmount: 0, raiseTo: {} } },
    settings: { ...DEFAULTS }, presets: {}, publicUrl: '', sounds: [],
  });
  const { page, errors } = await openPanel('poker.panel.js', (path, method, body) => {
    if (path === '/api/poker/act') sent.push(body);
    return { ok: true, poker: panel() };
  });
  try {
    await page.waitForSelector('[data-act="check"]');
    // two taps in the same instant on the same drawn decision: only the first is sent
    await page.evaluate(() => { const b = document.querySelector('[data-act="check"]'); b.click(); b.click(); });
    await page.waitForSelector('[data-act="check"][data-no="1"]');
    await page.evaluate(() => { const b = document.querySelector('[data-act="check"]'); b.dataset.no = '0'; b.click(); b.dataset.no = '1'; });
    assert.deepEqual(sent, [{ action: 'check', actionNo: 0 }]);
    // the next decision is tappable immediately, with no fixed pause after the request
    await page.click('[data-act="check"]');
    await page.waitForSelector('[data-act="check"][data-no="2"]');
    await page.click('[data-act="check"]');
    await page.waitForSelector('[data-act="check"][data-no="3"]');
    assert.deepEqual(sent, [{ action: 'check', actionNo: 0 }, { action: 'check', actionNo: 1 }, { action: 'check', actionNo: 2 }]);
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('BH7 permits retry after network failure and resets on a new session', async () => {
  let calls = 0, phase = 'hand';
  const panel = () => ({ view: { phase, handNo: 1, actionNo: 0, street: 'flop', legal: { actions: ['check'], callAmount: 0, raiseTo: {} } }, settings: { ...DEFAULTS }, presets: {}, publicUrl: '', sounds: [] });
  const { page, errors } = await openPanel('poker.panel.js', (path) => {
    if (path === '/api/poker/act' && ++calls === 1) return 'NETWORK_ERROR';
    return { ok: true, poker: panel() };
  });
  try {
    await page.waitForSelector('[data-act="check"]');
    await page.click('[data-act="check"]');
    await page.waitForTimeout(100);
    await page.click('[data-act="check"]');
    await page.waitForTimeout(100);
    assert.equal(calls, 2, 'failed request is retryable');
    await page.click('[data-act="check"]');
    await page.waitForTimeout(100);
    assert.equal(calls, 2, 'successful decision remains locked');
    phase = 'idle'; await page.evaluate((v) => window.sse.state({ data: JSON.stringify(v) }), panel().view);
    phase = 'hand'; await page.evaluate((v) => window.sse.state({ data: JSON.stringify(v) }), panel().view);
    await page.click('[data-act="check"]');
    await page.waitForTimeout(100);
    assert.equal(calls, 3, 'action numbers restart in a new session');
    assert.deepEqual(errors, []);
  } finally { await page.close(); }
});

test('BH6 importing a preset drops the older undo steps, so 되돌리기 cannot overwrite the imported set', async () => {
  let rev = 0;
  const stamp = () => ({ rev: `r.${++rev}`, prevRev: `r.${rev - 1}` });
  const doc = { enabled: true, images: {}, sets: { s1: { name: '겨울', items: [], ref: null } }, sceneMap: {}, fallback: null, snow: { density: 120, size: 100 }, scenes: [], scene: null, obs: false };
  let imported = false;
  const { page, errors } = await openPanel('decor.panel.js', (path, method, body) => {
    if (path === '/api/xylem/decor' && method === 'GET') return { ...structuredClone(doc), rev: `r.${rev}` };
    if (path.endsWith('/set')) { doc.sets[body.setId] = body.set; return { ok: true, setId: body.setId, set: body.set, ...stamp() }; }
    if (path.endsWith('/import')) { doc.sets.s1 = { name: '겨울 (가져온 것)', items: [], ref: null }; imported = true; return { ok: true, images: 0, added: 0, replaced: 1, mapped: 0, ...stamp() }; }
    return { ok: true };
  });
  try {
    page.on('dialog', (d) => d.accept('겨울 2'));
    await page.click('[data-action="set-rename"]'); // one undo step
    await page.waitForFunction(() => !document.querySelector('[data-hist="undo"]').disabled);
    await page.setInputFiles('[data-file="import"]', { name: 'p.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
    while (!imported) await page.waitForTimeout(20);
    await page.waitForFunction(() => document.querySelector('[data-field="set"]')?.textContent.includes('가져온 것') && !document.querySelector('.dec-fields').disabled);
    assert.deepEqual(errors, []);
    assert.equal(await page.locator('[data-hist="undo"]').isDisabled(), true,
      'undo is still offered and would replace the imported set with its pre-rename copy');
  } finally { await page.close(); }
});
