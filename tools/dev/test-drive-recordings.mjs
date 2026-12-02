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
