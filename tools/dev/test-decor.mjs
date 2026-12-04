// Seasonal decor contract tests. The OBS double sends the same scene events as the platform service.
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { Channel } from '../../modules/xylem/pack.js';
import { cleanDecor, cleanItem, resolveSet, Decor, registerDecorRoutes } from '../../modules/xylem/decor.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mMAAQAABQABo3pyYQAAAABJRU5ErkJggg==', 'base64');
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const webp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQ/Y/+ByKi/wEA', 'base64');
// A JPEG SOF marker supplies dimensions for this header-only upload test.
const jpg = Buffer.from('ffd8ffc00011080001000103011100021100031100ffd9', 'hex');
const art = { name: 'Art', file: 'art.png', w: 1, h: 1 };
const makeSet = (name, img = 'art') => ({ name, items: [{ id: 'one', img }] });
const initial = {
  enabled: true, images: { art },
  sets: { main: makeSet('Main'), backup: makeSet('Backup') },
  sceneMap: { Main: 'main' }, fallback: 'backup',
};
const preset = {
  format: 'allmind-decor-preset', version: 1,
  images: {
    art: { name: 'Art', dataUrl: 'data:image/png;base64,' + png.toString('base64') },
    second: { name: 'Second', dataUrl: 'data:image/gif;base64,' + gif.toString('base64') },
  },
  sets: {
    main: { name: 'Main', ref: 'second', items: [{ id: 'one', img: 'art', frames: ['second'] }] },
    extra: makeSet('brb', 'second'),
  },
};

class MockObs extends EventEmitter {
  connected = false;
  scene = 'Main';
  calls = [];
  async call(type) {
    this.calls.push(type);
    if (type === 'GetCurrentProgramScene') return { currentProgramSceneName: this.scene };
    if (type === 'GetSceneList') return { scenes: ['Main', 'BRB'].map((sceneName) => ({ sceneName })) };
    throw new Error(type);
  }
}
const channel = (snapshot) => new Channel(snapshot);
const tick = () => new Promise((resolve) => setImmediate(resolve));
function fixture(t, state, obs = new MockObs(), saveDelay = 0) {
  const dataDir = fs.mkdtempSync(path.resolve('.decor-test-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const saves = [];
  const decor = new Decor({ obs, dataDir, channel, load: () => state, save: (_, s) => saves.push(structuredClone(s)), saveDelay });
  return { decor, obs, saves };
}

test('item validation clamps coordinates, sizes, rotation, opacity, order and blink speed', () => {
  assert.deepEqual(cleanItem({ id: 'Item', img: 'Photo', frames: ['two', 'three'], x: -9000, y: 9000,
    w: 2, h: 4000, rot: -300, opacity: 9, z: -4, blinkMs: 50, flip: true }),
  { id: 'Item', img: 'Photo', frames: ['two'], x: -1920, y: 1080, w: 8, h: 1080, rot: -180, opacity: 1, z: 0, blinkMs: 200, flip: true });
  const item = cleanItem({ id: 'ok', img: 'ref', frames: ['../no'], x: 5000, y: -5000, w: 5000, h: 0,
    rot: 300, opacity: -2, z: 9999, blinkMs: 8000, flip: 'false' });
  assert.deepEqual([item.x, item.y, item.w, item.h, item.rot, item.opacity, item.z, item.blinkMs, item.flip],
    [1920, -1080, 1920, 8, 180, 0, 999, 5000, false]);
  assert.ok(!item.frames?.length);
  assert.equal(cleanItem({ id: '../bad', img: 'ref' }), null);
  assert.equal(cleanItem({ id: 'ok', img: 'a'.repeat(33) }), null);
});

test('state applies limits, preserves unknown image ids and omits editor references from render state', () => {
  const items = Array.from({ length: 85 }, (_, i) => ({ id: 'i' + i, img: i ? 'missing' : 'art', frames: ['missing'] }));
  const state = cleanDecor({
    enabled: true,
    images: { '../bad': art, badFile: { ...art, file: '../art.png' }, art,
      ...Object.fromEntries(Array.from({ length: 210 }, (_, i) => ['x' + i, { ...art, file: 'x' + i + '.png' }])) },
    sets: { '-invalid': makeSet('bad'), main: { name: '가'.repeat(40), ref: 'missing', items, snow: {
      on: true, density: 400, region: { x: -800, y: 1100, w: 3000, h: 1000 },
    } }, ...Object.fromEntries(Array.from({ length: 14 }, (_, i) => ['s' + i, makeSet('s' + i)])) },
    sceneMap: JSON.parse('{"Main":"main","__proto__":"main","Unknown":"missing"}'), fallback: 'missing',
  });
  assert.equal(Object.keys(state.images).length, 200);
  assert.equal(Object.keys(state.sets).length, 12);
  assert.equal(Object.hasOwn(state.images, 'badFile'), false);
  assert.equal(state.sets.main.name.length, 32);
  assert.equal(state.sets.main.items.length, 80);
  assert.equal(state.sets.main.items[1].img, 'missing');
  assert.equal(state.sets.main.ref, 'missing');
  assert.equal(state.fallback, null);
  assert.equal(Object.hasOwn(state.sceneMap, 'Unknown'), false);
  assert.equal(resolveSet(state, '__proto__').name, '가'.repeat(32));
  assert.ok(state.sets.main.snow.density <= 150);
  const { region } = state.sets.main.snow;
  assert.ok(region.x >= 0 && region.x + region.w <= 1920 && region.y >= 0 && region.y + region.h <= 1080);
  const resolved = resolveSet(state, 'Main');
  assert.equal(Object.hasOwn(resolved, 'ref'), false);
  assert.equal(resolved.items.length, 1);
  assert.equal(resolved.items[0].url, '/api/xylem/decor/img/art.png');
  assert.ok(!resolved.items[0].frameUrls?.length);
  assert.deepEqual(state.sets.main.items[0].frames, ['missing']);
});

test('scene resolution applies exact mapping, fallback and master switch', () => {
  const s = cleanDecor(initial);
  assert.equal(resolveSet(s, 'Main').name, 'Main');
  assert.equal(resolveSet(s, 'main').name, 'Backup');
  assert.equal(resolveSet({ ...s, fallback: null }, 'BRB'), null);
  assert.equal(resolveSet({ ...s, enabled: false }, 'Main'), null);
});

test('OBS connect, program events, renames, disconnect and replay use the latest scene', async (t) => {
  const { decor, obs, saves } = fixture(t, initial);
  const events = [];
  decor.ch.subscribe((ev, data) => events.push([ev, data]), { count: false });
  obs.connected = true;
  obs.emit('connected');
  await tick();
  assert.deepEqual(obs.calls, ['GetCurrentProgramScene']);
  assert.equal(events.at(-1)[1].set.name, 'Main');
  obs.emit('CurrentProgramSceneChanged', { sceneName: 'BRB' });
  assert.equal(events.at(-1)[1].set.name, 'Backup');
  assert.deepEqual(decor.ch.snapshot(), [events.at(-1)]);
  obs.emit('CurrentProgramSceneChanged', { sceneName: 'Main' });
  obs.emit('SceneNameChanged', { oldSceneName: 'Main', sceneName: 'New' });
  assert.deepEqual(saves.at(-1).sceneMap, { New: 'main' });
  assert.equal(events.at(-1)[1].scene, 'New');
  decor.setEnabled(false);
  assert.equal(events.at(-1)[1].set, null);
  obs.connected = false;
  obs.emit('disconnected');
  assert.deepEqual(await decor.view(), { ...saves.at(-1), scene: null, scenes: [], obs: false, rev: decor.rev });

  // Reconnect uses the older OBS reply shape and queries the current scene again.
  obs.call = async (type) => { obs.calls.push(type); return { sceneName: 'BRB' }; };
  obs.connected = true;
  obs.emit('connected');
  await tick();
  assert.deepEqual(obs.calls, ['GetCurrentProgramScene', 'GetCurrentProgramScene']);
  assert.equal(decor.ch.snapshot()[0][1].scene, 'BRB');
  assert.equal(decor.status().obs, true);
  obs.connected = false;
  obs.emit('disconnected');
  assert.equal(decor.status().obs, false);
});

test('initial OBS request cannot overwrite a newer program event', async (t) => {
  const obs = new MockObs();
  obs.connected = true;
  let reply;
  obs.call = () => new Promise((resolve) => { reply = resolve; });
  const { decor } = fixture(t, initial, obs);
  obs.emit('CurrentProgramSceneChanged', { sceneName: 'BRB' });
  reply({ currentProgramSceneName: 'Main' });
  await tick();
  assert.equal(decor.ch.snapshot()[0][1].scene, 'BRB');
});

test('live patches preserve the item id and coalesce disk saves', async (t) => {
  const { decor, saves } = fixture(t, initial, new MockObs(), 20);
  decor.patchItem('main', 'one', { x: 11, id: 'different' });
  decor.patchItem('main', 'one', { y: 12 });
  assert.equal(saves.length, 0);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(saves.length, 1);
  const [item] = saves[0].sets.main.items;
  assert.deepEqual([item.id, item.x, item.y], ['one', 11, 12]);
});

async function serveDecor(t, decor) {
  const routes = [];
  registerDecorRoutes({ route: (...args) => routes.push(args) }, decor);
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const route = routes.find(([method, p, , o]) => method === req.method && (p === url.pathname || o?.prefix && url.pathname.startsWith(p)));
    if (!route) { res.writeHead(404).end(); return; }
    if (route[3]?.raw) { await route[2](req, res, url); return; }
    // a plain route, as the host runs it: JSON body in, { ok: true, ...result } out, any throw is a 400
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      const result = await route[2](req.method === 'POST' && text ? JSON.parse(text) : {}, { req, url });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, ...result }));
    } catch (e) { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: e.message })); }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port + '/api/xylem/decor';
  assert.deepEqual(routes.filter((r) => r[3]?.pinFree).map((r) => r[1]), ['/api/xylem/decor/img/']);
  return base;
}

test('HTTP image uploads validate formats and size, serve immutable assets, and delete dependent items', async (t) => {
  const { decor } = fixture(t);
  const base = await serveDecor(t, decor);
  const upload = (body) => fetch(base + '/image?name=sample.png', { method: 'POST', body });
  let id;
  for (const [mime, bytes] of [['png', png], ['gif', gif], ['webp', webp], ['jpeg', jpg]]) {
    const res = await upload(bytes);
    assert.equal(res.status, 200);
    const saved = await res.json();
    id = saved.id;
    const image = await fetch(base + '/img/' + saved.image.file);
    assert.deepEqual([saved.image.w, saved.image.h], [1, 1]);
    assert.equal(image.headers.get('content-type'), 'image/' + mime);
    assert.equal(image.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
  }
  assert.equal((await upload('fake png')).status, 400);
  assert.equal((await upload(Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await fetch(base + '/img/..%2fdecor.json')).status, 404);
  decor.setSet('main', makeSet('Main', id));
  decor.deleteImage(id);
  assert.equal((await decor.view()).sets.main.items.length, 0);
  assert.equal(Object.hasOwn((await decor.view()).images, id), false);
});

test('HTTP preset import returns 413 for oversized bodies and 400 for invalid JSON and preset details', async (t) => {
  const { decor, saves } = fixture(t);
  const base = await serveDecor(t, decor);
  const upload = (body) => fetch(base + '/import', { method: 'POST', body });
  const reject = async (body, code) => {
    const res = await upload(body);
    assert.equal(res.status, code);
    assert.equal((await res.json()).ok, false);
  };
  await reject(Buffer.alloc(30 * 1024 * 1024 + 1), 413);
  await reject('{broken', 400);
  await reject(JSON.stringify({ format: 'something-else' }), 400);
  assert.equal(saves.length, 0);
});

test('preset entry caps reject excess records before querying OBS, even for repeated set names', async (t) => {
  const { decor, obs, saves } = fixture(t);
  obs.connected = true;
  const repeat = (count, value) => Object.fromEntries(Array.from({ length: count }, (_, i) => ['entry' + i, value]));
  await assert.rejects(decor.importPreset({ ...preset, sets: repeat(13, makeSet('Same')) }), { status: 400 });
  await assert.rejects(decor.importPreset({ ...preset, images: repeat(201, preset.images.art) }), { status: 400 });
  assert.deepEqual(obs.calls, []);
  assert.deepEqual(saves, []);
});

test('preset import validates/remaps files and references, preserves mappings, replaces by name and round-trips', async (t) => {
  const { decor, obs } = fixture(t);
  obs.connected = true;
  await decor.importPreset(preset);
  let s = await decor.view();
  assert.equal(Object.keys(s.images).length, 2);
  const [mainId] = Object.keys(s.sets).filter((id) => s.sets[id].name === 'Main');
  const main = s.sets[mainId];
  assert.equal(s.sceneMap.Main, mainId);
  assert.equal(s.sceneMap.BRB, undefined);
  assert.notEqual(main.items[0].img, 'art');
  assert.equal(s.images[main.items[0].img].name, 'Art');
  assert.deepEqual(main.items[0].frames, [main.ref]);
  assert.equal(s.images[main.ref].name, 'Second');
  const firstExport = decor.exportPreset();
  const fresh = fixture(t).decor;
  await fresh.importPreset(firstExport);
  const normalize = (p) => ({
    images: Object.values(p.images).sort((a, b) => a.name.localeCompare(b.name)),
    sets: Object.values(p.sets).map((set) => ({
      ...set, ref: p.images[set.ref]?.name || null,
      items: set.items.map((item) => ({
        ...item, img: p.images[item.img].name, frames: item.frames?.map((id) => p.images[id].name),
      })),
    })).sort((a, b) => a.name.localeCompare(b.name)),
  });
  assert.deepEqual(normalize(fresh.exportPreset()), normalize(firstExport));
  decor.setMap({ Main: Object.keys(s.sets).find((id) => id !== mainId) }, null);
  await decor.importPreset({ ...preset, sets: { main: { ...preset.sets.main, items: [] } } });
  s = await decor.view();
  assert.equal(Object.keys(s.sets).length, 2);
  assert.equal(s.sets[mainId].items.length, 0);
  assert.notEqual(s.sceneMap.Main, mainId);
});

test('invalid preset images leave files and state untouched', async (t) => {
  const { decor, saves } = fixture(t);
  await assert.rejects(decor.importPreset({ ...preset, images: { ...preset.images, bad: {
    name: 'broken', dataUrl: 'data:image/png;base64,aGVsbG8=',
  } } }));
  assert.deepEqual((await decor.view()).images, {});
  assert.equal(saves.length, 0);
});

test('global snow settings clamp to density 0..300 and size 50..300 %, with defaults for anything unusable', () => {
  const clean = (snow) => cleanDecor({ snow }).snow;
  assert.deepEqual(clean({ density: 999, size: 5 }), { density: 300, size: 50 });
  assert.deepEqual(clean({ density: -4, size: 9999 }), { density: 0, size: 300 });
  assert.deepEqual(clean({ density: '80', size: 150.4 }), { density: 80, size: 150 });
  assert.deepEqual(clean({ density: 'lots', size: null }), { density: 120, size: 100 });
  assert.deepEqual(clean('snowy'), { density: 120, size: 100 });
  assert.deepEqual(clean({ density: 0 }), { density: 0, size: 100 }, 'zero density is a real choice, not a missing value');
});

test('missing global snow migrates from the densest per-set snow that was on, else the default, and then sticks', () => {
  const set = (on, density) => ({ name: 'S' + density, items: [], snow: { on, density, region: { x: 0, y: 0, w: 1920, h: 1080 } } });
  const old = { enabled: true, sets: { a: set(true, 40), b: set(true, 90), c: set(false, 150) } };
  assert.deepEqual(cleanDecor(old).snow, { density: 90, size: 100 });
  assert.deepEqual(cleanDecor({ enabled: true, sets: { c: set(false, 150) } }).snow, { density: 120, size: 100 });
  assert.deepEqual(cleanDecor({}).snow, { density: 120, size: 100 });
  const migrated = cleanDecor(old);
  assert.deepEqual(cleanDecor({ ...migrated, sets: { c: set(true, 10) } }).snow, { density: 90, size: 100 }, 'once saved it is no longer derived');
});

test('per-set snow is still accepted and preserved, but the render state carries only the global settings', async (t) => {
  const state = cleanDecor({ ...initial, sets: { main: { name: 'Main', items: [], snow: { on: true, density: 100, region: { x: 5, y: 6, w: 700, h: 300 } } } },
    sceneMap: {}, fallback: 'main', snow: { density: 200, size: 130 } });
  assert.deepEqual(state.sets.main.snow, { on: true, density: 100, region: { x: 5, y: 6, w: 700, h: 300 } });
  const { decor } = fixture(t, state);
  const snapshot = decor.snapshot();
  assert.deepEqual(snapshot.snow, { density: 200, size: 130 });
  assert.equal(snapshot.enabled, true);
  assert.equal(snapshot.set.snow.on, true, 'kept for compatibility, not drawn');
});

test('setSnow validates, merges with the current values, saves, broadcasts and shows in the view', async (t) => {
  const { decor, saves } = fixture(t, initial);
  const events = [];
  decor.ch.subscribe((ev, data) => events.push([ev, data]), { count: false });
  assert.deepEqual(decor.setSnow({ density: 999, size: 20 }), { snow: { density: 300, size: 50 } });
  assert.deepEqual(decor.setSnow({ density: 40 }), { snow: { density: 40, size: 50 } }, 'a missing field keeps its value');
  assert.deepEqual(decor.setSnow({ size: 'x' }), { snow: { density: 40, size: 50 } }, 'an unusable field keeps its value');
  assert.deepEqual(saves.at(-1).snow, { density: 40, size: 50 });
  assert.deepEqual(events.at(-1)[1].snow, { density: 40, size: 50 });
  assert.deepEqual((await decor.view()).snow, { density: 40, size: 50 });
  assert.throws(() => decor.setSnow(null));
});

test('the snow route is registered as a PIN route and calls setSnow', async (t) => {
  const { decor } = fixture(t, initial);
  const routes = [];
  registerDecorRoutes({ route: (...args) => routes.push(args) }, decor);
  const snow = routes.find(([method, p]) => method === 'POST' && p === '/api/xylem/decor/snow');
  assert.ok(snow, 'POST /api/xylem/decor/snow exists');
  assert.ok(!snow[3]?.pinFree, 'it needs the PIN');
  const base = await serveDecor(t, decor);
  const r = await send(base + '/snow', { density: 77, size: 140 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.snow, { density: 77, size: 140 });
});

const send = async (url, body) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
};

test('rev: every successful write bumps it, every response and the view carry it', async (t) => {
  const { decor, obs } = fixture(t, initial);
  obs.connected = true;
  const base = await serveDecor(t, decor);
  let rev = (await (await fetch(base)).json()).rev;
  assert.match(rev, /^[0-9a-f-]{36}\.\d+$/, 'opaque <epoch>.<counter>');
  const writes = [
    ['/enabled', { on: false }],
    ['/snow', { density: 10 }],
    ['/set', { setId: 'main', set: { name: 'Main', items: [] } }],
    ['/item', { setId: 'backup', id: 'one', patch: { x: 5 } }],
    ['/map', { sceneMap: { Main: 'main' }, fallback: null }],
    ['/set-delete', { setId: 'backup' }],
  ];
  for (const [route, body] of writes) {
    const r = await send(base + route, body);
    assert.equal(r.status, 200, route);
    assert.notEqual(r.json.rev, rev, route + ' bumped rev');
    assert.equal(r.json.prevRev, rev, route + ' reports the rev just before its own write');
    rev = r.json.rev;
    assert.equal((await (await fetch(base)).json()).rev, rev, route + ' view agrees');
  }
  const up = await fetch(base + '/image?name=a', { method: 'POST', body: png });
  const upJson = await up.json();
  assert.notEqual(upJson.rev, rev, 'image upload bumps rev');
  assert.equal(upJson.prevRev, rev);
  rev = upJson.rev;
  const imp = await fetch(base + '/import', { method: 'POST', body: JSON.stringify(preset) });
  const impJson = await imp.json();
  assert.notEqual(impJson.rev, upJson.rev, 'import bumps rev');
  assert.equal(impJson.prevRev, upJson.rev);
});

test('ifRev: a matching revision applies, a stale one is a 409 that changes nothing, none keeps the old behaviour', async (t) => {
  const { decor } = fixture(t, initial);
  const base = await serveDecor(t, decor);
  const rev0 = (await (await fetch(base)).json()).rev;
  const ok = await send(base + '/snow', { density: 30, ifRev: rev0 });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.snow.density, 30);
  const rev1 = ok.json.rev;
  assert.notEqual(rev1, rev0);
  const view = async () => (await fetch(base)).json();
  for (const [route, body] of [
    ['/snow', { density: 99 }],
    ['/set', { setId: 'main', set: { name: 'Changed', items: [] } }],
    ['/set-delete', { setId: 'main' }],
    ['/map', { sceneMap: {}, fallback: null }],
  ]) {
    const before = await view();
    const r = await send(base + route, { ...body, ifRev: rev0 });
    assert.equal(r.status, 409, route);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.stale, true);
    assert.equal(r.json.rev, before.rev, route + ' reports the current rev');
    assert.deepEqual(await view(), before, route + ' left the state alone');
  }
  assert.equal((await send(base + '/snow', { density: 55 })).status, 200, 'no ifRev: unconditional as before');
  assert.equal((await send(base + '/set', { setId: 'main', set: { name: 'Plain', items: [] } })).status, 200);
  const cur = (await view()).rev;
  assert.equal((await send(base + '/map', { sceneMap: { Main: 'main' }, fallback: 'backup', ifRev: cur })).status, 200);
  assert.equal((await send(base + '/set-delete', { setId: 'main', ifRev: (await view()).rev })).status, 200);
});

test('snow settings travel with a preset (export → import) and an older preset leaves them alone', async (t) => {
  const { decor, obs } = fixture(t, initial);
  obs.connected = true;
  decor.setSnow({ density: 210, size: 160 });
  const exported = decor.exportPreset();
  assert.deepEqual(exported.snow, { density: 210, size: 160 });
  const fresh = fixture(t).decor;
  await fresh.importPreset(exported);
  assert.deepEqual((await fresh.view()).snow, { density: 210, size: 160 });
  const other = fixture(t, { ...initial, snow: { density: 33, size: 77 } }).decor;
  await other.importPreset(preset);
  assert.deepEqual((await other.view()).snow, { density: 33, size: 77 }, 'a preset without snow settings changes nothing');
  await other.importPreset({ ...preset, snow: { density: 5000, size: 1 } });
  assert.deepEqual((await other.view()).snow, { density: 300, size: 50 }, 'imported values are clamped');
});

test('prevRev exposes a write by someone else in between: a gap between our last rev and prevRev', async (t) => {
  const { decor } = fixture(t, initial);
  const base = await serveDecor(t, decor);
  const mine = await send(base + '/snow', { density: 20 });
  await send(base + '/snow', { density: 250 });           // another device
  const next = await send(base + '/enabled', { on: true }); // our unconditional write
  assert.notEqual(next.json.prevRev, mine.json.rev, 'the gap is visible');
});

test('review repro: after a foreign edit and our own unconditional write, undo can still only succeed with a rev we never skipped to', async (t) => {
  const { decor } = fixture(t, initial);
  decor.setSnow({ density: 10 });
  const snapshot = { ...decor.s.snow };
  decor.setSnow({ density: 20 });
  const aRev = decor.rev;
  decor.setSnow({ density: 250 });
  decor.setEnabled(true);
  assert.notEqual(decor.stamp.prevRev, aRev, 'client A sees the gap in prevRev and drops its history');
  assert.equal(decor.s.snow.density, 250);
  assert.throws(() => decor.setSnow(snapshot, aRev), /다른 곳에서/);
});

test('a revision from a previous process never matches, even right after a restart', async (t) => {
  const a = fixture(t, initial).decor;
  a.setSnow({ density: 20 });
  const stale = a.rev;
  const b = fixture(t, initial).decor;
  b.setSnow({ density: 250 });
  assert.notEqual(a.epoch, b.epoch);
  const base = await serveDecor(t, b);
  const r = await send(base + '/snow', { density: 1, ifRev: stale });
  assert.equal(r.status, 409);
  assert.equal(b.s.snow.density, 250);
  assert.equal(b.rev.split('.')[0], b.epoch);
});
