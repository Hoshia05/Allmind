// Xylem — viewer interaction (공중전, 치즈 룰렛, 시청자 추첨, 텍스트, VTS 던지기) as an optional Allmind module
// (docs/plans/modules.md M2, docs/plans/archive/m2-xylem.md). Reaches the platform only through ctx; every route and page keeps the path
// it had inside the platform, so the dashboard, the Xylem page, OBS browser sources and the hot-swappable pack keep working.
// Assistant commands: /api/v1/m/xylem/* (docs/contracts/xylem.md).
import crypto from 'node:crypto';
import path from 'node:path';
import { setHost } from './host.js';
import { XylemPack } from './pack.js';
import { Dogfight } from './dogfight.js';
import { Roulette, match as matchRoulette } from './roulette.js';
import { ViewerDraw } from './draw.js';
import { TextBoxes } from './textbox.js';
import { VTSThrow } from './vtsthrow.js';
import { ScreenPets } from './pets.js';
import { OverlayHub } from './overlay.js';
import { Decor, registerDecorRoutes } from './decor.js';
import { ChristmasTree, registerChristmasTreeRoutes } from './christmas-tree.js';
import { Poker } from './poker.js';
import { RavensNest } from './ravensnest.js';
import { Jurumarble } from './jurumarble.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json; charset=utf-8' };
const OVERLAY_PAGES = ['/dogfight', '/roulette', '/roulette-board', '/text', '/draw', '/pets', '/overlay']; // /overlay = short alias of /xylem/overlay.html (the unified overlay)
const TEXT_MAX = 200; // assistant overlay text

// pack files with "no-cache" + a content ETag (same behavior as the platform's static files)
function sendFile(req, res, body, name) {
  const tag = `"${crypto.createHash('sha1').update(body).digest('base64url').slice(0, 20)}"`;
  if (req.headers['if-none-match'] === tag) { res.writeHead(304, { ETag: tag, 'Cache-Control': 'no-cache' }); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: tag });
  res.end(body);
}
function sendJson(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
async function readBody(req) {
  let raw = '';
  for await (const c of req) raw += c;
  try { return raw ? JSON.parse(raw) : {}; } catch { return {}; }
}
// an /api/v1 error with a contract code (docs/contracts/auth.md); the platform answers { ok:false, code, error }
const v1Error = (status, code, message) => Object.assign(new Error(message), { status, code });

export function register(ctx) {
  setHost(ctx);
  const { chat, chatSender, tts, vts } = ctx.services;
  if (!chat || !tts || !vts) throw new Error('needs ctx.services.chat, tts and vts');

  // ---------- the parts (same construction as in the platform before M2) ----------
  const xylem = new XylemPack({ xylem: ctx.config }, ctx.version);
  const xylemPage = xylem.channel(); // open /xylem pages: told to reload on a pack switch
  const dogfight = new Dogfight(chat, xylem);
  const roulette = new Roulette(chat, xylem, chatSender);
  const draw = new ViewerDraw(chat, xylem, chatSender, tts); // 시청자 추첨 (/draw overlay)
  draw.on('tts-error', (msg) => ctx.toast({ text: `추첨 음성: ${msg}`, bad: true, long: true }));
  const textBoxes = new TextBoxes(xylem); // 텍스트: on-screen text boxes (/text?id=…)
  const vtsThrow = new VTSThrow(vts, chat);
  const pets = new ScreenPets(chat, xylem); // 화면 펫: viewer-summoned roaming pets (/pets overlay)
  // the unified overlay (docs/plans/unified-overlay.md): one OBS source for every feature below. Wiring a new feature in = one line.
  const decor = new Decor({ obs: ctx.services.obs, dataDir: ctx.dataDir, channel: (snapshot) => xylem.channel(snapshot), deferObsProgram: true });
  let overlay;
  const christmasTree = new ChristmasTree({
    obs: ctx.services.obs, channel: (snapshot) => xylem.channel(snapshot),
    load: ctx.state.load, save: ctx.state.save,
    deferObsProgram: true,
    isV2Layout: () => overlay?._isV2Pack() ?? false,
    isLayoutVisible: () => overlay?.isLayerVisibleInProgram('christmas-tree') ?? false,
  });
  overlay = new OverlayHub(xylem, {
    obs: ctx.services.obs,
    textBoxes,
    treeConfig: ctx.state.load('christmas-tree', null),
    onBeforeProgram: (scene) => {
      decor.stageScene(scene);
      christmasTree.stageScene(scene);
    },
    onAfterProgram: () => {
      decor.broadcast();
      christmasTree.broadcast();
    },
    onAfterLayoutEdit: () => {
      christmasTree.broadcast();
    },
  });
  overlay.observer.on('rename', ({ oldSceneName, sceneName }) => {
    decor.renameScene(oldSceneName, sceneName);
    christmasTree.stageScene(overlay.observer.programScene);
    christmasTree.broadcast();
  });
  overlay.observer.on('change', ({ connected, scenes }) => {
    christmasTree.setScenes(scenes);
    if (!connected) {
      decor.stageScene(null);
      decor.broadcast();
      christmasTree.stageScene(null);
      christmasTree.broadcast();
    }
  });
  overlay.registerTopic('roulette', roulette.ch);
  overlay.registerTopic('roulette-board', roulette.boardCh);
  overlay.registerTopic('dogfight', dogfight.ch);
  overlay.registerTopic('draw', draw.ch);
  overlay.registerTopic('text', textBoxes.ch, { previewChannel: textBoxes.pv });
  overlay.registerTopic('pets', pets.ch);
  overlay.registerTopic('decor', decor.ch);
  registerDecorRoutes(ctx, decor);
  overlay.registerTopic('christmas-tree', christmasTree.ch);
  const poker = new Poker({ chat, pack: xylem, chatSender, tts, soundboard: ctx.services.soundboard, publicPage: ctx.publicPage, log: (m) => ctx.log(m) }); // 포커: chat vs Stan; the team page is on the separate public listener
  overlay.registerTopic('poker', poker.ch);
  // 레이븐즈 네스트 (ravensnest.js): the engine's pushed snapshot → the HUD layer, Stan's panel, advisory chat votes (!1–!4), the assistant's read-only feed
  const rnLayer = {
    show() { // the 1-tap switch: lift the global hide, and make sure the layer is on in the scene profile that is live now
      overlay.setLayerGlobal('ravensnest', false, overlay.revision);
      if (overlay.isLayerVisibleInProgram('ravensnest') === false) overlay.patchLayer('ravensnest', { visible: true }, overlay.activeLayout().profile, overlay.revision);
    },
    hide() { overlay.setLayerGlobal('ravensnest', true, overlay.revision); },
  };
  const ravensnest = new RavensNest({ chat, chatSender, channel: (hello) => xylem.channel(hello), layer: rnLayer, log: (m) => ctx.log(m) });
  overlay.registerTopic('ravensnest', ravensnest.ch);
  const jurumarble = new Jurumarble({
    chat,
    pack: xylem,
    chatSender,
    load: ctx.state.load,
    save: ctx.state.save,
    isRouletteDonation: (d) => {
      if (!roulette.s.enabled) return false;
      const kind = String(d.donationType || 'CHAT').toUpperCase();
      if (!roulette.s.kinds[kind]) return false;
      return !!matchRoulette(roulette.s, d.amount);
    },
    log: (m) => ctx.log(`[jurumarble] ${m}`),
  });
  overlay.registerTopic('jurumarble', jurumarble.ch);
  registerChristmasTreeRoutes(ctx, christmasTree);
  ctx.events.on('stream', (active) => christmasTree.setStreaming(active));
  ctx.events.on('live-chat', (lines) => christmasTree.handleChat(lines));
  ctx.events.on('stream', (active) => { if (active) draw.streamStarted(); }); // "지난 당첨자 제외 (이번 방송)" counts from here
  // while a Xylem page is open, look for a newer pack every 3 min (one small GitHub request)
  setInterval(() => { if (xylemPage.size) xylem.check().catch(() => {}); }, 3 * 60000).unref();

  // what Stan's poker panel shows: his view (hole cards, legal actions) + the settings; only served on the PIN-protected /api/poker/* routes
  const pokerPanel = () => ({ view: poker.stanView(), settings: poker.settings, presets: poker.store.presets, defaultName: poker.store.defaultName, activeName: poker.store.activeName, publicUrl: poker.store.publicUrl, sounds: ctx.services.soundboard?.list?.() || [] });
  const xylemState = () => ({
    allmind: ctx.version,
    pack: xylem.status(),
    chat: chat.chatState,
    overlays: { dogfight: dogfight.overlays, roulette: roulette.ch.size, rouletteBoard: roulette.boardCh.size, text: textBoxes.ch.size, draw: draw.overlays, pets: pets.overlays, decor: decor.ch.size },
    draw: draw.status(),
    text: textBoxes.status(),
    roulette: roulette.status(),
    board: dogfight.board(),
    dogfight: dogfight.status(),
    pets: pets.status(),
    decor: decor.status(),
    christmasTree: christmasTree.status(),
    overlay: overlay.status(),
    poker: poker.status(),
    ravensnest: ravensnest.status(),
    jurumarble: jurumarble.status(),
    vts: { ...vts.status(), throw: vtsThrow.status() },
  });

  // ---------- the stream report's roulette part (moved out of src/report.js) ----------
  const todoOf = (rows) => rows.filter((x) => !x.done && !x.wheel).map((x) => ({ id: x.id, nick: x.nick, result: x.result }));
  ctx.reportSection('roulette', {
    build: ({ startedAt, endedAt }) => {
      const rows = roulette.log.filter((x) => x.time >= startedAt && x.time <= endedAt && !x.test);
      return { spins: rows.length, todo: todoOf(rows) };
    },
    // when a report is shown: which of its spins are still to do
    refresh: (saved) => {
      const rows = roulette.log.filter((x) => (saved?.todo || []).some((t) => t.id === x.id));
      return { ...saved, todo: rows.filter((x) => !x.done).map((x) => ({ id: x.id, nick: x.nick, result: x.result })) };
    },
  });

  // ---------- pages: the Xylem page and the OBS overlays, from the active pack ----------
  const page = (name) => (req, res) => {
    const body = xylem.file(name);
    if (!body) return sendJson(res, 404, { error: 'Not found' });
    sendFile(req, res, body, name);
  };
  ctx.route('GET', '/xylem', page('index.html'), { raw: true, pinPage: true });
  ctx.route('GET', '/xylem/index.html', page('index.html'), { raw: true, pinPage: true });
  ctx.route('GET', '/xylem/', page('index.html'), { raw: true, pinPage: true });
  ctx.route('GET', '/xylem/', (req, res, url) => {
    let name;
    try { name = url.pathname === '/xylem/' ? 'index.html' : decodeURIComponent(url.pathname.slice(7)); }
    catch { return sendJson(res, 400, { ok: false, error: 'Invalid URL encoding' }); }
    if (name.includes('..')) return sendJson(res, 404, { error: 'Not found' });
    page(name)(req, res);
  }, { raw: true, prefix: true });
  for (const p of OVERLAY_PAGES) ctx.route('GET', p, page(`${p.slice(1)}.html`), { raw: true });

  // ---------- channels and acknowledgements the overlays use (no PIN: OBS browser sources) ----------
  ctx.sse('/api/xylem/state', (req, res) => sendJson(res, 200, { ok: true, ...xylemState() })); // polled by the Xylem page
  ctx.sse('/api/xylem/events', (req, res) => xylemPage.attach(req, res));
  ctx.sse('/api/roulette/events', (req, res) => roulette.attach(req, res), { pinFree: true });
  ctx.sse('/api/roulette/board-events', (req, res) => roulette.attachBoard(req, res), { pinFree: true });
  ctx.sse('/api/draw/events', (req, res) => draw.attach(req, res), { pinFree: true });
  ctx.sse('/api/text/events', (req, res, url) => textBoxes.attach(req, res, url.searchParams.get('preview') === '1'), { pinFree: true });
  ctx.sse('/api/dogfight/events', (req, res) => dogfight.attach(req, res), { pinFree: true });
  ctx.sse('/api/xylem/overlay/events', (req, res, url) => overlay.attach(req, res, url), { pinFree: true }); // the unified overlay (never counts as a dashboard)
  ctx.sse('/api/xylem/overlay/preview-events', (req, res, url) => overlay.attachPreview(req, res, url)); // pinned profile preview (PIN-protected)
  ctx.sse('/api/pets/events', (req, res) => pets.attach(req, res), { pinFree: true });
  ctx.route('POST', '/api/draw/shown', async (req, res) => { draw.shown(String((await readBody(req)).id || '')); sendJson(res, 200, { ok: true }); }, { raw: true, pinFree: true });
  ctx.route('POST', '/api/roulette/shown', async (req, res) => { roulette.shown(String((await readBody(req)).id || '')); sendJson(res, 200, { ok: true }); }, { raw: true, pinFree: true });
  ctx.route('POST', '/api/dogfight/result', async (req, res) => sendJson(res, 200, { ok: true, ...dogfight.result(await readBody(req)) }), { raw: true, pinFree: true });
  ctx.route('POST', '/api/dogfight/cmd', async (req, res) => { dogfight.inject(await readBody(req)); sendJson(res, 200, { ok: true }); }, { raw: true });
  // the draw overlay's speech files (/api/draw/tts/<16 hex>.wav): random ids that only the overlay is told about
  ctx.route('GET', '/api/draw/tts/', (req, res, url) => {
    const m = /^\/api\/draw\/tts\/([0-9a-f]{16})\.wav$/.exec(url.pathname);
    const wav = m && tts.read(m[1]);
    if (!wav) return sendJson(res, 404, { ok: false });
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length, 'Cache-Control': 'no-store' });
    res.end(wav);
  }, { raw: true, prefix: true, pinFree: true });
  // 포커: the speech file of the winner reward, and Stan's own feed (his cards live only on these two, behind the PIN)
  ctx.route('GET', '/api/poker/tts/', (req, res, url) => {
    const m = /^\/api\/poker\/tts\/([0-9a-f]{16})\.wav$/.exec(url.pathname);
    const wav = m && tts.read(m[1]);
    if (!wav) return sendJson(res, 404, { ok: false });
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length, 'Cache-Control': 'no-store' });
    res.end(wav);
  }, { raw: true, prefix: true, pinFree: true });
  ctx.sse('/api/poker/stan-events', (req, res) => poker.stanCh.attach(req, res));
  ctx.sse('/api/ravensnest/events', (req, res) => ravensnest.panelCh.attach(req, res)); // Stan's panel feed (PIN-protected)
  ctx.sse('/api/jurumarble/panel-events', (req, res) => jurumarble.panelCh.attach(req, res)); // Stan's jurumarble panel feed (PIN-protected)
  ctx.route('GET', '/api/vts/item', (req, res, url) => {
    const buf = vtsThrow.itemFile(url.searchParams.get('file'));
    if (!buf) return sendJson(res, 404, { ok: false });
    const ext = path.extname(url.searchParams.get('file') || '').toLowerCase();
    res.writeHead(200, { 'Content-Type': ext === '.gif' ? 'image/gif' : ext === '.png' ? 'image/png' : 'image/jpeg', 'Cache-Control': 'no-cache' });
    res.end(buf);
  }, { raw: true });
  ctx.route('GET', '/api/pets/sprite', (req, res, url) => {
    const f = pets.spriteFile(url.searchParams.get('file'));
    if (!f) return sendJson(res, 404, { ok: false });
    const mime = { '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp' }[f.ext] || 'image/jpeg';
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-cache' });
    res.end(f.buf);
  }, { raw: true, pinFree: true });

  // ---------- the Xylem page's and dashboard's actions (answered as { ok: true, ... }, errors → 400) ----------
  const routes = {
    'POST /api/xylem/check': async () => ({ pack: await xylem.check() }),
    'POST /api/xylem/apply': async () => ({ pack: await xylem.apply() }),
    'POST /api/xylem/use': (b) => ({ pack: xylem.use(b.version || null) }),
    'POST /api/text/set': (b) => ({ box: textBoxes.set(String(b.id || ''), b.patch || {}) }),
    'POST /api/text/forget': (b) => ({ box: textBoxes.forget(String(b.id || ''), String(b.text ?? '')) }),
    'POST /api/text/add': (b) => { const box = textBoxes.add(b.copyFrom ? String(b.copyFrom) : null); overlay.syncTextBoxes(); return { box }; },
    'POST /api/text/remove': (b) => { const res = textBoxes.remove(String(b.id || '')); overlay.syncTextBoxes(); return res; },
    'POST /api/text/preset-save': (b) => textBoxes.savePreset(b.name, String(b.id || '')),
    'POST /api/text/preset-delete': (b) => textBoxes.deletePreset(b.name),
    // 시청자 추첨 (draw.js)
    'POST /api/draw/settings': (b) => ({ settings: draw.setSettings(b.settings) }),
    'POST /api/draw/open': (b) => { draw.open(b.sec); return {}; },
    'POST /api/draw/close': () => { draw.close(); return {}; },
    'POST /api/draw/extend': (b) => { draw.extend(b.sec); return {}; },
    'POST /api/draw/draw': () => { draw.draw(); return {}; },
    'POST /api/draw/skip': () => { draw.skip(); return {}; },
    'POST /api/draw/redraw': (b) => { draw.redraw(String(b.uid || '')); return {}; },
    'POST /api/draw/end': () => { draw.end(); return {}; },
    'POST /api/draw/reset': () => { draw.reset(); return {}; },
    'POST /api/draw/remove': (b) => { draw.remove(String(b.uid || '')); return {}; },
    'POST /api/draw/clear-past': () => { draw.clearPast(); return {}; },
    'POST /api/draw/test-run': (b) => { draw.runTest(b.n); return {}; },
    'POST /api/draw/test-fill': (b) => { draw.testFill(b.n); return {}; },
    'POST /api/draw/test-chat': (b) => { draw.testChat(b.text); return {}; },
    'POST /api/draw/tts-test': async (b) => ({ tts: await draw.ttsTest(b.text) }),
    'GET /api/draw/voices': async () => ({ voices: await tts.voices(), real: tts.real }),
    'POST /api/roulette/settings': (b) => ({ settings: roulette.setSettings(b.settings) }),
    'POST /api/roulette/test': (b) => ({ spins: roulette.test(b.spins, b.rid ? String(b.rid) : null) }),
    'POST /api/roulette/board-show': () => { roulette.showBoard(); return { boards: roulette.boardCh.size }; },
    'POST /api/roulette/done': (b) => roulette.setDone(String(b.id), b.done),
    'POST /api/roulette/skip': () => roulette.skipAll(),
    'POST /api/roulette/clear-log': () => roulette.clearLog(),
    'POST /api/roulette/wheel-spin': (b) => ({ spins: roulette.spinWheel(String(b.id || ''), b.spins) }),
    'POST /api/dogfight/reset': () => dogfight.reset(),
    'POST /api/dogfight/mode': (b) => ({ mode: dogfight.setMode(b) }),
    // 통합 오버레이 배치 (overlay.js)
    'GET /api/xylem/overlay/layout': () => overlay.view(),
    'POST /api/xylem/overlay/layer': (b) => ({ layer: overlay.patchLayer(String(b.id || ''), b.patch || {}, b.profile ? String(b.profile) : undefined, b.revision), revision: overlay.revision }),
    'POST /api/xylem/overlay/layout': (b) => ({ layers: overlay.setLayers(b.layers, b.profile ? String(b.profile) : undefined, b.revision), revision: overlay.revision }),
    'POST /api/xylem/overlay/reset': (b) => ({ layers: overlay.reset(b.id ? String(b.id) : undefined, b.profile ? String(b.profile) : undefined, b.revision), revision: overlay.revision }),
    'POST /api/xylem/overlay/scene-layout': (b) => overlay.sceneLayout(b),
    'POST /api/xylem/overlay/layer-global': (b) => overlay.setLayerGlobal(b.id, b.hidden, b.revision),
    // 포커 (poker.js): Stan's view carries his hole cards, so it is only here (PIN-protected), never in xylemState or /api/v1
    'GET /api/poker/stan': () => ({ poker: pokerPanel() }),
    'POST /api/poker/start': async (b) => { await poker.startSession({ preset: b.preset ? String(b.preset) : undefined }); return { poker: pokerPanel() }; },
    'POST /api/poker/stop': async () => { await poker.stopSession(); return { poker: pokerPanel() }; },
    'POST /api/poker/act': (b) => { poker.stanAct(String(b.action || ''), b.actionNo === undefined ? undefined : Number(b.actionNo)); return { poker: pokerPanel() }; },
    'POST /api/poker/settings': async (b) => { const settings = poker.updateSettings(b.settings || {}); await poker.pageIdle(); return { settings, poker: pokerPanel() }; },
    'POST /api/poker/preset-save': (b) => { poker.store.savePreset(String(b.name || '')); return { poker: pokerPanel() }; },
    'POST /api/poker/preset-load': (b) => { poker.loadPreset(String(b.name || '')); return { poker: pokerPanel() }; },
    'POST /api/poker/preset-delete': (b) => { poker.store.deletePreset(String(b.name || '')); return { poker: pokerPanel() }; },
    'POST /api/poker/preset-default': (b) => { poker.store.setDefault(String(b.name || '')); return { poker: pokerPanel() }; },
    'POST /api/poker/public-url': (b) => { poker.setPublicUrl(String(b.url ?? '')); return { poker: pokerPanel() }; },
    // 레이븐즈 네스트 (ravensnest.js): Stan's panel (PIN-protected). Votes are advisory: nothing here writes to Raven's Nest.
    'GET /api/ravensnest/panel': () => ({ ravensnest: ravensnest.panelView() }),
    'POST /api/ravensnest/visibility': (b) => { ravensnest.setVisible(b.visible); return { ravensnest: ravensnest.panelView() }; },
    'POST /api/ravensnest/toasts-clear': () => { ravensnest.clearToasts(); return { ravensnest: ravensnest.panelView() }; },
    'POST /api/ravensnest/subtitle-clear': () => { ravensnest.clearSubtitle(); return { ravensnest: ravensnest.panelView() }; },
    'POST /api/ravensnest/clear': () => { ravensnest.clearBridge(); return { ravensnest: ravensnest.panelView() }; },
    'POST /api/ravensnest/settings': (b) => { ravensnest.updateSettings(b.settings || {}); return { ravensnest: ravensnest.panelView() }; },
    'POST /api/ravensnest/vote-open': (b) => { ravensnest.openVote(b.preset ? { preset: String(b.preset), sec: b.sec } : { question: b.question, options: b.options, sec: b.sec }); return { ravensnest: ravensnest.panelView() }; },
    'POST /api/ravensnest/vote-close': () => { ravensnest.closeVote(); return { ravensnest: ravensnest.panelView() }; },
    'POST /api/ravensnest/vote-extend': () => { ravensnest.extendVote(); return { ravensnest: ravensnest.panelView() }; },
    'POST /api/ravensnest/vote-cancel': () => { ravensnest.cancelVote(); return { ravensnest: ravensnest.panelView() }; },
    // 주루마블판 (jurumarble.js)
    'GET /api/jurumarble/panel': () => ({ jurumarble: jurumarble.panelView() }),
    'POST /api/jurumarble/start': (b) => ({ jurumarble: jurumarble.startGame(b || {}) }),
    'POST /api/jurumarble/roll': () => { jurumarble.rollDice(); return { jurumarble: jurumarble.panelView() }; },
    'POST /api/jurumarble/confirm': () => { jurumarble.confirmTile(); return { jurumarble: jurumarble.panelView() }; },
    'POST /api/jurumarble/undo': () => { jurumarble.undo(); return { jurumarble: jurumarble.panelView() }; },
    'POST /api/jurumarble/pause': () => { jurumarble.pause(); return { jurumarble: jurumarble.panelView() }; },
    'POST /api/jurumarble/resume': () => { jurumarble.resume(); return { jurumarble: jurumarble.panelView() }; },
    'POST /api/jurumarble/end': () => { jurumarble.endGame(); return { jurumarble: jurumarble.panelView() }; },
    'POST /api/jurumarble/veto': () => { jurumarble.vetoPenalty(); return { jurumarble: jurumarble.panelView() }; },
    'POST /api/jurumarble/use-pass': (b) => { jurumarble.usePass(b?.playerIdx); return { jurumarble: jurumarble.panelView() }; },
    'POST /api/jurumarble/vote-close': (b) => { jurumarble.closeVote(b?.choice === undefined ? null : Number(b.choice)); return { jurumarble: jurumarble.panelView() }; },
    'POST /api/jurumarble/penalty-remove': (b) => { jurumarble.removePenalty(String(b?.id || '')); return { jurumarble: jurumarble.panelView() }; },
    'POST /api/jurumarble/donation-pause': (b) => { jurumarble.setDonationPaused(!!b?.paused); return { jurumarble: jurumarble.panelView() }; },
    'POST /api/jurumarble/settings': (b) => { jurumarble.updateSettings(b?.settings || {}); return { jurumarble: jurumarble.panelView() }; },
    'GET /api/jurumarble/export': () => ({ pack: jurumarble.exportBoardJson() }),
    'POST /api/jurumarble/import': (b) => { jurumarble.importBoardJson(b?.data); return { jurumarble: jurumarble.panelView() }; },
    // VTS 던지기 (the VTS connection itself stays in the platform)
    'POST /api/vts/throw-settings': (b) => ({ settings: vtsThrow.setSettings(b.settings) }),
    'POST /api/vts/test-throw': (b) => {
      const n = Math.max(1, Math.min(10, Number(b.count) || 1));
      let r;
      for (let i = 0; i < n; i++) r = vtsThrow.request({ source: 'test', force: true, side: Number(b.side) || undefined });
      if (!r.ok) throw new Error(r.reason);
      return {};
    },
    'POST /api/vts/items': (b) => vtsThrow.addItem(b.name, b.data),
    'POST /api/vts/items-remove': (b) => vtsThrow.removeItem(b.file),
    'POST /api/vts/aim-start': () => vtsThrow.startAim(),
    'POST /api/vts/aim-stop': () => vtsThrow.stopAim(),
    // 화면 펫 (pets.js)
    'POST /api/pets/settings': (b) => ({ settings: pets.setSettings(b.settings) }),
    'POST /api/pets/clear': () => { pets.clear(); return {}; },
    'POST /api/pets/group': (b) => pets.groupAction(b.action),
    'POST /api/pets/test-chat': (b) => { pets.testChat(b); return {}; },
    'POST /api/pets/sprites': (b) => pets.addSprite(b.name, b.data),
    'POST /api/pets/sprites-remove': (b) => pets.removeSprite(b.file),
  };
  for (const [key, fn] of Object.entries(routes)) {
    const [method, p] = key.split(' ');
    ctx.route(method, p, fn);
  }

  // ---------- assistant commands: /api/v1/m/xylem/* (docs/contracts/xylem.md; token + logging by the platform) ----------
  // Only on-stream fun the streamer asked for; never settings, logs, donation-roulette test spins or a pack switch.
  const conflict = (fn) => { try { return fn(); } catch (e) { throw v1Error(409, 'conflict', e.message); } };
  ctx.route('GET', '/api/v1/m/xylem/state', () => ({
    draw: { phase: draw.phase, count: draw.status().count },
    wheels: roulette.s.wheels.map((w) => ({ id: w.id, title: w.title })),
    textBoxes: textBoxes.boxes.map((b) => ({ id: b.id, name: b.name, visible: b.visible })),
    vts: { ready: !!vts.ready },
    poker: poker.status(), // the public view only (what the stream shows); never a player's cards
    ravensnest: ravensnest.status(), // additive: the feed's health + the vote (counts only); no snapshot body, never chat text
  }));
  // Raven's Nest bridge → Allmind (docs/contracts/xylem.md): raw so the answers keep the contract's exact statuses (400/409/413/422)
  ctx.route('POST', '/api/v1/m/xylem/ravensnest/state', (req, res) => ravensnest.handleState(req, res), { raw: true });
  ctx.route('POST', '/api/v1/m/xylem/ravensnest/gm-line', (req, res) => ravensnest.handleGmLine(req, res), { raw: true });
  ctx.sse('/api/v1/m/xylem/ravensnest/events', (req, res) => ravensnest.events.attach(req, res));
  ctx.route('POST', '/api/v1/m/xylem/text', (b) => {
    if (typeof b.text !== 'string') throw v1Error(400, 'bad-request', 'text가 없어요');
    if (b.text.length > TEXT_MAX) throw v1Error(400, 'bad-request', `text는 ${TEXT_MAX}자까지예요`);
    const box = b.box === undefined || b.box === null ? textBoxes.boxes[0] : textBoxes.boxes.find((x) => x.id === String(b.box));
    if (!box) throw v1Error(400, 'bad-request', '그 텍스트 칸이 없어요');
    textBoxes.set(box.id, { text: b.text, visible: b.show !== false });
    return { box: box.id };
  });
  ctx.route('POST', '/api/v1/m/xylem/draw', (b) => {
    switch (b.action) {
      case 'open': conflict(() => draw.open(b.sec, { quiet: true })); break; // never a chat notice as the streamer
      case 'close': conflict(() => draw.close()); break;
      case 'draw': conflict(() => draw.draw({ quiet: true })); break;
      case 'end': conflict(() => draw.end()); break;
      case 'cancel': draw.reset(); break;
      default: throw v1Error(400, 'bad-request', 'action은 open, close, draw, end, cancel 중 하나예요');
    }
    return { phase: draw.phase };
  });
  ctx.route('POST', '/api/v1/m/xylem/wheel', (b) => {
    const id = String(b.id || '');
    if (!roulette.s.wheels.some((w) => w.id === id)) throw v1Error(400, 'bad-request', '그 무료 룰렛이 없어요');
    const rows = roulette.spinWheel(id, 1);
    return { results: rows.map((r) => r.result) };
  });
  ctx.route('POST', '/api/v1/m/xylem/vts-throw', () => {
    // the owner's on/off switch for throws applies to the assistant too (the panel's test button ignores it on purpose)
    if (!vtsThrow.s.enabled) throw v1Error(409, 'conflict', 'VTS 던지기가 꺼져 있어요 (Xylem → VTube Studio)');
    const r = vtsThrow.request({ source: 'assistant', force: true });
    if (!r.ok) throw v1Error(409, 'conflict', r.reason);
    return {};
  });

  ctx.log('ready');
}
