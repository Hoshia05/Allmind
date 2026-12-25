// 소리 확인 (sound check): record 15 s while off air, extract track 1 audio to a small .m4a
// so the streamer can hear how they sound on a phone without touching a real stream recording.
//
// Safety invariants:
//   - Only starts when OBS is connected and neither streaming nor recording (checked locally and live in OBS).
//   - Never deletes, moves, or renames the video file that OBS writes; only keeps the newest extracted .m4a.
//   - Never stops a recording after an abort (stream or external recording action) or after a restart.
//   - While active and not aborted, suppresses markers / chat / Drive / /api/v1 recording events.
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DURATION_MS = 15_000;
export const NO_SIGNAL_DB = -60;
export const CLIP_DB = -1;
const START_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 15_000;
const AUDIO_PREFIX = 'allmind-sound-check-';
const NO_SIGNAL_MSG = '소리가 거의 들어오지 않았어요 — 마이크가 꺼져 있는지 또는 입력 장치가 올바른지 확인해 주세요';

function defaultExtractAudio(ff, src, dst) {
  return new Promise((resolve, reject) => {
    const args = ['-y', '-v', 'error', '-i', src, '-map', '0:a:0', '-vn', '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-movflags', '+faststart', '-f', 'ipod', dst];
    execFile(ff, args, { windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err) return reject(new Error(String(stderr || err.message || err).trim().slice(0, 200)));
      resolve();
    });
  });
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

export class SoundCheck extends EventEmitter {
  constructor({
    obs,
    studio = null,
    bgmLoops,
    dataDir,
    durationMs = DURATION_MS,
    stopTimeoutMs = STOP_TIMEOUT_MS,
    isStreaming = () => false,
    isRecording = () => false,
    extractAudio = null,
    onPromote = null,
  } = {}) {
    super();
    this.obs = obs;
    this.studio = studio;
    this.bgmLoops = bgmLoops;
    this.dir = path.join(dataDir, 'sound-check');
    this.durationMs = durationMs;
    this.stopTimeoutMs = stopTimeoutMs;
    this.isStreaming = isStreaming;
    this.isRecording = isRecording;
    this.extractAudio = extractAudio || defaultExtractAudio;
    this.onPromote = onPromote;

    // Strictly in-memory: after a restart we cannot prove we started any running OBS recording.
    this.phase = 'idle'; // idle | starting | recording | stopping | extracting | done | aborted | error
    this.owns = false;
    this.weSentStop = false;
    this._preflight = false;
    this._startingRecord = false;
    this._sawStartingEvent = false;
    this._pendingStartedEvent = null;
    this._eventGen = 0;
    this._attemptSeq = 0;
    this._activeAttempt = 0;
    this.startedAt = 0;
    this.endsAt = 0;
    this.peakMul = 0;
    this.peakDb = null;
    this.levelStatus = null; // ok | no-signal | clipping | null
    this.message = '';
    this.obsFilePath = null;
    this.obsFileName = null;
    this._manifestPath = path.join(this.dir, 'manifest.json');
    this._ownedAudioFiles = new Set();
    const tracked = this._loadTrackedAudio();
    this._currentAudioFile = tracked.file;
    this.audioUpdatedAt = tracked.updatedAt;
    this.ffmpegMissing = false;

    this._startTimer = null;
    this._stopTimer = null;
    this._recordTimer = null;
    this._tickTimer = null;

    this._onRecordState = (e) => this._handleRecordState(e);
    this._onRecordFile = () => this._handleRecordFile();
    this._onStreamState = (e) => this._handleStreamState(e);
    this._onDisconnected = () => this._handleDisconnected();
    this._onMeters = (e) => this._handleMeters(e);

    obs.on('RecordStateChanged', this._onRecordState);
    obs.on('RecordFileChanged', this._onRecordFile);
    obs.on('StreamStateChanged', this._onStreamState);
    obs.on('disconnected', this._onDisconnected);
    obs.on('InputVolumeMeters', this._onMeters);
  }

  dispose() {
    this._activeAttempt = 0;
    this._clearTimers();
    this.obs.off('RecordStateChanged', this._onRecordState);
    this.obs.off('RecordFileChanged', this._onRecordFile);
    this.obs.off('StreamStateChanged', this._onStreamState);
    this.obs.off('disconnected', this._onDisconnected);
    this.obs.off('InputVolumeMeters', this._onMeters);
  }

  _isActiveAttempt(attemptId) {
    return this._activeAttempt === attemptId;
  }

  _loadTrackedAudio() {
    try {
      const raw = fs.readFileSync(this._manifestPath, 'utf8');
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || data.version !== 1) return { file: null, updatedAt: null };
      if (typeof data.file !== 'string' || !data.file || path.basename(data.file) !== data.file) {
        return { file: null, updatedAt: null };
      }
      if (data.file.includes('/') || data.file.includes('\\') || data.file === '..' || data.file === '.') {
        return { file: null, updatedAt: null };
      }
      const full = path.join(this.dir, data.file);
      const st = fs.lstatSync(full);
      if (!st.isFile() || st.isSymbolicLink()) return { file: null, updatedAt: null };
      this._ownedAudioFiles.add(full);
      return {
        file: full,
        updatedAt: typeof data.updatedAt === 'number' && Number.isFinite(data.updatedAt) ? data.updatedAt : Math.floor(st.mtimeMs),
      };
    } catch {
      return { file: null, updatedAt: null };
    }
  }

  _saveManifest(file, updatedAt) {
    const tmp = `${this._manifestPath}.part`;
    const payload = JSON.stringify({
      version: 1,
      file: path.basename(file),
      updatedAt,
    });
    fs.writeFileSync(tmp, payload, 'utf8');
    fs.renameSync(tmp, this._manifestPath);
  }

  _newAudioFile() {
    const id = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
    return path.join(this.dir, `${AUDIO_PREFIX}${id}.m4a`);
  }

  audioPath() {
    const p = this._currentAudioFile;
    return p && fs.existsSync(p) ? p : null;
  }

  isBusy() {
    return this.phase === 'starting' || this.phase === 'recording' || this.phase === 'stopping' || this.phase === 'extracting';
  }

  // True while this instance is starting or owns the recording and has not aborted or finished.
  // Callers must never stop a recording unless `this.owns` is true (set only after StartRecord resolves).
  suppressesObsRecord() {
    return (this.owns || this._startingRecord) && (this.phase === 'starting' || this.phase === 'recording' || this.phase === 'stopping');
  }

  _availability() {
    if (this.isBusy()) return { canStart: false, reason: '이미 소리 확인을 진행하는 중이에요' };
    if (!this.obs.connected) return { canStart: false, reason: 'OBS에 연결되어 있지 않아요' };
    if (this.isStreaming()) return { canStart: false, reason: '방송 중에는 소리 확인을 할 수 없어요' };
    if (this.isRecording()) return { canStart: false, reason: '녹화 중에는 소리 확인을 할 수 없어요' };
    return { canStart: true, reason: '' };
  }

  status() {
    const avail = this._availability();
    const audioReady = !!this.audioPath();
    const remainingMs = this.phase === 'recording' ? Math.max(0, this.endsAt - Date.now()) : 0;
    const ffmpeg = this.bgmLoops?.status?.().ffmpeg || null;
    return {
      phase: this.phase,
      canStart: avail.canStart,
      reason: avail.reason,
      remainingMs,
      durationMs: this.durationMs,
      peakDb: this.peakDb,
      levelStatus: this.levelStatus,
      message: this.message,
      obsFileName: this.obsFileName,
      audioReady,
      audioUrl: audioReady ? `/api/sound-check/audio?t=${this.audioUpdatedAt || 0}` : null,
      audioUpdatedAt: this.audioUpdatedAt,
      ffmpegMissing: this.ffmpegMissing || ffmpeg?.state === 'missing',
      ffmpeg,
    };
  }

  _emit() {
    this.emit('change', this.status());
  }

  _clearTimers() {
    if (this._stopTimer) { clearTimeout(this._stopTimer); this._stopTimer = null; }
    if (this._startTimer) { clearTimeout(this._startTimer); this._startTimer = null; }
    if (this._recordTimer) { clearTimeout(this._recordTimer); this._recordTimer = null; }
    if (this._tickTimer) { clearInterval(this._tickTimer); this._tickTimer = null; }
  }

  _computeLevel() {
    if (this.peakMul <= 0) {
      this.peakDb = null;
      this.levelStatus = 'no-signal';
      return NO_SIGNAL_MSG;
    }
    const db = round1(20 * Math.log10(this.peakMul));
    this.peakDb = Math.max(-100, db);
    if (this.peakDb <= NO_SIGNAL_DB) {
      this.levelStatus = 'no-signal';
      return NO_SIGNAL_MSG;
    }
    if (this.peakDb >= CLIP_DB) {
      this.levelStatus = 'clipping';
      return '소리가 너무 커서 찢어졌을 수 있어요 — 입력 볼륨을 조금 낮춰 주세요';
    }
    this.levelStatus = 'ok';
    return '정상적으로 소리가 들어왔어요';
  }

  async start() {
    // Synchronous guard before any await so concurrent taps from two devices cannot both start.
    const avail = this._availability();
    if (!avail.canStart) throw new Error(avail.reason);

    const attemptId = ++this._attemptSeq;
    this._activeAttempt = attemptId;
    const startGen = this._eventGen;
    this.phase = 'starting';
    this.owns = false;
    this.weSentStop = false;
    this._preflight = true;
    this._startingRecord = false;
    this._sawStartingEvent = false;
    this._pendingStartedEvent = null;
    this.peakMul = 0;
    this.peakDb = null;
    this.levelStatus = null;
    this.message = '녹화를 시작하는 중…';
    this.obsFilePath = null;
    this.obsFileName = null;
    this.ffmpegMissing = false;
    this._emit();

    // Verify live state directly against OBS (never trust button state or cached flags alone).
    let streamSt, recSt;
    try {
      [streamSt, recSt] = await Promise.all([
        this.obs.call('GetStreamStatus'),
        this.obs.call('GetRecordStatus'),
      ]);
    } catch {
      if (!this._isActiveAttempt(attemptId)) {
        throw new Error('소리 확인이 중단되었어요');
      }
      this._preflight = false;
      this._activeAttempt = 0;
      if (this.phase === 'starting') {
        this.phase = 'error';
        this.message = 'OBS 상태를 확인하지 못했어요';
        this._emit();
      }
      throw new Error(this.message || 'OBS 상태를 확인하지 못했어요');
    }

    if (!this._isActiveAttempt(attemptId)) {
      throw new Error('소리 확인이 중단되었어요');
    }
    this._preflight = false;
    if (this.phase !== 'starting' || this._eventGen !== startGen) {
      this._activeAttempt = 0;
      if (this.phase === 'starting') {
        this.phase = 'aborted';
        this.message = '확인 도중 방송 또는 녹화 상태가 바뀌어 중단했어요';
        this._emit();
      }
      throw new Error(this.message || '소리 확인이 중단되었어요');
    }
    if (typeof streamSt?.outputActive !== 'boolean' || typeof recSt?.outputActive !== 'boolean') {
      this._activeAttempt = 0;
      this.phase = 'error';
      this.message = 'OBS 상태를 확인하지 못했어요';
      this._emit();
      throw new Error(this.message);
    }
    if (streamSt.outputActive) {
      this._activeAttempt = 0;
      this.phase = 'idle';
      this.message = '';
      this._emit();
      throw new Error('방송 중에는 소리 확인을 할 수 없어요');
    }
    if (recSt.outputActive) {
      this._activeAttempt = 0;
      this.phase = 'idle';
      this.message = '';
      this._emit();
      throw new Error('녹화 중에는 소리 확인을 할 수 없어요');
    }

    // Ownership is NOT assumed until StartRecord succeeds without error.
    this._startingRecord = true;
    this._sawStartingEvent = false;
    this._pendingStartedEvent = null;
    this._startTimer = setTimeout(() => {
      if (!this._isActiveAttempt(attemptId) || this.phase !== 'starting') return;
      const hadStarted = !!this._pendingStartedEvent;
      this._activeAttempt = 0;
      this._startingRecord = false;
      this._sawStartingEvent = false;
      this._pendingStartedEvent = null;
      this.owns = false;
      this.phase = 'error';
      this.message = 'OBS가 녹화를 시작하지 않았어요';
      this._emit();
      if (hadStarted) {
        try { this.onPromote?.(); } catch {}
      }
    }, START_TIMEOUT_MS);
    this._startTimer.unref?.();

    try {
      await this.obs.call('StartRecord');
    } catch (e) {
      if (!this._isActiveAttempt(attemptId)) {
        throw new Error('소리 확인이 중단되었어요');
      }
      this._clearTimers();
      const hadStarted = !!this._pendingStartedEvent;
      this._activeAttempt = 0;
      this._startingRecord = false;
      this._sawStartingEvent = false;
      this._pendingStartedEvent = null;
      this.owns = false;
      this.phase = 'error';
      this.message = `녹화를 시작하지 못했어요 (${e.message})`;
      this._emit();
      if (hadStarted) {
        try { this.onPromote?.(); } catch {}
      }
      throw new Error(this.message);
    }

    if (!this._isActiveAttempt(attemptId)) {
      throw new Error('소리 확인이 중단되었어요');
    }
    this._startingRecord = false;
    this._sawStartingEvent = false;
    if (this.phase !== 'starting') {
      this._activeAttempt = 0;
      this._pendingStartedEvent = null;
      this.owns = false;
      throw new Error(this.message || '소리 확인이 중단되었어요');
    }

    this.owns = true;
    const pending = this._pendingStartedEvent;
    this._pendingStartedEvent = null;
    if (pending) {
      this._beginCountdown(pending.outputPath);
    }
    return this.status();
  }

  _beginCountdown(outputPath) {
    if (this._startTimer) { clearTimeout(this._startTimer); this._startTimer = null; }
    if (outputPath) {
      this.obsFilePath = outputPath;
      this.obsFileName = path.basename(outputPath);
    }
    this.phase = 'recording';
    this.startedAt = Date.now();
    this.endsAt = this.startedAt + this.durationMs;
    this.message = '15초 동안 말씀해 주세요';
    this._emit();

    this._recordTimer = setTimeout(() => this._stopRecording(), this.durationMs);
    this._recordTimer.unref?.();
    this._tickTimer = setInterval(() => {
      if (this.phase !== 'recording') return this._clearTimers();
      this._emit();
    }, 1000);
    this._tickTimer.unref?.();
  }

  async _stopRecording() {
    if (!this.owns || this.phase !== 'recording') return;
    this._clearTimers();
    this.weSentStop = true;
    this.phase = 'stopping';
    this.message = '녹화를 마치고 소리를 뽑는 중…';
    this._emit();

    this._stopTimer = setTimeout(() => this._stopFailed('OBS가 녹화를 멈추지 않았어요'), this.stopTimeoutMs);
    this._stopTimer.unref?.();
    try {
      await this.obs.call('StopRecord');
    } catch (e) {
      await this._stopFailed(`녹화를 멈추지 못했어요 (${e.message})`);
    }
  }

  // The stop didn't work: let go of the recording, and if OBS is still recording, hand it over as a normal one.
  async _stopFailed(message) {
    if (!this.owns || this.phase !== 'stopping') return;
    this._clearTimers();
    this._activeAttempt = 0;
    this.owns = false;
    this.weSentStop = false;
    this.phase = 'error';
    this.message = message;
    this._emit();
    let active;
    try { active = (await this.obs.call('GetRecordStatus'))?.outputActive !== false; } catch { active = this.obs.connected; }
    if (!active) return;
    if (this.phase === 'error' && this.message === message) {
      this.message = `${message} — 지금 녹화는 일반 녹화로 이어집니다`;
      this._emit();
    }
    try { this.onPromote?.(); } catch {}
  }

  _abort(message, { promote = false } = {}) {
    if (!this.owns && !this.isBusy()) return;
    this._clearTimers();
    this._activeAttempt = 0;
    this._preflight = false;
    this._startingRecord = false;
    this._sawStartingEvent = false;
    this._pendingStartedEvent = null;
    this.owns = false;
    this.weSentStop = false;
    this.phase = 'aborted';
    this.message = message;
    this._emit();
    if (promote) {
      try { this.onPromote?.(); } catch {}
    }
  }

  _handleStreamState({ outputState } = {}) {
    const s = String(outputState || '');
    const isStartOrReconnect = /STARTING$|STARTED$|RECONNECTING$|RECONNECTED$/.test(s);
    if (this._preflight) {
      this._eventGen += 1;
      const msg = isStartOrReconnect
        ? '방송이 시작되어 소리 확인을 중단했어요'
        : '확인 도중 방송 상태가 바뀌어 중단했어요';
      this._abort(msg, { promote: false });
      return;
    }
    if (isStartOrReconnect) {
      this._eventGen += 1;
      if (this._startingRecord) {
        const hadStarted = !!this._pendingStartedEvent;
        this._abort('방송이 시작되어 소리 확인을 중단했어요', { promote: hadStarted });
        return;
      }
      if (!this.owns) return;
      this._abort('방송이 시작되어 소리 확인을 중단했어요 — 지금 녹화는 일반 녹화로 이어집니다', { promote: true });
    }
  }

  _handleRecordFile() {
    if (this._startingRecord) {
      const hadStarted = !!this._pendingStartedEvent;
      this._eventGen += 1;
      this._abort(
        hadStarted
          ? '녹화 파일이 나뉘어 소리 확인을 중단했어요 — 지금 녹화는 일반 녹화로 이어집니다'
          : '다른 곳에서 녹화 상태가 바뀌어 소리 확인을 중단했어요',
        { promote: hadStarted },
      );
      return;
    }
    if (!this.owns) return;
    this._abort('녹화 파일이 나뉘어 소리 확인을 중단했어요 — 지금 녹화는 일반 녹화로 이어집니다', { promote: true });
  }

  _handleRecordState({ outputState, outputPath } = {}) {
    const s = String(outputState || '').replace('OBS_WEBSOCKET_OUTPUT_', '');
    this._eventGen += 1;

    if (this._preflight) {
      this._abort('다른 곳에서 녹화 상태가 바뀌어 소리 확인을 중단했어요', { promote: false });
      return;
    }

    // While StartRecord is still in flight, do NOT claim ownership yet.
    // Allow a single normal OBS STARTING -> STARTED sequence; buffer STARTED until StartRecord resolves.
    // Abort on any other state change or duplicate STARTING/STARTED.
    if (this._startingRecord) {
      if (s === 'STARTING' && !this._sawStartingEvent && !this._pendingStartedEvent) {
        this._sawStartingEvent = true;
      } else if (s === 'STARTED' && !this._pendingStartedEvent) {
        this._pendingStartedEvent = { outputPath };
      } else {
        const hadStarted = !!this._pendingStartedEvent;
        this._abort('다른 곳에서 녹화 상태가 바뀌어 소리 확인을 중단했어요', { promote: hadStarted });
      }
      return;
    }

    if (!this.owns) return;

    if (s === 'STARTED' && this.phase === 'starting') {
      this._beginCountdown(outputPath);
    } else if (s === 'PAUSED' || s === 'RESUMED') {
      this._abort('다른 곳에서 녹화를 조작해서 소리 확인을 중단했어요 — 지금 녹화는 일반 녹화로 이어집니다', { promote: true });
    } else if (s === 'STOPPING' && !this.weSentStop) {
      this._abort('다른 곳에서 녹화를 멈춰서 소리 확인을 중단했어요', { promote: false });
    } else if (s === 'STOPPED') {
      if (!this.weSentStop) {
        this._abort('다른 곳에서 녹화를 멈춰서 소리 확인을 중단했어요', { promote: false });
        return;
      }
      this._clearTimers();
      this.owns = false;
      this.weSentStop = false;
      if (outputPath) {
        this.obsFilePath = outputPath;
        this.obsFileName = path.basename(outputPath);
      }
      const levelMsg = this._computeLevel();
      this.phase = 'extracting';
      this.message = '소리 파일을 준비하는 중…';
      this._emit();
      this._extract(levelMsg).catch(() => {});
    }
  }

  _handleDisconnected() {
    if (this.phase === 'starting' || this.phase === 'recording' || this.phase === 'stopping') {
      this._clearTimers();
      this._activeAttempt = 0;
      this._preflight = false;
      this._startingRecord = false;
      this._sawStartingEvent = false;
      this._pendingStartedEvent = null;
      this.owns = false;
      this.weSentStop = false;
      this.phase = 'error';
      this.message = 'OBS 연결이 끊겨서 소리 확인을 중단했어요';
      this._emit();
    }
  }

  _handleMeters({ inputs } = {}) {
    if (this.phase !== 'recording' || !Array.isArray(inputs)) return;
    const micName = this.studio?.mic?.ok ? this.studio.mic.name : '';
    for (const inp of inputs) {
      if (micName && inp.inputName !== micName) continue;
      for (const ch of inp.inputLevelsMul || []) {
        const v = Number(ch?.[1] ?? 0);
        if (Number.isFinite(v) && v > this.peakMul) this.peakMul = v;
      }
    }
  }

  async _extract(levelMsg) {
    const src = this.obsFilePath;
    if (!src) {
      this.phase = 'error';
      this.message = 'OBS가 녹화 파일 이름을 알려 주지 않았어요';
      this._emit();
      return;
    }

    const ff = await this.bgmLoops?.ffmpeg?.();
    if (!ff) {
      this.ffmpegMissing = true;
      this.phase = 'error';
      this.message = '소리 파일로 바꾸려면 ffmpeg가 필요해요';
      this._emit();
      return;
    }

    fs.mkdirSync(this.dir, { recursive: true });
    const finalFile = this._newAudioFile();
    const partFile = finalFile + '.part';
    try {
      await this.extractAudio(ff, src, partFile);
      fs.renameSync(partFile, finalFile);
      const updatedAt = Math.floor(fs.statSync(finalFile).mtimeMs);
      this._saveManifest(finalFile, updatedAt);
      // Only remove a previous audio file explicitly created and tracked by this sound check.
      // Never scan or delete files by filename pattern or touch OBS's video file.
      const prevFile = this._currentAudioFile;
      this._ownedAudioFiles.add(finalFile);
      this._currentAudioFile = finalFile;
      if (prevFile && prevFile !== finalFile && this._ownedAudioFiles.has(prevFile)) {
        try { fs.rmSync(prevFile, { force: true }); } catch {}
        this._ownedAudioFiles.delete(prevFile);
      }
      this.audioUpdatedAt = updatedAt;
      this.ffmpegMissing = false;
      this.phase = 'done';
      this.message = levelMsg;
    } catch (e) {
      try { fs.rmSync(partFile, { force: true }); } catch {}
      this.phase = 'error';
      this.message = `소리를 뽑지 못했어요 (${e.message})`;
    }
    this._emit();
  }

  // Serves the newest extracted .m4a with Range support (required by iPad Safari & Android Chrome).
  // Never reads a path supplied by the client.
  handleAudioRequest(req, res) {
    const file = this.audioPath();
    if (!file) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: '아직 확인한 소리가 없어요' }));
      return;
    }
    let size;
    try {
      size = fs.statSync(file).size;
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: false, error: '소리 파일을 읽지 못했어요' }));
      return;
    }
    const headers = {
      'Content-Type': 'audio/mp4',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
      if (!m) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
        res.end();
        return;
      }
      let start = m[1] === '' ? 0 : Number(m[1]);
      let end = m[2] === '' ? size - 1 : Number(m[2]);
      if (m[1] === '' && m[2] !== '') {
        start = Math.max(0, size - Number(m[2]));
        end = size - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || end < start) {
        res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}` });
        res.end();
        return;
      }
      end = Math.min(end, size - 1);
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) });
      if (req.method === 'HEAD') { res.end(); return; }
      fs.createReadStream(file, { start, end }).pipe(res);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': String(size) });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file).pipe(res);
  }
}
