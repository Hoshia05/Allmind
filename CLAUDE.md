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

**On Windows** (Git Bash): needs Node ≥ 22.4, ffmpeg (`FFMPEG_DIR=...`), and LF line endings (`git clone -c core.autocrlf=false`). Never run the built exe on a dev PC (it uses `%APPDATA%\Allmind`). Full Windows dev, `ALLMIND_DEV=1`, and Playwright details: [docs/agents/lessons.md](docs/agents/lessons.md#windows-dev--owners-machine).

Mock switches (`MOCK_*`, `ALLMIND_*`): see [docs/agents/code-map.md](docs/agents/code-map.md#mock-switches--test-flags).

## Where to look

- [docs/agents/code-map.md](docs/agents/code-map.md) — module-by-module code map (`src/`, `modules/xylem/`, `public/`, `streamdeck/`) and mock switches.
- [docs/agents/lessons.md](docs/agents/lessons.md) — things learned the hard way (OBS, taskbar, security/PIN, remote-access modes, VTS, Windows dev/Playwright, owner's machine, unverified items).
- `docs/plans/` — feature & architecture plans (`modules.md`, `m2-xylem.md`, `chzzk-official.md`, `remote-access.md`, `security.md`, etc.).
- `docs/contracts/` — `/api/v1` and module contracts.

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
