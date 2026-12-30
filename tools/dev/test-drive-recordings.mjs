import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Markers } from '../../src/markers.js';

// config.js fixes DATA_DIR at its first import, so every test here shares one uploads.json. Uploads are written at once,
// so start each test without the previous one's.
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-data-'));
process.env.ALLMIND_DATA = DATA;
await import('../../src/config.js'); // pin it before a test points ALLMIND_DATA elsewhere
beforeEach(() => fs.rmSync(path.join(DATA, 'uploads.json'), { force: true }));
process.on('exit', () => fs.rmSync(DATA, { recursive: true, force: true }));

test('finished files carry recording time and live overlap, including across stream stop and file splits', async () => {
  const obs = new EventEmitter();
  obs.call = async () => ({ outputDuration: 0, outputActive: true });
  const markers = new Markers(obs);
  const record = (state, outputPath) => obs.emit('RecordStateChanged', { outputState: state, outputPath });
  const video = path.resolve('test-recording.mp4');
  record('STARTED', video);
  markers.setStreaming(true);
  markers.setStreaming(false);
  const first = once(markers, 'finished');
  obs.emit('RecordFileChanged', { newOutputPath: path.resolve('test-part-2.mp4') });
  const [part] = await first;
  assert.equal(part.wasLive, true);
  assert.ok(Number.isFinite(part.durationMs));
  const second = once(markers, 'finished');
  record('STOPPING');
  markers.setStreaming(true);
  record('STOPPED');
  assert.equal((await second)[0].wasLive, false, 'finalization does not count as recording live');
});

test('in-progress markers recovery preserves live overlap after an Allmind restart post-stream', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-markers-recover-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const video = path.join(dir, 'live-outro.mp4');
  fs.writeFileSync(video, 'video fixture');

  const obs1 = new EventEmitter();
  obs1.connected = true;
  obs1.call = async (req) => {
    if (req === 'GetRecordStatus') return { outputActive: true, outputDuration: 400000, outputPaused: false };
    if (req === 'GetRecordDirectory') return { recordDirectory: dir };
    return {};
  };
  const m1 = new Markers(obs1);
  m1.setStreaming(true);
  await m1._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: video });
  m1.addChat({ kind: 'chat', nick: '시청자', text: '안녕' });
  m1._save(m1.cur);
  m1.setStreaming(false);

  // Simulate Allmind restarting while OBS is still recording the outro after the stream ended.
  const obs2 = new EventEmitter();
  obs2.connected = false;
  obs2.call = async (req) => {
    if (req === 'GetRecordStatus') return { outputActive: true, outputDuration: 420000, outputPaused: false };
    if (req === 'GetRecordDirectory') return { recordDirectory: dir };
    return {};
  };
  const m2 = new Markers(obs2);
  obs2.connected = true;
  await m2._sync();
  const done = once(m2, 'finished');
  await m2._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED', outputPath: video });
  const [rec] = await done;
  assert.equal(rec.wasLive, true, 'recovered recording retains prior live overlap');
  assert.ok(rec.durationMs >= 420000);
});

test('auto-upload filters each file, and skipped video and markers can be queued manually after restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  process.env.ALLMIND_DATA = dir;
  const { DriveUploader } = await import('../../src/drive.js');
  const config = {};
  const makeDrive = () => new DriveUploader({ has: () => true }, config, { busy: () => true });
  const drive = makeDrive();
  const add = (name, durationMs, wasLive) => {
    const video = path.join(dir, name + '.mp4');
    const markersFile = path.join(dir, name + '.markers.json');
    fs.writeFileSync(video, 'video fixture');
    fs.writeFileSync(markersFile, '{}');
    drive.add({ video, markersFile, durationMs, wasLive, title: 'previous title' });
  };
  assert.equal(drive.minRecordingSeconds, 300);
  add('pre-stream', 65000, false);
  add('short-live', 299999, true);
  add('long-offline', 900000, false);
  add('normal', 300000, true);
  config.drive = { minRecordingSeconds: 0 };
  add('zero-min-live', 1000, true);
  add('zero-min-offline', 1000, false);
  const items = drive.status().items.filter((i) => i.kind === 'video').reverse();
  assert.deepEqual(items.map((i) => i.status), ['skipped', 'skipped', 'skipped', 'waiting', 'waiting', 'skipped']);
  assert.ok(items.slice(0, 3).every((i) => i.skipReason));
  assert.equal(items[0].name, 'pre-stream.mp4');

  // Platform state saves are debounced by 250 ms.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const restarted = makeDrive();
  restarted.queueSkipped(items[0].id);
  const promoted = restarted.status().items.filter((i) => i.id === items[0].id || i.id === items[0].id + 'm');
  assert.equal(promoted.length, 2);
  assert.ok(promoted.every((i) => i.status === 'waiting'));
  assert.equal(promoted.find((i) => i.kind === 'video').skipReason, null);
  await new Promise((resolve) => setTimeout(resolve, 300));
});

test('Finding #8: transient network failure returns upload to waiting with backoff and retries to done', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-net-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.ALLMIND_DATA = dir;
  const { DriveUploader } = await import('../../src/drive.js');
  const video = path.join(dir, 'net-outage.mp4');
  fs.writeFileSync(video, 'video fixture');

  let online = false;
  let attempts = 0;
  const mockGoogle = {
    cfg: { uploadBase: 'http://127.0.0.1:1/upload' },
    apiBase: 'http://127.0.0.1:1',
    has: () => true,
    driveFull: () => true,
    async token() { return 'tok'; },
    async api() {
      attempts++;
      if (!online) {
        const err = new TypeError('fetch failed');
        err.cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
        throw err;
      }
      return { id: 'folder-1', trashed: false };
    },
  };

  const drive = new DriveUploader(mockGoogle, { drive: { minRecordingSeconds: 0 } }, { busy: () => false, retryBaseMs: 50, retryMaxMs: 200 });
  drive.folderId = 'folder-1';
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 200, headers: { location: 'http://127.0.0.1:1/session' } });
  t.after(() => { globalThis.fetch = origFetch; clearInterval(drive.timer); });

  drive.add({ video, durationMs: 60000, wasLive: true, title: 'outage test' });
  await new Promise((r) => setTimeout(r, 80));

  const itemAfterFail = drive.items.find((i) => i.kind === 'video');
  assert.equal(itemAfterFail.status, 'waiting', 'transient network failure must stay waiting, not permanent error');
  assert.ok(itemAfterFail.retryAfter > Date.now() - 1000, 'should set retryAfter backoff');
  assert.ok(attempts >= 1);

  // Simulate network recovery and stub chunk PUT completion
  online = true;
  globalThis.fetch = async (url) => {
    if (String(url).includes('uploadType=resumable')) {
      return new Response(null, { status: 200, headers: { location: 'http://127.0.0.1:1/session' } });
    }
    return new Response(JSON.stringify({ id: 'drive-file-1' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await new Promise((r) => setTimeout(r, 150));
  drive.kick();
  await new Promise((r) => setTimeout(r, 150));

  assert.equal(itemAfterFail.status, 'done', 'upload should recover and complete once network is back');
  assert.equal(itemAfterFail.driveId, 'drive-file-1');
});

test('Finding #8: permanent refusal (403 quota / auth) marks upload as error without retrying', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-403-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.ALLMIND_DATA = dir;
  const { DriveUploader } = await import('../../src/drive.js');
  const video = path.join(dir, 'quota-full.mp4');
  fs.writeFileSync(video, 'video fixture');

  const mockGoogle = {
    cfg: { uploadBase: 'http://127.0.0.1:1/upload' },
    apiBase: 'http://127.0.0.1:1',
    has: () => true,
    driveFull: () => true,
    async token() { return 'tok'; },
    async api() {
      const err = new Error('The user has exceeded their Drive storage quota');
      err.status = 403;
      err.reason = 'storageQuotaExceeded';
      throw err;
    },
  };

  const drive = new DriveUploader(mockGoogle, { drive: { minRecordingSeconds: 0 } }, { busy: () => false });
  drive.folderId = 'folder-1';
  t.after(() => clearInterval(drive.timer));

  drive.add({ video, durationMs: 60000, wasLive: true, title: 'quota test' });
  await new Promise((r) => setTimeout(r, 80));

  const item = drive.items.find((i) => i.kind === 'video');
  assert.equal(item.status, 'error', 'permanent 403 quota error must become error');
});

test('Finding #8: recording finished while Drive is configured but logged out is queued and uploads after re-login', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-relogin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.ALLMIND_DATA = dir;
  const { DriveUploader } = await import('../../src/drive.js');
  const video = path.join(dir, 'logged-out.mp4');
  fs.writeFileSync(video, 'video fixture');

  let loggedIn = false;
  const mockGoogle = Object.assign(new EventEmitter(), {
    cfg: { uploadBase: 'http://127.0.0.1:1/upload' },
    apiBase: 'http://127.0.0.1:1',
    has: (g) => g === 'drive' && loggedIn,
    driveFull: () => true,
    async token() { return 'tok'; },
    async api() { return { id: 'folder-1', trashed: false }; },
  });

  const drive = new DriveUploader(mockGoogle, { drive: { enabled: true, minRecordingSeconds: 0 } }, { busy: () => false });
  drive.folderId = 'folder-1';
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('uploadType=resumable')) {
      return new Response(null, { status: 200, headers: { location: 'http://127.0.0.1:1/session' } });
    }
    return new Response(JSON.stringify({ id: 'drive-relogin-1' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  t.after(() => { globalThis.fetch = origFetch; clearInterval(drive.timer); });

  drive.add({ video, durationMs: 60000, wasLive: true, title: 'logged out stream' });
  const item = drive.items.find((i) => i.kind === 'video');
  assert.ok(item, 'recording finished while logged out must still be queued');
  assert.equal(item.status, 'waiting');

  // Re-login triggers automatic upload
  loggedIn = true;
  mockGoogle.emit('login');
  await new Promise((r) => setTimeout(r, 150));

  assert.equal(item.status, 'done', 'queued recording must upload after re-login');
  assert.equal(item.driveId, 'drive-relogin-1');
});

test('Fix Round 1: in-flight token revocation (invalid_grant) requeues to waiting and resumes on re-login', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-revoke-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.ALLMIND_DATA = dir;
  const { DriveUploader } = await import('../../src/drive.js');
  const video = path.join(dir, 'revoked-mid-upload.mp4');
  fs.writeFileSync(video, 'video fixture');

  let loggedIn = true;
  let tokenCalls = 0;
  const mockGoogle = Object.assign(new EventEmitter(), {
    cfg: { uploadBase: 'http://127.0.0.1:1/upload' },
    apiBase: 'http://127.0.0.1:1',
    has: (g) => g === 'drive' && loggedIn,
    driveFull: () => true,
    async token() {
      tokenCalls++;
      if (!loggedIn || tokenCalls === 1) {
        loggedIn = false;
        this.emit('change');
        const err = new Error('토큰 갱신 실패: Token has been expired or revoked.');
        err.status = 400;
        err.reason = 'invalid_grant';
        throw err;
      }
      return 'fresh-tok';
    },
    async api() { return { id: 'folder-1', trashed: false }; },
  });

  const drive = new DriveUploader(mockGoogle, { drive: { enabled: true, minRecordingSeconds: 0 } }, { busy: () => false, retryBaseMs: 50, retryMaxMs: 200 });
  drive.folderId = 'folder-1';
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('uploadType=resumable')) {
      return new Response(null, { status: 200, headers: { location: 'http://127.0.0.1:1/session' } });
    }
    return new Response(JSON.stringify({ id: 'drive-revoked-ok' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  t.after(() => { globalThis.fetch = origFetch; clearInterval(drive.timer); });

  drive.add({ video, durationMs: 60000, wasLive: true, title: 'revoked stream' });
  await new Promise((r) => setTimeout(r, 120));

  const item = drive.items.find((i) => i.kind === 'video');
  assert.equal(item.status, 'waiting', 'in-flight token revocation must requeue to waiting, not permanent error');
  assert.equal(tokenCalls, 1, 'must not retry while logged out');

  // Re-login wakes the queued item and completes the upload
  loggedIn = true;
  mockGoogle.emit('login');
  await new Promise((r) => setTimeout(r, 150));

  assert.equal(item.status, 'done', 're-login must automatically resume item after in-flight revocation');
  assert.equal(item.driveId, 'drive-revoked-ok');
});

test('Fix Round 1: in-flight HTTP 401 pauses item in waiting without looping and resumes on re-login', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-401-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.ALLMIND_DATA = dir;
  const { DriveUploader } = await import('../../src/drive.js');
  const video = path.join(dir, 'http401.mp4');
  fs.writeFileSync(video, 'video fixture');

  let allow = false;
  let attempts = 0;
  const mockGoogle = Object.assign(new EventEmitter(), {
    cfg: { uploadBase: 'http://127.0.0.1:1/upload' },
    apiBase: 'http://127.0.0.1:1',
    has: () => true,
    driveFull: () => true,
    async token() { return 'tok'; },
    async api() {
      attempts++;
      if (!allow) {
        const err = new Error('Google 인증 실패');
        err.status = 401;
        err.reason = 'auth';
        throw err;
      }
      return { id: 'folder-1', trashed: false };
    },
  });

  const drive = new DriveUploader(mockGoogle, { drive: { enabled: true, minRecordingSeconds: 0 } }, { busy: () => false, retryBaseMs: 30, retryMaxMs: 100 });
  drive.folderId = 'folder-1';
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('uploadType=resumable')) {
      return new Response(null, { status: 200, headers: { location: 'http://127.0.0.1:1/session' } });
    }
    return new Response(JSON.stringify({ id: 'drive-401-ok' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  t.after(() => { globalThis.fetch = origFetch; clearInterval(drive.timer); });

  drive.add({ video, durationMs: 60000, wasLive: true, title: '401 stream' });
  await new Promise((r) => setTimeout(r, 150));

  const item = drive.items.find((i) => i.kind === 'video');
  assert.equal(item.status, 'waiting', 'in-flight 401 must requeue to waiting');
  assert.equal(attempts, 1, 'must not infinitely retry 401 before re-login');

  allow = true;
  mockGoogle.emit('login');
  await new Promise((r) => setTimeout(r, 150));

  assert.equal(item.status, 'done', 're-login must resume item after 401');
  assert.equal(item.driveId, 'drive-401-ok');
});

test('Fix Round 2: never-configured Google user is not queued and gets no re-login toast', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-unconf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.ALLMIND_DATA = dir;
  const { DriveUploader } = await import('../../src/drive.js');
  const video = path.join(dir, 'unconfigured.mp4');
  fs.writeFileSync(video, 'video fixture');

  const toasts = [];
  const mockGoogle = Object.assign(new EventEmitter(), {
    cfg: {},
    auth: null,
    configured: () => false,
    has: () => false,
    driveFull: () => false,
  });

  const drive = new DriveUploader(mockGoogle, { drive: { enabled: true, minRecordingSeconds: 0 } }, { busy: () => false });
  drive.on('toast', (msg) => toasts.push(msg));
  t.after(() => clearInterval(drive.timer));

  drive.add({ video, durationMs: 60000, wasLive: true, title: 'unconfigured stream' });
  assert.equal(drive.items.length, 0, 'never-configured user must not have recording queued');
  assert.equal(toasts.length, 0, 'never-configured user must not receive re-login toast');
});

test('Fix Round 2: deliberate logout does not queue new recordings or emit re-login toast', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-logout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.ALLMIND_DATA = dir;
  const { DriveUploader } = await import('../../src/drive.js');
  const video = path.join(dir, 'after-logout.mp4');
  fs.writeFileSync(video, 'video fixture');

  const toasts = [];
  const mockGoogle = Object.assign(new EventEmitter(), {
    cfg: { clientId: 'cid', clientSecret: 'csec' },
    auth: null, // logout() sets auth = null; expired/revoked keeps auth object
    configured: () => true,
    has: () => false,
    driveFull: () => false,
  });

  const drive = new DriveUploader(mockGoogle, { drive: { enabled: true, minRecordingSeconds: 0 } }, { busy: () => false });
  drive.on('toast', (msg) => toasts.push(msg));
  t.after(() => clearInterval(drive.timer));

  drive.add({ video, durationMs: 60000, wasLive: true, title: 'after logout stream' });
  assert.equal(drive.items.length, 0, 'deliberate logout must not queue recording');
  assert.equal(toasts.length, 0, 'deliberate logout must not emit re-login toast');
});

test('Fix Round 2: needsAuth and its error are cleared and persisted on login even when disabled, and on startup when logged in', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-needsauth-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.ALLMIND_DATA = dir;
  const { saveState } = await import('../../src/config.js');
  const { DriveUploader } = await import('../../src/drive.js');

  // Seed persisted state with needsAuth: true
  const seeded = [{
    id: 'na-1',
    kind: 'video',
    local: path.join(dir, 'na.mp4'),
    base: 'na',
    name: 'na.mp4',
    size: 10,
    mime: 'video/mp4',
    status: 'waiting',
    needsAuth: true,
    error: 'Google 드라이브에 다시 로그인하면 올려요: HTTP 401',
    at: Date.now(),
  }];
  saveState('uploads', { folderId: 'folder-1', items: seeded });
  await new Promise((r) => setTimeout(r, 300)); // flush debounced saveState

  // 1) Re-login while drive upload is disabled must still clear needsAuth + error and persist
  let loggedIn = false;
  const mockGoogle = Object.assign(new EventEmitter(), {
    cfg: { clientId: 'cid', clientSecret: 'csec' },
    configured: () => true,
    has: (g) => g === 'drive' && loggedIn,
    driveFull: () => true,
  });
  const d1 = new DriveUploader(mockGoogle, { drive: { enabled: false, minRecordingSeconds: 0 } }, { busy: () => true });
  t.after(() => clearInterval(d1.timer));
  assert.equal(d1.items[0].needsAuth, true);

  loggedIn = true;
  mockGoogle.emit('login');
  assert.equal(d1.items[0].needsAuth, false, 'needsAuth must clear on login even when Drive upload is disabled');
  assert.equal(d1.items[0].error, null, 'needsAuth error must clear on login');

  // 2) Startup with persisted needsAuth: true while already logged in must clear it and persist
  saveState('uploads', { folderId: 'folder-1', items: seeded });
  await new Promise((r) => setTimeout(r, 300));
  const d2 = new DriveUploader(mockGoogle, { drive: { enabled: false, minRecordingSeconds: 0 } }, { busy: () => true });
  t.after(() => clearInterval(d2.timer));
  assert.equal(d2.items[0].needsAuth, false, 'needsAuth must clear on startup when already logged in');
  assert.equal(d2.items[0].error, null, 'needsAuth error must clear on startup when already logged in');
});

test('M1b Finding 1: _put retries _resumeOffset on transient failure instead of resending original chunk at old offset', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-put-probe-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.ALLMIND_DATA = dir;
  const { DriveUploader } = await import('../../src/drive.js');

  const drive = new DriveUploader({ has: () => true }, { drive: { minRecordingSeconds: 0 } }, { busy: () => false, retryBaseMs: 5, retryMaxMs: 20 });
  t.after(() => clearInterval(drive.timer));

  const chunk = Buffer.from('0123456789');
  const item = { id: 'p-1', kind: 'video', name: 'probe.mp4', size: 100, offset: 0, session: 'http://127.0.0.1:1/session' };

  let putCalls = 0;
  let probeCalls = 0;
  drive._resumeOffset = async () => {
    probeCalls++;
    if (probeCalls === 1) {
      const err = new TypeError('fetch failed');
      err.cause = Object.assign(new Error('socket reset'), { code: 'ECONNRESET' });
      throw err;
    }
    return 5;
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    putCalls++;
    const err = new TypeError('fetch failed');
    err.cause = Object.assign(new Error('connection reset mid-upload'), { code: 'ECONNRESET' });
    throw err;
  };
  t.after(() => { globalThis.fetch = origFetch; });

  const res = await drive._put(item, chunk);
  assert.equal(putCalls, 1, 'must NOT blindly resend original chunk at old offset after transient _resumeOffset error');
  assert.equal(probeCalls, 2, 'must retry _resumeOffset until Drive reports accepted offset');
  assert.equal(res.status, 308);
  assert.equal(res.headers.get('range'), 'bytes=0-4');
});

test('M1b Finding 2: persistence preserves all non-terminal items past 50 queued pairs while capping done history', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-drive-cap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  process.env.ALLMIND_DATA = dir;
  const { DriveUploader } = await import('../../src/drive.js');
  const makeDrive = () => new DriveUploader({ has: () => true }, { drive: { minRecordingSeconds: 0 } }, { busy: () => true });
  const drive = makeDrive();
  t.after(() => clearInterval(drive.timer));
  drive.items = []; // isolate from cached state left by earlier tests in this process

  // Add 120 completed history items first
  for (let i = 0; i < 120; i++) {
    drive.items.push({ id: `d-${i}`, kind: 'video', local: path.join(dir, `d-${i}.mp4`), base: `d-${i}`, name: `d-${i}.mp4`, size: 1, mime: 'video/mp4', status: 'done', at: i });
  }
  // Add 55 waiting video+markers pairs (110 non-terminal items)
  for (let i = 0; i < 55; i++) {
    const vid = `w-${i}`;
    drive.items.push({ id: vid, kind: 'video', local: path.join(dir, `${vid}.mp4`), base: vid, name: `${vid}.mp4`, size: 10, mime: 'video/mp4', status: 'waiting', at: 1000 + i });
    drive.items.push({ id: `${vid}m`, kind: 'markers', local: path.join(dir, `${vid}.markers.json`), base: vid, name: `${vid}.markers.json`, videoName: `${vid}.mp4`, status: 'waiting', at: 1000 + i, after: vid });
  }
  drive._save();
  await new Promise((r) => setTimeout(r, 300)); // flush debounced saveState

  const restarted = makeDrive();
  t.after(() => clearInterval(restarted.timer));
  const waiting = restarted.items.filter((i) => i.status === 'waiting');
  const done = restarted.items.filter((i) => i.status === 'done');
  assert.equal(waiting.length, 110, 'all 55 waiting video+markers pairs (110 items) must survive restart');
  assert.ok(restarted.items.some((i) => i.id === 'w-0'), 'oldest waiting video w-0 must not be dropped');
  assert.ok(restarted.items.some((i) => i.id === 'w-0m'), 'oldest waiting marker w-0m must not be dropped');
  assert.equal(done.length, 100, 'completed history should be capped at 100');
  assert.equal(done[0].id, 'd-20', 'most recent 100 completed items should be kept');
});

