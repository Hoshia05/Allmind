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
      queueMicrotask(() => {
        obs.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' });
        obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: obs.recordPath });
      });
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

test('happy path: extracts audio with unique owned name, cleans only its own prior file, never touches OBS or unrelated files, reports peak', async () => {
  const dir = makeTempDir();
  try {
    const scDir = path.join(dir, 'sound-check');
    fs.mkdirSync(scDir, { recursive: true });
    const unrelatedM4a = path.join(scDir, 'obs-recording.m4a');
    const unrelatedPart = path.join(scDir, 'other.part');
    fs.writeFileSync(unrelatedM4a, 'keep-me-m4a');
    fs.writeFileSync(unrelatedPart, 'keep-me-part');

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
    const firstAudio = sc.audioPath();
    assert.equal(st.audioReady, true);
    assert.equal(st.obsFileName, 'obs-2026-12-26.mkv');
    assert.equal(st.levelStatus, 'ok');
    assert.ok(st.peakDb > -12 && st.peakDb < -9, `expected peakDb ~ -10.5, got ${st.peakDb}`);
    assert.equal(fs.existsSync(obsFile), true, 'OBS file must never be deleted');
    assert.equal(fs.readFileSync(obsFile, 'utf8'), 'obs-bytes');
    assert.equal(fs.existsSync(unrelatedM4a), true, 'unrelated .m4a must never be deleted');
    assert.equal(fs.existsSync(unrelatedPart), true, 'unrelated .part must never be deleted');
    assert.ok(firstAudio && path.basename(firstAudio).startsWith('allmind-sound-check-') && firstAudio.endsWith('.m4a'));
    assert.equal(extractArgs.src, obsFile);

    // Second run replaces and removes only the first Allmind-owned audio file
    await sc.start();
    await waitFor(() => sc.status().phase === 'done');
    const secondAudio = sc.audioPath();
    assert.ok(secondAudio && secondAudio !== firstAudio);
    assert.equal(fs.existsSync(firstAudio), false, 'previous Allmind-owned audio file should be cleaned up');
    assert.equal(fs.existsSync(secondAudio), true);
    assert.equal(fs.existsSync(unrelatedM4a), true, 'unrelated .m4a must remain untouched');
    assert.equal(fs.existsSync(unrelatedPart), true, 'unrelated .part must remain untouched');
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
    assert.equal(sc1.status().message, '소리가 거의 들어오지 않았어요 — 마이크가 꺼져 있는지 또는 입력 장치가 올바른지 확인해 주세요');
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
  let sc = new SoundCheck({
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

    // Generate 26 bytes via real sound check so manifest tracks provenance across restart
    const obsFile = path.join(dir, 'range.mkv');
    fs.writeFileSync(obsFile, 'v');
    obs.recordPath = obsFile;
    sc.dispose();
    sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 60,
      extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'),
    });
    await sc.start();
    await waitFor(() => sc.status().phase === 'done');

    // Recreate instance to verify manifest-backed reload without filename pattern scanning
    sc.dispose();
    sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
    });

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

test('regression: stream-start event during pre-flight status queries refuses StartRecord', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    let resolveStatus;
    obs.onCall = (type) => {
      if (type === 'GetStreamStatus') {
        return new Promise((r) => { resolveStatus = r; });
      }
      if (type === 'GetRecordStatus') {
        return Promise.resolve({ outputActive: false, outputPaused: false, outputDuration: 0 });
      }
    };
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 60,
    });

    const startPromise = sc.start();
    await waitFor(() => typeof resolveStatus === 'function');
    // Stream starts while GetStreamStatus is still in flight (stale inactive response arrives afterwards)
    obs.emit('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
    resolveStatus({ outputActive: false, outputDuration: 0 });

    await assert.rejects(() => startPromise, /방송|중단/);
    assert.equal(sc.status().phase, 'aborted');
    assert.equal(obs.calls.filter((c) => c.type === 'StartRecord').length, 0);
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regression: record-state event during pre-flight status queries refuses StartRecord', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    let resolveStatus;
    obs.onCall = (type) => {
      if (type === 'GetRecordStatus') {
        return new Promise((r) => { resolveStatus = r; });
      }
      if (type === 'GetStreamStatus') {
        return Promise.resolve({ outputActive: false, outputDuration: 0 });
      }
    };
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 60,
    });

    const startPromise = sc.start();
    await waitFor(() => typeof resolveStatus === 'function');
    obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
    resolveStatus({ outputActive: false, outputPaused: false, outputDuration: 0 });

    await assert.rejects(() => startPromise, /녹화|중단/);
    assert.equal(sc.status().phase, 'aborted');
    assert.equal(obs.calls.filter((c) => c.type === 'StartRecord').length, 0);
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regression: missing or malformed status responses fail closed and refuse StartRecord', async () => {
  const dir = makeTempDir();
  try {
    const badCases = [
      [{}, { outputActive: false }],
      [{ outputActive: false }, {}],
      [null, { outputActive: false }],
      [{ outputActive: 'false' }, { outputActive: false }],
      [{ outputActive: false }, { outputActive: 0 }],
    ];
    for (const [streamResp, recResp] of badCases) {
      const obs = makeFakeObs();
      obs.onCall = (type) => {
        if (type === 'GetStreamStatus') return streamResp;
        if (type === 'GetRecordStatus') return recResp;
      };
      const sc = new SoundCheck({
        obs,
        studio: { mic: { name: 'Mic', ok: true } },
        bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
        dataDir: dir,
        durationMs: 60,
      });
      await assert.rejects(() => sc.start(), /OBS 상태/);
      assert.equal(sc.status().phase, 'error');
      assert.equal(obs.calls.filter((c) => c.type === 'StartRecord').length, 0);
      sc.dispose();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regression: external STARTED before StartRecord rejects never claims ownership or calls StopRecord', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    let rejectStartRecord;
    obs.onCall = (type) => {
      if (type === 'StartRecord') {
        return new Promise((_res, rej) => { rejectStartRecord = rej; });
      }
    };
    let promoted = 0;
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 60,
      onPromote: () => { promoted++; },
    });

    const startPromise = sc.start();
    await waitFor(() => typeof rejectStartRecord === 'function');

    // Another actor starts recording while our StartRecord is still in flight
    obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: path.join(dir, 'other.mkv') });
    assert.equal(sc.owns, false, 'must not claim ownership before StartRecord resolves');
    assert.equal(sc.status().phase, 'starting', 'must not start countdown before StartRecord resolves');

    rejectStartRecord(new Error('Output already active'));
    await assert.rejects(() => startPromise, /녹화를 시작하지 못했어요/);
    assert.equal(sc.owns, false);
    assert.equal(sc.suppressesObsRecord(), false);
    assert.equal(sc.status().phase, 'error');
    assert.equal(promoted, 1, 'suppressed external STARTED must be promoted when StartRecord rejects');

    await new Promise((r) => setTimeout(r, 120));
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0, 'must never stop another actor recording');
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regression: StreamStateChanged while StartRecord is in flight aborts and never stops recording', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    let resolveStartRecord;
    obs.onCall = (type) => {
      if (type === 'StartRecord') {
        return new Promise((res) => { resolveStartRecord = res; });
      }
    };
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 60,
    });

    const startPromise = sc.start();
    await waitFor(() => typeof resolveStartRecord === 'function');
    obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: path.join(dir, 'race.mkv') });
    obs.emit('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
    resolveStartRecord({});

    await assert.rejects(() => startPromise, /방송|중단/);
    assert.equal(sc.suppressesObsRecord(), false);
    assert.equal(sc.status().phase, 'aborted');

    await new Promise((r) => setTimeout(r, 120));
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regression: synchronous STARTED emitted inside StartRecord still completes once StartRecord resolves', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    const obsFile = path.join(dir, 'sync.mkv');
    fs.writeFileSync(obsFile, 'v');
    obs.recordPath = obsFile;
    obs.onCall = (type) => {
      if (type === 'StartRecord') {
        obs.recordActive = true;
        obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: obsFile });
        return {};
      }
    };
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 60,
      extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'm4a'),
    });

    await sc.start();
    await waitFor(() => sc.status().phase === 'done');
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 1);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regression (R-H-r2 #1): stream STOPPING/STOPPED during pre-flight aborts and refuses StartRecord', async () => {
  for (const state of ['OBS_WEBSOCKET_OUTPUT_STOPPING', 'OBS_WEBSOCKET_OUTPUT_STOPPED']) {
    const dir = makeTempDir();
    try {
      const obs = makeFakeObs();
      let resolveStatus;
      obs.onCall = (type) => {
        if (type === 'GetStreamStatus') {
          return new Promise((r) => { resolveStatus = r; });
        }
        if (type === 'GetRecordStatus') {
          return Promise.resolve({ outputActive: false, outputPaused: false, outputDuration: 0 });
        }
      };
      const sc = new SoundCheck({
        obs,
        studio: { mic: { name: 'Mic', ok: true } },
        bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
        dataDir: dir,
        durationMs: 60,
      });

      const genBefore = sc._eventGen;
      const startPromise = sc.start();
      await waitFor(() => typeof resolveStatus === 'function');
      obs.emit('StreamStateChanged', { outputActive: false, outputState: state });
      assert.ok(sc._eventGen > genBefore, `expected _eventGen bump on ${state}`);
      resolveStatus({ outputActive: false, outputDuration: 0 });

      await assert.rejects(() => startPromise, /방송|중단/);
      assert.equal(sc.status().phase, 'aborted');
      assert.equal(obs.calls.filter((c) => c.type === 'StartRecord').length, 0);
      assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0);
      sc.dispose();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('regression (R-H-r2 #2): untracked allmind-sound-check-*.m4a is never discovered, served, or deleted', async () => {
  const dir = makeTempDir();
  try {
    const scDir = path.join(dir, 'sound-check');
    fs.mkdirSync(scDir, { recursive: true });
    const untracked = path.join(scDir, 'allmind-sound-check-foreign-1234.m4a');
    fs.writeFileSync(untracked, 'foreign-audio-data');

    const obs = makeFakeObs();
    const obsFile = path.join(dir, 'prov.mkv');
    fs.writeFileSync(obsFile, 'v');
    obs.recordPath = obsFile;

    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 60,
      extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'owned-1'),
    });

    assert.equal(sc.audioPath(), null, 'untracked file must not be discovered on startup');
    assert.equal(sc.status().audioReady, false);

    // Run two real sound checks: second replaces first, untracked file stays untouched
    await sc.start();
    await waitFor(() => sc.status().phase === 'done');
    const firstOwned = sc.audioPath();
    assert.ok(firstOwned && firstOwned !== untracked);
    assert.equal(fs.existsSync(untracked), true, 'untracked file must never be deleted on first run');

    await sc.start();
    await waitFor(() => sc.status().phase === 'done');
    const secondOwned = sc.audioPath();
    assert.ok(secondOwned && secondOwned !== firstOwned && secondOwned !== untracked);
    assert.equal(fs.existsSync(firstOwned), false, 'tracked prior file should be cleaned up');
    assert.equal(fs.existsSync(untracked), true, 'untracked file must never be deleted on subsequent run');
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regression (R-H-r2 #3): late StartRecord resolve/reject from aborted attempt cannot corrupt retry state', async () => {
  for (const settleLate of ['resolve', 'reject']) {
    const dir = makeTempDir();
    try {
      const obs = makeFakeObs();
      const attemptResolvers = [];
      let callCount = 0;
      obs.onCall = (type) => {
        if (type === 'StartRecord') {
          callCount += 1;
          return new Promise((res, rej) => {
            attemptResolvers.push({ res, rej, n: callCount });
          });
        }
      };

      const sc = new SoundCheck({
        obs,
        studio: { mic: { name: 'Mic', ok: true } },
        bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
        dataDir: dir,
        durationMs: 120,
        extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'm4a'),
      });

      // Attempt 1 enters StartRecord and gets aborted while StartRecord is still in flight
      const attempt1 = sc.start();
      await waitFor(() => attemptResolvers.length === 1);
      obs.emit('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
      assert.equal(sc.status().phase, 'aborted');

      // Attempt 2 starts and receives its own buffered STARTED event while StartRecord #2 is in flight
      const attempt2File = path.join(dir, 'attempt2.mkv');
      fs.writeFileSync(attempt2File, 'v2');
      const attempt2 = sc.start();
      await waitFor(() => attemptResolvers.length === 2);
      obs.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' });
      obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: attempt2File });

      // Attempt 1's stale StartRecord settles now
      if (settleLate === 'resolve') {
        attemptResolvers[0].res({});
      } else {
        attemptResolvers[0].rej(new Error('stale failure'));
      }
      await assert.rejects(() => attempt1, /중단/);

      // Attempt 2 MUST remain intact: still starting, owns=false, pending STARTED NOT consumed
      assert.equal(sc.status().phase, 'starting', `late ${settleLate} must not alter retry phase`);
      assert.equal(sc.owns, false, `late ${settleLate} must not claim ownership for retry`);
      assert.equal(sc._pendingStartedEvent?.outputPath, attempt2File, `late ${settleLate} must not consume retry pending STARTED`);

      // Now Attempt 2's StartRecord resolves and takes ownership cleanly
      obs.recordPath = attempt2File;
      attemptResolvers[1].res({});
      await attempt2;
      assert.equal(sc.owns, true);
      assert.equal(sc.status().phase, 'recording');
      assert.equal(sc.obsFilePath, attempt2File);

      // Finish Attempt 2 cleanly via its own duration timer -> StopRecord -> extracting -> done
      await waitFor(() => sc.status().phase === 'done');
      assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 1);
      sc.dispose();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('regression (R-H-r2 #4): normal OBS STARTING -> STARTED during StartRecord succeeds; duplicate/invalid STARTING aborts', async () => {
  // Case A: STARTING and STARTED both arrive while StartRecord is still in flight
  {
    const dir = makeTempDir();
    try {
      const obs = makeFakeObs();
      const obsFile = path.join(dir, 'starting-started.mkv');
      fs.writeFileSync(obsFile, 'v');
      let resolveStartRecord;
      obs.onCall = (type) => {
        if (type === 'StartRecord') {
          return new Promise((res) => { resolveStartRecord = res; });
        }
      };
      const sc = new SoundCheck({
        obs,
        studio: { mic: { name: 'Mic', ok: true } },
        bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
        dataDir: dir,
        durationMs: 60,
        extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'm4a'),
      });

      const startPromise = sc.start();
      await waitFor(() => typeof resolveStartRecord === 'function');
      obs.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' });
      assert.equal(sc.status().phase, 'starting', 'normal STARTING must not abort');
      assert.equal(sc.owns, false, 'STARTING must not claim ownership yet');
      obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: obsFile });
      assert.equal(sc.status().phase, 'starting', 'STARTED must still wait for StartRecord to resolve');
      assert.equal(sc.owns, false);

      resolveStartRecord({});
      await startPromise;
      await waitFor(() => sc.status().phase === 'done');
      assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 1);
      sc.dispose();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // Case B: Duplicate STARTING while StartRecord is in flight aborts as external change
  {
    const dir = makeTempDir();
    try {
      const obs = makeFakeObs();
      let resolveStartRecord;
      obs.onCall = (type) => {
        if (type === 'StartRecord') {
          return new Promise((res) => { resolveStartRecord = res; });
        }
      };
      const sc = new SoundCheck({
        obs,
        studio: { mic: { name: 'Mic', ok: true } },
        bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
        dataDir: dir,
        durationMs: 60,
      });

      const startPromise = sc.start();
      await waitFor(() => typeof resolveStartRecord === 'function');
      obs.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' });
      assert.equal(sc.status().phase, 'starting');
      obs.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' });
      assert.equal(sc.status().phase, 'aborted');
      resolveStartRecord({});
      await assert.rejects(() => startPromise, /중단/);
      assert.equal(sc.owns, false);
      assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0);
      sc.dispose();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('regression (R-H-r3 #1): buffered STARTED is promoted when StartRecord times out', async () => {
  const dir = makeTempDir();
  const realSetTimeout = globalThis.setTimeout;
  const startTimeouts = [];
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === 10_000) {
      startTimeouts.push(fn);
      return realSetTimeout(() => {}, 60_000);
    }
    return realSetTimeout(fn, ms, ...args);
  };
  try {
    const obs = makeFakeObs();
    const obsFile = path.join(dir, 'timeout-started.mkv');
    fs.writeFileSync(obsFile, 'v');
    let resolveStartRecord;
    obs.onCall = (type) => {
      if (type === 'StartRecord') {
        return new Promise((res) => { resolveStartRecord = res; });
      }
    };
    let promotions = 0;
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 60,
      onPromote: () => { promotions += 1; },
    });

    const startPromise = sc.start();
    await waitFor(() => typeof resolveStartRecord === 'function' && startTimeouts.length === 1);
    obs.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' });
    obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: obsFile });
    assert.equal(sc.status().phase, 'starting');
    assert.equal(sc.owns, false);
    assert.equal(promotions, 0);

    // Fire the StartRecord timeout while STARTED is buffered
    startTimeouts[0]();

    assert.equal(sc.status().phase, 'error');
    assert.equal(sc.owns, false);
    assert.equal(sc._pendingStartedEvent, null);
    assert.equal(promotions, 1, 'buffered STARTED must be promoted when StartRecord times out');

    resolveStartRecord({});
    await assert.rejects(() => startPromise, /중단/);
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0);
    sc.dispose();
  } finally {
    globalThis.setTimeout = realSetTimeout;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('regression (R-H-r3 #2): stale start timeout callback from aborted attempt does not affect retry', async () => {
  const dir = makeTempDir();
  const realSetTimeout = globalThis.setTimeout;
  const startTimeouts = [];
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms === 10_000) {
      startTimeouts.push(fn);
      return realSetTimeout(() => {}, 60_000);
    }
    return realSetTimeout(fn, ms, ...args);
  };
  try {
    const obs = makeFakeObs();
    const attemptResolvers = [];
    obs.onCall = (type) => {
      if (type === 'StartRecord') {
        return new Promise((res, rej) => { attemptResolvers.push({ res, rej }); });
      }
    };
    let promotions = 0;
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 120,
      extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'm4a'),
      onPromote: () => { promotions += 1; },
    });

    // Attempt 1 enters StartRecord and is aborted while in flight
    const attempt1 = sc.start();
    await waitFor(() => attemptResolvers.length === 1 && startTimeouts.length === 1);
    obs.emit('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
    assert.equal(sc.status().phase, 'aborted');

    // Attempt 2 starts and buffers its own STARTED event
    const attempt2File = path.join(dir, 'retry-after-stale-timeout.mkv');
    fs.writeFileSync(attempt2File, 'v2');
    const attempt2 = sc.start();
    await waitFor(() => attemptResolvers.length === 2 && startTimeouts.length === 2);
    obs.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' });
    obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: attempt2File });

    // Fire attempt 1's stale timeout callback during attempt 2
    startTimeouts[0]();

    assert.equal(sc.status().phase, 'starting', 'stale timeout must not change retry phase');
    assert.equal(sc.owns, false, 'stale timeout must not claim ownership');
    assert.equal(sc._pendingStartedEvent?.outputPath, attempt2File, 'stale timeout must not clear retry pending STARTED');
    assert.equal(promotions, 0, 'stale timeout must not promote retry recording');

    // Resolve attempt 1 and attempt 2 cleanly
    attemptResolvers[0].res({});
    await assert.rejects(() => attempt1, /중단/);
    obs.recordPath = attempt2File;
    attemptResolvers[1].res({});
    await attempt2;
    assert.equal(sc.owns, true);
    assert.equal(sc.status().phase, 'recording');
    assert.equal(sc.obsFilePath, attempt2File);

    await waitFor(() => sc.status().phase === 'done');
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 1);
    assert.equal(promotions, 0);
    sc.dispose();
  } finally {
    globalThis.setTimeout = realSetTimeout;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('trip-release #4: RecordFileChanged after STARTED and before StartRecord answer aborts and promotes', async () => {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    let resolveStartRecord;
    obs.onCall = (type) => {
      if (type === 'StartRecord') {
        return new Promise((res) => { resolveStartRecord = res; });
      }
    };
    let promotions = 0;
    const sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 80,
      extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'm4a'),
      onPromote: () => { promotions += 1; },
    });

    const part1 = path.join(dir, 'part1.mkv');
    fs.writeFileSync(part1, 'v1');

    const startPromise = sc.start();
    await waitFor(() => !!resolveStartRecord);

    obs.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTING' });
    obs.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED', outputPath: part1 });
    obs.emit('RecordFileChanged', { newOutputPath: path.join(dir, 'part2.mkv') });

    assert.equal(sc.status().phase, 'aborted', 'RecordFileChanged after STARTED must abort sound check');
    assert.equal(sc.owns, false, 'sound check must not own a split recording');
    assert.equal(promotions, 1, 'onPromote must be called so the recording becomes normal');

    resolveStartRecord({});
    await assert.rejects(() => startPromise, /중단/);

    // Wait past durationMs to ensure nothing stops the recording
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 0, 'StopRecord must never be sent after split during start');
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// The recording the sound check started keeps running: it has to become a normal one (markers, Drive).
async function stopFailureCase({ onStop, stopTimeoutMs, recordingAfter = true }) {
  const dir = makeTempDir();
  try {
    const obs = makeFakeObs();
    const obsFile = path.join(dir, 'kept.mkv');
    fs.writeFileSync(obsFile, 'v');
    obs.recordPath = obsFile;
    obs.onCall = (type) => (type === 'StopRecord' ? onStop(obs) : undefined);
    const finished = [];
    let promotions = 0;
    let sc;
    const markers = new Markers(obs, { fallbackDir: path.join(dir, 'markers'), suppress: () => sc.suppressesObsRecord() });
    markers.on('finished', (rec) => finished.push(rec));
    sc = new SoundCheck({
      obs,
      studio: { mic: { name: 'Mic', ok: true } },
      bgmLoops: { ffmpeg: async () => 'ff', status: () => ({ ffmpeg: { state: 'ok' } }) },
      dataDir: dir,
      durationMs: 60,
      stopTimeoutMs,
      extractAudio: async (_ff, _src, dst) => fs.writeFileSync(dst, 'm'),
      onPromote: () => { promotions += 1; markers.adoptActive(); },
    });
    await sc.start();
    await waitFor(() => sc.status().phase === 'error');
    assert.equal(sc.suppressesObsRecord(), false);
    if (recordingAfter) {
      await waitFor(() => markers.status().recording === true);
      assert.equal(promotions, 1);
      assert.match(sc.status().message, /일반 녹화로 이어집니다/);
      obs.emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED', outputPath: obsFile });
      await waitFor(() => finished.length === 1);
      assert.equal(finished[0].video, obsFile);
    } else {
      await new Promise((r) => setTimeout(r, 60));
      assert.equal(promotions, 0, 'nothing is recording, so there is nothing to hand over');
      assert.equal(markers.status().recording, false);
    }
    assert.equal(obs.calls.filter((c) => c.type === 'StopRecord').length, 1);
    sc.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
test('trip-release #6: StopRecord fails while OBS keeps recording -> the recording becomes a normal one', () =>
  stopFailureCase({ onStop: () => { throw new Error('refused'); } }));
test('trip-release #6: StopRecord is accepted but OBS never stops -> the recording becomes a normal one', () =>
  stopFailureCase({ onStop: () => ({}), stopTimeoutMs: 80 }));
test('trip-release #6: StopRecord fails because nothing is recording -> no hand-over', () =>
  stopFailureCase({ onStop: (obs) => { obs.recordActive = false; throw new Error('not active'); }, recordingAfter: false }));
