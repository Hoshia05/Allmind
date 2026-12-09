// 이미지 띄우기: the picture a Xylem panel pasted for the current Program scene. The server appends this rectangle to the live
// overlay stream by itself (it is never part of 배치), so there is nothing to edit here: the rectangle is the bounding box, the picture is
// scaled to fit inside it with its aspect ratio kept.
// A replacement loads in a fresh <img> first and takes over only once it is decoded; a load that was overtaken by a newer picture
// (or by unmount) is dropped, so a slow old file can never appear over a newer one.
import { createKit } from './layer-kit.js';

export function mount(root, api) {
  const kit = createKit(api);
  const style = document.createElement('style');
  style.textContent = 'img{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;object-position:center;display:block;user-select:none;pointer-events:none}';
  root.append(style);
  let current = null;    // the <img> on screen
  let currentSrc = null; // identity currently displayed
  let token = 0;         // the newest requested picture

  function clear() {
    token++;
    currentSrc = null;
    current?.remove();
    current = null;
  }

  function load(src) {
    if (src && src === currentSrc) return;
    // Clear the previous image immediately on identity/cut/removal before decoding the next one.
    clear();
    const mine = token;
    if (typeof src !== 'string' || !src.startsWith('/api/xylem/image-paste/asset/')) return;
    const img = new Image();
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.onload = () => {
      if (mine !== token || kit.dead) return;
      currentSrc = src;
      root.append(img);
      current = img;
    };
    img.onerror = () => {
      if (mine !== token || kit.dead) return;
      currentSrc = null;
      current?.remove();
      current = null;
    };
    img.src = src;
  }

  api.on?.('reconnect', clear);
  api.on?.('sse-error', clear);
  load(api.opts?.src);
  return {
    update(opts) { load(opts?.src); },
    unmount() { clear(); kit.unmount(); },
  };
}
