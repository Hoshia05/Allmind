# Allmind — Things learned the hard way

Moved from [CLAUDE.md](../../CLAUDE.md). Read `CLAUDE.md` first for working rules, build/release steps, and dev/test commands.

## Things learned the hard way

- **OBS screenshots aren't free**: each preview frame is an extra scene render on the
  stream PC's GPU. 60 fps previews measurably dropped stream frames; 30 fps didn't.
  The guard ignores skips during scene transitions (stinger) and one-off blips.
- **Moving an iframe in the DOM reloads it** (the old 위플챗 page lost its chat that way).
  `dock.js` only moves nodes when needed; tabs hide with a class, never by moving.
- A hidden scene item is "inactive": OBS stops its audio. The BGM/Soundboard sources
  must stay visible (the owner scales their group to 0 instead of hiding).
- **OBS accepts the WebSocket before it has loaded its scene collection** (Allmind usually starts OBS itself and
  connects within a second); requests then fail with code 207 and every module concluded "source not found" for good
  (owner's bug, fixed 0.36.1). `obs.js` now emits `connected` only after `GetSceneList`/`GetInputList` succeed
  (`_whenReady`), re-emits it on `SceneCollectionChanged`, and `server.js` re-checks missing sources every 10 s while a
  dashboard is open. Mock: `MOCK_OBS_LOADING_MS=6000`. Request errors carry `err.code` (600 = not found).
- **Taskbar identity** (`win.js` `stampAppWindows`, 0.20.2): the settings/dashboard window is Edge `--app`, tagged by
  PowerShell/C# with AppUserModelID `Hoshia.Allmind` + relaunch command (`%LOCALAPPDATA%\Allmind\Allmind.exe`) so it groups
  under the pinned icon. It used to tag only during the 15 s after Allmind opened the window, once per window; the owner
  saw two icons again (0.36.5): now the tag is re-checked (read, set only if not ours) whenever the settings page loads or
  gets focus (`POST /api/launcher/taskbar`, throttled 5 s). The second icon in the owner's screenshot was the **Xylem** window (title "Xylem", same favicon, never tagged) — 0.36.6 tags titles `Allmind|Xylem`, and the Xylem page asks for the check too when opened on 127.0.0.1. Windows-only, can't be tested here. A pin of the exe file
  itself has another identity — unpin it and pin the running window instead.
- **Studio stream 2026-10-30 (one PC + Warudo on another PC via NDI)**, fixed in 0.36.9: network drops → OBS output
  `RECONNECTING`/`RECONNECTED` (`streamReconnect` in the snapshot, banner, report problem); after the drop OBS hit
  "Max audio buffering" (960 ms, source NDI) — audio stays late until OBS restarts: `src/obslog.js` tails the newest OBS
  log (`ALLMIND_OBS_LOG_DIR` for tests) for `total audio buffering is now N ms` → `obsAudio` (≥300 ms = warn, banner, 점검,
  report). 3 stream starts in 8 min → `report.js` reopens the last report if a stream starts within 10 min (`recent`);
  Drive waits 5 min after a stream ends. Multi-RTMP there had 0 audio configs and never started (YouTube archive missing).
  Mock: `node tools/dev/obs.mjs MockEmit '{"eventType":…,"eventData":…}'` sends any OBS event.
- **OBS opened by hand** has no `--remote-debugging-port` → no 클릭 전달 / 광고 넘기기 / 리모컨 (studio log: "OBS가 이미 실행
  중이에요"). 0.36.10: `obsDebug` (fetch :9222/json/version on connect + in the 10-s re-check) → dashboard banner with
  "OBS 다시 켜기" (`POST /api/obs/relaunch`: refuses while streaming/recording, `win.closeObs()` = `taskkill /IM obs64.exe`
  without /F so OBS saves and doesn't come back in safe mode, then `startObs()`); settings "OBS 바로가기 고치기"
  (`win.fixObsShortcuts()`: adds the options to obs64.exe .lnk files on desktop, taskbar pins, Start menu; all-users ones
  need admin → `denied`). Mock: `MOCK_NO_DEBUG=1`. Close/relaunch and .lnk editing are Windows-only, untested here.
- Real OBS sends `RecordStateChanged STOPPED` only after the file is finished (seconds
  later) — use `STOPPING` for timing. Hybrid MP4 is needed for record chapters.
- **`outputPath` after a split is the FIRST file** (stream of 2026-12-25; obs-websocket reads the output's `path`
  setting, which a split doesn't change). Take a split part's name from `RecordFileChanged` only. The mock does the same.
- OBS's own state isn't reset between streams unless it restarts; the owner's frame drops
  were mostly an OBS left open ~25 h. Ask for the OBS log (`%APPDATA%\obs-studio\logs`,
  end-of-session lagged/skipped-frame lines) and `data\allmind.log` (`[guard]` lines)
  when diagnosing performance.
- `dock.js` slot heights are *shares* of a column (flex-grow). Shares below 1 in total
  leave a panel only part-filling its column, so `normalize()` keeps each column's shares
  summing to its slot count and `render()` rescales over the visible slots (채팅 숨기기).
- 클릭 전달 (`Interact`) finds the 영도 page in OBS by the source's URL, which only comes from
  `DonationViewer.refreshInfo()`. It re-asks while the URL is missing and `urlHint` explains
  why (no source / not a Browser source / empty URL). Local-file Browser sources use `file:///`.
- iPad Safari can't read the MJPEG stream reliably; the client falls back to long-poll
  `/api/frame` automatically.
- **Request guard** (0.39.1, `docs/plans/security.md`): every request passes `guard()` in `server.js` — Host must be an
  IP / localhost / this PC's name / `server.allowedHosts`; non-GET requests with an `Origin` must be same-origin; `GET /deck/<action>`
  refused for cross-site `Sec-Fetch-Site`. New client code: same-origin fetches just work; never add CORS headers or an
  Origin-less exception for a browser path. `findObs()` only starts `obs64.exe`. Next steps in the plan: deck token on by default.
- **Optional PIN for other devices** (0.41.0, `src/access.js`, `docs/plans/security.md`): checked right after `guard()` by
  `pinNeeded(path)` — new `/api/*` routes are covered automatically; an endpoint an **OBS overlay** calls must go in
  `PIN_FREE_API` (or a path prefix in `PIN_FREE_PREFIX`), a new dashboard-like page in `PIN_PAGES`. `isSelf(req)` (loopback or this PC's own addresses) is never
  asked; `isLocal` (loopback only) still guards the settings routes. `/deck/*` relies on `deck.token` (`authorized(params,
  trusted)` — the stream PC needs no key). Test as "another device": `ALLMIND_SELF_LOOPBACK_ONLY=1 sh tools/dev/up.sh`, then
  use `http://$(hostname -I | awk '{print $1}'):8080`.
- **Remote-access modes** (2026-11-23, released in 0.48.0; `docs/plans/archive/remote-access.md`): `src/netmode.js` (pure: `classify(addr)` →
  loopback/tailnet/private/public, `allowed(mode, cls, self)`, `modeOf(config.server)` = `server.remoteAccess` or migrated from
  `server.host`, `hostFor(mode)`, `proxyHeader(headers)`, `parseDnsName()`). `server.js`: module-level `MODE` (bind = `hostFor(MODE)`);
  the first block of the request handler refuses a device the mode doesn't allow, and any request **from the stream PC itself**
  carrying Tailscale Serve/Funnel headers (`Tailscale-User-*`, `Tailscale-Headers-Info`, `Tailscale-Funnel-Request`,
  `X-Forwarded-For/-Host`) — plain 403, or `lan-off` JSON on `/api/v1`, `[access]` log line once a minute per reason. It runs
  **before** `guard()` and the PIN; keep it first. `TS` + `refreshTailscale()` read `tailscale status --json` (PATH, then
  `%ProgramFiles%\Tailscale\tailscale.exe`, 2 s timeout, ≤ 1×/min, never at start-up's critical path) → `Self.DNSName` joins
  `ownNames()`. Settings: `POST /api/launcher/remote-mode {mode}` (lan ↔ tailscale live + `kickDisallowed()`; to/from off =
  `restart()`), `GET /api/launcher/access` adds `remoteAccess`, labeled `addresses`, `tailscale`, `warnings`; every view keeps
  `lanAccess` (= mode isn't off); the main settings form no longer sends `lanAccess` (an old `false` still means off). Card: the 3-way
  choice `#modeBox` in 다른 기기에서 열기. Tests: `node --test tools/dev/test-netmode.mjs`, `node tools/dev/test-remote.mjs` (needs
  `.dev/` fixtures made once by `up.sh`; ffmpeg isn't found when node spawns `up.sh`). A local reverse proxy in front of Allmind is
  not supported (its forwarded headers are refused).

- Never ask for or keep `service.json` / Multi-RTMP config — they contain stream keys. Same for
  `google-auth.json` / `chzzk-auth.json` (refresh tokens). The YouTube key Allmind creates is shown
  only in the local settings window and never stored (only the stream id).
- **VTube Studio**: use the `ws` package with `perMessageDeflate: false` — with Node's built-in WebSocket VTS's
  token answer arrived as an empty frame (0.35.3). Custom-image item file names must be 8–32 chars of letters,
  digits and hyphens ending `.png`/`.jpg` (no underscores; `allmind-<sha1 12>.png`), the mock enforces it.
  The owner enters the main PC's LAN address (e.g. `192.168.x.x:8001`); 127.0.0.1 is the stream PC itself.
- Not verified against the real services yet (mock only): Google unverified-app login, auto-start of
  a fresh broadcast on Allmind's own key, Drive upload of a multi-GB file, CHZZK app registration /
  redirect URL (`http://localhost:<port>/api/chzzk-open/callback`), `/open/v1/users/me`, tag rules.

## Windows dev & owner's machine

**On Windows** (Git Bash, verified 2026-11-22 on the owner's main PC): the same commands work. Needs Node ≥ 22.4 and ffmpeg
for the fixtures; if ffmpeg isn't on PATH, pass its folder: `FFMPEG_DIR="/c/path/to/ffmpeg/bin" sh tools/dev/up.sh` (only the first
run, which makes `.dev/`, needs it). Clone with **LF line endings** (`git clone -c core.autocrlf=false …`): with Git for Windows'
default `autocrlf=true` the `.sh` files get CRLF and `sh` fails on them. `up.sh` sets `ALLMIND_DEV=1` (`win.isDev`), which on
Windows skips the tray icon, app windows (`openAppWindow` / default browser only log "would open"), the `%LOCALAPPDATA%\Allmind`
launcher copy and origin sync, taskbar tagging, the firewall check/rule, run-at-login, `alertBox` and remove-all's deleter; updater
downloads go to `.dev/updates`, the mock's recordings/Drive to `.dev/rec`, `.dev/drive`, the OBS log tail to `.dev/obs-logs`.
Nothing is written to `%APPDATA%\Allmind` or `%LOCALAPPDATA%\Allmind` (from source, `CONFIG_DIR` is the checkout anyway). Still
real on Windows in dev: TTS (PowerShell `System.Speech` → `.dev/data/tts`), the OBS-uptime PowerShell query, folder pickers you click.
`down.sh` stops the native node processes from Git Bash too. Never run the built exe on a dev PC: it uses `%APPDATA%\Allmind`.
Logs: `.dev/server.log`, `.dev/mock.log`. Playwright + Chromium are available for UI
checks and screenshots (no WebKit, so Safari/iPad behaviour can't be tested here).
Use **Python** Playwright (`python3 -I script.py`, `from playwright.sync_api import sync_playwright`) where it's installed;
in cloud sessions only Node Playwright may be there (`require('playwright')`, run a `.cjs` from the scratchpad). Put test scripts in the scratchpad, not the repo.

## The owner's machine

When the session is linked to the owner's computer (`mcp__remote-devices__*`), it is the
**stream PC**. Folder access must be requested per folder (`device_request_folder_access`);
`%APPDATA%\Allmind` can't be granted, so ask the owner for logs. To install a build:
`SendUserFile` the exe, then `device_commit_files` it into `~/Downloads` (the owner keeps
`Allmind-<ver>.exe` there). There's no device shell, and files can't be deleted.
