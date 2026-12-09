// 이미지 띄우기 (Xylem image paste): copy a picture, press Ctrl+V in Xylem, and it shows on the current OBS Program scene through the
// existing localhost /overlay Browser Source. Docs: Projects/Allmind HANDOFF "Xylem image paste" (vault), docs/agents/code-map.md.
//
// - One slot per actual OBS Program scene (never per layout profile). RAM only: bytes never reach DATA_DIR, logs, layout JSON, exports or packs.
// - Every write carries scene + epoch + the slot's revision and is checked again at commit, after the slow read and decode, so a cut, a reconnect
//   or another device's change in between can never put a picture in the wrong scene or over a newer one.
// - The overlay gets the picture as a runtime layer (OverlayHub.setImagePaste); this module never calls OBS, it only listens to it.
// - Modules reach the platform only through ctx, so the small network helpers below mirror src/netmode.js on purpose.
import crypto from 'node:crypto';
import net from 'node:net';
import zlib from 'node:zlib';
import { EventEmitter } from 'node:events';

export const LIMITS = Object.freeze({
  maxImages: 8,
  maxTotalBytes: 32 * 1024 * 1024,
  maxBytes: 8 * 1024 * 1024,
  maxEdge: 8192,
  maxPixels: 16_000_000,
  canvas: Object.freeze({ w: 1920, h: 1080 }),
  durations: Object.freeze([0, 5, 15, 30, 60]),
});
const BASE = '/api/xylem/image-paste';
const ASSET_ID = /^[0-9a-f]{24}$/;
const ANCHORS = new Set(['mc', 'tl', 'tr', 'bl', 'br']);
const DELETE_GRACE_MS = 1000; // a scene list that no longer holds a name may be the first half of a rename: wait for the rename event

// ---------- errors: a status, a stable code and a Korean (해요체) message the panel can show as is ----------
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const MSG = {
  svg: 'SVG는 올릴 수 없어요. PNG나 JPEG로 바꿔 주세요',
  animated: '움직이는 이미지(GIF, APNG)는 올릴 수 없어요. PNG나 JPEG 한 장을 골라 주세요',
  webp: 'WebP는 아직 지원하지 않아요. PNG나 JPEG로 바꿔 주세요',
  type: 'PNG나 JPEG 이미지만 올릴 수 있어요',
  mismatch: '파일 내용과 형식이 달라요. PNG나 JPEG 이미지를 골라 주세요',
  corrupt: '이미지 파일이 손상됐어요. 다시 복사해서 시도해 주세요',
  truncated: '이미지 파일이 끝까지 올라오지 않았어요. 다시 복사해서 시도해 주세요',
  pixels: '이미지 데이터가 선언된 크기와 맞지 않아요. 다른 이미지로 시도해 주세요',
  dimensions: '이미지가 너무 커요. 한 변 8192px, 1600만 화소 이하만 올릴 수 있어요',
  timeout: '이미지를 확인하는 데 너무 오래 걸려요. 더 작은 이미지로 시도해 주세요',
  tooBig: '이미지가 너무 커요. 8MB 이하만 올릴 수 있어요',
  capacity: '이미지 보관 공간이 가득 찼어요. 다른 장면의 이미지를 지우고 다시 시도해 주세요',
};

// ---------- network helpers (same rules as src/netmode.js: classify + proxyHeader) ----------
const PRIVATE = new net.BlockList();
for (const [a, p, v] of [['10.0.0.0', 8, 'ipv4'], ['172.16.0.0', 12, 'ipv4'], ['192.168.0.0', 16, 'ipv4'], ['169.254.0.0', 16, 'ipv4'], ['fc00::', 7, 'ipv6'], ['fe80::', 10, 'ipv6']]) PRIVATE.addSubnet(a, p, v);
const TAILNET = new net.BlockList();
TAILNET.addSubnet('100.64.0.0', 10, 'ipv4');
TAILNET.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');
const cleanAddr = (a) => String(a ?? '').trim().replace(/%.*$/, '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '').toLowerCase();
function classify(addr) {
  const a = cleanAddr(addr);
  const v = net.isIP(a);
  if (!v) return 'public';
  if (v === 4 ? a.startsWith('127.') : a === '::1') return 'loopback';
  const type = v === 4 ? 'ipv4' : 'ipv6';
  if (TAILNET.check(a, type)) return 'tailnet';
  if (PRIVATE.check(a, type)) return 'private';
  return 'public';
}
const PROXY_HEADERS = ['tailscale-user-login', 'tailscale-user-name', 'tailscale-headers-info', 'tailscale-funnel-request', 'x-forwarded-for', 'x-forwarded-host'];
const proxied = (headers) => PROXY_HEADERS.some((h) => headers?.[h] !== undefined);
// the stream PC itself: a loopback socket and no proxy in front (Tailscale Serve connects from loopback too)
export const isDirectLoopback = (req) => classify(req?.socket?.remoteAddress) === 'loopback' && !proxied(req?.headers);
const sameOriginish = (req) => {
  const site = req.headers?.['sec-fetch-site'];
  return site === undefined || site === 'same-origin' || site === 'none';
};

// ---------- inspection: bounded, structural checks; nothing here decodes pixels into memory ----------
const PNG_SIG = Buffer.from('89504e470d0a1a0a', 'hex');
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const mimeOf = (s) => String(s || '').split(';')[0].trim().toLowerCase();
function sniff(b) {
  if (b.length >= 8 && b.subarray(0, 8).equals(PNG_SIG)) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length >= 4 && b.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  const head = b.subarray(0, 512).toString('utf8').replace(/^﻿/, '').trimStart().toLowerCase();
  if (head.startsWith('<svg') || (/^<\?xml|^<!doctype svg|^<!--/.test(head) && head.includes('<svg'))) return 'svg';
  return null;
}
function checkDims(w, h) {
  if (!(w >= 1 && h >= 1)) throw fail(400, 'corrupt', MSG.corrupt);
  if (w > LIMITS.maxEdge || h > LIMITS.maxEdge || w * h > LIMITS.maxPixels) throw fail(413, 'dimensions', MSG.dimensions);
}

// raw (filtered) scanline row byte lengths a PNG must inflate to, from its header
function pngPassRows(w, h, depth, type, interlace) {
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const bits = channels * depth;
  const rows = [];
  const pushPass = (pw, ph) => {
    if (pw <= 0 || ph <= 0) return;
    const rowLen = 1 + Math.ceil((pw * bits) / 8);
    rows.push({ count: ph, rowLen });
  };
  if (!interlace) pushPass(w, h);
  else for (const [xs, ys, dx, dy] of [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]]) {
    pushPass(Math.ceil((w - xs) / dx), Math.ceil((h - ys) / dy));
  }
  return rows;
}
const PNG_DEPTHS = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };

// inflate the IDAT stream, counting bytes and verifying every scanline filter byte (0..4); stops at `expected` + 1 and at the deadline
function inflateCount(data, expected, deadlineAt, passRows) {
  return new Promise((resolve, reject) => {
    const inflate = zlib.createInflate();
    let n = 0, done = false, timer = null;
    let passIdx = 0, rowIdx = 0, colIdx = 0;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      inflate.destroy();
      if (err) reject(err); else resolve(n);
    };
    const left = deadlineAt - Date.now();
    if (left <= 0) return reject(fail(408, 'timeout', MSG.timeout));
    timer = setTimeout(() => finish(fail(408, 'timeout', MSG.timeout)), left);
    inflate.on('data', (c) => {
      n += c.length;
      if (n > expected) return finish(fail(400, 'corrupt', MSG.pixels));
      if (Date.now() > deadlineAt) return finish(fail(408, 'timeout', MSG.timeout));
      for (let i = 0; i < c.length && passIdx < passRows.length;) {
        const p = passRows[passIdx];
        if (colIdx === 0 && c[i] > 4) return finish(fail(400, 'corrupt', MSG.corrupt));
        const take = Math.min(p.rowLen - colIdx, c.length - i);
        i += take;
        colIdx += take;
        if (colIdx === p.rowLen) {
          colIdx = 0;
          if (++rowIdx === p.count) { rowIdx = 0; passIdx++; }
        }
      }
    });
    inflate.on('error', () => finish(fail(400, 'corrupt', MSG.corrupt)));
    inflate.on('end', () => finish());
    inflate.end(data);
  });
}

async function inspectPng(b, deadlineAt) {
  let pos = 8, w = 0, h = 0, raw = 0, passRows = [], sawIhdr = false, sawPlte = false, sawEnd = false, ctype = 0;
  const idat = [];
  let idatBytes = 0, lastType = '', chunks = 0;
  while (pos < b.length) {
    if (++chunks > 4096) throw fail(400, 'corrupt', MSG.corrupt);
    if (pos + 12 > b.length) throw fail(400, 'corrupt', MSG.truncated);
    const len = b.readUInt32BE(pos);
    const type = b.toString('latin1', pos + 4, pos + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) throw fail(400, 'corrupt', MSG.corrupt);
    if (len > b.length - pos - 12) throw fail(400, 'corrupt', MSG.truncated);
    const data = b.subarray(pos + 8, pos + 8 + len);
    if (b.readUInt32BE(pos + 8 + len) !== crc32(b.subarray(pos + 4, pos + 8 + len))) throw fail(400, 'corrupt', MSG.corrupt);
    if (!sawIhdr) {
      if (type !== 'IHDR' || len !== 13) throw fail(400, 'corrupt', MSG.corrupt);
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      const depth = data[8]; ctype = data[9];
      if (data[10] !== 0 || data[11] !== 0 || data[12] > 1 || !PNG_DEPTHS[ctype]?.includes(depth)) throw fail(400, 'corrupt', MSG.corrupt);
      checkDims(w, h);
      passRows = pngPassRows(w, h, depth, ctype, data[12]);
      raw = passRows.reduce((acc, p) => acc + p.count * p.rowLen, 0);
      sawIhdr = true;
    } else if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') {
      throw fail(415, 'animated', MSG.animated);
    } else if (type === 'PLTE') {
      if (len < 3 || len > 768 || len % 3 !== 0) throw fail(400, 'corrupt', MSG.corrupt);
      sawPlte = true;
    } else if (type === 'IDAT') {
      if (idat.length && lastType !== 'IDAT') throw fail(400, 'corrupt', MSG.corrupt);
      idat.push(data); idatBytes += len;
    } else if (type === 'IEND') {
      sawEnd = true;
      pos += 12 + len;
      break;
    }
    lastType = type;
    pos += 12 + len;
  }
  if (!sawEnd || pos !== b.length || !idat.length || (ctype === 3 && !sawPlte)) throw fail(400, 'corrupt', MSG.corrupt);
  const got = await inflateCount(idat.length === 1 ? idat[0] : Buffer.concat(idat, idatBytes), raw, deadlineAt, passRows);
  if (got !== raw) throw fail(400, 'corrupt', MSG.pixels);
  return { mime: 'image/png', w, h };
}

function inspectJpeg(b) {
  const corrupt = () => fail(400, 'corrupt', MSG.corrupt);
  let pos = 2, w = 0, h = 0, sof = 0, sawDqt = false, sawDht = false, sawSos = false, inScan = false, scanBytes = 0;
  for (let guard = 0; guard < 100000; guard++) {
    if (pos >= b.length) throw corrupt();
    if (inScan) {
      if (b[pos] !== 0xff) {
        const next = b.indexOf(0xff, pos);
        if (next < 0) throw corrupt();
        scanBytes += next - pos;
        pos = next;
        continue;
      }
      while (b[pos + 1] === 0xff && pos + 1 < b.length) pos++;
      const m = b[pos + 1];
      if (m === undefined) throw corrupt();
      if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) { scanBytes += 2; pos += 2; continue; }
      if (m === 0xd9) { if (!(w && h && sawSos && scanBytes > 0)) throw corrupt(); checkDims(w, h); return { mime: 'image/jpeg', w, h }; }
      if (m === 0xda && sof === 0xc2) { inScan = false; } // progressive JPEG allows multiple SOS scans
      else throw corrupt();
    }
    if (b[pos] !== 0xff) throw corrupt();
    while (b[pos + 1] === 0xff && pos + 1 < b.length) pos++; // fill bytes
    const m = b[pos + 1];
    if (m === undefined) throw corrupt();
    if (m === 0xd9) { if (!(w && h && sawSos && scanBytes > 0)) throw corrupt(); checkDims(w, h); return { mime: 'image/jpeg', w, h }; }
    if (m === 0xd8 || m === 0x00 || (m >= 0xd0 && m <= 0xd7)) throw corrupt();
    if (m === 0x01) { pos += 2; continue; }
    if (pos + 4 > b.length) throw corrupt();
    const len = b.readUInt16BE(pos + 2);
    if (len < 2 || pos + 2 + len > b.length) throw corrupt();
    if ([0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(m)) throw fail(415, 'type', MSG.type);
    if (m === 0xdb) sawDqt = true;
    if (m === 0xc4) sawDht = true;
    if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
      if (len < 11) throw corrupt();
      const prec = b[pos + 4], nf = b[pos + 9];
      if (prec !== 8 || ![1, 3, 4].includes(nf) || len !== 8 + 3 * nf) throw corrupt();
      for (let i = 0; i < nf; i++) {
        const hv = b[pos + 11 + i * 3];
        if (!hv || (hv >> 4) > 4 || (hv & 0x0f) > 4) throw corrupt();
      }
      sof = m;
      h = b.readUInt16BE(pos + 5); w = b.readUInt16BE(pos + 7);
      checkDims(w, h);
    }
    if (m === 0xda) {
      if (!w || !sawDqt || !sawDht || len < 8) throw corrupt();
      const ns = b[pos + 4];
      if (![1, 3, 4].includes(ns) || len !== 6 + 2 * ns) throw corrupt();
      sawSos = true; inScan = true;
    }
    pos += 2 + len;
  }
  throw corrupt();
}

// → { mime, w, h }; throws { status, code, message } with a Korean message. `declared` is the Content-Type the client sent.
export async function inspectImage(bytes, declared, { deadlineMs = 4000 } = {}) {
  const deadlineAt = Date.now() + deadlineMs;
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const kind = sniff(b);
  if (kind === 'svg' || kind === 'gif' || kind === 'webp') throw fail(415, kind === 'gif' ? 'animated' : kind, MSG[kind === 'gif' ? 'animated' : kind]);
  if (!kind) throw fail(415, 'type', MSG.type);
  const want = mimeOf(declared);
  if (want !== (kind === 'png' ? 'image/png' : 'image/jpeg')) throw fail(415, 'mismatch', MSG.mismatch);
  return kind === 'png' ? inspectPng(b, deadlineAt) : inspectJpeg(b);
}
// a declared type we refuse without reading the body
export function refuseDeclared(declared) {
  const t = mimeOf(declared);
  if (t === 'image/png' || t === 'image/jpeg') return null;
  if (t === 'image/svg+xml') return fail(415, 'svg', MSG.svg);
  if (t === 'image/gif') return fail(415, 'animated', MSG.animated);
  if (t === 'image/webp') return fail(415, 'webp', MSG.webp);
  return fail(415, 'type', MSG.type);
}

// ---------- the slots ----------
const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clearTimeout: (t) => clearTimeout(t),
};

// observer: ObsSceneObserver-like (connected, programScene, scenes, events 'program' | 'change' | 'rename'); obs: only listened to
export class ImagePaste extends EventEmitter {
  constructor({ observer, obs = null, clock = realClock } = {}) {
    super();
    this.observer = observer;
    this.clock = clock;
    this._boot = crypto.randomBytes(3).toString('hex');
    this._epochSeq = 0;
    this._rev = 0; // one counter for every slot: a revision is never reused
    this._moment = 0; // bumps on every Program change: a ticket from before a cut (even A → B → A) is stale
    this._slots = new Map(); // scene → { rev, entry: null | { id, bytes, mime, w, h, state, size, anchor, x, y, duration, expiresAt, timer } }
    this._ticket = null;
    this._inflight = null;
    this._grace = null;
    this._conn = !!observer?.connected;
    this._on = [];
    const listen = (emitter, ev, fn) => { emitter?.on?.(ev, fn); this._on.push([emitter, ev, fn]); };
    listen(observer, 'program', () => this._programChanged());
    listen(observer, 'change', () => this._listChanged());
    listen(observer, 'rename', ({ oldSceneName, sceneName } = {}) => this._renamed(oldSceneName, sceneName));
    // a new scene collection means other scenes: nothing of the old one may be shown (event names of obs-websocket v5)
    listen(obs, 'CurrentSceneCollectionChanging', () => this._reset());
    listen(obs, 'CurrentSceneCollectionChanged', () => this._reset());
  }

  get epoch() { return `${this._boot}:${this._epochSeq}:${this._moment}`; }
  _scene() {
    if (!this.observer?.connected || typeof this.observer.programScene !== 'string') return null;
    if (Array.isArray(this.observer.scenes) && !this.observer.scenes.includes(this.observer.programScene)) return null;
    return this.observer.programScene;
  }
  _slot(scene) { return this._slots.get(scene) || null; }
  _usage() {
    let count = 0, bytes = 0;
    for (const s of this._slots.values()) if (s.entry) { count++; bytes += s.entry.bytes.length; }
    return { count, bytes };
  }
  _bump(slot) { slot.rev = ++this._rev; }
  _dropTimer(e) { if (e.timer != null) { this.clock.clearTimeout(e.timer); e.timer = null; } e.expiresAt = null; }
  _arm(slot, seconds) {
    const e = slot.entry;
    this._dropTimer(e);
    if (!seconds) return;
    e.expiresAt = this.clock.now() + seconds * 1000;
    e.timer = this.clock.setTimeout(() => {
      e.timer = null; e.expiresAt = null;
      if (slot.entry !== e) return;
      e.state = 'expired';
      this._bump(slot);
      this.emit('change');
    }, seconds * 1000);
  }
  _release() { this._ticket = null; }
  _free(slot) { if (slot.entry) { this._dropTimer(slot.entry); slot.entry = null; } }

  // ----- OBS events -----
  _syncConnection() {
    const now = !!this.observer?.connected;
    if (now === this._conn) return false;
    this._conn = now;
    if (!now) this._hideAll();
    return true;
  }
  _hideAll() {
    this._epochSeq++;
    this._release();
    if (this._grace != null) { this.clock.clearTimeout(this._grace); this._grace = null; }
    for (const s of this._slots.values()) {
      if (!s.entry) continue;
      this._dropTimer(s.entry);
      if (s.entry.state === 'shown') s.entry.state = 'hidden';
      this._bump(s);
    }
  }
  _programChanged() {
    this._syncConnection();
    this._moment++;
    this._release();
    this.emit('change');
  }
  _listChanged() {
    const flipped = this._syncConnection();
    this._scheduleSweep();
    if (flipped) this.emit('change');
  }
  _scheduleSweep() {
    if (!this.observer?.connected || !this.observer.scenes?.length) return;
    if (![...this._slots.keys()].some((s) => !this.observer.scenes.includes(s))) return;
    if (this._grace != null) this.clock.clearTimeout(this._grace);
    this._grace = this.clock.setTimeout(() => {
      this._grace = null;
      if (!this.observer?.connected || !this.observer.scenes?.length) return;
      let dropped = false;
      for (const [scene, slot] of [...this._slots]) {
        if (this.observer.scenes.includes(scene)) continue;
        this._free(slot); this._slots.delete(scene); dropped = true;
      }
      if (dropped) { this._release(); this.emit('change'); }
    }, DELETE_GRACE_MS);
  }
  _renamed(oldName, newName) {
    if (typeof oldName !== 'string' || typeof newName !== 'string') return;
    const slot = this._slots.get(oldName);
    if (!slot) return;
    this._slots.delete(oldName);
    this._slots.set(newName, slot);
    this._bump(slot);
    this._release(); // an upload that was started for the old name must not land under it
    this.emit('change');
  }
  _reset() {
    this._epochSeq++;
    this._release();
    if (this._grace != null) { this.clock.clearTimeout(this._grace); this._grace = null; }
    for (const s of this._slots.values()) this._free(s);
    this._slots.clear();
    this.emit('change');
  }
  dispose() {
    for (const [emitter, ev, fn] of this._on) emitter?.off?.(ev, fn);
    this._on = [];
    this._reset();
  }

  // ----- checks shared by uploads and actions -----
  _check({ scene, epoch, rev } = {}) {
    const program = this._scene();
    if (!program) throw fail(503, 'no-program', 'OBS 프로그램 장면을 확인할 수 없어요. OBS 연결을 확인해 주세요');
    if (typeof scene !== 'string' || !scene) throw fail(400, 'bad-request', '장면 이름이 필요해요');
    if (epoch !== this.epoch) throw fail(409, 'stale', '화면이 오래됐어요. 새로고침한 뒤 다시 시도해 주세요');
    if (!this.observer.scenes.includes(scene)) throw fail(404, 'no-scene', '이 장면을 찾을 수 없어요');
    if (scene !== program) throw fail(409, 'wrong-scene', '방송 장면이 바뀌었어요. 현재 장면에서 다시 시도해 주세요');
    const slot = this._slot(scene);
    if (rev !== (slot ? slot.rev : 0)) throw fail(409, 'stale', '다른 곳에서 먼저 바뀌었어요. 최신 상태를 확인하고 다시 시도해 주세요');
    return slot;
  }

  // ----- upload: begin → (read + inspect elsewhere) → commit | end -----
  begin(req) {
    this._check(req);
    if (this._inflight) throw fail(429, 'busy', '다른 이미지를 처리하고 있어요. 잠시 뒤에 다시 시도해 주세요');
    const t = { scene: req.scene, rev: req.rev, epoch: this.epoch, moment: this._moment };
    this._inflight = t;
    this._ticket = t;
    return t;
  }
  end(ticket) {
    if (this._ticket === ticket) this._ticket = null;
    if (this._inflight === ticket) this._inflight = null;
  }
  commit(ticket, { bytes, mime, w, h }) {
    try {
      if (this._ticket !== ticket || !ticket) throw fail(409, 'stale', '방송 장면이나 연결이 바뀌어서 이미지를 올리지 못했어요. 다시 시도해 주세요');
      if (ticket.epoch !== this.epoch || ticket.moment !== this._moment) throw fail(409, 'stale', '방송 장면이 바뀌어서 이미지를 올리지 못했어요. 현재 장면에서 다시 시도해 주세요');
      const slot0 = this._check({ scene: ticket.scene, epoch: ticket.epoch, rev: ticket.rev });
      if (bytes.length > LIMITS.maxBytes) throw fail(413, 'too-big', MSG.tooBig);
      const usage = this._usage();
      const old = slot0?.entry ? slot0.entry.bytes.length : 0;
      const replacing = !!slot0?.entry;
      if ((!replacing && usage.count >= LIMITS.maxImages) || usage.bytes - old + bytes.length > LIMITS.maxTotalBytes) throw fail(413, 'capacity', MSG.capacity);
      const slot = slot0 || { rev: 0, entry: null };
      const prev = slot.entry;
      const keep = prev ? { size: prev.size, anchor: prev.anchor, x: prev.x, y: prev.y, duration: prev.duration } : { size: 50, anchor: 'mc', x: 0, y: 0, duration: 0 };
      if (prev) this._dropTimer(prev);
      slot.entry = { id: crypto.randomBytes(12).toString('hex'), bytes, mime, w, h, state: 'shown', ...keep, expiresAt: null, timer: null };
      this._place(slot.entry, {});
      this._arm(slot, slot.entry.duration);
      this._bump(slot);
      this._slots.set(ticket.scene, slot);
      this.emit('change');
      return this._view(slot);
    } finally {
      this.end(ticket);
    }
  }

  // ----- actions on the current scene's picture -----
  act({ scene, epoch, rev, action, value } = {}) {
    const slot = this._check({ scene, epoch, rev });
    const known = ['show', 'hide', 'clear', 'duration', 'geometry'];
    if (!known.includes(action)) throw fail(400, 'bad-action', '알 수 없는 동작이에요');
    if (!slot?.entry) throw fail(404, 'empty', '이 장면에는 띄운 이미지가 없어요');
    const e = slot.entry;
    if (action === 'clear') {
      this._free(slot);
      this._bump(slot);
      this.emit('change');
      return null;
    }
    if (action === 'show') { e.state = 'shown'; this._arm(slot, e.duration); }
    else if (action === 'hide') { e.state = 'hidden'; this._dropTimer(e); }
    else if (action === 'duration') {
      if (typeof value !== 'number' || !LIMITS.durations.includes(value)) throw fail(400, 'bad-value', '표시 시간은 계속, 5초, 15초, 30초, 60초 중에서 골라 주세요');
      e.duration = value;
      if (e.state === 'shown') this._arm(slot, value);
    } else this._place(e, value, true);
    this._bump(slot);
    this.emit('change');
    return this._view(slot);
  }

  // box geometry in canvas pixels; a preset keeps the box on that spot as the size changes, a typed X/Y is clamped inside the canvas
  _place(e, v, strict = false) {
    const { w: CW, h: CH } = LIMITS.canvas;
    const num = (x) => typeof x === 'number' && Number.isFinite(x);
    if (strict) {
      const ok = v && typeof v === 'object' && !Array.isArray(v) && ['size', 'anchor', 'x', 'y'].some((k) => k in v);
      if (!ok) throw fail(400, 'bad-value', '위치나 크기 값이 올바르지 않아요');
      if ('size' in v && !num(v.size)) throw fail(400, 'bad-value', '크기는 숫자로 입력해 주세요');
      if ('x' in v && !num(v.x)) throw fail(400, 'bad-value', 'X는 숫자로 입력해 주세요');
      if ('y' in v && !num(v.y)) throw fail(400, 'bad-value', 'Y는 숫자로 입력해 주세요');
      if ('anchor' in v && !ANCHORS.has(v.anchor)) throw fail(400, 'bad-value', '알 수 없는 위치예요');
    }
    if ('size' in v) e.size = Math.min(100, Math.max(10, Math.round(v.size)));
    const bw = Math.round((CW * e.size) / 100), bh = Math.round((CH * e.size) / 100);
    if ('anchor' in v) e.anchor = v.anchor;
    else if ('x' in v || 'y' in v) e.anchor = null;
    if (e.anchor) {
      e.x = e.anchor.endsWith('l') ? 0 : e.anchor.endsWith('r') ? CW - bw : Math.round((CW - bw) / 2);
      e.y = e.anchor.startsWith('t') ? 0 : e.anchor.startsWith('b') ? CH - bh : Math.round((CH - bh) / 2);
    } else {
      if ('x' in v) e.x = Math.round(v.x);
      if ('y' in v) e.y = Math.round(v.y);
    }
    e.x = Math.min(Math.max(0, e.x), CW - bw);
    e.y = Math.min(Math.max(0, e.y), CH - bh);
  }
  _box(e) { return { x: e.x, y: e.y, w: Math.round((LIMITS.canvas.w * e.size) / 100), h: Math.round((LIMITS.canvas.h * e.size) / 100) }; }
  _view(slot) {
    const e = slot.entry;
    if (!e) return null;
    return {
      state: e.state, size: e.size, anchor: e.anchor, x: e.x, y: e.y, w: e.w, h: e.h, duration: e.duration,
      remainingMs: e.state === 'shown' && e.expiresAt != null ? Math.max(0, e.expiresAt - this.clock.now()) : null,
      rev: slot.rev,
    };
  }

  // ----- reads -----
  _expireIfNeeded(slot) {
    const e = slot?.entry;
    if (!e || e.state !== 'shown' || e.expiresAt == null || this.clock.now() < e.expiresAt) return false;
    this._dropTimer(e);
    e.state = 'expired';
    this._bump(slot);
    return true;
  }
  _sweepExpired() {
    let changed = false;
    for (const s of this._slots.values()) if (this._expireIfNeeded(s)) changed = true;
    if (changed) this.emit('change');
  }
  status() {
    this._sweepExpired();
    const scene = this._scene();
    const slot = scene ? this._slot(scene) : null;
    return {
      epoch: this.epoch, connected: !!this.observer?.connected, scene, canUse: !!scene,
      rev: slot ? slot.rev : 0, entry: slot ? this._view(slot) : null,
      usage: this._usage(),
      limits: { maxImages: LIMITS.maxImages, maxTotalBytes: LIMITS.maxTotalBytes, maxBytes: LIMITS.maxBytes, maxEdge: LIMITS.maxEdge, maxPixels: LIMITS.maxPixels, durations: [...LIMITS.durations] },
    };
  }
  _visible() {
    const scene = this._scene();
    const slot = scene ? this._slot(scene) : null;
    if (slot && this._expireIfNeeded(slot)) this.emit('change');
    return slot?.entry?.state === 'shown' ? slot.entry : null;
  }
  // the overlay rectangle for the current Program scene (null when nothing is on air)
  runtimeLayer(z = 80) {
    const e = this._visible();
    if (!e) return null;
    const box = this._box(e);
    return {
      id: 'image-paste', type: 'image-paste', label: '이미지 띄우기', ...box, z, rotation: 0, visible: true, opacity: 1, locked: false, fit: 'contain',
      opts: { src: `${BASE}/asset/${e.id}`, w: e.w, h: e.h },
    };
  }
  // the picture file: only while it is visible on the Program scene right now
  asset(id) {
    const e = this._visible();
    return e && ASSET_ID.test(String(id)) && e.id === id ? { bytes: e.bytes, mime: e.mime } : null;
  }
}

// ---------- routes ----------
const json = (res, status, data, extra = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra });
  res.end(JSON.stringify(data));
};
const sendError = (res, req, e, extra = {}) => {
  const status = Number.isInteger(e?.status) ? e.status : 500;
  const body = { ok: false, error: status === 500 ? '이미지를 처리하지 못했어요' : e.message, code: e?.code || 'error', ...(status === 409 ? { conflict: true } : {}) };
  // an answer that stops a body mid-way must not wait for the rest of it
  const len = Number(req.headers?.['content-length']);
  const drainSmall = status === 413 && Number.isFinite(len) && len <= 16 * 1024 * 1024;
  const close = (status === 413 && !drainSmall) || status === 408;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(close ? { Connection: 'close' } : {}), ...extra });
  res.end(JSON.stringify(body), (close || drainSmall) ? () => drainThenClose(req, !drainSmall) : undefined);
};
// the answer is out: let a client that is still sending finish (or give up) instead of resetting its connection under it
function drainThenClose(req, destroyOnDone = true) {
  let n = 0;
  const stop = () => { clearTimeout(timer); req.destroy?.(); };
  const timer = setTimeout(stop, 3000);
  timer.unref?.();
  req.on?.('data', (c) => { n += c.length; if (n > 64 * 1024 * 1024) stop(); });
  req.on?.('end', () => { clearTimeout(timer); if (destroyOnDone) req.destroy?.(); });
  req.on?.('error', () => clearTimeout(timer));
  req.resume?.();
}
const answer = (ip, res, slotView) => json(res, 200, { ok: true, scene: ip.status().scene, epoch: ip.epoch, rev: ip.status().rev, entry: slotView });

function panelAccess(req) {
  const cls = classify(req.socket?.remoteAddress);
  if (cls !== 'loopback' && cls !== 'private') return false;
  if (proxied(req.headers) || !sameOriginish(req)) return false;
  const origin = req.headers?.origin;
  if (origin !== undefined) {
    let oh = null;
    try { oh = new URL(origin).host.toLowerCase(); } catch { /* refused below */ }
    if (!oh || oh !== String(req.headers.host || '').toLowerCase()) return false;
  }
  return true;
}
const forbidden = () => fail(403, 'forbidden', '이 기기에서는 이미지 띄우기를 쓸 수 없어요');

// body of at most `max` bytes: counted as it arrives (no trust in Content-Length), bounded in time, gone when the client goes
function readBounded(req, max, deadlineMs) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let n = 0, settled = false;
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const [ev, h] of handlers) req.off?.(ev, h);
      fn(v);
    };
    const handlers = [
      ['data', (c) => {
        n += c.length;
        if (n > max) { req.pause?.(); return done(reject, fail(413, 'too-big', max === LIMITS.maxBytes ? MSG.tooBig : '요청이 너무 커요')); }
        parts.push(c);
      }],
      ['end', () => done(resolve, Buffer.concat(parts, n))],
      ['error', () => done(reject, Object.assign(new Error('aborted'), { aborted: true }))],
      ['close', () => { if (!req.complete && !req.readableEnded) done(reject, Object.assign(new Error('aborted'), { aborted: true })); }],
      ['aborted', () => done(reject, Object.assign(new Error('aborted'), { aborted: true }))],
    ];
    const timer = setTimeout(() => { req.pause?.(); done(reject, fail(408, 'timeout', '이미지를 받는 데 너무 오래 걸려요. 연결을 확인하고 다시 시도해 주세요')); }, deadlineMs);
    timer.unref?.();
    for (const [ev, h] of handlers) req.on(ev, h);
  });
}

export function registerImagePasteRoutes(ctx, ip, { readDeadlineMs = 30000, inspectDeadlineMs = 4000 } = {}) {
  ctx.route('GET', `${BASE}/state`, (req, res) => {
    if (!panelAccess(req)) return sendError(res, req, forbidden());
    json(res, 200, { ok: true, ...ip.status() });
  }, { raw: true });

  ctx.route('GET', `${BASE}/events`, (req, res) => {
    if (!panelAccess(req)) return sendError(res, req, forbidden());
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    const push = () => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: state\ndata: ${JSON.stringify({ ok: true, ...ip.status() })}\n\n`);
    };
    push();
    ip.on('change', push);
    const ping = setInterval(() => { if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n'); }, 25000);
    ping.unref?.();
    res.on('close', () => { clearInterval(ping); ip.off('change', push); });
  }, { raw: true });

  ctx.route('POST', `${BASE}/upload`, async (req, res, url) => {
    if (!panelAccess(req)) return sendError(res, req, forbidden());
    let ticket = null;
    try {
      const declared = req.headers['content-type'];
      const refused = refuseDeclared(declared);
      if (refused) throw refused;
      const len = req.headers['content-length'];
      if (len !== undefined && !(Number(len) >= 0)) throw fail(400, 'bad-request', '요청이 올바르지 않아요');
      if (Number(len) > LIMITS.maxBytes) throw fail(413, 'too-big', MSG.tooBig);
      const rev = /^\d+$/.test(url.searchParams.get('rev') ?? '') ? Number(url.searchParams.get('rev')) : null;
      if (rev === null) throw fail(400, 'bad-request', '요청이 올바르지 않아요');
      ticket = ip.begin({ scene: url.searchParams.get('scene') ?? '', epoch: url.searchParams.get('epoch') ?? '', rev });
      const bytes = await readBounded(req, LIMITS.maxBytes, readDeadlineMs);
      const info = await inspectImage(bytes, declared, { deadlineMs: inspectDeadlineMs });
      const view = ip.commit(ticket, { bytes, ...info });
      ticket = null;
      answer(ip, res, view);
    } catch (e) {
      if (ticket) ip.end(ticket);
      if (e?.aborted) return; // the client went away: nothing to answer
      sendError(res, req, e);
    }
  }, { raw: true });

  ctx.route('POST', `${BASE}/action`, async (req, res) => {
    if (!panelAccess(req)) return sendError(res, req, forbidden());
    try {
      let body;
      try { body = JSON.parse((await readBounded(req, 4096, 10000)).toString('utf8') || '{}'); } catch (e) {
        if (e?.status || e?.aborted) throw e;
        throw fail(400, 'bad-request', '요청이 올바르지 않아요');
      }
      if (!body || typeof body !== 'object' || Array.isArray(body) || !Number.isInteger(body.rev) || typeof body.scene !== 'string' || typeof body.epoch !== 'string') throw fail(400, 'bad-request', '요청이 올바르지 않아요');
      answer(ip, res, ip.act({ scene: body.scene, epoch: body.epoch, rev: body.rev, action: body.action, value: body.value }));
    } catch (e) {
      if (e?.aborted) return;
      sendError(res, req, e);
    }
  }, { raw: true });

  // the picture itself: PIN-free so OBS can load it, but only for the stream PC (a direct loopback socket) and only while it is on air
  ctx.route('GET', `${BASE}/asset/`, (req, res, url) => {
    if (!isDirectLoopback(req) || !sameOriginish(req)) return sendError(res, req, forbidden());
    const id = url.pathname.slice(`${BASE}/asset/`.length);
    const a = ASSET_ID.test(id) ? ip.asset(id) : null;
    if (!a) return json(res, 404, { ok: false });
    res.writeHead(200, {
      'Content-Type': a.mime, 'Content-Length': a.bytes.length, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    res.end(a.bytes);
  }, { raw: true, prefix: true, pinFree: true });
}
