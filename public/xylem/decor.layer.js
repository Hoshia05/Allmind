// Scene changes fade between set groups. Item edits update the current group in place.
import { createKit } from './layer-kit.js';

const CSS = [
  '.decor-set{position:absolute;inset:0;isolation:isolate;pointer-events:none}',
  '.decor-set.enter{animation:decor-in .3s both}',
  '.decor-set.leave{animation:decor-out .3s both}',
  '.decor-item,.decor-snow{position:absolute}',
  '.decor-snow{z-index:1000}',
  '.decor-item img{position:absolute;inset:0;width:100%;height:100%;display:block}',
  '.decor-item.blink img{animation:decor-blink var(--blink) steps(1) infinite}',
  '.decor-item.blink img:first-child{--first:1;--second:0}',
  '.decor-item.blink img:last-child{--first:0;--second:1}',
  '@keyframes decor-in{from{opacity:0}to{opacity:1}}',
  '@keyframes decor-out{from{opacity:1}to{opacity:0}}',
  '@keyframes decor-blink{0%,100%{opacity:var(--first)}50%{opacity:var(--second)}}',
].join('\n');

function position(el, { x, y, w, h }) {
  Object.assign(el.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' });
}

function renderItem(el, item) {
  position(el, item);
  Object.assign(el.style, {
    zIndex: String(item.z), opacity: String(item.opacity), transform: 'rotate(' + item.rot + 'deg) scaleX(' + (item.flip ? -1 : 1) + ')',
  });
  el.style.setProperty('--blink', (item.blinkMs * 2) + 'ms');
  const urls = [item.url, ...(item.frameUrls || [])];
  el.classList.toggle('blink', urls.length === 2);
  for (const [i, url] of urls.entries()) {
    let img = el.children[i];
    if (!img) {
      img = document.createElement('img');
      img.alt = '';
      el.append(img);
    }
    if (img.getAttribute('src') !== url) img.src = url;
  }
  while (el.children.length > urls.length) el.lastElementChild.remove();
}

function startSnow(el, api, { region, density }) {
  const kit = createKit(api);
  const canvas = document.createElement('canvas');
  canvas.className = 'decor-snow';
  const { w, h } = region;
  canvas.width = w;
  canvas.height = h;
  position(canvas, region);
  el.append(canvas);
  const g = canvas.getContext('2d');
  const random = Math.random;
  const flakes = Array.from({ length: Math.min(density, 150) }, () => ({
    x: random() * w, y: random() * h, speed: 20 + random() * 48, radius: 1 + random() * 2.5, phase: random() * 6.28,
  }));
  let last = -Infinity;
  if (g) kit.loop((now) => {
    if (now - last < 1000 / 30) return;
    const dt = Number.isFinite(last) ? Math.min((now - last) / 1000, 0.1) : 0;
    last = now;
    g.clearRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,.8)';
    g.beginPath();
    for (const f of flakes) {
      f.y += f.speed * dt;
      f.x += Math.sin(now / 900 + f.phase) * 18 * dt;
      if (f.y > h + f.radius) { f.y = -f.radius; f.x = random() * w; }
      const x = ((f.x % w) + w) % w;
      g.moveTo(x + f.radius, f.y);
      g.arc(x, f.y, f.radius, 0, Math.PI * 2);
    }
    g.fill();
  });
  return () => { kit.unmount(); canvas.remove(); };
}

function group(api, id) {
  const el = document.createElement('div');
  el.className = 'decor-set';
  const nodes = new Map();
  let snowKey = '', stop = null;
  const stopSnow = () => { stop?.(); stop = null; };
  return {
    id, el, stopSnow,
    update(set) {
      const keep = new Set();
      for (const item of set.items) {
        keep.add(item.id);
        let node = nodes.get(item.id);
        if (!node) {
          node = document.createElement('div');
          node.className = 'decor-item';
          nodes.set(item.id, node);
        }
        renderItem(node, item);
        // Keep equal-z items in set order without moving a node that is already there.
        if (node !== el.children[keep.size - 1]) el.insertBefore(node, el.children[keep.size - 1] || null);
      }
      for (const [id, node] of nodes) if (!keep.has(id)) { node.remove(); nodes.delete(id); }
      const snow = set.snow.on && set.snow.density > 0 ? set.snow : null;
      const key = snow ? JSON.stringify(snow) : '';
      if (key !== snowKey) {
        stopSnow();
        snowKey = key;
        if (snow) stop = startSnow(el, api, snow);
      }
    },
    remove() { stopSnow(); el.remove(); },
  };
}

export function mount(root, api) {
  const kit = createKit(api);
  let stage = null, style = null, current = null, outgoing = null;
  function clear() {
    outgoing?.remove();
    current?.remove();
    stage?.el.remove();
    style?.remove();
    current = outgoing = stage = style = null;
  }

  const off = api.on('state', ({ enabled, set }) => {
    if (!enabled || !set) { clear(); return; }
    if (!stage) {
      style = document.createElement('style');
      style.textContent = CSS;
      root.append(style);
      stage = kit.stage(root, 1920, 1080);
    }
    if (current?.id === set.id) { current.update(set); return; }
    outgoing?.remove();
    outgoing = current;
    outgoing?.stopSnow();
    current = group(api, set.id);
    current.update(set);
    stage.el.append(current.el);
    if (outgoing) {
      const old = outgoing;
      old.el.classList.remove('enter');
      old.el.classList.add('leave');
      old.el.addEventListener('animationend', (event) => {
        if (event.target !== old.el || event.animationName !== 'decor-out') return;
        old.remove();
        if (outgoing === old) outgoing = null;
      });
      current.el.classList.add('enter');
    }
  });
  return {
    resize() { stage?.resize(); },
    unmount() { off(); clear(); kit.unmount(); },
  };
}
