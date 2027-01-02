// Windows integration: finding and starting OBS, opening app windows,
// the tray icon, a native folder picker and "start with Windows".
// Everything is done through tools every Windows PC already has
// (PowerShell, reg, tasklist, Edge), so the exe needs no extra installs.
// On other platforms these are harmless no-ops (used for testing).
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { cmpVersion } from './update.js';

export const isWin = process.platform === 'win32';
// Dev harness (tools/dev/up.sh sets ALLMIND_DEV=1): running from source on Windows must not open windows, add a tray icon,
// copy a launcher into %LOCALAPPDATA%\Allmind, tag taskbar windows or query the firewall; everything stays in .dev/.
// See CLAUDE.md "Develop & test".
export const isDev = process.env.ALLMIND_DEV === '1';
export const desktop = isWin && !isDev; // real Windows desktop side effects (tray, app windows, taskbar tagging…)
const OBS_DEBUG_ARGS = ['--remote-debugging-port=9222', '--remote-allow-origins=*'];
// --disable-shutdown-check: no "Unclean shutdown detected" Safe Mode prompt after a crash (frontend/obs-main.cpp, OBS 31.1.2)
const OBS_LAUNCH_ARGS = [...OBS_DEBUG_ARGS, '--disable-shutdown-check'];

const eucKrDecoder = (() => {
  try { return new TextDecoder('euc-kr'); } catch { return null; }
})();
function decodeOutput(v) {
  if (Buffer.isBuffer(v)) {
    return {
      utf8: v.toString('utf8'),
      eucKr: eucKrDecoder ? eucKrDecoder.decode(v) : v.toString('utf8'),
    };
  }
  const s = String(v || '');
  return { utf8: s, eucKr: s };
}

function run(file, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 15000, encoding: 'buffer', maxBuffer: 1 << 20, ...opts }, (err, stdout, stderr) => {
      const so = decodeOutput(stdout);
      const se = decodeOutput(stderr);
      resolve({
        ok: !err,
        stdout: so.utf8,
        stderr: se.utf8,
        stdoutEucKr: so.eucKr,
        stderrEucKr: se.eucKr,
        stdoutRaw: stdout,
        stderrRaw: stderr,
        err,
      });
    });
  });
}

// PowerShell via -EncodedCommand so Korean text survives intact.
function psArgs(script, sta = false) {
  const enc = Buffer.from(script, 'utf16le').toString('base64');
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...(sta ? ['-STA'] : []), '-WindowStyle', 'Hidden', '-EncodedCommand', enc];
}
function powershell(script, opts = {}) {
  return run('powershell.exe', psArgs(script, opts.sta), opts);
}

// ---------------- OBS ----------------
export async function findObs(configured) {
  const candidates = [];
  if (configured) candidates.push(configured);
  if (isWin) {
    for (const key of ['HKLM\\SOFTWARE\\OBS Studio', 'HKLM\\SOFTWARE\\WOW6432Node\\OBS Studio']) {
      const r = await run('reg.exe', ['query', key, '/ve']);
      const m = /REG_SZ\s+(.+)/.exec(r.stdout);
      if (m) candidates.push(path.join(m[1].trim(), 'bin', '64bit', 'obs64.exe'));
    }
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files']) {
      if (base) candidates.push(path.join(base, 'obs-studio', 'bin', '64bit', 'obs64.exe'));
    }
    candidates.push('C:\\Program Files (x86)\\Steam\\steamapps\\common\\OBS Studio\\bin\\64bit\\obs64.exe');
  }
  for (const c of candidates) {
    let p = c;
    // Accept the install folder too, not just the exe.
    try {
      if (fs.statSync(p).isDirectory()) p = path.join(p, 'bin', '64bit', 'obs64.exe');
    } catch {}
    // only ever start OBS itself — a changed setting must not be able to start another program
    if (!/^obs(64|32)?\.exe$/i.test(path.basename(p))) { if (c === configured) console.log(`[obs] ignoring an OBS path that isn't obs64.exe: ${p}`); continue; }
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const OBS_EXE_NAMES = ['obs64.exe', 'obs32.exe', 'obs.exe'];
const OBS_EXE_RE = /^obs(64|32)?\.exe$/i;
function obsTargetNames(exe) {
  const base = exe ? path.basename(exe) : '';
  return OBS_EXE_RE.test(base) ? [base] : OBS_EXE_NAMES;
}

// when the running OBS was started (Date ms), or null
export async function obsStartTime(deps = {}) {
  const { isWin: onWin = isWin, powershell: ps = powershell, exe } = deps;
  if (!onWin) return process.env.MOCK_OBS_UPTIME_H ? Date.now() - Number(process.env.MOCK_OBS_UPTIME_H) * 3600000 : null;
  const names = obsTargetNames(exe).map((n) => n.replace(/\.exe$/i, '')).join(',');
  const r = await ps(`$p = Get-Process -Name ${names} -ErrorAction SilentlyContinue | Sort-Object StartTime | Select-Object -First 1; if ($p) { [Console]::Out.Write(([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()) }`, { timeout: 8000 });
  const n = Number(String(r.stdout || '').trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

export async function isObsRunning(deps = {}) {
  const { isWin: onWin = isWin, run: runFn = run, exe } = deps;
  if (!onWin) return false;
  const r = await runFn('tasklist.exe', ['/FO', 'CSV', '/NH']);
  const names = obsTargetNames(exe).map((n) => n.replace('.', '\\.')).join('|');
  const re = new RegExp(`^"(?:${names})",`, 'im');
  return re.test(r.stdout || '');
}

// Asks OBS to close the normal way (like clicking ✕: no /F, so it saves its settings and doesn't come back
// in "safe mode"). Resolves true once it's gone, false if it's still there after `ms`.
export async function closeObs(ms = 25000, deps = {}) {
  const { isWin: onWin = isWin, run: runFn = run, isRunning = isObsRunning, exe, pollMs = 500 } = deps;
  if (!onWin) return true;
  for (const name of obsTargetNames(exe)) {
    const r = await runFn('taskkill.exe', ['/IM', name]);
    const so = decodeOutput(r.stdoutRaw ?? r.stdout);
    const se = decodeOutput(r.stderrRaw ?? r.stderr);
    const taskErr = [se.utf8, se.eucKr, r.stderrEucKr, so.utf8, so.eucKr, r.stdoutEucKr].filter(Boolean).join('\n');
    if (!r.ok && /access is denied|액세스가 거부/i.test(taskErr)) {
      throw new Error('OBS가 관리자 권한으로 실행 중이라 닫을 수 없어요 — 방송 PC에서 직접 닫은 뒤 다시 켜 주세요');
    }
  }
  for (let t = 0; t < ms; t += pollMs) {
    await new Promise((r) => setTimeout(r, pollMs));
    if (!(await isRunning({ isWin: onWin, run: runFn, exe }))) return true;
  }
  return false;
}

// OBS opened from its own shortcut has no remote-debugging port (영도 클릭 전달, 광고 넘기기, 치지직 리모컨 need
// it). Add Allmind's options to every OBS shortcut we can write: desktop, taskbar pins, Start menu.
// Shortcuts in the all-users Start menu need admin rights: counted as "denied", not an error.
export async function fixObsShortcuts() {
  if (!isWin) return { fixed: 0, already: 0, denied: 0, dryRun: true };
  const r = await powershell(`
$ErrorActionPreference = 'SilentlyContinue'
$args2 = '${OBS_DEBUG_ARGS.join(' ')}'
$sh = New-Object -ComObject WScript.Shell
$dirs = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory'),
  (Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar'),
  [Environment]::GetFolderPath('StartMenu'), [Environment]::GetFolderPath('CommonStartMenu'))
$fixed = 0; $already = 0; $denied = 0; $seen = @{}
foreach ($d in $dirs) {
  if (-not $d -or -not (Test-Path -LiteralPath $d)) { continue }
  foreach ($f in Get-ChildItem -LiteralPath $d -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue) {
    if ($seen[$f.FullName]) { continue }; $seen[$f.FullName] = 1
    $l = $sh.CreateShortcut($f.FullName)
    if ($l.TargetPath -notlike '*\\obs64.exe') { continue }
    if ($l.Arguments -like '*remote-debugging-port*') { $already++; continue }
    $l.Arguments = ($l.Arguments + ' ' + $args2).Trim()
    try { $l.Save(); $fixed++ } catch { $denied++ }
  }
}
[Console]::Out.Write("$fixed $already $denied")`, { timeout: 30000 });
  const [fixed, already, denied] = String(r.stdout || '').trim().split(/\s+/).map((n) => Number(n) || 0);
  console.log(`[obs] shortcuts: ${fixed} fixed, ${already} already fine, ${denied} need admin`);
  return { fixed, already, denied };
}

// Starts OBS from its own folder (or it can't find its files) with the
// browser-debugging flags. Goes through Start-Process (the same path as a
// double-click), so an OBS set to "Run as administrator" shows the normal
// Windows admin prompt instead of failing silently.
// `deps` lets tests stub the platform.
let launchChain = Promise.resolve();
export function launchObs(exe, deps = {}) {
  // one launch at a time: a second request waits, then sees the OBS the first one started
  const run = launchChain.then(() => launchObsNow(exe, deps));
  launchChain = run.catch(() => {});
  return run;
}

async function launchObsNow(exe, deps) {
  const { isWin: onWin = isWin, isRunning = isObsRunning, powershell: ps = powershell, spawn: spawnFn = spawn } = deps;
  if (!onWin) throw new Error('OBS can only be started on Windows');
  // fresh check right before starting: a cached "not running" must never open a second OBS next to the user's own launch
  if (await isRunning()) {
    console.log('[obs] launch skipped: obs64.exe is already running');
    return { skipped: true };
  }
  const dir = path.dirname(exe);
  console.log(`[obs] launching ${exe}`);
  const r = await ps(
    `$ErrorActionPreference = 'Stop'
try {
  Start-Process -FilePath $env:SD_OBS -WorkingDirectory $env:SD_DIR -WindowStyle Normal -ArgumentList @(${OBS_LAUNCH_ARGS.map((a) => `'${a}'`).join(', ')})
  [Console]::Out.Write('ok')
} catch {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  [Console]::Out.Write('ERR:' + $_.Exception.Message)
}`,
    { timeout: 120000, env: { ...process.env, SD_OBS: exe, SD_DIR: dir } },
  );
  const out = (r.stdout || '').trim();
  // PowerShell writes its progress bar to stderr as CLIXML ("#< CLIXML …") — noise, not an error
  const err = String(r.stderr || '').trim();
  console.log(`[obs] Start-Process -> ${out || '(no output)'}${err && !err.startsWith('#< CLIXML') ? ` stderr: ${err.slice(0, 300)}` : ''}`);
  if (out === 'ok') return { started: true };
  if (r.err?.killed) throw new Error('관리자 권한(UAC) 확인 시간이 초과됐어요 — 방송 PC 화면(Parsec 등)에서 승인한 뒤 다시 확인해 주세요');
  // Rare: PowerShell itself unavailable. Fall back to a direct launch.
  if (!out.startsWith('ERR:')) {
    if (await isRunning()) { // PowerShell was slow: OBS may have been opened meanwhile
      console.log('[obs] launch skipped: obs64.exe is already running');
      return { skipped: true };
    }
    await new Promise((resolve, reject) => {
      const child = spawnFn(exe, OBS_LAUNCH_ARGS, { cwd: dir, detached: true, stdio: 'ignore' });
      child.once('spawn', () => { child.unref(); resolve(); });
      child.once('error', (e) => reject(new Error(e.code === 'UNKNOWN' || e.errno === -4094 ? '관리자 권한이 필요해요' : e.message)));
    });
    return { started: true };
  }
  const msg = out.slice(4);
  // "The operation was canceled by the user" = the admin prompt was declined.
  if (/cancel|취소/i.test(msg)) throw new Error('관리자 권한 요청이 취소됐어요');
  throw new Error(msg);
}

// ---------------- windows & browser ----------------
function findBrowser() {
  const pf = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const rel = [
    ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
    ['Google', 'Chrome', 'Application', 'chrome.exe'],
  ];
  for (const r of rel) for (const base of pf) {
    const p = path.join(base, ...r);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// Opens a page as its own app-style window (no tabs or address bar).
export function openAppWindow(url, { width = 480, height = 760 } = {}) {
  if (!desktop) {
    console.log(`[window] would open ${url}`);
    return;
  }
  const browser = findBrowser();
  if (browser) {
    const c = spawn(browser, [`--app=${url}`, `--window-size=${width},${height}`], { detached: true, stdio: 'ignore' });
    c.on('error', () => openInDefaultBrowser(url));
    c.unref();
    stampAppWindows(); // make the taskbar show it as Allmind, not Edge
  } else {
    openInDefaultBrowser(url);
  }
}

// ---------------- taskbar identity ----------------
// The Allmind window is Edge (or Chrome) in app mode, so the taskbar would call it "Microsoft Edge"
// and pinning it would pin Edge. Windows lets a window carry its own taskbar identity (AppUserModelID +
// "relaunch" command/name/icon); we set those on our app windows so they group as "Allmind" and
// "Pin to taskbar" creates an Allmind shortcut that starts the exe. The exe it points at must keep
// working across updates, so each start keeps a copy of the launcher at a fixed path.
export function stableLauncherPath() {
  return process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Allmind', 'Allmind.exe') : null;
}
export function ensureStableLauncher(version) {
  const from = process.env.ALLMIND_LAUNCHER; // set by the launcher exe that started us
  const to = stableLauncherPath();
  if (!desktop || !from || !to) return;
  try {
    const verFile = path.join(path.dirname(to), 'launcher.version');
    if (path.resolve(from).toLowerCase() === path.resolve(to).toLowerCase()) return; // we were started from it
    const have = fs.existsSync(to) && fs.existsSync(verFile) ? fs.readFileSync(verFile, 'utf8').trim() : '';
    if (have && cmpVersion(have, version) >= 0) return; // same or newer is already there
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to + '.tmp');
    fs.renameSync(to + '.tmp', to);
    fs.writeFileSync(verFile, version);
    console.log(`[window] launcher copy for the taskbar: ${to}`);
  } catch (e) {
    console.log(`[window] couldn't keep a launcher copy: ${e.message}`);
  }
}

// The exe the owner double-clicks (a download, a desktop shortcut…) is a self-contained snapshot of ONE
// version, so after an in-app update it would still start the old one — and ask for the update again.
// The launcher passes on which file the chain started from (ALLMIND_ORIGIN, kept across updates) and
// which exe started this process (ALLMIND_LAUNCHER). When those differ — we were started by an update —
// the original file is overwritten with the new launcher, in place and under the same name, so
// shortcuts to it keep working. Never replaces a file that is newer than ours (mtime), never fails loudly.
export function replaceLauncher(origin, from, log = console.log) {
  try {
    if (!origin || !from) return 'none';
    const o = path.resolve(origin);
    const f = path.resolve(from);
    if (o.toLowerCase() === f.toLowerCase()) return 'same';
    if (!fs.existsSync(o) || !fs.existsSync(f)) return 'missing';
    const so = fs.statSync(o);
    const sf = fs.statSync(f);
    if (so.size === sf.size) {
      const h = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      if (h(o) === h(f)) return 'synced';
    }
    if (so.mtimeMs > sf.mtimeMs) return 'newer'; // someone put a newer exe there
    const tmp = `${o}.new`;
    fs.copyFileSync(f, tmp);
    try { fs.utimesSync(tmp, sf.atime, sf.mtime); } catch {} // keep "same as the source" for the check above
    try {
      fs.renameSync(tmp, o); // replaces the old file when nothing holds it open
    } catch {
      // held open (virus scanner, still running): a running exe can be renamed, just not replaced
      const old = `${o}.old`;
      try {
        fs.rmSync(old, { force: true });
        fs.renameSync(o, old);
        fs.renameSync(tmp, o);
        try { fs.rmSync(old, { force: true }); } catch {}
      } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch {}
        try { if (!fs.existsSync(o) && fs.existsSync(old)) fs.renameSync(old, o); } catch {}
        throw e;
      }
    }
    log(`[update] replaced ${o} with the new version`);
    return 'replaced';
  } catch (e) {
    log(`[update] couldn't update ${origin}: ${e.message}`);
    return 'failed';
  }
}
export function syncOriginLauncher() {
  return desktop ? replaceLauncher(process.env.ALLMIND_ORIGIN, process.env.ALLMIND_LAUNCHER) : 'none';
}

const STAMP_SCRIPT = `
$ErrorActionPreference = 'Stop'
if (-not ('AllmindWin' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class AllmindWin {
  [StructLayout(LayoutKind.Sequential)] public struct PKEY { public Guid fmt; public uint pid; }
  [StructLayout(LayoutKind.Explicit, Size = 24)] public struct PV { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    [PreserveSig] int GetCount(out uint c);
    [PreserveSig] int GetAt(uint i, out PKEY k);
    [PreserveSig] int GetValue(ref PKEY k, out PV v);
    [PreserveSig] int SetValue(ref PKEY k, ref PV v);
    [PreserveSig] int Commit();
  }
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore ps);
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  static void SetStr(IPropertyStore ps, uint pid, string s) {
    PKEY k = new PKEY(); k.fmt = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"); k.pid = pid;
    PV v = new PV(); v.vt = 31; v.p = Marshal.StringToCoTaskMemUni(s);
    ps.SetValue(ref k, ref v);
  }
  static string GetStr(IPropertyStore ps, uint pid) {
    PKEY k = new PKEY(); k.fmt = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"); k.pid = pid;
    PV v;
    if (ps.GetValue(ref k, out v) != 0 || v.vt != 31 || v.p == IntPtr.Zero) return "";
    return Marshal.PtrToStringUni(v.p) ?? "";
  }
  // Allmind's own app windows: titled exactly "Allmind" (settings, dashboard) or a loaded module's window title, owned by Edge/Chrome
  // (a normal browser tab's window would be "Allmind - Microsoft Edge").
  // Only (re)stamps a window whose identity isn't ours yet — Edge may reset it after we set it.
  public static int Stamp(string id, string cmd, string name, string icon, string titles) {
    string[] want = titles.Split('|');
    int n = 0;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      StringBuilder sb = new StringBuilder(256); GetWindowText(h, sb, 256);
      string title = sb.ToString();
      if (Array.FindIndex(want, t => t.Equals(title, StringComparison.OrdinalIgnoreCase)) < 0) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      string pn = ""; try { pn = Process.GetProcessById((int)pid).ProcessName.ToLowerInvariant(); } catch {}
      if (pn != "msedge" && pn != "chrome") return true;
      Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
      IPropertyStore ps;
      if (SHGetPropertyStoreForWindow(h, ref iid, out ps) != 0 || ps == null) return true;
      if (GetStr(ps, 5) == id) return true;
      SetStr(ps, 5, id); SetStr(ps, 2, cmd); SetStr(ps, 4, name); SetStr(ps, 3, icon);
      ps.Commit(); n++;
      return true;
    }, IntPtr.Zero);
    return n;
  }
}
'@
}
$exe = $env:SD_EXE
$total = 0
for ($i = 0; $i -lt 30; $i++) {
  $total += [AllmindWin]::Stamp('Hoshia.Allmind', ('"' + $exe + '"'), 'Allmind', ($exe + ',0'), $env:SD_TITLES)
  Start-Sleep -Milliseconds 500
}
[Console]::Out.Write("stamped $total")
`;
let stamping = false;
let lastStamp = 0;
// M3: titles to tag, from src/module-ui.js stampTitles() once the modules are loaded ('Allmind' until then; null = never)
let stampTitleList = 'Allmind';
export function setAppWindowTitles(titles) { stampTitleList = titles; }
// also called by the settings page when it loads or gets focus (POST /api/launcher/taskbar): the window may
// appear later than the 15 s after we open it (slow Edge start, Edge restoring it) or Edge may reset it
export function stampAppWindows() {
  const exe = stableLauncherPath();
  if (!desktop || !stampTitleList || !exe || !fs.existsSync(exe) || stamping || Date.now() - lastStamp < 5000) return;
  stamping = true;
  lastStamp = Date.now();
  powershell(STAMP_SCRIPT, { timeout: 40000, env: { ...process.env, SD_EXE: exe, SD_TITLES: stampTitleList } }).then((r) => {
    stamping = false;
    const out = r.ok ? r.stdout.trim() : `failed — ${(r.stderr || r.err?.message || '').trim().slice(0, 300)}`;
    if (out !== 'stamped 0') console.log(`[window] taskbar identity: ${out}`);
  });
}

export function openInDefaultBrowser(url) {
  if (!desktop) return console.log(`[browser] would open ${url}`);
  // Not `cmd /c start`: cmd treats every & in the address as "next command", so a login URL such as
  // …?clientId=…&redirectUri=…&state=… arrived cut off after the first parameter (치지직: "state 존재하지 않습니다").
  spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

// The real Desktop folder (it can be moved into OneDrive, so ask Windows).
export async function desktopDir() {
  if (isWin) {
    const r = await powershell("[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; [Console]::Out.Write([Environment]::GetFolderPath('Desktop'))");
    const d = r.stdout.trim();
    if (d && fs.existsSync(d)) return d;
  }
  return path.join(os.homedir(), 'Desktop');
}
export function showInFolder(file) {
  if (isWin) spawn('explorer.exe', [`/select,${file}`], { detached: true, stdio: 'ignore' }).unref();
  else console.log(`[window] would show ${file}`);
}

export function openFolder(dir) {
  if (isWin) spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
}

// A plain Windows message box (used when there's no window to show errors in).
export async function alertBox(text, title = 'Allmind') {
  if (!desktop) return console.error(`[alert] ${text}`);
  await powershell(
    `Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show($env:SD_TEXT, $env:SD_TITLE)`,
    { timeout: 10 * 60 * 1000, env: { ...process.env, SD_TEXT: text, SD_TITLE: title } },
  );
}

// ---------------- native folder picker ----------------
export async function pickFolder(start) {
  if (!isWin) return null;
  const script = `
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; WindowState = 'Minimized' }
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = 'BGM 음악 폴더를 선택하세요'
$d.ShowNewFolderButton = $false
$start = $env:SD_START
if ($start -and (Test-Path -LiteralPath $start)) { $d.SelectedPath = $start }
if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }
`;
  const r = await powershell(script, { sta: true, timeout: 10 * 60 * 1000, env: { ...process.env, SD_START: start || '' } });
  const out = r.stdout.trim();
  return out || null;
}

// ---------------- firewall ----------------
// Without an inbound rule the main PC's connection just times out.
// Reading rules needs no admin; adding one shows the Windows admin prompt.
const FW_NAME = 'Allmind';
const FW_NAMES_OLD = ['Arkbird', 'Stream Desk']; // rule names before the renames; still honoured, replaced on next "방화벽 허용"
const FW_ALL = [FW_NAME, ...FW_NAMES_OLD].map((n) => `'${n}'`).join(',');
export async function firewallStatus(port) {
  if (!desktop) return { ok: true, checked: false };
  const r = await powershell(`
$r = Get-NetFirewallRule -DisplayName ${FW_ALL} -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and $_.Action -eq 'Allow' }
$ports = @($r | Get-NetFirewallPortFilter | ForEach-Object { $_.LocalPort })
[Console]::Out.Write(($ports -join ','))`);
  const ports = r.stdout.trim().split(',').filter(Boolean);
  return { ok: ports.includes(String(port)) || ports.includes('Any'), checked: true };
}
export async function allowFirewall(port) {
  if (!desktop) return;
  const inner = `Remove-NetFirewallRule -DisplayName ${FW_ALL} -ErrorAction SilentlyContinue; New-NetFirewallRule -DisplayName '${FW_NAME}' -Direction Inbound -Protocol TCP -LocalPort ${Number(port)} -Action Allow -Profile Any | Out-Null`;
  const enc = Buffer.from(inner, 'utf16le').toString('base64');
  const r = await powershell(
    `$ErrorActionPreference = 'Stop'
try {
  Start-Process -FilePath powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', '${enc}')
  [Console]::Out.Write('ok')
} catch {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  [Console]::Out.Write('ERR:' + $_.Exception.Message)
}`,
    { timeout: 120000 },
  );
  const out = r.stdout.trim();
  console.log(`[firewall] add rule -> ${out}`);
  if (out.startsWith('ERR:')) throw new Error(/cancel|취소/i.test(out) ? '관리자 권한 요청이 취소됐어요' : out.slice(4));
}

// ---------------- start with Windows ----------------
function startupDir() {
  return path.join(process.env.APPDATA || os.homedir(), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}
function startupShortcut() {
  return path.join(startupDir(), 'Allmind.lnk');
}
export function runAtLoginEnabled() {
  return isWin && fs.existsSync(startupShortcut());
}
export async function setRunAtLogin(on, exe) {
  if (!desktop) return;
  const lnk = startupShortcut();
  if (!on) {
    try { fs.unlinkSync(lnk); } catch {}
    return;
  }
  await powershell(`
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:SD_LNK)
$s.TargetPath = $env:SD_EXE
$s.WorkingDirectory = Split-Path -Parent $env:SD_EXE
$s.Arguments = '--minimized'
$s.Save()
`, { env: { ...process.env, SD_LNK: lnk, SD_EXE: exe } });
}

// ---------------- tray icon ----------------
// A tiny PowerShell process owns the tray icon and prints the menu choice
// on stdout. It exits on its own if Allmind goes away.
export function startTray({ exe, onOpen, onDashboard, onModule, onQuit, labels }) {
  if (!desktop) return null;
  const script = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$ni = New-Object System.Windows.Forms.NotifyIcon
try { $ni.Icon = [System.Drawing.Icon]::ExtractAssociatedIcon($env:SD_EXE) } catch { $ni.Icon = [System.Drawing.SystemIcons]::Application }
$ni.Text = 'Allmind'
$menu = New-Object System.Windows.Forms.ContextMenuStrip
function Say($w) { [Console]::Out.WriteLine($w); [Console]::Out.Flush() }
$a = $menu.Items.Add($env:SD_L_OPEN); $a.add_Click({ Say 'open' })
$b = $menu.Items.Add($env:SD_L_DASH); $b.add_Click({ Say 'dashboard' })
if ($env:SD_L_MODULE) { $x = $menu.Items.Add($env:SD_L_MODULE); $x.add_Click({ Say 'module' }) }
[void]$menu.Items.Add('-')
$c = $menu.Items.Add($env:SD_L_QUIT); $c.add_Click({ Say 'quit'; $ni.Visible = $false; [System.Windows.Forms.Application]::Exit() })
$ni.ContextMenuStrip = $menu
$ni.add_MouseClick({ param($s, $e) if ($e.Button -eq 'Left') { Say 'open' } })
$ni.Visible = $true
$t = New-Object System.Windows.Forms.Timer
$t.Interval = 2000
$t.add_Tick({ if (-not (Get-Process -Id ([int]$env:SD_PID) -ErrorAction SilentlyContinue)) { $ni.Visible = $false; [System.Windows.Forms.Application]::Exit() } })
$t.Start()
[System.Windows.Forms.Application]::Run()
`;
  const child = spawn('powershell.exe', psArgs(script, true), {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, SD_EXE: exe, SD_PID: String(process.pid), SD_L_OPEN: labels.open, SD_L_DASH: labels.dashboard, SD_L_MODULE: labels.module || '', SD_L_QUIT: labels.quit },
  });
  child.on('error', () => {});
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const cmd = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (cmd === 'open') onOpen();
      if (cmd === 'dashboard') onDashboard();
      if (cmd === 'module') onModule?.();
      if (cmd === 'quit') onQuit();
    }
  });
  const kill = () => { try { child.kill(); } catch {} };
  process.on('exit', kill);
  return { stop: kill };
}

// "이 PC에서 지우기": delete these folders/files once this process has exited (its own exe, log file and
// settings are in use until then). A hidden PowerShell waits for our pid, then retries for ~30 s.
export function removeAfterExit(paths) {
  if (!desktop) return false;
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
try { Wait-Process -Id ([int]$env:SD_PID) -Timeout 60 } catch {}
$paths = $env:SD_PATHS -split '\\|'
for ($i = 0; $i -lt 15; $i++) {
  $left = @($paths | Where-Object { $_ -and (Test-Path -LiteralPath $_) })
  if ($left.Count -eq 0) { break }
  foreach ($p in $left) { Remove-Item -LiteralPath $p -Recurse -Force }
  Start-Sleep -Seconds 2
}`;
  spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', script], {
    detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, SD_PID: String(process.pid), SD_PATHS: paths.join('|') },
  }).unref();
  return true;
}
