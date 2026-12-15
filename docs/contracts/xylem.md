# Xylem commands — `/api/v1/m/xylem/*`

> **v1 — signed off at Gate 3 by gemini (2026-11-24); built in M2 (2026-11-24, mock-tested, not released yet).** Changes from here on are additive only.
> Same auth, logging and error format as every `/api/v1` call ([auth.md](auth.md)): `Authorization: Bearer <token>`, `X-Allmind-Client`,
> answers `{ ok: true, … }` or `{ ok: false, code, error }`.

Xylem is an optional module ([README](README.md)). Its commands exist only when it is loaded: check `GET /api/v1/info` →
`modules[]` has `{ id: "xylem", commands: [...] }`. Without the module every path below answers 404 `not-found`.
Module version: `modules[].version` (now `1.0.0`). Changes inside apiLevel 1 are additive.

## `GET /api/v1/m/xylem/state` — read only
```json
{ "ok": true,
  "draw": { "phase": "idle", "count": 0 },
  "wheels": [ { "id": "w1", "title": "벌칙 룰렛" } ],
  "textBoxes": [ { "id": "1", "name": "텍스트 1", "visible": true } ],
  "vts": { "ready": true },
  "poker": { "phase": "idle", "hasHand": false, "board": [], "pot": 0, "holes": { "team": null, "stan": null }, "vote": null, "…": "…" } }
```
- `draw.phase`: `idle` | `entry` (참여 받는 중) | `ready` (마감, 아직 안 뽑음) | `drawing` (overlay 연출 중) | `winners`. `count` = entrants.
- `wheels`: the free wheels (무료 룰렛) the owner saved on the Xylem page — the only ones `wheel` accepts. `textBoxes`: overlay text boxes.
- Lets the assistant build its tool lists from what exists instead of hard-coding ids.
- `poker` (0.59.0, additive): the **public** poker view, the same thing the stream overlay shows. Phase, board, pot, stacks, bets, the chat vote, the last action and the result. `holes` stays `{ team: null, stan: null }` until a showdown reveals both hands. No player's own cards, no legal actions, no link token ever appear here. There is no poker command: Stan plays from his Allmind panel.

## Commands
| Command | Body | Success | Errors |
|---|---|---|---|
| `POST …/text` | `{ "text": "…", "box"?: "1", "show"?: true }` | `{ "ok": true, "box": "1" }` | 400 `bad-request`: `text` missing or not a string, longer than **200** characters, unknown `box` |
| `POST …/draw` | `{ "action": "open" \| "close" \| "draw" \| "end" \| "cancel", "sec"?: 60 }` | `{ "ok": true, "phase": "entry" }` | 409 `conflict`: not possible in this phase (e.g. `close` when not open, `draw` with no entrants, `end` when not on the winners screen); 400 `bad-request`: unknown action |
| `POST …/wheel` | `{ "id": "w1" }` | `{ "ok": true, "results": ["꽝"] }` | 400 `bad-request`: unknown wheel id |
| `POST …/vts-throw` | `{}` | `{ "ok": true }` | 409 `conflict`: VTube Studio not connected, throws turned off by the owner (Xylem → VTube Studio), or the throw queue full |

Details:
- **`text`** puts exactly the given string on stream in an overlay text box (box 1 by default), visible unless `show: false`.
  `"text": ""` clears it. Only words the streamer said may reach it — never chat or other untrusted text (see the rule below).
- **`draw`** — 시청자 추첨: `open` starts entry (`sec` = entry time in seconds; omitted = the owner's default, `0` = until closed),
  `close` stops entry, `draw` picks winners (the overlay stages it), `end` leaves the winners screen, `cancel` resets from any phase.
  The draw is fair as before (server-side, equal odds). **An assistant-started `open` or `draw` never posts Xylem's chat notices**
  (entry / winners lines in Chzzk chat), even when the owner has notices on; the same actions from the dashboard still post them.
- **`wheel`** spins one free wheel once. Free wheels have no donation link (no pay-to-win impact). Donation roulettes are not offered.
- **`vts-throw`** throws one item at the model on the main PC. It bypasses the viewers' per-user cooldown (like the panel's test throw),
  so **the client rate-limits itself** (suggestion: at most one per few seconds; the platform does not enforce it in apiLevel 1).
- The commands have no confirmation step: all four are reversible stream fun the streamer asks for by voice.

## Poker (Xylem 0.59.0, Phase 1)
Heads-up hold'em, chat (one team, deciding by vote) against Stan. Three audiences, three serializers on the server:
- **overlay** (OBS, and `poker` above): public info only.
- **team page** (public listener, [public-page.md](public-page.md)): public info + chat's own two cards, plus `friend` (boolean, 친구 테스트 모드 on; the buttons are the vote's own `options`).
- **Stan's panel** (PIN-protected `/api/poker/*`): public info + Stan's own two cards and his legal actions.
Each feed is built for its audience on the server; nothing is filtered in the browser. The overlay and Stan's panel get a state every 120 ms while something changes; the team page at most once a second, never one that differs only in `now`, and always the latest.

**친구 테스트 모드** (setting `friendTest`, default off, applies at once, never stored in a preset or in `poker.json`, off again when the session closes or ends, and always off after a restart or a settings import): lets one friend vote from the team page without a live chat.
- While it is on (and the page is open) poker registers the platform's one POST route, `POST /<token>/vote`, body `{"action": "<check|call|raise|raise2x|raisepot|allin|fold>", "id": "<the open vote's id>"}`. The team view carries `voteId` (fresh per vote window, `null` when no vote is open or the mode is off); the handler compares it with the window that is open when the body has finished, so a delayed or replayed body never counts in a later vote.
  Answers: `204` (counted, or quietly ignored: illegal action, no open vote, Stan's turn, mode off in between), `400` (not a JSON object / no text `action` / missing or stale `id`), `404` (mode off, wrong path/method/content type/token), `413` (over 256 bytes), `429` (more than 20 well-formed requests per second on the listener), `503` (4 slow bodies already being read).
- The friend is **one** voter with a fixed id no chat user can have; a new tap replaces its earlier vote; Chzzk chat votes count alongside; the vote window, timer and fallback are unchanged.
- The route returns a status only, never a view; the team feed is the same as without the mode (never Stan's cards). Turning the mode off or ending the session removes the route (404) without changing the link.

**QR Code Join + Provable Fairness Hash (additive):**
- `showQr` (boolean, default `true`, persisted in `poker.json` and preserved across rule presets, applies at once): included in `publicPart` (`overlayView`, `teamView`, `stanView`, `status()`). Controls whether the overlay renders the join QR code for `link`.
- `fairness`: included in `publicPart` (`null` when idle). Carries `{ v: 1, handNo, commit, short, outcome, board, holes, reveal }` where `commit` is `SHA-256("allmind-poker-v1:" + handNo + ":" + salt + ":" + deckStr)` locked before any action; `reveal` (`{ salt, deck }`) is `null` mid-hand and after a fold mid-session (mucked-card secrecy), revealed immediately on showdown, and unlocked for all completed hands on natural session end.
- `fairnessLog`: included in `teamView` and `stanView` only (omitted from `overlayView` and `status()`), capped at the 20 most recent hands in reverse chronological order.

## Raven's Nest (M2, additive)
A HUD for the Raven's Nest game, fed by the game's own bridge. The wire format is the bridge project's "M2 Snapshot Contract v1" (frozen); this section lists only what Allmind adds.
- `POST /api/v1/m/xylem/ravensnest/state` (token required): body is one envelope `{v:1, kind:'snapshot'|'heartbeat', sentAt, seq, rollback, hash, state}`; the schema is closed (an unknown key at any depth is rejected) and `hash` is the first 16 hex of SHA-256 over the canonical JSON of `state` (a heartbeat carries only the hash). Answers: `200 {ok:true}` (`dup:true` for an unchanged hash; a heartbeat gets `synced: true|false`), `400` (not `application/json`, bad JSON), `409` (`sentAt` older than the last accepted state and `rollback` not set), `413` (over 64 KB), `422 {error:'schema', path}` (`path` is a JSON pointer, e.g. `/state/campaign/motto`). Error bodies are `{ok:false, code, error, path?}`. Cross-field rules also give a `422`: `empty` shapes, `settlement` only in `SETTLED`, a `boss` order slot only with a boss, and `enemies.boss.baseEvasion` must be `null` until `analyzed` is true (`path: /state/enemies/boss/baseEvasion`). A duplicate hash changes nothing, including the stored `sentAt`. **Only `rollback:true` marks a checkpoint load**; a lower revision or seq alone never does.
- Silence for 45 s marks the bridge `stale`; the HUD keeps showing the last state.
- `GET /api/v1/m/xylem/ravensnest/events` (token required, read only, SSE): `hello` (summary), `milestone` (`attempt`, `rollback`, `phase`, `round`, `marker`, `boss-arrived`, `boss-analyzed`, `boss-part`, `retired`, `settled`), `vote_opened`, `vote_closed`. Payloads are small summaries, never the snapshot, and carry no AH12 detail before the boss has arrived.
- `GET /api/v1/m/xylem/state` gains `ravensnest: {status, visible, empty, attempt, vote, lastVote}`.
- Stan's panel (`/api/ravensnest/*`, PIN side): visibility (one tap; the HUD is hidden by default), toast clear, bridge clear, settings, and advisory chat votes (`!1`–`!4`, `!투표 N`; one vote per viewer, donations/subscriptions/the streamer never count). Vote chat notices are off by default.
- Audience rule: the overlay and the panel each get a view built on the server; a hidden HUD receives no game state, and nothing about the boss or the callsign is sent before the game has revealed it. The vote is advisory only: it never acts in the game.

## Not offered (stays on the Xylem page / dashboard)
Donation-roulette test spins, any settings (roulette, draw, text styles, 공중전 mode, VTS throw settings), clearing logs or past winners,
테스트 추첨, 다시 뽑기, the overlay pack check/apply/use (that's an update), uploading or removing VTS items, aim. Xylem's own chat
behavior towards viewers (`!룰렛` answers, notices from dashboard-started draws) is unchanged and not reachable from `/api/v1`.

## The rule for clients (same as [commands.md](commands.md), "Excluded actions")
1. No `/api/v1` command, platform or module, makes Allmind speak in chat as the streamer.
2. Overlay text is on-screen speech: give the LLM the `text` tool only with the streamer's own transcript as input, never chat,
   digests or other untrusted data; keep it short; treat a `text` call like any other named tool (one tool → one endpoint, plain-code mapping).

## Gate 3 outcome (gemini, 2026-11-24)
- `text` without a confirmation step: **approved**, given rule 2 (only the streamer's own transcript reaches it) and that it is capped
  at 200 characters and instantly reversible (`"text": ""` or `show: false`).
- `vts-throw` rate limit: **client-side in apiLevel 1** (StreamMaid: at most one per 3 s, in plain code); the platform's 409s
  (throws off, VTS not connected, queue full) stay as they are. A server-side limit can be added later (additive).
- `state` fields: **enough as written** (wheel ids + titles, text box ids + names, draw phase/count, VTS ready).
