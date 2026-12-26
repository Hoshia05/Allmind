// ⭐ Mark moment + chat log: marks funny moments in the OBS recording for VOD Scout
// (SkyEye), and saves the stream's Chzzk chat with timestamps relative to the video.
//
// On each press: GetRecordStatus → t = outputDuration (OBS's own clock, so
// pauses are already excluded) → CreateRecordChapter (lands inside the file
// with Hybrid MP4 on OBS 30.2+; silently skipped otherwise) → append to the
// markers file and save at once.
//
// The markers file (format "vodscout-markers", v2 with chat; v1 when the chat log
// is switched off) lives in the OBS recording folder as vodscout-markers-<start>.json
// while recording, and is renamed to "<video name>.markers.json" next to the video
// when the recording stops. A recording with no marks and no chat gets no file.
//
// Chat: addChat() stamps each message with the recording's own clock
// (t = seconds into the video file; monotonic, pauses excluded, corrected against
// OBS's outputDuration once a minute). Kept in memory, saved every ~15 s if
// anything new came in, never per message.
//
// Light by design: everything is driven by OBS's RecordStateChanged events;
// the only OBS requests are one GetRecordStatus per press (plus one on connect)
// and, while recording, one GetRecordStatus per minute to catch clock drift.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const VIDEO_EXT = new Set(['.mp4', '.mkv', '.mov', '.flv', '.ts', '.m3u8', '.fmp4']);
const TMP_RE = /^vodscout-markers-\d{8}-\d{6}\.json$/;
const SAVE_EVERY_MS = 15 * 1000;
const DRIFT_EVERY_MS = 60 * 1000;
const DRIFT_LIMIT_MS = 1000;
const GAP_MIN_MS = 10 * 1000; // shorter chat drops aren't worth a note
const CHAT_MAX = 500;
const STALE_CUT_MS = 60 * 1000;
const now = () => performance.now(); // monotonic: wall-clock changes don't matter

// Compare file paths consistently: case- and slash-insensitive on Windows, exact on POSIX.
export function samePath(a, b, platform = process.platform) {
  if (!a || !b) return false;
  if (platform === 'win32') {
    return path.win32.resolve(String(a)).toLowerCase() === path.win32.resolve(String(b)).toLowerCase();
  }
  return path.resolve(a) === path.resolve(b);
}

export class Markers extends EventEmitter {
  // getTitle(): the stream title right now ('' if unknown), to name the Drive upload
  constructor(obs, { fallbackDir, saveChat = true, getTitle = () => '' } = {}) {
    super();
    this.obs = obs;
    this.streaming = false;
    this.getTitle = getTitle;
    this.saveChat = saveChat !== false; // 채팅 로그 저장 (SkyEye용)
    this.chatUp = false; // is the Chzzk chat connected right now
    this.timer = null;
    this.ticks = 0;
    this.fallbackDir = fallbackDir; // used only if the recording folder can't be written
    this.cur = null; // the recording in progress, or the last finished one (for notes)

    obs.on('RecordStateChanged', (e) => this._onState(e).catch((err) => this._log('state', err)));
    // 파트 나누기 (docs/plans/split.md): OBS cut the file and goes on recording into a new one
    obs.on('RecordFileChanged', (e) => this._split(e).catch((err) => this._log('split', err)));
    obs.on('connected', () => this._sync().catch((err) => this._log('sync', err)));
    obs.on('disconnected', () => {
      this.streaming = false;
      if (this.cur && !this.cur.done) this.cur.lostAt = now();
    });
    if (obs.connected) this._sync().catch(() => {});
  }

  // Keep evidence of an on-air interval for each file, even when OBS stops the stream first.
  setStreaming(active) {
    this.streaming = active;
    const r = this.cur;
    if (active && r && !r.done && !r.paused && r.lostAt == null && !r.wasLive) { r.wasLive = true; r.sessionWasLive = true; r.dirty = true; }
  }

  // ---------- recording lifecycle ----------

  async _onState({ outputState, outputPath }) {
    const s = String(outputState || '').replace('OBS_WEBSOCKET_OUTPUT_', '');
    const r = this.cur && !this.cur.done ? this.cur : null;
    if (s === 'STARTED') {
      if (r) this._finish(r, null); // missed a stop somehow: close that one first
      await this._begin({ outputPath, durationMs: 0 });
    } else if (s === 'PAUSED' && r && !r.paused) {
      r.activeMs = this._elapsed(r);
      r.paused = true;
      this.emit('change');
    } else if (s === 'RESUMED' && r && r.paused) {
      r.paused = false;
      r.runSince = now();
      if (this.streaming && !r.wasLive) { r.wasLive = true; r.sessionWasLive = true; r.dirty = true; }
      this.emit('change');
    } else if (s === 'STOPPING' && r && !r.paused) {
      // freeze the length here: STOPPED can come seconds later, after OBS
      // has finished writing the file
      r.activeMs = this._elapsed(r);
      r.paused = true;
      r.stopping = true;
    } else if (s === 'STOPPED' && r) {
      // OBS reports the output's configured path here: after a split that is still the FIRST file,
      // so a later part keeps the path it has when OBS reports that same first file. If OBS reports
      // a different file than the output's saved first file, this is a newer recording (e.g. a split
      // part or stale temp file left over from an earlier recording) — trust OBS's reported path and
      // detach any recovered stale state before saving or cleaning up.
      const sameOutput = !r.firstOutputPath || !outputPath || samePath(outputPath, r.firstOutputPath);
      if (!sameOutput && r.recovered) this._detachRecovered(r, outputPath);
      this._finish(r, r.part > 1 ? r.outputPath : outputPath || r.outputPath);
    }
  }

  // ---------- 파트 나누기: OBS cut the file (RecordFileChanged) ----------
  // The finished part gets its own markers file next to its own video (and goes to the Drive queue); the next part starts
  // with its own clock at 0. Resolves the 'split' event (also used by waitSplit()).
  async _split({ newOutputPath }) {
    const r = this.cur && !this.cur.done ? this.cur : null;
    if (!r || !newOutputPath) return;
    // (a stale recovery must be dropped now: finishing the part would write beside the old video, before STOPPED can tell)
    if (this._staleAtCut(r, newOutputPath)) this._detachRecovered(r, null);
    const part = r.part || 1;
    this._finish(r, r.outputPath); // (the path of the video that just ended: what STARTED / the last split told us)
    await this._begin({ outputPath: newOutputPath, durationMs: 0 });
    const next = this.cur;
    next.output = r.output; // same recording output, next part
    next.firstOutputPath = r.firstOutputPath || null; // first file of this output, shared by all parts
    next.part = part + 1;
    next.obsOffset = null;
    this.emit('split', { part, next: next.part, file: newOutputPath });
    try { // where OBS's own clock stands at the cut (≈ our 0)
      const st = await this.obs.call('GetRecordStatus');
      if (this.cur === next && !next.done) next.obsOffset = st.outputActive ? st.outputDuration : 0;
    } catch { if (this.cur === next) next.obsOffset = 0; }
    next.dirty = true; // (offset + name go into the in-progress file)
    this._log('split', `part ${part} closed → part ${next.part} (${path.basename(newOutputPath)}), OBS clock at the cut ${next.obsOffset}`);
  }
  // resolves once the next 'split' happened (or rejects after ms)
  waitSplit(ms = 8000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.off('split', on); reject(new Error('OBS가 새 녹화 파일을 알려 주지 않았어요')); }, ms);
      const on = (e) => { clearTimeout(t); resolve(e); };
      this.once('split', on);
    });
  }
  // resolves once the recording that was running has been finished (STOPPED)
  waitFinished(ms = 20000) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.off('finished', on); reject(new Error('OBS가 녹화를 끝냈다고 알려 주지 않았어요')); }, ms);
      const on = (e) => { clearTimeout(t); resolve(e); };
      this.once('finished', on);
    });
  }
  // the title the current part is named by (a part started by a split is named after what the owner typed)
  holdAs(title) {
    const r = this.cur && !this.cur.done ? this.cur : null;
    if (r) { r.heldTitle = String(title || '').trim() || null; r.dirty = true; }
    return !!r;
  }
  setPart(n) { const r = this.cur && !this.cur.done ? this.cur : null; if (r) r.part = n; }
  part() { const r = this.cur && !this.cur.done ? this.cur : null; return r ? r.part || 1 : 0; }

  // On (re)connect, catch up with what OBS is doing.
  async _sync() {
    const st = await this.obs.call('GetRecordStatus');
    const r = this.cur && !this.cur.done ? this.cur : null;
    if (st.outputActive) {
      if (r) {
        // same recording if OBS's clock is where ours could be
        const known = r.lastObsMs ?? 0;
        if (st.outputDuration + 2000 >= known && this._obsT(r, st) <= this._elapsed(r) + 5000) {
          this._resync(r, st);
          r.lostAt = null;
          this.emit('change');
          return;
        }
        this._finish(r, null); // it stopped while we were away; a new one runs now
      }
      await this._begin({ durationMs: st.outputDuration, paused: st.outputPaused, recover: true });
    } else if (r) {
      this._finish(r, null); // stopped while we were disconnected
    }
  }

  async _begin({ outputPath = null, durationMs = 0, paused = false, recover = false }) {
    const r = {
      startedAt: new Date(Date.now() - durationMs),
      activeMs: durationMs,
      runSince: now(),
      paused: !!paused,
      wasLive: this.streaming && !paused,
      sessionWasLive: !!(this.streaming && !paused),
      recovered: null,
      outputPath: outputPath || null,
      firstOutputPath: outputPath || null,
      dir: outputPath ? path.dirname(outputPath) : null,
      tmpFile: null,
      file: null, // final markers file once stopped
      chapters: null,
      marks: [],
      chat: [],
      gap: null, // chat connection drop in progress: { t, at, mono }
      dirty: false,
      titles: {}, // title -> ms it was shown during this recording
      title: '',
      titleAt: now(),
      done: false,
      lastObsMs: durationMs,
      part: 1,            // 파트 나누기: which part of this recording output (a split starts the next)
      output: Date.now() - durationMs, // when that output began; all its parts share this
      obsOffset: 0,       // OBS's own clock at the start of this part (null = not read yet)
    };
    this.cur = r;
    r.title = this._titleNow();
    this._startTimer();
    this.emit('change');
    if (!r.dir) {
      try { r.dir = (await this.obs.call('GetRecordDirectory')).recordDirectory || null; } catch {}
    }
    if (recover) this._recover(r); // Allmind restarted mid-recording: pick up its file
    if (!r.tmpFile) r.tmpFile = this._tmpName(r);
    this.emit('change');
  }

  // A name no file has yet: the part before may have started in the same second, and its file is removed asynchronously.
  _tmpName(r) {
    for (let s = 0; ; s++) {
      const f = `vodscout-markers-${stamp(new Date(r.startedAt.getTime() + s * 1000))}.json`;
      if (!r.dir || !fs.existsSync(path.join(r.dir, f))) return f;
    }
  }

  // ---------- timers: save when dirty (15 s), drift check (60 s) ----------

  _startTimer() {
    this._stopTimer();
    this.ticks = 0;
    this.timer = setInterval(() => {
      const r = this.cur && !this.cur.done ? this.cur : null;
      if (!r) return this._stopTimer();
      this._noteTitle(r);
      if (r.dirty) this._save(r);
      if (++this.ticks % (DRIFT_EVERY_MS / SAVE_EVERY_MS) === 0) this._drift(r).catch((e) => this._log('drift', e));
    }, SAVE_EVERY_MS);
    this.timer.unref?.();
  }

  _stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  _titleNow() {
    try { return String(this.getTitle() || '').trim(); } catch { return ''; }
  }

  // Titles get edited mid-stream: keep how long each one was up, the longest names the upload.
  _noteTitle(r) {
    const t = now();
    if (r.title) r.titles[r.title] = (r.titles[r.title] || 0) + (t - r.titleAt);
    r.titleAt = t;
    r.title = this._titleNow();
  }

  // 방송 준비 with "같이 바꾸기" off: this recording keeps the name it has now, whatever the Chzzk title becomes
  holdTitle() {
    const r = this.cur && !this.cur.done ? this.cur : null;
    if (!r) return null;
    if (!r.heldTitle) { this._noteTitle(r); r.heldTitle = this.bestTitle(r); r.dirty = true; }
    return r.heldTitle;
  }

  releaseTitle() {
    const r = this.cur && !this.cur.done ? this.cur : null;
    if (r) r.heldTitle = null;
    return !!r;
  }

  bestTitle(r) {
    if (r.heldTitle) return r.heldTitle;
    let best = '';
    let ms = -1;
    for (const [k, v] of Object.entries(r.titles)) if (v > ms) { best = k; ms = v; }
    return best || r.title || '';
  }

  // Compare our clock with OBS's own; take OBS's if we're more than a second off.
  async _drift(r) {
    if (!this.obs.connected || r.paused || r.done) return;
    const st = await this.obs.call('GetRecordStatus');
    if (r.done || r !== this.cur || !st.outputActive) return;
    const off = this._obsT(r, st) - this._elapsed(r);
    if (Math.abs(off) > DRIFT_LIMIT_MS) {
      this._log('drift', `${(off / 1000).toFixed(1)} s off, corrected`);
      this._resync(r, st);
    }
  }

  // Find the in-progress markers file of this recording (started no later than 30 s
  // after our estimate; the estimate is off by any paused time, hence the slack).
  // Of one recording output's files the highest part is the one being recorded (file times can't tell:
  // the PC clock moves). Between different outputs, the file saved last.
  _recover(r) {
    if (!r.dir) return;
    const estimate = r.startedAt.getTime(); // when the whole recording output began, as far as OBS's clock tells
    const found = new Map(); // recording output → its latest part's file
    try {
      for (const f of fs.readdirSync(r.dir)) {
        if (!TMP_RE.test(f)) continue;
        try {
          const file = path.join(r.dir, f);
          const raw = fs.readFileSync(file, 'utf8');
          const j = JSON.parse(raw);
          const t = Date.parse(j.recording?.started_at);
          if (j.format !== 'vodscout-markers' || this._wasFinished(j)) continue;
          const saved = fs.statSync(file).mtimeMs;
          const output = j.allmind?.output ?? f;
          const part = Number(j.allmind?.part) || 1;
          // A part started by a split began obs_offset into the output: OBS's clock keeps counting across splits
          // (seen on the 2026-12-25 stream). A part that began later than where that clock stands now is an earlier recording's.
          const offset = Number(j.allmind?.obs_offset) || 0;
          if (offset > r.activeMs + 1000) continue;
          const at = estimate + offset;
          if (Math.abs(t - at) < 30 * 60000 && t <= at + 30000 && !(found.get(output)?.part >= part)) found.set(output, { f, raw, j, t, saved, part });
        } catch {}
      }
    } catch { return; }
    const best = [...found.values()].sort((x, y) => y.saved - x.saved)[0];
    if (!best) return;
    const origStartedAt = r.startedAt;
    const origOutput = r.output;
    const tmpPath = path.join(r.dir, best.f);
    r.tmpFile = best.f;
    r.savedAt = tmpPath; // keep writing to it, and remove it once renamed at the end
    r.startedAt = new Date(best.t);
    r.output = best.j.allmind?.output ?? best.t;
    r.marks = Array.isArray(best.j.markers) ? best.j.markers : [];
    r.chapters = best.j.recording?.obs_chapters ?? null;
    if (this.saveChat && Array.isArray(best.j.chat)) r.chat = best.j.chat;
    // a part started by a split: our clock is OBS's total minus where OBS's clock stood at the cut (saved with the file)
    const a = best.j.allmind;
    if (a && Number.isFinite(a.part)) r.part = a.part;
    if (typeof a?.video === 'string' && fs.existsSync(a.video)) r.outputPath = a.video;
    if (typeof a?.first_video === 'string') r.firstOutputPath = a.first_video;
    if (a?.held_title) r.heldTitle = String(a.held_title); // the name this part was given (kept across a restart)
    if (a?.was_live) r.wasLive = true;
    if (r.part > 1) {
      const total = r.activeMs; // OBS's clock now (what _begin got)
      if (Number.isFinite(a?.obs_offset)) {
        r.obsOffset = a.obs_offset;
        r.activeMs = Math.max(0, total - r.obsOffset);
      } else { // the cut's offset wasn't saved yet: this part's start is the best we have
        r.activeMs = Math.max(0, Date.now() - best.t);
        r.obsOffset = Math.max(0, total - r.activeMs);
      }
    }
    // chat from the time Allmind was closed is missing: say so (now that r.activeMs is this part's clock)
    const savedT = Number(best.j.recording?.duration);
    if (this.saveChat && Array.isArray(best.j.chat) && savedT > 0 && r.activeMs / 1000 - savedT > GAP_MIN_MS / 1000) {
      r.chat.push({ t: savedT, type: 'gap', text: 'chat not recorded (Allmind was closed)' });
    }
    r.recovered = {
      tmpPath,
      raw: best.raw,
      overwrote: false,
      marksCount: r.marks.length,
      chatCount: r.chat.length,
      obsOffset: r.obsOffset || 0,
      origStartedAt,
      origOutput,
    };
    this._log('recovered', `${r.marks.length} marks, ${r.chat.length} chat items from ${best.f}`);
  }

  // At a cut OBS has just closed the part that was running, so a recovered video last written well before the new
  // file belongs to an earlier recording.
  _staleAtCut(r, newOutputPath) {
    if (!r.recovered || !r.outputPath) return false;
    try { return fs.statSync(newOutputPath).mtimeMs - fs.statSync(r.outputPath).mtimeMs > STALE_CUT_MS; } catch { return false; }
  }

  // Called when the recovered file turns out to be an earlier recording's (STOPPED reports another file than its
  // first_video, or a cut shows its video was closed long ago; outputPath is null when the real one isn't known):
  // drop stale recovered marks/chat/timing and preserve the stale temp file untouched.
  _detachRecovered(r, outputPath) {
    const rec = r.recovered;
    r.recovered = null;
    if (!rec) return;
    if (rec.overwrote) {
      try {
        const tmp = rec.tmpPath + '.restore.tmp';
        fs.writeFileSync(tmp, rec.raw);
        fs.renameSync(tmp, rec.tmpPath);
      } catch (e) { this._log('restore', `${rec.tmpPath}: ${e.message}`); }
    }
    const shiftSec = rec.obsOffset ? rec.obsOffset / 1000 : 0;
    r.marks = r.marks.slice(rec.marksCount).map((m) => (shiftSec ? { ...m, t: Math.round((m.t + shiftSec) * 1000) / 1000 } : m));
    r.chat = r.chat.slice(rec.chatCount).map((c) => (shiftSec ? { ...c, t: Math.round((c.t + shiftSec) * 10) / 10 } : c));
    r.activeMs = this._elapsed(r) + (rec.obsOffset || 0);
    if (!r.paused) r.runSince = now();
    r.startedAt = rec.origStartedAt;
    r.output = rec.origOutput;
    r.obsOffset = 0;
    r.part = 1;
    r.chapters = null;
    r.heldTitle = null;
    r.wasLive = !!r.sessionWasLive;
    r.outputPath = outputPath;
    r.firstOutputPath = outputPath;
    r.savedAt = null;
    r.tmpFile = this._tmpName(r);
    this._log('detached', `stale recovery from ${path.basename(rec.tmpPath)}${outputPath ? ` did not match ${path.basename(outputPath)}` : ''}`);
  }

  // An in-progress file whose video already has this recording's finished markers file is a leftover.
  _wasFinished(j) {
    const video = j.allmind?.video;
    if (typeof video !== 'string') return false;
    const p = path.parse(video);
    try {
      return JSON.parse(fs.readFileSync(path.join(p.dir, `${p.name}.markers.json`), 'utf8')).recording?.started_at === j.recording?.started_at;
    } catch { return false; }
  }

  _finish(r, outputPath) {
    r.activeMs = r.lostAt ? r.activeMs + (r.paused ? 0 : r.lostAt - r.runSince) : this._elapsed(r);
    r.paused = false;
    r.done = true;
    this._stopTimer();
    this._noteTitle(r);
    this._closeGap(r, true);
    r.outputPath = outputPath || r.outputPath || this._guessVideo(r);
    const chatCount = r.chat.filter((c) => c.type !== 'gap').length;
    if (!r.marks.length && !chatCount) { this._finished(r); this.emit('change'); return; }
    const tmp = r.dir && path.join(r.dir, r.tmpFile);
    if (r.outputPath) {
      const p = path.parse(r.outputPath);
      r.file = this._freeName(path.join(p.dir, `${p.name}.markers.json`));
    } else {
      r.file = r.savedAt || tmp; // video unknown: keep the in-progress name (VOD Scout matches by length)
    }
    if (this._write(r, r.file)) {
      if (r.savedAt && r.savedAt !== r.file) fs.rm(r.savedAt, { force: true }, () => {});
      r.savedAt = r.file;
    } else {
      r.file = r.savedAt; // the backup copy is still there
    }
    this.emit('saved', { count: r.marks.length, chat: chatCount, file: r.file ? path.basename(r.file) : '' });
    this._finished(r);
    this.emit('change');
  }

  // Never write over an existing markers file: that chat log can't be made again.
  _freeName(file) {
    for (let n = 1; ; n++) {
      const f = n === 1 ? file : file.replace(/\.markers\.json$/, ` (${n}).markers.json`);
      if (!fs.existsSync(f)) return f;
      this._log('write', `${path.basename(f)} already exists — keeping it`);
    }
  }

  // For the Drive upload: the video, its markers file (if any) and the title to name them by.
  _finished(r) {
    this.emit('finished', {
      video: r.outputPath || null,
      markersFile: r.file && fs.existsSync(r.file) ? r.file : null,
      startedAt: r.startedAt,
      title: this.bestTitle(r),
      durationMs: r.activeMs,
      wasLive: r.wasLive,
    });
  }

  // When the stop happened while OBS was disconnected there's no outputPath:
  // take the video in the recording folder that was created closest to the start.
  _guessVideo(r) {
    if (!r.dir) return null;
    let best = null;
    try {
      for (const f of fs.readdirSync(r.dir)) {
        if (!VIDEO_EXT.has(path.extname(f).toLowerCase())) continue;
        const st = fs.statSync(path.join(r.dir, f));
        const born = st.birthtimeMs || st.ctimeMs;
        const diff = Math.abs(born - r.startedAt.getTime());
        if (diff < 120000 && (!best || diff < best.diff)) best = { f, diff };
      }
    } catch {}
    return best ? path.join(r.dir, best.f) : null;
  }

  // ---------- chat ----------

  // entry: { kind: 'chat'|'donation'|'subscription'|'system', nick, role, text, amount }
  // (shape of Chzzk._normalize). Ignored when not recording or the log is off.
  addChat(m) {
    const r = this.cur && !this.cur.done ? this.cur : null;
    if (!this.saveChat || !r || r.stopping) return;
    if (m.kind !== 'chat' && m.kind !== 'donation' && m.kind !== 'subscription') return; // no system/notice lines
    const text = String(m.text || '').slice(0, CHAT_MAX);
    if (!text && m.kind === 'chat') return;
    const item = {
      t: Math.round(this._elapsed(r) / 100) / 10, // 0.1 s; frozen while paused
      type: m.kind,
      nick: String(m.nick || '').slice(0, 60),
      role: m.role === 'streamer' || m.role === 'manager' ? m.role : 'viewer',
      text,
    };
    const amount = Number(m.amount);
    if (m.kind === 'donation' && Number.isFinite(amount) && m.amount !== null && m.amount !== '') item.amount = amount;
    if (m.platform === 'youtube') { item.platform = 'youtube'; if (m.amountText) item.amountText = String(m.amountText).slice(0, 30); } // Chzzk lines stay as they were
    r.chat.push(item);
    r.dirty = true;
  }

  // Chzzk chat connected / dropped. A drop of 10 s or more during a recording
  // becomes one { type: 'gap' } item so SkyEye knows chat is missing there.
  chatLink(up) {
    const was = this.chatUp;
    this.chatUp = !!up;
    const r = this.cur && !this.cur.done ? this.cur : null;
    if (!this.saveChat || !r) return;
    if (!up && was && !r.gap) r.gap = { t: this._elapsed(r) / 1000, at: new Date(), mono: now() };
    else if (up && r.gap) this._closeGap(r);
  }

  _closeGap(r, ending = false) {
    const g = r.gap;
    r.gap = null;
    if (!g || now() - g.mono < GAP_MIN_MS) return;
    const hm = (d) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;
    r.chat.push({ t: Math.round(g.t * 10) / 10, type: 'gap', text: `chat disconnected ${hm(g.at)}–${hm(new Date())}${ending ? ' (until the recording ended)' : ''}` });
    r.dirty = true;
  }

  // ---------- marks ----------

  async mark(label = '') {
    label = String(label || '').trim().slice(0, 200);
    if (!this.obs.connected) return { ok: false, reason: 'OBS not connected' };
    let st;
    try {
      st = await this.obs.call('GetRecordStatus');
    } catch (e) {
      return { ok: false, reason: e.message };
    }
    if (!st.outputActive) return { ok: false, reason: 'not recording' };
    let r = this.cur && !this.cur.done ? this.cur : null;
    if (!r) {
      await this._begin({ durationMs: st.outputDuration, paused: st.outputPaused, recover: true });
      r = this.cur;
    }
    this._resync(r, st);
    const m = { t: Math.round(this._obsT(r, st)) / 1000, label, created_at: iso(new Date(), false) };
    r.marks.push(m);
    this._save(r);
    this.emit('change');
    this.emit('mark', { index: r.marks.length - 1, t: m.t, part: r.part || 1, label }); // → /api/v1/events
    // into the video file too (Hybrid MP4, OBS 30.2+); failure is fine
    this.obs.call('CreateRecordChapter', label ? { chapterName: label } : {}).then(
      () => { if (r.chapters !== true) { r.chapters = true; this._save(r); } },
      () => { if (r.chapters == null) { r.chapters = false; this._save(r); } },
    );
    return { ok: true, t: m.t, count: r.marks.length };
  }

  setLabel(index, label) {
    const r = this.cur;
    const m = r?.marks[index];
    if (!m) throw new Error('마크를 찾을 수 없어요');
    m.label = String(label || '').trim().slice(0, 200);
    this._save(r);
    this.emit('change');
  }

  // ---------- file ----------

  _json(r) {
    const o = {
      format: 'vodscout-markers',
      version: this.saveChat ? 2 : 1,
      recording: {
        file: r.outputPath ? path.basename(r.outputPath) : null,
        started_at: iso(r.startedAt, true),
        duration: Math.round(this._elapsed(r) / 100) / 10,
        obs_chapters: r.chapters === true,
      },
      markers: r.marks,
    };
    if (this.saveChat) o.chat = r.chat;
    // only while the recording is in progress (so a restart of Allmind can pick the right clock up again); dropped when it ends
    if (!r.done) o.allmind = { part: r.part || 1, output: r.output, obs_offset: r.obsOffset ?? null, held_title: r.heldTitle || null, was_live: r.wasLive === true, video: r.outputPath || null, first_video: r.firstOutputPath || null };
    return o;
  }

  _save(r) {
    if (!r.marks.length && !r.chat.some((c) => c.type !== 'gap')) return; // nothing worth a file yet
    const target = r.done ? r.file : r.savedAt || (r.dir ? path.join(r.dir, r.tmpFile) : null);
    if (target && this._write(r, target)) {
      if (r.recovered && target === r.recovered.tmpPath) r.recovered.overwrote = true;
      r.savedAt = target;
      return;
    }
    // recording folder unknown or not writable: keep a copy in Allmind's data folder
    if (this.fallbackDir) {
      const fb = path.join(this.fallbackDir, r.tmpFile || `vodscout-markers-${stamp(r.startedAt)}.json`);
      if (this._write(r, fb)) { r.savedAt = fb; if (r.done) r.file = fb; }
    }
  }

  _write(r, file) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      const o = this._json(r);
      const chat = o.chat;
      if (chat) o.chat = '@@CHAT@@';
      let text = JSON.stringify(o, null, 2);
      // one chat item per line: keeps the file small and readable
      if (chat) text = text.replace('"@@CHAT@@"', () => (chat.length ? `[\n    ${chat.map((c) => JSON.stringify(c)).join(',\n    ')}\n  ]` : '[]'));
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, file);
      r.dirty = false;
      return true;
    } catch (e) {
      this._log('write', `${file}: ${e.message}`);
      return false;
    }
  }

  // ---------- helpers ----------

  _elapsed(r) {
    if (r.done || r.paused) return r.activeMs;
    return r.activeMs + (now() - r.runSince);
  }

  // Seconds into THIS part's video according to OBS. After a split OBS's outputDuration may keep counting from the start of
  // the whole output or start over (not known for sure), so the value at the cut is stored and taken off; if OBS's clock is
  // ever below that value it restarted → no offset.
  _obsT(r, st) {
    if (r.obsOffset == null) return this._elapsed(r); // right at a split, before the offset is known
    if (st.outputDuration < r.obsOffset - 1000) r.obsOffset = 0;
    return Math.max(0, st.outputDuration - r.obsOffset);
  }
  _resync(r, st) {
    r.activeMs = this._obsT(r, st);
    r.runSince = now();
    r.paused = !!st.outputPaused;
    if (this.streaming && !r.paused && !r.wasLive) { r.wasLive = true; r.sessionWasLive = true; r.dirty = true; }
    r.lastObsMs = st.outputDuration;
  }

  _log(what, msg) {
    console.log(`[markers] ${what}:`, msg?.message || msg);
  }

  status() {
    const r = this.cur;
    if (!r) return { obs: this.obs.connected, recording: false, count: 0, marks: [] };
    return {
      obs: this.obs.connected,
      recording: !r.done,
      paused: r.paused,
      part: r.done ? 0 : r.part || 1,
      elapsedMs: Math.round(this._elapsed(r)),
      count: r.marks.length,
      marks: r.marks,
      chapters: r.chapters,
      file: r.done && r.file ? path.basename(r.file) : null,
    };
  }
}

const p2 = (n) => String(n).padStart(2, '0');
function stamp(d) {
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
}
// local time with offset, e.g. 2026-10-16T20:00:03.120+09:00
function iso(d, ms) {
  const off = -d.getTimezoneOffset();
  const a = Math.abs(off);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}` +
    (ms ? '.' + String(d.getMilliseconds()).padStart(3, '0') : '') + `${off >= 0 ? '+' : '-'}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
}
