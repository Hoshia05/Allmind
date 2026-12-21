// Headless frame-time measurement of the poker overlay effects: a worst-case overlapping hand
// (all-in -> immediate runout -> showdown -> burst within ~1 s) at 1920x1080 in Chromium (no OBS, no visible window).
// Timing runs first with NO screenshots and NO video recording; keyframes and WebM are captured in a separate pass.
//   node tools/dev/measure-poker-fx.mjs [outDir]       (needs `npm install --no-save playwright` and a Chromium, see tools/dev/README.md)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, '.dev', 'poker-fx'));
fs.mkdirSync(OUT, { recursive: true });

const PAGE = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#16222b;overflow:hidden">
<div id="root" style="position:absolute;left:0;top:60px;width:1920px;height:960px"></div>
<script type="module">
  import { mount } from '/public/xylem/poker.layer.js';
  const q = new URLSearchParams(location.search);
  const handlers = {};
  const api = { on: (ev, fn) => { (handlers[ev] ||= []).push(fn); }, size: { w: 1920, h: 960 }, fit: 'contain', opts: { fx: q.get('fx') || 'fancy' }, demo: false, preview: false, assetUrl: (r) => r };
  window.__inst = mount(document.getElementById('root'), api);
  window.__emit = (ev, d) => (handlers[ev] || []).forEach((f) => f(d));
  window.__frames = [];
  window.__at = [];
  let last = performance.now();
  const loop = (t) => { window.__frames.push(t - last); window.__at.push(t); last = t; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  window.__ready = true;
</script>`;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE); return; }
  const f = path.join(ROOT, path.normalize(u.pathname));
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const FLOP = ['2c', '7d', '9h'];
const stateBase = {
  v: 1, phase: 'hand', hasHand: true, handNo: 1, hands: 10, actionNo: 0, felt: 'burgundy', sound: { on: false, volume: 0 }, showQr: true,
  link: 'https://poker.example.com/aNRwgy8yfYhe', fairness: null, betting: null, button: 'stan', street: 'preflop', board: [], pot: 30,
  rebuys: { team: 0, stan: 0 }, stacks: { team: 980, stan: 990 }, bets: { team: 20, stan: 10 }, toAct: 'team', holes: { team: null, stan: null },
  vote: null, last: { actor: 'stan', action: 'raise', amount: 10, label: '호시아: 레이즈 10' }, result: null, session: { over: false, reason: null, winner: null },
};
const vote = (left, counts) => ({ endsAt: Date.now() + left, counts, total: Object.values(counts).reduce((a, b) => a + b, 0), options: ['call', 'raise', 'fold'] });

// Worst-case overlap: all-in -> immediate flop/turn/river runout -> showdown -> burst within ~1 s.
const OVERLAP_SCRIPT = [
  [0, { handNo: 1, pot: 30, vote: vote(4000, { call: 3, raise: 1, fold: 0 }) }],
  [500, { handNo: 2, pot: 30, actionNo: 0, vote: vote(3500, { call: 5, raise: 2, fold: 1 }) }],
  [1000, { handNo: 2, pot: 1960, actionNo: 1, street: 'preflop', stacks: { team: 0, stan: 990 }, bets: { team: 900, stan: 0 }, toAct: 'stan', vote: null, last: { actor: 'team', action: 'allin', amount: 900, label: '채팅 팀: 올인 900' } }],
  [1250, { handNo: 2, pot: 1960, actionNo: 2, street: 'flop', board: FLOP, stacks: { team: 0, stan: 0 }, bets: { team: 0, stan: 0 }, toAct: null, last: { actor: 'stan', action: 'call', amount: 900, label: '호시아: 콜' } }],
  [1400, { handNo: 2, pot: 1960, actionNo: 3, street: 'turn', board: [...FLOP, 'Js'] }],
  [1550, { handNo: 2, pot: 1960, actionNo: 4, street: 'river', board: [...FLOP, 'Js', '3d'] }],
  [1700, {
    handNo: 2, pot: 1960, actionNo: 5, street: 'river', board: [...FLOP, 'Js', '3d'], stacks: { team: 1960, stan: 0 }, bets: { team: 0, stan: 0 }, toAct: null, vote: null,
    holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, last: { actor: 'stan', action: 'call', amount: 900, label: '호시아: 콜' },
    result: { reason: 'showdown', winners: ['team'], split: false, pot: 1960, reveal: true, desc: { team: '풀하우스', stan: '하이카드' }, winCards: ['As', 'Ah', '2c', '9h', 'Js'] },
  }],
];
const OVERLAP_END = 1700 + 4000;

// Separate capture script for clean visual keyframes (including flip-mid).
const CAPTURE_SCRIPT = [
  [0, { handNo: 1, pot: 30, vote: vote(9000, { call: 3, raise: 1, fold: 0 }) }, null],
  [700, { handNo: 2, pot: 30, actionNo: 0, vote: vote(8000, { call: 5, raise: 2, fold: 1 }) }, 'deal'],
  [1800, { handNo: 2, pot: 240, actionNo: 1, street: 'flop', board: FLOP, bets: { team: 0, stan: 0 }, vote: vote(9000, { call: 8, raise: 2, fold: 0 }), last: { actor: 'stan', action: 'call', amount: 0, label: '호시아: 콜' } }, 'flop'],
  [3000, { handNo: 2, pot: 400, actionNo: 2, street: 'turn', board: [...FLOP, 'Js'], vote: vote(9000, { call: 7, raise: 5, fold: 0 }), last: { actor: 'team', action: 'raise', amount: 80, label: '채팅 팀: 레이즈 80' } }, 'turn'],
  [4100, { handNo: 2, pot: 560, actionNo: 3, street: 'river', board: [...FLOP, 'Js', '3d'], vote: vote(9000, { call: 6, raise: 6, fold: 1 }), last: { actor: 'stan', action: 'call', amount: 0, label: '호시아: 콜' } }, 'river'],
  [5200, { handNo: 2, pot: 1960, actionNo: 4, street: 'river', board: [...FLOP, 'Js', '3d'], stacks: { team: 0, stan: 990 }, bets: { team: 900, stan: 0 }, toAct: 'stan', vote: null, last: { actor: 'team', action: 'allin', amount: 900, label: '채팅 팀: 올인 900' } }, 'allin'],
  [6800, {
    handNo: 2, pot: 1960, actionNo: 5, street: 'river', board: [...FLOP, 'Js', '3d'], stacks: { team: 1960, stan: 0 }, bets: { team: 0, stan: 0 }, toAct: null, vote: null,
    holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, last: { actor: 'stan', action: 'call', amount: 900, label: '호시아: 콜' },
    result: { reason: 'showdown', winners: ['team'], split: false, pot: 1960, reveal: true, desc: { team: '풀하우스', stan: '하이카드' }, winCards: ['As', 'Ah', '2c', '9h', 'Js'] },
  }, 'showdown'],
];
const SHOTS = { deal: 350, flop: 550, turn: 350, river: 350, allin: 300, showdown: 850 };
const EXTRA_SHOTS = [['flip-mid', 6800 + 280], ['flip-done', 6800 + 700], ['showdown-win', 6800 + 1650], ['showdown-chips', 6800 + 2150]];
const CAPTURE_END = 6800 + 3800;

let cur = { ...stateBase };
function buildState(patch) { cur = { ...cur, ...patch }; return JSON.parse(JSON.stringify(cur)); }

async function measureTiming(fx) {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${base}?fx=${fx}`);
  await page.waitForFunction(() => window.__ready);
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.__frames.length = 0; window.__at.length = 0; });
  cur = { ...stateBase };
  const t0 = Date.now();
  const sleepTo = (ms) => new Promise((r) => setTimeout(r, Math.max(0, t0 + ms - Date.now())));
  for (const [at, patch] of OVERLAP_SCRIPT) {
    await sleepTo(at);
    await page.evaluate((s) => window.__emit('state', { ...s, now: Date.now() }), buildState(patch));
  }
  await sleepTo(OVERLAP_END);
  const frames = await page.evaluate(() => window.__frames.slice(2));
  await ctx.close();
  await browser.close();
  const s = [...frames].sort((a, b) => a - b);
  const pct = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return {
    fx, mode: 'worst-case-overlap-no-screenshots', frames: frames.length,
    median: +pct(0.5).toFixed(2), p95: +pct(0.95).toFixed(2), p99: +pct(0.99).toFixed(2), max: +s[s.length - 1].toFixed(2),
    over16_8: frames.filter((f) => f > 16.8).length, over33_4: frames.filter((f) => f > 33.4).length, errors,
  };
}

async function captureVisuals(fx, { video = false } = {}) {
  const ctxOpts = { viewport: { width: 1920, height: 1080 } };
  if (video) ctxOpts.recordVideo = { dir: path.join(OUT, 'video'), size: { width: 960, height: 540 } };
  const browser = await chromium.launch();
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  await page.goto(`${base}?fx=${fx}`);
  await page.waitForFunction(() => window.__ready);
  cur = { ...stateBase };
  const t0 = Date.now();
  const sleepTo = (ms) => new Promise((r) => setTimeout(r, Math.max(0, t0 + ms - Date.now())));
  const frame = async (name) => { await page.screenshot({ path: path.join(OUT, `${fx}-${name}.png`) }); };
  for (const [at, patch, shot] of CAPTURE_SCRIPT) {
    await sleepTo(at);
    await page.evaluate((s) => window.__emit('state', { ...s, now: Date.now() }), buildState(patch));
    if (shot) {
      if (shot === 'showdown' && fx === 'fancy') {
        await sleepTo(at + 280);
        await frame('flip-mid');
        await sleepTo(at + 700);
        await frame('flip-done');
      }
      await sleepTo(at + SHOTS[shot]);
      await frame(shot);
    }
  }
  if (fx === 'fancy') {
    for (const [name, at] of EXTRA_SHOTS) {
      if (name === 'flip-mid' || name === 'flip-done') continue;
      await sleepTo(at);
      await frame(name);
    }
  }
  await sleepTo(CAPTURE_END);
  await ctx.close();
  await browser.close();
}

const results = [];
for (const fx of ['off', 'normal', 'fancy']) results.push(await measureTiming(fx));
fs.writeFileSync(path.join(OUT, 'frame-times.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));

if (!process.env.FX_TIMING_ONLY) {
  for (const fx of ['off', 'normal', 'fancy']) await captureVisuals(fx, { video: fx === 'fancy' });
  const vids = fs.existsSync(path.join(OUT, 'video')) ? fs.readdirSync(path.join(OUT, 'video')) : [];
  if (vids.length) {
    const v = vids.sort().pop();
    fs.renameSync(path.join(OUT, 'video', v), path.join(OUT, 'fancy-hand.webm'));
    fs.rmSync(path.join(OUT, 'video'), { recursive: true, force: true });
  }
}
server.close();
