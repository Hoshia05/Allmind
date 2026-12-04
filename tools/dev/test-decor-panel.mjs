// Playwright tests for the 시즌 장식 editor (public/xylem/decor.panel.js): undo / redo and the global snow section.
// The panel is mounted on a tiny harness page against a mock of the decor HTTP contract (GET /api/xylem/decor, POST /set /set-delete
// /item /snow /map /enabled). Ephemeral local server (port 0); never touches 8080/9333. Run: node --test tools/dev/test-decor-panel.mjs
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const PUBLIC_DIR = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mMAAQAABQABo3pyYQAAAABJRU5ErkJggg==', 'base64');
const BASE = '/api/xylem/decor';

let server, base, browser, page, M;

const item = (id, x) => ({ id, img: 'picture', x, y: 300, w: 64, h: 64, z: 1, rot: 0, flip: false, opacity: 1, blinkMs: 700 });
const fresh = () => ({
  log: [], itemDelay: 0, failSet: false, failItem: false, failSnow: false, rev: 1000, gets: 0,
  doc: {
    enabled: true, obs: true, scene: 'Main', scenes: ['Main', 'BRB'], sceneMap: { Main: 'small' }, fallback: 'small',
    images: { picture: { name: 'Picture', file: 'fixture.png', w: 1, h: 1 }, other: { name: 'Other', file: 'other.png', w: 1, h: 1 } },
    sets: { small: { name: 'Small', ref: null, items: [item('one', 650), { ...item('two', 900), img: 'other' }], snow: { on: true, density: 90, region: { x: 0, y: 0, w: 1920, h: 1080 } } } },
    snow: { density: 120, size: 100 },
  },
});
const json = (res, o, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const body = (req) => new Promise((r) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => { try { r(s ? JSON.parse(s) : {}); } catch { r({}); } }); });

const HARNESS = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/xylem/xylem.css">
<div id="root" style="width:900px"></div>
<script type="module">
import { mount } from '/xylem/decor.panel.js';
window.__toasts = [];
const listeners = new Set();
const x = {
  state: { decor: { enabled: true, obs: true, scene: 'Main', set: 'Small' } },
  onState(fn) { listeners.add(fn); fn(this.state); return () => listeners.delete(fn); },
  esc: (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]),
  toast(t, bad) { window.__toasts.push({ t, bad: !!bad }); },
  refresh() {},
  async post(p, b = {}) {
    try {
      const r = await fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
      const j = await r.json();
      if (!j.ok) x.toast(j.error || '실패했어요', true);
      return j;
    } catch { x.toast('연결할 수 없어요', true); return { ok: false }; }
  },
};
window.__x = x; window.__mount = mount;
window.__unmount = mount(document.getElementById('root'), x);
window.__ok = true;
</script>`;

before(async () => {
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    if (p === '/harness.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(HARNESS); return; }
    if (p === BASE && req.method === 'GET') { M.gets++; return json(res, { ok: true, rev: M.rev, ...structuredClone(M.doc) }); }
    if (p.startsWith(BASE + '/img/')) { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); return; }
    if (p.startsWith(BASE + '/') && req.method === 'POST') {
      const route = p.slice(BASE.length + 1), b = await body(req);
      M.log.push({ route, body: b });
      // the decor contract: undo-capable writes present ifRev and are refused (409, nothing changes) when it is not the current rev
      if (['set', 'set-delete', 'map', 'snow'].includes(route) && b.ifRev !== undefined && b.ifRev !== M.rev) {
        return json(res, { ok: false, stale: true, rev: M.rev, error: '다른 곳에서 바뀌어서 되돌리지 않았어요. 최신 상태를 불러왔어요.' }, 409);
      }
      const ok = (o) => { const prevRev = M.rev; M.rev++; return json(res, { ok: true, rev: M.rev, prevRev, ...o }); };
      if (route === 'item') {
        if (M.itemDelay) await new Promise((r) => setTimeout(r, M.itemDelay));
        const set = M.doc.sets[b.setId], i = set?.items.find((o) => o.id === b.id);
        if (M.failItem) return json(res, { ok: false, error: '저장하지 못했어요' }, 400);
        if (!i) return json(res, { ok: false, error: '편집할 장식이 없어요' });
        Object.assign(i, b.patch);
        return ok({ item: i });
      }
      if (route === 'set') {
        if (M.failSet) return json(res, { ok: false, error: '저장하지 못했어요' });
        M.doc.sets[b.setId] = structuredClone(b.set);
        return ok({ setId: b.setId, set: M.doc.sets[b.setId] });
      }
      if (route === 'set-delete') {
        delete M.doc.sets[b.setId];
        for (const [k, v] of Object.entries(M.doc.sceneMap)) if (v === b.setId) delete M.doc.sceneMap[k];
        if (M.doc.fallback === b.setId) M.doc.fallback = null;
        return ok({});
      }
      if (route === 'map') { M.doc.sceneMap = b.sceneMap; M.doc.fallback = b.fallback; return ok({ sceneMap: b.sceneMap, fallback: b.fallback }); }
      if (route === 'snow') {
        if (M.failSnow) return json(res, { ok: false, error: '저장하지 못했어요' }, 400);
        const n = (v, lo, hi, d) => (Number.isFinite(Number(v)) && v !== null ? Math.max(lo, Math.min(hi, Math.round(Number(v)))) : d);
        M.doc.snow = { density: n(b.density, 0, 300, M.doc.snow.density), size: n(b.size, 50, 300, M.doc.snow.size) };
        return ok({ snow: M.doc.snow });
      }
      if (route === 'enabled') { M.doc.enabled = !!b.on; return ok({ enabled: M.doc.enabled }); }
      return json(res, { ok: false, error: '알 수 없는 요청이에요' });
    }
    const fp = path.resolve(PUBLIC_DIR, '.' + p);
    if (!fp.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return; }
    try { const buf = await fs.readFile(fp); res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream' }); res.end(buf); } catch { res.writeHead(404); res.end('nf'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); await new Promise((r) => server.close(r)); });

beforeEach(async () => {
  M = fresh();
  await page?.context().close();
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 1400 } });
  page = await ctx.newPage();
  page.dialogs = []; page.answer = null;
  page.on('dialog', (d) => { page.dialogs.push(d.message()); if (d.type() === 'prompt') d.accept(page.answer ?? d.defaultValue()); else d.accept(); });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  await page.goto(`${base}/harness.html`);
  await page.waitForFunction(() => window.__ok);
  await page.waitForSelector('.dec-piece');
});

// an edit made on another device: the document changes and the server revision moves on
const foreign = (fn) => { fn(M.doc); M.rev++; };
const posts = (route) => M.log.filter((l) => l.route === route);
const settle = (ms = 250) => page.waitForTimeout(ms);
const ctrl = async (combo) => { await page.keyboard.press(combo); await settle(); };
const hist = async () => [!(await page.locator('[data-hist=undo]').isDisabled()), !(await page.locator('[data-hist=redo]').isDisabled())];
const itemOf = (id) => M.doc.sets.small.items.find((i) => i.id === id);
const toasts = () => page.evaluate(() => window.__toasts.map((t) => t.t));
async function setRange(field, value) {
  await page.locator(`[data-field="${field}"]`).evaluate((el, v) => {
    el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}
async function dragPiece(id, dx, dy) {
  const b = await page.locator(`[data-piece="${id}"]`).boundingBox();
  const sx = b.x + 4, sy = b.y + 4;
  await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.move(sx + dx, sy + dy, { steps: 6 }); await page.mouse.up();
  await settle();
}
const select = async (id) => { await page.locator('[data-field="selection"]').selectOption(id); await settle(60); };

test('the per-set snow controls are gone and a 눈 내리기 section with 양 and 크기 sliders takes their place', async () => {
  for (const sel of ['[data-field="snow"]', '[data-field="density"]', '[data-field="edit-snow"]', '.dec-snow']) assert.equal(await page.locator(sel).count(), 0, sel);
  const card = page.locator('.dec-snowcard');
  assert.match(await card.innerText(), /눈 내리기/);
  assert.match(await card.innerText(), /위치·크기·장면별 표시는 배치에서/);
  assert.equal(await page.locator('[data-field="snow-density"]').inputValue(), '120');
  assert.equal(await page.locator('[data-field="snow-size"]').inputValue(), '100');
});

test('the snow sliders post the global settings live, debounced, and one change is one undo step', async () => {
  await page.locator('[data-field="snow-density"]').evaluate((el) => {
    for (const v of ['150', '180', '210']) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  await settle(400);
  assert.deepEqual(M.doc.snow, { density: 210, size: 100 }, 'live, before the slider is released');
  assert.ok(posts('snow').length < 3, 'debounced, not one POST per input event');
  await page.locator('[data-field="snow-density"]').evaluate((el) => el.dispatchEvent(new Event('change', { bubbles: true })));
  await setRange('snow-size', 160); await settle(400);
  assert.deepEqual(M.doc.snow, { density: 210, size: 160 });
  await ctrl('Control+z');
  assert.deepEqual(M.doc.snow, { density: 210, size: 100 });
  assert.equal(await page.locator('[data-field="snow-size"]').inputValue(), '100');
  await ctrl('Control+z');
  assert.deepEqual(M.doc.snow, { density: 120, size: 100 }, 'the whole density drag is one step');
  await ctrl('Control+Shift+z');
  assert.deepEqual(M.doc.snow, { density: 210, size: 100 });
});

test('buttons start disabled and follow the history', async () => {
  assert.deepEqual(await hist(), [false, false]);
  assert.equal(await page.locator('[data-hist=undo]').getAttribute('title'), 'Ctrl+Z');
  assert.equal(await page.locator('[data-hist=redo]').getAttribute('title'), 'Ctrl+Shift+Z');
  await select('one');
  await setRange('rot', 30); await settle();
  assert.deepEqual(await hist(), [true, false]);
  await page.locator('[data-hist=undo]').click(); await settle();
  assert.deepEqual(await hist(), [false, true]);
  assert.match(await page.locator('.dec-histmsg').innerText(), /되돌렸어요/);
  await page.locator('[data-hist=redo]').click(); await settle();
  assert.match(await page.locator('.dec-histmsg').innerText(), /다시 했어요/);
  assert.equal(itemOf('one').rot, 30);
});

test('undo of an item drag re-stores the whole set once; redo puts it back', async () => {
  await dragPiece('one', 60, 30);
  const moved = itemOf('one').x;
  assert.notEqual(moved, 650);
  assert.deepEqual(await hist(), [true, false], 'the whole drag is one step');
  await ctrl('Control+z');
  assert.equal(itemOf('one').x, 650);
  const u = posts('set').at(-1);
  assert.equal(u.body.setId, 'small');
  assert.equal(u.body.set.items.find((i) => i.id === 'one').x, 650);
  assert.deepEqual(await hist(), [false, true]);
  await ctrl('Control+y');
  assert.equal(itemOf('one').x, moved);
  assert.deepEqual(page.errors, []);
});

test('undo of an item delete and of a reorder re-stores the set', async () => {
  await select('two');
  await page.locator('[data-action="item-delete"]').click(); await settle();
  assert.equal(M.doc.sets.small.items.length, 1);
  await ctrl('Control+z');
  assert.deepEqual(M.doc.sets.small.items.map((i) => i.id), ['one', 'two']);
  await select('one');
  await page.locator('[data-action="raise"]').click(); await settle();
  const zs = () => Object.fromEntries(M.doc.sets.small.items.map((i) => [i.id, i.z]));
  assert.deepEqual(zs(), { one: 1, two: 0 });
  await ctrl('Control+z');
  assert.deepEqual(zs(), { one: 1, two: 1 });
  await ctrl('Control+Shift+z');
  assert.deepEqual(zs(), { one: 1, two: 0 });
});

test('an added item can be undone and a slider change is a step of its own', async () => {
  await page.locator('[data-action="image-add"][data-id="other"]').click(); await settle();
  assert.equal(M.doc.sets.small.items.length, 3);
  await ctrl('Control+z');
  assert.equal(M.doc.sets.small.items.length, 2);
  await select('one');
  await setRange('opacity', 0.4); await settle();
  await setRange('opacity', 0.2); await settle();
  await ctrl('Control+z'); assert.equal(itemOf('one').opacity, 0.4);
  await ctrl('Control+z'); assert.equal(itemOf('one').opacity, 1);
});

test('undo waits for the item patch that is still on its way, then restores the snapshot on top of it', async () => {
  M.itemDelay = 250;
  await select('one');
  await setRange('rot', 45);
  await page.keyboard.press('Control+z');       // the patch is queued / in flight
  await settle(900);
  const order = M.log.map((l) => l.route).filter((r) => r === 'item' || r === 'set');
  assert.deepEqual(order, ['item', 'set']);
  assert.equal(itemOf('one').rot, 0, 'the stale patch cannot land after the undo');
});

test('rename and delete of a set are undoable; a deleted set comes back with its scene connections', async () => {
  page.answer = 'Renamed';
  await page.locator('[data-action="set-rename"]').click(); await settle();
  assert.equal(M.doc.sets.small.name, 'Renamed');
  await ctrl('Control+z');
  assert.equal(M.doc.sets.small.name, 'Small');
  await page.locator('[data-action="set-delete"]').click(); await settle();
  assert.deepEqual(Object.keys(M.doc.sets), []);
  assert.deepEqual([M.doc.sceneMap, M.doc.fallback], [{}, null]);
  await ctrl('Control+z');
  assert.equal(M.doc.sets.small.name, 'Small');
  assert.equal(M.doc.sets.small.items.length, 2);
  assert.deepEqual([M.doc.sceneMap, M.doc.fallback], [{ Main: 'small' }, 'small']);
  await ctrl('Control+Shift+z');
  assert.deepEqual(Object.keys(M.doc.sets), [], 'redo deletes it again');
});

test('the reference image field is undoable', async () => {
  await page.locator('[data-field="ref"]').selectOption('picture'); await settle();
  assert.equal(M.doc.sets.small.ref, 'picture');
  await ctrl('Control+z');
  assert.equal(M.doc.sets.small.ref, null);
});

test('undo of a set edit sends the revision it last saw; a foreign edit makes the server refuse it and nothing is overwritten', async () => {
  await select('one');
  await setRange('rot', 20); await settle();
  const seen = M.rev;
  foreign((d) => { d.sets.small.items.find((i) => i.id === 'two').x = 1500; }); // another device moved a different item of the same set
  await ctrl('Control+z');
  const tries = posts('set');
  assert.equal(tries.length, 1);
  assert.equal(tries[0].body.ifRev, seen, 'the undo write carries the rev of our last response, not a fresh read');
  assert.equal(itemOf('two').x, 1500, 'the foreign edit is intact');
  assert.equal(itemOf('one').rot, 20, 'nothing was restored');
  assert.deepEqual(await hist(), [false, false]);
  assert.ok((await toasts()).some((t) => t === '다른 곳에서 바뀌어서 되돌리지 않았어요. 최신 상태를 불러왔어요.'));
  assert.equal(await page.locator('[data-piece="two"]').evaluate((el) => el.style.left), 1500 / 1920 * 100 + '%', 'the panel shows the latest state');
});

test('a foreign snow change wins over our undo of the snow slider', async () => {
  await setRange('snow-density', 200); await settle();
  assert.equal(M.doc.snow.density, 200);
  foreign((d) => { d.snow = { density: 5, size: 100 }; });
  await ctrl('Control+z');
  assert.notEqual(posts('snow').at(-1).body.ifRev, undefined);
  assert.equal(M.doc.snow.density, 5, 'the other device keeps its value');
  assert.deepEqual(await hist(), [false, false]);
  assert.equal(await page.locator('[data-field="snow-density"]').inputValue(), '5', 'the slider shows the server value');
});

test('a foreign change also stops a stale undo of a set deletion', async () => {
  await page.locator('[data-action="set-delete"]').click(); await settle();
  assert.equal(M.doc.sets.small, undefined);
  assert.deepEqual(await hist(), [true, false]);
  foreign((d) => { d.fallback = null; });
  await ctrl('Control+z');
  assert.equal(M.doc.sets.small, undefined, 'the set was not brought back over a newer state');
  assert.deepEqual(await hist(), [false, false]);
});

test('a second undo step after a successful one still works: the panel follows the revisions of its own responses', async () => {
  await select('one'); await setRange('rot', 20); await settle();
  await setRange('rot', 45); await settle();
  await ctrl('Control+z'); await ctrl('Control+z');
  assert.equal(itemOf('one').rot, 0);
  assert.equal(posts('set').length, 2);
  assert.equal(posts('set')[1].body.ifRev, posts('set')[0].body.ifRev + 1, 'the second undo presents the first one response rev');
  await ctrl('Control+Shift+z');
  assert.equal(itemOf('one').rot, 20);
});

test('a failed live item save clears the history, reloads the server state and shows the error', async () => {
  await select('two'); await page.locator('[data-action="item-delete"]').click(); await settle();
  assert.deepEqual(await hist(), [true, false]);
  await select('one');
  M.failItem = true;
  const gets = M.gets;
  await setRange('rot', 33); await settle(500);
  assert.deepEqual(await hist(), [false, false]);
  assert.ok(M.gets > gets, 'the authoritative state was reloaded');
  assert.equal(await page.locator('[data-field="rot"]').inputValue(), '0', 'the field shows what the server has');
  assert.ok((await toasts()).some((t) => /저장하지 못했어요/.test(t)));
  M.failItem = false;
  await ctrl('Control+z');
  assert.equal(posts('set').length, 1, 'only the delete of item two was stored; the undo did nothing');
});

test('a failed live snow save clears the history, reloads and an undo cannot write the old value over the server data', async () => {
  await setRange('snow-density', 150); await settle();
  assert.deepEqual(await hist(), [true, false]);
  M.failSnow = true;
  const gets = M.gets;
  await setRange('snow-density', 250); await settle(500);
  assert.deepEqual(await hist(), [false, false]);
  assert.ok(M.gets > gets);
  assert.equal(await page.locator('[data-field="snow-density"]').inputValue(), '150', 'back to what the server has');
  M.failSnow = false;
  const n = posts('snow').length;
  await ctrl('Control+z');
  assert.equal(posts('snow').length, n, 'no undo write');
  assert.equal(M.doc.snow.density, 150);
});

test('a rejected request (network error) on a live save is handled the same way', async () => {
  await select('one');
  await page.route('**/api/xylem/decor/item', (r) => r.abort());
  await setRange('rot', 12); await settle(500);
  await page.unroute('**/api/xylem/decor/item');
  assert.deepEqual(await hist(), [false, false]);
  assert.equal(await page.locator('[data-field="rot"]').inputValue(), '0');
});

test('pointercancel puts the item back where it started, sends that, and pushes no undo step', async () => {
  const b = await page.locator('[data-piece="one"]').boundingBox();
  await page.mouse.move(b.x + 4, b.y + 4); await page.mouse.down(); await page.mouse.move(b.x + 124, b.y + 64, { steps: 6 });
  await page.waitForTimeout(150);                                // a patch with the moved position is already on its way
  assert.ok(posts('item').length > 0);
  await page.locator('[data-piece="one"]').dispatchEvent('pointercancel', { pointerId: 1, bubbles: true });
  await settle(400);
  await page.mouse.up();
  assert.equal(itemOf('one').x, 650, 'the server ends at the start position');
  assert.equal(posts('item').at(-1).body.patch.x, 650, 'the last patch is the start state');
  assert.deepEqual(await hist(), [false, false], 'no undo entry');
  assert.ok(Math.abs(parseFloat(await page.locator('[data-piece="one"]').evaluate((el) => el.style.left)) - 650 / 1920 * 100) < 0.01);
});

test('an image deleted on another device makes a stale undo a refusal, not a write', async () => {
  await select('two');
  await page.locator('[data-action="item-delete"]').click(); await settle();
  foreign((d) => { delete d.images.other; });
  await ctrl('Control+z');
  assert.equal(M.doc.sets.small.items.length, 1, 'the item that needs the deleted image was not brought back');
  assert.deepEqual(await hist(), [false, false]);
});

test('a refused save drops the whole history', async () => {
  await select('two');
  await page.locator('[data-action="item-delete"]').click(); await settle();
  await select('one'); await setRange('rot', 10); await settle();
  assert.deepEqual(await hist(), [true, false]);
  M.failSet = true;
  await ctrl('Control+z');
  assert.deepEqual(await hist(), [false, false]);
});

test('Ctrl+Z in a select is left alone, a focused button still works, and unmounting removes the listener', async () => {
  await select('one'); await setRange('rot', 15); await settle();
  await page.locator('[data-field="selection"]').focus();
  await page.keyboard.press('Control+z'); await settle();
  assert.equal(posts('set').length, 0);
  await page.locator('[data-hist=undo]').focus();
  await ctrl('Control+z');
  assert.equal(itemOf('one').rot, 0);
  await page.evaluate(() => window.__unmount());
  const n = posts('set').length;
  await ctrl('Control+Shift+z');
  assert.equal(posts('set').length, n, 'no listener after unmount');
});

test('the history survives a remount while the server copy is unchanged and is dropped when it changed', async () => {
  await select('one'); await setRange('rot', 15); await settle();
  const remount = async () => {
    await page.evaluate(() => { window.__unmount(); document.getElementById('root').innerHTML = ''; window.__unmount = window.__mount(document.getElementById('root'), window.__x); });
    await page.waitForSelector('.dec-piece'); await settle(100);
  };
  await remount();
  assert.deepEqual(await hist(), [true, false]);
  await ctrl('Control+z');
  assert.equal(itemOf('one').rot, 0);
  await select('one'); await setRange('rot', 25); await settle();
  foreign((d) => { d.sets.small.items.find((i) => i.id === 'two').x = 1400; }); // changed elsewhere while the panel was closed
  await page.evaluate(() => window.__unmount());
  await page.evaluate(() => { document.getElementById('root').innerHTML = ''; window.__unmount = window.__mount(document.getElementById('root'), window.__x); });
  await page.waitForSelector('.dec-piece'); await settle(100);
  assert.deepEqual(await hist(), [false, false]);
});

test('review sequence (snow): A edits, B edits, A makes an unconditional write, A undoes - nothing is overwritten', async () => {
  await setRange('snow-density', 200); await settle();
  foreign((d) => { d.snow = { density: 250, size: 100 }; });
  await page.locator('[data-field="enabled"]').uncheck(); await settle();   // A's own unconditional write: its prevRev shows the gap
  assert.deepEqual(await hist(), [false, false], 'the gap cleared the history');
  const n = posts('snow').length;
  await ctrl('Control+z');
  assert.equal(posts('snow').length, n, 'no undo write');
  assert.equal(M.doc.snow.density, 250);
  assert.equal(M.doc.enabled, false, 'the write itself stayed applied');
  assert.equal(await page.locator('[data-field="snow-density"]').inputValue(), '250', 'reloaded');
});

test('review sequence (set): a foreign edit followed by our own live item patch drops the history', async () => {
  await select('one'); await setRange('rot', 20); await settle();
  foreign((d) => { d.sets.small.items.find((i) => i.id === 'two').x = 1500; });
  await setRange('opacity', 0.5); await settle(400);                       // our /item patch lands after the foreign write
  assert.deepEqual(await hist(), [false, false]);
  const n = posts('set').length;
  await ctrl('Control+z');
  assert.equal(posts('set').length, n);
  assert.equal(itemOf('two').x, 1500);
});

test('review: a foreign edit during a drag clears the history and the drag does not bring its pre-gap snapshot back', async () => {
  const b = await page.locator('[data-piece="one"]').boundingBox();
  await page.mouse.move(b.x + 4, b.y + 4);
  await page.mouse.down();
  foreign((d) => { d.sets.small.items.find((i) => i.id === 'two').x = 1500; });
  await page.mouse.move(b.x + 55, b.y + 20);
  await settle(300);                                   // our /item patch lands with a gap: history cleared, state reloaded
  await page.mouse.up();
  await settle(300);
  assert.deepEqual(await hist(), [false, false]);
  const n = posts('set').length;
  await ctrl('Control+z');
  assert.equal(posts('set').length, n, 'no undo write');
  assert.equal(itemOf('two').x, 1500, 'the foreign edit is intact');
});

test('a snow slider gesture that spans a gap does not push its old value at change', async () => {
  await page.locator('[data-field="snow-density"]').evaluate((el) => { el.value = '200'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  foreign((d) => { d.snow = { density: 5, size: 100 }; });   // before our debounced POST goes out
  await settle(400);                                          // the POST lands with a gap
  await page.locator('[data-field="snow-density"]').evaluate((el) => { el.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle(100);
  assert.deepEqual(await hist(), [false, false]);
  const n = posts('snow').length;
  await ctrl('Control+z');
  assert.equal(posts('snow').length, n);
});

test('a refused write during a drag also keeps the drag out of the history', async () => {
  const b = await page.locator('[data-piece="one"]').boundingBox();
  await page.mouse.move(b.x + 4, b.y + 4);
  await page.mouse.down();
  M.failItem = true;
  await page.mouse.move(b.x + 55, b.y + 20);
  await settle(300);
  M.failItem = false;
  await page.mouse.up();
  await settle(300);
  assert.deepEqual(await hist(), [false, false]);
});
