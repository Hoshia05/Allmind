// Headless 1080p capture & frame-time measurement for Xylem Jurumarble overlay.
// Timing runs first with NO screenshots; 1080p captures for off/normal/fancy run in a separate pass.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { DEFAULT_BOARD, CHANCE_DECK } from '../../modules/xylem/jurumarble-boards.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, '.dev', 'jurumarble-captures'));
fs.mkdirSync(OUT, { recursive: true });

const MIME = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8' };

const PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#101826;overflow:hidden">
<div id="root" style="position:absolute;left:0;top:0;width:1920px;height:1080px"></div>
<script type="module">
  import { mount } from '/public/xylem/jurumarble.layer.js';
  const q = new URLSearchParams(location.search);
  const handlers = {};
  const api = { on: (ev, fn) => { (handlers[ev] ||= []).push(fn); }, size: { w: 1920, h: 1080 }, fit: 'contain', opts: { fx: q.get('fx') || 'normal' }, demo: false, preview: false, assetUrl: (r) => r };
  window.__inst = mount(document.getElementById('root'), api);
  window.__emit = (ev, d) => (handlers[ev] || []).forEach((f) => f(d));
  window.__frames = [];
  let last = performance.now();
  const loop = (t) => { window.__frames.push(t - last); last = t; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  window.__ready = true;
</script>`;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE); return; }
  const f = path.join(ROOT, path.normalize(u.pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

function makeState(fx, patch = {}) {
  return {
    v: 1,
    fx,
    phase: 'vote_penalty',
    mode: 'mixed',
    round: 2,
    turnIndex: 1,
    penaltyMultiplier: 1,
    board: DEFAULT_BOARD,
    players: [
      { id: 'p1', name: '호시아', color: '#ff6b6b', pos: 4, laps: 1, drinks: 3, shots: 1, missions: 2, passes: 1 },
      { id: 'p2', name: '루나', color: '#4fc3f7', pos: 15, laps: 0, drinks: 2, shots: 0, missions: 1, passes: 0 },
      { id: 'p3', name: '민수', color: '#5be37d', pos: 24, laps: 0, drinks: 1, shots: 0, missions: 3, passes: 0 },
    ],
    lastRoll: { d1: 4, d2: 4, sum: 8, double: true, seq: 1 },
    currentTile: DEFAULT_BOARD.tiles[15],
    currentCard: null,
    activeBanner: { text: '루나님 더블! 채팅 벌칙 투표 진행 중!', tone: 'accent', seq: 1 },
    vote: {
      kind: 'penalty',
      prompt: '루나님 벌칙 투표! !1~!3',
      endsAt: Date.now() + 18000,
      total: 12,
      counts: { 1: 7, 2: 3, 3: 2 },
      options: [
        { num: 1, id: 'pq1', label: '다음 턴까지 사투리!' },
        { num: 2, id: 'pq2', label: '애교 손하트 3초!' },
        { num: 3, id: 'pq3', label: 'TMI 하나 공개!' },
      ],
    },
    ...patch,
  };
}

async function findExecutable() {
  const local = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (fs.existsSync(local)) {
    const dirs = fs.readdirSync(local).filter((d) => d.startsWith('chromium-')).sort().reverse();
    for (const d of dirs) {
      const exe = path.join(local, d, 'chrome-win64', 'chrome.exe');
      if (fs.existsSync(exe)) return exe;
      const exe2 = path.join(local, d, 'chrome-win', 'chrome.exe');
      if (fs.existsSync(exe2)) return exe2;
    }
  }
  return undefined;
}

const executablePath = await findExecutable();
const results = [];

// Pass 1: pure timing (no screenshots)
for (const fx of ['off', 'normal', 'fancy']) {
  const browser = await chromium.launch({ executablePath });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}?fx=${fx}`);
  await page.waitForFunction(() => window.__ready);
  await page.waitForTimeout(200);
  await page.evaluate(() => { window.__frames.length = 0; });

  const steps = [
    [0, makeState(fx, { lastRoll: { d1: 6, d2: 6, sum: 12, double: true, seq: 2 }, players: makeState(fx).players.map((p, i) => (i === 0 ? { ...p, pos: 14 } : p)) })],
    [400, makeState(fx, { currentCard: { ...CHANCE_DECK[8], displayText: CHANCE_DECK[8].text, seq: 1 }, vote: null })],
    [1100, makeState(fx, { lastRoll: { d1: 3, d2: 3, sum: 6, double: true, seq: 3 }, players: makeState(fx).players.map((p, i) => (i === 1 ? { ...p, pos: 21 } : p)), penaltyMultiplier: 2 })],
  ];
  const t0 = Date.now();
  for (const [at, st] of steps) {
    const wait = t0 + at - Date.now();
    if (wait > 0) await page.waitForTimeout(wait);
    await page.evaluate((s) => window.__emit('state', s), st);
  }
  await page.waitForTimeout(1600);
  const frames = await page.evaluate(() => window.__frames.slice(2));
  await ctx.close();
  await browser.close();

  const sorted = [...frames].sort((a, b) => a - b);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  results.push({
    fx,
    frames: frames.length,
    median: +pct(0.5).toFixed(2),
    p95: +pct(0.95).toFixed(2),
    p99: +pct(0.99).toFixed(2),
    max: +sorted[sorted.length - 1].toFixed(2),
    errors,
  });
}

fs.writeFileSync(path.join(OUT, 'frame-times.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));

// Pass 2: 1080p screenshots for each 효과 level
for (const fx of ['off', 'normal', 'fancy']) {
  const browser = await chromium.launch({ executablePath });
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  await page.goto(`${base}?fx=${fx}`);
  await page.waitForFunction(() => window.__ready);
  await page.evaluate((s) => window.__emit('state', s), makeState(fx));
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(OUT, `jurumarble-${fx}.png`) });
  await ctx.close();
  await browser.close();
}

server.close();
