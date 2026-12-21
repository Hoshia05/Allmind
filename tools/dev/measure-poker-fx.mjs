// Headless frame-time measurement of the poker overlay effects: a scripted mock hand (deal, flop, turn, river, all-in, showdown, win)
// at 1920x1080 in Chromium (no OBS, no visible window). Prints median / p95 / max frame time per effect level and saves keyframes.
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
  let last = performance.now();
  window.__at = [];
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
// [ms from start, state patch, keyframe name | null]
const SCRIPT = [
  [0, { handNo: 1, pot: 30, vote: vote(9000, { call: 3, raise: 1, fold: 0 }) }, null],
  [800, { handNo: 2, pot: 30, actionNo: 0, vote: vote(8000, { call: 5, raise: 2, fold: 1 }) }, null],
  [1200, { handNo: 2, pot: 30, actionNo: 0, vote: vote(7600, { call: 5, raise: 2, fold: 1 }) }, 'deal'],
  [2200, { handNo: 2, pot: 120, actionNo: 1, bets: { team: 90, stan: 90 }, vote: vote(9000, { call: 9, raise: 4, fold: 1 }), last: { actor: 'team', action: 'raise', amount: 90, label: '채팅 팀: 레이즈 90' } }, null],
  [3600, { handNo: 2, pot: 240, actionNo: 2, street: 'flop', board: FLOP, bets: { team: 0, stan: 0 }, vote: vote(9000, { call: 8, raise: 2, fold: 0 }), last: { actor: 'stan', action: 'call', amount: 0, label: '호시아: 콜' } }, 'flop'],
  [5200, { handNo: 2, pot: 400, actionNo: 3, street: 'turn', board: [...FLOP, 'Js'], vote: vote(9000, { call: 7, raise: 5, fold: 0 }), last: { actor: 'team', action: 'raise', amount: 80, label: '채팅 팀: 레이즈 80' } }, 'turn'],
  [6600, { handNo: 2, pot: 560, actionNo: 4, street: 'river', board: [...FLOP, 'Js', '3d'], vote: vote(9000, { call: 6, raise: 6, fold: 1 }), last: { actor: 'stan', action: 'call', amount: 0, label: '호시아: 콜' } }, 'river'],
  [8200, { handNo: 2, pot: 1960, actionNo: 5, street: 'river', board: [...FLOP, 'Js', '3d'], stacks: { team: 0, stan: 990 }, bets: { team: 900, stan: 0 }, toAct: 'stan', vote: null, last: { actor: 'team', action: 'allin', amount: 900, label: '채팅 팀: 올인 900' } }, 'allin'],
  [10400, {
    handNo: 2, pot: 1960, actionNo: 6, street: 'river', board: [...FLOP, 'Js', '3d'], stacks: { team: 1960, stan: 0 }, bets: { team: 0, stan: 0 }, toAct: null, vote: null,
    holes: { team: ['As', 'Ah'], stan: ['Kd', 'Qc'] }, last: { actor: 'stan', action: 'call', amount: 900, label: '호시아: 콜' },
    result: { reason: 'showdown', winners: ['team'], split: false, pot: 1960, reveal: true, desc: { team: '풀하우스', stan: '하이카드' }, winCards: ['As', 'Ah', '2c', '9h', 'Js'] },
  }, 'showdown'],
];
const SHOTS = { deal: 450, flop: 650, turn: 450, river: 450, allin: 350, showdown: 500 };
const EXTRA_SHOTS = [['showdown-win', 10400 + 1900], ['showdown-chips', 10400 + 2600]];
const END = 10400 + 6000;

async function run(fx, { video = false } = {}) {
  const ctxOpts = { viewport: { width: 1920, height: 1080 } };
  if (video) ctxOpts.recordVideo = { dir: path.join(OUT, 'video'), size: { width: 960, height: 540 } };
  const browser = await chromium.launch();
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${base}?fx=${fx}`);
  if (process.env.FX_EXTRA_CSS) await page.addStyleTag({ content: process.env.FX_EXTRA_CSS });
  await page.waitForFunction(() => window.__ready);
  const t0 = Date.now();
  const sleepTo = (ms) => new Promise((r) => setTimeout(r, Math.max(0, t0 + ms - Date.now())));
  const jobs = [];
  const frame = async (name) => { await page.screenshot({ path: path.join(OUT, `${fx}-${name}.png`) }); };
  await page.evaluate(() => { window.__frames.length = 0; });
  for (const [at, patch, shot] of SCRIPT) {
    await sleepTo(at);
    await page.evaluate((s) => window.__emit('state', { ...s, now: Date.now() }), buildState(patch));
    if (shot) jobs.push((async () => { await sleepTo(at + SHOTS[shot]); await frame(shot); })());
  }
  if (fx !== 'off') for (const [name, at] of EXTRA_SHOTS) jobs.push((async () => { await sleepTo(at); await frame(name); })());
  await sleepTo(END);
  await Promise.all(jobs);
  const frames = await page.evaluate(() => window.__frames.slice(2));
  if (process.env.FX_SLOW_AT) { const at = await page.evaluate(() => window.__at.slice(2)); const t1 = at[0]; const bins = {}; frames.forEach((f, i) => { if (f > 20) { const b = Math.floor((at[i] - t1) / 1000); bins[b] = (bins[b] || 0) + 1; } }); console.log(fx, 'slow frames per second of the script', JSON.stringify(bins)); }
  await ctx.close();
  await browser.close();
  const s = [...frames].sort((a, b) => a - b);
  const pct = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return { fx, frames: frames.length, median: +pct(0.5).toFixed(2), p95: +pct(0.95).toFixed(2), p99: +pct(0.99).toFixed(2), max: +s[s.length - 1].toFixed(2), over16_7: frames.filter((f) => f > 16.7).length, errors };
}
let cur = { ...stateBase };
function buildState(patch) { cur = { ...cur, ...patch }; return JSON.parse(JSON.stringify(cur)); }

const results = [];
for (const fx of ['off', 'normal', 'fancy']) {
  cur = { ...stateBase };
  results.push(await run(fx, { video: fx === 'fancy' }));
}
server.close();
fs.writeFileSync(path.join(OUT, 'frame-times.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
const vids = fs.existsSync(path.join(OUT, 'video')) ? fs.readdirSync(path.join(OUT, 'video')) : [];
if (vids.length) { const v = vids.sort().pop(); fs.renameSync(path.join(OUT, 'video', v), path.join(OUT, 'fancy-hand.webm')); fs.rmSync(path.join(OUT, 'video'), { recursive: true, force: true }); }
