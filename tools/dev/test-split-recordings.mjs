// 파트 나누기 against an OBS that reports paths the way the real one does (obs-websocket 5.x):
// RecordStateChanged STARTED and STOPPED carry the output's configured path, which stays the FIRST file
// after a split. Only RecordFileChanged tells the name of the new file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Markers } from '../../src/markers.js';

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-split-data-'));
process.env.ALLMIND_DATA = data;
const { DriveUploader } = await import('../../src/drive.js');
process.on('exit', () => fs.rmSync(data, { recursive: true, force: true }));

function rig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-split-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const obs = new EventEmitter();
  obs.connected = false;
  obs.duration = 0;
  obs.call = async (req) => {
    if (req === 'GetRecordStatus') return { outputActive: true, outputDuration: obs.duration, outputPaused: false };
    if (req === 'GetRecordDirectory') return { recordDirectory: dir };
    return {};
  };
  const video = (name) => {
    const f = path.join(dir, name + '.mp4');
    fs.writeFileSync(f, 'video fixture');
    return f;
  };
  return { dir, obs, video };
}

const boot = (obs) => {
  const markers = new Markers(obs);
  const finished = [];
  markers.on('finished', (rec) => finished.push(rec));
  markers.setStreaming(true);
  return { markers, finished };
};
const say = (markers, text) => markers.addChat({ kind: 'chat', nick: '시청자', text });
const state = (markers, s, outputPath = null) => markers._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_' + s, outputPath });
async function split(obs, markers, newOutputPath) {
  const done = once(markers, 'split');
  obs.emit('RecordFileChanged', { newOutputPath });
  await done;
  await new Promise((r) => setImmediate(r)); // the cut's GetRecordStatus
}
const chatOf = (videoFile) => {
  const file = videoFile.replace(/\.mp4$/, '.markers.json');
  return JSON.parse(fs.readFileSync(file, 'utf8')).chat.map((c) => c.text);
};

test('two splits: every part keeps its own video, markers and Drive item', async (t) => {
  const { obs, video } = rig(t);
  const { markers, finished } = boot(obs);
  const drive = new DriveUploader({ has: () => true }, { drive: { minRecordingSeconds: 0 } }, { busy: () => true });
  markers.on('finished', (rec) => drive.add(rec));
  const first = video('2026-12-25 21-20-45');
  await state(markers, 'STARTED', first);
  say(markers, 'one');
  const second = video('2026-12-26 00-12-14');
  await split(obs, markers, second);
  say(markers, 'two');
  const third = video('2026-12-26 02-47-17');
  await split(obs, markers, third);
  say(markers, 'three');
  await state(markers, 'STOPPING');
  await state(markers, 'STOPPED', first); // real OBS: still the first file

  assert.deepEqual(finished.map((f) => f.video), [first, second, third]);
  assert.deepEqual([first, second, third].map(chatOf), [['one'], ['two'], ['three']]);
  const queued = drive.items.filter((i) => i.kind === 'video' && i.local.startsWith(path.dirname(first)));
  assert.deepEqual(queued.map((i) => i.local), [first, second, third]);
  assert.deepEqual(queued.map((i) => i.status), ['waiting', 'waiting', 'waiting']);
  assert.equal(markers.status().file, '2026-12-26 02-47-17.markers.json');
});

// Allmind restarts long after the cut: OBS's clock counts from the start of the whole recording.
test('Allmind restart after a split resumes that part', async (t) => {
  const { obs, video } = rig(t);
  const hour = 3600000;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
  const a = boot(obs);
  const first = video('first');
  await state(a.markers, 'STARTED', first);
  say(a.markers, 'one');
  t.mock.timers.setTime(Date.now() + 3 * hour);
  obs.duration = 3 * hour;
  const second = video('second');
  await split(obs, a.markers, second);
  say(a.markers, 'two');
  a.markers._save(a.markers.cur); // what the 15 s timer does
  a.markers._stopTimer();

  t.mock.timers.setTime(Date.now() + hour);
  obs.duration = 4 * hour;
  const b = boot(obs);
  obs.connected = true;
  await b.markers._sync();
  assert.equal(b.markers.part(), 2);
  say(b.markers, 'after restart');
  await state(b.markers, 'STOPPED', first);

  assert.deepEqual(b.finished.map((f) => f.video), [second]);
  assert.deepEqual(chatOf(first), ['one']);
  assert.deepEqual(chatOf(second), ['two', 'after restart']);
  assert.ok(Math.abs(b.finished[0].durationMs - hour) < 5000, `part 2 is about an hour, got ${b.finished[0].durationMs}`);
});

test('a part whose file Allmind cannot know never overwrites an earlier part\'s markers', async (t) => {
  const { obs, video } = rig(t);
  const a = boot(obs);
  const first = video('first');
  await state(a.markers, 'STARTED', first);
  say(a.markers, 'one');
  await split(obs, a.markers, video('second')); // Allmind restarts before part 2 has anything to save
  a.markers._stopTimer();

  await new Promise((r) => setTimeout(r, 20)); // a different start time than part 1's
  const b = boot(obs);
  await state(b.markers, 'STARTED', first);
  say(b.markers, 'late');
  await state(b.markers, 'STOPPED', first);

  assert.deepEqual(chatOf(first), ['one']);
  assert.equal(b.markers.status().file, 'first (2).markers.json');
});
