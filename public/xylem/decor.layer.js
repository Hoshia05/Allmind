// Scene changes fade between set groups. Item edits update the current group in place. Snow is its own layer (snow.layer.js).
import { createKit } from './layer-kit.js';

const CSS = [
  '.decor-set{position:absolute;inset:0;isolation:isolate;pointer-events:none}',
  '.decor-set.enter{animation:decor-in .3s both}',
  '.decor-set.leave{animation:decor-out .3s both}',
  '.decor-item{position:absolute}',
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

function group(id) {
  const el = document.createElement('div');
  el.className = 'decor-set';
  const nodes = new Map();
  return {
    id, el,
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
    },
    remove() { el.remove(); },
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
    current = group(set.id);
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
