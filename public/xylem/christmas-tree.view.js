// Shared Christmas tree SVG renderer & transient event controller for both overlay layer and panel rehearsal.
// Target design coordinates: 420×600. Zero background loops or intervals; only short CSS animations on events.
const SVG_NS = 'http://www.w3.org/2000/svg';

export const TREE_CSS = `
.tree-stage {
  position: relative;
  width: 420px;
  height: 600px;
  overflow: hidden;
  user-select: none;
  pointer-events: none;
  font-family: "Pretendard", "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", system-ui, sans-serif;
}
.tree-art {
  position: relative;
  width: 100%;
  height: 100%;
}
.tree-svg {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.tree-orn-body {
  transform-box: fill-box;
  transform-origin: center top;
  animation: tree-orn-pop 0.45s cubic-bezier(0.22, 1.25, 0.36, 1) both;
}
.tree-star-body {
  transform-box: fill-box;
  transform-origin: center;
}
.tree-star[hidden],
.tree-stage[hidden] {
  display: none;
}
.tree-star.is-lit .tree-star-body {
  animation: tree-star-pop 0.65s cubic-bezier(0.22, 1.3, 0.36, 1) both;
}
.tree-light {
  transform-box: fill-box;
  transform-origin: center;
  opacity: 0.72;
  transition: opacity 0.25s ease;
}
.tree-art.tree-twinkle .tree-light {
  animation: tree-twinkle-bulb 0.55s ease-in-out 4 alternate;
}
.tree-art.tree-twinkle .tree-light:nth-child(odd) {
  animation-delay: 0.14s;
}
.tree-art.tree-twinkle .tree-orn-body {
  animation: tree-orn-shimmer 0.7s ease-in-out 3 alternate;
}
.tree-art.tree-twinkle .tree-glow {
  animation: tree-glow-pulse 1.1s ease-in-out 2;
}
.tree-card {
  position: absolute;
  left: 18px;
  right: 18px;
  bottom: 14px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 14px;
  border-radius: 12px;
  background: rgba(24, 17, 15, 0.9);
  border: 1.5px solid rgba(246, 201, 69, 0.75);
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.45);
  color: #fff8eb;
  text-align: center;
  animation: tree-card-in 0.3s ease both;
}
.tree-card[hidden] {
  display: none;
}
.tree-arrival {
  bottom: auto;
  top: 14px;
  padding: 7px 12px;
  border-color: rgba(154, 219, 178, 0.8);
}
.tree-card-nick {
  font-size: 13px;
  font-weight: 800;
  color: #ffd86b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tree-card-text {
  font-size: 15px;
  font-weight: 700;
  line-height: 1.35;
  color: #fffdf7;
  word-break: keep-all;
  overflow-wrap: anywhere;
}
@keyframes tree-orn-pop {
  from { opacity: 0; transform: scale(0.35) translateY(-8px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}
@keyframes tree-star-pop {
  0% { opacity: 0; transform: scale(0.3) rotate(-25deg); }
  65% { opacity: 1; transform: scale(1.18) rotate(6deg); }
  100% { opacity: 1; transform: scale(1) rotate(0deg); }
}
@keyframes tree-twinkle-bulb {
  0% { opacity: 0.45; transform: scale(0.85); }
  100% { opacity: 1; transform: scale(1.35); }
}
@keyframes tree-orn-shimmer {
  0% { filter: brightness(1); }
  100% { filter: brightness(1.35) drop-shadow(0 0 4px rgba(255, 224, 120, 0.85)); }
}
@keyframes tree-glow-pulse {
  0%, 100% { opacity: 0.25; }
  50% { opacity: 0.85; }
}
@keyframes tree-card-in {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
}
`;

// 120 deterministic non-overlapping slots ordered from bottom tier upward.
function buildSlots() {
  const rows = [
    // Bottom tier (y: 472 -> 394): 44 slots
    { y: 472, halfW: 128, n: 12 },
    { y: 446, halfW: 114, n: 11 },
    { y: 420, halfW: 100, n: 11 },
    { y: 394, halfW: 86, n: 10 },
    // Lower-mid tier (y: 368 -> 304): 34 slots
    { y: 368, halfW: 100, n: 10 },
    { y: 344, halfW: 86, n: 9 },
    { y: 320, halfW: 72, n: 8 },
    { y: 296, halfW: 60, n: 7 },
    // Upper-mid tier (y: 270 -> 212): 26 slots
    { y: 270, halfW: 74, n: 8 },
    { y: 248, halfW: 62, n: 7 },
    { y: 226, halfW: 50, n: 6 },
    { y: 204, halfW: 38, n: 5 },
    // Top tier (y: 182 -> 130): 16 slots
    { y: 182, halfW: 42, n: 6 },
    { y: 162, halfW: 30, n: 5 },
    { y: 144, halfW: 20, n: 3 },
    { y: 128, halfW: 10, n: 2 },
  ];
  const slots = [];
  for (const r of rows) {
    for (let i = 0; i < r.n; i++) {
      const t = r.n === 1 ? 0.5 : i / (r.n - 1);
      const x = Math.round(210 + (t - 0.5) * 2 * r.halfW);
      const stagger = ((i + slots.length) % 2 === 0 ? -1 : 1) * 3;
      slots.push({ x, y: r.y + stagger });
    }
  }
  return slots;
}

export const TREE_SLOTS = buildSlots(); // length === 120

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

const BAUBLE_COLORS = ['#d9413b', '#e5a93c', '#3c9d74', '#d86c70', '#5a8fd8'];

function renderOrnamentShape(icon, slot) {
  const g = svgEl('g');
  const accent = BAUBLE_COLORS[slot % BAUBLE_COLORS.length];
  // Small hanger loop
  g.append(svgEl('path', { d: 'M0,-13 L0,-9', stroke: '#e8c468', 'stroke-width': 1.6, 'stroke-linecap': 'round' }));

  if (icon === '종') {
    g.append(svgEl('path', { d: 'M-7,4 C-7,-4 -4,-9 0,-9 C4,-9 7,-4 7,4 L9,7 L-9,7 Z', fill: '#f2c14e', stroke: '#8f6214', 'stroke-width': 1.2 }));
    g.append(svgEl('circle', { cx: 0, cy: 8.5, r: 2.2, fill: '#b87d1a' }));
    g.append(svgEl('path', { d: 'M-3,-5 C-2,-7 0,-7 1,-6', stroke: '#fff4c2', 'stroke-width': 1.3, fill: 'none', 'stroke-linecap': 'round' }));
  } else if (icon === '선물') {
    g.append(svgEl('rect', { x: -8, y: -6, width: 16, height: 14, rx: 2, fill: '#d94b43', stroke: '#7d201c', 'stroke-width': 1.2 }));
    g.append(svgEl('rect', { x: -2, y: -6, width: 4, height: 14, fill: '#f6cf5b' }));
    g.append(svgEl('rect', { x: -8, y: -1, width: 16, height: 3.5, fill: '#f6cf5b' }));
    g.append(svgEl('path', { d: 'M0,-6 C-4,-10 -7,-7 -3,-5 M0,-6 C4,-10 7,-7 3,-5', fill: 'none', stroke: '#f6cf5b', 'stroke-width': 1.6, 'stroke-linecap': 'round' }));
  } else if (icon === '눈송이') {
    for (let a = 0; a < 3; a++) {
      const line = svgEl('line', { x1: 0, y1: -8.5, x2: 0, y2: 8.5, stroke: '#e6f6ff', 'stroke-width': 1.8, 'stroke-linecap': 'round', transform: `rotate(${a * 60})` });
      g.append(line);
    }
    g.append(svgEl('circle', { cx: 0, cy: 0, r: 2.2, fill: '#ffffff' }));
  } else if (icon === '사탕') {
    g.append(svgEl('path', { d: 'M3,8 L3,-3 C3,-7 -3,-7 -3,-3', fill: 'none', stroke: '#fff9f2', 'stroke-width': 4.4, 'stroke-linecap': 'round' }));
    g.append(svgEl('path', { d: 'M3,8 L3,-3 C3,-7 -3,-7 -3,-3', fill: 'none', stroke: '#d93d3d', 'stroke-width': 4.4, 'stroke-dasharray': '3 3', 'stroke-linecap': 'butt' }));
  } else if (icon === '리본') {
    g.append(svgEl('path', { d: 'M0,0 C-5,-6 -10,-4 -9,1 C-8,5 -3,3 0,0 Z', fill: '#e04848', stroke: '#871d1d', 'stroke-width': 1 }));
    g.append(svgEl('path', { d: 'M0,0 C5,-6 10,-4 9,1 C8,5 3,3 0,0 Z', fill: '#e04848', stroke: '#871d1d', 'stroke-width': 1 }));
    g.append(svgEl('path', { d: 'M-1,1 L-5,9 M1,1 L5,9', stroke: '#d13636', 'stroke-width': 2.2, 'stroke-linecap': 'round' }));
    g.append(svgEl('circle', { cx: 0, cy: 0, r: 2.3, fill: '#f6cf5b' }));
  } else {
    // '공' (bauble) and fallback
    g.append(svgEl('rect', { x: -2.5, y: -9.5, width: 5, height: 3, rx: 1, fill: '#e5bc53' }));
    g.append(svgEl('circle', { cx: 0, cy: 0, r: 8, fill: accent, stroke: 'rgba(0,0,0,0.28)', 'stroke-width': 1 }));
    g.append(svgEl('circle', { cx: -2.6, cy: -2.6, r: 2.1, fill: 'rgba(255,255,255,0.55)' }));
  }
  return g;
}

function createTreeSvg() {
  const svg = svgEl('svg', { class: 'tree-svg', viewBox: '0 0 420 600', 'aria-hidden': 'true' });

  const defs = svgEl('defs');
  const glowGrad = svgEl('radialGradient', { id: 'treeGlowGrad', cx: '50%', cy: '45%', r: '50%' });
  glowGrad.append(
    svgEl('stop', { offset: '0%', 'stop-color': '#ffe58a', 'stop-opacity': '0.55' }),
    svgEl('stop', { offset: '100%', 'stop-color': '#ffe58a', 'stop-opacity': '0' }),
  );
  defs.append(glowGrad);
  svg.append(defs);

  // Subtle ambient warm glow (pulses during twinkle)
  svg.append(svgEl('ellipse', { class: 'tree-glow', cx: 210, cy: 310, rx: 155, ry: 210, fill: 'url(#treeGlowGrad)', opacity: '0.25' }));

  // Snow / base shadow
  svg.append(svgEl('ellipse', { cx: 210, cy: 556, rx: 126, ry: 22, fill: 'rgba(245, 248, 255, 0.22)' }));
  svg.append(svgEl('ellipse', { cx: 210, cy: 554, rx: 92, ry: 14, fill: 'rgba(20, 14, 10, 0.35)' }));

  // Trunk
  svg.append(svgEl('rect', { x: 186, y: 486, width: 48, height: 68, rx: 6, fill: '#6b4226', stroke: '#462916', 'stroke-width': 2 }));
  svg.append(svgEl('rect', { x: 194, y: 492, width: 10, height: 56, rx: 3, fill: '#825433', opacity: '0.55' }));

  // Four layered pine tiers (bottom to top)
  const tiers = [
    { d: 'M210,332 C258,384 316,442 354,488 C300,505 120,505 66,488 C104,442 162,384 210,332 Z', fill: '#194d34', stroke: '#103624' },
    { d: 'M210,248 C252,294 298,348 330,388 C282,404 138,404 90,388 C122,348 168,294 210,248 Z', fill: '#1e5c3e', stroke: '#133e29' },
    { d: 'M210,174 C244,212 280,256 306,290 C266,304 154,304 114,290 C140,256 176,212 210,174 Z', fill: '#236b48', stroke: '#164930' },
    { d: 'M210,104 C236,136 262,172 282,202 C248,214 172,214 138,202 C158,172 184,136 210,104 Z', fill: '#2a7d55', stroke: '#1a5639' },
  ];
  for (const t of tiers) {
    svg.append(svgEl('path', { d: t.d, fill: t.fill, stroke: t.stroke, 'stroke-width': 2.2, 'stroke-linejoin': 'round' }));
  }

  // Warm golden garlands
  const garlands = [
    'M108,452 Q210,486 312,452',
    'M128,358 Q210,388 292,358',
    'M146,266 Q210,290 274,266',
    'M168,184 Q210,202 252,184',
  ];
  for (const d of garlands) {
    svg.append(svgEl('path', { d, fill: 'none', stroke: '#f3c85c', 'stroke-width': 2.2, 'stroke-dasharray': '5 6', opacity: '0.65', 'stroke-linecap': 'round' }));
  }

  // Static fairy light bulbs (animate on .tree-twinkle)
  const lightsGroup = svgEl('g', { class: 'tree-lights' });
  const lightCoords = [
    [124, 458], [168, 470], [210, 474], [254, 470], [296, 458],
    [140, 364], [184, 376], [236, 376], [280, 364],
    [156, 272], [192, 280], [228, 280], [264, 272],
    [176, 188], [210, 194], [244, 188],
  ];
  const lightColors = ['#ffe17d', '#ff9b71', '#fff2b2', '#8de4af'];
  lightCoords.forEach(([cx, cy], idx) => {
    lightsGroup.append(svgEl('circle', { class: 'tree-light', cx, cy, r: 3.6, fill: lightColors[idx % lightColors.length] }));
  });
  svg.append(lightsGroup);

  // Ornament layer group
  const ornamentsGroup = svgEl('g', { class: 'tree-ornaments' });
  svg.append(ornamentsGroup);

  // Star topper (hidden until star is lit)
  const starGroup = svgEl('g', { class: 'tree-star', transform: 'translate(210, 94)' });
  starGroup.setAttribute('hidden', '');
  const starBody = svgEl('g', { class: 'tree-star-body' });
  starGroup.append(starBody);
  starBody.append(
    svgEl('circle', { cx: 0, cy: 0, r: 26, fill: 'rgba(255, 224, 102, 0.28)' }),
    svgEl('polygon', {
      points: '0,-20 5.6,-6.8 19.6,-6.2 8.6,2.8 12.2,16.5 0,8.6 -12.2,16.5 -8.6,2.8 -19.6,-6.2 -5.6,-6.8',
      fill: '#ffd447',
      stroke: '#b87d14',
      'stroke-width': 1.8,
      'stroke-linejoin': 'round',
    }),
    svgEl('circle', { cx: 0, cy: -2, r: 4.5, fill: '#fff8d6', opacity: '0.85' }),
  );
  svg.append(starGroup);

  return { svg, ornamentsGroup, starGroup };
}

export function createTreeView(container, { timers = window } = {}) {
  const stage = document.createElement('div');
  stage.className = 'tree-stage';
  const art = document.createElement('div');
  art.className = 'tree-art';
  const { svg, ornamentsGroup, starGroup } = createTreeSvg();
  art.append(svg);

  const arrivalCard = document.createElement('div');
  arrivalCard.className = 'tree-card tree-arrival';
  arrivalCard.hidden = true;
  const arrivalNick = document.createElement('div');
  arrivalNick.className = 'tree-card-nick';
  arrivalCard.append(arrivalNick);

  const captionCard = document.createElement('div');
  captionCard.className = 'tree-card tree-caption';
  captionCard.hidden = true;
  const captionNick = document.createElement('div');
  captionNick.className = 'tree-card-nick';
  const captionText = document.createElement('div');
  captionText.className = 'tree-card-text';
  captionCard.append(captionNick, captionText);

  stage.append(art, arrivalCard, captionCard);
  container.append(stage);

  const ornamentNodes = new Map();
  let currentIds = new Set();
  let activeArrivalId = null;
  let activeCaptionId = null;
  let starLit = false;
  let arrivalTimer = 0;
  let captionTimer = 0;
  let twinkleTimer = 0;

  const clearTimer = (id) => { if (id) (timers.clearTimeout ? timers.clearTimeout(id) : window.clearTimeout(id)); return 0; };

  function hideArrival() {
    arrivalTimer = clearTimer(arrivalTimer);
    activeArrivalId = null;
    arrivalCard.hidden = true;
    arrivalNick.textContent = '';
  }

  function hideCaption() {
    captionTimer = clearTimer(captionTimer);
    activeCaptionId = null;
    captionCard.hidden = true;
    captionNick.textContent = '';
    captionText.textContent = '';
  }

  function setStar(lit) {
    const next = !!lit;
    if (next === starLit) return;
    starLit = next;
    if (next) {
      starGroup.removeAttribute('hidden');
      starGroup.classList.remove('is-lit');
    } else {
      starGroup.setAttribute('hidden', '');
      starGroup.classList.remove('is-lit');
    }
  }

  function setState({ visible = true, star = false, ornaments = [] } = {}) {
    stage.hidden = !visible;
    if (!visible) {
      hideArrival();
      hideCaption();
      twinkleTimer = clearTimer(twinkleTimer);
      art.classList.remove('tree-twinkle');
      return;
    }

    setStar(star);
    const list = Array.isArray(ornaments) ? ornaments : [];
    const keep = new Set();
    for (const o of list) {
      if (!o || o.id == null) continue;
      const id = String(o.id);
      keep.add(id);
      const slotIdx = Math.max(0, Math.min(TREE_SLOTS.length - 1, Number(o.slot) || 0));
      const pos = TREE_SLOTS[slotIdx];
      let node = ornamentNodes.get(id);
      const sig = `${slotIdx}:${o.icon || ''}`;
      if (!node || node.dataset.sig !== sig) {
        if (node) node.remove();
        node = svgEl('g', { class: 'tree-ornament', 'data-id': id, transform: `translate(${pos.x}, ${pos.y})` });
        node.dataset.sig = sig;
        const body = renderOrnamentShape(o.icon, slotIdx);
        body.setAttribute('class', 'tree-orn-body');
        node.append(body);
        ornamentNodes.set(id, node);
        ornamentsGroup.append(node);
      }
    }
    for (const [id, node] of ornamentNodes) {
      if (!keep.has(id)) {
        node.remove();
        ornamentNodes.delete(id);
      }
    }
    currentIds = keep;

    if (activeArrivalId && !currentIds.has(activeArrivalId)) hideArrival();
    if (activeCaptionId && !currentIds.has(activeCaptionId)) hideCaption();
  }

  function showArrival({ id, nick } = {}) {
    if (stage.hidden) return;
    arrivalTimer = clearTimer(arrivalTimer);
    activeArrivalId = id != null ? String(id) : null;
    arrivalNick.textContent = `${nick || '시청자'} 님이 트리를 꾸몄어요`;
    arrivalCard.hidden = false;
    arrivalTimer = timers.setTimeout(hideArrival, 3600);
  }

  function showCaption({ id, nick, text } = {}) {
    if (stage.hidden) return;
    captionTimer = clearTimer(captionTimer);
    activeCaptionId = id != null ? String(id) : null;
    captionNick.textContent = nick ? String(nick) : '';
    captionText.textContent = text ? String(text) : '';
    captionCard.hidden = false;
    captionTimer = timers.setTimeout(hideCaption, 5200);
  }

  function triggerStar() {
    if (stage.hidden) return;
    starGroup.classList.remove('is-lit');
    void starGroup.getBoundingClientRect();
    starLit = true;
    starGroup.removeAttribute('hidden');
    starGroup.classList.add('is-lit');
  }

  function triggerTwinkle() {
    if (stage.hidden) return;
    twinkleTimer = clearTimer(twinkleTimer);
    art.classList.remove('tree-twinkle');
    void art.offsetWidth;
    art.classList.add('tree-twinkle');
    twinkleTimer = timers.setTimeout(() => {
      twinkleTimer = 0;
      art.classList.remove('tree-twinkle');
    }, 2300);
  }

  function destroy() {
    hideArrival();
    hideCaption();
    twinkleTimer = clearTimer(twinkleTimer);
    ornamentNodes.clear();
    stage.remove();
  }

  return { stage, setState, showArrival, showCaption, triggerStar, triggerTwinkle, destroy };
}
