// Unit & integration tests for Job H: Sound check (소리 확인).
// Runs in-process with node:test (no port 8080, no real OBS or network).
//   node --test tools/dev/test-sound-check.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { SoundCheck } = await import('../../src/soundcheck.js');
const { Markers } = await import('../../src/markers.js');

function makeTempDir(prefix = 'allmind-sc-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeObs({ connected = true, streaming = false, recording = false } = {}) {
  const obs = new EventEmitter();
  obs.connected = connected;
  obs.calls = [];
  obs.streamActive = streaming;
  obs.recordActive = recording;
  obs.recordPath = '';
  obs.onCall = null;
  obs.call = async (type, data = {}) => {
    obs.calls.push({ type, data });
    if (obs.onCall) {
      const r = await obs.onCall(type, data);
      if (r !== undefined) return r;
    }
    if (!obs.connected) throw new Error('Not connected to OBS');
    if (type === 'GetStreamStatus') return { outputActive: obs.streamActive, outputDuration: 0 };
    if (type === 'GetRecordStatus') return { outputActive: obs.recordActive, outputPaused: false, outputDuration: obs.recordActive ? 1000 : 0 };
    if (type === 'GetRecordDirectory') return { recordDirectory: obs.recordPath ? path.dirname(obs.recordPath) : os.tmpdir() };
    if (type === 'StartRecord') {
      obs.recordActive = true;
      queueMicrotask(() => obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: obs.recordPath }));
      return {};
    }
    if (type === 'StopRecord') {
      obs.recordActive = false;
      const p = obs.recordPath;
      queueMicrotask(() => obs.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED', outputPath: p }));
      return { outputPath: p };
    }
    return {};
  };
  return obs;
}

const waitFor = (fn, ms = 2000) => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const tick = () => {
    if (fn()) return resolve();
    if (Date.now() - t0 > ms) return reject(new Error('timed out waiting for condition'));
    setTimeout(tick, 10);
  };
  tick();
});

test('refuses when OBS is disconnected', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs({ connected: false });
    const sc = new SoundCheck({ obs, studio: { mic: { name: 'Mic', ok: true } }, bgmLoops: { ffmpeg: async () => '/bin/ffmpeg', status: () => ({ ffmpeg: { state: 'ok' } }) }, dataDir: dir, durationMs: 60 });
    assert.equal(sc.status().canStart, false);
    assert.match(sc.status().reason, /OBS/);
    await assert.rejects(() => sc.start(), /OBS/);
    assert.equal(obs.calls.filter((c) => c.type === 'StartRecord').length, 0);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses when live (streaming)', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs({ streaming: true });
    const sc = new SoundCheck({ obs, studio: { mic: { name: 'Mic', ok: true } }, bgmLoops: { ffmpeg: async () => '/bin/ffmpeg', status: () => ({ ffmpeg: { state: 'ok' } }) }, dataDir: dir, durationMs: 60, isStreaming: () => true });
    assert.equal(sc.status().canStart, false);
    assert.match(sc.status().reason, /방송/);
    await assert.rejects(() => sc.start(), /방송/);
    assert.equal(obs.calls.filter((c) => c.type === 'StartRecord').length, 0);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses when already recording (local flag or live OBS status)', async () => {
  const dir = makeTempDir();
  try {
    const obs1 = makeFakeObs({ recording: true });
    const sc1 = new SoundCheck({ obs: obs1, studio: { mic: { name: 'Mic', ok: true } }, bgmLoops: { ffmpeg: async () => '/bin/ffmpeg', status: () => ({ ffmpeg: { state: 'ok' } }) }, dataDir: dir, durationMs: 60, isRecording: () => true });
    assert.equal(sc1.status().canStart, false);
    assert.match(sc1.status().reason, /녹화/);
    await assert.rejects(() => sc1.start(), /녹화/);
    assert.equal(obs1.calls.filter((c) => c.type === 'StartRecord').length, 0);
    sc1.dispose();

    // Even if local flags say idle, live OBS check refuses
    const obs2 = makeFakeObs({ recording: true });
    const sc2 = new SoundCheck({ obs: obs2, studio: { mic: { name: 'Mic', ok: true } }, bgmLoops: { ffmpeg: async () => '/bin/ffmpeg', status: () => ({ ffmpeg: { state: 'ok' } }) }, dataDir: dir, durationMs: 60, isStreaming: () => false, isRecording: () => false });
    await assert.rejects(() => sc2.start(), /녹화/);
    assert.equal(obs2.calls.filter((c) => c.type === 'StartRecord').length, 0);
    sc2.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('double tap from two devices is refused synchronously', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    const obsFile = path.join(dir, '2026-12-26 05-00-00.mkv');
    fs.writeFileSync(obsFile, 'fake-video');
    obs.recordPath = obsFile;
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => '/bin/ffmpeg', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 80,
      extractAudio: async (_ff, src, dst) => { fs.writeFileSync(dst, 'm4a-data'); },
    });
    const p1 = sc.start();
    const p2 = sc.start();
    await assert.rejects(() => p2, /이미/);
    await p1;
    await waitFor(() => sc.status().phase === 'done');
    assert.equal(obs.calls.filter((c) => c.type === 'StartRecord').length, 1);
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 1);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('happy path: extracts audio, keeps only newest m4a, never touches OBS file, reports peak', async () => {
  const dir = makeTempDir();
  try {
    const scDir = path.join(dir, 'sound-check');
    fs.mkdirSync(scDir, { recursive: true });
    const oldFile = path.join(scDir, 'old-check.m4a');
    fs.writeFileSync(oldFile, 'old');

    const obs = makeFakeObs();
    const obsFile = path.join(dir, 'obs-2026-12-26.mkv');
    fs.writeFileSync(obsFile, 'obs-bytes');
    obs.recordPath = obsFile;

    let extractArgs = null;
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'VoiceMic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'fake-ffmpeg', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 120,
      extractAudio: async (ff, src, dst) => {
        extractArgs = { ff, src, dst };
        fs.writeFileSync(dst, 'new-m4a-bytes');
      },
    });

    await sc.start();
    await waitFor(() => sc.status().phase === 'recording');
    // Feed a normal level (~-10.5 dB)
    obs.emit('InputVolumeMeters', { inputs: [{ inputName: 'VoiceMic', inputLevelsMul: [[0.1, 0.3], [0.1, 0.25]] }] });
    await waitFor(() => sc.status().phase === 'done');

    const st = sc.status();
    assert.equal(st.audioReady, true);
    assert.equal(st.obsFileName, 'obs-2026-12-26.mkv');
    assert.equal(st.levelStatus, 'ok');
    assert.ok(st.peakDb > -12 && st.peakDb < -9, `expected peakDb ~ -10.5, got ${st.peakDb}`);
    assert.equal(fs.existsSync(obsFile), true, 'OBS file must never be deleted');
    assert.equal(fs.readFileSync(obsFile, 'utf8'), 'obs-bytes');
    assert.equal(fs.existsSync(oldFile), false, 'old extracted m4a should be cleaned up');
    assert.equal(fs.existsSync(path.join(scDir, 'latest.m4a')), true);
    assert.equal(extractArgs.src, obsFile);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no signal and clipping warnings', async () => {
  const dir = makeTempDir();
  try {
    const obsFile = path.join(dir, 'clip.mkv');
    fs.writeFileSync(obsFile, 'v');

    // No signal
    const obs1 = makeFakeObs();
    obs1.recordPath = obsFile;
    const sc1 = new SoundCheck({
      obs: obs1,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 60,
      extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'm'),
    });
    await sc1.start();
    await waitFor(() => sc1.status().phase === 'done');
    assert.equal(sc1.status().levelStatus, 'no-signal');
    assert.match(sc1.status().message, /소리|신호/);
    sc1.dispose();

    // Clipping
    const obs2 = makeFakeObs();
    obs2.recordPath = obsFile;
    const sc2 = new SoundCheck({
      obs: obs2,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 80,
      extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'm'),
    });
    await sc2.start();
    await waitFor(() => sc2.status().phase === 'recording');
    obs2.emit('InputVolumeMeters', { inputs: [{ inputName: 'Mic', inputLevelsMul: [[0.5, 0.98]] }] });
    await waitFor(() => sc2.status().phase === 'done');
    assert.equal(sc2.status().levelStatus, 'clipping');
    assert.match(sc2.status().message, /커서|찢어|클립|낮춰/);
    sc2.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stream starting mid-check aborts check, never stops OBS, and promotes recording to markers/drive', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    const obsFile = path.join(dir, 'live.mkv');
    fs.writeFileSync(obsFile, 'v');
    obs.recordPath = obsFile;

    const driveAdded = [];
    const promoted = [];
    let sc;
    const markers = new Markers(obs, {
      fallbackDir: path.join(dir, 'markers'),
      suppress: () => sc.suppressesObsRecord(),
    });
    markers.on('finished', (rec) => driveAdded.push(rec));

    sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 250,
      extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'm'),
      onPromote: () => { promoted.push(true); markers.adoptActive(); },
    });

    await sc.start();
    await waitFor(() => sc.status().phase === 'recording');
    assert.equal(markers.status().recording, false, 'markers must not track during sound check');

    // Stream starts mid-check!
    obs.streamActive = true;
    markers.setStreaming(true);
    obs.emit('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });

    await waitFor(() => sc.status().phase === 'aborted');
    assert.equal(promoted.length, 1);
    assert.equal(sc.suppressesObsRecord(), false);
    await waitFor(() => markers.status().recording === true);

    // Wait longer than durationMs to confirm StopRecord is never sent
    await new Promise((r) => setTimeout(r, 320));
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0, 'must never call StopRecord after abort');

    // When the real recording later finishes, Drive sees it
    obs.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED', outputPath: obsFile });
    await waitFor(() => driveAdded.length === 1);
    assert.equal(driveAdded[0].video, obsFile);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('external pause mid-check aborts check and never calls StopRecord', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    const obsFile = path.join(dir, 'ext.mkv');
    fs.writeFileSync(obsFile, 'v');
    obs.recordPath = obsFile;

    let promoted = 0;
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 200,
      extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'm'),
      onPromote: () => { promoted++; },
    });

    await sc.start();
    await waitFor(() => sc.status().phase === 'recording');
    obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_PAUSED' });

    await waitFor(() => sc.status().phase === 'aborted');
    assert.equal(promoted, 1);
    await new Promise((r) => setTimeout(r, 260));
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OBS dying mid-check reports error and never calls StopRecord', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 200,
    });
    await sc.start();
    await waitFor(() => sc.status().phase === 'recording');
    obs.connected = false;
    obs.emit('disconnected');

    assert.equal(sc.status().phase, 'error');
    assert.match(sc.status().message, /OBS/);
    await new Promise((r) => setTimeout(r, 260));
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ffmpeg missing flags ffmpegMissing and keeps OBS file', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    const obsFile = path.join(dir, 'noff.mkv');
    fs.writeFileSync(obsFile, 'obs');
    obs.recordPath = obsFile;

    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => null, status: () => ({ ffmpeg: { state: 'missing' } }) },
      dataDir: dir,
      durationMs: 60,
    });
    await sc.start();
    await waitFor(() => sc.status().phase === 'error');
    const st = sc.status();
    assert.equal(st.ffmpegMissing, true);
    assert.equal(st.obsFileName, 'noff.mkv');
    assert.equal(st.audioReady, false);
    assert.equal(fs.existsSync(obsFile), true);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('drive.add and markers never see a normal sound check clip', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    const obsFile = path.join(dir, 'check.mkv');
    fs.writeFileSync(obsFile, 'obs');
    obs.recordPath = obsFile;

    const driveAdded = [];
    const saved = [];
    let sc;
    const markers = new Markers(obs, {
      fallbackDir: path.join(dir, 'markers'),
      suppress: () => sc.suppressesObsRecord(),
    });
    markers.on('finished', (rec) => driveAdded.push(rec));
    markers.on('saved', (s) => saved.push(s));

    sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 80,
      extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'm4a'),
    });

    await sc.start();
    await waitFor(() => sc.status().phase === 'recording');
    markers.addChat({ kind: 'chat', nick: 'viewer', role: 'viewer', text: 'hello' });
    const markRes = await markers.mark('test');
    assert.equal(markRes.ok, false);
    assert.equal(markers.status().recording, false);
    assert.equal(markers.part(), 0);

    await waitFor(() => sc.status().phase === 'done');
    assert.equal(driveAdded.length, 0, 'drive.add must never see the sound check clip');
    assert.equal(saved.length, 0, 'markers must never save a file for the sound check');
    assert.equal(fs.existsSync(path.join(dir, 'markers')), false);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('after a restart, Allmind does not stop a recording it cannot prove it started', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs({ recording: true });
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 60,
      isRecording: () => true,
    });
    assert.equal(sc.suppressesObsRecord(), false);
    assert.equal(sc.status().phase, 'idle');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('audio endpoint supports Range requests for Safari/Chrome and returns 404/416 appropriately', async () => {
  const dir = makeTempDir();
  const scDir = path.join(dir, 'sound-check');
  fs.mkdirSync(scDir, { recursive: true });
  const obs = makeFakeObs();
  const sc = new SoundCheck({
    obs,
    studio: { mic: { name: 'Mic', ok: true } },
    bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
    dataDir: dir,
  });

  const server = http.createServer((req, res) => sc.handleAudioRequest(req, res));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    // 404 when no file
    const r404 = await fetch(base);
    assert.equal(r404.status, 404);

    // Write 26 bytes
    fs.writeFileSync(path.join(scDir, 'latest.m4a'), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');

    // Full 200
    const r200 = await fetch(base);
    assert.equal(r200.status, 200);
    assert.equal(r200.headers.get('content-type'), 'audio/mp4');
    assert.equal(r200.headers.get('accept-ranges'), 'bytes');
    assert.equal(await r200.text(), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ');

    // Partial 206
    const r206 = await fetch(base, { headers: { Range: 'bytes=2-5' } });
    assert.equal(r206.status, 206);
    assert.equal(r206.headers.get('content-range'), 'bytes 2-5/26');
    assert.equal(r206.headers.get('content-length'), '4');
    assert.equal(await r206.text(), 'CDEF');

    // Invalid range 416
    const r416 = await fetch(base, { headers: { Range: 'bytes=100-200' } });
    assert.equal(r416.status, 416);
  } finally {
    server.close();
    sc.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server.js wires sound check behind auth/PIN and excludes /api/v1 recording signal', () => {
  const srv = fs.readFileSync(path.join(ROOT, 'src/server.js'), 'utf8');
  assert.match(srv, /\/api\/sound-check\/start/);
  assert.match(srv, /\/api\/sound-check\/audio/);
  assert.match(srv, /soundCheck\.suppressesObsRecord\(\)/);
  // /api/sound-check/audio must NOT be in PIN_FREE_API or PIN_FREE_PREFIX
  const pinFreeMatch = srv.match(/const PIN_FREE_API = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(pinFreeMatch);
  assert.equal(pinFreeMatch[1].includes('sound-check'), false);
});
