# Unified overlay — C2 contract (what is built; the layout editor codes against this)

Branch `feat/unified-overlay`. Spec: `docs/plans/unified-overlay.md`. Where this differs from the spec, this file wins.

## Routes (all in `modules/xylem/index.js`; PIN rules as `/api/xylem/*`, only the SSE and pages are PIN-free)
- `GET /api/xylem/overlay/layout` → `{ ok, layout, defaults, activeTopics, connections }`
  - `layout` = the whole saved doc `{ schemaVersion:1, canvas:{w:1920,h:1080}, mode:'global', activeProfile:'default', sceneMap:{}, profiles:{ default:{ name, layers:[Layer] } } }`
  - `defaults` = `[Layer]` of the manifest defaults (use for per-layer reset previews); `activeTopics` = topics of visible layers; `connections` = `{ unified, preview, legacy }`.
- `POST /api/xylem/overlay/layer` body `{ id, patch:{ x?,y?,w?,h?,z?,visible?,opacity?,locked?,fit?,label?,opts? }, profile? }` → `{ ok, layer }`. `opts` merges shallowly. Numbers must be real numbers (else 400, Korean message). Values are clamped, not rejected. Broadcasts `layout` at once; disk save is debounced 500 ms.
- `POST /api/xylem/overlay/layout` body `{ layers:[{ id, ...patch }], profile? }` (bulk, e.g. z-order swaps; all-or-nothing) → `{ ok, layers }`.
- `POST /api/xylem/overlay/reset` body `{ id? , profile? }` → `{ ok, layers }` (one layer, or the whole active profile back to the manifest defaults).
- `GET /api/xylem/overlay/events[?preview=1][&only=a,b]` SSE, PIN-free. Events: `hello {pack,schemaVersion,canvas}`, `layout {profile,layers}`, `topic {topic,event,data}`, `reload {version}`. `?preview=1` never counts as an open overlay.
- `GET /api/xylem/state` gains `overlay: { unified, layout:{profile,layers}, legacyWarnings:[{topic,name}] }`. Existing `overlays.<feature>` now also counts the unified overlay (a feature's green dot is right with no panel change).
- Pages: `/xylem/overlay.html` (via the existing `/xylem/` prefix route). `?demo=1` sample screen (no live data), `?preview=1` silent, `?only=roulette,draw`. (`/overlay` alias is registered in `OVERLAY_PAGES`; the second agent owns the rest of it.)

## Layer (`overlay-layout.json`, also the payload element)
`{ id, type, label(≤32), x:-1920..1920, y:-1080..1080, w:minW..1920, h:minH..1080, z:0..999, visible, opacity:0..1 (2 dp), locked, fit:'contain'|'cover'|'stretch'|'native', opts:{≤4 KB} }`
Layer ids = types for now (`roulette`, `roulette-board`, `dogfight`, `draw`, `text`, `pets`). Unknown types (pack rollback) stay in the file, are never mounted.
Defaults: visible = roulette, roulette-board, draw, text; hidden = dogfight, pets. Rects: roulette 560,90 800×900 z50 · roulette-board 1360,40 520×760 z40 · draw/text/dogfight/pets full canvas z60/30/20/10.
Roulette sound/volume are NOT layer opts: they are roulette settings `sound` (bool) and `volume` (0–100, default 80) sent in the `config` event, so the legacy `/roulette` page and the unified layer share them (`POST /api/roulette/settings`).

## Manifest `modules[].layers[]` (additive; `overlay`/`panel` untouched)
`{ type, name, icon, script:'<type>.layer.js', topic, defaultRect:{x,y,w,h,z}, defaultVisible, minSize:{w,h}, fit, aspect:null, hasAudio, interactive:false, multi:false, fitable?, defaultOpts? }`.
`fitable:true` (dogfight, draw, text, pets) = the editor may show the 맞춤 방식 select; roulette / roulette-board size themselves. Panels find their layer defs through `x.state.pack.modules[].layers`.

## Dogfight options moved server-side
`POST /api/dogfight/mode` and `status().` now carry `lobby (5–300, 25) · fighters (2–12, 4) · boss (0–50, 0) · board · help · weather (bool, true)` next to `mode`/`teams`; partial updates keep the others. The unified layer reads them from the `mode` event; the legacy `/dogfight?lobby=…` page is untouched and still reads its URL.

## Deviations from the spec (so far)
- `overlay-bus.js` is a thin EventSource wrapper; no BroadcastChannel sharing (the OBS source is the only normal client).
- `?demo=1` connects its SSE as a preview (so it never opens the feature gates) but layers run their own demo data.
- Editor preview = one `<iframe src="/xylem/overlay.html?preview=1">` (opt-in), i.e. one extra SSE only while "미리보기 켜기" is on; the editor itself opens no EventSource (uses `x.onState` polling + POST responses).
- Layer wrapper CSS does not use `contain: paint`; fit modes are done by `layer-kit.js` `kit.stage()` for fixed 1920×1080 layers.
- Not wired: per-scene profiles (data model only), `/api/v1` changes (none).
