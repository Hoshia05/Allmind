// Drive upload of eligible recordings and their markers files (docs/plans/google-archive.md).
// Skipped recordings can be queued from 방송 준비.
//
// - Named "{date} - {title}" (Chzzk title that was up the longest), only on Drive: the local OBS
//   file keeps its name and is never moved or deleted.
// - Resumable upload in 16 MB chunks; the session URL + offset are saved, so a restart or a
//   network drop continues where it stopped.
// - Never uploads while OBS streams or records (pauses between chunks, continues afterwards).
// - The markers file goes up after its video, with recording.file set to the Drive name so
//   SkyEye pairs them.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { loadState, saveState, saveStateCritical } from './config.js';
import { fetchRetry } from './google.js';
import { fillTemplate } from './youtube.js';

const CHUNK = 16 * 1024 * 1024; // multiple of 256 KiB, as Drive requires
const FOLDER_NAME = 'Allmind 녹화';
const DEFAULT_MIN_RECORDING_SECONDS = 300;
const DEFAULT_RETRY_BASE_MS = 15000;
const DEFAULT_RETRY_MAX_MS = 5 * 60000;
const TRANSIENT_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH']);
const NO_CONNECT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
const MAX_DONE_ITEMS = 100;

function isNoConnectError(e) {
  const code = e?.code || e?.cause?.code || '';
  return NO_CONNECT_CODES.has(code);
}

function isTransientError(e) {
  if (!e) return false;
  if (e.transient) return true;
  if (typeof e.status === 'number') {
    if (e.status === 408 || e.status === 429 || e.status >= 500) return true;
    return false;
  }
  if (e.name === 'AbortError' || e.name === 'TimeoutError' || e.name === 'TypeError') return true;
  const code = e.code || e.cause?.code || '';
  if (TRANSIENT_CODES.has(code) || String(code).startsWith('UND_ERR_')) return true;
  const m = /\bHTTP (408|429|5\d\d)\b/.exec(String(e.message || ''));
  return !!m;
}

function isAuthError(e) {
  if (!e) return false;
  if (e.status === 401) return true;
  if (e.reason === 'invalid_grant' || e.reason === 'notLoggedIn') return true;
  return false;
}

export function cleanMinRecordingSeconds(value, fallback = DEFAULT_MIN_RECORDING_SECONDS) {
  if (value == null || (typeof value === 'string' && !value.trim())) return fallback;
  const seconds = Number(value);
  return Number.isFinite(seconds) ? Math.max(0, Math.min(86400, Math.round(seconds))) : fallback;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = { '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime', '.flv': 'video/x-flv', '.ts': 'video/mp2t', '.json': 'application/json' };

// Windows-safe file name (editors and SkyEye download these)
export function safeName(s) {
  return String(s || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 150)
    .trim();
}

// A Drive folder link (…/drive/folders/<id>, ?id=<id>, …/u/0/folders/<id>?…) or a bare id → id
export function parseFolderId(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  const m = /\/folders\/([\w-]{10,})/.exec(s) || /[?&]id=([\w-]{10,})/.exec(s) || /^([\w-]{10,})$/.exec(s);
  return m ? m[1] : null;
}

export class DriveUploader extends EventEmitter {
  // busy(): true while OBS streams or records
  constructor(google, config, { busy, retryBaseMs = DEFAULT_RETRY_BASE_MS, retryMaxMs = DEFAULT_RETRY_MAX_MS }) {
    super();
    this.g = google;
    this.config = config;
    this.busy = busy;
    this.retryBaseMs = retryBaseMs;
    this.retryMaxMs = retryMaxMs;
    const st = loadState('uploads', {});
    this.folderId = st.folderId || null;
    this.items = (st.items || []).map((i) => (i.status === 'uploading' ? { ...i, status: 'waiting' } : i));
    this.running = false;
    this.speed = 0;
    this.error = null;
    this._clearNeedsAuth();
    if (typeof google?.on === 'function') {
      const wake = () => {
        this._clearNeedsAuth();
        if (!this.enabled()) return;
        this.kick();
      };
      google.on('change', wake);
      google.on('login', wake);
    }
    this.timer = setInterval(() => this.kick(), 15000);
    this.timer.unref?.();
    this._retryTimer = null;
    setTimeout(() => this.kick(), 5000).unref?.();
  }

  get cfg() { return this.config.drive || {}; }
  get minRecordingSeconds() { return cleanMinRecordingSeconds(this.cfg.minRecordingSeconds); }
  enabled() { return this.cfg.enabled !== false && this.g.has('drive'); }

  _clearNeedsAuth() {
    if (!this.g?.has?.('drive')) return;
    let changed = false;
    for (const i of this.items) {
      if (i.status === 'waiting' && i.needsAuth) {
        i.needsAuth = false;
        i.retryAfter = 0;
        if (i.error) i.error = null;
        changed = true;
      }
    }
    if (changed) this._changed();
  }

  _canQueueForLogin() {
    if (typeof this.g?.configured === 'function' && !this.g.configured()) return false;
    if (this.g && 'auth' in this.g && this.g.auth === null) return false;
    return true;
  }

  _save(now = false) {
    const done = this.items.filter((i) => i.status === 'done');
    const keepDone = new Set(done.slice(-MAX_DONE_ITEMS));
    const items = this.items.filter((i) => i.status !== 'done' || keepDone.has(i));
    this.items = items;
    (now ? saveStateCritical : saveState)('uploads', { folderId: this.folderId, items });
  }
  _changed() { this._save(); this.emit('change'); }

  status() {
    const busy = this.busy();
    return {
      enabled: this.cfg.enabled !== false,
      minRecordingSeconds: this.minRecordingSeconds,
      folderUrl: this.target() ? `https://drive.google.com/drive/folders/${this.target()}` : this.folderId ? `https://drive.google.com/drive/folders/${this.folderId}` : null,
      folderName: this.folderName || null,
      custom: !!this.target(),
      needsReauth: !!(this.target() && this.g.has('drive') && !this.g.driveFull()),
      paused: busy && this.items.some((i) => i.status === 'waiting' || i.status === 'uploading'),
      error: this.error,
      speed: this.speed,
      items: this.items.slice(-20).reverse().map((i) => ({
        id: i.id, name: i.name, kind: i.kind, status: i.status, size: i.size, offset: i.offset || 0, error: i.error || null,
        skipReason: i.skipReason || null,
        url: i.driveId ? `https://drive.google.com/file/d/${i.driveId}/view` : null, at: i.at,
      })),
    };
  }

  // Called when a recording has finished (markers.js 'finished').
  // name: a file name typed in 방송 준비 (without extension); otherwise the template with the title
  add({ video, markersFile, startedAt, title, name, durationMs, wasLive }) {
    if (this.cfg.enabled === false || !video) return;
    if (!this.g.has('drive') && !this._canQueueForLogin()) return;
    let size = 0;
    try { size = fs.statSync(video).size; } catch { console.log(`[drive] video not found: ${video}`); return; }
    if (this.items.some((i) => i.local === video && i.kind === 'video')) {
      console.log(`[drive] not queued again, already in the list: ${video}`);
      return;
    }
    const date = startedAt ? new Date(startedAt) : new Date();
    const ext = path.extname(video).toLowerCase();
    const t = safeName(title) || '녹화';
    const reasons = [];
    const minimum = this.minRecordingSeconds;
    if (!wasLive) reasons.push('방송 중에 녹화한 구간이 없어요');
    if (!Number.isFinite(durationMs)) reasons.push('녹화 길이를 확인할 수 없어요');
    else if (durationMs < minimum * 1000) reasons.push(`녹화 길이 ${Math.floor(durationMs / 1000)}초 (최소 ${minimum}초)`);
    const skipReason = reasons.join(' · ');
    const status = skipReason ? 'skipped' : 'waiting';
    const localName = safeName(path.parse(video).name);
    let base = skipReason ? localName : safeName(name || '') || safeName(fillTemplate(this.cfg.nameTemplate || '{date} - {title}', { date, title: t })) || localName;
    // same name already used (two recordings with the same title on one day) → " (2)"
    const taken = new Set(this.items.map((i) => i.base));
    if (taken.has(base)) { let n = 2; while (taken.has(`${base} (${n})`)) n++; base = `${base} (${n})`; }
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.items.push({ id, kind: 'video', local: video, base, name: base + ext, size, mime: MIME[ext] || 'video/mp4', status, skipReason, at: Date.now() });
    if (markersFile) this.items.push({ id: id + 'm', kind: 'markers', local: markersFile, base, name: `${base}.markers.json`, videoName: base + ext, status, at: Date.now(), after: id });
    this._changed();
    this._save(true);
    if (skipReason) {
      console.log(`[drive] skipped auto-upload for ${base + ext}: ${skipReason}`);
      return;
    }
    console.log(`[drive] queued ${base + ext}${markersFile ? ' + markers' : ''}`);
    if (this.g.has('drive')) {
      this.emit('toast', { text: `☁️ 녹화가 끝나면 드라이브에 올려요: ${base + ext}` });
      this.kick();
    } else {
      this.emit('toast', { text: `☁️ Google 드라이브에 다시 로그인하면 올려요: ${base + ext}`, bad: true, long: true });
    }
  }

  queueSkipped(id) {
    const video = this.items.find((i) => i.id === id && i.kind === 'video');
    if (!video) throw new Error('녹화 파일을 찾을 수 없어요');
    if (video.status !== 'skipped') return; // an earlier click already queued it
    if (!this.enabled()) throw new Error('설정 창에서 Google을 연결하고 드라이브 업로드를 켜 주세요');
    if (!fs.existsSync(video.local)) throw new Error('녹화 파일이 원래 위치에 없어요');
    video.status = 'waiting';
    delete video.skipReason;
    const markers = this.items.find((i) => i.after === id && i.status === 'skipped');
    if (markers) markers.status = 'waiting';
    this._changed();
    this.kick();
  }

  rename(id, name) {
    const i = this.items.find((x) => x.id === id && x.kind === 'video');
    if (!i) throw new Error('업로드 항목을 찾을 수 없어요');
    if (i.status !== 'waiting' || i.session) throw new Error('이미 올리기 시작해서 이름을 바꿀 수 없어요');
    const base = safeName(String(name).replace(/\.(mp4|mkv|mov|flv|ts)$/i, ''));
    if (!base) throw new Error('이름이 비어 있어요');
    i.base = base;
    i.name = base + path.extname(i.local).toLowerCase();
    const m = this.items.find((x) => x.after === id);
    if (m) { m.base = base; m.name = `${base}.markers.json`; m.videoName = i.name; }
    this._changed();
  }

  retry(id) {
    for (const i of this.items) if ((i.id === id || i.after === id) && (i.status === 'error' || i.needsAuth)) { i.status = 'waiting'; i.needsAuth = false; i.error = null; i.retryAfter = 0; i.retries = 0; }
    this._changed();
    this.kick();
  }

  remove(id) {
    if (this.items.some((i) => i.id === id && i.status === 'uploading')) return;
    this.items = this.items.filter((i) => !(i.id === id || i.after === id) || i.status === 'uploading');
    this._changed();
  }

  kick() {
    if (this.running || !this.enabled() || this.busy()) return;
    const now = Date.now();
    const next = this.items.find((i) => i.status === 'waiting' && !i.needsAuth && (!i.retryAfter || i.retryAfter <= now) && (!i.after || this.items.find((v) => v.id === i.after)?.status === 'done' || !this.items.find((v) => v.id === i.after)));
    if (!next) return;
    this.running = true;
    this._upload(next)
      .catch((e) => {
        if (e.paused) return;
        if (isAuthError(e)) {
          next.status = 'waiting';
          next.needsAuth = true;
          next.retryAfter = 0;
          next.retries = 0;
          next.error = `Google 드라이브에 다시 로그인하면 올려요: ${e.message}`;
          console.log(`[drive] ${next.name} waiting for Google login: ${e.message}`);
          this.emit('toast', { text: `☁️ Google 드라이브에 다시 로그인하면 올려요: ${next.name}`, bad: true, long: true });
          return;
        }
        if (isTransientError(e)) {
          next.status = 'waiting';
          next.retries = (next.retries || 0) + 1;
          const delay = Math.min(this.retryMaxMs, this.retryBaseMs * 2 ** (next.retries - 1));
          next.retryAfter = Date.now() + delay;
          next.error = `네트워크 오류로 잠시 뒤 다시 올려요: ${e.message}`;
          console.log(`[drive] ${next.name} transient error (retry #${next.retries} in ${Math.round(delay / 1000)}s): ${e.message}`);
          return;
        }
        next.status = 'error';
        next.retryAfter = 0;
        next.error = e.message;
        console.log(`[drive] ${next.name} failed: ${e.message}`);
        this.emit('toast', { text: `☁️ 드라이브 업로드 실패: ${next.name} — ${e.message}`, bad: true });
      })
      .finally(() => {
        this.running = false;
        this.speed = 0;
        this._changed();
        if (this._retryTimer) clearTimeout(this._retryTimer);
        this._retryTimer = setTimeout(() => { this._retryTimer = null; this.kick(); }, Math.min(1000, this.retryBaseMs));
        this._retryTimer.unref?.();
      });
  }

  // the owner's own folder (settings → 연동 → 올릴 폴더), if set
  target() { return parseFolderId(this.cfg.folder); }

  async _folder() {
    const want = this.target();
    if (want) {
      if (!this.g.driveFull()) throw new Error('고른 폴더에 올리려면 Google 로그인을 한 번 더 해서 드라이브 권한을 허용해 주세요 (설정 창 → 연동)');
      let f;
      try {
        f = await this.g.api('GET', `/drive/v3/files/${want}`, { query: { fields: 'id,name,mimeType,trashed,capabilities(canAddChildren)', supportsAllDrives: 'true' } });
      } catch (e) {
        if (e.status === 404) throw new Error('올릴 폴더를 찾을 수 없어요 — 폴더 링크와, 드라이브에 로그인한 계정을 확인해 주세요');
        throw e;
      }
      if (f.mimeType !== 'application/vnd.google-apps.folder') throw new Error('올릴 폴더 링크가 폴더가 아니에요');
      if (f.trashed) throw new Error('올릴 폴더가 휴지통에 있어요');
      if (f.capabilities && f.capabilities.canAddChildren === false) throw new Error('그 폴더에 파일을 올릴 권한이 없어요');
      if (this.folderName !== f.name) { this.folderName = f.name; this.emit('change'); }
      return want;
    }
    this.folderName = null;
    if (this.folderId) {
      try {
        const f = await this.g.api('GET', `/drive/v3/files/${this.folderId}`, { query: { fields: 'id,trashed' } });
        if (f.id && !f.trashed) return this.folderId;
      } catch (e) {
        if (e.status !== 404) throw e;
      }
    }
    const f = await this.g.api('POST', '/drive/v3/files', { query: { fields: 'id' }, body: { name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' } });
    this.folderId = f.id;
    console.log(`[drive] created folder "${FOLDER_NAME}" ${f.id}`);
    this._save();
    return f.id;
  }

  get uploadBase() { return (this.g.cfg.uploadBase || `${this.g.apiBase}/upload`).replace(/\/+$/, ''); }

  async _upload(i) {
    i.status = 'uploading';
    i.error = null;
    this._changed();
    const folder = await this._folder();
    let body = null; // markers: small, uploaded from memory with the Drive video name filled in
    if (i.kind === 'markers') {
      const j = JSON.parse(fs.readFileSync(i.local, 'utf8'));
      if (j.recording) j.recording.file = i.videoName;
      body = Buffer.from(JSON.stringify(j, null, 2));
      i.size = body.length;
      i.mime = 'application/json';
    } else {
      const now = fs.statSync(i.local).size;
      if (now !== i.size) { i.size = now; i.session = null; i.offset = 0; }
      if (!now) throw new Error('녹화 파일이 비어 있어서 올릴 수 없어요');
    }
    if (!i.session) {
      let res;
      for (let attempt = 0; attempt < 2; attempt++) {
        res = await fetchRetry(`${this.uploadBase}/drive/v3/files?uploadType=resumable&fields=id&supportsAllDrives=true`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${await this.g.token('drive')}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Type': i.mime,
            'X-Upload-Content-Length': String(i.size),
          },
          body: JSON.stringify({ name: i.name, parents: [folder] }),
        });
        // a cached access token can die early (PC sleep, clock skew): get a new one once before asking for a login
        if (res.status !== 401 || attempt) break;
        if (this.g.auth?.tokens?.drive) this.g.auth.tokens.drive.access_token = null;
      }
      if (!res.ok) throw Object.assign(new Error(`업로드 시작 실패 (${res.status}) ${await res.text().catch(() => '')}`.trim().slice(0, 200)), { status: res.status });
      const session = res.headers.get('location');
      if (!session) throw new Error('Google 드라이브가 업로드 세션 주소(Location)를 주지 않았어요');
      i.session = session;
      i.offset = 0;
      this._save(true);
    } else {
      i.offset = await this._resumeOffset(i);
      if (i.offset >= i.size) return this._done(i);
    }
    const fd = body ? null : fs.openSync(i.local, 'r');
    try {
      const buf = Buffer.alloc(Math.min(CHUNK, Math.max(1, i.size)));
      for (;;) {
        if (this.busy()) {
          i.status = 'waiting';
          throw Object.assign(new Error('paused'), { paused: true });
        }
        const len = Math.min(CHUNK, i.size - i.offset);
        let chunk;
        if (body) chunk = body.subarray(i.offset, i.offset + len);
        else {
          let n = 0, got = 0;
          while (n < len && (got = fs.readSync(fd, buf, n, len - n, i.offset + n)) > 0) n += got;
          if (n < len) throw new Error('녹화 파일이 올리는 중에 줄었어요 — 파일을 확인한 뒤 다시 시도를 눌러 주세요');
          chunk = buf.subarray(0, n);
        }
        const started = Date.now();
        const res = await this._put(i, chunk);
        const took = Math.max(1, Date.now() - started);
        this.speed = Math.round((chunk.length * 8) / took / 1000); // Mbps
        await this._throttle(chunk.length, took);
        if (res.status === 200 || res.status === 201) {
          const j = await res.json().catch(() => ({}));
          if (j.id) i.driveId = j.id;
          return this._done(i);
        }
        if (res.status === 308) {
          const range = res.headers.get('range');
          i.offset = range ? Number(/-(\d+)/.exec(range)[1]) + 1 : 0;
          this._save();
          this.emit('change');
          continue;
        }
        if (res.status === 404 || res.status === 410) {
          // session expired (they live about a week): start over
          i.session = null;
          i.offset = 0;
          throw new Error('업로드 세션이 만료돼서 처음부터 다시 올려야 해요 — 다시 시도를 눌러 주세요');
        }
        throw Object.assign(new Error(`업로드 오류 (${res.status})`), { status: res.status });
      }
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  }

  _done(i) {
    i.status = 'done';
    i.needsAuth = false;
    i.offset = i.size;
    i.session = null;
    i.error = null;
    i.retryAfter = 0;
    i.retries = 0;
    this._save(true);
    console.log(`[drive] uploaded ${i.name}`);
    if (i.kind === 'video') this.emit('toast', { text: `☁️ 드라이브에 올렸어요: ${i.name}` });
  }

  async _put(i, chunk) {
    const baseDelay = Math.min(2000, this.retryBaseMs);
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const res = await fetch(i.session, {
          method: 'PUT',
          redirect: 'manual',
          headers: { 'Content-Length': String(chunk.length), 'Content-Range': `bytes ${i.offset}-${i.offset + chunk.length - 1}/${i.size}` },
          body: chunk,
          signal: AbortSignal.timeout(10 * 60 * 1000),
        });
        if (res.status >= 500 || res.status === 429) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, transient: true });
        return res;
      } catch (e) {
        if (!isTransientError(e)) throw e;
        if (attempt === 4) throw Object.assign(new Error(`네트워크 오류: ${e.message}`), { transient: true, cause: e });
        if (isNoConnectError(e)) {
          await sleep(baseDelay * 2 ** attempt);
          continue;
        }
        // Bytes may already have been accepted by Drive: keep probing _resumeOffset instead of resending at the old offset.
        for (let probe = attempt; ; probe++) {
          await sleep(baseDelay * 2 ** probe);
          try {
            const off = await this._resumeOffset(i);
            if (off >= i.size) return { status: 200, json: async () => ({}) };
            if (off !== i.offset) return { status: 308, headers: new Headers(off ? { range: `bytes=0-${off - 1}` } : {}) };
            // No forward progress: continue bounded outer retry backoff instead of looping at attempt=0.
            if (probe >= 4) throw Object.assign(new Error(`네트워크 오류: ${e.message}`), { status: e.status, transient: true, cause: e });
            attempt = probe;
            break;
          } catch (re) {
            if (!isTransientError(re)) throw re;
            if (probe >= 4) throw Object.assign(new Error(`네트워크 오류: ${re.message}`), { transient: true, cause: re });
          }
        }
      }
    }
  }

  async _resumeOffset(i) {
    const res = await fetchRetry(i.session, { method: 'PUT', redirect: 'manual', headers: { 'Content-Length': '0', 'Content-Range': `bytes */${i.size}` } });
    if (res.status === 308) {
      const range = res.headers.get('range');
      return range ? Number(/-(\d+)/.exec(range)[1]) + 1 : 0;
    }
    if (res.status === 200 || res.status === 201) {
      // it had already finished (e.g. Allmind closed right after the last chunk)
      const j = await res.json().catch(() => ({}));
      if (j.id) i.driveId = j.id;
      return i.size;
    }
    if (res.status === 404 || res.status === 410) { i.session = null; throw Object.assign(new Error('업로드 세션이 만료됐어요 — 다시 시도를 누르면 처음부터 올려요'), { status: res.status }); }
    throw Object.assign(new Error(`업로드 상태 확인 실패 (${res.status})`), { status: res.status });
  }

  async _throttle(bytes, took) {
    const mbps = Number(this.cfg.maxMbps) || 0;
    if (!mbps) return;
    const minMs = (bytes * 8) / (mbps * 1000);
    if (took < minMs) await sleep(minMs - took);
  }
}
