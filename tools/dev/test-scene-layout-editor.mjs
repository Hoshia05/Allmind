// Playwright tests for the per-scene 오버레이 배치 editor (public/xylem/layout.panel.js); spec: vault "HANDOFF 2026-12-02 Per-scene layouts".
// The panel is mounted on a tiny harness page with a fake Xylem host (`x`) against a mock of the written HTTP contract
// (GET /layout, POST /layer /layout /reset /scene-layout /layer-global, plus the text / decor global switches). All data comes from the
// shared contract fixtures (tools/dev/fixtures/scene-layout-contract.mjs, supplied by Core) so editor and core agree on IDs and shapes.
// Uses an ephemeral local HTTP server (port 0); never touches 8080/9333. Run: node --test tools/dev/test-scene-layout-editor.mjs
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { FIXTURE_IDS as ID, FIXTURE_REVISIONS as REV, KOREAN_ERRORS, makeGetLayoutResponse, makeDefaultLayers, previewIframeUrl, makeMutationResponses } from './fixtures/scene-layout-contract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png' };
const CHAT = ID.PROGRAM_PROFILE, GAME = ID.INACTIVE_PROFILE, DEF = ID.DEFAULT_PROFILE;
const T1 = ID.TEXT_LAYER_1, T2 = ID.TEXT_LAYER_2, TREE = ID.TREE_LAYER, DECOR = ID.DECOR_LAYER, ROUL = ID.ROULETTE_LAYER;
const ORPHAN = ID.ORPHANED_SCENE, UNMAPPED = ID.UNMAPPED_SCENE;

let server, base, browser, page;
let M; // mock state

function fresh() {
  const g = makeGetLayoutResponse();
  const layout = g.layout;
  // a saved layout for a scene OBS no longer has (the fixture only names it)
  layout.profiles['scene-old'] = { name: ORPHAN, layers: makeDefaultLayers() };
  layout.sceneMap[ORPHAN] = 'scene-old';
  // the decor layer is locked in this suite so the locked-layer path has something to hit
  for (const p of Object.values(layout.profiles)) for (const l of p.layers) if (l.id === DECOR) l.locked = true;
  return {
    n: 100, rev: 1, log: [], failNext: null, getCount: 0, getHold: null,
    layout, obs: g.obs, defaults: g.defaults,
    boxes: [{ id: '1', visible: true }, { id: '2', visible: true }], decorOn: true,
  };
}
const revStr = () => `rev-${M.rev}`;
const view = () => ({ ok: true, layout: JSON.parse(JSON.stringify(M.layout)), defaults: M.defaults, activeTopics: [], connections: {}, obs: M.obs, revision: revStr() });
const err = (res, msg) => { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: msg })); };
const json = (res, o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const body = (req) => new Promise((r) => { let s = ''; req.on('data', (c) => { s += c; }); req.on('end', () => { try { r(s ? JSON.parse(s) : {}); } catch { r({}); } }); });

const HARNESS = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/xylem/xylem.css">
<div id="root" style="width:960px"></div>
<script type="module">
import { mount } from '/xylem/layout.panel.js';
localStorage.setItem('xylem.layout.snap', '0');
const listeners = new Set(); let state = null;
window.__toasts = [];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const x = {
  get state() { return state; },
  onState(fn) { listeners.add(fn); if (state) fn(state); return () => listeners.delete(fn); },
  esc, overlayUrl: (p) => 'http://localhost' + p, params: {}, copy() {}, go(id) { window.__went = id; }, refresh() {},
  toast(t, bad) { window.__toasts.push({ t, bad: !!bad }); },
  async post(p, b = {}) {
    try {
      const r = await fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
      const j = await r.json();
      if (!j.ok) x.toast(j.error || '실패했어요', true);
      return j;
    } catch { x.toast('Allmind에 연결할 수 없어요', true); return { ok: false }; }
  },
};
window.__push = (s) => { state = s; for (const f of listeners) f(state); };
window.__unmount = mount(document.getElementById('root'), x);
window.__ok = true;
</script>`;

before(async () => {
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;
    if (p === '/embed.html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<iframe width="600" height="850" src="/xylem/index.html?embed=1#layout"></iframe>'); return; }
    if (p === '/api/xylem/state') { const st = pollState(); st.allmind = 'test'; st.pack.version = '1'; st.pack.rollback = []; st.pack.modules.push({ id:'layout', name:'Layout', panel:'layout.panel.js' }); st.overlays = {}; return json(res, st); }
    if (p === '/api/xylem/events') { res.writeHead(200, {'content-type':'text/event-stream'}); res.end(); return; }
    if (p === '/harness.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(HARNESS); return; }
    if (p === '/xylem/overlay.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>stub</title>'); return; }
    if (p === '/api/xylem/overlay/layout' && req.method === 'GET') {
      M.getCount++;
      const snap = view();                       // what the reply carries is fixed NOW, even if it is held back
      const hold = M.getHold; M.getHold = null;
      if (hold) await hold;
      json(res, snap); return;
    }
    if (p.startsWith('/api/xylem/overlay/') && req.method === 'POST') {
      const b = await body(req);
      const route = p.slice('/api/xylem/overlay/'.length);
      M.log.push({ route, body: b });
      if (M.failNext) { const f = M.failNext; M.failNext = null; return err(res, f); }
      if (b.revision != null && b.revision !== revStr()) return err(res, KOREAN_ERRORS.STALE_REVISION);
      const prof = M.layout.profiles[b.profile === undefined ? DEF : b.profile];
      const touch = () => { M.rev++; };
      if (route === 'layer') {
        if (!prof) return err(res, KOREAN_ERRORS.PROFILE_NOT_FOUND);
        const l = prof.layers.find((o) => o.id === b.id);
        if (!l) return err(res, KOREAN_ERRORS.LAYER_NOT_FOUND);
        if (b.patch.rotation !== undefined && !(Number.isInteger(b.patch.rotation) && Math.abs(b.patch.rotation) <= 180)) return err(res, KOREAN_ERRORS.INVALID_ROTATION);
        Object.assign(l, b.patch); touch(); return json(res, { ok: true, layer: l, revision: revStr() });
      }
      if (route === 'layout') {
        if (!prof) return err(res, KOREAN_ERRORS.PROFILE_NOT_FOUND);
        for (const u2 of b.layers) if (!prof.layers.find((o) => o.id === u2.id)) return err(res, KOREAN_ERRORS.LAYER_NOT_FOUND);
        for (const u2 of b.layers) Object.assign(prof.layers.find((o) => o.id === u2.id), u2);
        touch(); return json(res, { ok: true, layers: prof.layers, revision: revStr() });
      }
      if (route === 'reset') { if (!prof) return err(res, KOREAN_ERRORS.PROFILE_NOT_FOUND); touch(); return json(res, { ok: true, layers: prof.layers, revision: revStr() }); }
      if (route === 'scene-layout') {
        const { scene, action } = b;
        if (action === 'copy') {
          if (!M.obs.scenes.includes(scene)) return err(res, KOREAN_ERRORS.SCENE_NOT_FOUND);
          const src = M.layout.profiles[b.sourceProfile];
          if (!src) return err(res, KOREAN_ERRORS.PROFILE_NOT_FOUND);
          if (Object.hasOwn(M.layout.sceneMap, scene) && !b.replace) return err(res, '이미 배치가 있어요');
          const id = `scene-${M.n++}`;
          M.layout.profiles[id] = { name: scene, layers: JSON.parse(JSON.stringify(src.layers)) };
          M.layout.sceneMap[scene] = id; touch();
          return json(res, { ok: true, profile: { id, name: scene, layers: M.layout.profiles[id].layers }, revision: revStr() });
        }
        if (action === 'clear') { delete M.layout.sceneMap[scene]; touch(); return json(res, { ok: true, profile: { id: DEF, name: '기본 배치', layers: M.layout.profiles[DEF].layers }, revision: revStr() }); }
      }
      if (route === 'layer-global') {
        if (b.id.startsWith('text:') || b.id === DECOR) return err(res, KOREAN_ERRORS.GLOBAL_USE_FEATURE_SWITCH);
        const set = new Set(M.layout.hiddenLayers); if (b.hidden) set.add(b.id); else set.delete(b.id);
        M.layout.hiddenLayers = [...set]; touch(); return json(res, { ok: true, hiddenLayers: M.layout.hiddenLayers, revision: revStr() });
      }
      return err(res, '알 수 없는 요청이에요');
    }
    if (p === '/api/text/set' && req.method === 'POST') { const b = await body(req); M.log.push({ route: 'text/set', body: b }); const bx = M.boxes.find((o) => o.id === b.id); if (bx) Object.assign(bx, b.patch); return json(res, { ok: true }); }
    if (p === '/api/xylem/decor/enabled' && req.method === 'POST') { const b = await body(req); M.log.push({ route: 'decor/enabled', body: b }); M.decorOn = !!b.on; return json(res, { ok: true }); }
    const fp = path.resolve(PUBLIC_DIR, '.' + p);
    if (!fp.startsWith(PUBLIC_DIR)) { res.writeHead(403); res.end(); return; }
    try { const buf = process.env.XYLEM_BASELINE_DIR && p.startsWith('/xylem/') ? await fs.readFile(path.join(process.env.XYLEM_BASELINE_DIR, p)) : await fs.readFile(fp); res.writeHead(200, { 'content-type': MIME[path.extname(fp)] || 'application/octet-stream' }); res.end(buf); } catch { res.writeHead(404); res.end('nf'); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); await new Promise((r) => server.close(r)); });

const pollState = () => ({ ok: true, pack: { modules: [{ id: 'text', name: '텍스트', icon: '✏', layers: [{ type: 'text', name: '텍스트', icon: '✏', topic: 'text', minSize: { w: 200, h: 80 }, fit: 'native', fitable: false }] }] }, overlay: { unified: 1, legacyWarnings: [], obs: M.obs, revision: revStr() }, text: { boxes: M.boxes }, decor: { enabled: M.decorOn } });
const push = () => page.evaluate((s) => window.__push(s), pollState());
async function open() {
  await page.reload(); await page.waitForFunction(() => window.__ok); await push(); await page.waitForSelector('#lyCanvas .lay-box');
}

beforeEach(async () => {
  M = fresh();
  await page?.context().close();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 1400 } });
  page = await ctx.newPage();
  page.__dialogs = []; page.__accept = true;
  page.on('dialog', (d) => { page.__dialogs.push(d.message()); if (page.__accept) d.accept(); else d.dismiss(); });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  await page.goto(`${base}/harness.html`);
  await page.waitForFunction(() => window.__ok);
  await push();
  await page.waitForSelector('#lyCanvas .lay-box');
});

const posts = (route) => M.log.filter((l) => l.route === route);
const settle = (ms = 250) => page.waitForTimeout(ms);
const canvasBox = () => page.locator('#lyCanvas').boundingBox();
const k = async () => (await canvasBox()).width / 1920;
const center = async (sel) => { const b = await page.locator(sel).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const layerOf = (profile, id) => M.layout.profiles[profile].layers.find((l) => l.id === id);
const targetVal = () => page.locator('#lyTarget').inputValue();
const num = (key) => page.locator(`#lyInsp input[data-k=${key}]`);
const row = (id) => `#lyList .lay-row[data-id="${id}"]`;
const pick = async (id) => { await page.click(row(id)); await settle(60); };
const setNum = async (key, v) => { await num(key).fill(String(v)); await num(key).dispatchEvent('change'); };
// move the selected layer by dragging its frame (it sits above every box, so other layers cannot take the pointer)
async function dragFrame(dx, dy, { steps = 4, hold } = {}) {
  const [sx, sy] = await center('#lyFrame'); const s = await k();
  await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.move(sx + dx * s, sy + dy * s, { steps });
  if (hold) await hold();
  await page.mouse.up();
}
// give a layer a known, small geometry (the fixture's text boxes are 1680 wide)
async function placeLayer(profile, id, g) { Object.assign(layerOf(profile, id), g); M.rev++; await open(); }

test('starts on the Program scene’s custom layout, shows 방송 중 apart from the edit target and lists every scene', async () => {
  assert.match(await page.locator('#lyLive').innerText(), /방송 중.*채팅화면/);
  assert.equal(await targetVal(), `scene:${ID.PROGRAM_SCENE}`);
  await pick(T1);
  assert.equal(await num('x').inputValue(), '80'); // the chat layout's own copy of the first text box
  const opts = await page.locator('#lyTarget option').allInnerTexts();
  assert.ok(opts[0].includes('기본 배치'));
  for (const n of [ID.PROGRAM_SCENE, ID.INACTIVE_SCENE, UNMAPPED]) assert.ok(opts.some((t) => t.includes(n)), opts.join('|'));
  assert.ok(opts.some((t) => t.includes(ORPHAN) && t.includes('사용 불가')), opts.join('|'));
});

test('starts on 기본 배치 when the Program scene has no custom layout', async () => {
  M.obs = { ...M.obs, programScene: UNMAPPED };
  await open();
  assert.equal(await targetVal(), 'default');
  await pick(T1);
  assert.equal(await num('x').inputValue(), '120');
});

test('numeric edit posts the captured profile and the last revision, and advances it per response', async () => {
  await pick(T1);
  await setNum('x', 710); await setNum('y', 120); await settle();
  const ps = posts('layer');
  assert.ok(ps.length >= 1);
  assert.deepEqual({ profile: ps[0].body.profile, id: ps[0].body.id, revision: ps[0].body.revision }, { profile: CHAT, id: T1, revision: REV.INITIAL });
  if (ps[1]) assert.equal(ps[1].body.revision, REV.AFTER_PATCH);
  assert.equal(layerOf(CHAT, T1).x, 710);
  assert.deepEqual(page.errors, []);
});

test('off-air edit: choosing 기본 배치 while Program is another scene writes only to default and keeps the label', async () => {
  await page.selectOption('#lyTarget', 'default'); await settle();
  await pick(T1);
  await setNum('x', 333); await settle();
  assert.equal(posts('layer').at(-1).body.profile, DEF);
  assert.equal(layerOf(DEF, T1).x, 333);
  assert.equal(layerOf(CHAT, T1).x, 80);
  assert.match(await page.locator('#lyLive').innerText(), /채팅화면/);
});

test('a Program cut mid-drag keeps the drag on its captured profile and does not move the selection', async () => {
  await placeLayer(CHAT, T1, { x: 100, y: 100, w: 400, h: 200 });
  await pick(T1);
  await dragFrame(60, 40, { hold: async () => { M.obs = { ...M.obs, programScene: ID.INACTIVE_SCENE }; await push(); await page.mouse.move(...(await center('#lyFrame')).map((v) => v + 5), { steps: 2 }); } });
  await settle();
  assert.ok(posts('layer').length > 0);
  assert.ok(posts('layer').every((p) => p.body.profile === CHAT));
  assert.equal(await targetVal(), `scene:${ID.PROGRAM_SCENE}`);
  assert.match(await page.locator('#lyLive').innerText(), /게임화면/);
  assert.ok(layerOf(CHAT, T1).x > 100);
});

test('a manual pick sticks across Program changes', async () => {
  await page.selectOption('#lyTarget', `scene:${ID.INACTIVE_SCENE}`); await settle();
  M.obs = { ...M.obs, programScene: UNMAPPED }; await push(); await settle();
  assert.equal(await targetVal(), `scene:${ID.INACTIVE_SCENE}`);
  await pick(T1);
  assert.equal(await num('x').inputValue(), '80');
  assert.equal(await num('rotation').inputValue(), '12');
});

test('unmapped scene shows inherited geometry read-only; 장면 배치 만들기 copies default and selects the copy', async () => {
  await page.selectOption('#lyTarget', `scene:${UNMAPPED}`); await settle();
  await pick(T1);
  assert.equal(await num('x').inputValue(), '120');
  assert.equal(await num('x').isDisabled(), true);
  const before = JSON.stringify(layerOf(CHAT, DECOR));
  await dragFrame(50, 50); await settle();
  assert.ok(posts('layer').every((p) => p.body.id !== DECOR)); // the pointer falls through a locked layer; the layer itself never moves
  assert.equal(JSON.stringify(layerOf(CHAT, DECOR)), before);
  assert.equal(await page.locator('#lyMake').isVisible(), true);
  await page.click('#lyMake'); await settle();
  const c = posts('scene-layout');
  assert.equal(c.length, 1);
  assert.deepEqual({ scene: c[0].body.scene, action: c[0].body.action, src: c[0].body.sourceProfile, revision: c[0].body.revision }, { scene: UNMAPPED, action: 'copy', src: DEF, revision: REV.INITIAL });
  assert.equal(await targetVal(), `scene:${UNMAPPED}`);
  assert.equal(await num('x').isDisabled(), false);
});

test('copy into an existing scene layout needs confirmation and sends replace:true; clear needs confirmation', async () => {
  page.__accept = false;
  await page.selectOption('#lyCopySrc', DEF); await page.click('#lyCopyBtn'); await settle();
  assert.equal(posts('scene-layout').length, 0);
  assert.ok(page.__dialogs.length >= 1 && page.__dialogs[0].includes(ID.PROGRAM_SCENE));
  page.__accept = true;
  await page.click('#lyCopyBtn'); await settle();
  const c = posts('scene-layout')[0];
  assert.equal(c.body.replace, true); assert.equal(c.body.sourceProfile, DEF);
  assert.equal(await targetVal(), `scene:${ID.PROGRAM_SCENE}`);
  page.__accept = false;
  await page.click('#lyUseDefault'); await settle();
  assert.equal(posts('scene-layout').length, 1);
  page.__accept = true;
  await page.click('#lyUseDefault'); await settle();
  assert.equal(posts('scene-layout')[1].body.action, 'clear');
  await pick(T1);
  assert.equal(await num('x').isDisabled(), true);
  assert.equal(await num('x').inputValue(), '120'); // inherits default again
});

test('orphaned saved scene is listed as unavailable, offers no copy, and can be removed explicitly', async () => {
  await page.selectOption('#lyTarget', `scene:${ORPHAN}`); await settle();
  assert.equal(await page.locator('#lyMake').isVisible(), false);
  assert.equal(await page.locator('#lyCopyBtn').isVisible(), false);
  await page.click('#lyUseDefault'); await settle();
  const c = posts('scene-layout').at(-1);
  assert.deepEqual({ s: c.body.scene, a: c.body.action }, { s: ORPHAN, a: 'clear' });
});

test('a scene named __proto__ is an ordinary key', async () => {
  M.obs = { ...M.obs, scenes: [...M.obs.scenes, '__proto__'] };
  await open();
  const opts = await page.locator('#lyTarget option').allInnerTexts();
  assert.ok(opts.some((t) => t.startsWith('__proto__') && t.includes('기본 배치 사용')), opts.join('|'));
  await page.selectOption('#lyTarget', 'scene:__proto__'); await settle();
  assert.equal(await page.locator('#lyMake').isVisible(), true);
  assert.deepEqual(page.errors, []);
});

test('local eye and the all-scenes hide are separate; each global control uses its own endpoint', async () => {
  await pick(ROUL);
  await page.click(`${row(ROUL)} [data-act=vis]`); await settle();
  assert.equal(layerOf(CHAT, ROUL).visible, false);
  assert.equal(posts('layer-global').length, 0);
  await pick(TREE);
  await page.click('#lyInsp [data-q=gvis]'); await settle();
  const g = posts('layer-global')[0];
  assert.deepEqual({ id: g.body.id, hidden: g.body.hidden }, { id: TREE, hidden: true });
  assert.ok(g.body.revision);
  assert.deepEqual(M.layout.hiddenLayers, [TREE]);
  assert.equal(layerOf(CHAT, TREE).visible, true); // the saved eye is untouched
  await page.click('#lyInsp [data-q=gvis]'); await settle();
  assert.equal(posts('layer-global')[1].body.hidden, false);
  await pick(T2);
  await page.click('#lyInsp [data-q=gvis]'); await settle();
  assert.deepEqual(posts('text/set')[0].body, { id: '2', patch: { visible: false } }); // the fixture's numeric boxId 2 → the string public id
  assert.equal(posts('layer-global').length, 2);
  await pick(DECOR);
  await page.click('#lyInsp [data-q=gvis]'); await settle();
  assert.deepEqual(posts('decor/enabled')[0].body, { on: false });
});

test('a globally hidden text box stays editable as an outline and the inspector states the scope', async () => {
  M.boxes[0].visible = false; await push(); await settle();
  assert.equal(await page.locator(`#lyCanvas .lay-box[data-id="${T1}"]`).evaluate((e) => e.classList.contains('hid')), true);
  await pick(T1);
  assert.match(await page.locator('#lyInsp').innerText(), /모든 장면에서 숨겨/);
  assert.match(await page.locator('#lyInsp [data-q=gvis]').innerText(), /모든 장면에서 보이기/);
  assert.equal(await num('x').isDisabled(), false);
});

test('rotation: numeric angle, ±15° touch buttons, clamp, rotate handle with Shift snap', async () => {
  await placeLayer(CHAT, T1, { x: 700, y: 100, w: 400, h: 200, rotation: 0 });
  await pick(T1);
  await setNum('rotation', 30); await settle();
  assert.equal(layerOf(CHAT, T1).rotation, 30);
  await page.click('#lyInsp [data-q="rot+15"]'); await settle();
  assert.equal(layerOf(CHAT, T1).rotation, 45);
  await page.click('#lyInsp [data-q="rot-15"]'); await page.click('#lyInsp [data-q="rot-15"]'); await settle();
  assert.equal(layerOf(CHAT, T1).rotation, 15);
  await setNum('rotation', 999); await settle();
  assert.equal(layerOf(CHAT, T1).rotation, 180);
  await setNum('rotation', 0); await settle();
  const [hx, hy] = await center('#lyFrame .lay-rot'); const s = await k();
  const b = await canvasBox();
  const cx = b.x + 900 * s, cy = b.y + 200 * s; // the layer's centre
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(cx + 200 * s, cy + 2 * s, { steps: 4 }); await page.mouse.up(); await settle();
  assert.ok(Math.abs(layerOf(CHAT, T1).rotation - 90) <= 3, `rotation ${layerOf(CHAT, T1).rotation}`);
  await page.keyboard.down('Shift');
  await page.mouse.move(...(await center('#lyFrame .lay-rot'))); await page.mouse.down(); await page.mouse.move(cx + 150 * s, cy - 120 * s, { steps: 4 }); await page.mouse.up();
  await page.keyboard.up('Shift'); await settle();
  assert.equal(layerOf(CHAT, T1).rotation % 15, 0);
  assert.deepEqual(posts('layer').filter((p) => p.body.patch.rotation !== undefined && !Number.isInteger(p.body.patch.rotation)), []);
});

test('rotated resize drags in local axes and keeps the opposite corner fixed', async () => {
  await placeLayer(CHAT, T1, { x: 400, y: 300, w: 400, h: 200, rotation: 90 });
  await pick(T1);
  const [hx, hy] = await center('#lyFrame .lay-h[data-h=se]'); const s = await k();
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx, hy + 100 * s, { steps: 4 }); await page.mouse.up(); await settle();
  const l = layerOf(CHAT, T1);
  const near = (a, b) => Math.abs(a - b) <= 3;
  assert.ok(near(l.w, 500) && near(l.h, 200) && near(l.x, 350) && near(l.y, 350) && l.rotation === 90, JSON.stringify(l));
});

test('Shift (or 비율 유지) keeps the aspect on a corner drag', async () => {
  await placeLayer(CHAT, ROUL, { x: 200, y: 200, w: 600, h: 600 });
  await pick(ROUL);
  const [hx, hy] = await center('#lyFrame .lay-h[data-h=se]'); const s = await k();
  await page.keyboard.down('Shift');
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx + 100 * s, hy + 20 * s, { steps: 4 }); await page.mouse.up();
  await page.keyboard.up('Shift'); await settle();
  let l = layerOf(CHAT, ROUL);
  assert.ok(Math.abs(l.w / l.h - 1) < 0.02 && l.w > 600, JSON.stringify(l));
  await page.check('#lyKeep');
  const [h2x, h2y] = await center('#lyFrame .lay-h[data-h=se]');
  await page.mouse.move(h2x, h2y); await page.mouse.down(); await page.mouse.move(h2x + 40 * s, h2y - 10 * s, { steps: 4 }); await page.mouse.up(); await settle();
  l = layerOf(CHAT, ROUL);
  assert.ok(Math.abs(l.w / l.h - 1) < 0.02, JSON.stringify(l));
});

test('Shift+corner clamps one scale to BOTH axes at the limits (no shape break at min/max)', async () => {
  await placeLayer(CHAT, ROUL, { x: 200, y: 200, w: 400, h: 100 }); // 4:1
  await pick(ROUL);
  let [hx, hy] = await center('#lyFrame .lay-h[data-h=se]'); const s = await k();
  await page.keyboard.down('Shift');
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx - 900 * s, hy - 900 * s, { steps: 4 }); await page.mouse.up();
  await page.keyboard.up('Shift'); await settle();
  let l = layerOf(CHAT, ROUL);
  assert.ok(l.h >= 64 && l.w >= 64 && Math.abs(l.w / l.h - 4) < 0.1, JSON.stringify(l)); // the short side stops at 64, the long side follows (256), not 64×64
  [hx, hy] = await center('#lyFrame .lay-h[data-h=se]');
  await page.keyboard.down('Shift');
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx + 1500 * s, hy + 1500 * s, { steps: 4 }); await page.mouse.up();
  await page.keyboard.up('Shift'); await settle();
  l = layerOf(CHAT, ROUL);
  assert.ok(l.w <= 1920 && l.h <= 1080 && Math.abs(l.w / l.h - 4) < 0.1, JSON.stringify(l));
});

test('pointercancel reverts the gesture; a lost capture ends it without a runaway drag', async () => {
  await placeLayer(CHAT, T1, { x: 100, y: 100, w: 400, h: 200 });
  await pick(T1);
  let [sx, sy] = await center('#lyFrame'); const s = await k();
  await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.move(sx + 80 * s, sy + 40 * s, { steps: 3 }); await settle(120);
  assert.ok(layerOf(CHAT, T1).x > 100);
  await page.evaluate(() => document.getElementById('lyCanvas').dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })));
  await settle(); await page.mouse.up(); await settle();
  assert.deepEqual([layerOf(CHAT, T1).x, layerOf(CHAT, T1).y], [100, 100]);
  [sx, sy] = await center('#lyFrame');
  await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.move(sx + 40 * s, sy, { steps: 3 }); await settle(120);
  await page.evaluate(() => document.getElementById('lyCanvas').releasePointerCapture(1));
  const mid = layerOf(CHAT, T1).x;
  await page.mouse.move(sx + 200 * s, sy, { steps: 3 }); await settle(); await page.mouse.up(); await settle();
  assert.equal(layerOf(CHAT, T1).x, mid);
});

test('locked layers cannot be dragged and show no resize handles', async () => {
  await pick(DECOR);
  assert.equal(await page.locator('#lyFrame .lay-h:visible, #lyFrame .lay-rot:visible').count(), 0);
  const before = JSON.stringify(layerOf(CHAT, DECOR));
  await dragFrame(50, 50); await settle();
  assert.ok(posts('layer').every((p) => p.body.id !== DECOR)); // the pointer falls through a locked layer; the layer itself never moves
  assert.equal(JSON.stringify(layerOf(CHAT, DECOR)), before);
});

const stackIds = (profile) => M.layout.profiles[profile].layers.map((l, i) => [l, i]).sort((a, b) => a[0].z - b[0].z || a[1] - b[1]).map((e) => e[0].id);
async function reorder(id, act) { const before = stackIds(CHAT); await page.click(`${row(id)} [data-act=${act}]`); await settle(); return before; }
function expectMove(before, id, dir) { const a = before.filter((x) => x !== id); const i = before.indexOf(id) + dir; const out = [...before]; [out[before.indexOf(id)], out[i]] = [out[i], out[before.indexOf(id)]]; assert.equal(a.length, before.length - 1); return out; }

test('reorder: one step in a group of equal z (migrated text shares one z) moves only that layer', async () => {
  for (const l of M.layout.profiles[CHAT].layers) l.z = 0; M.rev++; await open();
  const before = await reorder(T1, 'up');
  assert.deepEqual(stackIds(CHAT), expectMove(before, T1, +1));
  const b2 = await reorder(T1, 'down');
  assert.deepEqual(stackIds(CHAT), expectMove(b2, T1, -1));
  assert.deepEqual(stackIds(CHAT), before); // up then down is a no-op on the visible order
  assert.ok(posts('layout').every((p) => p.body.profile === CHAT && p.body.revision));
});

test('reorder at the z limits (0 and 999) with ties still moves one step deterministically', async () => {
  for (const l of M.layout.profiles[CHAT].layers) l.z = 999; M.rev++; await open();
  let before = await reorder(T2, 'down');
  assert.deepEqual(stackIds(CHAT), expectMove(before, T2, -1));
  before = await reorder(T1, 'up');
  assert.deepEqual(stackIds(CHAT), expectMove(before, T1, +1));
  const list = await page.locator('#lyList .lay-row').evaluateAll((rs) => rs.map((r) => r.dataset.id));
  assert.deepEqual(list, stackIds(CHAT).reverse()); // the list shows front to back
  assert.ok(M.layout.profiles[CHAT].layers.every((l) => l.z >= 0 && l.z <= 999 && Number.isInteger(l.z)));
});

test('reorder between layers with unique z swaps only those two', async () => {
  const before = await reorder(T1, 'up'); // fixture: z 30 → 31, both unique
  assert.deepEqual(stackIds(CHAT), expectMove(before, T1, +1));
  assert.equal(posts('layout')[0].body.layers.length, 2);
});


test('ordering by ▲▼ posts one bulk /layout write with profile and revision', async () => {
  await page.click(`${row(T1)} [data-act=up]`); await settle();
  const o = posts('layout')[0];
  assert.equal(o.body.profile, CHAT); assert.equal(o.body.revision, REV.INITIAL);
  assert.equal(o.body.layers.length, 2);
  assert.ok(o.body.layers.every((l) => typeof l.id === 'string' && Number.isInteger(l.z)));
});

test('a rejected write keeps the target, shows Korean feedback, refetches, and the next edit works without a reload', async () => {
  await pick(T1);
  M.failNext = KOREAN_ERRORS.STALE_REVISION;
  const gets = M.getCount;
  await setNum('x', 50); await settle(600);
  assert.match(await page.locator('#lyErr').innerText(), /저장하지 못했어요.*다른 곳에서 배치가 바뀌었어요/);
  assert.equal(await targetVal(), `scene:${ID.PROGRAM_SCENE}`);
  assert.ok(M.getCount > gets, 'refetched');
  assert.equal(await num('x').inputValue(), '80'); // the authoritative value is back
  await setNum('x', 55); await settle(400);
  assert.equal(layerOf(CHAT, T1).x, 55);
  assert.equal(await page.locator('#lyErr').isVisible(), false);
});

test('a write rejected because another device edited first drops the queued edits and recovers', async () => {
  await pick(T1);
  layerOf(CHAT, T1).y = 777; M.rev++; // another device saved; our revision is now stale
  await setNum('x', 60); await settle(700);
  assert.match(await page.locator('#lyErr').innerText(), /다른 곳에서 배치가 바뀌었어요/);
  assert.equal(await num('y').inputValue(), '777');
  await setNum('x', 61); await settle(400);
  assert.equal(layerOf(CHAT, T1).x, 61);
});

test('a stale GET that lands after a selection change cannot change the selection or layers', async () => {
  layerOf(DEF, T1).x = 999; // what the held-back reply will carry
  let release; M.getHold = new Promise((r) => { release = r; });
  M.rev++; await push();   // an external revision: the panel starts a GET, held back by the mock
  await settle(150);
  layerOf(DEF, T1).x = 120; // the authoritative value by the time Stan has chosen 기본 배치
  await page.selectOption('#lyTarget', 'default'); await settle(250);
  release(); await settle(400);
  assert.equal(await targetVal(), 'default');
  await pick(T1);
  assert.equal(await num('x').inputValue(), '120');
});

test('external revision change is refetched when idle but not under an active gesture', async () => {
  await pick(T1);
  const g0 = M.getCount;
  layerOf(CHAT, T1).x = 900; M.rev++; await push(); await settle();
  assert.ok(M.getCount > g0);
  assert.equal(await num('x').inputValue(), '900');
  const [sx, sy] = await center('#lyFrame'); const s = await k();
  await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.move(sx + 20 * s, sy + 20 * s, { steps: 2 }); await settle(200); // our own queued writes have gone out
  const g1 = M.getCount;
  layerOf(CHAT, ROUL).x = 5; M.rev++; await push(); await settle();
  assert.equal(M.getCount, g1);
  await page.mouse.up(); await settle();
});

test('offline OBS: the editor shows the status and still edits default and saved layouts', async () => {
  M.obs = { connected: false, programScene: null, scenes: [] }; M.rev++;
  await push(); await settle();
  assert.match(await page.locator('#lyObs').innerText(), /OBS.*연결 안 됨/);
  assert.match(await page.locator('#lyLive').innerText(), /알 수 없음/);
  await page.selectOption('#lyTarget', 'default'); await settle();
  await pick(T1);
  await setNum('x', 10); await settle();
  assert.equal(layerOf(DEF, T1).x, 10);
  await page.selectOption('#lyTarget', `scene:${ID.PROGRAM_SCENE}`); await settle();
  assert.equal(await num('x').isDisabled(), false); // a saved layout stays editable even though its scene is not in the catalog
});

test('pinned preview: one iframe on the selected profile, geometry edits keep it, profile switches repoint it, removal clears it', async () => {
  await page.check('#lyPrev');
  const f = page.locator('#lyCanvas iframe');
  assert.equal(await f.count(), 1);
  const src = await f.getAttribute('src');
  assert.equal(src, previewIframeUrl(CHAT));
  await pick(T1);
  await page.evaluate(() => { document.querySelector('#lyCanvas iframe').__mark = 1; });
  await setNum('x', 720); await settle();
  assert.equal(await page.evaluate(() => document.querySelector('#lyCanvas iframe').__mark), 1);
  assert.equal(await f.getAttribute('src'), src);
  await page.selectOption('#lyTarget', 'default'); await settle();
  assert.equal(await f.getAttribute('src'), previewIframeUrl(DEF));
  assert.equal(await page.locator('#lyCanvas iframe').count(), 1);
  await page.selectOption('#lyTarget', `scene:${UNMAPPED}`); await settle(); // inherits default → pinned to default
  assert.equal(await f.getAttribute('src'), previewIframeUrl(DEF));
  // a message from anything but the preview frame is ignored
  await page.evaluate(() => window.postMessage({ source: 'xylem-overlay', type: 'preview-profile-removed' }, location.origin));
  await settle(150);
  assert.equal(await page.locator('#lyCanvas iframe').count(), 1);
  // the frame itself reports removal
  const frame = page.frames().find((fr) => fr !== page.mainFrame());
  await frame.evaluate(() => parent.postMessage({ source: 'xylem-overlay', type: 'preview-profile-removed' }, location.origin));
  await settle(300);
  assert.equal(await page.locator('#lyCanvas iframe').count(), 0);
  assert.match(await page.locator('#lyPrevNote').innerText(), /미리보기/);
});

test('text boxes: placement override and 기본 위치 사용 clear', async () => {
  await pick(T1);
  await page.click('#lyInsp [data-anchor=tl]'); await settle();
  const p = layerOf(CHAT, T1).textPlacement;
  assert.equal(p.anchor, 'tl'); assert.equal(typeof p.offsetX, 'number');
  await page.click('#lyInsp [data-q=placement-default]'); await settle();
  assert.equal(layerOf(CHAT, T1).textPlacement, null);
  await pick(T2); // this box starts with an override from the fixture
  assert.match(await page.locator('#lyInsp').innerText(), /이 배치만의 위치/);
});

test('text placement override starts from the text box’s own anchor and offsets, shown while inherited', async () => {
  // the real poll shape (TextBoxes.status()): a box keeps its 3×3 anchor and offsets under `style`
  M.boxes[0] = { id: '1', visible: true, style: { anchor: 'tr', offsetX: 30, offsetY: -20 } };
  await push(); await pick(T1);
  assert.equal(await page.locator('#lyInsp input[data-po=offsetX]').inputValue(), '30');
  assert.equal(await page.locator('#lyInsp input[data-po=offsetX]').isDisabled(), true); // inherited: shown, not editable
  assert.equal(await page.locator('#lyAnchor button.on').getAttribute('data-anchor'), 'tr');
  await page.click('#lyInsp [data-anchor=mc]'); await settle();
  assert.deepEqual(layerOf(CHAT, T1).textPlacement, { anchor: 'mc', offsetX: 30, offsetY: -20 });
  assert.equal(await page.locator('#lyInsp input[data-po=offsetX]').isDisabled(), false);
});

test('a v2 text-box uses the pack’s `text` layer definition: its minimum size and settings link', async () => {
  await placeLayer(CHAT, T1, { x: 300, y: 300, w: 400, h: 200 });
  await pick(T1);
  const [hx, hy] = await center('#lyFrame .lay-h[data-h=se]'); const s = await k();
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx - 600 * s, hy - 600 * s, { steps: 4 }); await page.mouse.up(); await settle();
  assert.deepEqual([layerOf(CHAT, T1).w, layerOf(CHAT, T1).h], [200, 80]); // not the generic 64×64
  assert.match(await page.locator(row(T1)).innerText(), /✏/);
  assert.equal(await page.locator(`${row(T1)} [data-act=open]`).count(), 1);
});

test('layer names come from the layer; "설정 →" links to the owning feature panel', async () => {
  assert.match(await page.locator(row(T1)).innerText(), /텍스트 1/);
  await page.click(`${row(T1)} [data-act=open]`);
  assert.equal(await page.evaluate(() => window.__went), 'text');
});

test('the mock honours the fixture’s mutation shapes (contract drift guard)', async () => {
  const m = makeMutationResponses();
  assert.equal(typeof m.copySceneLayout.profile.id, 'string');
  await pick(T1); await setNum('y', 5); await settle();
  const r = await (await fetch(`${base}/api/xylem/overlay/layer`, { method: 'POST', body: JSON.stringify({ profile: CHAT, id: T1, patch: { y: 6 }, revision: REV.STALE }) })).json();
  assert.deepEqual(r, { ok: false, error: KOREAN_ERRORS.STALE_REVISION });
});

test('clicking global hide on text-box refreshes inspector button label even while button stays focused', async () => {
  await pick(T1);
  await page.click('#lyInsp [data-q=gvis]');
  await settle();
  await push();
  await settle();
  assert.match(await page.locator('#lyInsp [data-q=gvis]').innerText(), /모든 장면에서 보이기/);
});

// ---------- undo / redo (public/xylem/undo.js) ----------
const undoBtn = () => page.locator('#lyUndo'), redoBtn = () => page.locator('#lyRedo');
const hist = async () => [!(await undoBtn().isDisabled()), !(await redoBtn().isDisabled())]; // [canUndo, canRedo]
const ctrl = async (combo) => { await page.keyboard.press(combo); await settle(); };
const geom = (profile, id) => { const l = layerOf(profile, id); return { x: l.x, y: l.y, w: l.w, h: l.h, rotation: l.rotation }; };

test('undo buttons start disabled and follow the history', async () => {
  assert.deepEqual(await hist(), [false, false]);
  assert.equal(await undoBtn().getAttribute('title'), 'Ctrl+Z');
  assert.equal(await redoBtn().getAttribute('title'), 'Ctrl+Shift+Z');
  await pick(T1); await setNum('x', 500); await settle();
  assert.deepEqual(await hist(), [true, false]);
  await undoBtn().click(); await settle();
  assert.deepEqual(await hist(), [false, true]);
  assert.match(await page.locator('#lyHistMsg').innerText(), /되돌렸어요/);
  await redoBtn().click(); await settle();
  assert.deepEqual(await hist(), [true, false]);
  assert.match(await page.locator('#lyHistMsg').innerText(), /다시 했어요/);
});

test('a whole drag is one undo step; undo and redo go through the layout route to the captured profile', async () => {
  await placeLayer(CHAT, T1, { x: 100, y: 100, w: 400, h: 200, rotation: 0 });
  await pick(T1);
  const before = geom(CHAT, T1);
  await dragFrame(160, 90, { steps: 8 }); await settle();
  const moved = geom(CHAT, T1);
  assert.notDeepEqual(moved, before);
  await ctrl('Control+z');
  assert.deepEqual(geom(CHAT, T1), before, 'one Ctrl+Z undoes the entire drag');
  const u = posts('layout').at(-1);
  assert.equal(u.body.profile, CHAT);
  assert.equal(u.body.layers.find((l) => l.id === T1).x, 100);
  assert.equal(u.body.revision, `rev-${M.rev - 1}`, 'sent with the latest revision, never unversioned');
  assert.deepEqual(await hist(), [false, true]);
  await ctrl('Control+Shift+z');
  assert.deepEqual(geom(CHAT, T1), moved);
  await ctrl('Control+z');
  await ctrl('Control+y');
  assert.deepEqual(geom(CHAT, T1), moved, 'Ctrl+Y redoes too');
  assert.deepEqual(page.errors, []);
});

test('a click without movement and a cancelled gesture push no history entry', async () => {
  await placeLayer(CHAT, T1, { x: 100, y: 100, w: 400, h: 200 });
  await pick(T1);
  const [sx, sy] = await center('#lyFrame');
  await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.up(); await settle();
  assert.deepEqual(await hist(), [false, false]);
  await page.mouse.move(sx, sy); await page.mouse.down(); await page.mouse.move(sx + 60, sy + 40, { steps: 3 });
  await page.evaluate(() => document.querySelector('#lyCanvas').dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })));
  await page.mouse.up(); await settle();
  assert.deepEqual(geom(CHAT, T1), { x: 100, y: 100, w: 400, h: 200, rotation: 0 }, 'the cancelled drag went back');
  assert.deepEqual(await hist(), [false, false]);
});

test('a resize gesture is a single step', async () => {
  await placeLayer(CHAT, T1, { x: 300, y: 200, w: 400, h: 200, rotation: 0 });
  await pick(T1);
  const [hx, hy] = await center('#lyFrame .lay-h[data-h=se]'); const s = await k();
  await page.mouse.move(hx, hy); await page.mouse.down(); await page.mouse.move(hx + 80 * s, hy + 50 * s, { steps: 5 }); await page.mouse.up(); await settle();
  assert.ok(layerOf(CHAT, T1).w > 400);
  await ctrl('Control+z');
  assert.deepEqual(geom(CHAT, T1), { x: 300, y: 200, w: 400, h: 200, rotation: 0 });
  assert.deepEqual(await hist(), [false, true]);
});

test('arrow-key nudges within 600 ms are one step; a pause starts a new one', async () => {
  await placeLayer(CHAT, T1, { x: 100, y: 100, w: 400, h: 200 });
  await pick(T1);
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await settle(50);
  assert.equal(layerOf(CHAT, T1).x, 104);
  await page.waitForTimeout(700);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  await settle();
  assert.equal(layerOf(CHAT, T1).y, 102);
  await ctrl('Control+z');
  assert.deepEqual([layerOf(CHAT, T1).x, layerOf(CHAT, T1).y], [104, 100]);
  await ctrl('Control+z');
  assert.deepEqual([layerOf(CHAT, T1).x, layerOf(CHAT, T1).y], [100, 100]);
  assert.deepEqual(await hist(), [false, true]);
});

test('every committed inspector change, eye toggle and lock is its own step', async () => {
  await pick(T1);
  const x0 = layerOf(CHAT, T1).x;
  await setNum('x', x0 + 10); await setNum('x', x0 + 20); await settle();
  await page.click(`${row(T1)} [data-act=vis]`); await settle();
  await page.click(`${row(T1)} [data-act=lock]`); await settle();
  assert.deepEqual([layerOf(CHAT, T1).visible, layerOf(CHAT, T1).locked], [false, true]);
  await ctrl('Control+z'); assert.equal(layerOf(CHAT, T1).locked, false);
  await ctrl('Control+z'); assert.equal(layerOf(CHAT, T1).visible, true);
  await ctrl('Control+z'); assert.equal(layerOf(CHAT, T1).x, x0 + 10);
  await ctrl('Control+z'); assert.equal(layerOf(CHAT, T1).x, x0);
  assert.deepEqual(await hist(), [false, true]);
});

test('an opacity slider drag is one step', async () => {
  await pick(T1);
  const o0 = layerOf(CHAT, T1).opacity;
  await page.locator('#lyOp').evaluate((el) => {
    for (const v of ['70', '50', '30']) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); }
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await settle();
  assert.equal(layerOf(CHAT, T1).opacity, 0.3);
  await ctrl('Control+z');
  assert.equal(layerOf(CHAT, T1).opacity, o0);
  assert.deepEqual(await hist(), [false, true]);
});

test('moving a layer in the stack is undoable', async () => {
  const zs = () => Object.fromEntries(M.layout.profiles[CHAT].layers.map((l) => [l.id, l.z]));
  const z0 = zs();
  await pick(ROUL);
  await page.click(`${row(ROUL)} [data-act=up]`); await settle();
  assert.notDeepEqual(zs(), z0);
  await ctrl('Control+z');
  assert.deepEqual(zs(), z0);
  assert.equal(posts('layout').at(-1).body.profile, CHAT);
});

test('a new change after an undo drops the redo steps', async () => {
  await pick(T1);
  await setNum('x', 600); await settle();
  await ctrl('Control+z');
  assert.deepEqual(await hist(), [false, true]);
  await setNum('y', 321); await settle();
  assert.deepEqual(await hist(), [true, false]);
});

test('undo sends the queued patches first, then the snapshot', async () => {
  await pick(T1);
  await setNum('x', 640);
  await page.keyboard.press('Control+z');   // inside the 50 ms throttle: the patch is still queued
  await settle();
  const routes = M.log.map((l) => l.route).filter((r) => r === 'layer' || r === 'layout');
  assert.deepEqual(routes.slice(-2), ['layer', 'layout']);
  assert.equal(layerOf(CHAT, T1).x, 80);
});

test('undo of a change made in another scene’s layout switches the view there and writes that profile', async () => {
  await pick(T1);
  await setNum('x', 555); await settle();
  await page.selectOption('#lyTarget', `scene:${ID.INACTIVE_SCENE}`); await settle();
  const gameX = layerOf(GAME, T1).x;
  await ctrl('Control+z');
  assert.equal(await targetVal(), `scene:${ID.PROGRAM_SCENE}`);
  assert.equal(layerOf(CHAT, T1).x, 80);
  assert.equal(layerOf(GAME, T1).x, gameX, 'the layout that was showing is untouched');
  assert.equal(posts('layout').at(-1).body.profile, CHAT);
});

test('the history is dropped when another device changed the layout, so undo can never overwrite it', async () => {
  await pick(T1);
  await setNum('x', 450); await settle();
  assert.deepEqual(await hist(), [true, false]);
  layerOf(CHAT, T1).y = 777; M.rev++;      // someone else moved the layer
  await push(); await settle(300);
  assert.deepEqual(await hist(), [false, false]);
  const n = posts('layout').length;
  await ctrl('Control+z');
  assert.equal(posts('layout').length, n);
  assert.equal(layerOf(CHAT, T1).y, 777);
});

test('the history is dropped after a refused save and after the revision goes stale mid-undo', async () => {
  await pick(T1);
  await setNum('x', 450); await settle();
  M.failNext = '저장 실패'; await setNum('y', 12); await settle(400);
  assert.deepEqual(await hist(), [false, false]);
  await setNum('x', 460); await settle();
  assert.deepEqual(await hist(), [true, false]);
  M.rev++;                                  // another device wrote between our last response and the undo
  await ctrl('Control+z'); await settle(300);
  assert.match(await page.locator('#lyErr').innerText(), /다른 곳에서 배치가 바뀌었어요/);
  assert.deepEqual(await hist(), [false, false]);
  assert.equal(layerOf(CHAT, T1).x, 460, 'the stale undo changed nothing');
});

test('Ctrl+Z in a text field stays the browser’s own undo; a focused button still reaches the layout history', async () => {
  await pick(T1);
  await setNum('x', 480); await settle();
  const n = posts('layout').length;
  await num('x').focus();
  await page.keyboard.press('Control+z'); await settle();
  assert.equal(posts('layout').length, n);
  assert.equal(layerOf(CHAT, T1).x, 480);
  await page.locator('#lyTarget').focus();
  await page.keyboard.press('Control+z'); await settle();
  assert.equal(posts('layout').length, n, 'a select keeps its own keys too');
  await page.locator('#lyUndo').focus();
  await page.keyboard.press('Control+z'); await settle();
  assert.equal(layerOf(CHAT, T1).x, 80, 'a focused button does not block the shortcut');
});

test('after the panel is unmounted the key listener is gone', async () => {
  await pick(T1);
  await setNum('x', 490); await settle();
  await page.evaluate(() => window.__unmount());
  const n = posts('layout').length;
  await ctrl('Control+z');
  assert.equal(posts('layout').length, n);
});

test('a drag that spans a refused save does not push its pre-clear snapshot at pointerup', async () => {
  await placeLayer(CHAT, T1, { x: 100, y: 100, w: 400, h: 200, rotation: 0 });
  await pick(T1);
  const [sx, sy] = await center('#lyFrame');
  await dragFrame(160, 90, { steps: 8, hold: async () => { M.failNext = '저장 실패'; await page.mouse.move(sx + 40, sy + 40); await settle(500); } });
  await settle(400);
  assert.deepEqual(await hist(), [false, false]);
  const n = posts('layout').length;
  await ctrl('Control+z');
  assert.equal(posts('layout').length, n, 'nothing to undo');
});

test('an arrow-nudge window that spans a clear starts a fresh entry', async () => {
  await placeLayer(CHAT, T1, { x: 100, y: 100, w: 400, h: 200 });
  await pick(T1);
  await page.keyboard.press('ArrowRight');
  M.failNext = '저장 실패'; await page.keyboard.press('ArrowRight'); await settle(400);   // refused: history cleared, state reloaded
  assert.deepEqual(await hist(), [false, false]);
  const x = layerOf(CHAT, T1).x;
  await page.keyboard.press('ArrowDown'); await settle(50);
  assert.deepEqual(await hist(), [true, false]);
  await ctrl('Control+z');
  assert.equal(layerOf(CHAT, T1).x, x, 'undo goes back to the state after the clear, not to the one before it');
  assert.deepEqual(await hist(), [false, true]);
});

test('readable, keyboard operable layout at phone width', async () => {
  await open();
  await page.setViewportSize({ width: 320, height: 900 });
  await page.locator('#root').evaluate(el => el.style.width = '100%');
  const metrics = await page.evaluate(() => ({
    bodySize: parseFloat(getComputedStyle(document.body).fontSize),
    overflow: document.documentElement.scrollWidth - innerWidth,
    hintSize: parseFloat(getComputedStyle(document.querySelector('.hint')).fontSize),
  }));
  assert.ok(metrics.bodySize >= 16, `body ${metrics.bodySize}px`);
  assert.ok(metrics.hintSize >= 14, `hint ${metrics.hintSize}px`);
  assert.ok(metrics.overflow <= 1, `document overflow ${metrics.overflow}px`);
});

test('capture layout responsive matrix when requested', async () => {
  if (!process.env.XYLEM_CAPTURES) return;
  const fs = await import('node:fs/promises');
  await fs.mkdir(process.env.XYLEM_CAPTURES, { recursive: true });
  await open();
  for (const width of [320, 390, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.locator('#root').evaluate(el => el.style.width = '100%');
    await page.screenshot({ path: `${process.env.XYLEM_CAPTURES}/layout-${width}.png`, fullPage: true });
    if (width === 1280) {
      await page.setViewportSize({width:640,height:900});
      await page.screenshot({ path: `${process.env.XYLEM_CAPTURES}/layout-zoom200.png`, fullPage: true });
    }
  }
});


test('embedded Layout keeps the selected layer and controls usable', async () => {
  await page.goto(`${base}/embed.html`);
  const frame = page.frameLocator('iframe');
  await frame.locator('#lyCanvas .lay-box').first().waitFor();
  assert.equal(await frame.locator('body').evaluate(el => el.classList.contains('embed')), true);
  assert.equal(await frame.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
  assert.ok(await frame.locator('#lyList .nm').count());
  if (process.env.XYLEM_CAPTURES) await page.screenshot({path:`${process.env.XYLEM_CAPTURES}/layout-embedded.png`});
});

test('Layout layer selection and precision controls work with keyboard and coarse touch', async () => {
  await page.context().close();
  const ctx = await browser.newContext({viewport:{width:320,height:900},hasTouch:true,isMobile:true});
  page = await ctx.newPage();
  await page.goto(`${base}/harness.html`); await page.waitForFunction(() => window.__ok); await push();
  await page.locator('#root').evaluate(el => el.style.width='100%');
  const names = page.locator('#lyList .nm'); await names.first().waitFor();
  assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true);
  assert.ok(await names.first().evaluate(el => { const r=el.getBoundingClientRect(); return r.width>=44 && r.height>=44; }));
  await names.nth(1).focus();
  assert.equal(await names.nth(1).evaluate(el => el.matches(':focus-visible')), true);
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#lyList .sel .nm').innerText(), await names.nth(1).innerText());
  const num = page.locator('#lyInsp input[data-k=x]'); await num.fill('123'); await num.press('Tab');
  await page.waitForTimeout(500);
  assert.ok(M.log.some(e => e.route==='layer' && e.body.patch.x===123));
  await page.locator('#lyList .nm').first().tap();
  assert.equal(await page.locator('#lyList .sel .nm').innerText(), await names.first().innerText());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});

test('narrow layer names and repeated row actions retain focus', async () => {
 await page.setViewportSize({width:320,height:900}); await page.locator('#root').evaluate(e=>e.style.width='100%');
 const name=page.locator('#lyList .nm').first(); assert.equal(await name.evaluate(e=>getComputedStyle(e).whiteSpace), 'normal');
 const eye=page.locator('#lyList [data-act=vis]').first(); await eye.focus(); await page.keyboard.press('Enter');
 assert.equal(await page.locator('#lyList [data-act=vis]').first().evaluate(e=>e===document.activeElement),true);
 await page.waitForTimeout(150); await page.keyboard.press('Enter'); await page.waitForTimeout(150); assert.equal(M.log.filter(e=>e.route==='layer').length,2);
});

test('inspector precision action keeps keyboard focus across repeated edits', async () => {
 const button=page.locator('#lyInsp [data-q="rot+15"]'); await button.focus(); await page.keyboard.press('Enter');
 assert.equal(await page.locator('#lyInsp [data-q="rot+15"]').evaluate(e=>e===document.activeElement),true);
 await page.waitForTimeout(150); await page.keyboard.press('Enter'); await page.waitForTimeout(150);
 assert.equal(M.log.filter(e=>e.route==='layer').length,2);
});
