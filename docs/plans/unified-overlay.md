# Unified Xylem Overlay — Architecture & Implementation Plan

**Status:** Draft spec (Track C1, 2026-11-29, docs only — no production code). Ready for owner sign-off on Open Questions before Track C2 (Builder) starts.
**Depends on:** Track B (`fix/xylem-connections`, Allmind `0.53.2`) shipping first; this design builds on Track B's shared event stream.

---

## 0. Open Questions for Stan

Please confirm these 6 decisions before Track C2 implementation starts:

1. **Text boxes (`텍스트`) — one combined layer vs. one layer per box?**
   - **Option A (Recommended for v1):** One full-canvas `text` layer (`1920×1080`) that renders all visible text boxes using their existing 3×3 anchor, offsets, and style presets in the `텍스트` panel. Zero rework of `text.panel.js` presets or preview; can split into per-box layers later if needed.
   - **Option B:** Auto-create one draggable layer per text box (`text:1`, `text:2`, …) on the unified canvas so each box can be dragged directly and z-ordered independently of other overlays (requires reconciling or retiring the 3×3 anchor/offset controls in `텍스트`).
   - *Data model supports both (`multi: true` / `opts.boxId`); we just need to pick the v1 UX.*

2. **Default visibility on first setup:**
   - **Recommended:** Event-driven layers that render transparent when idle (`roulette`, `roulette-board`, `draw`, `text`) default to `visible: true`; continuous/always-active layers (`dogfight`, `pets`) default to `visible: false` until turned on in `오버레이 배치`. That way adding `/xylem/overlay.html` in OBS never unexpectedly spawns jets or pets mid-stream. Confirm, or prefer all layers `false` initially?

3. **Shared OBS audio mixer track (`치즈 룰렛` + `시청자 추첨` TTS):**
   - Putting everything in one OBS Browser Source means roulette chimes (WebAudio) and draw TTS (`<audio>`) share one OBS audio source ("OBS를 통해 오디오 제어").
   - **Recommended:** Add a `치즈 룰렛` volume slider (`0–100%`) + mute toggle in Xylem alongside `시청자 추첨`'s existing TTS volume slider, so per-feature balance stays inside Xylem. (If you strictly need separate OBS mixer faders for TTS vs. roulette, we can also support `?only=draw` as an escape hatch.) Acceptable?

4. **URL path:**
   - Canonical URL is `http://localhost:<port>/xylem/overlay.html`. Do you also want a short alias `/overlay` serving the same page (matching `/roulette`, `/draw`, etc.), or only `/xylem/overlay.html`? **Recommended:** `/xylem/overlay.html` canonical + `/overlay` alias.

5. **Deprecation window for legacy per-feature URLs:**
   - **Recommended:** Keep `/dogfight`, `/roulette`, `/roulette-board`, `/draw`, `/text`, `/pets` working unchanged for **2 releases** after the unified overlay ships, with a collapsible Korean deprecation notice in each panel, and delete them only after you confirm real-OBS migration. Confirm?

6. **Canvas editor preview mode:**
   - **Recommended:** Default the 16:9 canvas editor in Xylem to **lightweight bounding boxes** (no live rendering, zero extra CPU/GPU load, fast on iPad/Fold), with an opt-in **"미리보기 켜기"** toggle that renders live/demo layer content inside the boxes (muted, no server acks). Good?

---

## 1. Goal & Approved Decisions

Today each Xylem overlay feature requires its own OBS Browser Source (`/dogfight`, `/roulette`, `/roulette-board`, `/draw`, `/text?id=N`, `/pets`). Adding a feature, toggling it, or adjusting its layout requires editing sources directly in OBS on the stream PC.

**Goal:** One OBS Browser Source URL (`/xylem/overlay.html`, 1920×1080 transparent). Size, position, stacking order (`z`), opacity, and visibility of every overlay feature are controlled live from the Xylem page on any device (main PC, iPad, Fold 7). Adding a future Xylem feature adds a layer plug-in — never a new OBS Browser Source.

**Approved decisions (2026-11-29):**
1. **Backward compatibility:** Old per-feature URLs (`/dogfight`, `/roulette`, `/roulette-board`, `/draw`, `/text`, `/pets`) keep working for 1–2 releases with a deprecation notice in Xylem.
2. **Layout scope:** One global layout first; design the persisted data model so per-scene layouts (mapped to OBS scene names) can be added in a later release without a breaking migration.
3. **Sequencing:** Track B (connection-pool fix + shared event stream) ships separately first (`0.53.2`). The unified overlay builds on Track B's shared event stream.

**Standing platform constraints (must not regress):**
- **Standalone Allmind (`docs/plans/modules.md`):** Everything lives in `modules/xylem/` and `public/xylem/`. `src/` must never import or name Xylem or the unified overlay (`node tools/check-boundary.mjs --strict` stays 0 violations). `ALLMIND_NO_MODULES=1` stays green.
- **Lean stream PC (Ryzen 3600X + RTX 2070):** Hidden layers consume zero CPU, GPU, and server chat-relay work. Overlay connections must never count as an open dashboard (`clients.size`).
- **Hot-swappable Xylem pack (`public/xylem/`):** All new frontend files live flat under `public/xylem/` matching `SAFE = /^[a-z0-9][a-z0-9._-]*$/i`, hashed in `manifest.json`, and bundled automatically into the SEA exe by `tools/build-exe.mjs`.
- **UI wording:** Korean 해요체 everywhere in user-facing UI, errors, and toasts.

---

## 2. Overlay Host Page (`/xylem/overlay.html`) & OBS Canvas Mapping

### 2.1 Serving & Routing
- **Canonical URL:** `http://localhost:<port>/xylem/overlay.html`
- Already covered by `modules/xylem/index.js`'s `GET /xylem/` prefix route — served directly from the active Xylem pack with `Cache-Control: no-cache` + SHA-1 `ETag` (`304` when unchanged), and **not** in `PIN_PAGES` (so OBS Browser Source on loopback or another machine on LAN never hits the PIN prompt).
- Optional alias (pending Open Question #4): `GET /overlay` → serves `overlay.html` from the active pack (`raw: true`, PIN-free).
- **Query parameters (diagnostic / escape hatches only — normal operation needs none):**
  - `?demo=1` — renders sample demo state across visible layers without connecting to live chat/server acks (for offline testing / Playwright visual checks).
  - `?only=<id1,id2>` — optional filter to mount only listed layer IDs (useful escape hatch if the owner ever wants a second OBS source on a separate audio track).
  - `?preview=1` — internal flag used when mounted in preview mode (mutes audio, disables server acks/results, never increments live overlay counts).

### 2.2 Virtual Canvas & OBS Scaling
- **Virtual coordinate system:** `1920 × 1080` pixels (`canvas.w × canvas.h`), origin `(0, 0)` at top-left.
- **DOM structure:**
  ```html
  <body>
    <div id="stage">
      <!-- one .xy-layer wrapper per currently visible layer -->
    </div>
    <script type="module" src="/xylem/overlay.js"></script>
  </body>
  ```
- **Transparent background contract:**
  - `html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; background: transparent !important; color-scheme: normal; user-select: none; }`
  - **Critical Chromium/CEF rule:** Never set `color-scheme: dark` on `overlay.html` or inside any layer ShadowRoot; Chromium paints an opaque dark backdrop behind transparent pages when `color-scheme: dark` is active (already documented in `public/xylem/xylem.css` for `.t-prev iframe`).
- **Canvas mapping to OBS Browser Source size:**
  - `#stage` is fixed at `width: 1920px; height: 1080px; position: absolute; left: 50%; top: 50%; transform-origin: center center; overflow: hidden;`.
  - On `resize` (and initial load), compute `scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080)` and set `#stage.style.transform = \`translate(-50%, -50%) scale(${scale})\``.
  - At the recommended OBS size (`1920 × 1080`), `scale === 1` (1:1 pixel-accurate, zero blur). On 720p or 1440p OBS canvases, the entire layout scales proportionally without clipping.
- **Layer wrapper geometry:**
  - Each visible layer renders inside `<div class="xy-layer" data-layer-id="<id>">` with:
    `position: absolute; left: ${x}px; top: ${y}px; width: ${w}px; height: ${h}px; z-index: ${z}; opacity: ${opacity}; overflow: hidden; pointer-events: none; contain: layout style;`
  - Notice `contain: layout style` (not `paint` if a layer explicitly declares `overflowVisible`, though default `overflow: hidden` keeps layers strictly bounded to their edited rectangle).
  - Reordering `z` updates `el.style.zIndex` **in place** without moving DOM nodes.

### 2.3 Recommended OBS Browser Source Settings (shown in Xylem UI)
- URL: `http://localhost:8080/xylem/overlay.html`
- Width: `1920`, Height: `1080`
- Custom CSS: *(empty — leave OBS's default `body { background-color: rgba(0, 0, 0, 0); }` or clear it)*
- **OBS를 통해 오디오 제어 (Control audio via OBS):** **ON** (routes roulette chimes + draw TTS into OBS's mixer)
- **표시되지 않을 때 소스 종료 (Shutdown source when not visible):** **OFF** (avoids resetting active rounds/pets when switching scenes that share the source)
- **장면이 활성화되면 브라우저 새로고침 (Refresh browser when scene becomes active):** **OFF** (pack hot-swaps push `reload` over SSE automatically)

---

## 3. Layer Data Model & Persistence

### 3.1 Persisted Schema (`DATA_DIR/overlay-layout.json`)
Stored via `ctx.state.load('overlay-layout', ...)` / `ctx.state.save('overlay-layout', ...)`. Because it lives in `DATA_DIR` as a JSON state file (not in `src/backup.js`'s `SKIP_STATE`), it is automatically included in encrypted `설정 옮기기` exports/imports with zero changes to `src/`.

```json
{
  "schemaVersion": 1,
  "canvas": { "w": 1920, "h": 1080 },
  "mode": "global",
  "activeProfile": "default",
  "sceneMap": {},
  "profiles": {
    "default": {
      "name": "기본 배치",
      "layers": [
        {
          "id": "pets",
          "type": "pets",
          "label": "화면 펫",
          "x": 0, "y": 0, "w": 1920, "h": 1080,
          "z": 10,
          "visible": false,
          "opacity": 1,
          "locked": false,
          "fit": "contain",
          "opts": {}
        },
        {
          "id": "dogfight",
          "type": "dogfight",
          "label": "공중전",
          "x": 0, "y": 0, "w": 1920, "h": 1080,
          "z": 20,
          "visible": false,
          "opacity": 1,
          "locked": false,
          "fit": "contain",
          "opts": {}
        },
        {
          "id": "text",
          "type": "text",
          "label": "텍스트",
          "x": 0, "y": 0, "w": 1920, "h": 1080,
          "z": 30,
          "visible": true,
          "opacity": 1,
          "locked": false,
          "fit": "native",
          "opts": {}
        },
        {
          "id": "roulette-board",
          "type": "roulette-board",
          "label": "룰렛 안내판",
          "x": 1360, "y": 40, "w": 520, "h": 760,
          "z": 40,
          "visible": true,
          "opacity": 1,
          "locked": false,
          "fit": "contain",
          "opts": {}
        },
        {
          "id": "roulette",
          "type": "roulette",
          "label": "치즈 룰렛",
          "x": 560, "y": 90, "w": 800, "h": 900,
          "z": 50,
          "visible": true,
          "opacity": 1,
          "locked": false,
          "fit": "native",
          "opts": { "sound": true, "volume": 80 }
        },
        {
          "id": "draw",
          "type": "draw",
          "label": "시청자 추첨",
          "x": 0, "y": 0, "w": 1920, "h": 1080,
          "z": 60,
          "visible": true,
          "opacity": 1,
          "locked": false,
          "fit": "contain",
          "opts": {}
        }
      ]
    }
  }
}
```

### 3.2 Forward-Compatibility for Per-Scene Layouts (v2)
- In **v1 (Track C2):** `mode` is always `"global"`, `activeProfile` is always `"default"`, `sceneMap` is `{}` (ignored by UI, preserved on save).
- In **v2 (future):**
  - Users can create extra named entries in `profiles` (e.g. `"gaming"`, `"just-chatting"`, `"brb"`), flip `mode` to `"per-scene"`, and map OBS scene names in `sceneMap` (`{ "Main": "gaming", "Just Chatting": "just-chatting" }`; unmapped scenes fall back to `"default"`).
  - Adding `ctx.events.on('scene', (sceneName) => ...)` in `src/server.js` (additive to `apiLevel` 1) lets `OverlayHub` switch `activeProfile` automatically on `CurrentProgramSceneChanged` and push a `layout` event over the existing unified SSE.
  - **Zero schema migration** is required between v1 and v2.

### 3.3 Validation & Normalization (`cleanLayout` / `cleanLayer`, pure functions)
All validation lives in pure exported helpers in `modules/xylem/overlay.js` so unit tests can exercise every edge case without a server:
- `id`: `/^[a-z0-9][a-z0-9:_-]{0,47}$/i`, unique per profile.
- `type`: string; if a saved layer references a `type` not present in the active pack's `manifest.json` (e.g. after a pack rollback), **preserve it in JSON** and skip mounting it in the browser so user layout work is never silently wiped.
- `label`: trimmed string, max 32 chars (falls back to manifest layer name).
- `x`, `y`: rounded integers clamped to `[-1920, 1920]` / `[-1080, 1080]` (allows deliberate edge-bleed positioning while preventing lost-in-space coordinates).
- `w`, `h`: rounded integers clamped to `[minW, 1920]` / `[minH, 1080]` (global floor `64×64`, or the layer manifest's `minSize`).
- `z`: rounded integer clamped to `[0, 999]`.
- `visible`: boolean.
- `opacity`: finite number clamped to `[0, 1]`, rounded to 2 decimals.
- `locked`: boolean.
- `fit`: `'contain' | 'cover' | 'stretch' | 'native'` (defaults from manifest).
- `opts`: plain object (shallow-cleaned per layer type or JSON-safe plain values, max 4 KB serialized).
- **Reconciliation on pack load / boot:** When `OverlayHub` loads `overlay-layout.json`, any layer declared in `manifest.json` (`multi: false`) that is missing from `profiles.default.layers` is appended using its manifest `defaultRect` and `defaultVisible`. Existing saved layers keep their user coordinates.

### 3.4 HTTP Routes (registered by `modules/xylem/index.js` via `ctx.route` / `ctx.sse`)
*(Note: `src/modules.js` allows `GET` and `POST` only.)*
- `GET /api/xylem/overlay/events` (`ctx.sse`, `{ pinFree: true }`): Multiplexed SSE stream for `/xylem/overlay.html` (`?preview=1` marks a preview client that does not count toward live overlay counts; `?only=a,b` limits subscribed layer IDs).
- `GET /api/xylem/overlay/layout` (`ctx.route`, PIN-protected like `/api/xylem/*`): Returns `{ layout, defaults, activeTopics, connections: { unified, preview, legacy } }`.
- `POST /api/xylem/overlay/layer` (`ctx.route`): Live partial update for one layer `{ id, patch: { x?, y?, w?, h?, z?, visible?, opacity?, locked?, fit?, opts? }, profile? }`. Validates, broadcasts updated `layout` immediately over SSE, reconciles active server topic subscriptions, and debounces `saveState` (500 ms).
- `POST /api/xylem/overlay/layout` (`ctx.route`): Bulk update (e.g. reorder z-indices or batch apply `{ layers, profile? }`), validates, broadcasts, and saves immediately.
- `POST /api/xylem/overlay/reset` (`ctx.route`): Resets `{ id }` (one layer) or `{}` (entire active profile) back to manifest defaults, broadcasts, and saves immediately.
- `GET /api/xylem/state` (existing): Additively gains `overlay: { unified: hub.liveCount, layout: hub.activeLayout(), legacyWarnings: [...] }` so `/xylem` and its panels stay in sync without extra fetches.

---

## 4. Event Stream Architecture & Track B Integration

### 4.1 Two Distinct Connection Contexts
Track B (`fix/xylem-connections`) fixes browser HTTP/1.1 6-connection-per-origin exhaustion when Dashboard + detached Xylem window are open in the same browser. The unified overlay interacts with **two** distinct runtimes:

1. **Control UI in the user's browser (Dashboard + `/xylem` + Layout Editor):**
   - Must **not** open a new dedicated `EventSource` for the Layout Editor or per-layer previews.
   - Instead, `/xylem` consumes Track B's **shared cross-tab event stream** (leader-tab `BroadcastChannel` or `SharedWorker` introduced by Track B) for pack reload, state updates, and layout updates.
   - Even if the user toggles **"미리보기 켜기"** (live preview) inside `layout.panel.js`, preview layers receive events through the **same** shared stream (or a `?preview=1` subscription multiplexed into it) — never spawning 6 per-feature `EventSource` connections.
   - **Connection budget invariant:** With Dashboard + detached `/xylem` (Layout Editor open with live preview) visible simultaneously in one browser context, total persistent SSE connections to Allmind ≤ Track B's single shared stream (at most 1–2 total, well below the 6-connection HTTP/1.1 limit).

2. **OBS Browser Source (`/xylem/overlay.html`):**
   - Runs in OBS's own CEF process, separate from the user's browser.
   - Opens **exactly ONE** multiplexed SSE connection: `GET /api/xylem/overlay/events`.
   - Uses a tiny client-side bus module (`public/xylem/overlay-bus.js`) that wraps `EventSource('/api/xylem/overlay/events')` and — if two tabs in the same browser ever open `/xylem/overlay.html` simultaneously — shares that single SSE via `BroadcastChannel` (reusing Track B's shared-bus pattern/helper if Track B exports one in `public/`).
   - **Never counts as an open dashboard:** `OverlayHub` maintains its own `clients` Set inside `modules/xylem/overlay.js`, completely independent of `server.js`'s dashboard `clients` Set (same rule as `/deck/events` and `/api/v1/events`).

### 4.2 Multiplexed Overlay SSE Wire Protocol (`/api/xylem/overlay/events`)
```
retry: 2000

event: hello
data: {"pack":"1.7.0","schemaVersion":1,"canvas":{"w":1920,"h":1080}}

event: layout
data: {"profile":"default","layers":[...]}

event: topic
data: {"topic":"roulette","event":"config","data":{...}}

event: topic
data: {"topic":"roulette","event":"queue","data":[...]}

event: reload
data: {"version":"1.7.1"}
```
- **Initial snapshot on connect:** Sends `hello`, then `layout`, then for each topic referenced by a currently **visible** layer (intersected with `?only` if present), replays that topic's `getHello()` events wrapped in `event: topic`.
- **Dynamic topic activation:** When a layer flips `visible: false → true` while an overlay is already connected:
  1. Server broadcasts `event: layout` (overlay mounts the layer's ES module and registers its `api.on(...)` listeners).
  2. Server attaches the topic subscription if not already active and immediately sends that topic's `getHello()` snapshot (`event: topic`) so the newly mounted layer hydrates with current state (e.g., `roulette` config + queue, `draw` state, `text` boxes, `dogfight` board + mode, `pets` settings + sprites + choices).
  3. *Race-free hydration:* On the client, `overlay.js` buffers any `topic` events arriving while `import(<script>)` is in flight for a newly shown layer, and flushes them in order as soon as `mount()` returns!
- **Dynamic topic deactivation:** When a layer flips `visible: true → false`:
  1. Server broadcasts `event: layout`.
  2. If no other visible layer (in any live unified client) needs that topic, `OverlayHub` unsubscribes from the feature's `Channel`.
  3. Client calls `instance.unmount()` and removes the layer's DOM node.

### 4.3 Track B Adapter Boundary (for Track C2 Builder)
Because Track B is developed in parallel, Track C2 must verify Track B's merged commit on `main` first and adapt only the thin transport wrapper:
- If Track B provides a reusable client helper (e.g. `public/events-bus.js` or `BroadcastChannel` leader helper), `public/xylem/xylem.js` and `public/xylem/overlay-bus.js` should import/reuse that mechanism rather than duplicating leader-election code.
- If Track B changes `/api/xylem/events` or folds Xylem state into a multiplexed stream, `layout.panel.js` simply listens via `x.onState(...)` (the existing panel API in `xylem.js`), keeping panel code insulated from transport details.
- Regardless of Track B's exact dashboard endpoint name, `/api/xylem/overlay/events` stays owned by `modules/xylem/overlay.js` (`ctx.sse(..., { pinFree: true })`) to uphold the strict `src/` ↔ `modules/` boundary (`tools/check-boundary.mjs --strict`).

---

## 5. Feature Plug-in Contract (Adding a Feature = Adding a Layer, Not a Page)

### 5.1 Manifest Schema Extension (`public/xylem/manifest.json`)
Each module entry in `manifest.json` `modules[]` gains an optional `layers` array (features without overlays, such as `vts`, omit it or pass `[]`). Existing `overlay` fields remain intact during deprecation.

```json
{
  "id": "roulette",
  "name": "치즈 룰렛",
  "icon": "🎡",
  "overlay": "/roulette",
  "panel": "roulette.panel.js",
  "layers": [
    {
      "type": "roulette",
      "name": "치즈 룰렛",
      "icon": "🎡",
      "script": "roulette.layer.js",
      "topic": "roulette",
      "defaultRect": { "x": 560, "y": 90, "w": 800, "h": 900, "z": 50 },
      "defaultVisible": true,
      "minSize": { "w": 240, "h": 270 },
      "fit": "native",
      "aspect": null,
      "hasAudio": true,
      "interactive": false,
      "multi": false
    },
    {
      "type": "roulette-board",
      "name": "룰렛 안내판",
      "icon": "📋",
      "script": "roulette-board.layer.js",
      "topic": "roulette-board",
      "defaultRect": { "x": 1360, "y": 40, "w": 520, "h": 760, "z": 40 },
      "defaultVisible": true,
      "minSize": { "w": 260, "h": 200 },
      "fit": "contain",
      "aspect": null,
      "hasAudio": false,
      "interactive": false,
      "multi": false
    }
  ]
}
```

### 5.2 Client Layer Plug-in Interface (`public/xylem/<type>.layer.js`)
Every overlay feature provides one flat ES module in `public/xylem/`:

```js
/**
 * @param {ShadowRoot} root - Isolated ShadowRoot mounted inside the layer's positioned wrapper
 * @param {LayerApi} api    - Host-provided runtime API
 * @returns {{ resize?(w:number, h:number): void, update?(opts:object): void, unmount(): void }}
 */
export function mount(root, api) { ... }
```

**`LayerApi` provided by `overlay.js`:**
- `api.id`: layer instance ID (e.g. `"roulette"`, `"text"` or `"text:1"`).
- `api.type`: layer type from `manifest.json`.
- `api.size`: `{ w, h }` current layer dimensions in 1920×1080 virtual canvas pixels.
- `api.opts`: layer-specific options object (frozen copy).
- `api.demo`: `boolean` (`?demo=1` offline demo mode).
- `api.preview`: `boolean` (`true` inside the Xylem layout editor preview; layers MUST mute audio and skip server acks when `true`).
- `api.on(eventName, handler)`: subscribes to events for this layer's `topic` (returns `unsub`). Automatically cleaned up on `unmount()`.
- `api.post(path, body)`: same-origin JSON `POST` helper. When `api.demo || api.preview`, resolves to `{ ok: true, skipped: true }` without hitting the network (prevents preview from acknowledging spins/draws or recording dogfight results).
- `api.loadFont(family)`: injects Google Fonts `<link>` into the **host `document.head`** (deduplicated). Required because Chromium does not load `@font-face` rules declared inside a ShadowRoot unless registered on the owner document.
- `api.assetUrl(rel)`: resolves pack files (`/xylem/${rel}?v=${packVersion}`) or API URLs.

**Lifecycle guarantees enforced by `overlay.js`:**
- Modules are imported with cache-busting pack version: `import(\`/xylem/${def.script}?v=${encodeURIComponent(packVersion)}\`)`.
- Every layer MUST implement `unmount()` to cancel `requestAnimationFrame`, clear `setInterval`/`setTimeout`, close/stop audio (`AudioContext` / `<audio>`), and release any `<canvas>` backing buffers (`cv.width = 0; cv.height = 0`).
- `overlay.js` wraps every layer call (`mount`, `on`, `resize`, `update`, `unmount`) in `try/catch` so a bug in one layer never crashes or freezes the other layers on stream.

### 5.3 Server Topic Registration (`modules/xylem/pack.js` + `modules/xylem/overlay.js`)
- Extend `Channel` in `modules/xylem/pack.js` with programmatic subscribers:
  ```js
  subscribe(fn) {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
  get size() { return this.clients.size + this.subs.size; }
  // send(event, data) delivers to both HTTP SSE clients and this.subs
  // snapshot() returns this.getHello()
  ```
  *(Exact detail: `Channel` also exposes `legacySize` = `this.clients.size` so the server can distinguish legacy per-feature OBS sources from unified overlay subscribers for the double-overlay warning!)*
- In `modules/xylem/index.js`, wiring a feature into the unified overlay is **one line**:
  ```js
  overlay.registerTopic('roulette', roulette.ch);
  overlay.registerTopic('roulette-board', roulette.boardCh);
  overlay.registerTopic('dogfight', dogfight.ch);
  overlay.registerTopic('draw', draw.ch);
  overlay.registerTopic('text', textBoxes.ch, { previewChannel: textBoxes.pv });
  overlay.registerTopic('pets', pets.ch);
  ```
- **Adding a brand-new feature in the future** only requires:
  1. Server class in `modules/xylem/<new>.js` with a `pack.channel(...)` + `overlay.registerTopic('<new>', feat.ch)` in `index.js`.
  2. `<new>.layer.js` + `<new>.panel.js` in `public/xylem/` + one entry in `manifest.json` + `node tools/xylem-pack.mjs`.
  3. **Zero** new HTML pages, **zero** new SSE routes, **zero** new `PIN_FREE` entries, **zero** OBS changes!

### 5.4 Feature-by-Feature Layer Contract Audit
| Feature | Layer type(s) | Topic | Sizing (`fit`) | Audio | Special migration notes |
|---|---|---|---|---|---|
| **치즈 룰렛** | `roulette` | `roulette` | `native` (canvas sized to `w × h`, default 800×900) | WebAudio chimes/ticks | Add `sound` (bool) + `volume` (0–100) in layer `opts` (or roulette settings); pause RAF when `cur === null && fx.length === 0 && flash === 0`. |
| **룰렛 안내판** | `roulette-board` | `roulette-board` | `contain` (520px card scaled to `w × h`, default 520×760) | None | Move unscoped `ul`/`li`/`.card` CSS into ShadowRoot; replace `setInterval(..., 250)` polling with timer scheduled on `showUntil`/page flip when hidden. |
| **공중전** | `dogfight` | `dogfight` | `contain` (1920×1080 canvas fitted into `w × h`) | None | **Important:** Today `lobby`, `fighters`, `boss`, `board`, `help`, `weather` only exist as URL query params in `dogfight.panel.js`. Move them into server-side `dogfight.json` `cfg` (pushed over `mode`/config event); legacy `/dogfight?…` keeps honoring explicit query params as overrides. |
| **시청자 추첨** | `draw` | `draw` | `contain` (1920×1080 canvas fitted into `w × h`) | `<audio>` WAV TTS (`/api/draw/tts/<id>.wav`) | Pause RAF when `S.phase === 'idle' && !anim && !result && bannerA <= 0`. On `unmount()`, pause & clear `audioQ` so TTS stops immediately if hidden. |
| **텍스트** | `text` (Opt A) or `text:<id>` (Opt B) | `text` | `native` (1920×1080 in Opt A; box frame in Opt B) | None | Hoist Google Fonts `<link>` via `api.loadFont(font)`. Keep `outline` dual-layer stack inside ShadowRoot. |
| **화면 펫** | `pets` | `pets` | `contain` (1920×1080 stage scaled into `w × h`, preserving `platforms` coords) | None | Pause RAF when `pets.size === 0`; wake on `chat`/`celebrate`. On `unmount()`, clear DOM nodes and pet map. |
| **VTube Studio** | *(none)* | — | — | — | No OBS overlay (`layers: []`); completely unaffected. |

### 5.5 `/api/v1` Contract (`docs/contracts/xylem.md`)
- No `/api/v1` changes in Track C2. Layout editing is a streamer configuration action (like roulette/draw/text settings), which `docs/contracts/xylem.md` explicitly excludes from `/api/v1`.
- If Stan later wants voice-controlled show/hide of a layer (e.g. "펫 꺼줘"), a narrow `POST /api/v1/m/xylem/layer-visible` command can be added additively through a Gate 3 contract review.

---

## 6. Hidden & Idle Layers Fully Inactive (Stream-PC Load Budget)

The stream PC (Ryzen 3600X + RTX 2070) must stay lean while OBS encodes.

### 6.1 Hidden Layer (`visible: false`) Invariants
1. **Client-side (`overlay.html`):**
   - Hidden layers are **never imported or mounted** on initial load.
   - Toggling `visible: true → false` immediately calls `instance.unmount()`, clears all topic listeners for that layer, sets any `<canvas>` to `0×0` (releasing GPU texture memory), removes the `.xy-layer` DOM element and its ShadowRoot, and stops any playing `<audio>` / `AudioContext`.
   - Zero DOM nodes, zero `requestAnimationFrame` callbacks, zero timers, zero GPU compositing layers remain.
2. **Server-side (`modules/xylem/overlay.js`):**
   - `OverlayHub` maintains a refcount per topic across connected **live** (non-preview) unified overlays whose active layout has at least one `visible: true` layer for that topic.
   - When a topic's unified refcount drops to `0`, `OverlayHub` unsubscribes from that feature's `Channel`.
   - Unless a legacy per-feature OBS source is still open, `ch.size` becomes `0`, which immediately activates every existing server-side gate:
     - `dogfight.js`: `if (!this.ch.size) return;` → stops parsing chat for `!` commands.
     - `pets.js`: `if (!this.ch.size || !this.s.enabled) return;` → stops relaying chat/donations/subs.
     - `draw.js`: `if (!this.ch.size) return;` → skips PowerShell TTS spawns and skips 90 s animation waits.
     - `roulette.js`: `if (!this.boardCh.size) return;` → stops periodic board show ticks.
     - `roulette.js` spins stay safely queued (`shown: false`) until the layer is made visible again.

### 6.2 Visible-but-Idle Layer Optimization (Bonus Win)
Today's standalone `roulette.html`, `draw.html`, and `pets.html` run a 60 fps `requestAnimationFrame` loop even when completely blank. In the new `*.layer.js` modules:
- `roulette.layer.js`: RAF runs only while `cur !== null || fx.length > 0 || flash > 0 || alpha > 0`; wakes on `queue` event.
- `draw.layer.js`: RAF runs only while `S.phase !== 'idle' || anim !== null || result !== null || bannerA > 0`; wakes on `state` / `draw` / `chat` events.
- `pets.layer.js`: RAF runs only while `pets.size > 0`; wakes on `chat` / `celebrate`.
- Result: When idle on stream, the unified overlay consumes **~0% CPU and ~0% GPU** even with `roulette`, `draw`, and `text` set to `visible: true`.

---

## 7. Xylem UI Changes

### 7.1 New Top Sidebar Panel: `🖼 오버레이 배치` (`public/xylem/layout.panel.js`)
Pinned at the top of `#xNav` in `xylem.js` (or declared first in `manifest.json` `modules[]` as `{ id: "layout", name: "오버레이 배치", icon: "🖼", panel: "layout.panel.js" }`):
- **Sidebar live dot:** Green when ≥ 1 live `/xylem/overlay.html` is connected; tooltip shows exact count (`통합 오버레이 1개 연결됨`).
- **Header card — 통합 OBS 오버레이:**
  - Copyable URL: `http://localhost:<port>/xylem/overlay.html` + `복사` button + `미리보기 창 열기` (`?demo=1` in a new tab).
  - Status pill (`통합 오버레이 N개 연결됨` / `연결 안 됨`) + 1-line OBS setup guide (`1920×1080 · 배경 투명 · "OBS를 통해 오디오 제어" 켜기`).
  - **Double-overlay warning banner** (shown only when a feature has both a live unified layer AND a legacy SSE connection):
    `"⚠ <기능명> 구버전 오버레이와 통합 오버레이가 동시에 열려 있어요 — 소리·연출이 두 번 나올 수 있으니 OBS에서 옛날 소스를 꺼 주세요."`
- **Scaled 16:9 Canvas Editor (primary workspace):**
  - Container with `aspect-ratio: 16 / 9`, dark checkerboard backdrop (transparent canvas cue), optional toggleable **격자·안내선** (center crosshairs + 5% title-safe margin + 20 px grid).
  - Each layer rendered as a colored interactive rectangle mapped linearly from `1920×1080` to container CSS pixels:
    - Shows icon, label, `W×H` dimensions, lock icon if locked, and dashed/muted border when `visible: false` (with a `"숨긴 레이어 보기"` toggle so hidden layers can still be positioned before revealing!).
  - **Direct manipulation (Pointer Events — works with mouse and iPad touch):**
    - Drag interior to move `(x, y)`.
    - 8 handles (`nw, n, ne, e, se, s, sw, w`) to resize `(x, y, w, h)`; `Shift` + corner drag locks aspect ratio (automatically locked for `aspect`-fixed layers).
    - **Snapping (8 px canvas threshold, hold `Alt` to disable):**
      - Canvas outer edges (`0`, `1920`, `1080`)
      - Canvas center axes (`x = 960`, `y = 540`)
      - Safe margin (`40 px` inset)
      - Other visible layers' edges & centers
      - Optional 10 px grid snap
      - Active snap lines draw as crisp teal (`#2fd8c8`) guide lines across the canvas.
    - **Keyboard nudging** when a layer is selected: Arrow keys = `1 px`, `Shift + Arrow` = `10 px`, `Space` or `V` = toggle visibility (when focus is not inside an input).
  - **Toolbar above canvas:**
    - `미리보기 켜기` toggle (off by default = lightweight boxes; on = mounts scaled `preview: true` layers inside the 16:9 frame using the shared event bus).
    - `스냅 켜기` checkbox (default on) · `숨긴 레이어 표시` checkbox (default on).
    - `전체 초기화` button (with `confirm()`).
- **Layer List + Selected Layer Inspector (responsive 2-column below or beside canvas):**
  - **Layer List (sorted by `z` descending, highest layer on top):**
    - Row per layer: `[눈 표시/숨김]` · `[잠금]` · `아이콘 + 이름` · `[▲]` `[▼]` z-order buttons · `[설정 →]` (navigates to `#<moduleId>`).
  - **Inspector for selected layer:**
    - Numeric inputs: `X`, `Y`, `너비`, `높이`, `순서 (Z)` (with instant validation and live push).
    - `투명도` range slider (`0–100%`) + numeric `%` readout.
    - Quick buttons: `전체 화면` (`0, 0, 1920, 1080`), `가로 가운데`, `세로 가운데`, `기본값으로 되돌리기` (per-layer reset).
    - `맞춤 방식` (`비율 유지 (contain)` / `채우기 (native)`) — shown only for layers where changing fit makes sense.
  - **Live update cadence:** Drag/resize throttled at ~50 ms to `POST /api/xylem/overlay/layer` (optimistic local drag state so dragging feels 60 fps even over Wi-Fi/iPad, server echoes layout, disk save debounced 500 ms).

### 7.2 Updates to Existing Feature Panels
In `roulette.panel.js`, `dogfight.panel.js`, `draw.panel.js`, `text.panel.js`, `pets.panel.js`:
1. Replace the primary "OBS 오버레이 주소" card with a compact **"통합 오버레이"** status card:
   - Shows unified connection state + this layer's current visibility toggle (`통합 오버레이에서 표시`) + button **`배치 편집 →`** (navigates to `#layout` with this layer pre-selected).
   - For `dogfight.panel.js`: the 6 options (`대기 시간`, `최소 기체 수`, `자동 보스전`, `랭킹`, `명령어 목록`, `구름·태양`) become saved server settings under `설정` (with `저장` button) instead of URL query string builders!
   - For `roulette.panel.js`: add `효과음 켜기` + `효과음 볼륨 (0–100%)` under `공통 설정`.
2. Move the old per-feature URL copy widget into a collapsed `<details>` block:
   - Summary: `구버전 개별 오버레이 주소 (곧 종료)`
   - Korean notice: `"이 개별 주소는 앞으로 1~2번 업데이트 동안만 유지돼요. OBS에서 통합 오버레이(/xylem/overlay.html) 하나로 바꾸면 앞으로 기능이 늘어나도 소스를 추가하지 않아도 돼요."`
   - Keeps the exact old URL + `복사` button working during migration.
3. Update `xylem.js` sidebar live dot (`renderNav()`):
   - A feature's green dot is live if `state.overlays[m.id] > 0` (which automatically counts BOTH active unified overlay layers and legacy overlays via `Channel.size`).

---

## 8. Migration & Deprecation Plan

1. **Release N (Track C2 — e.g. Allmind `0.54.0` + Xylem pack `1.7.0`, `minAllmind: "0.54.0"`):**
   - Ships `modules/xylem/overlay.js`, `Channel.subscribe()`, `dogfight` server-side options, `public/xylem/overlay.html`, `overlay.js`, `overlay-bus.js`, `layout.panel.js`, and all `*.layer.js` plug-ins.
   - All 6 legacy URLs (`/dogfight`, `/roulette`, `/roulette-board`, `/draw`, `/text`, `/pets`) and their SSE endpoints remain **100% intact and untouched** (zero regression risk during transition).
   - Existing `smoke.mjs` checks for legacy pages and SSE channels continue to pass unchanged.
2. **Owner real-OBS migration (1–2 streams):**
   - Stan adds **one** OBS Browser Source (`http://localhost:8080/xylem/overlay.html`, 1920×1080, "OBS를 통해 오디오 제어" ON).
   - Disables/hides the old per-feature browser sources in OBS (double-overlay warning in Xylem confirms when none remain active).
   - Verifies position, transparency, audio levels, and pack hot-swap on the stream PC.
3. **Release N+2 (Deprecation removal — owner-directed):**
   - Once Stan confirms real-OBS migration is solid, remove legacy `dogfight.html`, `roulette.html`, `roulette-board.html`, `draw.html`, `text.html`, `pets.html`, their standalone SSE routes (keeping `text.panel.js` preview on the layer module), and the `<details>` deprecation blocks. Update `smoke-baseline.json` intentionally in that commit.

---

## 9. Risks & Architectural Trade-offs

### 9.1 Layer Isolation Trade-off: Shadow DOM ES Modules vs. Iframe-per-Layer

| Criterion | **Shadow DOM ES Modules (`*.layer.js`) — CHOSEN** | Iframe-per-Layer (`<iframe>` per feature) |
|---|---|---|
| **CSS collision** | Fully isolated per ShadowRoot (`ul`/`li`, `@keyframes`, custom properties never leak). Requires hoisting Google Fonts `<link>` to `document.head` via `api.loadFont()`. | Fully isolated per document. |
| **JS global isolation** | Module scope (`type="module"`) prevents globals colliding; uncaught errors caught by host wrapper. Shared JS heap (one malformed infinite loop could block main thread — mitigated by code review & unit tests). | Separate V8 realms (strongest crash isolation). |
| **HTTP/1.1 connections (Track B)** | **1 SSE connection total** via `overlay-bus.js`. Zero connection-pool risk. | Each iframe would open its own `EventSource` (6+ connections = instant pool exhaustion) unless rewritten to use `postMessage` / `BroadcastChannel` anyway. |
| **Z-order / DOM stability** | Changing `z-index` never reloads anything. | Moving an iframe in the DOM reloads it (`CLAUDE.md` lesson), losing active dogfights/animations. |
| **Stream-PC CPU/GPU/RAM** | Minimal: 1 V8 context, 1 compositor tree, 0 overhead for hidden layers, idle RAF stopped. | Heavy: 6–10 document trees, separate style/layout engines, duplicate font fetches, higher VRAM on RTX 2070. |
| **Hot-swap pack reload** | 1 SSE `reload` reloads the whole host cleanly; `?v=<pack>` busts ES module cache. | Parent + N iframes can race during reload or show mixed versions. |
| **Migration effort** | One-time refactor of 6 `.html` overlays into `*.layer.js` (leaving legacy `.html` untouched during deprecation). | Low initial effort, but still requires rewriting each page to drop its own SSE + add `postMessage` bridge for preview/resize/audio. |

**Decision:** **Shadow DOM ES Modules** wins on stream-PC load, connection count, z-order stability, and long-term plug-in simplicity.

### 9.2 Other Operational Risks & Mitigations
1. **OBS Browser Source cache (CEF):**
   - *Risk:* OBS CEF caches stale JS/HTML across restarts or pack updates.
   - *Mitigation:* `modules/xylem/index.js` sends `Cache-Control: no-cache` + content SHA-1 `ETag`. `overlay.js` appends `?v=${packVersion}` to every dynamic `import()` and calls `location.reload()` whenever `reload` arrives or a reconnected `hello.pack` differs from the loaded version.
2. **Opaque dark background in OBS:**
   - *Risk:* `color-scheme: dark` or stray `background` CSS turns OBS transparent canvas black/grey.
   - *Mitigation:* Explicit `background: transparent !important; color-scheme: normal;` on `overlay.html`, plus an automated Playwright pixel-alpha test asserting corner/background alpha === `0` with all idle layers mounted.
3. **OBS Interact Mode & pointer events:**
   - *Risk:* Invisible full-canvas layers (`pets`, `draw`, `dogfight`) swallow clicks in OBS Interact Mode.
   - *Mitigation:* `#stage` and `.xy-layer` default to `pointer-events: none`. Future interactive layers opt in via `interactive: true` in `manifest.json`.
4. **Audio consolidation & autoplay:**
   - *Risk:* Roulette and draw TTS share one OBS mixer track; normal browser tabs block autoplay without gesture.
   - *Mitigation:* Per-feature volume controls in Xylem (`roulette` volume + `draw` TTS volume). OBS CEF permits autoplay; editor preview explicitly sets `preview: true` (muted) so browser autoplay errors never fire in the editor.
5. **Double playback during migration:**
   - *Risk:* Both old `/roulette` and new `/xylem/overlay.html` open in OBS at once → duplicate chimes/TTS.
   - *Mitigation:* `Channel.legacySize` vs `Channel.subs.size` detection drives a prominent warning banner in `오버레이 배치` and the affected feature panel. Server `shown(id)` acks are already idempotent.
6. **Track B contract drift:**
   - *Risk:* Track B (parallel branch) may name its shared client bus or multiplexed SSE format differently than anticipated.
   - *Mitigation:* Isolate transport behind `public/xylem/overlay-bus.js` and `xylem.js`'s `x.onState(...)`; Track C2 inspects Track B's merged commit before coding the bus adapter.
7. **Hot-swap pack reload mid-spin / mid-draw:**
   - *Risk:* Applying a pack mid-stream reloads `/xylem/overlay.html` while a spin or draw is running.
   - *Mitigation:* Existing server-side durability already solves this: `roulette` replays unacked `shown: false` spins on reconnect, and `draw` replays its deterministic seed (`cur`) on reconnect! Layers must keep this exact ack discipline (`api.post('/api/roulette/shown', ...)` only after animation finishes).
8. **Pack rollback compatibility:**
   - *Risk:* Rolling back to an older pack without a newer layer type could corrupt `overlay-layout.json`.
   - *Mitigation:* `cleanLayout` preserves unknown layer types on disk without deleting them; `overlay.js` skips mounting types not in the current `manifest.json`.

---

## 10. Builder Implementation & Test Plan (Acceptance Criteria for Track C2)

Follow the **Planner + Engine Builder** test-first rule: write failing unit/integration tests before implementing production logic.

### 10.1 Suggested C2 File Breakdown (all inside `modules/xylem/`, `public/xylem/`, `tools/dev/`)
- **Server (`modules/xylem/`):**
  - `modules/xylem/pack.js`: add `Channel.subscribe(fn)`, `legacySize`, `snapshot()`.
  - `modules/xylem/overlay.js` *(new)*: pure `cleanLayer`, `cleanLayout`, `reconcileLayout`, `defaultLayoutFromManifest`, plus `OverlayHub` (multiplexed SSE `/api/xylem/overlay/events`, dynamic topic refcounting, debounced `overlay-layout.json` persistence, legacy double-overlay detection).
  - `modules/xylem/dogfight.js`: extend `cleanMode`/config with server-side overlay options (`lobby`, `fighters`, `boss`, `board`, `help`, `weather`).
  - `modules/xylem/roulette.js`: add `sound` + `volume` (0–100) to settings (or layer opts).
  - `modules/xylem/index.js`: wire `OverlayHub`, register topics + `/api/xylem/overlay/*` routes (and optional `/overlay` alias), expose `overlay` summary in `/api/xylem/state`.
- **Client (`public/xylem/`):**
  - `public/xylem/overlay.html` + `public/xylem/overlay.js` + `public/xylem/overlay-bus.js` *(new)*: unified 1920×1080 host, ShadowRoot mounting/unmounting, event buffering during dynamic `import()`, font hoisting, scaling.
  - `public/xylem/roulette.layer.js`, `roulette-board.layer.js`, `dogfight.layer.js`, `draw.layer.js`, `text.layer.js`, `pets.layer.js` *(new)*: Shadow DOM ES module layers with idle-RAF pause and `preview: true` mute/no-ack support.
  - `public/xylem/layout.panel.js` *(new)*: 16:9 drag/resize/snap canvas editor, layer list, numeric inspector, double-overlay warning, reset.
  - `public/xylem/manifest.json`: add `layout` module entry, `layers[]` metadata on each feature module, raise `minAllmind`, refresh hashes via `node tools/xylem-pack.mjs`.
  - `public/xylem/xylem.js` + `xylem.css` + existing `*.panel.js`: support `#layout?select=<id>` navigation, unified overlay status cards, collapsible legacy deprecation notices, `dogfight` saved options.

### 10.2 Pure Unit Tests (`node --test tools/dev/test-overlay.mjs`) — Write First
No mock server required (EditMode-style fast tests):
1. **`cleanLayer` / `cleanLayout` clamping & validation:** out-of-range `x/y/w/h/z/opacity`, bad IDs, invalid `fit`, oversized `opts`, preserving unknown layer `type` across pack rollbacks, preserving `mode`/`profiles`/`sceneMap` v2 fields.
2. **`reconcileLayout`:** appends newly added manifest layers with defaults without overwriting existing user coordinates.
3. **`Channel.subscribe()` + `OverlayHub` dynamic refcounting (critical stream-PC invariant):**
   - Connect unified overlay with `pets: visible=false`, `dogfight: visible=false` → verify `pets.ch.size === 0` and `dogfight.ch.size === 0`, and emitting `live-chat` triggers **0** relays!
   - Toggle `pets` to `visible: true` → verify `pets.ch.size === 1`, initial `settings`/`sprites`/`choices` snapshot is sent to the overlay, and `live-chat` now relays!
   - Toggle `pets` back to `visible: false` → verify `pets.ch.size === 0` and `live-chat` stops relaying.
   - Connect `?preview=1` client → verify it does **not** increment live `ch.size` or trigger live chat relays / `draw` animation holds.
   - Connect both a legacy SSE client and a visible unified overlay for `roulette` → verify `legacyWarnings` flags `roulette`.
   - Disconnect unified overlay → verify all topic subscriptions are cleaned up (`ch.size === 0`).
4. **Persistence round-trip:** `POST /api/xylem/overlay/layer` → debounced save → reload `OverlayHub` → exact coordinates restored; `reset` restores manifest defaults.
5. **`dogfight` server-side options:** `cleanMode` clamps `lobby`, `fighters`, `boss`, booleans `board`/`help`/`weather`.

### 10.3 Playwright Browser & Integration Checks (against live mock `sh tools/dev/up.sh`)
Run in Chromium via Playwright (script in scratchpad or `tools/dev/test-overlay-ui.mjs`):
1. **Transparency & canvas mapping:** Open `/xylem/overlay.html` at `1920×1080` and `1280×720`. Assert `getComputedStyle(document.body).backgroundColor === 'rgba(0, 0, 0, 0)'`, `colorScheme !== 'dark'`, `#stage` transform scales proportionally at `1280×720` (`scale = 0.6667`), and zero scrollbars (`scrollWidth <= innerWidth`, `scrollHeight <= innerHeight`).
2. **Hidden layers fully inactive:** With `pets` and `dogfight` `visible: false`, assert `[data-layer-id="pets"]` and `[data-layer-id="dogfight"]` do **not** exist in the DOM. Toggle `pets` to `visible: true` via API → assert ShadowRoot mounts and renders a test pet (`POST /api/pets/test-chat`). Toggle back to `visible: false` → assert element removed and `pets.overlays === 0` in `/api/xylem/state`.
3. **CSS isolation:** Mount `roulette-board`, `text`, and `pets` simultaneously. Assert each has its own `shadowRoot`, `roulette-board`'s `ul`/`li` styles do not affect `text` or `pets`, and Google Font `<link>` for `text` is hoisted once into `document.head`.
4. **Live feature end-to-end through unified overlay:**
   - Trigger `POST /api/roulette/test` → `roulette` layer animates and acks `/api/roulette/shown` (or completes in fast mode).
   - Trigger `POST /api/text/set` → `text` layer displays Korean text live.
   - Trigger `POST /api/draw/test-run` → `draw` layer stages sortie/roulette and transitions to winners.
   - Trigger `POST /api/dogfight/cmd` (when visible) → `dogfight` layer spawns pilot.
5. **Layout editor UI (`/xylem#layout`):**
   - Drag a layer box on the 16:9 canvas → verify numeric `X`/`Y` inputs update and `/xylem/overlay.html` updates `.xy-layer` `left`/`top` live without page reload!
   - Resize a handle → verify `W`/`H` update live.
   - Toggle eye button → verify layer unmounts/remounts in `/xylem/overlay.html`.
   - Click reset → verify coordinates return to defaults.
   - Open Dashboard + detached `/xylem` (Layout Editor) + `/xylem/overlay.html` in the same browser context → verify all three stay responsive and receive live events (no Track B regression, connection count within budget, dashboard `clients.size` stays `0` when only `/xylem/overlay.html` is open).
6. **Hot-swap pack reload:** Bump mock pack (`MOCK_PACK_DIR`) and `POST /api/xylem/apply` → verify `/xylem/overlay.html` reloads and receives the new `hello.pack` version.
7. **Zero console/page errors** across all Playwright checks.

### 10.4 Smoke, Boundary & Standalone Gates
- **`node tools/dev/smoke.mjs`:**
  - All existing 27 checks (including all legacy `/dogfight`, `/roulette`, `/roulette-board`, `/text?id=1`, `/draw` pages and SSE endpoints) MUST stay green.
  - Add additive smoke checks for unified overlay: `GET /xylem/overlay.html` (200), `GET /api/xylem/overlay/layout` (200, keys), `POST /api/xylem/overlay/layer` + SSE `layout` delivery on `GET /api/xylem/overlay/events` (200, PIN-free), and verify `v1/events` `dashboards: 0` while `/api/xylem/overlay/events` is open.
  - Update `tools/dev/smoke-baseline.json` with `--update-baseline` ONLY for the newly added checks / additive `/api/xylem/state` `overlay` key, and call it out explicitly in the commit message.
- **`node tools/check-boundary.mjs --strict`:** MUST exit 0 (0 violations — zero mentions of overlay/Xylem in `src/`).
- **Standalone check:** `ALLMIND_NO_MODULES=1` starts cleanly, platform smoke checks pass, `/xylem/overlay.html` and `/api/xylem/overlay/*` return 404.
- **Always finish with `sh tools/dev/down.sh`** and confirm nothing was written to `%APPDATA%\Allmind` or `%LOCALAPPDATA%\Allmind`.

### 10.5 Real-OBS Verification Checklist for Stan (Mock Cannot Prove These)
Because mock tests run in headless Chromium on the dev PC, Stan must verify these on the real stream PC before removing legacy URLs:
- [ ] Add `http://localhost:8080/xylem/overlay.html` (1920×1080) in OBS; confirm **100% transparent background** over live game/VTuber capture (no dark tint or scrollbars).
- [ ] Enable **"OBS를 통해 오디오 제어"**; trigger a roulette test spin and a draw TTS test — confirm both are audible in OBS's mixer and balanced via Xylem's volume sliders (first real check of Windows `System.Speech` Korean voice inside the unified source).
- [ ] Drag/resize layers from the main PC and iPad Pro (`오버레이 배치`); confirm smooth real-time movement in OBS with no flicker or reload.
- [ ] Hide `공중전` and `화면 펫` layers; check OBS Stats (`View → Stats`) and Task Manager CPU/GPU for 5+ minutes — confirm no dropped/lagged frames or idle CPU climb.
- [ ] Switch OBS scenes back and forth (with "Refresh browser when scene becomes active" OFF) — confirm SSE stays connected and layout/state don't reset.
- [ ] Confirm OBS Browser Source cache clears properly after a Xylem pack update (`지금 적용` reloads the overlay to the new pack version without manually refreshing OBS).
- [ ] Disable old individual browser sources in OBS and confirm the double-overlay warning in Xylem disappears.

---

## 11. As built (0.54.0 / pack 1.7.0) — where the implementation differs from this plan

- **Transport:** `overlay-bus.js` is a thin `EventSource` wrapper; there is no `BroadcastChannel` sharing (Track B was not merged and the OBS source is the only normal client). `?demo=1` opens its SSE as a preview, so it never opens a feature's gates, but the layers run their own demo data. `?only=` is forwarded to the SSE so the hub subscribes only those topics.
- **Editor preview:** one opt-in `<iframe src="/xylem/overlay.html?preview=1">` (one extra SSE only while "미리보기 켜기" is on). The editor itself opens no `EventSource`: it uses `x.onState` polling and POST responses. The selected layer's frame takes the pointer (so a covered or hidden layer can be dragged once picked in the list); hidden layers' boxes do not take it.
- **Layout files:** `overlay-layout.json` in `DATA_DIR`. `POST …/layout` and `…/reset` save at once, `POST …/layer` is debounced (500 ms). Profile lookups use own properties only.
- **Roulette sound/volume are roulette settings** (`sound` bool, `volume` 0–100, default 80, sent in the `config` event), not layer opts, so the legacy `/roulette` page and the layer share one source. `?sound=0` on the legacy page still mutes.
- **Dogfight options** (`lobby` 5–300 · `fighters` 2–12 · `boss` 0–50 · `board` · `help` · `weather`) live in the server's dogfight settings (`POST /api/dogfight/mode`); an option given in the old `/dogfight?…` address wins over the saved one.
- **Manifest `layers[]`:** as in §5.1 plus `fitable` (true for dogfight, draw, text, pets: the editor may offer 맞춤 방식) and no `defaultOpts`.
- **Fit modes** for fixed 1920×1080 layers come from `layer-kit.js` `kit.stage()`; the wrapper CSS does not use `contain: paint`.
- **Legacy pages (0.54.1):** `public/xylem/{roulette,roulette-board,draw,dogfight,text,pets}.html` are thin shims that mount the same `*.layer.js` through `legacy-host.js`, fed by their own legacy SSE endpoint (so `Channel.legacySize` and the double-overlay warning still work). Delete `legacy-host.js` and the six shims when the legacy URLs are retired.
- **Not built:** per-scene profiles (data model only), `/api/v1` changes (none), the Playwright pack hot-swap check (§10.3 #6).
