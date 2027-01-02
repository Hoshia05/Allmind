// Allmind — runs on the stream PC next to OBS.
// Serves the dashboard (open it from the main PC) and a small launcher /
// settings window that only works on the stream PC itself.
import { onObsReconnect } from './obsreconnect.js';
import { createReqIdDeduper } from './reqid.js';
import { createSseHub } from './sse.js';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { loadConfig, saveConfig, readAsset, configPath, ROOT, DATA_DIR, CONFIG_DIR, IS_EXE } from './config.js';
import { OBSClient } from './obs.js';
import { BGM } from './bgm.js';
import { DonationViewer, Interact, ProgramViewer, QUALITY } from './donation.js';
import { Chzzk, parseChannelId } from './chzzk.js';
import { ChzzkSession } from './chzzkofficial.js';
import { FrameFeed } from './feed.js';
import { ChzzkRemote } from './remote.js';
import { Studio } from './studio.js';
import { ObsPanel } from './obspanel.js';
import { Markers } from './markers.js';
import { writeLogBundle, redact, obsConfigDir } from './logbundle.js';
import { Soundboard } from './soundboard.js';
import { Google } from './google.js';
import { YouTubeGuard, fillTemplate } from './youtube.js';
import { YouTubeChat } from './ytchat.js';
import { ViewerCard } from './viewercard.js';
import { DriveUploader, safeName, parseFolderId, cleanMinRecordingSeconds } from './drive.js';
import { ChzzkOpen, cleanTags } from './chzzkopen.js';
import { loadState, saveState, flushState, onFlush, freezeState, configPath as cfgPath } from './config.js';
import * as backup from './backup.js';
import { Updater } from './update.js';
import { Tts } from './tts.js';
import { TodoList } from './todo.js';
import { ObsLogWatch } from './obslog.js';
import { Deck } from './deck.js';
import { Access, isSelf, cookieHeader, newDeckToken } from './access.js';
import { VTS } from './vts.js';
import { runPreflight } from './preflight.js';
import { StreamReports } from './report.js';
import * as win from './win.js';
import { stampTitles, trayPlan, settingsPlace } from './module-ui.js';
import { MODES, classify, allowed, modeOf, hostFor, proxyHeader, parseDnsName } from './netmode.js';
import { API_LEVEL, discover, createRegistry } from './modules.js';
import { createPublicPage } from './public-page.js';
import { ApiV1, normalizeAllowedScenes, publicChat } from './api.js';
import MODULE_LIST from './modules-list.js'; // null from source (discover modules/*/ at start); a static list in the exe

const VERSION = '0.61.4';
// Flags only (in the exe, argv[1] can be the exe path itself).
const args = new Set(process.argv.slice(1).filter((a) => a.startsWith('--')));
const config = loadConfig();
const PORT = config.server.port;
// Stable process exit status used by dev tooling to classify a port collision.
const EXIT_EADDRINUSE = 98;
// Remote-access mode (docs/plans/archive/remote-access.md): off / lan / tailscale, migrated on read from server.host.
let MODE = modeOf(config.server);

// ---------- logging (the exe has no console window) ----------
const LOG_MAX_BYTES = 5 << 20; // 5 MiB
const LOG_REOPEN_COOLDOWN_MS = 30000;
const LOG_QUEUE_MAX = 1000;
if (IS_EXE) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const logFile = path.join(DATA_DIR, 'allmind.log');
  let logBytes = 0;
  let out = null;
  let rotating = false;
  let logBrokenAt = 0;
  let pendingLines = [];
  const attachErrorHandler = (stream) => {
    stream.on('error', () => {
      // ENOSPC/write failures must never recurse into uncaughtException; retry reopening after cooldown
      if (out === stream) {
        out = null;
        logBrokenAt = Date.now();
      }
      try { stream.destroy(); } catch {}
    });
    return stream;
  };
  const openLog = () => {
    try {
      logBytes = fs.statSync(logFile).size;
      if (logBytes > LOG_MAX_BYTES) { fs.renameSync(logFile, logFile + '.old'); logBytes = 0; }
    } catch { logBytes = 0; }
    logBrokenAt = 0;
    try { out = attachErrorHandler(fs.createWriteStream(logFile, { flags: 'a' })); }
    catch { out = null; logBrokenAt = Date.now(); }
  };
  const rotateLogIfNeeded = () => {
    if (rotating || logBytes <= LOG_MAX_BYTES) return;
    rotating = true;
    const prev = out;
    out = null;
    logBytes = 0;
    let done = false;
    const reopen = () => {
      if (done) return;
      done = true;
      try { fs.renameSync(logFile, logFile + '.old'); } catch {}
      try { out = attachErrorHandler(fs.createWriteStream(logFile, { flags: 'a' })); logBrokenAt = 0; }
      catch { out = null; logBrokenAt = Date.now(); }
      const queued = pendingLines;
      pendingLines = [];
      rotating = false;
      for (const l of queued) {
        if (!out) break;
        logBytes += Buffer.byteLength(l);
        try { out.write(l); } catch { out = null; logBrokenAt = Date.now(); break; }
      }
    };
    if (!prev) { reopen(); return; }
    prev.once('close', reopen);
    prev.once('error', reopen);
    try { prev.end(); } catch { reopen(); }
  };
  openLog();
  for (const level of ['log', 'warn', 'error']) {
    console[level] = (...a) => {
      const line = `${new Date().toISOString()} ${level.toUpperCase()} ${a.join(' ')}\n`;
      if (rotating) {
        if (pendingLines.length < LOG_QUEUE_MAX) pendingLines.push(line);
        return;
      }
      if (!out && Date.now() - logBrokenAt >= LOG_REOPEN_COOLDOWN_MS) openLog();
      if (!out) return;
      logBytes += Buffer.byteLength(line);
      rotateLogIfNeeded();
      if (rotating) {
        if (pendingLines.length < LOG_QUEUE_MAX) pendingLines.push(line);
        return;
      }
      try { out?.write(line); } catch { out = null; logBrokenAt = Date.now(); }
    };
  }
  process.on('uncaughtException', (e) => console.error('uncaught', e.stack || e));
  process.on('unhandledRejection', (e) => console.error('unhandled', e?.stack || e));
}

function lanAddresses() {
  const ips = Object.values(os.networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
  // Home networks first (192.168.x / 10.x / 172.16-31.x), virtual adapters last.
  const score = (ip) => (/^192\.168\./.test(ip) ? 0 : /^10\./.test(ip) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return ips.sort((a, b) => score(a) - score(b)).map((ip) => `http://${ip}:${PORT}`);
}
const launcherUrl = () => `http://127.0.0.1:${PORT}/launcher`;
const openLauncher = () => win.openAppWindow(launcherUrl(), { width: 500, height: 820 });
const openDashboardHere = () => win.openAppWindow(`http://127.0.0.1:${PORT}/`, { width: 1500, height: 900 });

// ---------- single instance ----------
async function otherInstanceRunning() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/ping`, { signal: AbortSignal.timeout(1500) });
    const app = (await r.json()).app;
    return app === 'allmind';
  } catch {
    return false;
  }
}

function listen(server) {
  return new Promise((resolve, reject) => {
    const onErr = (e) => { server.off('listening', onOk); reject(e); };
    const onOk = () => { server.off('error', onErr); resolve(); };
    server.once('error', onErr);
    server.once('listening', onOk);
    server.listen(PORT, hostFor(MODE)); // off → 127.0.0.1, lan/tailscale → 0.0.0.0
  });
}

// ---------- HTTP plumbing ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.json': 'application/json; charset=utf-8' };

function readBody(req) {
  return new Promise((resolve) => {
    req.setEncoding('utf8');
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
}
// Static files: "no-cache" + an ETag from the content, so a reload (or a phone reconnecting) gets "304 not modified"
// instead of every script again; a new exe or Xylem pack changes the content and so the tag. (Hashing is far cheaper
// than sending: ~0.3 ms for app.js.)
function sendStatic(req, res, body, type, extra = {}) {
  const tag = `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 20)}"`;
  if (req.headers['if-none-match'] === tag) { res.writeHead(304, { ETag: tag, 'Cache-Control': 'no-cache' }); return res.end(); }
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache', ETag: tag, ...extra });
  res.end(body);
}
function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
// ---------- request guard (docs/plans/security.md) ----------
// Allmind is a web server that can drive OBS, the stream and Chzzk moderation, so it must only obey its own pages.
//  • Host must be an IP address, localhost or this PC's name: a site that points its own domain at this PC
//    (DNS rebinding) is refused, so it can't read answers either.
//  • A request that changes something (anything but GET/HEAD) carrying an Origin must come from Allmind's own
//    address — browsers always attach Origin when another site sends a request, so other web pages are refused.
//    Requests without Origin (Stream Deck plugin, scripts, curl) aren't from a web page and pass.
//  • GET /deck/<action> (Stream Deck "Website" keys) also does things, so an <img> on another site must not
//    trigger it: refused when the browser says the request came from another site (Sec-Fetch-Site).
// OAuth callbacks are top-level navigations back from Google/Naver and carry their own state check.
const ownNames = () => {
  const h = os.hostname().toLowerCase();
  return new Set(['localhost', h, `${h}.local`, ...(TS.name ? [TS.name] : []), ...((config.server?.allowedHosts || []).map((x) => String(x).toLowerCase()))]);
};
let OWN_NAMES = null;
// This PC's own Tailscale MagicDNS name (and tailnet IPs, for the settings card): `tailscale status --json` → Self.DNSName.
// Only this exact name joins the Host allow-list, never *.ts.net. Short timeout, never awaited by start-up; the CLI may be
// missing or off PATH (then nothing happens). Read-only, so it also runs in the dev harness.
const TS = { name: null, ips: [], at: 0, busy: null };
function refreshTailscale(maxAgeMs = 60000) {
  if (TS.busy) return TS.busy;
  if (TS.at && Date.now() - TS.at < maxAgeMs) return Promise.resolve(TS);
  const candidates = ['tailscale'];
  if (process.platform === 'win32') candidates.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe'));
  const tryOne = (i) => new Promise((resolve) => {
    if (i >= candidates.length) return resolve(null);
    execFile(candidates[i], ['status', '--json'], { timeout: 2000, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout) => {
      const r = parseDnsName(stdout || '');
      if (!err || r.name) return resolve(r);
      tryOne(i + 1).then(resolve);
    });
  });
  TS.busy = tryOne(0).then((r) => {
    const name = r?.name || null;
    if (name !== TS.name) { console.log(`[tailscale] ${name ? `this PC is ${name} (${(r.ips || []).join(', ')})` : 'no Tailscale name found'}`); OWN_NAMES = null; }
    Object.assign(TS, { name, ips: r?.ips || [], at: Date.now(), busy: null });
    return TS;
  }, () => { Object.assign(TS, { at: Date.now(), busy: null }); return TS; });
  return TS.busy;
}
function hostAllowed(hostHeader) {
  if (!hostHeader) return true; // HTTP/1.0 tools; browsers always send Host
  const name = String(hostHeader).replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  if (net.isIP(name) || name.endsWith('.localhost')) return true;
  OWN_NAMES ||= ownNames();
  if (OWN_NAMES.has(name)) return true;
  // this PC may have been renamed in Tailscale: look again (at most every 30 s), so the next request gets through
  if (name.endsWith('.ts.net')) refreshTailscale(30000);
  return false;
}
const blockedLog = new Map(); // reason → last log time (don't flood the log)
const BLOCKED_LOG_MAX = 500;
const BLOCKED_LOG_TTL_MS = 60 * 60 * 1000;
function noteBlocked(key, msg) {
  const now = Date.now();
  if (now - (blockedLog.get(key) || 0) <= 60000) return;
  blockedLog.delete(key);
  blockedLog.set(key, now);
  if (blockedLog.size > BLOCKED_LOG_MAX) {
    for (const [k, t] of blockedLog) {
      if (now - t > BLOCKED_LOG_TTL_MS || blockedLog.size > BLOCKED_LOG_MAX) blockedLog.delete(k);
      else break;
    }
  }
  console.log(msg);
}
function guard(req, url) {
  if (!hostAllowed(req.headers.host)) return `host ${req.headers.host}`;
  const m = req.method;
  if (m !== 'GET' && m !== 'HEAD') {
    const o = req.headers.origin;
    if (o !== undefined) {
      let oh = null;
      try { oh = new URL(o).host.toLowerCase(); } catch {}
      if (!oh || oh !== String(req.headers.host || '').toLowerCase()) return `origin ${o}`;
    }
  } else if (url.pathname.startsWith('/deck/') && url.pathname !== '/deck/events') {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return `deck from ${site}`;
  }
  return null;
}
// Which requests the optional PIN covers (only for devices other than the stream PC — see src/access.js):
// the API (minus OAuth callbacks, the PIN page's own calls and what OBS overlays use) and the pages that use it.
// Static files (scripts, styles, icons, overlay pages, the Stream Deck plugin download) hold nothing private.
// /deck/* is covered by config.deck.token instead.
// modules add their own pages (pinPage) and overlay channels (pinFree) when they load
const PIN_PAGES = new Set(['/', '/index.html', '/mark', '/mark.html', '/launcher', '/launcher.html']);
const PIN_FREE_API = new Set([
  '/api/ping', '/api/access', '/api/access/pair', '/api/google/callback', '/api/chzzk-open/callback',
]);
const PIN_FREE_PREFIX = [];
function normalizePath(p) {
  let decoded;
  try { decoded = decodeURIComponent(p); } catch { return null; }
  return path.posix.normalize(decoded.replace(/\/{2,}/g, '/'));
}
// /api/v1 has its own API token instead of the PIN (docs/contracts/auth.md)
const pinNeeded = (rawPath) => {
  const p = normalizePath(rawPath);
  if (p === null) return false;
  return p.startsWith('/api/v1/') ? false : p.startsWith('/api/') ? !PIN_FREE_API.has(p) && !PIN_FREE_PREFIX.some((x) => p.startsWith(x)) : PIN_PAGES.has(p);
};
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

// ---------- main ----------
async function main() {
  const server = http.createServer();
  const sockets = new Set();
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });

  // Bind first, so a second double-click just brings up the window.
  // MagicDNS name for the Host allow-list; retry with growing delay if Tailscale starts late after reboot.
  let tsRetryDelay = 1500;
  const scheduleTailscale = () => {
    setTimeout(async () => {
      await refreshTailscale(0);
      // no name yet: retry soon; a name can change while running, so keep looking afterwards too
      tsRetryDelay = TS.name ? 5 * 60000 : Math.min(120000, tsRetryDelay === 1500 ? 5000 : tsRetryDelay * 2);
      scheduleTailscale();
    }, tsRetryDelay).unref?.();
  };
  scheduleTailscale();
  for (let attempt = 0; ; attempt++) {
    try {
      await listen(server);
      break;
    } catch (e) {
      if (e.code !== 'EADDRINUSE') throw e;
      if (args.has('--restart') && attempt < 20) { await new Promise((r) => setTimeout(r, 250)); continue; }
      if (await otherInstanceRunning()) {
        openLauncher();
        setTimeout(() => process.exit(0), 500);
        return;
      }
      console.error(`[server] EADDRINUSE: port :${PORT} is already in use (exit ${EXIT_EADDRINUSE})`);
      await win.alertBox(`포트 ${PORT}을(를) 다른 프로그램이 쓰고 있어서 Allmind를 시작할 수 없어요.\n설정 파일의 server.port 값을 바꿔 주세요:\n${configPath()}`);
      process.exit(EXIT_EADDRINUSE);
    }
  }

  const obs = new OBSClient(config.obs);
  const bgm = new BGM(obs, config);
  const loopId = (id) => { id = String(id || ''); if (!bgm.tracks.has(id)) throw new Error('셋리스트에 없는 곡이에요'); return id; };
  bgm.loops.ffmpeg().catch(() => {}); // is ffmpeg here? (shown in the loop sheet)
  const viewer = new DonationViewer(obs, config);
  const interact = new Interact(config);
  const alertViewer = new DonationViewer(obs, config, 'alert');
  const remote = new ChzzkRemote(config);
  remote.fallbackChannelId = () => chzzk.channelId || config.chzzk?.channelId || null;
  // The program preview is a full-scene capture that changes every frame (game
  // footage), so it gets its own light, fixed settings instead of the 영도 quality.
  const program = new ProgramViewer(obs);
  const studio = new Studio(obs, { mic: config.sources.mic });
  const obsPanel = new ObsPanel(obs);
  const soundboard = new Soundboard(obs, config);
  const chzzk = new Chzzk(config);
  // 19+ broadcasts: the unofficial reader (fallback / opt-in only) asks again as the logged-in streamer through the dock.
  // The official Session reader never uses it.
  chzzk.dockGet = (url) => remote.request(url);

  // ---------- stream title (방송 준비), YouTube archive, Drive upload (docs/plans/google-archive.md) ----------
  const prep = loadState('prep', { title: '', category: null, tags: [], appliedAt: 0 });
  const prepIsFresh = () => Date.now() - (prep.appliedAt || 0) < 12 * 3600000;
  const prepFresh = () => (prep.title && prepIsFresh() ? prep.title : '');
  // separately typed YouTube title / file name (null = follow the template with the Chzzk title)
  const prepYt = () => (prep.ytTitle && prepIsFresh() ? prep.ytTitle : '');
  const prepFile = () => (prep.fileName && prepIsFresh() ? prep.fileName : '');
  // While live, Chzzk's own title is the truth (it may be edited there); before that, the panel's.
  const streamTitle = () => (chzzk.live?.isLive ? chzzk.live.title : '') || prepFresh() || chzzk.live?.title || chzzk.live?.category || '';
  const markers = new Markers(obs, { fallbackDir: path.join(DATA_DIR, 'markers'), saveChat: config.markers?.saveChat !== false, getTitle: streamTitle });
  // 할 일: the streamer's idea list (창고 / 오늘 / 한 것); changes go to every dashboard (sendAll is hoisted)
  const todo = new TodoList(markers);
  todo.on('change', (v) => sendAll('todo', v));
  const google = new Google(config);
  const chzzkOpen = new ChzzkOpen(config);
  // Chat, 후원, 구독 through CHZZK's official Open API Session whenever an Open API login works (docs/plans/chzzk-official.md);
  // chzzk.js falls back to the unofficial, login-less reader only without one (or when Stan switched on 비공식 연결 for 미션 후원).
  const chzzkSession = new ChzzkSession({ open: chzzkOpen });
  chzzk.attachOfficial(chzzkSession);
  // nickname popup: official profile + 관리 actions (임시 제한, 활동 제한, 숨기기, 공지); no 리모컨 dock involved
  const viewerCard = new ViewerCard({ chzzk, chzzkOpen, session: chzzkSession });
  let obsStreaming = false;
  let obsStreamStartedAt = 0;
  // The official API has no call for the own channel's live state: on-air and uptime come from OBS, title/category from 방송 설정
  chzzk.obsLive = () => ({ live: obsStreaming, startedAt: obsStreamStartedAt || null });
  let settingCache = { at: 0, v: null };
  chzzk.settingFn = async () => {
    if (!chzzkOpen.loggedIn()) return null;
    if (Date.now() - settingCache.at > 60000) settingCache = { at: Date.now(), v: await chzzkOpen.getSetting() };
    return settingCache.v;
  };
  chzzkOpen.on('change', () => chzzkSession.noteLogin());
  chzzkSession.start();
  let obsDebug = null; // OBS started with Allmind's remote-debugging option? (see checkObsDebug)
  let streamEndedAt = 0;      // a stream often restarts within minutes (studio 2026-10-30: 3 starts in 8 min)
  let streamReconnect = null; // { since } while OBS's stream output is reconnecting
  const obsAudio = new ObsLogWatch(obs); // audio buffering from OBS's own log (stream audio delay)
  obsAudio.on('change', (st) => {
    if (st.warn) reports?.problem('obsaudio', `OBS 소리가 ${st.ms}ms 늦게 나갔어요${st.source ? ` (${st.source} 때문)` : ''} — OBS를 다시 켜면 돌아와요`);
    stateChanged();
  });
  let preflightLast = null;
  let reports = null; // 방송 리포트 (src/report.js), set further down
  // platform events for modules (ctx.events): 'stream' (OBS's stream output started/stopped)
  const platformBus = new EventEmitter();
  const split = { busy: false, part: 1, last: null }; // 파트 나누기 (docs/plans/split.md)
  const youtube = new YouTubeGuard(google, config, { getTitle: () => prepFresh() || streamTitle(), getFullTitle: prepYt });
  // uploads wait while OBS streams or records, and 5 min after a stream ends (it may be restarted)
  // YouTube chat joins the dashboard chat list while a non-private YouTube broadcast is live
  const ytChat = new YouTubeChat(google, youtube, config);
  ytChat.on('chat', (list) => { chzzk.addExternal(list); for (const m of list) markers.addChat(m); });
  const drive = new DriveUploader(google, config, { busy: () => obsStreaming || markers.status().recording || Date.now() - streamEndedAt < 5 * 60000 });
  viewer.onUrl = (url) => interact.setSourceUrl(url);
  // Clicks need the 영도 source's URL from OBS. If it hasn't arrived (asked too
  // early, or OBS has nothing to give), ask again and say what's wrong.
  interact.needUrl = () => viewer.refreshInfo();
  interact.urlHint = () => {
    if (viewer.error && viewer.error !== 'not-set') return viewer.error;
    if (viewer.error === 'not-set') return '영도 소스 이름이 설정에 없어요';
    if (viewer.sourceOk && !viewer.url) return `OBS의 "${viewer.sourceName}" 소스에 URL이 비어 있어요 — 아래에서 영도 페이지를 직접 골라 주세요`;
    return null;
  };
  // "a 영도 is playing": its audio was loud in the last 20 s, or the 리모컨 says so
  let lastDonationSound = 0;
  setInterval(() => { if (bgm.levelDb() > -50) lastDonationSound = Date.now(); }, 250);
  interact.isVideoActive = () => Date.now() - lastDonationSound < 20000 || !!remote?.status().videoPlaying;
  // For the dashboard's auto tab switch: is a 영도 playing *right now*?
  // (the 리모컨's ■ button is the clearest signal; sound covers the rest,
  //  with a few seconds of grace so a quiet moment doesn't flip it back)
  let donationActive = false;
  let donationActiveSince = 0;
  bgm.holdWhile = () => !!remote.status().videoPlaying; // keep BGM paused while the 리모컨 shows a 영도
  const isDonationActive = () => !!remote.status().videoPlaying || Date.now() - lastDonationSound < 4000;
  const feeds = {
    donation: new FrameFeed({
      name: 'donation',
      grab: () => viewer.grab(),
      fps: (QUALITY[viewer.quality] || {}).fps || config.viewer.fps,
      idleFps: 1,
      parallel: (QUALITY[viewer.quality] || {}).parallel || config.viewer.parallel,
    }),
    // 도네 alerts animate: a smoother rate than a still page would need
    alert: new FrameFeed({ name: 'alert', grab: () => alertViewer.grab(), fps: 20, idleFps: 1, parallel: 2 }),
    // what's on stream; capped at 30 since a full-scene capture is the heaviest one
    program: new FrameFeed({ name: 'program', grab: () => program.grab(), fps: QUALITY[program.quality].fps, idleFps: 2, parallel: QUALITY[program.quality].parallel }),
  };

  // Frame-at-a-time viewers keep a feed running for a few seconds after
  // their last request (the stream viewers do that just by staying connected).
  const holds = {};
  function pollHold(which) {
    let h = holds[which];
    if (!h) {
      h = holds[which] = { seq: 0, frame: null, waiters: new Set(), unsub: null, timer: null };
    }
    if (!h.unsub) {
      h.unsub = feeds[which].subscribe((f) => {
        h.frame = f;
        h.seq++;
        for (const w of [...h.waiters]) w();
      });
    }
    clearTimeout(h.timer);
    h.timer = setTimeout(() => { h.unsub?.(); h.unsub = null; h.frame = null; }, 4000);
    return h;
  }

  // ---------- live state to the pages (Server-Sent Events) ----------
  const clients = new Set();
  const launcherClients = new Set(); // ?lite=1: receives state/ping/bye only, doesn't keep dashboard polling alive
  // The setlist can be hundreds of songs, so it isn't part of every state
  // update: it goes out as its own event, only when it actually changes.
  let moduleReg = null; // optional modules (src/modules.js), loaded before the first request
  const api = new ApiV1({ dataDir: DATA_DIR }); // /api/v1: token + the event stream's own client set (src/api.js)
  let tracksJson = '[]';
  const bgmState = () => {
    const { tracks, ...rest } = bgm.snapshot();
    const j = JSON.stringify(tracks);
    if (j !== tracksJson) {
      tracksJson = j;
      sendAll('tracks', j, { raw: true });
    }
    return rest;
  };
  const snapshot = () => ({
    obs: obs.status(),
    bgm: bgmState(),
    studio: studio.status(),
    obsPanel: obsPanel.status(),
    marks: markers.status(),
    split: { busy: split.busy, part: markers.part() || split.part, last: split.last },
    soundboard: soundboard.status(),
    donation: viewer.status(),
    interact: interact.status(),
    alertSource: alertViewer.status(),
    remote: remote.status(),
    chzzk: chzzk.status(),
    links: links(),
    program: program.status(),
    donationActive,
    google: google.status(),
    youtube: youtube.status(),
    ytChat: ytChat.status(),
    drive: drive.status(),
    chzzkOpen: chzzkOpen.status(),
    prep: { title: prep.title, category: prep.category, tags: prep.tags, appliedAt: prep.appliedAt, results: prep.results || null, ytTemplate: config.youtube?.titleTemplate || '{date} - {title}', fileTemplate: config.drive?.nameTemplate || '{date} - {title}' },
    obsStreaming,
    obsDebug,
    streamReconnect,
    obsAudio: obsAudio.status(),
    shortcuts: config.dashboard?.shortcuts === true,
    preflight: preflightLast ? { at: preflightLast.at, bad: preflightLast.bad, warn: preflightLast.warn } : null,
    reports: reports ? reports.summary() : null,
    modules: moduleReg ? moduleReg.info().map(({ id, name, version }) => ({ id, name, version })) : [],
    moduleState: moduleReg ? moduleReg.snapshot() : {},
  });
  // Top-right links: built from the connected channel. (Old configs carry
  // generic placeholder links to the Chzzk front page; those are dropped.)
  const PLACEHOLDER = new Set(['https://studio.chzzk.naver.com/', 'https://chzzk.naver.com/']);
  function links() {
    const id = chzzk.channelId;
    const own = id ? [
      { name: '치지직 스튜디오', url: `https://studio.chzzk.naver.com/${id}` },
      { name: '채팅 팝업', url: `https://chzzk.naver.com/live/${id}/chat`, popup: true },
      { name: '내 방송', url: `https://chzzk.naver.com/live/${id}` },
    ] : [];
    return [...own, ...(config.links || []).filter((l) => !PLACEHOLDER.has(l.url))];
  }
  const { sendAll, sendTo } = createSseHub({ clients });
  const { sendAll: sendLauncherAll, sendTo: sendLauncherTo } = createSseHub({ clients: launcherClients });
  let stateTimer = null;
  const stateChanged = () => {
    if (stateTimer) return;
    stateTimer = setTimeout(() => {
      stateTimer = null;
      if (!clients.size && !launcherClients.size) return;
      const st = snapshot();
      if (clients.size) sendAll('state', st);
      if (launcherClients.size) sendLauncherAll('state', st);
    }, 50);
  };
  obs.on('status', stateChanged);
  obs.on('connected', () => setTimeout(stateChanged, 300));
  bgm.on('change', stateChanged);
  bgm.on('pos', (p) => clients.size && sendAll('bgmpos', p));
  bgm.watching = () => clients.size > 0;
  interact.on('change', stateChanged);
  chzzk.on('change', stateChanged);
  remote.on('change', stateChanged);
  studio.on('change', stateChanged);
  markers.on('change', stateChanged);
  markers.on('finished', (rec) => drive.add({ ...rec, name: prepFile() }));
  markers.on('orphan', (rec) => drive.add(rec)); // an earlier recording found unfinished: named by its own title

  // ---------- 파트 나누기 (docs/plans/split.md): cut the recording and the YouTube archive here, go on in new ones ----------
  // Every split starts from scratch, so it works any number of times in one stream. Order: YouTube part N+1 is prepared (the
  // current one keeps running) → OBS cuts the file → part N ends / N+1 goes live. A failed YouTube step never stops the
  // recording cut (the recording can't be redone); a refused OBS cut throws the prepared broadcast away again.
  const splitRecording = async ({ title, ytTitle, fileName, mode }) => {
    if (split.busy) throw new Error('지금 나누는 중이에요');
    const recording = !!(markers.cur && !markers.cur.done);
    const ytOn = obsStreaming && youtube.enabled();
    if (!recording && !ytOn) throw new Error('녹화나 방송을 하고 있을 때만 나눌 수 있어요');
    title = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!title) throw new Error('다음 파트의 제목을 적어 주세요');
    ytTitle = String(ytTitle || '').replace(/\s+/g, ' ').trim().slice(0, 100) || null;
    fileName = safeName(String(fileName || '').replace(/\.(mp4|mkv|mov|flv|ts)$/i, '')) || null;
    split.busy = true;
    stateChanged();
    const t0 = Date.now();
    const out = { at: t0, from: markers.part() || split.part, title, file: null, youtube: null, error: null };
    try {
      markers.holdTitle(); // the part that ends keeps the name it has now, whatever Chzzk/방송 준비 say next
      let handle = null;
      if (ytOn) {
        try {
          handle = await youtube.prepareNext(youtube.titleFor(title, ytTitle));
          if (!handle) out.youtube = { ok: false, error: '지금 유튜브가 라이브가 아니라서 유튜브는 그대로 둬요' };
        } catch (e) { console.log(`[split] YouTube prepare failed: ${e.message}`); out.youtube = { ok: false, error: `유튜브 새 방송을 못 만들었어요 — 유튜브 아카이브는 한 덩어리로 가요${e.status ? ` (오류 ${e.status})` : ''}` }; }
      }
      if (recording) {
        try {
          if (mode === 'restart') {
            const finished = markers.waitFinished(20000); finished.catch(() => {});
            const prevPart = markers.part();
            await obs.call('StopRecord');
            await finished;
            await obs.call('StartRecord');
            for (let i = 0; i < 50 && !(markers.cur && !markers.cur.done); i++) await new Promise((r) => setTimeout(r, 200));
            if (!(markers.cur && !markers.cur.done)) throw new Error('OBS가 새 녹화를 시작하지 않았어요 — OBS에서 녹화를 직접 켜 주세요');
            markers.setPart(prevPart + 1);
          } else {
            const w = markers.waitSplit(8000); w.catch(() => {});
            try { await obs.call('SplitRecordFile'); } catch (e) { w.catch(() => {}); console.log(`[split] OBS refused SplitRecordFile: ${e.message} (code ${e.code})`); throw Object.assign(new Error(e.code ? `오류 ${e.code}` : '알 수 없는 오류'), { code: e.code, refused: true }); }
            await w;
          }
        } catch (e) {
          if (handle) await youtube.discard(handle);
          const err = new Error(e.refused
            ? `OBS가 녹화 파일 나누기를 받아 주지 않았어요 (${e.message}) — 아마 OBS 설정 → 출력 → 녹화의 "파일 자동 분할" 설정이 필요한 것 같아요. 아니면 아래 버튼으로 녹화를 껐다 켜서 나눌 수 있어요 (몇 초 비어요)`
            : /[가-힣]/.test(e.message) ? e.message : (console.log(`[split] OBS: ${e.message}`), `OBS가 요청을 받아 주지 않았어요${e.code ? ` (오류 ${e.code})` : ''}`));
          err.extra = e.refused && mode !== 'restart' ? { canRestart: true } : {};
          throw err;
        }
        out.file = markers.cur?.outputPath ? path.basename(markers.cur.outputPath) : null;
      }
      // the new part is named after what was typed (the part that ended already went to the Drive queue under its own name)
      Object.assign(prep, { title, ytTitle, fileName, appliedAt: Date.now() });
      saveState('prep', prep);
      markers.holdAs(title);
      split.part = (markers.part() || split.part) + (recording ? 0 : 1);
      if (handle) {
        try {
          const r = await youtube.cut(handle);
          out.youtube = r.live ? { ok: true, waitedMs: r.waited } : { ok: false, error: 'YouTube가 새 방송을 아직 라이브로 바꾸지 않았어요 — 잠시 뒤 상태를 봐 주세요' };
        } catch (e) { console.log(`[split] YouTube switch failed: ${e.message}`); out.youtube = { ok: false, error: `유튜브 방송을 바꾸다 막혔어요${e.status ? ` (오류 ${e.status})` : ''} — YouTube 스튜디오에서 확인해 주세요` }; }
      }
      out.part = split.part;
      api.emit('part', { part: split.part, previous: out.from, mode, recording });
      out.ms = Date.now() - t0;
      split.last = out;
      console.log(`[split] part ${out.from} → ${out.part} in ${out.ms} ms; youtube ${out.youtube ? (out.youtube.ok ? 'ok' : out.youtube.error) : '—'}`);
      return out;
    } catch (e) {
      out.error = e.message;
      split.last = out;
      throw e;
    } finally {
      split.busy = false;
      stateChanged();
    }
  };
  for (const x of [google, youtube, drive, chzzkOpen, ytChat]) x.on('change', stateChanged);
  for (const x of [youtube, drive]) x.on('toast', (t) => sendAll('toast', { long: true, ...t }));
  // OBS's own stream output (the Multi-RTMP plugin's outputs aren't visible over obs-websocket)
  const setStreaming = (active, startedAt = 0) => {
    markers.setStreaming(active);
    if (active === obsStreaming) {
      if (active && startedAt > 0) obsStreamStartedAt = startedAt;
      return;
    }
    obsStreaming = active;
    obsStreamStartedAt = active ? (startedAt > 0 ? startedAt : Date.now()) : 0;
    chzzk._poll().catch?.(() => {}); // on-air / uptime follow OBS right away in official mode
    api.emit('stream', { what: 'live', on: active });
    platformBus.emit('stream', active);
    youtube.onStreaming(active);
    if (active) {
      split.part = 1; split.last = null;
      reports?.start().catch((e) => console.warn('[report]', e.message));
      const t = new Date();
      chzzk.note(`— 방송 시작 ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')} —`);
      // the reminder: what was planned for tonight (or that nothing was picked yet)
      setTimeout(() => { if (obsStreaming && todo) sendAll('todo-start', todo.reminder()); }, 4000);
    } else {
      (reports ? reports.finish() : Promise.resolve()).catch((e) => console.warn('[report]', e.message))
        .finally(() => todo?.archive()); // the report counts what got done first
    }
    if (!active) { streamEndedAt = Date.now(); streamReconnect = null; setTimeout(() => drive.kick(), 5 * 60000 + 3000); }
    stateChanged();
  };
  obs.on('StreamStateChanged', (e) => {
    const s = String(e.outputState || '');
    if (/STOPPING$/.test(s)) reports?.stopping();
    // the network dropped: OBS keeps retrying on its own — say so everywhere, and note it in the report
    if (/RECONNECTING$/.test(s) && !streamReconnect) {
      streamReconnect = { since: Date.now() };
      console.log('[stream] connection lost — OBS is reconnecting');
      sendAll('toast', { text: '📡 방송 연결이 끊겨서 OBS가 다시 연결하는 중이에요', bad: true, long: true });
      stateChanged();
    }
    if (/RECONNECTED$/.test(s) && streamReconnect) {
      const sec = Math.round((Date.now() - streamReconnect.since) / 1000);
      streamReconnect = null;
      console.log(`[stream] reconnected after ${sec} s`);
      reports?.problem(`reconnect:${Date.now()}`, `방송 연결이 끊겼다가 ${sec}초 만에 다시 연결됐어요 (인터넷)`);
      sendAll('toast', { text: `📡 방송이 다시 연결됐어요 (${sec}초 끊김)`, long: true });
      stateChanged();
    }
    if (/STARTED$/.test(s)) { setStreaming(true); bgm.streamStarted(); }
    else if (/STOPPED$/.test(s)) setStreaming(false);
  });
  let obsSeenOnce = false;
  obs.on('connected', () => obs.call('GetStreamStatus').then(async (st) => {
    const firstConnect = !obsSeenOnce;
    obsSeenOnce = true;
    // outage vs websocket-only blip; a stream that began while the socket was down also releases the held BGM
    await onObsReconnect({ st, reports, bgm, wasStreaming: obsStreaming, firstConnect }).catch((e) => console.warn('[report]', e.message));
    setStreaming(!!st.outputActive, st.outputActive && Number(st.outputDuration) > 0 ? Date.now() - Number(st.outputDuration) : 0);
  }, () => {}));
  setTimeout(() => youtube.ensureReady('start').catch(() => {}), 20000);
  soundboard.on('change', stateChanged);
  markers.on('saved', ({ count, chat, file }) => {
    const parts = [];
    if (chat) parts.push(`💬 채팅 ${chat.toLocaleString('en-US')}개`);
    if (count) parts.push(chat ? `⭐ ${count}개` : `⭐ 마크 ${count}개`);
    sendAll('toast', { text: `${parts.join(' · ')} 저장됨${file ? ` — 영상과 함께 ${file} 도 올려 주세요` : ''}`, long: true });
  });
  // chat log for SkyEye: only live messages (not the history replayed on reconnect)
  chzzk.on('live-chat', (list) => { for (const m of list) markers.addChat(m); });
  // platform services modules share (ctx.services): Windows TTS, the VTube Studio client (on the main PC)
  const tts = new Tts();
  const vts = new VTS(config);
  vts.apply();
  // 방송 리포트 (src/report.js): one summary per stream; modules add sections (Xylem: the roulette spins)
  reports = new StreamReports({ obs, chzzk, youtube, markers, drive, todo });
  reports.on('change', () => stateChanged());
  reports.on('ready', () => sendAll('toast', { text: '📋 방송 리포트가 준비됐어요 — 위쪽 "방송 기록"에서 볼 수 있어요', long: true }));
  // Stream Deck & co.: GET /deck/<action> (see src/deck.js)
  const deck = new Deck({ config, bgm, soundboard, markers, todo });

  // ---------- /api/v1/events sources (docs/contracts/events.md); all event-driven, nothing polled ----------
  const v1Chat = (list) => { for (const m of list) { const e = publicChat(m); if (e) api.emit(e[0], e[1]); } };
  chzzk.on('live-chat', v1Chat); // live Chzzk lines only (no RECENT replay, no addExternal / 테스트 추첨 lines)
  ytChat.on('chat', v1Chat);
  let v1Recording = null;
  obs.on('RecordStateChanged', (e) => {
    const s = String(e.outputState || '');
    const on = /_STARTED$|_RESUMED$|_PAUSED$/.test(s) ? true : /_STOPPING$|_STOPPED$/.test(s) ? false : v1Recording;
    if (on !== v1Recording && on !== null) { v1Recording = on; api.emit('stream', { what: 'recording', on }); }
  });
  obs.on('connected', () => api.emit('stream', { what: 'obs', on: true }));
  obs.on('disconnected', () => api.emit('stream', { what: 'obs', on: false }));
  obs.on('CurrentProgramSceneChanged', ({ sceneName }) => api.emit('stream', { what: 'scene', scene: sceneName }));
  markers.on('mark', (m) => api.emit('mark', m));
  deck.onSignal = (s) => api.emit('deck-signal', s);
  const access = new Access(); // optional PIN for other devices (src/access.js)
  let chatWasUp = null;
  chzzk.on('change', () => {
    const up = chzzk.chatState === 'connected';
    if (up !== chatWasUp) { chatWasUp = up; markers.chatLink(up); }
  });
  studio.on('health', (h) => clients.size && sendAll('health', h));
  studio.wanted = () => clients.size > 0 || Object.values(feeds).some((f) => f.running);
  chzzk.on('chat', (list) => sendAll('chat', list));
  chzzk.on('chat-update', (m) => sendAll('chat-update', m));
  chzzk.on('chat-reset', () => sendAll('chat-history', []));
  chzzk.on('donations', (list) => sendAll('donations', list));
  chzzk.on('donation-read', (d) => sendAll('donation-read', d));
  chzzk.on('donations-reset', () => sendAll('donations-history', chzzk.donationList()));
  interact.on('skipped', (sel) => sendAll('toast', { text: '광고 스킵 완료', detail: sel }));
  setInterval(() => clients.size && sendAll('level', { db: bgm.levelDb(), active: bgm.autoActive, mic: studio.micDb(), obs: obsPanel.levels() }), 100);
  obsPanel.on('change', () => stateChanged());
  obsPanel.on('stream-failed', () => sendAll('toast', { text: '방송을 시작하지 못했어요 — OBS에서 오류를 확인해 주세요', bad: true, long: true }));
  setInterval(() => {
    const t = Date.now();
    if (clients.size) sendAll('ping', t);
    if (launcherClients.size) sendLauncherAll('ping', t);
  }, 15000);
  // Safety net: anything still "not found" is looked up again every 10 s while a dashboard is open —
  // OBS can finish loading after it said it was ready, or the owner adds/renames a source in OBS.
  // Costs nothing while everything is found.
  setInterval(() => {
    if (!clients.size || !obs.connected) return;
    let n = 0;
    if (bgm.sourceName && !bgm.sourceOk) { n++; bgm._onConnected().catch(() => {}); }
    if (soundboard.sourceName && !soundboard.sourceOk) { n++; soundboard._onConnected().catch?.(() => {}); }
    for (const v of [viewer, alertViewer]) if (v.sourceName && !v.sourceOk) { n++; v.refreshInfo().catch(() => {}); }
    if (!studio.mic.ok) { n++; studio._loadMic().catch(() => {}); }
    if (!studio.scenes.length) { n++; studio._loadScenes().catch(() => {}); }
    if (obsDebug === false) checkObsDebug(); // started OBS again from the settings window, or fixed by hand
    if (n) setTimeout(stateChanged, 1500);
  }, 10000).unref?.();
  setInterval(() => {
    let now = isDonationActive();
    // Same rule as the BGM auto-pause: a 영도 starts with a short alert, then a
    // few silent seconds before the video. Stay on the 영도 tab through that
    // gap (첫 알림 후 유지), instead of flicking back to 방송 화면 and again.
    if (!now && donationActive && Date.now() - donationActiveSince < (bgm.autoPause?.introHoldMs ?? 10000)) now = true;
    if (now !== donationActive) {
      donationActive = now;
      if (now) donationActiveSince = Date.now();
      console.log(`[app] 영도 ${now ? 'started' : 'ended'}`);
      stateChanged();
    }
  }, 250);
  viewer.onQuality = (p) => feeds.donation.setTarget(p.fps, p.parallel);
  program.onQuality = (p) => { feeds.program.setTarget(p.fps, p.parallel); stateChanged(); };

  // OBS-load guard: every mirror frame is rendered by OBS on the same GPU that
  // makes the stream. If OBS keeps skipping frames while mirrors run, lower
  // their frame rate; raise it again quickly once OBS is steady.
  // (uses the same 2-second OBS stats poll as the stream-health line)
  // Not every skip is ours: a heavy stinger makes OBS skip a few frames on
  // each transition, and an occasional single skip is noise. Reacting to those
  // used to ratchet the previews down to ~15 fps over a stream, so skips
  // during a scene transition are ignored, and a short dip needs to be real
  // (more than 2 frames and over 0.5% of the frames in that window).
  let prevStats = null;
  let steadySince = Date.now();
  let lastTransition = 0;
  for (const ev of ['SceneTransitionStarted', 'SceneTransitionEnded', 'SceneTransitionVideoEnded']) obs.on(ev, () => { lastTransition = Date.now(); });
  studio.on('stats', (st) => {
    const running = Object.values(feeds).some((f) => f.running);
    const now = Date.now();
    const cur = {
      skip: (st.renderSkippedFrames ?? 0) + (st.outputSkippedFrames ?? 0),
      ren: st.renderSkippedFrames ?? 0,
      total: (st.renderTotalFrames ?? 0) + (st.outputTotalFrames ?? 0),
    };
    const prev = prevStats;
    prevStats = running ? cur : null;
    if (!running || !prev) return;
    const dSkip = cur.skip - prev.skip;
    const dTotal = Math.max(1, cur.total - prev.total);
    const inTransition = now - lastTransition < 4000; // the 2 s window overlapped a transition
    if (dSkip > 2 && dSkip / dTotal > 0.005 && !inTransition) {
      const ren = (st.renderSkippedFrames ?? 0) - (prev.ren ?? 0);
      const why = ren >= dSkip - ren ? 'render' : 'encode';
      const fpsNow = Object.fromEntries(Object.entries(feeds).filter(([, f]) => f.running).map(([k, f]) => [k, f.stats().fps]));
      for (const f of Object.values(feeds)) { f.fpsCap = Math.max(15, Math.round(Math.min(f.fps, f.fpsCap) * 0.75)); f.guardWhy = why; }
      steadySince = now;
      console.log(`[guard] OBS skipped ${dSkip} of ${dTotal} frames (render ${ren}, encode ${dSkip - ren}) while mirrors ran at ${JSON.stringify(fpsNow)}, OBS cpu ${Math.round(st.cpuUsage ?? 0)}% → capped at ${feeds.program.fpsCap}`);
    } else if (now - steadySince >= 4000) {
      for (const f of Object.values(feeds)) if (f.fpsCap < f.fps) f.fpsCap = Math.min(f.fps, f.fpsCap + Math.max(5, Math.round(f.fpsCap * 0.25)));
      steadySince = now;
    }
  });
  setInterval(() => clients.size && sendAll('fps', { donation: feeds.donation.stats(), alert: feeds.alert.stats(), program: feeds.program.stats() }), 1000);

  // ---------- launcher helpers ----------
  // Firewall check runs PowerShell, so cache it (re-check at most once a minute).
  let fwCache = null;
  async function firewall(force = false) {
    if (force || !fwCache || Date.now() - fwCache.at > 60000) fwCache = { ...(await win.firewallStatus(PORT)), at: Date.now() };
    return fwCache;
  }

  // Cached: finding OBS reads the registry, and checking whether it runs
  // starts tasklist. Neither needs doing every few seconds; and when we're
  // connected to OBS it's obviously running.
  let obsExe = undefined;
  let runningCache = { at: 0, value: false };
  async function obsInfo() {
    if (obsExe === undefined || (!obsExe && Date.now() - (obsInfo.lastFind || 0) > 30000)) {
      obsExe = await win.findObs(config.obs.path);
      obsInfo.lastFind = Date.now();
    }
    const exe = obsExe;
    let running = obs.connected;
    if (!running) {
      if (Date.now() - runningCache.at > 8000) runningCache = { at: Date.now(), value: await win.isObsRunning() };
      running = runningCache.value;
    }
    let debugOn = false;
    try {
      debugOn = (await fetch(`http://127.0.0.1:${config.interact?.debugPort || 9222}/json/version`, { signal: AbortSignal.timeout(800) })).ok;
    } catch {}
    return { exe, running, debugOn };
  }

  // Was OBS started with Allmind's remote-debugging option? (영도 클릭 전달, 광고 넘기기, 치지직 리모컨)
  // null = don't know yet. Checked when OBS connects and, while false, by the 10-s re-check.
  async function checkObsDebug() {
    let on = false;
    try { on = (await fetch(`http://127.0.0.1:${config.interact?.debugPort || 9222}/json/version`, { signal: AbortSignal.timeout(800) })).ok; } catch {}
    if (on !== obsDebug) { obsDebug = on; if (!on && obs.connected) console.log('[obs] OBS was started without Allmind\'s options: no 클릭 전달 / 리모컨'); stateChanged(); }
  }
  obs.on('connected', () => setTimeout(checkObsDebug, 4000));
  obs.on('disconnected', () => { obsDebug = null; });

  // "OBS 다시 켜기": close OBS the normal way and start it again with the options — never while live.
  // If OBS crashed mid-stream (disconnected and freshly confirmed obs64.exe is gone), allow starting it remotely.
  // Single-flight guard shared by relaunchObs() and startObs() so concurrent clicks never close a freshly started OBS.
  let obsLaunchPromise = null;
  function singleObsLaunch(fn) {
    if (obsLaunchPromise) return obsLaunchPromise;
    obsLaunchPromise = Promise.resolve().then(fn).finally(() => { obsLaunchPromise = null; });
    return obsLaunchPromise;
  }

  function relaunchObs() {
    return singleObsLaunch(async () => {
      if (!obs.connected) {
        const freshlyRunning = await win.isObsRunning();
        runningCache = { at: Date.now(), value: freshlyRunning };
        if (!freshlyRunning) return _startObs();
      }
      if (obsStreaming || markers.status().recording) throw new Error('방송·녹화 중에는 OBS를 다시 켤 수 없어요 — 끝난 뒤에 눌러 주세요');
      await updater.assertIdle().catch(() => { throw new Error('방송·녹화 중에는 OBS를 다시 켤 수 없어요 — 끝난 뒤에 눌러 주세요'); });
      const info = await obsInfo();
      if (info.debugOn) { await checkObsDebug(); return { already: true }; }
      if (!info.exe) throw new Error('OBS가 어디 설치돼 있는지 몰라서 다시 켤 수 없어요 — 설정 창 → OBS에서 위치를 지정해 주세요');
      console.log("[obs] closing OBS to start it again with Allmind's options");
      if (!(await win.closeObs(25000, { exe: info.exe }))) throw new Error('OBS가 닫히지 않았어요 — OBS에 뜬 창이 있는지 확인하고 직접 닫은 뒤, 설정 창의 "OBS 시작"을 눌러 주세요');
      runningCache = { at: Date.now(), value: false };
      await new Promise((r) => setTimeout(r, 1500));
      return _startObs();
    });
  }

  function startObs() {
    return singleObsLaunch(_startObs);
  }

  async function _startObs() {
    const info = await obsInfo();
    if (info.running) throw new Error('OBS가 이미 실행 중이에요');
    if (!info.exe) throw new Error('OBS를 찾을 수 없어요 — 설정에서 OBS 위치를 지정해 주세요');
    if ((await win.launchObs(info.exe)).skipped) {
      runningCache = { at: Date.now(), value: true };
      throw new Error('OBS가 이미 실행 중이에요');
    }
    runningCache.at = 0;
    // Confirm it actually came up (it can take a while on first launch).
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 500));
      if (await win.isObsRunning()) {
        runningCache = { at: Date.now(), value: true };
        console.log('[obs] running');
        return { started: true };
      }
    }
    console.log('[obs] did not appear within 15s');
    throw new Error(`OBS가 켜지지 않았어요 (${info.exe}). 설정 폴더의 data\\allmind.log를 보내 주세요`);
  }

  function restart() {
    console.log('[app] restarting');
    const self = IS_EXE ? [] : [process.argv[1]];
    const passOn = [...args].filter((a) => a !== '--restart' && a !== '--minimized');
    server.close();
    for (const s of sockets) s.destroy();
    flushState(); // before the new process reads it
    spawn(process.execPath, [...self, ...passOn, '--restart'], { detached: true, stdio: 'ignore', cwd: ROOT, windowsHide: true }).unref();
    setTimeout(() => { flushState(); process.exit(0); }, 100);
  }

  function quit() {
    console.log('[app] quit');
    sendAll('bye', {});
    sendLauncherAll('bye', {});
    flushState();
    setTimeout(() => { flushState(); process.exit(0); }, 200);
  }

  // In-app updater: the downloaded Allmind-X.Y.Z.exe takes over (like restart(), with another exe).
  const updater = new Updater({
    config,
    version: VERSION,
    obs,
    isExe: IS_EXE,
    launch: (file) => {
      console.log(`[app] updating — starting ${file}`);
      const passOn = [...args].filter((a) => a !== '--restart' && a !== '--minimized');
      server.close();
      for (const s of sockets) s.destroy();
      flushState();
      spawn(file, [...passOn, '--restart'], { detached: true, stdio: 'ignore', cwd: path.dirname(file), windowsHide: true }).unref();
      setTimeout(() => { flushState(); process.exit(0); }, 100);
    },
  });

  // ---------- 방송 전 점검 (src/preflight.js) ----------
  let preflightBusy = null;
  // OBS's start time (a PowerShell call) only changes when OBS restarts, i.e. on a new connection
  let obsStarted = null;
  obs.on('connected', () => { obsStarted = null; });
  const obsStartedAt = () => (obsStarted ??= win.obsStartTime().catch(() => { obsStarted = null; return null; }));
  async function preflight() {
    if (preflightBusy) return preflightBusy;
    preflightBusy = runPreflight({
      obs, config, obsInfo, obsStreaming: () => obsStreaming, obsStartedAt,
      bgm, soundboard, viewer, studio, chzzk, chzzkOpen, remote, google, youtube, drive, vts, obsAudio, update: () => updater.state(),
      vtsPlace: moduleReg ? settingsPlace(moduleReg.windows(), 'vts') : '',
    }).then((r) => { preflightLast = r; stateChanged(); return r; }).finally(() => { preflightBusy = null; });
    return preflightBusy;
  }
  obs.on('connected', () => setTimeout(() => preflight().catch(() => {}), 8000));
  setInterval(() => { if (clients.size && !obsStreaming && obs.connected) preflight().catch(() => {}); }, 10 * 60000).unref();

  function countMusic(folder) {
    const exts = config.bgm.extensions.map((e) => e.toLowerCase());
    let n = 0;
    const walk = (d, depth) => {
      if (depth > 6 || n > 5000) return;
      let entries = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.isDirectory()) walk(path.join(d, e.name), depth + 1);
        else if (exts.includes(path.extname(e.name).toLowerCase())) n++;
      }
    };
    if (!folder || !fs.existsSync(folder)) return null;
    walk(folder, 0);
    return n;
  }

  // ---------- API ----------
  // Dedupe retried mark/split requests from slow lines using a bounded request-id cache.
  const dedupeReqId = createReqIdDeduper();
  const routes = {
    // 🔁 무한 루프 (bgmloop.js) — a track id is a path inside the music folder, so only setlist ids are accepted
    'POST /api/bgm/loop/detect': (b) => bgm.loops.detect(loopId(b.id)),
    'POST /api/bgm/loop/save': async (b) => { const id = loopId(b.id); const v = await bgm.loops.save(id, b); bgm.loopChanged(id); return { loop: v }; },
    'POST /api/bgm/loop/enable': (b) => { const id = loopId(b.id); const v = bgm.loops.setEnabled(id, !!b.on); bgm.loopChanged(id); return { loop: v }; },
    'POST /api/bgm/loop/remove': (b) => { const id = loopId(b.id); const r = bgm.loops.remove(id); bgm.loopChanged(id); return r; },
    'POST /api/bgm/loop/ffmpeg': () => bgm.loops.downloadFfmpeg(),
    'POST /api/bgm/toggle': (b) => (typeof b?.playing === 'boolean' ? (b.playing ? bgm.play() : bgm.pause()) : bgm.toggle()),
    'POST /api/bgm/next': () => bgm.next(),
    'POST /api/bgm/prev': () => bgm.prev(),
    'POST /api/bgm/select': (b) => bgm.select(b.id),
    'POST /api/bgm/seek': (b) => bgm.seek(b.ms),
    'POST /api/bgm/volume': (b) => bgm.setVolume(b.db),
    'POST /api/bgm/mode': (b) => bgm.setPlayMode(b.mode),
    'POST /api/bgm/move': (b) => bgm.move(b.id, b.index),
    'POST /api/bgm/rescan': () => bgm.rescan(),
    'POST /api/bgm/create-source': async () => ({ scene: await bgm.createSource() }),
    'POST /api/autopause': (b) => bgm.setAutoPause(b),
    'POST /api/donation/click': (b) => interact.click(b.x, b.y, viewer.size),
    'POST /api/donation/hover': (b) => interact.hover(b.x, b.y, viewer.size),
    'POST /api/donation/wheel': (b) => interact.wheel(b.x, b.y, b.deltaY, viewer.size),
    'POST /api/donation/skip': async () => ({ skipped: await interact.skipAd() }),
    'POST /api/donation/autoskip': (b) => interact.setAutoSkip(b.on),
    'POST /api/donation/target': (b) => interact.setMatch(b.match),
    'POST /api/donation/refresh': () => viewer.refresh(),
    'POST /api/donation/quality': (b) => viewer.setQuality(b.quality),
    'POST /api/program/quality': (b) => program.setQuality(b.quality),
    'POST /api/chzzk/channel': (b) => chzzk.setChannel(b.channel),
    'POST /api/remote/skip': () => remote.skip(),
    'POST /api/remote/pause': (b) => (typeof b?.paused === 'boolean' ? remote.setPaused(b.paused) : remote.togglePause()),
    'POST /api/remote/stop': () => remote.stopVideo(),
    'POST /api/remote/donation-active': (b) => remote.setDonationActive(b.type, b.active),
    'POST /api/remote/donations': async () => ({ donations: await remote.refreshDonations() }),
    'POST /api/scene': (b) => studio.setScene(String(b.name || '')),
    'POST /api/mark/label': (b) => markers.setLabel(Number(b.index), b.label),
    'POST /api/sb/play': (b) => soundboard.play(String(b.id || '')),
    'POST /api/sb/stop': () => soundboard.stop(),
    'POST /api/sb/volume': (b) => soundboard.setVolume(b.db),
    'POST /api/sb/create-source': async () => ({ scenes: await soundboard.createSource() }),
    'POST /api/mic/toggle': async (b) => ({ muted: typeof b?.muted === 'boolean' ? await studio.setMicMuted(b.muted) : await studio.toggleMic() }),
    // OBS controls (docs/plans/archive/obs-controls.md)
    'POST /api/obs/output': (b) => obsPanel.output(String(b.what || ''), String(b.action || '')),
    'POST /api/obs/item': (b) => obsPanel.toggleItem(String(b.scene || ''), String(b.source || ''), b.on),
    'POST /api/obs/mute': (b) => obsPanel.setMute(String(b.name || ''), !!b.muted),
    'POST /api/obs/volume': (b) => obsPanel.setVolume(String(b.name || ''), b.db),
    'POST /api/obs/pins': (b) => obsPanel.setPins(b || {}),
    'GET /api/obs/catalog': () => obsPanel.catalog(),
    'POST /api/record/split': async (b) => ({ split: await dedupeReqId(b.reqId, () => splitRecording({ title: b.title, ytTitle: b.ytTitle, fileName: b.fileName, mode: b.mode === 'restart' ? 'restart' : 'split' })) }),
    'POST /api/chzzk/donation-read': (b) => chzzk.markRead(b.key, b.read !== false),
    'POST /api/chzzk/donations-read-all': () => chzzk.markAllRead(),
    'GET /api/update': () => updater.state(),

    // 방송 준비: one title for Chzzk, the YouTube archive and the Drive file name
    'POST /api/prep/load': async () => {
      if (chzzkOpen.loggedIn()) {
        try { return { from: 'chzzk', ...(await chzzkOpen.getSetting()), ytTitle: prepYt(), fileName: prepFile() }; } catch (e) { return { from: 'local', ...prepView(), warn: e.message }; }
      }
      return { from: 'local', ...prepView() };
    },
    'POST /api/prep/categories': async (b) => {
      if (!chzzkOpen.configured()) throw new Error('치지직 연동을 설정하면 카테고리를 검색할 수 있어요');
      return { items: await chzzkOpen.searchCategory(String(b.q || '').trim()) };
    },
    'POST /api/prep/apply': (b) => dedupeReqId(b.reqId, async () => {
      const title = String(b.title || '').trim().slice(0, 100);
      if (!title) throw new Error('제목을 적어 주세요');
      const category = b.category && b.category.categoryId ? { categoryType: b.category.categoryType, categoryId: b.category.categoryId, categoryValue: b.category.categoryValue } : null;
      const tags = cleanTags(b.tags);
      const ytTitle = String(b.ytTitle || '').replace(/\s+/g, ' ').trim().slice(0, 100) || null; // empty = automatic
      const fileName = safeName(String(b.fileName || '').replace(/\.(mp4|mkv|mov|flv|ts)$/i, '')) || null;
      // "유튜브 제목·녹화 파일 이름도 같이 바꾸기" off (the default mid-stream): only Chzzk changes; the recording in
      // progress keeps the name it has now (held before Chzzk shows the new title)
      // "적용하면서 ✂ 여기서 나누기": the new title starts the next part (recording + YouTube archive), see splitRecording()
      const doSplit = b.split === true;
      const sync = doSplit || b.sync !== false;
      const held = doSplit ? markers.holdTitle() : sync ? (markers.releaseTitle(), null) : markers.holdTitle(); // (before Chzzk shows the new title)
      if (sync && !doSplit) Object.assign(prep, { ytTitle, fileName });
      if (doSplit) Object.assign(prep, { category, tags }); else Object.assign(prep, { title, category, tags, appliedAt: Date.now() });
      const results = {};
      if (chzzkOpen.loggedIn()) {
        try { await chzzkOpen.setSetting({ title, category, tags }); results.chzzk = { ok: true }; } catch (e) { results.chzzk = { ok: false, error: e.message }; }
      } else results.chzzk = { skipped: true, error: '치지직 연동 안 됨 (설정 창에서 로그인)' };
      if (doSplit) {
        try { results.split = { ok: true, ...(await splitRecording({ title, ytTitle, fileName, mode: 'split' })) }; } catch (e) { results.split = { ok: false, error: e.message, canRestart: !!e.extra?.canRestart }; }
        results.youtube = results.split.ok ? (results.split.youtube || { skipped: true, error: 'YouTube 아카이브 연동 안 됨' }) : { skipped: true, error: '나누지 못해서 그대로 둬요' };
      } else if (!sync) results.youtube = { skipped: true, error: '그대로 둬요 (같이 바꾸기 꺼짐)' };
      else if (youtube.enabled()) {
        try { const r = await youtube.setTitle(title, ytTitle); results.youtube = { ok: true, title: r.title }; } catch (e) { results.youtube = { ok: false, error: e.message }; }
      } else results.youtube = { skipped: true, error: 'YouTube 아카이브 연동 안 됨' };
      const nameFor = (t) => safeName(fillTemplate(config.drive?.nameTemplate || '{date} - {title}', { date: new Date(), title: safeName(t) }));
      const recording = !!(markers.cur && !markers.cur.done);
      if (doSplit) results.file = results.split.ok ? { ok: true, name: fileName || nameFor(title), longest: false } : { skipped: true, error: '나누지 못해서 그대로 둬요' };
      else if (!sync) results.file = { skipped: true, error: prepFile() ? `그대로 둬요: ${prepFile()}.mp4` : held ? `그대로 둬요 — 지금 녹화는 이 이름으로 올려요: ${nameFor(held)}.mp4` : '그대로 둬요' };
      else results.file = { ok: true, name: fileName || nameFor(title), longest: !fileName && recording };
      prep.results = results;
      saveState('prep', prep);
      setTimeout(() => chzzk._poll().catch?.(() => {}), 1500); // show the new title soon
      return { results };
    }),

    'POST /api/drive/rename': (b) => drive.rename(b.id, b.name),
    'POST /api/drive/retry': (b) => drive.retry(b.id),
    'POST /api/drive/queue-skipped': (b) => drive.queueSkipped(b.id),
    'POST /api/drive/remove': (b) => drive.remove(b.id),

    'POST /api/todo/add': (b) => todo.add(b),
    'POST /api/todo/update': (b) => todo.update(String(b.id || ''), b.patch || {}),
    'POST /api/todo/remove': (b) => todo.remove(String(b.id || '')),
    'POST /api/todo/check': (b) => todo.check(String(b.id || ''), !!b.done),
    'POST /api/preflight': () => preflight(),
    'POST /api/youtube/adopt': () => youtube.adoptLive(),
    'POST /api/obs/relaunch': () => relaunchObs(),
    'POST /api/chat/clear': () => { chzzk.clearChat(); },
    'POST /api/chat/reconnect': () => chzzk.reconnect(),
    'POST /api/report': (b) => ({ report: reports.view(b.id ? String(b.id) : null), ...reports.summary() }),
    'POST /api/report/seen': (b) => reports.markSeen(String(b.id || '')),
    // 상단 고정 / 메시지 삭제 / 채팅 운영자 / 임시 제한 / 활동 제한 from the viewer card
    'POST /api/chzzk/act': (b) => viewerCard.act(String(b.action || ''), b.uid, b.msgId),
    'POST /api/chat/send': async (b) => {
      if (!chzzkOpen.status().loggedIn) throw new Error('채팅을 보내려면 방송 PC 설정 창에서 치지직 연동 로그인을 해 주세요');
      return chzzkOpen.sendChat(b.message);
    },
    // ---------- VTube Studio ----------
    'POST /api/vts/connect': (b) => {
      const v = { enabled: !!b.enabled, host: String(b.host ?? config.vts?.host ?? '').trim().slice(0, 100) };
      saveConfig({ vts: v });
      config.vts = { ...(config.vts || {}), ...v };
      vts.apply();
      return { vts: vts.status() };
    },
    'POST /api/vts/reconnect': () => { vts.reconnect(); return { vts: vts.status() }; },
    'POST /api/vts/forget': () => { vts.forget(); return { vts: vts.status() }; },
    'GET /api/vts/expressions': async () => ({ expressions: await vts.expressions() }),
    'POST /api/vts/expression': async (b) => { await vts.setExpression(b.file, b.active); return { expressions: await vts.expressions() }; },
    'GET /api/vts/hotkeys': async () => ({ hotkeys: await vts.hotkeys() }),
  };
  const SECRET_MASK = '••••••••';
  const chzzkRedirect = () => `http://localhost:${PORT}/api/chzzk-open/callback`;
  function linksView() {
    return {
      google: { clientId: config.google?.clientId || '', clientSecret: config.google?.clientSecret ? SECRET_MASK : '', redirect: `http://127.0.0.1:${PORT}/api/google/callback`, ...google.status() },
      chzzk: { clientId: config.chzzkOpen?.clientId || '', clientSecret: config.chzzkOpen?.clientSecret ? SECRET_MASK : '', redirect: chzzkRedirect(), ...chzzkOpen.status(), reader: chzzk.readerStatus() },
      youtube: { enabled: config.youtube?.enabled !== false, titleTemplate: config.youtube?.titleTemplate || '{date} - {title}', privacy: youtube.privacy(), chat: config.youtube?.chat !== false, ...youtube.status() },
      drive: { folder: config.drive?.folder || '', enabled: config.drive?.enabled !== false, nameTemplate: config.drive?.nameTemplate || '{date} - {title}', maxMbps: config.drive?.maxMbps || 0, ...drive.status() },
    };
  }
  // The browser comes back here after the Google / CHZZK login page (this PC only).
  async function oauthCallback(req, res, url, which) {
    const page = (ok, msg) => {
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><meta charset="utf-8"><title>Allmind</title><body style="font:16px sans-serif;background:#070b0c;color:#dcefec;display:grid;place-items:center;height:90vh;margin:0"><div style="text-align:center"><div style="font-size:42px">${ok ? '✅' : '⚠️'}</div><p>${msg.replace(/</g, '&lt;')}</p><p style="color:#7b9b9a">이 창은 닫아도 돼요.</p></div>`);
    };
    if (!isLocal(req)) return page(false, '방송 PC에서만 로그인할 수 있어요');
    const q = Object.fromEntries(url.searchParams);
    try {
      if (which === 'google') {
        const r = await google.callback(q);
        if (r.next) { // YouTube is done, now the Drive consent (Google won't take both in one)
          stateChanged();
          res.writeHead(302, { Location: r.next });
          return res.end();
        }
      } else await chzzkOpen.callback(q);
      stateChanged();
      page(true, which === 'google' ? `Google에 로그인했어요${google.auth?.account ? ` (${google.auth.account})` : ''}` : `치지직에 로그인했어요${chzzkOpen.auth?.channelName ? ` (${chzzkOpen.auth.channelName})` : ''}`);
    } catch (e) {
      page(false, e.message);
    }
  }
  function prepView() {
    return { title: prep.title || chzzk.live?.title || '', category: prep.category, tags: prep.tags || [], ytTitle: prepYt(), fileName: prepFile() };
  }

  // Launcher / settings: stream PC only (they expose the OBS password).
  // PIN turned on / all devices logged out: drop every connection from other devices (open dashboards, streams),
  // so they reconnect and meet the PIN page instead of carrying on with the live feed they already had.
  const kickOtherDevices = () => { for (const s of sockets) if (!isSelf({ socket: s })) s.destroy(); };
  // remote-access card data: labeled addresses (LAN / Tailscale), the mode, warnings
  const labeledAddresses = () => {
    const out = [];
    for (const i of Object.values(os.networkInterfaces()).flat()) {
      if (!i || i.internal) continue;
      const kind = classify(i.address);
      if (kind === 'private' && i.family === 'IPv4') out.push({ kind: 'lan', url: `http://${i.address}:${PORT}` });
      else if (kind === 'tailnet' && i.family === 'IPv4') out.push({ kind: 'tailscale', url: `http://${i.address}:${PORT}` });
    }
    if (TS.name) out.push({ kind: 'tailscale', url: `http://${TS.name}:${PORT}`, name: true });
    for (const ip of TS.ips) if (ip.includes('.') && !out.some((a) => a.url.includes(`//${ip}:`))) out.push({ kind: 'tailscale', url: `http://${ip}:${PORT}` });
    return out;
  };
  const accessView = () => {
    const addresses = labeledAddresses();
    const warnings = [];
    if (MODE === 'tailscale' && !addresses.some((a) => a.kind === 'tailscale')) warnings.push('no-tailscale');
    if (MODE !== 'off' && !access.enabled) warnings.push('no-pin');
    return { ...access.status(), deckToken: !!deck.token, lanAccess: MODE !== 'off', remoteAccess: MODE, addresses, tailscale: { name: TS.name, ips: TS.ips }, warnings };
  };
  // close connections the current mode no longer allows (switching lan → tailscale)
  const kickDisallowed = () => { for (const sk of sockets) if (!allowed(MODE, classify(sk.remoteAddress), isSelf({ socket: sk }))) sk.destroy(); };
  const localRoutes = {
    // ---------- optional PIN for other devices (다른 기기에서 열기 card) ----------
    'GET /api/launcher/access': async () => { await refreshTailscale(); return accessView(); },
    // 끄기 / 같은 네트워크 + Tailscale / Tailscale만. lan ↔ tailscale applies at once; to or from off rebinds = restart.
    'POST /api/launcher/remote-mode': async (b) => {
      const mode = String(b.mode || '');
      if (!MODES.includes(mode)) throw new Error('알 수 없는 방식이에요');
      const rebind = (mode === 'off') !== (MODE === 'off');
      saveConfig({ server: { remoteAccess: mode, host: hostFor(mode) } });
      config.server = { ...config.server, remoteAccess: mode, host: hostFor(mode) };
      const was = MODE;
      MODE = mode;
      console.log(`[access] remote access: ${was} → ${mode}${rebind ? ' (restarting)' : ''}`);
      if (rebind) { setTimeout(restart, 300); return { ...accessView(), mode, restarting: true }; }
      kickDisallowed();
      return { ...accessView(), mode, restarting: false };
    },
    'POST /api/launcher/access-save': (b) => {
      const was = access.enabled;
      access.configure({ enabled: !!b.enabled, pin: b.pin });
      let deckTokenCreated = '';
      if (access.enabled && !deck.token) { // the Stream Deck plugin can't type a PIN: it needs the key instead
        deckTokenCreated = newDeckToken();
        saveConfig({ deck: { token: deckTokenCreated } });
        config.deck = { ...(config.deck || {}), token: deckTokenCreated };
      }
      if (access.enabled && !was) kickOtherDevices();
      return { ...accessView(), deckTokenCreated };
    },
    'POST /api/launcher/access-logout': () => {
      const n = access.logoutAll();
      kickOtherDevices();
      return { ...accessView(), loggedOut: n };
    },
    'GET /api/launcher': async () => {
      const info = await obsInfo();
      let inputs = [];
      if (obs.connected) {
        try {
          inputs = (await obs.call('GetInputList')).inputs.map((i) => ({ name: i.inputName, kind: i.inputKind }));
        } catch {}
      }
      return {
        version: VERSION,
        isExe: IS_EXE,
        firstRun: config._firstRun,
        configPath: configPath(),
        addresses: lanAddresses(),
        obs: { ...info, connected: obs.connected, error: obs.connected ? null : obs.lastError },
        runAtLogin: win.runAtLoginEnabled(),
        remote: remote.status(),
        deckPlugins: deck.clients.size,
        remoteUrl: chzzk.channelId ? `https://studio.chzzk.naver.com/${chzzk.channelId}/remotecontrol` : null,
        firewall: await firewall(),
        inputs,
        musicCount: countMusic(config.bgm.folder),
        soundCount: config.soundboard?.folder ? countMusic(config.soundboard.folder) : undefined,
        settings: {
          obsPassword: config.obs.password,
          obsPort: Number(/:(\d+)/.exec(config.obs.url.replace(/^ws:\/\//, ''))?.[1] || 4455),
          obsPath: config.obs.path || info.exe || '',
          startObs: config.app.startObs,
          lanAccess: MODE !== 'off',
          saveChat: config.markers?.saveChat !== false,
          shortcuts: config.dashboard?.shortcuts === true,
          donation: config.sources.donation,
          alert: config.sources.alert,
          mic: config.sources.mic || '',
          bgmSource: config.sources.bgm,
          folder: config.bgm.folder,
          sbFolder: config.soundboard?.folder || '',
          channel: chzzk.channelId || '',
          unofficialReader: config.chzzk?.unofficialReader === true,
          liveStats: config.chzzk?.liveStatsPoll === true,
          port: PORT,
        },
      };
    },
    'POST /api/launcher/save': async (b) => {
      const s = b.settings || {};
      if (s.channel) {
        if (!parseChannelId(s.channel)) throw new Error('치지직 채널 주소를 확인해 주세요 (32자리 영문+숫자 ID가 들어 있어야 해요)');
      }
      // OBS's location: the program itself (obs64.exe) or its folder — Allmind starts it, so nothing else
      if (s.obsPath && /\.[a-z0-9]+$/i.test(path.basename(s.obsPath)) && !/^obs(64|32)?\.exe$/i.test(path.basename(s.obsPath))) {
        throw new Error('OBS 위치에는 obs64.exe(또는 OBS 설치 폴더)를 골라 주세요');
      }
      saveConfig({
        app: { startObs: !!s.startObs },
        markers: { saveChat: s.saveChat !== false },
        dashboard: { shortcuts: !!s.shortcuts },
        obs: { password: s.obsPassword ?? '', url: `ws://127.0.0.1:${Number(s.obsPort) || 4455}`, path: s.obsPath || '' },
        sources: { donation: s.donation, alert: s.alert || '', mic: s.mic || '', bgm: s.bgmSource },
        bgm: { folder: s.folder || '' },
        soundboard: { folder: s.sbFolder || '' },
        chzzk: { channelId: parseChannelId(s.channel) || '', unofficialReader: !!s.unofficialReader, liveStatsPoll: !!s.liveStats },
        // 다른 기기에서 열기 off = listen on this PC only (a borrowed PC on a shared studio network)
        server: (() => { const m = s.lanAccess === false ? 'off' : s.lanAccess === true && MODE === 'off' ? 'lan' : MODE; return { port: Number(s.port) || 8080, host: hostFor(m), remoteAccess: m }; })(),
      });
      if (s.channel && parseChannelId(s.channel) !== chzzk.channelId) chzzk.setChannel(s.channel);
      if (typeof s.runAtLogin === 'boolean' && s.runAtLogin !== win.runAtLoginEnabled()) {
        await win.setRunAtLogin(s.runAtLogin, process.execPath);
      }
      const portChanged = (Number(s.port) || 8080) !== PORT;
      setTimeout(restart, 300);
      return { restarting: true, newUrl: portChanged ? `http://127.0.0.1:${Number(s.port)}/launcher` : null };
    },
    'GET /api/launcher/deck': () => ({ addresses: lanAddresses(), token: deck.token, ...deck.catalog() }),
    // the bundled Stream Deck plugin → a temp file, opened with Stream Deck (it asks to install)
    'POST /api/launcher/deck-plugin': () => {
      const buf = readAsset('public/streamdeck/Allmind.streamDeckPlugin');
      if (!buf) throw new Error('플러그인 파일이 이 버전에 없어요');
      if (process.platform !== 'win32' || win.isDev) return { dryRun: true, bytes: buf.length };
      const f = path.join(os.tmpdir(), 'Allmind.streamDeckPlugin');
      fs.writeFileSync(f, buf);
      win.openInDefaultBrowser(f);
      return { opened: true };
    },
    // ---------- API 토큰 card (docs/contracts/auth.md): the token is shown only right after it is made ----------
    'GET /api/launcher/api-token': () => {
      const token = api.hasToken ? null : api.renew(); // the first time the card is opened
      return { token, ...apiCard() };
    },
    'POST /api/launcher/api-token': (b) => ({ token: b.renew || !api.hasToken ? api.renew() : null, ...apiCard() }),
    'POST /api/launcher/api-scenes': (b) => {
      const allowedScenes = normalizeAllowedScenes(b.scenes);
      saveConfig({ api: { allowedScenes } });
      config.api = { ...(config.api || {}), allowedScenes };
      return apiCard();
    },
    'POST /api/launcher/deck-save': (b) => {
      const token = String(b.token || '').replace(/[^\w-]/g, '').slice(0, 64);
      if (access.enabled && !token) throw new Error('PIN이 켜져 있을 때는 Stream Deck 비밀 키를 비울 수 없어요');
      saveConfig({ deck: { token } });
      config.deck = { ...(config.deck || {}), token };
      return { addresses: lanAddresses(), token: deck.token, ...deck.catalog() };
    },
    // ---------- settings export / import (passphrase-encrypted, see src/backup.js) ----------
    'POST /api/launcher/export': async (b) => {
      backup.checkPassphrase(b.passphrase);
      const text = backup.encrypt(backup.collect({ configPath: cfgPath(), dataDir: DATA_DIR, version: VERSION }), b.passphrase);
      const d = new Date();
      const name = `Allmind 설정 ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.allmind`;
      let dir = await win.desktopDir();
      try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), text); } catch { dir = CONFIG_DIR; fs.writeFileSync(path.join(dir, name), text); }
      const file = path.join(dir, name);
      console.log(`[backup] exported settings to ${file}`);
      win.showInFolder(file);
      return { name, file };
    },
    'POST /api/launcher/import': async (b) => {
      const payload = backup.decrypt(b.text, b.passphrase);
      if (!b.apply) return { summary: backup.summary(payload) };
      freezeState();
      const r = backup.apply(payload, { configPath: cfgPath(), dataDir: DATA_DIR, configDir: CONFIG_DIR });
      console.log(`[backup] imported settings from ${payload.from?.host || '?'} (${payload.from?.created || '?'}); previous ones kept in ${r.aside}`);
      setTimeout(restart, 300);
      return { restarting: true, aside: r.aside };
    },
    'POST /api/launcher/start-obs': () => startObs(),
    'POST /api/launcher/obs-shortcuts': () => win.fixObsShortcuts(),
    'POST /api/launcher/firewall': async () => {
      await win.allowFirewall(PORT);
      const st = await firewall(true);
      if (!st.ok) throw new Error('방화벽 규칙을 확인하지 못했어요 — 다시 시도해 주세요');
      return st;
    },
    'POST /api/launcher/pick-folder': async (b) => ({ path: await win.pickFolder(b.start) }),
    'POST /api/launcher/folder-count': (b) => ({ count: countMusic(b.path) }),
    'POST /api/launcher/open-dashboard': () => openDashboardHere(),
    'POST /api/launcher/open-data': () => win.openFolder(CONFIG_DIR),
    'POST /api/launcher/taskbar': () => { win.stampAppWindows(); }, // the settings window checks its taskbar identity

    // ---------- Google / CHZZK sign-ins (secrets stay on this PC) ----------
    'GET /api/launcher/links': () => linksView(),
    'POST /api/launcher/links-save': (b) => {
      const keepSecret = (v, old) => (v === SECRET_MASK ? old : String(v || '').trim());
      const g = {
        clientId: String(b.googleClientId || '').trim(),
        clientSecret: keepSecret(b.googleClientSecret, config.google?.clientSecret || ''),
      };
      const clean = (v) => String(v || '').replace(/[\s\u200b-\u200d\ufeff"'`]/g, ''); // pasted values: no spaces, quotes or hidden characters
      const c = {
        clientId: clean(b.chzzkClientId),
        clientSecret: b.chzzkClientSecret === SECRET_MASK ? (config.chzzkOpen?.clientSecret || '') : clean(b.chzzkClientSecret),
      };
      const y = { enabled: !!b.youtubeEnabled, titleTemplate: String(b.titleTemplate || '{date} - {title}').trim() || '{date} - {title}', privacy: ['private', 'unlisted', 'public'].includes(b.ytPrivacy) ? b.ytPrivacy : 'private', chat: b.ytChat !== false };
      const folder = String(b.driveFolder || '').trim();
      if (folder && !parseFolderId(folder)) throw new Error('드라이브 폴더 링크를 확인해 주세요 (…/drive/folders/… 형태)');
      const d = {
        folder, enabled: !!b.driveEnabled,
        nameTemplate: String(b.nameTemplate || '{date} - {title}').trim() || '{date} - {title}',
        maxMbps: Math.max(0, Number(b.maxMbps) || 0),
        minRecordingSeconds: cleanMinRecordingSeconds(b.minRecordingSeconds, drive.minRecordingSeconds),
      };
      saveConfig({ google: g, chzzkOpen: c, youtube: y, drive: d });
      // apply now, no restart needed
      config.google = { ...(config.google || {}), ...g };
      config.chzzkOpen = { ...(config.chzzkOpen || {}), ...c };
      config.youtube = { ...(config.youtube || {}), ...y };
      config.drive = { ...(config.drive || {}), ...d };
      youtube.ensureReady('settings').catch(() => {});
      drive.kick();
      return linksView();
    },
    'POST /api/launcher/google-login': () => {
      const url = google.loginUrl(`http://127.0.0.1:${PORT}/api/google/callback`);
      win.openInDefaultBrowser(url);
      return { url };
    },
    'POST /api/launcher/google-logout': () => google.logout(),
    'POST /api/launcher/chzzk-login': async () => {
      if ((await chzzkOpen.checkClient()) === false) throw new Error(`치지직 ${chzzkOpen.clientHint()}`);
      const url = chzzkOpen.loginUrl(chzzkRedirect());
      win.openInDefaultBrowser(url);
      return { url };
    },
    'POST /api/launcher/chzzk-logout': () => chzzkOpen.logout(),
    'POST /api/launcher/youtube-key': () => youtube.createKey(),
    'POST /api/launcher/youtube-showkey': () => youtube.showKey(),
    'POST /api/launcher/logs': async () => {
      const info = [
        `Allmind ${VERSION} (${IS_EXE ? 'exe' : 'source'})`,
        `만든 시각: ${new Date().toString()}`,
        `OS: ${os.type()} ${os.release()} ${os.arch()} · RAM ${Math.round(os.totalmem() / 2 ** 30)} GB · 켜진 지 ${Math.round(process.uptime() / 60)}분`,
        `OBS: ${obs.connected ? '연결됨' : `연결 안 됨 (${obs.lastError || '-'})`}`,
        `치지직: 채널 ${chzzk.channelId || '-'} · 채팅 ${chzzk.chatState || '-'}${chzzk.chatError ? ` (${chzzk.chatError})` : ''}`,
        `녹화/마크: ${JSON.stringify({ ...markers.status(), marks: undefined })}`,
        '',
        '설정 (비밀번호·토큰은 숨김):',
        JSON.stringify(redact(config), null, 2),
      ].join('\n');
      let outDir = await win.desktopDir();
      let r;
      try {
        r = writeLogBundle({ dataDir: DATA_DIR, outDir, info, obsDir: obsConfigDir() });
      } catch {
        outDir = DATA_DIR; // Desktop not writable: keep it in the settings folder
        r = writeLogBundle({ dataDir: DATA_DIR, outDir, info, obsDir: obsConfigDir() });
      }
      console.log(`[app] log bundle: ${r.file} (${r.count} files)`);
      win.showInFolder(r.file);
      return { file: r.file, name: path.basename(r.file) };
    },
    'POST /api/launcher/quit': () => quit(),
    // "이 PC에서 Allmind 지우기" — for a borrowed PC (e.g. a studio): sign out, delete everything of ours, quit
    'GET /api/launcher/remove-all-info': () => ({ exe: process.env.ALLMIND_ORIGIN || '' }),
    'POST /api/launcher/remove-all': async (b) => {
      if (b.confirm !== '지우기') throw new Error('확인 문구가 달라요');
      await updater.assertIdle().catch(() => { throw new Error('방송이나 녹화가 끝난 뒤에 지워 주세요'); });
      // recordings not on Drive yet: their queue goes with the settings — the files would stay behind on this PC
      const pending = drive.status().items.filter((i) => i.kind !== 'markers' && (i.status === 'waiting' || i.status === 'uploading' || i.status === 'error')).map((i) => i.name);
      if (pending.length && !b.ignoreUploads) return { pendingUploads: pending };
      const local = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Allmind') : null; // launcher copy, unpacked app, updates
      const paths = [CONFIG_DIR, local, b.exe ? process.env.ALLMIND_ORIGIN : null].filter(Boolean);
      // only our own folders: never a source checkout or anything not named Allmind
      if (!IS_EXE || paths.slice(0, 2).some((p) => path.basename(p).toLowerCase() !== 'allmind')) {
        console.log(`[app] remove-all (dry run): ${paths.join(', ')}`);
        return { dryRun: true, paths };
      }
      console.log('[app] removing Allmind from this PC');
      await Promise.allSettled([google.logout(), chzzkOpen.logout()]);
      vts.stop();
      await win.setRunAtLogin(false).catch(() => {});
      await new Promise((r) => setTimeout(r, 1500)); // let the token revocations go out
      freezeState(); // nothing may write settings again
      win.removeAfterExit(paths);
      setTimeout(quit, 300);
      return { paths };
    },
    'POST /api/update/check': () => updater.check(),
    'POST /api/update/install': () => updater.install(),
  };

  // ---------- optional modules (docs/plans/modules.md) ----------
  // Paths the platform answers itself, outside the routes tables (a module can't take them).
  const INLINE_ROUTES = new Set(['GET /api/access', 'POST /api/access/pair', 'GET /pin', 'GET /mark', 'GET /api/events', 'GET /api/frame',
    'GET /api/stream', 'GET /api/ping', 'POST /api/mark', 'GET /api/marks', 'GET /api/google/callback', 'GET /api/chzzk-open/callback',
    'GET /api/bgm/loop', 'GET /api/bgm/loop/peaks', 'GET /api/bgm/loop/preview', 'GET /api/chzzk/user', 'GET /api/chzzk/card',
  ]);
  moduleReg = createRegistry({
    config,
    dataDir: DATA_DIR,
    version: VERSION,
    state: { load: (name, fallback) => loadState(name, fallback), save: (name, value) => saveState(name, value) },
    assets: { read: (rel) => readAsset(rel) },
    reportSection: (key, def) => reports.addSection(key, def),
    events: {
      stream: (fn) => platformBus.on('stream', fn), // fn(active): OBS's stream output started (true) / stopped (false)
      'live-chat': (fn) => chzzk.on('live-chat', fn), // live Chzzk chat (not the RECENT replay, not addExternal lines)
      chat: (fn) => chzzk.on('chat', fn), // everything the dashboard list shows
      donations: (fn) => chzzk.on('donations', fn),
    },
    chatSend: (text) => chzzkOpen.sendChat(text),
    publicPage: () => createPublicPage({ port: config.publicPage?.port, log: (...a) => console.log('[public-page]', ...a) }),
    toast: (t) => sendAll('toast', typeof t === 'string' ? { text: t } : t),
    log: (...a) => console.log(...a),
    services: {
      obs, vts, tts,
      soundboard: { play: (id) => soundboard.play(String(id || '')), list: () => soundboard.sounds },
      // the chat as a module may use it: live lines, the dashboard list, viewers seen, lines from elsewhere, a highlight
      chat: {
        on: (ev, fn) => { if (ev !== 'live-chat') throw new Error(`chat.on: only 'live-chat'`); chzzk.on(ev, fn); },
        get chat() { return chzzk.chat; },
        get users() { return chzzk.users; },
        get chatState() { return chzzk.chatState; },
        addExternal: (list) => chzzk.addExternal(list),
        emit: (ev, m) => { if (ev === 'chat-update') chzzk.emit('chat-update', m); },
      },
      // sending a chat line as the streamer (Xylem's own notices and !룰렛 answers; never reachable from /api/v1)
      chatSender: { configured: () => chzzkOpen.configured(), loggedIn: () => chzzkOpen.loggedIn(), sendChat: (t) => chzzkOpen.sendChat(t) },
    },
    reserved: (k) => !!routes[k] || !!localRoutes[k] || INLINE_ROUTES.has(k) || k.slice(k.indexOf(' ') + 1).startsWith('/deck/'),
    reservedUnder: (prefix) => [...Object.keys(routes), ...Object.keys(localRoutes), ...INLINE_ROUTES].some((k) => k.slice(k.indexOf(' ') + 1).startsWith(prefix)),
  });
  // the request handler below is attached right away and waits for this, so no early request is dropped
  const modulesReady = (async () => {
    const list = MODULE_LIST ?? (process.env.ALLMIND_NO_MODULES === '1' ? [] : await discover(process.env.ALLMIND_MODULES_DIR || path.join(ROOT, 'modules')));
    await moduleReg.load(list);
    for (const p of moduleReg.pinFreePaths()) PIN_FREE_API.add(p);
    for (const p of moduleReg.pinFreePrefixes()) PIN_FREE_PREFIX.push(p);
    for (const p of moduleReg.pinPagePaths()) PIN_PAGES.add(p);
  })().catch((e) => console.log(`[modules] loading failed: ${e.message}`));
  async function runModuleRoute(m, req, res, url) {
    if (m.raw) {
      try { return await m.handler(req, res, url); } catch (e) {
        console.log(`[modules] ${m.id} ${url.pathname}: ${e.message}`);
        if (!res.headersSent) json(res, 500, { ok: false, error: e.message });
        return;
      }
    }
    try {
      const result = await m.handler(req.method === 'POST' ? await readBody(req) : {}, { req, url });
      stateChanged();
      json(res, 200, { ok: true, ...(result && typeof result === 'object' ? result : {}) });
    } catch (e) {
      json(res, 400, { ok: false, error: e.message });
    }
  }
  // GET /api/v1/info — feature detection for the assistant and other local clients (docs/contracts/)
  const V1_CAPABILITIES = ['events', 'scene', 'mark', 'bgm', 'sound', 'todo', 'deck-signal'];
  const v1Info = () => ({
    ok: true,
    version: VERSION,
    apiLevel: API_LEVEL,
    modules: moduleReg.info(),
    capabilities: V1_CAPABILITIES,
    allowedScenes: normalizeAllowedScenes(config.api?.allowedScenes),
  });

  // ---------- /api/v1 commands (docs/contracts/commands.md) ----------
  // Exactly these five, each wrapping what the dashboard already does. Account-level/destructive actions are never here
  // (stream/record start-stop, split, title/category, chat send, /api/chzzk/act, settings/launcher, updates).
  const V1_CODES = new Set(['bad-request', 'not-allowed', 'conflict', 'obs-unavailable', 'not-found']);
  class V1Error extends Error { constructor(status, code, msg) { super(msg); this.status = status; this.code = code; } }
  const v1fail = (status, code, msg) => { throw new V1Error(status, code, msg); };
  const needObs = () => { if (!obs.connected) v1fail(502, 'obs-unavailable', 'OBS에 연결되어 있지 않아요'); };
  const v1Commands = {
    'POST /api/v1/scene': async (b) => {
      const name = typeof b.name === 'string' ? b.name.trim() : '';
      if (!name) v1fail(400, 'bad-request', 'name(장면 이름)이 없어요');
      // a wrong scene can show a desktop or a private source: only what the owner ticked in the settings window
      if (!normalizeAllowedScenes(config.api?.allowedScenes).includes(name)) v1fail(403, 'not-allowed', '설정 창에서 어시스턴트에게 허용한 장면이 아니에요');
      needObs();
      if (!studio.scenes.includes(name)) v1fail(400, 'bad-request', `"${name}" 장면이 OBS에 없어요`);
      await studio.setScene(name);
      return { scene: name };
    },
    'POST /api/v1/mark': async (b) => {
      const r = await markers.mark(b.label);
      if (!r.ok) {
        if (r.reason === 'OBS not connected') v1fail(502, 'obs-unavailable', 'OBS에 연결되어 있지 않아요');
        v1fail(409, 'conflict', r.reason === 'not recording' ? '녹화 중이 아니에요' : '표시하지 못했어요');
      }
      return { t: r.t, part: markers.part() || 1, count: r.count };
    },
    'POST /api/v1/bgm': async (b) => {
      const id = String(b.id || '');
      const db = Number(b.db);
      switch (b.action) {
        case 'toggle': await bgm.toggle(); break;
        case 'next': await bgm.next(); break;
        case 'prev': await bgm.prev(); break;
        case 'select':
          if (!bgm.tracks.has(id)) v1fail(400, 'bad-request', '그 곡이 셋리스트에 없어요');
          await bgm.select(id);
          break;
        case 'volume':
          if (b.db === undefined || b.db === null || !Number.isFinite(db) || db < -60 || db > 0) v1fail(400, 'bad-request', 'db는 -60 … 0 사이 숫자예요');
          await bgm.setVolume(db);
          break;
        default: v1fail(400, 'bad-request', 'action은 toggle, next, prev, select, volume 중 하나예요');
      }
      return {};
    },
    'POST /api/v1/sound': async (b) => {
      if (b.action === 'stop') { await soundboard.stop(); return {}; }
      if (b.action !== 'play') v1fail(400, 'bad-request', 'action은 play, stop 중 하나예요');
      const id = String(b.id || '');
      if (!soundboard.sounds.some((s) => s.id === id)) v1fail(400, 'bad-request', '그 사운드가 사운드보드에 없어요');
      if (!soundboard.sourceOk) v1fail(409, 'conflict', 'OBS에 "Soundboard" 소스가 없어요');
      await soundboard.play(id);
      return {};
    },
    'POST /api/v1/todo': async (b) => {
      if (b.action === 'next' || b.action === 'undo') {
        const r = await deck.run(b.action === 'next' ? 'todo-next' : 'todo-undo', new URLSearchParams(), true);
        if (r.status !== 200) v1fail(409, 'conflict', r.body.error);
        return { item: r.body.item };
      }
      if (b.action === 'check') {
        const id = String(b.id || '');
        if (!todo?.items.some((x) => x.id === id)) v1fail(400, 'bad-request', '그 할 일이 없어요');
        await todo.check(id, !!b.done);
        return {};
      }
      v1fail(400, 'bad-request', 'action은 check, next, undo 중 하나예요');
    },
  };
  const lanOn = () => MODE !== 'off';
  // the settings window's API 토큰 card; `dashboards` lets a test prove /api/v1/events doesn't count as one
  const apiCard = () => ({ ...api.status(), dashboards: clients.size, allowedScenes: normalizeAllowedScenes(config.api?.allowedScenes), scenes: studio.scenes || [], lanAccess: lanOn() });

  // Every /api/v1 request: lanAccess → token → info / events / command / module command. JSON answers with a stable `code`
  // on failure; one log line per call (`[api] <caller> <METHOD route> → <status>`), never request bodies.
  async function handleV1(req, res, url, key) {
    const caller = ApiV1.caller(req);
    const send = (status, body) => { console.log(`[api] ${caller} ${key} → ${status}`); json(res, status, body); };
    const fail = (status, code, error) => send(status, { ok: false, code, error });
    if (!isLocal(req) && !lanOn()) return fail(403, 'lan-off', '다른 기기 연결이 꺼져 있어요 (설정 창)');
    const bad = api.check(req, url);
    if (bad) return fail(bad.status, bad.code, bad.error);
    api.used(caller, key);
    if (key === 'GET /api/v1/info') return send(200, v1Info());
    if (key === 'GET /api/v1/events') {
      return api.attach(req, res, caller, {
        version: VERSION, apiLevel: API_LEVEL, caller,
        state: { obs: !!obs.connected, live: !!obsStreaming, recording: !!markers.status().recording, scene: studio.scene || null, part: markers.part() },
      });
    }
    const cmd = v1Commands[key];
    const mod = cmd ? null : moduleReg.route(req.method, url.pathname);
    if (!cmd && !mod) return fail(404, 'not-found', '없는 API예요');
    if (mod?.raw) { console.log(`[api] ${caller} ${key} (module stream)`); return runModuleRoute(mod, req, res, url); }
    try {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const r = cmd ? await cmd(body) : await mod.handler(body, { req, url });
      stateChanged();
      send(200, { ok: true, ...(r && typeof r === 'object' ? r : {}) });
    } catch (e) {
      if (e instanceof V1Error) return fail(e.status, e.code, e.message);
      if (mod && V1_CODES.has(e?.code) && Number.isInteger(e?.status)) return fail(e.status, e.code, e.message); // docs/contracts/auth.md
      if (cmd && !obs.connected) return fail(502, 'obs-unavailable', 'OBS에 연결되어 있지 않아요');
      fail(400, 'bad-request', e.message);
    }
  }

  server.on('request', async (req, res) => {
    await modulesReady; // only the first requests after start can wait here (a few ms)
    const url = new URL(req.url, 'http://x');
    const key = `${req.method} ${url.pathname}`;
    // ---------- remote-access mode + Tailscale Serve/Funnel guard (docs/plans/archive/remote-access.md) ----------
    // Before the Host check and the PIN: a device the mode doesn't allow never reaches them. A request from the stream PC
    // itself carrying Tailscale's proxy headers came through Serve/Funnel (it would otherwise count as the stream PC).
    {
      const self = isSelf(req);
      const ph = self ? proxyHeader(req.headers) : null;
      const cls = classify(req.socket.remoteAddress);
      if (ph || !allowed(MODE, cls, self)) {
        const why = ph ? `proxied (${ph})` : `${cls} device in mode ${MODE}`;
        noteBlocked(why, `[access] refused ${req.method} ${url.pathname} from ${req.socket.remoteAddress}: ${why}`);
        if (url.pathname.startsWith('/api/v1/')) return json(res, 403, { ok: false, code: 'lan-off', error: '이 연결 방식으로는 쓸 수 없어요 (설정 창 → 다른 기기에서 열기)' });
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Allmind: 이 기기에서는 열 수 없어요 (설정 창의 연결 방식을 확인해 주세요)');
      }
    }
    const why = guard(req, url);
    if (why) {
      noteBlocked(`${why} ${url.pathname}`, `[guard] refused ${req.method} ${url.pathname} (${why})`);
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Allmind: 다른 사이트에서 온 요청은 받지 않아요');
    }

    // ---------- optional PIN for other devices (src/access.js) ----------
    if (key === 'GET /api/access') {
      const self = isSelf(req);
      return json(res, 200, { ok: true, required: access.enabled && !self, paired: self || !access.enabled || access.check(req).ok });
    }
    if (key === 'POST /api/access/pair') {
      const r = access.pair(req, (await readBody(req)).pin);
      if (!r.ok) return json(res, r.status, { ok: false, error: r.error });
      res.setHeader('Set-Cookie', cookieHeader(r.token));
      return json(res, 200, { ok: true });
    }
    if (key === 'GET /pin') {
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
      return res.end(readAsset('public/pin.html'));
    }
    if (access.enabled && !isSelf(req) && pinNeeded(url.pathname)) {
      const c = access.check(req);
      if (!c.ok) {
        if (url.pathname.startsWith('/api/')) return json(res, 401, { ok: false, pin: true, error: '이 기기는 PIN을 넣어야 해요 — 페이지를 새로고침해 주세요' });
        res.writeHead(302, { Location: `/pin?next=${encodeURIComponent(url.pathname + url.search)}`, 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (c.refresh) res.setHeader('Set-Cookie', cookieHeader(c.refresh)); // keeps a device that's in use remembered
    }

    // ---------- public local API /api/v1 (docs/contracts/) ----------
    // API token on every call, also from loopback; other devices only while lanAccess is on (docs/contracts/auth.md)
    if (url.pathname.startsWith('/api/v1/')) return handleV1(req, res, url, key);

    // ⭐ Mark moment: one request from anywhere on the LAN (a hotkey, a Stream
    // Deck key, the /mark page). 200 {ok,t,count} or 409 {ok:false,reason}.
    if (key === 'POST /api/mark') {
      const b = await readBody(req);
      const r = await dedupeReqId(b.reqId, () => markers.mark(b.label ?? url.searchParams.get('label')));
      return json(res, r.ok ? 200 : 409, r);
    }
    if (key === 'GET /api/marks') return json(res, 200, markers.status());
    if (key === 'GET /api/google/callback') return oauthCallback(req, res, url, 'google');
    if (key === 'GET /api/chzzk-open/callback') return oauthCallback(req, res, url, 'chzzk');
    if (key === 'GET /api/bgm/loop') {
      try { const id = loopId(url.searchParams.get('id')); await bgm.loops.ffmpeg(); return json(res, 200, { ok: true, loop: bgm.loops.view(id), ffmpeg: bgm.loops.status().ffmpeg, windows: process.platform === 'win32' }); }
      catch (e) { return json(res, 200, { ok: false, error: e.message }); }
    }
    // waveform around the seam for the editor (peaks only — a few KB)
    if (key === 'GET /api/bgm/loop/peaks') {
      try {
        const q = url.searchParams;
        return json(res, 200, { ok: true, ...(await bgm.loops.peaks(loopId(q.get('id')), q.get('start'), q.get('end'), q.get('span'), q.get('bins'))) });
      } catch (e) { return json(res, 400, { ok: false, error: e.message }); }
    }
    // what the loop will sound like: a few seconds before the seam, then on from the loop start (MP3, for the browser)
    if (key === 'GET /api/bgm/loop/preview') {
      try {
        const buf = await bgm.loops.preview(loopId(url.searchParams.get('id')), url.searchParams.get('start'), url.searchParams.get('end'));
        res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
        return res.end(buf);
      } catch (e) { return json(res, 400, { ok: false, error: e.message }); }
    }
    if (key === 'GET /api/chzzk/user') return json(res, 200, { ok: true, ...chzzk.userInfo(url.searchParams.get('uid')) });
    if (key === 'GET /api/chzzk/card') {
      try { return json(res, 200, { ok: true, ...(await viewerCard.card(url.searchParams.get('uid'))) }); } catch (e) { return json(res, 200, { ok: false, error: e.message }); }
    }
    if (key === 'GET /mark') {
      res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
      return res.end(readAsset('public/mark.html'));
    }


    // Allmind Stream Deck plugin: live BGM/soundboard state + lists
    if (key === 'GET /deck/events') {
      const self = isSelf(req);
      if (!deck.authorized(url.searchParams, self) || (access.enabled && !deck.token && !self && !access.check(req).ok)) {
        return json(res, 403, { ok: false, error: '키(key)가 맞지 않아요' });
      }
      return deck.attach(req, res, VERSION);
    }
    // Stream Deck: GET (or POST) /deck/<action>[?name=…&key=…]
    if (url.pathname.startsWith('/deck/') && (req.method === 'GET' || req.method === 'POST')) {
      const self = isSelf(req);
      if (access.enabled && !deck.token && !self && !access.check(req).ok) {
        return json(res, 403, { ok: false, error: '키(key)가 맞지 않아요' });
      }
      let action;
      try { action = decodeURIComponent(url.pathname.slice(6)); }
      catch { return json(res, 400, { ok: false, error: 'Invalid URL encoding' }); }
      const r = await deck.run(action, url.searchParams, self);
      if (r.status === 200) stateChanged();
      return json(res, r.status, r.body);
    }

    if (key === 'GET /api/ping') return json(res, 200, { app: 'allmind', version: VERSION });

    if (key === 'GET /api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      if (url.searchParams.get('lite') === '1') {
        launcherClients.add(res);
        req.on('close', () => launcherClients.delete(res));
        res.on('close', () => launcherClients.delete(res));
        res.on('error', () => launcherClients.delete(res));
        sendLauncherTo(res, 'state', snapshot());
        return;
      }
      const initial = [
        ['state', snapshot()],
        ['tracks', tracksJson, true], // (snapshot() just brought it up to date)
        ['health', studio.health],
        ['chat-history', chzzk.chat],
        ['donations-history', chzzk.donationList()],
        ...(todo ? [['todo', todo.view()]] : []),
      ];
      clients.add(res);
      req.on('close', () => clients.delete(res));
      res.on('close', () => clients.delete(res));
      res.on('error', () => clients.delete(res));
      for (const [ev, data, raw] of initial) {
        if (!clients.has(res)) break;
        if (!sendTo(res, ev, data, { raw })) break;
      }
      return;
    }

    // Live picture as a continuous MJPEG stream: one long response, a new
    // JPEG part per frame. <img> shows it natively, no per-frame requests.
    if (key === 'GET /api/stream') {
      const feed = feeds[url.searchParams.get('src')] || feeds.donation;
      // raw=1: same bytes, but labelled as plain data. Safari handles the
      // "multipart/x-mixed-replace" type itself and never hands it to the page.
      const raw = url.searchParams.get('raw') === '1';
      res.writeHead(200, {
        'Content-Type': raw ? 'application/octet-stream' : 'multipart/x-mixed-replace; boundary=sdframe',
        'Cache-Control': 'no-store, no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('--sdframe\r\n');
      // A phone that stops reading (suspended tab, dead mobile link) must not keep OBS rendering screenshots forever.
      const MAX_BUSY_MS = 30000;
      const MAX_BUFFERED = 16 << 20;
      const CHUNK = 64 << 10; // sent in slices so a slow reader shows progress within one large frame
      let rest = null; // what is left of the frame being sent
      let busy = false;
      let busySince = 0;
      // per-device cap (데이터 절약 on a phone): skip frames for this client only.
      // The shared feed — and so OBS's work — is the same either way.
      const maxFps = Number(url.searchParams.get('maxFps')) || 0;
      const minGap = maxFps > 0 ? 1000 / maxFps : 0;
      // token bucket: averages to maxFps even when frames arrive in pairs
      let tokens = 2, lastAt = Date.now();
      const pump = () => {
        while (rest) {
          const slice = rest.subarray(0, CHUNK);
          rest = rest.length > slice.length ? rest.subarray(slice.length) : null;
          if (!res.write(slice)) {
            busy = true;
            busySince = Date.now(); // restarts at every drain: only a reader taking nothing gets dropped
            res.once('drain', () => { busy = false; pump(); });
            return;
          }
        }
      };
      const unsub = feed.subscribe((f) => {
        if (busy) return; // slow connection: skip frames rather than queue them
        if (minGap) {
          const now = Date.now();
          tokens = Math.min(2, tokens + (now - lastAt) / minGap);
          lastAt = now;
          if (tokens < 1) return;
          tokens -= 1;
        }
        if (res.writableLength > MAX_BUFFERED) { res.destroy(); return; }
        // Header and body are one buffer and `busy` holds until its last slice, so frames never interleave.
        // The boundary goes right after each frame so Chrome shows it immediately.
        const part = Buffer.concat([Buffer.from(`Content-Type: ${f.type}\r\nContent-Length: ${f.buf.length}\r\n\r\n`), f.buf, Buffer.from('\r\n--sdframe\r\n')]);
        rest = part;
        pump();
      });
      const stall = setInterval(() => {
        if (busy && Date.now() - busySince > MAX_BUSY_MS) res.destroy();
      }, 5000);
      stall.unref?.();
      let ended = false;
      const cleanup = () => {
        if (ended) return;
        ended = true;
        clearInterval(stall);
        unsub();
      };
      req.on('close', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);
      return;
    }

    // One frame at a time (fallback for browsers that can't read the stream).
    // ?after=<seq> waits up to 2 s for a newer frame than the one it has.
    if (key === 'GET /api/frame') {
      const which = feeds[url.searchParams.get('src')] ? url.searchParams.get('src') : 'donation';
      const h = pollHold(which);
      const after = Number(url.searchParams.get('after')) || 0;
      const cap = Number(url.searchParams.get('maxFps')) || 0;
      const send = () => {
        if (res.writableEnded) return;
        if (!h.frame) return json(res, 503, { error: 'no frame yet' });
        res.writeHead(200, { 'Content-Type': h.frame.type, 'Cache-Control': 'no-store', 'X-Seq': String(h.seq) });
        res.end(h.frame.buf);
      };
      if (h.frame && h.seq > after) {
        // per-device cap (데이터 절약): space the replies out
        if (cap > 0) setTimeout(send, Math.max(0, 1000 / cap - (Date.now() - (h.lastServed || 0))));
        else send();
        h.lastServed = Date.now();
        return;
      }
      const done = () => { clearTimeout(t); h.waiters.delete(done); send(); };
      const t = setTimeout(done, 2000);
      h.waiters.add(done);
      req.on('close', () => { clearTimeout(t); h.waiters.delete(done); });
      return;
    }

    const handler = routes[key] || (localRoutes[key] && isLocal(req) ? localRoutes[key] : null);
    if (localRoutes[key] && !isLocal(req)) return json(res, 403, { ok: false, error: '설정은 방송 PC에서만 바꿀 수 있어요' });
    if (handler) {
      try {
        const result = await handler(req.method === 'POST' ? await readBody(req) : {});
        stateChanged();
        json(res, 200, { ok: true, ...(result && typeof result === 'object' ? result : {}) });
      } catch (e) {
        json(res, 400, { ok: false, error: e.message, ...(e.extra || {}) });
      }
      return;
    }

    const modRoute = moduleReg.route(req.method, url.pathname); // module routes come last: they can never shadow the platform
    if (modRoute) return runModuleRoute(modRoute, req, res, url);

    if (req.method === 'GET') {
      let rel;
      try {
        rel = url.pathname === '/' ? 'index.html' : url.pathname === '/launcher' ? 'launcher.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      } catch {
        return json(res, 400, { ok: false, error: 'Invalid URL encoding' });
      }
      if (!rel.includes('..')) {
        const body = readAsset(path.posix.join('public', rel));
        if (body) {
          const dl = rel.endsWith('.streamDeckPlugin') ? { 'Content-Disposition': 'attachment; filename="Allmind.streamDeckPlugin"' } : {};
          return sendStatic(req, res, body, MIME[path.extname(rel)] || 'application/octet-stream', dl);
        }
      }
    }
    json(res, 404, { error: 'Not found' });
  });

  console.log(`Allmind ${VERSION} on port ${PORT} — ${lanAddresses().join(', ') || 'no network'}`);
  if (win.isDev) console.log('[dev] ALLMIND_DEV=1: no tray, app window, launcher copy, taskbar tagging or firewall check');
  if (!IS_EXE) {
    console.log(`\n  Launcher:  ${launcherUrl()}\n  Dashboard: ${lanAddresses()[0] || `http://localhost:${PORT}`}\n`);
  }

  obs.start();
  // closed from outside (Ctrl+C, console window closed, task stopped): write what is still waiting first.
  // Registered only now, so a second instance that gives up early never writes over the running one's state.
  onFlush(() => { const r = markers.cur; if (r && !r.done && r.dirty) markers._save(r); });
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.on(sig, () => { flushState(); process.exit(code); });
  }
  // Before the updater's housekeeping (prune), which removes downloaded installers: right after an update
  // the exe that started us IS such a file, and both of these copy it.
  win.ensureStableLauncher(VERSION); // fixed-path launcher copy for the taskbar pin
  win.syncOriginLauncher(); // after an update: also replace the exe the owner started from
  updater.start();

  // ---------- desktop niceties ----------
  // M3: the tray's module item and the taskbar tag follow the loaded modules (src/module-ui.js); none in dev (ALLMIND_DEV=1)
  modulesReady.then(() => {
    const windows = moduleReg.windows();
    win.setAppWindowTitles(stampTitles({ desktop: win.desktop, windows }));
    const tray = trayPlan({ desktop: win.desktop, windows });
    if (!tray) return;
    const m = tray.module;
    win.startTray({
      exe: process.execPath,
      labels: { open: 'Allmind 열기', dashboard: '대시보드 열기 (이 PC)', module: m ? m.label : '', quit: '종료' },
      onModule: m ? () => win.openAppWindow(`http://127.0.0.1:${PORT}${m.path}`, { width: m.width, height: m.height }) : null,
      onOpen: openLauncher,
      onDashboard: openDashboardHere,
      onQuit: quit,
    });
  }).catch((e) => console.log('[tray] not started:', e.message));
  firewall().then((st) => console.log(`[firewall] inbound rule for ${PORT}: ${st.checked === false ? 'not checked' : st.ok ? 'present' : 'MISSING'}`));
  // If "start with Windows" is on, point it at this copy of the exe (the old one may be gone).
  if (IS_EXE && win.runAtLoginEnabled()) win.setRunAtLogin(true, process.execPath).catch(() => {});
  if (config.app.startObs && !args.has('--restart') && !config._firstRun) {
    startObs().then(() => console.log('[app] started OBS'), (e) => console.log('[app] OBS not started:', e.message));
  }
  if (!args.has('--restart') && !args.has('--minimized') && config.app.openWindowOnStart) openLauncher();
}

main().catch(async (e) => {
  console.error(e.stack || e);
  await win.alertBox(`Allmind를 시작하지 못했어요:\n${e.message}`);
  process.exit(1);
});
