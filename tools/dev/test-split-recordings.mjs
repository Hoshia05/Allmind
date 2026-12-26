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
  obs.path = null; // the record output's "path" setting: the first file of the recording, never a split part
  obs.call = async (req, data) => {
    if (req === 'GetOutputSettings') {
      if (data?.outputName !== 'adv_file_output' || !obs.path) throw new Error('No output was found by the name.');
      return { outputSettings: { path: obs.path } };
    }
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
const state = (markers, s, outputPath = null) => {
  if (s === 'STARTED') markers.obs.path = outputPath;
  return markers._onState({ outputState: 'OBS_WEBSOCKET_OUTPUT_' + s, outputPath });
};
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

// Part 1's in-progress file can stay behind (removing it failed, or it is the only copy of part 1's chat
// because the final write failed). A restart must still pick the part that is being recorded now.
for (const [name, partSaved, finalWritten] of [
  ['leftover beside its finished file, part 2 saved', true, true],
  ['leftover beside its finished file, part 2 not saved yet', false, true],
  ['leftover is the only copy of part 1, part 2 saved', true, false],
]) {
  test(`Allmind restart ignores part 1's in-progress file: ${name}`, async (t) => {
    const { dir, obs, video } = rig(t);
    const hour = 3600000;
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
    const a = boot(obs);
    const first = video('first');
    await state(a.markers, 'STARTED', first);
    say(a.markers, 'one');
    a.markers._save(a.markers.cur);
    const leftover = a.markers.cur.savedAt;
    t.mock.method(fs, 'rm', (f, o, done) => done()); // the cleanup fails
    t.mock.timers.setTime(Date.now() + 3 * hour);
    obs.duration = 3 * hour + 500; // OBS's clock is never exactly ours
    const second = video('second');
    await split(obs, a.markers, second);
    fs.utimesSync(leftover, new Date(Date.now() - hour), new Date(Date.now() - hour));
    if (!finalWritten) fs.rmSync(path.join(dir, 'first.markers.json'));
    if (partSaved) {
      say(a.markers, 'two');
      a.markers._save(a.markers.cur);
    }
    a.markers._stopTimer();

    t.mock.timers.setTime(Date.now() + hour);
    obs.duration = 4 * hour;
    const b = boot(obs);
    obs.connected = true;
    await b.markers._sync();
    say(b.markers, 'after restart');
    await state(b.markers, 'STOPPED', first);

    if (partSaved) {
      assert.deepEqual(b.finished.map((f) => f.video), [second]);
      assert.deepEqual(chatOf(second), ['two', 'after restart']);
    } else { // part 2's video can't be known; part 1's chat must be neither resumed nor overwritten
      assert.equal(b.markers.status().file, 'first (2).markers.json');
      assert.deepEqual(chatOf(path.join(dir, 'first (2).mp4')), ['after restart']);
    }
    if (finalWritten) assert.deepEqual(chatOf(first), ['one']);
    else assert.deepEqual(JSON.parse(fs.readFileSync(leftover, 'utf8')).chat.map((c) => c.text), ['one']);
  });
}

// The "chat missing" note is measured on the part's own clock, not the whole recording's.
for (const [name, closedMs, expected] of [
  ['quick restart adds no gap note', 3000, []],
  ['long restart notes the gap where part 2 stopped', 120000, [3600]],
]) {
  test(`after a split, ${name}`, async (t) => {
    const { obs, video } = rig(t);
    const hour = 3600000;
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
    t.mock.method(performance, 'now', () => Date.now()); // the recording clock follows the fake time
    const a = boot(obs);
    const first = video('first');
    await state(a.markers, 'STARTED', first);
    say(a.markers, 'one');
    t.mock.timers.setTime(Date.now() + 3 * hour);
    obs.duration = 3 * hour;
    const second = video('second');
    await split(obs, a.markers, second);
    t.mock.timers.setTime(Date.now() + hour);
    say(a.markers, 'two');
    a.markers._save(a.markers.cur);
    a.markers._stopTimer();

    t.mock.timers.setTime(Date.now() + closedMs);
    obs.duration = 4 * hour + closedMs;
    const b = boot(obs);
    obs.connected = true;
    await b.markers._sync();
    await state(b.markers, 'STOPPED', first);

    const chat = JSON.parse(fs.readFileSync(path.join(path.dirname(second), 'second.markers.json'), 'utf8')).chat;
    assert.deepEqual(chat.filter((c) => c.type === 'gap').map((c) => c.t), expected);
  });
}

// Even if part 1's in-progress file could not be touched at all, part 2 must win: by part number, not by file time.
test('Allmind restart picks the later part even when part 1\'s file looks in progress and newer', async (t) => {
  const { dir, obs, video } = rig(t);
  const hour = 3600000;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
  const a = boot(obs);
  const first = video('first');
  await state(a.markers, 'STARTED', first);
  say(a.markers, 'one');
  a.markers._save(a.markers.cur);
  const leftover = a.markers.cur.savedAt;
  const inProgress = fs.readFileSync(leftover);
  t.mock.timers.setTime(Date.now() + 3 * hour);
  obs.duration = 3 * hour + 500;
  const second = video('second');
  await split(obs, a.markers, second);
  say(a.markers, 'two');
  a.markers._save(a.markers.cur);
  const current = a.markers.cur.savedAt;
  a.markers._stopTimer();
  fs.writeFileSync(leftover, inProgress); // as it was before the part ended
  const t2 = new Date();
  fs.utimesSync(current, t2, t2);
  fs.utimesSync(leftover, new Date(t2.getTime() + hour), new Date(t2.getTime() + hour)); // "newer": the PC clock moved
  fs.rmSync(path.join(dir, 'first.markers.json'));

  t.mock.timers.setTime(Date.now() + hour);
  obs.duration = 4 * hour;
  const b = boot(obs);
  obs.connected = true;
  await b.markers._sync();
  await state(b.markers, 'STOPPED', first);

  assert.deepEqual(b.finished.map((f) => f.video), [second]);
  assert.deepEqual(chatOf(second), ['two']);
});

// The old part's in-progress file is removed asynchronously: a part that began in the same second needs its own name.
test('parts that start in the same second never share an in-progress file', async (t) => {
  const { obs, video } = rig(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
  const late = [];
  const rm = fs.rm;
  t.mock.method(fs, 'rm', (f, o, done) => late.push(() => new Promise((resolve) => rm(f, o, (e) => { done(e); resolve(); })))); // the delete happens after part 2 has saved
  const a = boot(obs);
  await state(a.markers, 'STARTED', video('first'));
  say(a.markers, 'one');
  a.markers._save(a.markers.cur);
  await split(obs, a.markers, video('second'));
  say(a.markers, 'two');
  a.markers._save(a.markers.cur);
  a.markers._stopTimer();
  const saved = a.markers.cur.savedAt;
  await Promise.all(late.map((run) => run()));

  assert.ok(fs.existsSync(saved), 'part 2\'s saved chat is still there');
  assert.deepEqual(JSON.parse(fs.readFileSync(saved, 'utf8')).chat.map((c) => c.text), ['two']);
});

// Allmind was closed when a recording ended, so its in-progress file stayed. A later recording must still be its own video.
test('a stale in-progress file of an earlier recording never replaces the new recording\'s video', async (t) => {
  const { obs, video } = rig(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
  const a = boot(obs);
  await state(a.markers, 'STARTED', video('old'));
  say(a.markers, 'one');
  a.markers._save(a.markers.cur);
  a.markers._stopTimer();

  t.mock.timers.setTime(Date.now() + 5 * 60000);
  obs.duration = 60000; // the new recording is a minute old
  const fresh = video('new');
  obs.path = fresh;
  const b = boot(obs);
  obs.connected = true;
  await b.markers._sync();
  await state(b.markers, 'STOPPED', fresh);

  assert.deepEqual(b.finished.map((f) => f.video), [fresh]);
});

// Allmind was closed after a split; that recording ended and a new one started before Allmind came back.
test('a split part left from an earlier recording is not resumed by a later one', async (t) => {
  const { obs, video } = rig(t);
  const hour = 3600000;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
  const a = boot(obs);
  await state(a.markers, 'STARTED', video('first'));
  say(a.markers, 'one');
  t.mock.timers.setTime(Date.now() + 3 * hour);
  obs.duration = 3 * hour;
  await split(obs, a.markers, video('second'));
  say(a.markers, 'two');
  a.markers._save(a.markers.cur);
  const leftover = a.markers.cur.savedAt;
  a.markers._stopTimer();

  t.mock.timers.setTime(Date.now() + 5 * 60000);
  obs.duration = 60000; // the new recording is a minute old
  const fresh = video('new');
  obs.path = fresh;
  const b = boot(obs);
  obs.connected = true;
  await b.markers._sync();
  assert.equal(b.markers.part(), 1);
  say(b.markers, 'new chat');
  await state(b.markers, 'STOPPED', fresh);

  assert.deepEqual(b.finished.map((f) => f.video), [fresh]);
  assert.deepEqual(chatOf(fresh), ['new chat']);
  assert.deepEqual(JSON.parse(fs.readFileSync(leftover, 'utf8')).chat.map((c) => c.text), ['two']);
});

// Finding #9 residual (PR #15 Review 4):
// Old split happened under 30 min into its recording, Allmind was closed while that recording stopped
// and a new recording started, and the new recording is already longer than the old split's offset.
// Because the in-progress file stores the output's first_video, STOPPED trusts OBS's reported path when it differs.
test('Finding #9 residual: STOPPED trusts OBS outputPath when it differs from recovered split part first_video (<30 min edge case)', async (t) => {
  const { obs, video } = rig(t);
  const min = 60000;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
  const a = boot(obs);
  const oldFirst = video('old-first');
  await state(a.markers, 'STARTED', oldFirst);
  say(a.markers, 'old one');
  // Split happens only 5 minutes into the old recording (<30 min)
  t.mock.timers.setTime(Date.now() + 5 * min);
  obs.duration = 5 * min;
  const oldSecond = video('old-second');
  await split(obs, a.markers, oldSecond);
  say(a.markers, 'old two');
  a.markers._save(a.markers.cur);
  a.markers._stopTimer();

  // Allmind is closed; old recording ends and a new recording starts and runs 10 min (> 5 min offset)
  t.mock.timers.setTime(Date.now() + 10 * min);
  obs.duration = 10 * min;
  const fresh = video('new-recording');
  obs.path = fresh;
  const b = boot(obs);
  obs.connected = true;
  await b.markers._sync();
  say(b.markers, 'new chat');
  await state(b.markers, 'STOPPED', fresh);

  assert.deepEqual(b.finished.map((f) => f.video), [fresh], 'STOPPED must trust OBS path when it differs from first_video');
});

// Fix Round 1 (a): stale marker with different STOPPED path must not attach stale marks/chat/timing
// to the new video, and must preserve the stale temp file intact (even if _save ran before STOPPED).
test('stale recovered split part with different STOPPED path does not attach stale marks, chat, or timing and preserves stale temp file', async (t) => {
  const { obs, video } = rig(t);
  const min = 60000;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
  const a = boot(obs);
  const oldFirst = video('stale-old-first');
  await state(a.markers, 'STARTED', oldFirst);
  say(a.markers, 'old one');
  // Split at 5 min (<30 min so _recover picks it up later)
  t.mock.timers.setTime(Date.now() + 5 * min);
  obs.duration = 5 * min;
  const oldSecond = video('stale-old-second');
  await split(obs, a.markers, oldSecond);
  say(a.markers, 'stale old chat');
  a.markers.cur.marks.push({ t: 12.3, label: 'stale mark', created_at: new Date().toISOString() });
  a.markers._save(a.markers.cur);
  const staleTmpPath = a.markers.cur.savedAt;
  const staleSnapshot = fs.readFileSync(staleTmpPath, 'utf8');
  a.markers._stopTimer();

  // New recording runs 10 min (> 5 min offset) before Allmind restarts
  const newStartMs = Date.now() + 0; // 12:05:00
  t.mock.timers.setTime(Date.now() + 10 * min);
  obs.duration = 10 * min;
  const fresh = video('stale-new-recording');
  obs.path = fresh;
  const b = boot(obs);
  obs.connected = true;
  await b.markers._sync();
  say(b.markers, 'fresh chat only');
  await b.markers.mark('fresh mark');
  b.markers._save(b.markers.cur); // even if periodic save wrote to disk before STOPPED
  await state(b.markers, 'STOPPED', fresh);

  assert.deepEqual(b.finished.map((f) => f.video), [fresh]);
  const saved = JSON.parse(fs.readFileSync(fresh.replace(/\.mp4$/, '.markers.json'), 'utf8'));
  assert.deepEqual(saved.chat.map((c) => c.text), ['fresh chat only'], 'stale chat must not attach to new video');
  assert.deepEqual(saved.markers.map((m) => m.label), ['fresh mark'], 'stale marks must not attach to new video');
  assert.ok(Math.abs(b.finished[0].durationMs - 10 * min) < 5000, `duration must be ~10 min, got ${b.finished[0].durationMs}`);
  assert.ok(Math.abs(b.finished[0].startedAt.getTime() - newStartMs) < 5000, `startedAt must reflect new recording, got ${b.finished[0].startedAt.toISOString()}`);
  assert.ok(Math.abs(saved.markers[0].t - 600) < 5, `new mark timestamp must be ~600s, got ${saved.markers[0].t}`);
  assert.ok(fs.existsSync(staleTmpPath), 'stale temp file must be preserved, not deleted');
  assert.equal(fs.readFileSync(staleTmpPath, 'utf8'), staleSnapshot, 'stale temp file content must remain intact');
});

// Fix Round 1 (b): Windows case-only / slash-only path difference still counts as the same split recording.
test('Windows case-only and slash-only path differences count as the same split recording', async (t) => {
  const { obs, video } = rig(t);
  const { markers, finished } = boot(obs);
  const first = video('case-slash-first');
  await state(markers, 'STARTED', first);
  say(markers, 'part one');
  const second = video('case-slash-second');
  await split(obs, markers, second);
  say(markers, 'part two');
  const variant = process.platform === 'win32'
    ? first.replace(/\\/g, '/').toUpperCase()
    : first;
  await state(markers, 'STOPPED', variant);

  assert.deepEqual(finished.map((f) => f.video), [first, second], 'case/slash variant of firstOutputPath must still resolve to part 2');
  assert.deepEqual(chatOf(second), ['part two']);
});

// Fix Round 2 (A): mid-recording start where _guessVideo returns null and recording splits twice.
// STOPPED reports the real first file; part 3 must still keep its own video path.
test('Fix Round 2 (A): mid-recording start with unknown first file keeps part 3 path after two splits', async (t) => {
  const { obs, video } = rig(t);
  const { markers, finished } = boot(obs);
  const first = video('unknown-first');
  const second = video('unknown-second');
  const third = video('unknown-third');

  // Mid-recording start with no outputPath (e.g. _sync or mark() when _guessVideo returns null)
  markers._guessVideo = () => null;
  obs.duration = 60000;
  await markers._begin({ durationMs: 60000, paused: false, recover: false });
  assert.equal(markers.cur.firstOutputPath, null);
  say(markers, 'part one');

  await split(obs, markers, second);
  say(markers, 'part two');

  await split(obs, markers, third);
  say(markers, 'part three');

  await state(markers, 'STOPPING');
  await state(markers, 'STOPPED', first); // real OBS reports the first file

  assert.equal(finished.length, 3);
  assert.equal(finished[2].video, third, 'last split part must keep part 3 path, not be overwritten with first file');
  assert.deepEqual(chatOf(third), ['part three']);
});

// Fix Round 2 (C): stale temp file recovered, then the new recording splits before STOPPED.
// STOPPED reports the new recording's first file; the split part must keep its own path.
test('Fix Round 2 (C): stale recovery followed by a split keeps the split part path at STOPPED', async (t) => {
  const { obs, video } = rig(t);
  const min = 60000;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
  const a = boot(obs);
  const oldFirst = video('stale-c-old-first');
  await state(a.markers, 'STARTED', oldFirst);
  say(a.markers, 'old one');
  t.mock.timers.setTime(Date.now() + 5 * min);
  obs.duration = 5 * min;
  const oldSecond = video('stale-c-old-second');
  await split(obs, a.markers, oldSecond);
  say(a.markers, 'stale old two');
  a.markers._save(a.markers.cur);
  a.markers._stopTimer();
  obs.removeAllListeners(); // the first Allmind is closed

  // New recording runs 10 min (> 5 min offset) before Allmind restarts, recovers stale file, then splits
  t.mock.timers.setTime(Date.now() + 10 * min);
  obs.duration = 10 * min;
  const freshFirst = video('stale-c-new-first');
  const freshSecond = video('stale-c-new-second');
  obs.path = freshFirst;
  const b = boot(obs);
  obs.connected = true;
  await b.markers._sync();
  b.markers._guessVideo = () => freshFirst; // by creation time, which a test cannot set
  say(b.markers, 'fresh part one');
  await split(obs, b.markers, freshSecond);
  say(b.markers, 'fresh split part');
  await state(b.markers, 'STOPPING');
  await state(b.markers, 'STOPPED', freshFirst);

  const last = b.finished[b.finished.length - 1];
  assert.equal(last.video, freshSecond, 'split part after stale recovery must keep its own path, not freshFirst');
  assert.deepEqual(chatOf(freshSecond), ['fresh split part']);
  assert.deepEqual(b.finished.map((f) => f.video), [freshFirst, freshSecond], 'part 1 must not be finished against the old video');
  assert.deepEqual(chatOf(freshFirst), ['fresh part one']);
  assert.ok(!fs.existsSync(oldSecond.replace(/\.mp4$/, '.markers.json')), 'the old video gets no markers file');
});

// Same, but the stale file is a Part 1: an earlier recording that never split.
for (const [name, known] of [['first file found', true], ['first file unknown', false]]) {
  test(`stale Part 1 recovery followed by a split never finishes against the old video: ${name}`, async (t) => {
    const { obs, video } = rig(t);
    const min = 60000;
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
    const a = boot(obs);
    const old = video('stale-p1-old');
    await state(a.markers, 'STARTED', old);
    say(a.markers, 'old one');
    a.markers._save(a.markers.cur);
    const staleTmp = a.markers.cur.savedAt;
    const snapshot = fs.readFileSync(staleTmp, 'utf8');
    a.markers._stopTimer();
    obs.removeAllListeners(); // the first Allmind is closed

    t.mock.timers.setTime(Date.now() + 5 * min);
    obs.duration = min;
    const first = video('stale-p1-new-first');
    const second = video('stale-p1-new-second');
    obs.path = first;
    const b = boot(obs);
    obs.connected = true;
    await b.markers._sync();
    b.markers._guessVideo = () => (known ? first : null);
    say(b.markers, 'fresh one');
    b.markers._save(b.markers.cur); // the 15 s timer wrote into the stale file
    await split(obs, b.markers, second);
    say(b.markers, 'fresh two');
    await state(b.markers, 'STOPPED', first);

    assert.deepEqual(b.finished.map((f) => f.video), [known ? first : null, second]);
    const part1 = JSON.parse(fs.readFileSync(b.finished[0].markersFile, 'utf8'));
    assert.deepEqual(part1.chat.map((c) => c.text), ['fresh one']);
    assert.deepEqual(chatOf(second), ['fresh two']);
    assert.ok(!fs.existsSync(old.replace(/\.mp4$/, '.markers.json')), 'the old video gets no markers file');
    assert.equal(fs.readFileSync(staleTmp, 'utf8'), snapshot, 'stale temp file content must remain intact');
  });
}

// The other side: a genuine recovery's video was written right up to the cut.
test('a genuine recovery followed by a split still finishes part 1 against its own video', async (t) => {
  const { obs, video } = rig(t);
  const a = boot(obs);
  const first = video('genuine-first');
  await state(a.markers, 'STARTED', first);
  say(a.markers, 'one');
  a.markers._save(a.markers.cur);
  a.markers._stopTimer();
  obs.removeAllListeners(); // the first Allmind is closed

  const b = boot(obs);
  obs.connected = true;
  await b.markers._sync();
  const second = video('genuine-second');
  await split(obs, b.markers, second);
  say(b.markers, 'two');
  await state(b.markers, 'STOPPED', first);

  assert.deepEqual(b.finished.map((f) => f.video), [first, second]);
  assert.deepEqual(chatOf(first), ['one']);
});

// Which recording a saved file belongs to is told by the output's first file, never by times.
for (const [name, pauseMs] of [['a two minute pause', 2 * 60000], ['a pause longer than half an hour', 45 * 60000]]) {
  test(`genuine recovery after ${name}, then a split, keeps part 1's markers and chat`, async (t) => {
    const { obs, video } = rig(t);
    const min = 60000;
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
    const a = boot(obs);
    const first = video('paused-first');
    await state(a.markers, 'STARTED', first);
    say(a.markers, 'one');
    a.markers.cur.marks.push({ t: 1, label: 'kept', created_at: new Date().toISOString() });
    a.markers._save(a.markers.cur);
    a.markers._stopTimer();
    obs.removeAllListeners(); // the first Allmind is closed

    t.mock.timers.setTime(Date.now() + pauseMs + min);
    obs.duration = min; // OBS's clock stood still while paused
    const b = boot(obs);
    obs.connected = true;
    await b.markers._sync();
    const second = video('paused-second');
    const old = new Date(fs.statSync(second).mtimeMs - pauseMs); // the file's time is long before the cut
    fs.utimesSync(first, old, old);
    await split(obs, b.markers, second);
    say(b.markers, 'two');
    await state(b.markers, 'STOPPED', first);

    assert.deepEqual(b.finished.map((f) => f.video), [first, second]);
    assert.deepEqual(chatOf(first), ['one']);
    const saved = JSON.parse(fs.readFileSync(first.replace(/\.mp4$/, '.markers.json'), 'utf8'));
    assert.deepEqual(saved.markers.map((m) => m.label), ['kept']);
  });
}

// The earlier recording ended moments ago and the new one is cut at once: times cannot tell them apart.
for (const [name, statFails] of [['within a minute', false], ['with the old video unreadable', true]]) {
  test(`new recording split ${name} never finishes the earlier recording's data against the old video`, async (t) => {
    const { obs, video } = rig(t);
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
    const a = boot(obs);
    const old = video('quick-old');
    await state(a.markers, 'STARTED', old);
    say(a.markers, 'old one');
    a.markers._save(a.markers.cur);
    const staleTmp = a.markers.cur.savedAt;
    const snapshot = fs.readFileSync(staleTmp, 'utf8');
    a.markers._stopTimer();
    obs.removeAllListeners();

    t.mock.timers.setTime(Date.now() + 30000);
    obs.duration = 10000;
    const first = video('quick-new-first');
    obs.path = first;
    const b = boot(obs);
    obs.connected = true;
    await b.markers._sync();
    b.markers._guessVideo = () => first;
    say(b.markers, 'fresh one');
    const second = video('quick-new-second');
    if (statFails) {
      const stat = fs.statSync;
      t.mock.method(fs, 'statSync', (f, ...rest) => { if (f === old) throw new Error('EPERM'); return stat(f, ...rest); });
    }
    await split(obs, b.markers, second);
    say(b.markers, 'fresh two');
    await state(b.markers, 'STOPPED', first);

    assert.deepEqual(b.finished.map((f) => f.video), [first, second]);
    assert.deepEqual(chatOf(first), ['fresh one']);
    assert.deepEqual(chatOf(second), ['fresh two']);
    assert.ok(!fs.existsSync(old.replace(/\.mp4$/, '.markers.json')), 'the old video gets no markers file');
    assert.equal(fs.readFileSync(staleTmp, 'utf8'), snapshot, 'the earlier file stays as it was');
  });
}

// OBS does not tell the current file, or the saved file does not name its own: leave the saved file alone.
for (const [name, forget] of [
  ['OBS cannot tell the current file', (obs) => { obs.path = null; }],
  ['the saved file names no video at all', (obs, tmp) => {
    const j = JSON.parse(fs.readFileSync(tmp, 'utf8'));
    delete j.allmind.first_video;
    j.allmind.video = null;
    fs.writeFileSync(tmp, JSON.stringify(j));
  }],
]) {
  test(`undecided recovery keeps the saved markers and chat untouched: ${name}`, async (t) => {
    const { obs, video } = rig(t);
    const a = boot(obs);
    const first = video('undecided-first');
    await state(a.markers, 'STARTED', first);
    say(a.markers, 'one');
    a.markers._save(a.markers.cur);
    const tmp = a.markers.cur.savedAt;
    a.markers._stopTimer();
    obs.removeAllListeners();

    forget(obs, tmp);
    const snapshot = fs.readFileSync(tmp, 'utf8');
    const b = boot(obs);
    obs.connected = true;
    await b.markers._sync();
    say(b.markers, 'after restart');
    await state(b.markers, 'STOPPED', first);

    assert.equal(fs.readFileSync(tmp, 'utf8'), snapshot);
    assert.deepEqual(chatOf(first), ['after restart']);
  });
}

// What main (0.61.4) writes while recording: no first_video, only the video of the part being recorded.
function mainFile(dir, name, { video, startedAt, part = 1, output = Date.parse(startedAt), offset = 0, text = 'from main' }) {
  const file = path.join(dir, `vodscout-markers-${name}.json`);
  fs.writeFileSync(file, JSON.stringify({
    format: 'vodscout-markers',
    version: 2,
    recording: { file: path.basename(video), started_at: startedAt, duration: 60, obs_chapters: false },
    markers: [{ t: 30, label: 'main mark', created_at: startedAt }],
    chat: [{ t: 40, type: 'chat', nick: '시청자', role: 'viewer', text }],
    allmind: { part, output, obs_offset: offset, held_title: null, was_live: true, video },
  }));
  return file;
}
// Allmind starts while OBS has been recording `first` for a minute.
async function upgrade(t, obs, first) {
  obs.duration = 60000;
  obs.path = first;
  const b = boot(obs);
  obs.connected = true;
  await b.markers._sync();
  say(b.markers, 'after upgrade');
  await state(b.markers, 'STOPPED', first);
  return b;
}
const startedAgo = (ms) => new Date(Date.now() - ms).toISOString();

test('upgrading mid-recording resumes main\'s file when its video is the one being recorded', async (t) => {
  const { dir, obs, video } = rig(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
  const first = video('main-first');
  const tmp = mainFile(dir, '20261225-115900', { video: first, startedAt: startedAgo(60000) });
  const b = await upgrade(t, obs, first);

  assert.deepEqual(b.finished.map((f) => f.video), [first]);
  assert.equal(b.finished[0].wasLive, true);
  assert.deepEqual(chatOf(first), ['from main', 'after upgrade']);
  const saved = JSON.parse(fs.readFileSync(first.replace(/\.mp4$/, '.markers.json'), 'utf8'));
  assert.deepEqual(saved.markers.map((m) => m.label), ['main mark']);
  for (let i = 0; i < 100 && fs.existsSync(tmp); i++) await new Promise((r) => setTimeout(r, 10)); // removed asynchronously
  assert.ok(!fs.existsSync(tmp));
});

for (const [name, sameVideo, age] of [
  ['its video is another recording\'s', false, 60000],
  ['the file name was used again long after', true, 3 * 3600000],
]) {
  test(`main's file stays untouched when ${name}`, async (t) => {
    const { dir, obs, video } = rig(t);
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
    const first = video('now-first');
    const tmp = mainFile(dir, '20261225-090000', { video: sameVideo ? first : video('other'), startedAt: startedAgo(age) });
    const snapshot = fs.readFileSync(tmp, 'utf8');
    const b = await upgrade(t, obs, first);

    assert.deepEqual(b.finished.map((f) => f.video), [first]);
    assert.deepEqual(chatOf(first), ['after upgrade']);
    assert.equal(fs.readFileSync(tmp, 'utf8'), snapshot);
  });
}

test('main\'s leftover of part 1 is not resumed in place of part 2', async (t) => {
  const { dir, obs, video } = rig(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-25T12:00:00Z') });
  const first = video('split-first');
  const startedAt = startedAgo(60000);
  const output = Date.parse(startedAt);
  const files = [
    mainFile(dir, '20261225-115900', { video: first, startedAt, output, text: 'part one' }),
    mainFile(dir, '20261225-115930', { video: video('split-second'), startedAt: startedAgo(30000), output, part: 2, offset: 30000, text: 'part two' }),
  ];
  const snapshots = files.map((f) => fs.readFileSync(f, 'utf8'));
  await upgrade(t, obs, first);

  assert.deepEqual(chatOf(first), ['after upgrade']);
  assert.deepEqual(files.map((f) => fs.readFileSync(f, 'utf8')), snapshots);
});
