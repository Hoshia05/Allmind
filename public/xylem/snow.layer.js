// 눈 내리기: soft snow in three depth bands, each drawn from one pre-rendered sprite. Where it sits, how big it is, its stacking
// and per-scene visibility come from 배치 like any layer; amount and flake size are the global snow settings of 시즌 장식.
// It runs only while 장식 켜기 is on and the amount is above zero: otherwise there is no canvas and no frame request.
import { createKit } from './layer-kit.js';

// far = small, slow and faint; near = big, fast and bright. Radii are in canvas px at size 100 %.
const BANDS = [
  { share: 0.5, radius: [2, 3.2], speed: [28, 48], alpha: 0.5, sway: 10 },
  { share: 0.3, radius: [3.4, 4.8], speed: [52, 80], alpha: 0.75, sway: 16 },
  { share: 0.2, radius: [5, 7], speed: [90, 130], alpha: 1, sway: 24 },
];
const MAX_FLAKES = 300, PREVIEW_FLAKES = 60, FRAME_MS = 1000 / 30;

function makeSprite(radius, alpha) {
  const d = Math.max(2, Math.ceil(radius * 2));
  const c = document.createElement('canvas');
  c.width = c.height = d;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(d / 2, d / 2, 0, d / 2, d / 2, d / 2);
  grad.addColorStop(0, `rgba(255,255,255,${alpha})`);
  grad.addColorStop(0.4, `rgba(255,255,255,${alpha * 0.8})`);
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, d, d);
  return c;
}

export function mount(root, api) {
  const kit = createKit(api);
  const cap = api.preview ? PREVIEW_FLAKES : MAX_FLAKES;
  let canvas = null, g = null, raf = 0, last = -Infinity;
  let flakes = [], sprites = [];
  let cfg = { density: 0, size: 100 }, on = false, built = '';

  const rand = (lo, hi) => lo + Math.random() * (hi - lo);

  function build() {
    const k = cfg.size / 100;
    const { w, h } = api.size;
    sprites = BANDS.map((b) => makeSprite(b.radius[1] * k, b.alpha));
    const total = Math.min(cfg.density, cap);
    flakes = [];
    BANDS.forEach((b, band) => {
      const n = Math.round(total * b.share);
      for (let i = 0; i < n; i++) {
        flakes.push({ band, x: Math.random() * w, y: Math.random() * h, r: rand(...b.radius) * k, speed: rand(...b.speed),
          sway: b.sway * rand(0.6, 1.4), freq: rand(0.0006, 0.0014), phase: Math.random() * 6.28 });
      }
    });
    built = `${cfg.density}|${cfg.size}|${w}|${h}`;
  }

  function frame(now) {
    raf = 0;
    if (!g) return;
    raf = kit.requestAnimationFrame(frame);
    if (now - last < FRAME_MS - 2) return; // ~30 fps
    const dt = Number.isFinite(last) ? Math.min((now - last) / 1000, 0.1) : 0;
    last = now;
    const { w, h } = api.size;
    g.clearRect(0, 0, w, h);
    for (const f of flakes) {
      f.y += f.speed * dt;
      f.x += Math.sin(now * f.freq + f.phase) * f.sway * dt;
      if (f.y > h + f.r) { f.y = -f.r; f.x = Math.random() * w; }
      const x = ((f.x % w) + w) % w;
      g.drawImage(sprites[f.band], x - f.r, f.y - f.r, f.r * 2, f.r * 2);
    }
  }

  function size() {
    if (!canvas) return;
    const { w, h } = api.size;
    canvas.width = w;
    canvas.height = h;
    canvas.style.cssText = `position:absolute;left:0;top:0;width:${w}px;height:${h}px;pointer-events:none`;
  }

  function start() {
    if (canvas) return;
    canvas = document.createElement('canvas');
    size();
    root.append(canvas);
    g = canvas.getContext('2d');
    last = -Infinity;
    if (g) raf = kit.requestAnimationFrame(frame);
  }

  function stop() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    canvas?.remove();
    canvas = g = null;
    flakes = [];
    sprites = [];
    built = '';
  }

  function sync() {
    if (!on || cfg.density <= 0) { stop(); return; }
    start();
    if (built !== `${cfg.density}|${cfg.size}|${api.size.w}|${api.size.h}`) build();
  }

  const off = api.on('state', ({ enabled, snow }) => {
    on = enabled === true;
    cfg = { density: Math.max(0, Math.min(300, Math.round(Number(snow?.density) || 0))), size: Math.max(50, Math.min(300, Math.round(Number(snow?.size) || 100))) };
    sync();
  });
  return {
    resize() { size(); sync(); },
    unmount() { off(); stop(); kit.unmount(); },
  };
}
