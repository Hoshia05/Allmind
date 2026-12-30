// Reads what OBS writes to its own log while it runs, for things obs-websocket doesn't tell us.
// For now: audio buffering. When a source stalls (an NDI source over a shaky network, cover art in a
// media file…), OBS adds audio buffering to keep in sync — and never gives it back until OBS restarts,
// so everything on stream sounds that much late (studio 2026-10-30: 960 ms after a network drop).
// Cheap: one fs.stat every 10 s while OBS is connected, reading only what was appended.
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const WARN_MS = 300; // below this nobody notices
// a WASAPI device dropped / came back (after PC sleep, or a device change); the lines written while OBS starts don't count
const AUDIO_RESET_RE = /(WASAPI.*(invalidated|re-?initializ))|(Device '.*' invalidated)/i;
const STARTUP_S = 15;
const logSeconds = (line) => { const m = /^(\d\d):(\d\d):(\d\d)/.exec(line); return m ? m[1] * 3600 + m[2] * 60 + Number(m[3]) : null; };
export const obsLogDir = () => process.env.ALLMIND_OBS_LOG_DIR
  || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'obs-studio', 'logs');

export class ObsLogWatch extends EventEmitter {
  constructor(obs) {
    super();
    this.file = null;
    this.pos = 0;
    this.state = { ms: 0, source: '', max: false, warn: false, audioReset: false };
    this.startedS = null; // time of day (s) of the log's first line
    obs.on('connected', () => this._pickFile());
    setInterval(() => { if (obs.connected) this._read(); }, 10000).unref?.();
  }

  status() { return this.state; }

  // the newest log file is the running OBS's
  _pickFile() {
    try {
      const dir = obsLogDir();
      const newest = fs.readdirSync(dir).filter((f) => f.endsWith('.txt'))
        .map((f) => ({ f: path.join(dir, f), t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t)[0]?.f || null;
      // only a new log file is a new OBS (which starts from zero) — a WebSocket reconnect of the same one keeps what we know
      if (newest !== this.file) {
        this.file = newest;
        this.pos = 0;
        this.startedS = null;
        if (this.state.ms || this.state.max || this.state.audioReset) {
          this.state = { ms: 0, source: '', max: false, warn: false, audioReset: false };
          this.emit('change', this.state);
        }
      }
    } catch { this.file = null; }
  }

  _read() {
    this._pickFile();
    if (!this.file) return;
    let size;
    try { size = fs.statSync(this.file).size; } catch { return; }
    if (size < this.pos) this.pos = 0;
    if (size === this.pos) return;
    let text = '';
    try {
      const fd = fs.openSync(this.file, 'r');
      const len = Math.min(size - this.pos, 4 * 1024 * 1024);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      fs.closeSync(fd);
      text = buf.toString('utf8');
    } catch { return; }
    this.pos = size;
    for (const line of text.split(/\r?\n/)) {
      const at = logSeconds(line);
      if (at !== null && this.startedS === null) this.startedS = this._firstLineS() ?? at;
      if (AUDIO_RESET_RE.test(line) && at !== null && (at - this.startedS + 86400) % 86400 > STARTUP_S) {
        if (!this.state.audioReset) {
          console.log(`[obs] audio device reset: ${line.slice(0, 200)}`);
          this.state = { ...this.state, audioReset: true };
          this.emit('change', this.state);
        }
        continue;
      }
      if (/Max audio buffering reached/.test(line)) {
        if (!this.state.max) {
          console.log('[obs] OBS maximum reached');
          this._set({ ...this.state, max: true });
        }
        continue;
      }
      const m = line.match(/total audio buffering is now (\d+) milliseconds(?: \(source: ([^)\r\n]*)\))?/);
      if (m) {
        const ms = Number(m[1]);
        if (ms !== this.state.ms) this._set({ ms, source: m[2] || this.state.source, max: this.state.max });
      }
    }
  }

  _firstLineS() {
    try {
      const fd = fs.openSync(this.file, 'r');
      const buf = Buffer.alloc(200);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      return logSeconds(buf.toString('utf8', 0, n));
    } catch { return null; }
  }

  _set({ ms, source, max }) {
    const warn = ms >= WARN_MS;
    if (ms > this.state.ms && ms > 0) console.log(`[obs] audio buffering is now ${ms} ms (source: ${source || '?'})${warn ? ': stream audio is that late until OBS restarts' : ''}`);
    this.state = { ms, source, max, warn, audioReset: this.state.audioReset };
    this.emit('change', this.state);
  }
}
