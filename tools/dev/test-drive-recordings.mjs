import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Markers } from '../../src/markers.js';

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
