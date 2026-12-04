// Seasonal sets follow the OBS program scene. The layout hub only sees the resolved render state.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadState, saveState } from './host.js';
import { imageInfo } from './pets.js';

const BASE = '/api/xylem/decor';
const ID = /^[a-z0-9][a-z0-9_-]{0,31}$/i;
const FILE = /^[a-z0-9][a-z0-9_-]{0,31}\.(png|webp|gif|jpg)$/i;
const MIME = { png: 'image/png', webp: 'image/webp', gif: 'image/gif', jpg: 'image/jpeg' };
const FORMAT = 'allmind-decor-preset';
const IMAGE_LIMIT = 5 * 1024 * 1024;
const PRESET_LIMIT = 30 * 1024 * 1024;
const MAX_IMAGES = 200, MAX_SETS = 12, MAX_ITEMS = 80;
const W = 1920, H = 1080;

const object = (v) => v && typeof v === 'object' && !Array.isArray(v);
const entries = (v) => object(v) ? Object.entries(v) : [];
const own = (obj, key) => Object.hasOwn(obj, key) ? obj[key] : undefined;
const idOf = (v) => typeof v === 'string' && ID.test(v) ? v : null;
const newId = () => crypto.randomBytes(12).toString('hex');
const nameOf = (v, fallback) => (typeof v === 'string' && v.trim().slice(0, 32)) || fallback;
const imageUrl = (image) => BASE + '/img/' + image.file;
const int = (v, lo, hi, d) => Math.round(number(v, lo, hi, d));
function number(v, lo, hi, d) {
  const n = typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d;
}

export function cleanItem(input) {
  const id = idOf(input?.id), img = idOf(input?.img);
  if (!id || !img) return null;
  const frame = Array.isArray(input.frames) ? idOf(input.frames[0]) : null;
  return {
    id, img, ...(frame && frame !== img ? { frames: [frame] } : {}),
    blinkMs: int(input.blinkMs, 200, 5000, 700),
    x: int(input.x, -W, W, 0), y: int(input.y, -H, H, 0),
    w: int(input.w, 8, W, 192), h: int(input.h, 8, H, 108),
    rot: int(input.rot, -180, 180, 0), flip: input.flip === true,
    opacity: number(input.opacity, 0, 1, 1), z: int(input.z, 0, 999, 10),
  };
}

function cleanSet(input, id) {
  const byId = new Map();
  for (const raw of Array.isArray(input.items) ? input.items : []) {
    const item = cleanItem(raw);
    if (item && !byId.has(item.id)) byId.set(item.id, item);
    if (byId.size === MAX_ITEMS) break;
  }
  const snow = input.snow;
  const region = snow?.region;
  const w = int(region?.w, 8, W, W), h = int(region?.h, 8, H, H);
  return {
    name: nameOf(input.name, id), items: [...byId.values()], ref: idOf(input.ref),
    snow: { on: snow?.on === true, density: int(snow?.density, 0, 150, 60), region: {
      x: int(region?.x, 0, W - w, 0), y: int(region?.y, 0, H - h, 0), w, h,
    } },
  };
}

// Snow is one global setting (its own Xylem layer draws it). A file from before that keeps the densest snow any set had switched on.
function cleanSnow(input, sets) {
  const given = object(input);
  const on = Object.values(sets).filter((set) => set.snow.on).map((set) => set.snow.density);
  const density = given ? input.density : on.length ? Math.max(...on) : undefined;
  return { density: int(density, 0, 300, 120), size: int(given ? input.size : undefined, 50, 300, 100) };
}

function cleanMap(map, sets) {
  // OBS scene names are exact, including spaces, case and names like "__proto__".
  return Object.fromEntries(entries(map).filter(([scene, id]) => scene && idOf(id) && Object.hasOwn(sets, id)));
}

export function cleanDecor(input) {
  const images = Object.fromEntries(entries(input?.images).filter(([id, image]) =>
    idOf(id) && typeof image?.file === 'string' && FILE.test(image.file) && path.parse(image.file).name === id &&
    Number.isSafeInteger(image.w) && image.w > 0 && Number.isSafeInteger(image.h) && image.h > 0
  ).slice(0, MAX_IMAGES).map(([id, img]) => [id, { name: nameOf(img.name, id), file: img.file, w: img.w, h: img.h }]));
  const sets = Object.fromEntries(entries(input?.sets).filter(([id, set]) => idOf(id) && object(set))
    .slice(0, MAX_SETS).map(([id, set]) => [id, cleanSet(set, id)]));
  return {
    enabled: input?.enabled === true, images, sets,
    sceneMap: cleanMap(input?.sceneMap, sets),
    fallback: idOf(input?.fallback) && Object.hasOwn(sets, input.fallback) ? input.fallback : null,
    snow: cleanSnow(input?.snow, sets),
  };
}

function activeId(s, scene) {
  return s.enabled ? (scene === null ? null : own(s.sceneMap, scene)) ?? s.fallback : null;
}

export function resolveSet(s, scene) {
  const id = activeId(s, scene);
  const set = id && own(s.sets, id);
  if (!set) return null;
  const items = [];
  for (const { img, frames, ...item } of set.items) {
    const image = own(s.images, img);
    if (!image) continue;
    const frame = frames && own(s.images, frames[0]);
    items.push({ ...item, url: imageUrl(image), ...(frame ? { frameUrls: [imageUrl(frame)] } : {}) });
  }
  return { id, name: set.name, items, snow: set.snow };
}

const requestError = (status, message) => Object.assign(new Error(message), { status });
const STALE = '다른 곳에서 바뀌어서 되돌리지 않았어요. 최신 상태를 불러왔어요.';
const presetTooBig = () => requestError(413, '프리셋은 30MB까지 옮길 수 있어요');

function checkImage(bytes) {
  if (bytes.length > IMAGE_LIMIT) throw requestError(413, '이미지는 5MB까지 올릴 수 있어요');
  const info = imageInfo(bytes);
  const valid = info?.type === 'png' ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
    bytes.toString('ascii', 12, 16) === 'IHDR' :
    info?.type === 'gif' ? /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6)) :
    info?.type === 'webp' ? ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16)) :
    info?.type === 'jpg';
  if (!valid || !info.w || !info.h) throw requestError(400, 'PNG, WebP, GIF, JPEG 이미지를 올려 주세요');
  return info;
}

export class Decor {
  constructor({ obs, dataDir, channel, load = loadState, save = saveState, saveDelay = 500, deferObsProgram = false } = {}) {
    this.obs = obs;
    this.dir = path.join(dataDir, 'decor-images');
    this.s = cleanDecor(load('decor', null));
    this.save = save;
    this.saveDelay = saveDelay;
    this.saveTimer = null;
    this.scene = null;
    this.sceneEpoch = 0;
    this.version = 0;
    // Opaque '<epoch>.<n>': the epoch is random per process, so a revision from another run can never match; compared by equality only.
    this.epoch = crypto.randomUUID();
    this.n = 0;
    this.stamp = { rev: this.epoch + '.0', prevRev: null };
    this.ch = channel(() => [['state', this.snapshot()]]);

    if (!deferObsProgram) {
      obs?.on('connected', () => this.refreshScene());
      obs?.on('disconnected', () => this.setScene(null));
      obs?.on('CurrentProgramSceneChanged', ({ sceneName }) => this.setScene(sceneName));
      obs?.on('SceneNameChanged', ({ sceneName, oldSceneName }) => this.renameScene(oldSceneName, sceneName));
      if (obs?.connected) this.refreshScene();
    }
  }

  stageScene(scene) {
    this.sceneEpoch++;
    this.scene = typeof scene === 'string' ? scene : null;
  }

  async refreshScene() {
    const epoch = ++this.sceneEpoch;
    try {
      const res = await this.obs.call('GetCurrentProgramScene');
      if (epoch === this.sceneEpoch) this.setScene(res.currentProgramSceneName ?? res.sceneName);
    } catch { /* OBS may still be loading the scene collection. */ }
  }

  setScene(scene) {
    this.sceneEpoch++;
    this.scene = typeof scene === 'string' ? scene : null;
    this.broadcast();
  }

  renameScene(oldName, name) {
    if (!oldName || !name || oldName === name) return;
    const mapped = own(this.s.sceneMap, oldName);
    if (this.scene === oldName) {
      this.scene = name;
      this.sceneEpoch++;
    }
    if (mapped) {
      const sceneMap = { ...this.s.sceneMap, [name]: mapped };
      delete sceneMap[oldName];
      this.s = { ...this.s, sceneMap };
      this.changed();
    } else {
      this.broadcast();
    }
  }

  snapshot() {
    return { enabled: this.s.enabled, scene: this.scene, set: resolveSet(this.s, this.scene), snow: this.s.snow, v: this.version };
  }

  status() {
    const id = activeId(this.s, this.scene);
    return { enabled: this.s.enabled, obs: !!this.obs?.connected, scene: this.scene, set: id ? this.s.sets[id].name : null };
  }

  async scenes() {
    if (!this.obs?.connected) return [];
    try {
      const { scenes } = await this.obs.call('GetSceneList');
      return this.obs.connected ? scenes.map((s) => s.sceneName).filter((name) => typeof name === 'string') : [];
    } catch { return []; }
  }

  async view() {
    const scenes = await this.scenes();
    return { ...this.s, scene: this.scene, scenes, obs: !!this.obs?.connected, rev: this.rev };
  }

  broadcast() { this.ch.send('state', this.snapshot()); }

  get rev() { return this.stamp.rev; }

  // Every successful write moves rev on; prevRev (the rev just before this write) lets a writer see whether anyone else wrote in between.
  changed(debounce = false) {
    this.stamp = { rev: this.epoch + '.' + ++this.n, prevRev: this.stamp.rev };
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (debounce && this.saveDelay > 0) {
      this.saveTimer = setTimeout(() => {
        this.saveTimer = null;
        this.save('decor', this.s);
      }, this.saveDelay);
      this.saveTimer.unref?.();
    } else {
      this.save('decor', this.s);
    }
    this.broadcast();
  }

  setEnabled(on) {
    this.s = { ...this.s, enabled: on === true };
    this.changed();
    return this.status();
  }

  // undo/redo writes carry ifRev: any write since the caller last saw the state makes them a 409 that changes nothing
  checkRev(ifRev) {
    if (ifRev === undefined || ifRev === null) return;
    if (ifRev !== this.rev) throw requestError(409, STALE);
  }

  setSnow(input, ifRev) {
    this.checkRev(ifRev);
    if (!object(input)) throw new Error('눈 설정이 올바르지 않아요');
    const { density, size } = this.s.snow;
    this.s = { ...this.s, snow: { density: int(input.density, 0, 300, density), size: int(input.size, 50, 300, size) } };
    this.changed(true);
    return { snow: this.s.snow };
  }

  setSet(id, input, ifRev) {
    this.checkRev(ifRev);
    if (!idOf(id) || !object(input)) throw new Error('장식 세트 정보가 올바르지 않아요');
    if (!own(this.s.sets, id) && Object.keys(this.s.sets).length >= MAX_SETS) throw new Error('세트는 12개까지 만들 수 있어요');
    const set = cleanSet(input, id);
    this.s = { ...this.s, sets: { ...this.s.sets, [id]: set } };
    this.changed();
    return { setId: id, set };
  }

  deleteSet(id, ifRev) {
    this.checkRev(ifRev);
    if (!idOf(id) || !own(this.s.sets, id)) return;
    const sets = { ...this.s.sets };
    delete sets[id];
    this.s = cleanDecor({ ...this.s, sets });
    this.changed();
  }

  setMap(sceneMap, fallback, ifRev) {
    this.checkRev(ifRev);
    this.s = cleanDecor({ ...this.s, sceneMap, fallback });
    this.changed();
    return { sceneMap: this.s.sceneMap, fallback: this.s.fallback };
  }

  patchItem(setId, id, patch) {
    const set = idOf(setId) && own(this.s.sets, setId);
    const index = set?.items.findIndex((i) => i.id === id) ?? -1;
    if (index < 0 || !object(patch)) throw new Error('편집할 장식이 없어요');
    const old = set.items[index];
    const item = cleanItem({ ...old, ...patch, id, img: idOf(patch.img) || old.img });
    const items = set.items.slice();
    items[index] = item;
    this.s = { ...this.s, sets: { ...this.s.sets, [setId]: { ...set, items } } };
    this.changed(true);
    return { item };
  }

  putImages(plan) {
    if (plan.length === 0) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const written = [];
    try {
      for (const { image, bytes } of plan) {
        const file = path.join(this.dir, image.file);
        const fd = fs.openSync(file, 'wx');
        written.push(file);
        try { fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
      }
    } catch (error) {
      for (const file of written) { try { fs.unlinkSync(file); } catch {} }
      throw error;
    }
  }

  planImage(name, bytes) {
    const { type, w, h } = checkImage(bytes);
    const id = newId();
    return { id, bytes, image: { name: nameOf(name, id), file: id + '.' + type, w, h } };
  }

  addImage(name, bytes) {
    if (Object.keys(this.s.images).length >= MAX_IMAGES) throw new Error('이미지는 200개까지 올릴 수 있어요');
    const plan = this.planImage(name, bytes);
    this.putImages([plan]);
    const { id, image } = plan;
    this.s = { ...this.s, images: { ...this.s.images, [id]: image } };
    this.version++;
    this.changed();
    return { id, image, ...this.stamp };
  }

  deleteImage(id) {
    const img = idOf(id) && own(this.s.images, id);
    if (!img) return;
    const images = { ...this.s.images };
    delete images[id];
    try { fs.unlinkSync(path.join(this.dir, img.file)); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const sets = Object.fromEntries(Object.entries(this.s.sets).map(([setId, set]) => [setId, {
      ...set, items: set.items.filter((i) => i.img !== id && !i.frames?.includes(id)),
      ref: set.ref === id ? null : set.ref,
    }]));
    this.s = { ...this.s, images, sets };
    this.version++;
    this.changed();
  }

  imageFile(file) {
    const match = FILE.exec(file);
    if (!match) return null;
    const ext = match[1].toLowerCase();
    if (own(this.s.images, path.parse(file).name)?.file !== file) return null;
    try {
      const bytes = fs.readFileSync(path.join(this.dir, file));
      return { bytes, mime: MIME[ext] };
    } catch { return null; }
  }

  async importPreset(preset) {
    if (preset?.format !== FORMAT || preset.version !== 1 || !object(preset.images) || !object(preset.sets)) {
      throw requestError(400, '시즌 장식 프리셋 파일을 골라 주세요');
    }
    const incomingImages = Object.entries(preset.images), incomingSets = Object.entries(preset.sets);
    if (incomingImages.length > MAX_IMAGES) throw requestError(400, '프리셋에 이미지는 200개까지 넣을 수 있어요');
    if (incomingSets.length > MAX_SETS) throw requestError(400, '프리셋에 세트는 12개까지 넣을 수 있어요');
    // Wait before taking a copy: a simultaneous upload or edit can land during the OBS call.
    const scenes = await this.scenes();
    const images = { ...this.s.images }, sets = { ...this.s.sets }, sceneMap = { ...this.s.sceneMap };
    const plan = [], ids = new Map();
    if (Object.keys(images).length + incomingImages.length > MAX_IMAGES) throw new Error('이미지는 200개까지 올릴 수 있어요');
    for (const [local, image] of incomingImages) {
      const match = typeof image?.dataUrl === 'string' && /^data:(image\/(?:png|gif|webp|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.dataUrl);
      if (!idOf(local) || !match || match[2].length % 4 !== 0) throw requestError(400, '프리셋의 이미지 정보가 올바르지 않아요');
      const added = this.planImage(image.name, Buffer.from(match[2], 'base64'));
      if (MIME[path.extname(added.image.file).slice(1)] !== match[1]) throw requestError(400, '프리셋의 이미지 형식이 맞지 않아요');
      plan.push(added);
      ids.set(local, added.id);
      images[added.id] = added.image;
    }
    // Preserve unresolved references while keeping them isolated from this installation's image ids.
    const remap = (id) => {
      if (!id) return null;
      if (!ids.has(id)) ids.set(id, newId());
      return ids.get(id);
    };
    const byName = new Map(Object.entries(sets).map(([id, set]) => [set.name, id]));
    const obsScenes = new Set(scenes);
    let added = 0, replaced = 0, mapped = 0;
    for (const [local, input] of incomingSets) {
      if (!idOf(local) || !object(input)) throw requestError(400, '프리셋의 세트 정보가 올바르지 않아요');
      const set = cleanSet(input, local);
      const existing = byName.get(set.name);
      if (!existing && Object.keys(sets).length >= MAX_SETS) throw new Error('세트는 12개까지 만들 수 있어요');
      const id = existing || newId();
      if (existing) replaced++;
      else added++;
      byName.set(set.name, id);
      set.ref = remap(set.ref);
      set.items = set.items.map((item) => ({
        ...item, img: remap(item.img), ...(item.frames ? { frames: item.frames.map(remap) } : {}),
      }));
      sets[id] = set;
      if (obsScenes.has(set.name) && !Object.hasOwn(sceneMap, set.name)) {
        Object.defineProperty(sceneMap, set.name, { value: id, enumerable: true, configurable: true, writable: true });
        mapped++;
      }
    }
    this.putImages(plan);
    this.s = { ...this.s, images, sets, sceneMap, snow: object(preset.snow) ? cleanSnow(preset.snow, {}) : this.s.snow };
    if (plan.length) this.version++;
    this.changed();
    return { images: plan.length, added, replaced, mapped, ...this.stamp };
  }

  exportPreset() {
    const images = {};
    const preset = { format: FORMAT, version: 1, images, sets: this.s.sets, snow: this.s.snow };
    let size = Buffer.byteLength(JSON.stringify(preset));
    for (const [id, image] of Object.entries(this.s.images)) {
      let bytes;
      try {
        const file = path.join(this.dir, image.file);
        const len = fs.statSync(file).size;
        if (len > IMAGE_LIMIT || size + Math.ceil(len / 3) * 4 > PRESET_LIMIT) throw presetTooBig();
        bytes = fs.readFileSync(file);
      } catch (error) {
        if (error.code === 'ENOENT') continue; // e.g. settings restored without their image library
        throw error;
      }
      const dataUrl = 'data:' + MIME[path.extname(image.file).slice(1).toLowerCase()] + ';base64,' + bytes.toString('base64');
      images[id] = { name: image.name, dataUrl };
      size += Buffer.byteLength(JSON.stringify({ [id]: images[id] })) - 1;
      if (size > PRESET_LIMIT) throw presetTooBig();
    }
    return preset;
  }
}

async function readBytes(req, max, tooBig) {
  const chunks = [];
  let size = 0;
  if (Number(req.headers['content-length']) > max) {
    req.resume();
    throw tooBig();
  }
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > max) {
      req.resume();
      throw tooBig();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

export function registerDecorRoutes(ctx, decor) {
  const route = (method, rel, fn, opts) => ctx.route(method, BASE + rel, fn, opts);
  // Raw routes own their 4xx replies (the host's raw-route handler treats exceptions as 500).
  const raw = (method, rel, fn) => route(method, rel, async (req, res, url) => {
    try { await fn(req, res, url); } catch (e) {
      json(res, e.status || 400, { ok: false, error: e.code ? '장식 파일을 처리할 수 없어요' : e.message });
    }
  }, { raw: true });
  // the stamp is read in the same synchronous step as the mutation (no await between fn and reply)
  const reply = (r) => ({ ok: true, ...(r && typeof r === 'object' ? r : {}), ...(r?.rev ? {} : decor.stamp) });
  const plain = (rel, fn) => route('POST', rel, (b) => reply(fn(b)));
  // The undo-capable writes are raw so a stale ifRev can answer 409 (the host maps every thrown error of a plain route to 400).
  const conditional = (rel, fn) => raw('POST', rel, async (req, res) => {
    const bytes = await readBytes(req, 1 << 20, () => requestError(413, '요청이 너무 커요'));
    let b;
    try { b = bytes.length ? JSON.parse(bytes.toString('utf8')) : {}; } catch { throw requestError(400, '요청을 읽을 수 없어요'); }
    if (!object(b)) b = {};
    try { json(res, 200, reply(fn(b))); } catch (e) {
      if (e.status === 409) { json(res, 409, { ok: false, stale: true, error: e.message, rev: decor.rev }); return; }
      throw e;
    }
  });
  route('GET', '', () => decor.view());
  plain('/enabled', (b) => decor.setEnabled(b.on));
  conditional('/set', (b) => decor.setSet(b.setId, b.set, b.ifRev));
  conditional('/snow', (b) => decor.setSnow(b, b.ifRev));
  conditional('/set-delete', (b) => decor.deleteSet(b.setId, b.ifRev));
  conditional('/map', (b) => decor.setMap(b.sceneMap, b.fallback, b.ifRev));
  plain('/item', (b) => decor.patchItem(b.setId, b.id, b.patch));
  plain('/image-delete', (b) => decor.deleteImage(b.id));
  raw('POST', '/image', async (req, res, url) => {
    const bytes = await readBytes(req, IMAGE_LIMIT, () => requestError(413, '이미지는 5MB까지 올릴 수 있어요'));
    json(res, 200, { ok: true, ...decor.addImage(url.searchParams.get('name'), bytes) });
  });
  route('GET', '/img/', (req, res, url) => {
    const image = decor.imageFile(url.pathname.slice((BASE + '/img/').length));
    if (!image) return json(res, 404, { ok: false });
    res.writeHead(200, {
      'Content-Type': image.mime, 'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Length': image.bytes.length, 'X-Content-Type-Options': 'nosniff',
    });
    res.end(image.bytes);
  }, { raw: true, prefix: true, pinFree: true });
  raw('POST', '/import', async (req, res) => {
    const bytes = await readBytes(req, PRESET_LIMIT, presetTooBig);
    let preset;
    try { preset = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); }
    catch { throw requestError(400, '프리셋 파일을 읽을 수 없어요'); }
    json(res, 200, { ok: true, ...await decor.importPreset(preset) });
  });
  raw('GET', '/export', (req, res) => {
    const preset = decor.exportPreset();
    res.setHeader('Content-Disposition', 'attachment; filename="allmind-decor-preset.json"');
    json(res, 200, preset);
  });
}
