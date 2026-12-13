// OBS crash recovery (2026-12-13 stream): report outage time, Safe Mode flag, no double launch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.ALLMIND_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-crash-'));
const { StreamReports } = await import('../../src/report.js');
const win = await import('../../src/win.js');
const { onObsReconnect } = await import('../../src/obsreconnect.js');

const OBS_EXE = 'C:/obs/bin/64bit/obs64.exe';

function setup() {
  const obs = Object.assign(new EventEmitter(), {
    call: async (req) => (req === 'GetStats' ? { renderSkippedFrames: 0, renderTotalFrames: 100, outputSkippedFrames: 0, outputTotalFrames: 100 } : { outputSkippedFrames: 0, outputTotalFrames: 100 }),
  });
  const chzzk = Object.assign(new EventEmitter(), { live: null, chatState: 'connected' });
  const youtube = Object.assign(new EventEmitter(), { b: null, status: () => ({ enabled: false, hasKey: false }) });
  const markers = Object.assign(new EventEmitter(), { status: () => ({ count: 0 }) });
  const reports = new StreamReports({ obs, chzzk, youtube, markers, drive: { status: () => ({ items: [] }) }, todo: null });
  return { obs, reports };
}
function quiet(fn) {
  const lines = [];
  const log = console.log;
  console.log = (s) => lines.push(String(s));
  return Promise.resolve(fn(lines)).finally(() => { console.log = log; });
}

test('OBS crash while streaming: the report ends at the disconnect, not at the reconnect', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { obs, reports } = setup();
  await quiet(async (lines) => {
    await reports.start();
    t.mock.timers.tick(60 * 60000);
    const lostAt = Date.now();
    obs.emit('disconnected');
    t.mock.timers.tick(27000); // OBS back, output inactive
    await reports.obsReconnected({ outputActive: false });
    const rep = await reports.finish();
    assert.equal(rep.endedAt, lostAt);
    t.mock.timers.tick(7000); // stream is started again
    await reports.start();
    assert.ok(lines.some((l) => /stream restarted after 34\+ s/.test(l)), lines.join('\n'));
    // the true end is between the disconnect (34 s ago) and the reconnect (7 s ago): a range, not one exact number
    assert.match(reports.cur.problems.at(-1).text, /최소 7초 이상/);
    assert.doesNotMatch(reports.cur.problems.at(-1).text, /~/);
  });
});

test('websocket-only blip while OBS keeps streaming is not an outage', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { obs, reports } = setup();
  await quiet(async () => {
    await reports.start();
    t.mock.timers.tick(10 * 60000);
    obs.emit('disconnected');
    t.mock.timers.tick(5000);
    await reports.obsReconnected({ outputActive: true, outputDuration: 10 * 60000 + 5000 }); // same output kept running
    t.mock.timers.tick(20 * 60000);
    const stopAt = Date.now();
    const rep = await reports.finish();
    assert.equal(rep.endedAt, stopAt);
  });
});

test('normal OBS close: the stop event ends the report; the later disconnect changes nothing', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { obs, reports } = setup();
  await quiet(async () => {
    await reports.start();
    t.mock.timers.tick(10 * 60000);
    const stopAt = Date.now();
    const rep = await reports.finish(); // STOPPED event arrives first
    t.mock.timers.tick(1000);
    obs.emit('disconnected');
    assert.equal(reports.cur, null);
    assert.equal(rep.endedAt, stopAt);
  });
});

test('launchObs passes --disable-shutdown-check on the PowerShell path and the direct fallback', async () => {
  const calls = [];
  await quiet(async () => {
    await win.launchObs(OBS_EXE, {
      isWin: true, isRunning: async () => false,
      powershell: async (script) => { calls.push(['ps', script]); return { stdout: 'ok', stderr: '' }; },
    });
    await win.launchObs(OBS_EXE, {
      isWin: true, isRunning: async () => false,
      powershell: async () => ({ stdout: '', stderr: '' }), // PowerShell unavailable
      spawn: (exe, args) => { calls.push(['spawn', args]); return Object.assign(new EventEmitter(), { unref() {} }, { once(ev, f) { if (ev === 'spawn') setImmediate(f); } }); },
    });
  });
  assert.match(calls[0][1], /--disable-shutdown-check/);
  assert.match(calls[0][1], /--remote-debugging-port=9222/);
  assert.ok(calls[1][1].includes('--disable-shutdown-check'));
});

test('launchObs skips and logs when obs64.exe is already running', async () => {
  let started = 0;
  await quiet(async (lines) => {
    const r = await win.launchObs(OBS_EXE, {
      isWin: true, isRunning: async () => true,
      powershell: async () => { started++; return { stdout: 'ok', stderr: '' }; },
      spawn: () => { started++; throw new Error('should not spawn'); },
    });
    assert.deepEqual(r, { skipped: true });
    assert.ok(lines.some((l) => /already running/.test(l) && /\[obs\]/.test(l)), lines.join('\n'));
  });
  assert.equal(started, 0);
});

test('crash -> reconnect inactive -> restart -> final stop: the report covers the whole stream', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { obs, reports } = setup();
  await quiet(async () => {
    const t0 = Date.now();
    await reports.start();
    t.mock.timers.tick(60 * 60000);
    obs.emit('disconnected');
    t.mock.timers.tick(27000);
    await reports.obsReconnected({ outputActive: false });
    await reports.finish();
    t.mock.timers.tick(7000);
    await reports.start();
    assert.equal(reports.cur.obsLostAt, undefined, 'stale disconnect time must not survive the restart');
    t.mock.timers.tick(30 * 60000);
    const stopAt = Date.now();
    const rep = await reports.finish();
    assert.equal(rep.endedAt, stopAt);
    assert.equal(rep.startedAt, t0);
  });
});

test('repeated disconnects: a later crash updates the timestamp', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { obs, reports } = setup();
  await quiet(async () => {
    await reports.start();
    t.mock.timers.tick(10 * 60000);
    obs.emit('disconnected');
    t.mock.timers.tick(5000);
    await reports.obsReconnected({ outputActive: true, outputDuration: 10 * 60000 + 5000 });
    t.mock.timers.tick(20 * 60000);
    const second = Date.now();
    obs.emit('disconnected');
    assert.equal(reports.cur.obsLostAt, second);
    t.mock.timers.tick(20000);
    await reports.obsReconnected({ outputActive: false });
    const rep = await reports.finish();
    assert.equal(rep.endedAt, second);
  });
});

test('OBS crashed and a new stream is already running at reconnect: outage and restart are recorded', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { obs, reports } = setup();
  await quiet(async (lines) => {
    await reports.start();
    const before = reports.cur.restarts || 0, listBefore = reports.list.length;
    t.mock.timers.tick(60 * 60000);
    const lostAt = Date.now();
    obs.emit('disconnected');
    t.mock.timers.tick(40000);
    // output is only 3 s old, younger than the 40 s gap: not the stream that was running before
    await reports.obsReconnected({ outputActive: true, outputDuration: 3000 });
    assert.ok(lines.some((l) => /stream restarted/.test(l)), lines.join('\n'));
    assert.equal(reports.cur.restarts, before + 1);
    assert.equal(reports.cur.obsLostAt, undefined);
    assert.equal(reports.list.length, listBefore); // the first part was closed, then merged back into one report
    assert.match(reports.cur.problems.at(-1).text, /다시 시작/);
    assert.match(reports.cur.problems.at(-1).text, /최소 .*이상/); // a lower bound, never an exact gap or an upper bound
    assert.ok(lostAt > 0);
  });
});

test('websocket blip, Stan stops the stream during it: the end is reported as a range, not an exact outage', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { obs, reports } = setup();
  await quiet(async () => {
    await reports.start();
    t.mock.timers.tick(10 * 60000);
    const lostAt = Date.now();
    obs.emit('disconnected');
    t.mock.timers.tick(30000);
    const backAt = Date.now();
    await reports.obsReconnected({ outputActive: false }); // stopped while we were not looking
    const rep = await reports.finish();
    assert.equal(rep.endedAt, lostAt);
    assert.deepEqual(rep.endRange, [lostAt, backAt]);
    assert.ok(rep.problems.some((p) => /정확히 알 수 없/.test(p.text)));
  });
});

test('concurrent launch requests start at most one OBS', async () => {
  let running = false;
  let starts = 0;
  const deps = {
    isWin: true,
    isRunning: async () => { await new Promise((r) => setTimeout(r, 5)); return running; },
    powershell: async () => { await new Promise((r) => setTimeout(r, 20)); starts++; running = true; return { stdout: 'ok', stderr: '' }; },
  };
  await quiet(async () => {
    const out = await Promise.all([win.launchObs(OBS_EXE, deps), win.launchObs(OBS_EXE, deps), win.launchObs(OBS_EXE, deps)]);
    assert.equal(out.filter((o) => o.started).length, 1);
    assert.equal(out.filter((o) => o.skipped).length, 2);
  });
  assert.equal(starts, 1);
});

test('fallback launch re-checks for obs64.exe after a slow PowerShell attempt', async () => {
  let checks = 0;
  let spawned = 0;
  await quiet(async (lines) => {
    const r = await win.launchObs(OBS_EXE, {
      isWin: true,
      isRunning: async () => ++checks > 1, // Stan opened OBS while PowerShell was busy
      powershell: async () => ({ stdout: '', stderr: '' }),
      spawn: () => { spawned++; throw new Error('should not spawn'); },
    });
    assert.deepEqual(r, { skipped: true });
    assert.ok(lines.some((l) => /already running/.test(l)));
  });
  assert.equal(spawned, 0);
});

test('delayed detection (12-13 timings): real gap ~38 s is never undercut by a stated upper bound', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { obs, reports } = setup();
  await quiet(async () => {
    await reports.start();
    t.mock.timers.tick(81 * 60000);
    t.mock.timers.tick(3500); // OBS died here (13:25:24)
    t.mock.timers.tick(3711); // socket noticed (13:25:27.711)
    obs.emit('disconnected');
    t.mock.timers.tick(26 * 1000 + 300);
    await reports.obsReconnected({ outputActive: false }); // 13:25:54
    await reports.finish();
    t.mock.timers.tick(7167);
    await reports.start(); // 13:26:01.98: real gap ~38 s
    const text = reports.cur.problems.at(-1).text;
    assert.match(text, /최소 \d+초 이상/);
    assert.doesNotMatch(text, /~|약 \d+~/);
    const n = Number(text.match(/최소 (\d+)초/)[1]);
    assert.ok(n <= 38, `lower bound ${n} must not exceed the real 38 s`);
  });
});

test('new stream already running at reconnect: gap is measured to that stream own start', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { obs, reports } = setup();
  await quiet(async () => {
    await reports.start();
    t.mock.timers.tick(60 * 60000);
    obs.emit('disconnected');
    t.mock.timers.tick(40000);
    await reports.obsReconnected({ outputActive: true, outputDuration: 12000 }); // started 28 s after the disconnect
    assert.match(reports.cur.problems.at(-1).text, /최소 28초 이상/);
  });
});

test('merged restart does not announce a ready report; only the final stop does', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { obs, reports } = setup();
  const ready = [];
  reports.on('ready', (r) => ready.push(r.id));
  await quiet(async () => {
    await reports.start();
    t.mock.timers.tick(60 * 60000);
    obs.emit('disconnected');
    t.mock.timers.tick(40000);
    await reports.obsReconnected({ outputActive: true, outputDuration: 3000 });
    assert.equal(ready.length, 0, 'intermediate part must not notify');
    t.mock.timers.tick(60000);
    await reports.finish();
    assert.equal(ready.length, 1);
  });
});

function reconnectEnv({ bgmHeld = true } = {}) {
  const calls = [];
  return {
    calls,
    bgm: { streamStarted: async () => { calls.push('bgm.streamStarted'); } },
    reports: { obsReconnected: async () => ({ newStream: false }) },
  };
}

test('stream started while the websocket was down: BGM held for the stream is released', async () => {
  const e = reconnectEnv();
  const r = await onObsReconnect({ st: { outputActive: true, outputDuration: 20000 }, reports: e.reports, bgm: e.bgm, wasStreaming: false, firstConnect: false });
  assert.equal(r.newStream, true);
  assert.deepEqual(e.calls, ['bgm.streamStarted']);
});

test('confirmed new stream after a crash (report says restart): BGM is released', async () => {
  const e = reconnectEnv();
  e.reports.obsReconnected = async () => ({ newStream: true });
  const r = await onObsReconnect({ st: { outputActive: true, outputDuration: 3000 }, reports: e.reports, bgm: e.bgm, wasStreaming: true, firstConnect: false });
  assert.equal(r.newStream, true);
  assert.deepEqual(e.calls, ['bgm.streamStarted']);
});

test('ordinary same-output reconnect and Allmind starting mid-stream leave the BGM alone', async () => {
  const e = reconnectEnv();
  await onObsReconnect({ st: { outputActive: true, outputDuration: 900000 }, reports: e.reports, bgm: e.bgm, wasStreaming: true, firstConnect: false });
  await onObsReconnect({ st: { outputActive: true, outputDuration: 900000 }, reports: e.reports, bgm: e.bgm, wasStreaming: false, firstConnect: true });
  await onObsReconnect({ st: { outputActive: false }, reports: e.reports, bgm: e.bgm, wasStreaming: false, firstConnect: false });
  assert.deepEqual(e.calls, []);
});
