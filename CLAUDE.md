# Allmind — notes for Claude

(Names so far: Stream Desk → Arkbird (0.17.0) → **Allmind (0.20.0)**. The old-name compatibility code (settings import from `%APPDATA%\Arkbird`/`StreamDesk`, old startup shortcuts, the duplicate `Arkbird-X.Y.Z.exe` release asset, `%LOCALAPPDATA%\Arkbird` cleanup) was removed in the 0.30.1 audit; only the old firewall rule names are still honoured (`FW_NAMES_OLD`), because the owner's PC may still have an "Arkbird" rule. The GitHub repo is `Hoshia05/Allmind` (renamed CentralStreamingHQ → ArkBird → Allmind; old URLs redirect).)

Allmind is a one-exe dashboard for a two-PC Chzzk (치지직) VTuber stream (호시아).
It runs on the **stream PC** next to OBS (Ryzen 3600X + RTX 2070, meant to run only
OBS + Allmind) and is used from browsers on the main PC, an iPad and a phone.
It talks to OBS over obs-websocket v5, to OBS's browser sources over Chrome DevTools
(OBS is started with `--remote-debugging-port=9222`), and to Chzzk's web endpoints.

## Working rules (the owner's standing preferences)

- **Talk to the owner in English unless they write Korean.** All UI text and the README are **Korean**.
- **Commit locally; push `main` once a change is finished and tested.** The owner said on 2026-10-19
  that pushing anytime is fine (they work remotely and update through the in-app updater). A push that
  bumps the version publishes a release automatically — so only bump when the owner wants a release.
  Don't push half-done work. (See "GitHub" below.) Never push tags or create releases yourself — blocked;
  the Actions workflow does it.
- **Deliverable = one exe.** After a change: bump the version, build, send
  `dist/Allmind-<ver>.exe` to the owner as a file, and delete the previous exe from `dist/`.
  No README/zip alongside unless asked.
- **Lean matters.** Every OBS request and every preview frame costs the stream PC.
  Prefer OBS events over polling; poll only while a dashboard is open (`clients.size`).
- **Test against the mock before claiming something works**, and say plainly what was
  only tested with the mock (real OBS/Chzzk/Google behaviour can differ).
- Commit messages end with the attribution lines the session provides.
- **UI wording** (cleanup 0.40.1 — keep it consistent): 해요체 everywhere; **리모컨** (not 리모콘); **광고 스킵** for YouTube
  ads (넘기기 is the 리모컨's donation-skip button); **설정 창**; **Google** (not 구글); no English in anything the owner
  sees, including fallback toasts and errors thrown from `src/` (they reach the dashboard via `post()` → `toast(data.error)`).

- **Allmind stays standalone** (owner's rule, 2026-11-21). The platform is public (MIT) and other streamers may run it, so it
  must work without Xylem and without the AI assistant, and must never depend on a beta feature. New viewer-game / assistant
  code goes through optional modules and the platform's local API, never into core paths. The owner plans Xylem as its own
  module with a strict identity (first `modules/xylem/` behind a small module contract, later its own repo); the assistant is a
  separate process that is only a client of the local API. Known gap: `src/server.js` still imports every Xylem module
  statically, so the platform can't run without them yet. The event API for Xylem/the assistant must use its own client set like
  `/deck/events` and must never count as an open dashboard (see "Lean matters").
  Plan: `docs/plans/modules.md`; open questions: vault note `Projects/Stream Sidekick/Suite Architecture.md`.
- **Keep the vault in sync** (owner's rule, 2026-11-21). When Allmind changes (release, merged feature, behavior-changing fix,
  architecture change), update the vault in the same session; see "Obsidian vault" below.

## Versioning, build, release

- Version lives in **two places**: `package.json` `"version"` and `VERSION` in `src/server.js`.
- First time in a session: `sh tools/setup-build.sh` (fetches Windows node.exe of the same
  version via npm, xz-embedded via git, zig via pip → `.build-tools/`, git-ignored).
- Build + verify: `sh tools/build-all.sh` → `dist/Allmind-<ver>.exe` (~20 MB;
  `dist/Allmind.exe` is the 82 MB unpacked app, don't send that).
- How it's built: `tools/build-exe.mjs` bundles `src/` with esbuild into a Node SEA with
  every file in `public/` as an asset; `tools/build-launcher.mjs` wraps it in a tiny C
  launcher (`tools/launcher/launcher.c`) that unpacks an xz payload. New files in
  `public/` are picked up automatically.
- **Release is automatic** (`.github/workflows/release.yml`): bump the version in both places, add
  Korean notes as `docs/release-notes/X.Y.Z.md` (copy `TEMPLATE.md`), commit, and — when the owner
  says push — push `main`. GitHub Actions builds the exe and publishes release `vX.Y.Z` with the exe
  + `THIRD_PARTY_NOTICES.txt`; the in-app updater then offers it. No notes file → it creates a
  **draft** instead (owner publishes it on github.com). Nothing happens if `vX.Y.Z` already exists.
  Still send the owner the exe from the local build for immediate testing. The workflow can't be
  tested locally; if a run fails, read it on the repo's Actions tab (owner pastes the error).

## GitHub

Repo: `Hoshia05/Allmind` (public, MIT). The session can push `main` but
**cannot** create repos, push tags, or touch releases (403). If the repo isn't attached,
attach it with the add_repo tool (access: push), clone it, then push **from that clone**:
`git -C <clone> pull --ff-only <this checkout> main && git -C <clone> push origin main`.

**Owner's policy (2026-11-29): work straight from the repo, no permanent local copy.** GitHub `main` is the only working
copy. On the owner's PC, clone into a temporary folder (e.g. `/tmp/allmind-work`, LF endings, see below), make and test the
change there, push `main`, then delete the clone. Don't create or reuse a long-lived checkout anywhere on the owner's PCs; the
stream PC only runs the released exe.

## Develop & test (mock OBS + mock Chzzk, no Windows needed)

```
sh tools/dev/up.sh [MOCK_X=1 …]   # makes .dev/ fixtures + config, starts mock + server
                                   # dashboard: http://127.0.0.1:8080
sh tools/dev/down.sh               # always stop them when done
node tools/dev/obs.mjs StartRecord # send any obs-websocket request to the mock
node tools/dev/sse-stats.mjs 10    # what the dashboard receives per second
```
**Smoke test (M0, `docs/plans/modules.md`): `node tools/dev/smoke.mjs`** starts the mock, runs one call per Xylem feature + the
platform basics, stops it, and compares with `tools/dev/smoke-baseline.json` (`--running` = use a mock that is already up;
`--update-baseline` only when a behavior change is intended, and say so in the commit). It must pass before and after every
module/API step. On Windows it also fails if the run created `%APPDATA%/Allmind` or `%LOCALAPPDATA%/Allmind`.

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

Useful mock switches (`tools/mock-obs.js`): `MOCK_YD_INTRO=1` (영도 = alert, silence, video),
`MOCK_SKIP_EVERY_MS` / `MOCK_SKIP_TRANSITION=1` / `MOCK_OBS_STRUGGLES=1` (OBS skipped
frames, for the load guard), `MOCK_NO_CHAPTERS=1`, `MOCK_STOP_MS` (recording stop delay),
`MOCK_REQS=1` (prints OBS request counts every 20 s), `MOCK_TRACK_MS`, `MOCK_SB_MS`.
Google/CHZZK mocks (under :9333 `/g/…`, `/c/…`; fixtures point config there; logins bounce straight back):
`MOCK_YT_NOSTART=1`, `MOCK_YT_PUBLIC=1` (turns public when live), `MOCK_YT_NOFEED=1`, `MOCK_DRIVE_FAIL=n`
(n-th chunk fails once), `MOCK_DRIVE_DIR`, `MOCK_REC_SIZE=bytes` (size of the fake video), OBS `StartStream`/`StopStream`.
`ALLMIND_YT_CHECK_MS=4000` speeds up the YouTube checks for tests. Log in on the mock with
`curl -s -X POST localhost:8080/api/launcher/google-login -d '{}' -H 'content-type: application/json'` → `curl -sL <url>`.
Updater tests: `MOCK_UPDATE=9.9.9` (fake GitHub release on :9333; `MOCK_UPDATE_BAD=size|hash|mz`,
`MOCK_UPDATE_NODIGEST=1`), `MOCK_OFFLINE=1` (OBS not streaming — otherwise installs are refused).
From source the install is always a dry run (downloads + verifies, doesn't start the file); set
`ALLMIND_UPDATES_DIR` to keep it out of your home dir. The real Windows replace-and-restart can't be tested here.

## Code map

- `src/server.js` — HTTP + SSE server, wires everything, all `/api/*` routes, the OBS-load
  guard, the 영도-active logic (auto tab switch), launcher/settings endpoints (local only).
- `src/obs.js` — obs-websocket client (`call`, events re-emitted by name).
- `src/bgm.js` — BGM setlist on one OBS Media Source; 영도 auto-pause (sound level of the
  영도 source, `introHoldMs`, 리모컨 hold). Emits `change` (full state) and `pos` (progress only).
- **🔁 무한 반복** (`docs/plans/bgm-loop.md`, 0.40): `src/bgmloop.js` `BgmLoops` (settings `bgm-loops.json`, files `DATA_DIR/bgm-loops/<key>-a|b.opus`,
  ffmpeg from `bgm.ffmpeg` / `DATA_DIR/tools` / PATH / one-time gyan.dev download with SHA-256 check, Windows only) + `src/bgmloop-worker.js`
  `findLoop()` (runs via `new Worker(findLoop.toString(), {eval:true})` — keep it self-contained, no imports/outside refs). bgm.js: loop-ready
  track → file A, A ended → B with `looping:true`, `_loopPos()` maps OBS's cursor to the original track for the bar/seek, `loopChanged()` →
  `_leaveLoop()` continues in the original at the same spot. Routes `/api/bgm/loop*` (ids checked against the setlist — they're paths).
  0.43: seam waveform in the editor — `peaks(id,start,end,span,bins)` from `pcmCache` → `GET /api/bgm/loop/peaks` (min/max −127…127, ~10 KB):
  `heard` = before the loop end | from the loop start, `ghost` = before the start | after the end (a good seam = both overlap); client
  `wantWave()`/`drawWave()` in `app.js` (150 ms debounce, zoom ±2/±0.5/±0.1 s).
  **Memory (0.43.1):** the decoded track (~46 MB per 4 min) is dropped `PCM_KEEP_MS` (90 s) after its last use; `_pcm()` sizes one
  buffer from ffmpeg's `Duration:` and nulls it in the `close` handler — before, the chunk list stayed reachable through the child
  process's handlers and ~95 MB stayed for good after one editor session. The worker gets its copy by transfer. Measure with
  `node --expose-gc` + `process.memoryUsage().arrayBuffers` (Linux RSS keeps freed memory, so it isn't a fair number).
  Verified on the owner's ZERO (loop 179.511 s, seam 254.80→75.29 s); mock: `MOCK_MEDIA_SPEED=60`, real durations for `.opus`, `looping`
  honoured. A→B / B-restart gap in real OBS unmeasured.
- **BGM with the stream** (0.46.3): OBS starts a visible media source playing as soon as it loads (Allmind usually starts OBS with the
  dashboard), so `bgm._holdUntilStream()` (once per OBS connection, after `_onConnected`) pauses it off air if it's playing with cursor < 30 s
  (checks `GetStreamStatus` itself — never pauses a running stream after an Allmind restart; retries 4× / 2 s while the file opens);
  `bgm.streamStarted()` is called from the server only on OBS's `StreamStateChanged STARTED` event (not on connect) → play, or during 영도
  (pause mode) set `autoPausedBgm` so the release resumes it. `bgm.startWithStream: false` turns both off. Mock: `MOCK_BGM_AUTOPLAY=1`.
- **Chat scroll** (0.46.3): `chatStuck` changes only on the viewer's own scrolling (scroll events while the height changed are ignored);
  a `ResizeObserver` on `#chatList` scrolls to the bottom after any resize/hide/show while stuck (the browser resets scrollTop to 0 then).
- `src/soundboard.js` — soundboard: one Media Source "Soundboard", folder watched.
- `src/coverless.js` — art-free copies of MP3/FLAC (cover art made OBS audio buffering creep).
- `src/donation.js` — 영도 viewer (OBS screenshots), `Interact` (DevTools: click-through,
  ad skip), `ProgramViewer` (방송 화면), quality presets `QUALITY`.
- `src/feed.js` — `FrameFeed`: paced OBS screenshots shared by all viewers; adaptive fps; `fpsCap` from the guard.
- `src/studio.js` — scenes, mic mute/level, stream health (GetStats every 2 s only while watched).
- **OBS controls** (`docs/plans/obs-controls.md`, 0.44): `src/obspanel.js` `ObsPanel` — LIVE pill → sheet `#outWrap` (start = one press,
  stop = two presses) via `POST /api/obs/output`; opt-in pinned scene items / audio (`obs-pins.json`, picker `GET /api/obs/catalog`),
  events only, levels ride on `InputVolumeMeters` → `level` SSE `obs`. Panel `#obsPanel` (dock tab with 사운드보드, folded in fixed
  layouts, phone tab "할 일·OBS"). Mock has extra inputs (Webcam/Discord/…) and items with ids ≥ 10.
- `src/markers.js` — ⭐ marks + chat log for VOD Scout/SkyEye (record chapters + `<video>.markers.json`, format v2: `markers` + `chat`). Monotonic recording clock (pauses excluded, 60 s `GetRecordStatus` drift check), 15 s dirty-save, recovery after restart, `gap` items. Chat comes from `chzzk` `'live-chat'` (live CHAT/SPECIAL only, not the RECENT_RESULT replay); toggle `config.markers.saveChat` (off = v1, marks only).
- **✂ 파트 나누기** (`docs/plans/split.md`, 0.47): cut the recording + YouTube archive mid-stream, any number of times. `server.js` `splitRecording({title, ytTitle, fileName, mode})` (mutex `split.busy`, snapshot `split {busy, part, last}`, route `POST /api/record/split`, also `prep/apply {split:true}`): `markers.holdTitle()` pins part N's name → `youtube.prepareNext(title)` (verifies the current broadcast is `live`, creates + binds the next one with `enableAutoStart:false`; failure never stops the recording cut) → OBS `SplitRecordFile` (`markers.waitSplit()` on `RecordFileChanged {newOutputPath}`, obs-websocket ≥ 5.5; refusal → `youtube.discard()` + error with `canRestart`; `mode:'restart'` = StopRecord/StartRecord, explicit confirm, a few seconds gap, `markers.setPart`) → prep/`markers.holdAs(title)` for N+1 → `youtube.cut(handle)` (complete N, N+1 → live with `testing` fallback, ≤ 25 s, `splitting` flag pauses `check()`). `markers.js`: `_split` closes part N through the normal `_finish` (own markers file + `finished` → Drive item, named before prep changes) and `_begin`s part N+1 (`part`, clock 0); `obsOffset` = OBS's `outputDuration` at the cut (OBS may keep counting or restart from 0), `_obsT()` is used by sync/drift/mark/resync. While a part runs, the in-progress markers file also carries `allmind: {part, obs_offset, held_title}` (dropped when the part ends) so a restart of Allmind mid-part recovers the part clock and name (`_recover`; without the file the clock falls back to the part's start). Drive upload rule unchanged (after the stream). UI: `#splitCard` in the LIVE sheet (always shown; greyed + disabled with a hint while neither recording nor streaming, 0.47.1; input outside `#outBody`, which re-renders every second), `#prepSplit` in 방송 준비. Mock: `SplitRecordFile`/`RecordFileChanged`, `MOCK_SPLIT_FAIL=1`, `MOCK_SPLIT_RESET=1`, YouTube `transition` live/testing/complete with one live per key (`MOCK_YT_NEEDTEST=1`, `MOCK_YT_LIVEMS`). **Mock-only:** whether real OBS splits Hybrid MP4, the real YouTube gap and `testing` rules, chat following the new `liveChatId`.
- `src/google.js` — Google OAuth (desktop client, loopback callback `/api/google/callback`, PKCE), token store `DATA_DIR/google-auth.json` (secret!), `api()` + `fetchRetry`. **Two sign-ins in a row** (YouTube, then Drive; the callback 302s to the second consent) because Google answers a combined `youtube` + `drive.file` request with "Error 400 invalid_request: scopes that cannot be requested together"; tokens per group (`has('youtube'|'drive')`, `token(group)`), `api()` picks the group from the path. Plan: `docs/plans/google-archive.md`.
- `src/youtube.js` — YouTube archive guard: own reusable stream key, always one private auto-start broadcast ready, checks every 60 s only while OBS streams (force private, not-live alarm), ends it after. `fillTemplate`/`ymd` for `{date} - {title}`. Remembers the channel the key was made on; a login to another channel or "Stream not found" forgets the key (`_keyGone`) and asks for a new one. 0.36.2: if nothing arrives on our key, `_liveElsewhere()` lists `broadcastStatus=active` broadcasts — OBS often feeds YouTube's default key or an older key — makes that one private too, warns with the key's name, and `POST /api/youtube/adopt` (`adoptLive`, dashboard button) takes over that stream id + broadcast. Mock: `MOCK_YT_OTHERKEY=1` (OBS feeds a pre-made "기본 스트림 키" with an unlisted Stream-now broadcast). Binding our scheduled broadcasts to YouTube's *default* key after adopting is untested on real YouTube. 0.36.3: Allmind recognises its own broadcasts (`_ours`: ids in `st.made`, 0.36.7 — before that the description prefix `[allmind]`, still honoured; description is now `descFor()` = "2026년 10월 29일 방송", refreshed with the title at stream start, and `_retitle` remembers a legacy one's id before its mark disappears); `_ensureReady` reuses a waiting one of ours (`_upcomingOurs`, `broadcastStatus=upcoming`) before creating, `_tidy` deletes extra waiting ones of ours **on our key only** and **never while streaming** (owner saw several upcoming + YouTube starting one we weren't watching), and `check()` follows our own broadcast if YouTube started a different one. Mock: `POST /g/_yt/set {id,status}`, DELETE liveBroadcasts.
- `src/drive.js` — Drive upload queue (`DATA_DIR/uploads.json`): resumable 16 MB chunks, resumes after restart, never while streaming/recording, name from the longest-shown title (`markers.js` tracks it), markers file uploaded with `recording.file` = Drive name. `safeName`. Target = `config.drive.folder` (owner's own folder link, `parseFolderId`) — needs the **full `drive` scope** (0.30; drive.file can't see folders made in the browser; `google.driveFull()`, `needsReauth`), else the self-made "Allmind 녹화" folder. YouTube login can be the brand channel while Drive is the main account (separate consents).
- `src/chzzkopen.js` — official CHZZK Open API (`openapi.chzzk.naver.com`): OAuth (account-interlock, single-use refresh tokens), `lives/setting` GET/PATCH, category search. Used by the 방송 준비 sheet (`/api/prep/*`); 0.44.1: `sync` flag (checkbox `#prepSync`, off by default while OBS streams) — off = Chzzk only, `markers.holdTitle()` pins the recording's Drive name (`heldTitle` wins in `bestTitle`; not kept across a restart), prep.ytTitle/fileName untouched. 0.34: `sendChat` → `POST /open/v1/chats/send` (scope 채팅 메시지 쓰기, 100 chars) behind `POST /api/chat/send`, input under the dashboard chat list; mock echoes sent chats into the fake chat (`MOCK_CHZZK_NOCHAT=1` = missing scope).
- `src/remote.js` — 치지직 리모컨 dock in OBS via DevTools (■ 정지 / 넘기기 / 알림 정지 ⇄ **알림 재시작** — the real label while paused, from the owner's log). `request(url,{method,body})` = a `fetch` with `credentials:'include'` evaluated inside the dock (`awaitPromise`), i.e. Chzzk's web API **as the logged-in streamer**; returns `content`, throws Chzzk's message.
- `src/viewercard.js` (0.51.0: official API, no dock) — nickname popup: profile from `GET /open/v1/channels?channelIds=` (Client auth: name, picture, followerCount, ✔; no follow date, no counts), "활동 제한 중" from the `GET /open/v1/restrict-channels` list (활동제한 조회), subscriber info from the Session manager's list. `act()` (`POST /api/chzzk/act {action,uid,msgId}`): `notice` = `POST /open/v1/chats/notice` {message ≤ 100 chars, a NEW notice; chat events carry no message id to pin the viewer's own line}, `blind` = `POST /open/v1/chats/blind-message` (**숨기기**, not delete; 400 "스트리머가 아닙니다", 403, 404 get readable messages), `temp` = `POST /open/v1/temporary-restrict-channels` {targetChannelId, chatChannelId}, `restrict`/`unrestrict` = `POST|DELETE /open/v1/restrict-channels`. 채팅 운영자 has no official endpoint: the card links to 치지직 스튜디오. Errors: `chzzkopen.api` throws with `.status`; a 403 names the scope to tick.
- `src/chzzkofficial.js` + `src/socketio.js` (0.51.0) — CHZZK's official Session API (docs/plans/chzzk-official.md, docs read 2026-11-25). `ChzzkSession`: `GET /open/v1/sessions/auth` → Socket.IO URL → `SYSTEM connected` {sessionKey} → `POST /open/v1/sessions/events/subscribe/{chat|donation|subscription}?sessionKey` (scopes 채팅 메시지 조회 / 후원 조회 / 구독 조회; a 403 puts the scope in `missing`, only a missing chat scope makes the official reader unusable). Events CHAT / DONATION (CHAT | VIDEO, no time) / SUBSCRIPTION are mapped by `mapChat`/`mapDonation`/`mapSubscription` into the **same internal message shape** as before (fields without an official source are null/empty, e.g. `sub.img`; `sub` comes from `SubscriberIndex` = `GET /open/v1/channels/subscribers` (채널 구독자 조회) + 구독 events). Limits: 3 sessions per user, 30 subscriptions per session, 1-day access token / 30-day single-use refresh: the manager opens the NEXT session before the token expires (`roll()`, only the active session's events are accepted, so nothing is duplicated) and reconnects with backoff; `revoked` stops it until a new login (`noteLogin`). `SioClient` = a ~100-line Socket.IO v2 / Engine.IO v3 client on `ws` (the docs name client 1.0.0-2.0.3; no new dependency). 0.53.0's real run: login ok, but no session ever got its key (2,112 × "세션 연결 응답이 없어요" over 3 days; the socket opened). 0.53.1 assumes the event body arrives as a **JSON string** and parses it (mock option `stringPayloads`), logs what was received when no key arrives, and logs a repeated failure only once + every 30th time. **Fix not yet confirmed on Naver's real server.** Tests: `node --test tools/dev/test-chzzk-official.mjs`. 점검 line: `readerPreflight` (공식 API / 비공식 (로그인 필요) + missing scopes).
- `modules/xylem/dogfight.js` + `public/xylem/dogfight.html` (Xylem pack) — 공중전 overlay (OBS browser source `/dogfight`, 1920×1080, transparent). Server relays `!` chat commands (not donations — owner wants no pay-to-win) over `/api/dogfight/events` (only while an overlay is connected) and keeps the wins/kills board in `DATA_DIR/dogfight.json`; the game runs entirely in the page. Test without chat: `POST /api/dogfight/cmd {nick,text}` or `/dogfight?demo=1`. Weapons (0.26): `!미사일`, `!플레어`, `!회피` (cobra + 3.5 s evade window because chat lags the stream), `!특수` (random of `SPECIALS`: QAAM/4AAM/HPAA/ADMM/EML/TLS, 25 s); bots use evade/specials themselves; `?help=0` hides the on-screen command list. Boss round (0.27): `!보스` (streamer/manager) or `?boss=N` → everyone (min. 3 jets, bots as wingmen) vs. the fortress `boss` (turrets, missile salvos, telegraphed beam; `!회피` cuts beam damage); HP/firepower scale with jet count — tuned by headless sims (`update(1/30)` loop) so an active chat usually wins in ~50–70 s and an idle one usually loses. 0.32 (pack 1.1.0): autopilot styles (`!공격형/!회피형/!호위형/!기본형`, `j.style`; bots random), weather (`makeWeather` per round: clouds block locks + make tracking missiles lose the jet, sun glare when a missile chases a jet straight into the sun; `?weather=0`), **team mode** (server `dogfight.js` `cfg` = `{mode:'solo'|'team', teams:[{name,color}] 2–4}` via `POST /api/dogfight/mode`, sent as SSE `mode`; `!팀 N|이름`; equal jets per team, everyone on bot autopilot in team fights so idle viewers don't weaken a team, equidistant shuffled spawns — use the fair `shuffle()`, `sort(() => rnd)` was biased; results to `teamLog`). Balance checked by a headless harness (script stubbed DOM, `new Function(code + 'return {onCmd, update, …}')`): styles ~25 % each in FFA, teams ~equal.
- **Xylem** (`docs/plans/xylem.md`) — viewer interaction inside Allmind, patchable mid-stream. `modules/xylem/pack.js` = pack manager: the files in `public/xylem/` (page shell `index.html`/`xylem.js`/`xylem.css`, overlays `<id>.html`, panels `<id>.panel.js` exporting `mount(el, x)`, `manifest.json` with modules + sha256 per file) are served from the active downloaded pack (`DATA_DIR/xylem-pack/<ver>/`) or the built-in one; `apply()` downloads `config.xylem.packUrl` (raw GitHub `main/public/xylem/`), verifies hashes, switches and sends `reload` to every overlay/page SSE — **no restart**. `minAllmind` guards packs that need new server code. `modules/xylem/roulette.js` = 치즈 roulette (server picks with `crypto.randomInt`, queue acked by the overlay, log; 0.36 (`docs/plans/roulette-v2.md`, pack 1.3.0): several donation `roulettes` `{id,title,price,enabled,items}`, a donation spins only at **exactly price × n** (`match()`, largest price wins, `overlaps()` warns, equal prices rejected; old `title/price/items` migrate to `roulettes[0]`), rows carry `rid`/`rtitle`; odds board overlay `/roulette-board` on its own channel `/api/roulette/board-events` (`show`/`busy` events, modes always/every/off, `POST /api/roulette/board-show`); `!룰렛` chat command → `chatLines()` sent via `chzzkOpen.sendChat` (≤4 lines, cooldown); mock `POST :9333/mock/chat {nick,text,amount?}` injects viewer chat/donations; 0.32: item `tier` auto/normal/rare/legend (`tierOf`: ≤5 % legend, ≤15 % rare) → row `tier`, overlay effects; `fastFrom` = fast spins + summary card; `wheels` = 무료 룰렛 spun via `POST /api/roulette/wheel-spin`, rows carry `wheel`/`wheelTitle`). Page `/xylem`, overlays `/roulette`, `/dogfight`. **Live patch workflow**: edit `public/xylem/*`, `node tools/xylem-pack.mjs --bump`, commit, push `main` *without* bumping Allmind's version (no exe release) → owner presses 지금 적용. Mock: `MOCK_PACK_DIR=<dir>` serves a pack at `:9333/xylem-pack/` (fixtures point `xylem.packUrl` there).
- **텍스트** (`docs/plans/textbox.md`, 0.38 / pack 1.4.0): `modules/xylem/textbox.js` (boxes + presets, `textbox.json`, channels `ch` overlays / `pv` previews), overlay `/text?id=N` (`public/xylem/text.html`, outline as its own layer under the text), panel `text.panel.js` (live style, text on 보내기/Ctrl+Enter or 실시간, built-in looks, scaled iframe preview). Routes `/api/text/*`.
- **시청자 추첨** (`docs/plans/draw.md`, 0.45 / pack 1.5.0): `modules/xylem/draw.js` `ViewerDraw` (state `draw.json`: settings, `past` winners, `log`) — phases `idle → entry → ready → drawing → winners → idle`. Entry by chat keyword (`!참여`, first token, one entry per uid; staff/subs-only/past-winner filters checked at entry **and** again at the draw) or mode `recent` (pool built from `chzzk.users` lines within N min; sub flag from `chzzk.chat`). Entry window = server timers (`endsAt`, `open(sec)`/`close()`/`extend()`); `draw()` picks with `crypto.randomInt` (`pickN`, same odds for all — never weight by donations/subs), `_stage()` sends the overlay `{id, seed, style, winners, names(≤150, winners always in), total}`; the overlay acks `POST /api/draw/shown` → `_afterDraw()` (winners window, TTS "○○님 당첨!"); fallbacks: no overlay → straight to winners, 90 s timeout, `skip()`. Winners' live lines → `winner-chat` (overlay radio + `m.drawWinner = true` + `chzzk.emit('chat-update')` = dashboard highlight) + TTS. `redraw(uid)` = one more from `this.pool` minus winners/passed, staged as a quick show. SSE `/api/draw/events` (**`PIN_FREE_API`**, so are `/api/draw/shown` and the prefix `/api/draw/tts/` = `PIN_FREE_PREFIX`). `src/tts.js` `Tts`: one synth at a time (max 5 queued), Windows = PowerShell `System.Speech` (`-EncodedCommand`, text/voice/path via **env vars**, picks owner's voice → Heami → any `ko*`; `NOVOICE` → Korean error), WAV in `DATA_DIR/tts/<16 hex>.wav` served by `GET /api/draw/tts/<id>.wav`, swept after 10 min and at start; off Windows a **silent WAV** (mock). `speakable()` strips `{:emoticons:}`/links/emoji/noise. Overlay `public/xylem/draw.html` (`/draw`): the whole show is a **pure function of time** built from the seed — `buildSortie(names, winnerFlags, seed, quick)` makes the script (slots, weave, `deathT` per jet, hazard events: sam/flak/fighter/storm/canyon pinch/beam/joke/miss, last loser `ace` in slow motion `SLOW`, V-formation dash, gate), `drawSortie(T)` renders any `T` (no accumulated state; effects use `hash(seed,i)`, not `Math.random`), so replays are identical and tests can `__draw.seek(t)`. Group hazards take a **run along one axis** of jets with no protected jet inside (`runAlong`), so winners are never in a beam/wall/blast; leftovers go to mop-up SAM salvos; invariants (winners never die, exactly `w+1` alive at slow-mo, all losers die, 15–48 s) were checked over 1300 seeds — rerun that when touching the script. Demo `?demo=1&n=&w=&seed=&style=&phase=entry|ready|winners&t=` (+ `window.__draw` hooks). **테스트 추첨** (0.46, `POST /api/draw/test-run {n}`, `runTest()`): fake viewers `test:<i>` go through `_enter()`/`_winnerLine()` (same code as real chat) on `testTimers`; while `this.test` real chat is ignored (`_onChat`), `poolNow()` = entrants even in recent mode, no `_notice`, no `log`/`past` entry (uids start `test:`), winners' test lines also go to the dashboard chat via `chzzk.addExternal` (dashboard only — reports/markers/roulette listen to `live-chat`, so they never see them) as `테스트 · nick`; view `test:true` → overlay shows 🧪 테스트. Cancelled by `reset()`/`end()` (`_stopTest`). Panel `draw.panel.js`. Mock: `POST :9333/mock/chat {nick,text,sub?:months,role?:'streamer'|'manager'}`. TTS real voice = Windows only, **untested on the owner's PC** (first thing to check).
- **VTube Studio** (`docs/plans/vts.md`, 0.33): `src/vts.js` = VTS public API client (`ws` package to `config.vts.host` — no default, port 8001 if none; VTS runs on the **main PC**), token in `DATA_DIR/vts-auth.json`, `LoadCustomImagesAsItems` permission, `call(type, data)`; groundwork `expressions()`/`setExpression()`/`hotkeys()` for the planned viewer-triggered model changes. `modules/xylem/vtsthrow.js` = 던지기: chat commands / optional donations → queue → `ItemLoad` (our image as `customDataBase64`) off a side edge → `ItemMove` to head (model position + `aim` offset, set by dragging a marker item; `ItemEvent` drop) → hit (`InjectParameterData` add-mode FaceAngle wobble at 30 Hz, `ColorTint` flash, `MoveModel` knock-back, optional hotkey) → fall → `ItemUnload`. Items uploaded on the Xylem page → `DATA_DIR/vts-items/`, built-ins in `public/vts-items/`. Panel `public/xylem/vts.panel.js` (no overlay). Mock: `tools/mock-vts.js` (started by `tools/dev/up.sh`; `MOCK_VTS=0` skips), stats `:8002/stats`, `POST :8002/drop {x,y}`. Connection + token + custom-image permission verified on the owner's PCs (0.35.3); throw/aim on real VTS confirmed working by the owner (0.35.4).
- **방송 전 점검 / 방송 기록** (0.35): `src/preflight.js` `runPreflight(ctx)` → `{items:[{id,group,label,status ok|warn|bad|info|off,detail,fix}], bad, warn}`; uses OBS `GetProfileParameter` (Output/Mode, AdvOut|SimpleOutput RecFormat2/RecTracks — names unverified on real OBS), `GetRecordDirectory` + `fs.statfs`, `win.obsStartTime()` (PowerShell process start, cached per OBS connection; `MOCK_OBS_UPTIME_H` off Windows). Runs on `POST /api/preflight`, 8 s after OBS connects, every 10 min while a dashboard is open and not live; snapshot `preflight` = counts for the top-bar badge. `src/report.js` `StreamReports`: starts/finishes with OBS's stream output (`setStreaming`; STOPPING grabs final stats), counts chat/chatters/first-time chatters (`DATA_DIR/known-chatters.json`), donations, subs, marks, peak, problems; survives restarts (`report-current`), keeps 30 (`reports.json`); `POST /api/report {id}`. Chat: `chzzk.clearChat()` (`POST /api/chat/clear`, 🧹) and `chzzk.note()` divider "— 방송 시작 —" on stream start. Mock: `MOCK_REC_FORMAT`, `MOCK_REC_TRACKS` (bitmask).
- `src/deck.js` — Stream Deck / launcher URLs: `GET /deck/<action>[?name=…&key=…]` (bgm-toggle/play/pause/next/prev/vol-up/vol-down, sb-play?name=/sb-stop/sb-vol-*, mark;
  0.42: `bgm-loop[?on=1|0]` = 🔁 for the current track, only once its points were saved in the dashboard editor; `todo-next` checks the first
  unchecked 오늘 item in the dashboard's order (`moved` ascending), `todo-undo` unchecks the latest; `summary()` carries `bgm.loop` + `todo`). Plain GET because Stream Deck's Website action can't POST; optional `config.deck.token`. Settings-window card lists the URLs (`/api/launcher/deck`). Mic/scene stay with OBS's own Stream Deck plugin (owner's choice).
- **Stream Deck plugin** (`streamdeck/`, 0.31): `streamdeck/src/plugin.js` speaks the plain Stream Deck WebSocket protocol (no Elgato SDK), bundled with `ws` by `node tools/build-streamdeck.mjs [--bump]` into `com.hoshia.allmind.sdPlugin/bin/` (git-ignored) and packed with Elgato's CLI (`@elgato/cli`, validates the manifest) into **`public/streamdeck/Allmind.streamDeckPlugin` — committed**, so the exe and the CI build carry it without building it. Rebuild + commit it whenever `streamdeck/` changes. Four actions (BGM: toggle/track/next/prev/vol/loop, 사운드보드: play/stop/vol, 할 일 (1.1.0): next/undo — needs Allmind ≥ 0.42, `NEED_LOOP_TODO`; **신호** (1.2.0, M5): ptt/mute/kill → `GET /deck/signal?name=…&state=down|up`, the only action that handles `keyUp`, not in multi-actions; an older Allmind answers 404 → alert) with dropdowns of the setlist/sounds in `ui/pi.html`; keys drawn as SVG via `setImage`. Live state from `GET /deck/events` (SSE in `deck.js`: `hello`, `lists`, `state`; its own client set, so it does **not** count as an open dashboard), actions via the `/deck/<action>` URLs. Connects only while a key is visible; Allmind address + key are plugin global settings (main PC → stream PC's LAN address). Installed from the settings window (`/api/launcher/deck-plugin` opens the file; main PC downloads `/streamdeck/Allmind.streamDeckPlugin`). Test: a fake Stream Deck (WS server that spawns `bin/plugin.js -port … -pluginUUID … -registerEvent … -info {}`) — the real Stream Deck app can't run here. Icons: `python3 streamdeck/make-icons.py` (Pillow; deterministic per Pillow version — a newer Pillow re-encodes every PNG, so commit only the images you meant to change). The build runs Elgato's CLI as `node node_modules/@elgato/cli/bin/streamdeck.mjs` (works on Windows; the `.cmd` shim can't be `execFile`d).
- **Borrowed PC / one-PC studio** (0.36.8): settings toggle `lanAccess` (메인 PC card) → `config.server.host` `127.0.0.1` vs
  `0.0.0.0` (applied by the usual save-restart); without it anyone on a shared network controls the dashboard (no auth on
  non-launcher routes). `POST /api/launcher/remove-all {confirm:'지우기', exe}` (설정 옮기기 card): Google/CHZZK logout
  (revokes), VTS stop, run-at-login off, `freezeState()`, then `win.removeAfterExit()` — hidden PowerShell waits for our pid
  and deletes `%APPDATA%\Allmind`, `%LOCALAPPDATA%\Allmind` and optionally `ALLMIND_ORIGIN`; refuses while streaming/recording,
  dry run unless the exe and both folders are named Allmind. Windows deletion untested here.
- `src/backup.js` — 설정 옮기기: export/import of config.json + data\*.json (not `uploads`) as one `.allmind` file, encrypted with the owner's passphrase (scrypt N=2^16 → AES-256-GCM; no built-in key on purpose). Import previews (`apply:false`), copies current settings to `가져오기 전 백업 <time>`, `freezeState()` stops pending writes, then restarts.
- `src/chzzk.js` — chat/후원/구독 reader switch + the unofficial reader. **`mode`** = `official` (the default whenever an Open API login works: `src/chzzkofficial.js` Session, see below), `unofficial-optin` (settings `chzzk.unofficialReader`, "비공식 연결 (미션 후원 포함)": the official event has no MISSION donations) or `unofficial-fallback` (no usable login, chat only, labelled "비공식 연결 (치지직 로그인 없이)"). Exactly one reader runs; the official reader never touches the dock or the unofficial endpoints. In official mode `_pollOfficial` fills `live` from OBS (`obsLive`: on-air + start time → `openDate`) and 방송 설정 (`settingFn`); `viewers`/`peak`/`adult` are `null` unless the opt-in `chzzk.liveStatsPoll` (unofficial live-detail, numbers only). The unofficial reader below (can break): 0.46.1: chat watchdog in `_ping()` (nothing from the server for 70 s, or `connecting` > 30 s → reconnect; any message incl. PONG resets `lastMsgAt`), `_norm()` reads each message in its own try (first failure logged with field names), unknown cmds logged once, `[chat]` log lines for connect/recent/first message, `reconnect()` = `POST /api/chat/reconnect` (tap the chat dot). Owner saw "connected" + an empty list on 2026-11-18: Allmind had run 5 days with several network drops (update checks "fetch failed") → half-open socket, 0 chats in the report (also 2026-11-08: 42 chats in 213 min). 0.46.2: a new broadcast (`openDate` change) reconnects the chat too; mock `POST :9333/mock/new-broadcast`. 0.46.4 (2026-11-19: live 1 h with no chat — `_poll` never got a `chatChannelId`, a 19+ broadcast (owner confirmed); poll errors weren't logged): when live and `chatChannelId` is empty, `_poll` asks again via `chzzk.dockGet` = `remote.request` (the 리모컨 dock, logged in as the streamer), and the access token too; logs `[chat] live, but Chzzk gave no chat room id` / `[chzzk] live status failed`; cmd 93006 (event) ignored. 0.46.5: `live.adult` (from live-detail; off air = the last broadcast, assumed to be the setting Chzzk keeps — unverified) → 점검 item `adult` (warn when on) + a **19** mark on the LIVE pill while live. Mock `MOCK_CHZZK_ADULT=1` (anonymous live-detail has `adult:true, chatChannelId:null`, dockFetch has it). Unverified on real Chzzk: that the dock's credentialed fetch to api.chzzk.naver.com returns chatChannelId for a 19+ stream. Mock: answers PING with PONG, `MOCK_CHAT_SILENT=1` = first connection goes quiet after CONNECTED. Unverified: whether real Chzzk answers our PING — if not, a very quiet chat reconnects every ~80 s (harmless, RECENT is de-duplicated). Chat lines carry `platform`, `sub {months,tier,img}` (subscription badge from `profile.streamingProperty.subscription`), `badges` (viewer + activity badges), `verified`. `addExternal()` = other platforms' lines into the same list (dashboard only: no viewer info, donations or `live-chat`).
- **One chat list, 0.37** (`docs/plans/multichat.md`): 위플챗 tab/mirror/source removed. `src/ytchat.js` reads YouTube live chat (`liveChatMessages.list`, existing YouTube login) only while the watched broadcast is live, **not private** and has `liveChatId`; ≥`youtube.chatPollSec` (10 s), quotaExceeded stops for the day; lines → `chzzk.addExternal` + markers log (`platform:'youtube'`). `youtube.privacy` private|unlisted|public (settings 공개 범위): the guard lowers anything more public than chosen, never raises — except our own waiting broadcasts, set to exactly the choice. Mock: `liveChatId` on broadcasts, `/g/youtube/v3/liveChat/messages`, `MOCK_YT_QUOTA=1`, `GET /g/_yt/chat` (call count). Real YouTube chat untested.
- `src/update.js` — in-app updater (`docs/plans/updater.md`): latest GitHub release → download → verify → start the new exe with `--restart`. Refuses while OBS streams/records. Release **tag must be `vX.Y.Z` and the asset `Allmind-X.Y.Z.exe`**. After an update the exe the owner originally started is overwritten in place (launcher env `ALLMIND_ORIGIN`/`ALLMIND_LAUNCHER`, `win.syncOriginLauncher`) — Windows-only, untested on a real PC.
- `src/config.js` — config/state paths (`%APPDATA%\Allmind` in the exe), defaults from
  `config.example.json`. `src/win.js` — Windows bits (tray, firewall, pickers).
- **Modules + `/api/v1`** (`docs/plans/modules.md`, M1 2026-11-22; contracts in `docs/contracts/`): `src/modules.js` = the module
  contract (`ctx`) and registry (`discover()`, `createRegistry()`, `API_LEVEL`); `src/modules-list.js` is `null` from source (modules/*/
  discovered at start; `ALLMIND_MODULES_DIR`, `ALLMIND_NO_MODULES=1`) and replaced by `tools/build-exe.mjs` with a static list
  (`--modules <dir>`, `--no-modules`; the exe never loads code from disk). `server.js`: `moduleReg`, `INLINE_ROUTES` (paths a module may
  not take), module routes dispatched last (`runModuleRoute`), the request handler awaits `modulesReady`; snapshot `modules` +
  `moduleState`. M3: `src/module-ui.js` (pure) turns modules' `module.json` `window`/`settings` into the tray item, taskbar-tag titles
  and preflight VTS hint; `public/app.js` `syncModuleUi()` shows the Xylem button/phone tab only when the snapshot lists it.
  Tests: `node --test tools/dev/test-modules.mjs tools/dev/test-module-ui.mjs`, `node tools/check-boundary.mjs --strict` (must report 0 since M2).
- **Xylem is a module since M2** (2026-11-24, `docs/plans/m2-xylem.md`): `modules/xylem/` = `index.js` (`register(ctx)`: builds the parts,
  registers every route/page/channel with the paths they had before, the report's roulette section, the `/api/v1/m/xylem/*` commands),
  `host.js` (what the moved files used to import from `src/`, filled from `ctx`), `pack.js` (was `src/xylem.js`), `dogfight.js`,
  `roulette.js`, `draw.js`, `textbox.js`, `vtsthrow.js`. **`src/` must never import or name any of it** (boundary check, strict). `ctx` gained
  `state.load/save` (the platform JSON store, same file names, so data stays), `dataDir` (= the platform data folder), `assets.read`, `version`,
  `events.on('stream')`, `reportSection(key, {build, refresh})`, route options `{prefix, raw, pinPage, pinFree}`, `services.chat` (narrow chat
  facade) and `services.chatSender` (Xylem's own notices; never reachable from `/api/v1`). `tts.js`/`vts.js` stay platform services (`synth()`
  returns `{id, ms}`; the module builds `/api/draw/tts/<id>.wav`). Without modules (`ALLMIND_NO_MODULES=1`) the platform part of the smoke
  suite passes. The dashboard's Xylem button, phone tab, tray item and window tag still assume Xylem exists (M3).
- **`/api/v1`** (M5 2026-11-22; the contract is `docs/contracts/` — change it there first, additive only within `apiLevel` 1):
  `src/api.js` `ApiV1` = the API token (32 random bytes base64url; only its SHA-256 in `DATA_DIR/api-token.json`, skipped by 설정 옮기기;
  `renew()` closes every open event stream), `check()` (`Authorization: Bearer` only; `?token=` refused), caller name from
  `X-Allmind-Client`, and the **own client set** of `GET /api/v1/events` (`hello` with state, `: ping` every 25 s, a client > 1 MB behind
  is dropped) — never `clients`, so it never counts as an open dashboard. `publicChat()` maps a chat line to `chat`/`donation` and drops
  system lines and 테스트 추첨 (`test:`) uids. `server.js`: `/api/v1/*` → `handleV1()` right after the PIN block (`pinNeeded` skips
  `/api/v1/`): lanAccess (`lan-off`) → token → info / events / `v1Commands` (scene with `config.api.allowedScenes`, mark, bgm, sound, todo)
  / module commands; errors `{ok:false, code, error}` via `V1Error`; one `[api] <caller> <METHOD route> → <status>` line per call.
  Event sources are wired after `new Deck(...)` (live-chat + YouTube chat, OBS stream/record/connect/scene events, `markers` `mark`,
  `deck.onSignal`; `part` from `splitRecording`). Settings card `#m-api` (`/api/launcher/api-token` GET makes the first token, POST
  `{renew}`; `/api/launcher/api-scenes`); the token is shown only in the answer that made it. **Excluded on purpose** (never add to
  `/api/v1`): stream/record start-stop, split, title/category, chat send, `/api/chzzk/act`, launcher/settings, updates.
  Smoke covers it (`v1/*` checks, incl. `dashboards: 0` with a stream open). **Exit test: `node tools/dev/v1-client.mjs`** (token client on 127.0.0.1 gets `chat`, `mark`, and `deck-signal` from the real plugin under a fake Stream Deck; no token → 401; dashboards stay 0; makes a new token).
- **할 일** (`docs/plans/todo.md`, 0.39): `src/todo.js` — 창고/오늘/한 것 idea list (`todo.json`), SSE `todo` + `todo-start` reminder, ⭐ mark on check while recording, report `plan`, `archive()` at stream end. Dashboard panel `#todoPanel` (tab with 사운드보드 in the free layout via `tabWith`, folded in fixed layouts, phone tab `mp-todo`).
- **Xylem inside the dashboard** (0.38.1): `#xylemBtn` / phone tab `data-mp="xylem"` → `setXylem()` shows `#xyView` (iframe `/xylem?embed=1`, loaded once, then only hidden) and hides `.layout`; mirrors don't run while `body.xy-open`; the embedded page (`EMBED` in `public/xylem/xylem.js`) skips polling while hidden (`postMessage` `xylem-visible`), shows a ↗ new-window button. Ctrl/Shift/middle-click = separate window as before.
- Static files (public/, Xylem pack) go through `sendStatic()` in `server.js`: `no-cache` + a content-hash `ETag` → `304` on reloads
  (0.43.2). Audit 2026-11-04 (mock): idle without a dashboard ≈ 9 OBS requests / 20 s; with one dashboard the 방송 화면 mirror is
  ~99 % of OBS requests (screenshots); idle JS ≈ 1.5 % of a core, mostly parsing `InputVolumeMeters` (needed for auto-pause).
- `public/index.html`, `app.js`, `style.css` — dashboard. `dock.js` — free panel layout
  (columns, slots, tabs; saved per browser in `localStorage['sd.dock']`; only on wide
  landscape screens). `launcher.*` — settings window on the stream PC. `mark.html` — /mark page.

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
- **Remote-access modes** (2026-11-23, released in 0.48.0; `docs/plans/remote-access.md`): `src/netmode.js` (pure: `classify(addr)` →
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

## The owner's machine

When the session is linked to the owner's computer (`mcp__remote-devices__*`), it is the
**stream PC**. Folder access must be requested per folder (`device_request_folder_access`);
`%APPDATA%\Allmind` can't be granted, so ask the owner for logs. To install a build:
`SendUserFile` the exe, then `device_commit_files` it into `~/Downloads` (the owner keeps
`Allmind-<ver>.exe` there). There's no device shell, and files can't be deleted.

## Model split (to save tokens)

Big or fuzzy work (new feature design, debugging from logs): plan first and write the plan
to `docs/plans/<topic>.md`. Clear, specified work (implement a plan, small fixes, build,
release notes): any model can do it from the plan + this file. Start a fresh session per
feature rather than continuing one very long conversation.

## Obsidian vault
The owner keeps project context in an Obsidian vault (folder `Kidian`).
- Rules for all agents: %USERPROFILE%\Documents\Kidian\AGENTS.md
- This project's notes: %USERPROFILE%\Documents\Kidian\Projects\Allmind\Allmind Overview.md (hub: `Areas\Streaming Megaproject.md`)
- At session start, read the rules and this project's overview note. When Allmind changes, or when the owner says "wrap up", follow the vault's `AGENTS.md` ("Code changes must reach the vault" and the wrap-up steps).
- If that path doesn't exist (a cloud session without the owner's PC), clone the private repo `Hoshia05/Kidian` if you have access and follow its `AGENTS.md`; if you can't reach it, say so in your final message and give a ready-to-paste summary (version, what changed, decisions, untested items) instead of skipping it.
