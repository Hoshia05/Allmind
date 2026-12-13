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
    const rep = await reports.finish();
    assert.equal(rep.endedAt, lostAt);
    t.mock.timers.tick(7000); // stream is started again
    await reports.start();
    assert.ok(lines.some((l) => /stream restarted after 34 s/.test(l)), lines.join('\n'));
    assert.match(reports.cur.problems.at(-1).text, /34초/);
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
    reports.obsStillStreaming(); // reconnected: GetStreamStatus says the output is active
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
