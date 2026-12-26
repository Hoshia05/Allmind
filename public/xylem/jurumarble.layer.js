// Xylem Jurumarble (주루마블판) — 1920x1080 OBS overlay layer.
// Pure CSS/DOM + transform-only particle dots (no external assets/fonts). Idle layers stop rAF completely.
import { createKit } from './layer-kit.js';

const W = 1920, H = 1080;
const BOARD_X = 40, BOARD_Y = 36, BOARD_W = 1420, BOARD_H = 1008;
const TILE_W = BOARD_W / 8; // 177.5
const TILE_H = BOARD_H / 8; // 126

const TYPE_META = {
  start:   { name: '출발', accent: '#f6c453', bg: 'rgba(68, 52, 18, 0.94)' },
  rest:    { name: '휴게소', accent: '#7ec8e3', bg: 'rgba(20, 46, 60, 0.94)' },
  chance:  { name: '찬스', accent: '#c084fc', bg: 'rgba(46, 24, 68, 0.94)' },
  oneshot: { name: '원샷', accent: '#fb7185', bg: 'rgba(68, 20, 32, 0.94)' },
  drink:   { name: '마시기', accent: '#38bdf8', bg: 'rgba(18, 42, 62, 0.92)' },
  pick:    { name: '지목', accent: '#fbbf24', bg: 'rgba(60, 42, 16, 0.92)' },
  mission: { name: '미션', accent: '#4ade80', bg: 'rgba(18, 50, 34, 0.92)' },
  penalty: { name: '벌칙', accent: '#f87171', bg: 'rgba(62, 22, 26, 0.92)' },
  blank:   { name: '휴식', accent: '#94a3b8', bg: 'rgba(30, 36, 46, 0.90)' },
};

const DICE_PIPS = {
  1: [[50, 50]],
  2: [[28, 28], [72, 72]],
  3: [[28, 28], [50, 50], [72, 72]],
  4: [[28, 28], [72, 28], [28, 72], [72, 72]],
  5: [[28, 28], [72, 28], [50, 50], [28, 72], [72, 72]],
  6: [[28, 24], [72, 24], [28, 50], [72, 50], [28, 76], [72, 76]],
};

function tileCoord(idx) {
  if (idx <= 7) return { col: idx, row: 0 };
  if (idx <= 14) return { col: 7, row: idx - 7 };
  if (idx <= 21) return { col: 21 - idx, row: 7 };
  return { col: 0, row: 28 - idx };
}

function tileCenter(idx) {
  const { col, row } = tileCoord(idx);
  return { x: BOARD_X + (col + 0.5) * TILE_W, y: BOARD_Y + (row + 0.5) * TILE_H };
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderDie(val, rolling) {
  const pips = DICE_PIPS[val] || DICE_PIPS[1];
  const dots = pips.map(([x, y]) => `<span class="jm-pip" style="left:${x}%;top:${y}%"></span>`).join('');
  return `<div class="jm-die${rolling ? ' rolling' : ''}">${dots}</div>`;
}

const CSS = `
  .jm-root {
    position: relative; width: ${W}px; height: ${H}px; overflow: hidden;
    font-family: 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', -apple-system, sans-serif;
    color: #f8fafc; user-select: none; word-break: keep-all;
  }
  .jm-root.fx-off * { transition: none !important; animation: none !important; }
  .jm-board-frame {
    position: absolute; left: ${BOARD_X}px; top: ${BOARD_Y}px; width: ${BOARD_W}px; height: ${BOARD_H}px;
    border-radius: 22px; background: rgba(11, 16, 26, 0.78);
    border: 2px solid rgba(255, 255, 255, 0.16); box-shadow: 0 24px 60px rgba(0,0,0,0.65);
  }
  .jm-tile {
    position: absolute; width: ${TILE_W - 8}px; height: ${TILE_H - 8}px;
    border-radius: 14px; border: 2px solid rgba(255,255,255,0.16);
    display: flex; flex-direction: column; justify-content: space-between; align-items: center;
    padding: 8px 8px 10px; box-sizing: border-box; text-align: center;
    box-shadow: 0 6px 14px rgba(0,0,0,0.4);
  }
  .jm-tile.active {
    border-color: #fde047; box-shadow: 0 0 0 2px #fde047, 0 0 22px rgba(253, 224, 71, 0.55);
  }
  .jm-tile-head {
    width: 100%; display: flex; justify-content: space-between; align-items: center;
    font-size: 13px; font-weight: 800; opacity: 0.92;
  }
  .jm-tile-badge {
    padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 900; color: #0b101a;
  }
  .jm-tile-label {
    font-size: 22px; font-weight: 900; line-height: 1.15; letter-spacing: -0.4px; color: #fff;
    text-shadow: 0 2px 6px rgba(0,0,0,0.65);
  }
  .jm-tile-corner {
    font-size: 24px;
  }
  .jm-center {
    position: absolute;
    left: ${TILE_W + 12}px; top: ${TILE_H + 12}px;
    width: ${TILE_W * 6 - 24}px; height: ${TILE_H * 6 - 24}px;
    border-radius: 24px;
    background: radial-gradient(circle at 50% 35%, rgba(30, 41, 59, 0.88) 0%, rgba(15, 23, 42, 0.94) 100%);
    border: 1.5px solid rgba(255, 255, 255, 0.14);
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    padding: 28px 34px; box-sizing: border-box; gap: 20px; text-align: center;
    overflow: hidden;
  }
  .jm-banner {
    padding: 10px 24px; border-radius: 999px; font-size: 22px; font-weight: 900;
    background: rgba(56, 189, 248, 0.2); border: 1.5px solid rgba(56, 189, 248, 0.65);
    color: #e0f2fe; max-width: 96%;
  }
  .jm-banner.danger { background: rgba(244, 63, 94, 0.24); border-color: #fb7185; color: #ffe4e6; }
  .jm-banner.accent { background: rgba(251, 191, 36, 0.24); border-color: #fbbf24; color: #fef3c7; }
  .jm-banner.good { background: rgba(74, 222, 128, 0.22); border-color: #4ade80; color: #dcfce7; }
  .jm-banner.warn { background: rgba(126, 200, 227, 0.22); border-color: #7ec8e3; color: #e0f2fe; }
  .jm-dice-row { display: flex; gap: 26px; align-items: center; justify-content: center; }
  .jm-die {
    position: relative; width: 96px; height: 96px; border-radius: 20px;
    background: linear-gradient(155deg, #ffffff 0%, #e2e8f0 100%);
    border: 3px solid #cbd5e1; box-shadow: 0 12px 24px rgba(0,0,0,0.45), inset 0 2px 4px #fff;
  }
  .jm-die.rolling { transform: rotate(8deg) scale(1.06); }
  .jm-pip {
    position: absolute; width: 18px; height: 18px; border-radius: 50%;
    background: #0f172a; transform: translate(-50%, -50%);
  }
  .jm-card {
    width: 88%; max-width: 780px; border-radius: 20px; padding: 22px 28px;
    background: rgba(15, 23, 42, 0.96); border: 2px solid rgba(255,255,255,0.22);
    box-shadow: 0 16px 36px rgba(0,0,0,0.5);
  }
  .jm-card.chance-flip { animation: jmFlip 0.45s ease-out; }
  @keyframes jmFlip {
    0% { transform: perspective(900px) rotateY(75deg) scale(0.92); opacity: 0.4; }
    100% { transform: perspective(900px) rotateY(0deg) scale(1); opacity: 1; }
  }
  .jm-card-kicker { font-size: 16px; font-weight: 900; letter-spacing: 0.4px; margin-bottom: 8px; }
  .jm-card-title { font-size: 32px; font-weight: 900; margin-bottom: 8px; color: #fff; }
  .jm-card-text { font-size: 24px; font-weight: 700; line-height: 1.4; color: #e2e8f0; }
  .jm-vote { width: 90%; max-width: 780px; display: flex; flex-direction: column; gap: 10px; }
  .jm-vote-head { display: flex; justify-content: space-between; align-items: center; font-size: 20px; font-weight: 900; color: #fde047; }
  .jm-vote-row {
    position: relative; border-radius: 12px; padding: 10px 16px;
    background: rgba(30, 41, 59, 0.92); border: 1.5px solid rgba(255,255,255,0.16);
    display: flex; justify-content: space-between; align-items: center; overflow: hidden;
    font-size: 20px; font-weight: 800;
  }
  .jm-vote-bar {
    position: absolute; left: 0; top: 0; bottom: 0; background: rgba(253, 224, 71, 0.25);
    transition: width 0.2s ease-out; pointer-events: none;
  }
  .jm-vote-row > span { position: relative; z-index: 1; }
  .jm-tokens-layer { position: absolute; inset: 0; pointer-events: none; }
  .jm-token {
    position: absolute; transform: translate(-50%, -50%);
    display: flex; flex-direction: column; align-items: center; gap: 2px;
    will-change: transform;
  }
  .jm-token-dot {
    width: 34px; height: 34px; border-radius: 50%; border: 3px solid #fff;
    box-shadow: 0 4px 12px rgba(0,0,0,0.65);
    display: flex; align-items: center; justify-content: center;
    font-size: 15px; font-weight: 900; color: #0b101a;
  }
  .jm-token-name {
    padding: 1px 7px; border-radius: 999px; font-size: 12px; font-weight: 900;
    background: rgba(11, 16, 26, 0.9); color: #fff; white-space: nowrap;
  }
  .jm-side {
    position: absolute; left: ${BOARD_X + BOARD_W + 24}px; top: ${BOARD_Y}px;
    width: ${W - (BOARD_X + BOARD_W + 24) - 32}px; height: ${BOARD_H}px;
    border-radius: 22px; background: rgba(11, 16, 26, 0.86);
    border: 2px solid rgba(255,255,255,0.16); padding: 20px; box-sizing: border-box;
    display: flex; flex-direction: column; gap: 12px;
  }
  .jm-side-title { font-size: 26px; font-weight: 900; color: #fde047; display: flex; justify-content: space-between; align-items: center; }
  .jm-pill { font-size: 14px; font-weight: 900; padding: 4px 10px; border-radius: 999px; background: rgba(255,255,255,0.14); color: #f8fafc; }
  .jm-player {
    border-radius: 16px; padding: 14px 14px; background: rgba(30, 41, 59, 0.82);
    border: 2px solid rgba(255,255,255,0.1); display: flex; flex-direction: column; gap: 8px;
  }
  .jm-player.turn { border-color: #fde047; background: rgba(52, 46, 20, 0.92); box-shadow: 0 0 18px rgba(253, 224, 71, 0.3); }
  .jm-p-top { display: flex; align-items: center; gap: 10px; font-size: 22px; font-weight: 900; }
  .jm-p-dot { width: 20px; height: 20px; border-radius: 50%; border: 2px solid #fff; flex-shrink: 0; }
  .jm-p-stats { display: flex; gap: 10px; flex-wrap: wrap; font-size: 15px; font-weight: 800; color: #cbd5e1; }
  .jm-p-stats b { color: #fff; }
  .jm-summary {
    position: absolute; inset: 0; background: rgba(9, 13, 22, 0.88);
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px;
    border-radius: 22px; z-index: 20;
  }
  .jm-summary h2 { font-size: 40px; font-weight: 900; color: #fde047; margin: 0; }
  .jm-sum-list { display: flex; flex-direction: column; gap: 10px; width: 72%; }
  .jm-sum-row {
    display: flex; justify-content: space-between; align-items: center;
    padding: 14px 20px; border-radius: 14px; background: rgba(30, 41, 59, 0.92);
    border: 1.5px solid rgba(255,255,255,0.18); font-size: 22px; font-weight: 800;
  }
  .jm-particle {
    position: absolute; width: 12px; height: 12px; border-radius: 50%;
    pointer-events: none; will-change: transform, opacity;
  }
  .jm-idle { font-size: 30px; font-weight: 900; color: #94a3b8; }
`;

export function mount(root, api) {
  const kit = createKit(api);
  const stage = kit.stage(root, W, H);
  const style = document.createElement('style');
  style.textContent = CSS;
  stage.el.append(style);

  const app = document.createElement('div');
  app.className = 'jm-root';
  stage.el.append(app);

  const boardEl = document.createElement('div');
  boardEl.className = 'jm-board-frame';
  const tilesLayer = document.createElement('div');
  const centerEl = document.createElement('div');
  centerEl.className = 'jm-center';
  const tokensLayer = document.createElement('div');
  tokensLayer.className = 'jm-tokens-layer';
  const fxLayer = document.createElement('div');
  fxLayer.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden';
  boardEl.append(tilesLayer, centerEl, fxLayer);

  const sideEl = document.createElement('div');
  sideEl.className = 'jm-side';
  app.append(boardEl, tokensLayer, sideEl);

  let state = null;
  let lastRollSeq = 0;
  let lastCardSeq = 0;
  let diceAnimUntil = 0;
  let rolling = false; // until the dice stop, nothing that tells the result is drawn
  let flipUntil = 0;
  let countdown = 0;
  let voteDeadline = 0;
  let shownPos = {}; // playerId -> fractional or int tile index
  let tokenNodes = {}; // playerId -> DOM node
  let particles = [];
  let particleEls = [];

  function fxLevel() {
    const raw = state?.fx || api.opts?.fx || 'normal';
    return raw === 'off' || raw === 'fancy' ? raw : 'normal';
  }

  function spawnBurst(cx, cy, color = '#fde047', count = 18) {
    if (fxLevel() !== 'fancy') return;
    const cap = Math.min(count, 24);
    for (let i = 0; i < cap; i++) {
      const ang = (Math.PI * 2 * i) / cap + (Math.random() - 0.5) * 0.25;
      const spd = 2.2 + Math.random() * 4.8;
      const el = document.createElement('div');
      el.className = 'jm-particle';
      el.style.background = i % 3 === 0 ? '#ffffff' : color;
      fxLayer.append(el);
      particles.push({ el, x: cx, y: cy, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd - 1.5, life: 1 });
      particleEls.push(el);
    }
  }

function typeMetaFor(type, mode) {
  const base = TYPE_META[type] || TYPE_META.blank;
  if (mode === 'sober') {
    if (type === 'oneshot') return { ...base, name: '벌칙두배' };
    if (type === 'drink') return { ...TYPE_META.mission, name: '미션' };
  }
  return base;
}

function renderBoardTiles() {
    const tiles = state?.board?.tiles || [];
    if (!tiles.length) { tilesLayer.innerHTML = ''; return; }
    const activePos = state?.players?.[state.turnIndex]?.pos;
    tilesLayer.innerHTML = tiles.map((t, i) => {
      const { col, row } = tileCoord(i);
      const x = col * TILE_W + 4;
      const y = row * TILE_H + 4;
      const meta = typeMetaFor(t.type, state?.mode);
      const isCorner = i === 0 || i === 7 || i === 14 || i === 21;
      return `<div class="jm-tile${i === activePos && state.phase !== 'idle' ? ' active' : ''}" style="left:${x}px;top:${y}px;background:${meta.bg};border-color:${i === activePos ? '#fde047' : meta.accent + '88'}">
        <div class="jm-tile-head"><span>${i}</span><span class="jm-tile-badge" style="background:${meta.accent}">${esc(meta.name)}</span></div>
        <div class="jm-tile-label${isCorner ? ' jm-tile-corner' : ''}">${esc(t.label)}</div>
      </div>`;
    }).join('');
  }

  function renderCenter(now) {
    if (!state || state.phase === 'idle') {
      centerEl.innerHTML = `<div class="jm-idle">주루마블판 대기 중</div>`;
      return;
    }
    const d1 = rolling ? (Math.floor(now / 85) % 6) + 1 : (state.lastRoll?.d1 || 1);
    const d2 = rolling ? (Math.floor(now / 110 + 2) % 6) + 1 : (state.lastRoll?.d2 || 1);

    const b = state.activeBanner;
    const bannerHtml = b && !rolling ? `<div class="jm-banner ${esc(b.tone || '')}">${esc(b.text)}</div>` : '';
    const diceHtml = `<div class="jm-dice-row">${renderDie(d1, rolling)}${renderDie(d2, rolling)}</div>`;

    let bodyHtml = '';
    if (rolling) {
      // dice only
    } else if (state.vote) {
      const v = state.vote;
      const total = Math.max(1, v.total || 0);
      bodyHtml = `<div class="jm-vote">
        <div class="jm-vote-head"><span>${esc(v.prompt)}</span><span class="jm-vote-left">${voteLeftText()}</span></div>
        ${v.options.map((o) => {
          const c = v.counts?.[o.num] || 0;
          const pct = v.total ? Math.round((c / total) * 100) : 0;
          return `<div class="jm-vote-row">
            <div class="jm-vote-bar" style="width:${pct}%"></div>
            <span>!${o.num} ${esc(o.label)}</span>
            <span>${c}표 (${pct}%)</span>
          </div>`;
        }).join('')}
      </div>`;
    } else if (state.currentCard) {
      const c = state.currentCard;
      const isMission = c.effect?.kind === 'mission';
      const border = isMission ? '#4ade80' : '#c084fc';
      const kickerColor = isMission ? '#86efac' : '#d8b4fe';
      const kickerText = isMission ? '찬스 미션' : '찬스 카드';
      bodyHtml = `<div class="jm-card${now < flipUntil ? ' chance-flip' : ''}" style="border-color:${border}">
        <div class="jm-card-kicker" style="color:${kickerColor}">${kickerText}</div>
        <div class="jm-card-text">${esc(c.displayText || c.text)}</div>
      </div>`;
    } else if (state.currentTile) {
      const t = state.currentTile;
      const meta = typeMetaFor(t.type, state?.mode);
      const multTag = state.penaltyMultiplier > 1 ? ` · 벌칙 ×${state.penaltyMultiplier}` : '';
      bodyHtml = `<div class="jm-card" style="border-color:${meta.accent}">
        <div class="jm-card-kicker" style="color:${meta.accent}">${esc(meta.name)}${esc(multTag)}</div>
        <div class="jm-card-title">${esc(t.label)}</div>
        <div class="jm-card-text">${esc(t.text)}</div>
      </div>`;
    }

    let summaryHtml = '';
    if (!rolling && state.phase === 'ended' && state.summary) {
      const isSober = state.mode === 'sober';
      summaryHtml = `<div class="jm-summary">
        <h2>최종 결과</h2>
        <div class="jm-sum-list">
          ${state.summary.players.map((p) => `<div class="jm-sum-row">
            <span><span class="jm-p-dot" style="display:inline-block;vertical-align:middle;margin-right:10px;background:${esc(p.color)}"></span>${esc(p.name)}</span>
            <span>${isSober ? `미션 ${p.missions} · 면제 ${p.passes} · ${p.laps}바퀴` : `마심 ${p.drinks} · 원샷 ${p.shots} · 미션 ${p.missions} · ${p.laps}바퀴`}</span>
          </div>`).join('')}
        </div>
      </div>`;
    }

    centerEl.innerHTML = `${bannerHtml}${diceHtml}${bodyHtml}${summaryHtml}`;
  }

  function voteLeftText() {
    const v = state.vote;
    const paused = state.phase === 'paused';
    const ms = paused ? v.leftMs || 0 : voteDeadline - Date.now();
    // an exe without leftMs cannot say how much is left while paused
    const left = paused && v.leftMs === undefined ? '' : `${Math.max(0, Math.ceil(ms / 1000))}초`;
    return [left, paused ? '일시정지' : '', `${v.total || 0}표`].filter(Boolean).join(' · ');
  }

  // Ticks only while a vote is on screen.
  function syncCountdown() {
    const ticking = !!state?.vote && state.phase !== 'paused' && !rolling;
    if (ticking && !countdown) {
      countdown = kit.setInterval(() => {
        const el = centerEl.querySelector('.jm-vote-left');
        if (el && state.vote) el.textContent = voteLeftText();
      }, 250);
    } else if (!ticking && countdown) {
      clearInterval(countdown);
      countdown = 0;
    }
  }

  // Everything that may tell the result of a roll: card, banner, stats, active tile, then the pieces move.
  function reveal(now) {
    rolling = false;
    if (state?.currentCard && state.currentCard.seq !== lastCardSeq) {
      lastCardSeq = state.currentCard.seq;
      if (fxLevel() !== 'off') flipUntil = now + 450;
      if (fxLevel() === 'fancy') spawnBurst(BOARD_W / 2, BOARD_H / 2, '#c084fc', 18);
    }
    renderBoardTiles();
    renderCenter(now);
    renderSide();
    syncCountdown();
  }

  function renderSide() {
    if (!state) { sideEl.innerHTML = ''; return; }
    const modeText = state.mode === 'sober' ? '무알콜' : state.mode === 'custom' ? '커스텀' : '혼합';
    const head = `<div class="jm-side-title"><span>주루마블</span><span class="jm-pill">${modeText} · ${state.round || 1}R</span></div>`;
    const playersHtml = (state.players || []).map((p, i) => {
      const isTurn = i === state.turnIndex && state.phase !== 'idle' && state.phase !== 'ended';
      return `<div class="jm-player${isTurn ? ' turn' : ''}">
        <div class="jm-p-top"><span class="jm-p-dot" style="background:${esc(p.color)}"></span><span>${i + 1}. ${esc(p.name)}</span>${isTurn ? '<span class="jm-pill" style="margin-left:auto;background:#fde047;color:#0b101a">차례</span>' : ''}</div>
        <div class="jm-p-stats">
          ${state.mode === 'sober' ? '' : `<span>마심 <b>${p.drinks}</b></span><span>원샷 <b>${p.shots}</b></span>`}
          <span>미션 <b>${p.missions}</b></span>
          <span>면제 <b>${p.passes}</b></span>
          <span>${p.laps}바퀴</span>
        </div>
      </div>`;
    }).join('');
    sideEl.innerHTML = `${head}${playersHtml}`;
  }

  function syncTokens() {
    const players = state?.players || [];
    const liveIds = new Set(players.map((p) => p.id));
    for (const [id, node] of Object.entries(tokenNodes)) {
      if (!liveIds.has(id)) { node.remove(); delete tokenNodes[id]; delete shownPos[id]; }
    }
    players.forEach((p, i) => {
      let node = tokenNodes[p.id];
      if (!node) {
        node = document.createElement('div');
        node.className = 'jm-token';
        const dot = document.createElement('div');
        dot.className = 'jm-token-dot';
        const name = document.createElement('div');
        name.className = 'jm-token-name';
        node.append(dot, name);
        node._dot = dot;
        node._name = name;
        tokensLayer.append(node);
        tokenNodes[p.id] = node;
        shownPos[p.id] = p.pos;
      }
      const labelNum = String(i + 1);
      if (node._color !== p.color) { node._color = p.color; node._dot.style.background = p.color; }
      if (node._num !== labelNum) { node._num = labelNum; node._dot.textContent = labelNum; }
      if (node._label !== p.name) { node._label = p.name; node._name.textContent = p.name; }
      if (fxLevel() === 'off') shownPos[p.id] = p.pos;
      const cur = shownPos[p.id] ?? p.pos;
      const c = tileCenter(((Math.round(cur) % 28) + 28) % 28);
      // Small fan-out offset when multiple tokens share a tile.
      const ox = ((i % 3) - 1) * 24;
      const oy = (Math.floor(i / 3) - 0.5) * 22;
      node.style.left = `${c.x + ox}px`;
      node.style.top = `${c.y + oy}px`;
    });
  }

  const loop = kit.loop((now) => {
    const players = state?.players || [];
    if (rolling) {
      if (now < diceAnimUntil) { renderCenter(now); return; }
      if (fxLevel() === 'fancy' && state.lastRoll?.double) spawnBurst(BOARD_W / 2, BOARD_H / 2, '#fde047', 20);
      reveal(now);
    }
    if (fxLevel() !== 'off') {
      for (const p of players) {
        const cur = shownPos[p.id] ?? p.pos;
        if (Math.abs(cur - p.pos) > 0.01) {
          let diff = p.pos - cur;
          if (diff < -14) diff += 28;
          if (diff > 14) diff -= 28;
          shownPos[p.id] = cur + Math.sign(diff) * Math.min(Math.abs(diff), 0.28);
          shownPos[p.id] = ((shownPos[p.id] % 28) + 28) % 28; // past the start line 28 is tile 0 again
          if (Math.abs(shownPos[p.id] - p.pos) <= 0.05) shownPos[p.id] = p.pos;
        }
      }
    } else {
      for (const p of players) shownPos[p.id] = p.pos;
    }

    if (particles.length) {
      const next = [];
      for (const pt of particles) {
        pt.x += pt.vx;
        pt.y += pt.vy;
        pt.vy += 0.12;
        pt.life -= 0.025;
        if (pt.life <= 0) pt.el.remove();
        else {
          pt.el.style.transform = `translate(${pt.x}px, ${pt.y}px)`;
          pt.el.style.opacity = String(pt.life.toFixed(2));
          next.push(pt);
        }
      }
      particles = next;
    }

    syncTokens();
  }, () => {
    const anyMoving = (state?.players || []).some((p) => Math.abs((shownPos[p.id] ?? p.pos) - p.pos) > 0.01);
    return !rolling && !anyMoving && particles.length === 0;
  });

  function applyState(next) {
    const first = state === null; // just mounted or shown: the last roll is old news
    state = next;
    app.className = `jm-root fx-${fxLevel()}`;
    const now = performance.now();
    const seq = state?.lastRoll?.seq || 0;
    if (!first && seq > lastRollSeq && fxLevel() !== 'off') {
      diceAnimUntil = now + 950;
      rolling = true;
    } else if (!seq || seq < lastRollSeq || fxLevel() === 'off') {
      rolling = false; // new game, undo, effects off
    }
    lastRollSeq = seq;
    if (state?.vote) voteDeadline = Date.now() + (state.vote.endsAt - (state.now ?? Date.now()));
    if (first && state?.currentCard) lastCardSeq = state.currentCard.seq;
    if (rolling) { renderCenter(now); syncCountdown(); } else reveal(now);
    syncTokens();
    loop.wake();
  }

  kit.onCleanup(() => { for (const el of particleEls) el.remove(); particles = []; particleEls = []; });
  api.on('state', applyState);

  return {
    unmount() { kit.unmount(); },
    resize() { stage.resize(); },
    // Helper hook for headless mock captures & perf timing.
    emitState: applyState,
  };
}
