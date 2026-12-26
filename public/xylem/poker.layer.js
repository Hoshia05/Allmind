// 포커 — chat vs Stan heads-up hold'em, Classic Vegas Felt OBS overlay layer.
// Renders only what the server sends (public view: hole cards appear only at showdown; winning 5 cards from result.winCards).
// Pure CSS / inline text only (no external fonts or images). Timers run only while a vote or a sound is pending; unmount() stops everything.
// Sound effects (poker-sounds.js) follow the same public feed; the table color comes from poker-felt.js.
import { createKit } from './layer-kit.js';
import { feltId, feltStyle } from './poker-felt.js';
import { soundsFor, SOUND_GAP } from './poker-sound-events.js';
import { qrSvg } from './poker-qr.js';
import { fxEvents, fxLevel, rollValue, winText, makeBurst, ROLL_MS } from './poker-fx.js';

const W = 960, H = 480;
const CSS = `
  :host, * { box-sizing: border-box; margin: 0; padding: 0; }
  :root, .poker-layer {
    --wood-light: #4f2812;
    --wood-mid: #33180a;
    --wood-dark: #1d0d05;
    --gold: #e8c46a;
    --gold-bright: #f7df96;
    --gold-dark: #9c7426;
    --leather-bg: linear-gradient(180deg, #251b15 0%, #16100c 100%);
    --leather-solid: #1a130e;
    --text-main: #f8f5ec;
    --text-sub: #d7cfb8;
    --text-muted: #a69c82;
    --suit-red: #c8323a;
    --suit-black: #171a21;
    --font-ui: 'Pretendard', 'Noto Sans KR', 'Malgun Gothic', -apple-system, BlinkMacSystemFont, sans-serif;
    --font-num: 'Georgia', 'Times New Roman', serif;
  }
  .poker-layer {
    position: absolute; inset: 0; width: 960px; height: 480px;
    font-family: var(--font-ui); color: var(--text-main); user-select: none; word-break: keep-all;
    display: grid; grid-template-columns: 620px 312px; gap: 12px; align-items: center; padding: 8px;
    border-radius: 24px;
    background: radial-gradient(ellipse at center, rgba(10, 14, 12, 0.72) 0%, rgba(8, 10, 9, 0.88) 100%);
    border: 1.5px solid rgba(232, 196, 106, 0.34);
    box-shadow: 0 20px 50px rgba(0, 0, 0, 0.85);
  }
  .poker-layer.showdown { border-color: rgba(232, 196, 106, 0.55); }

  /* Left: Oval Vegas Table */
  .table-stage { position: relative; width: 620px; height: 460px; display: flex; align-items: center; justify-content: center; }
  .wood-rail {
    position: relative; width: 604px; height: 356px; border-radius: 178px; padding: 15px;
    background: linear-gradient(160deg, var(--wood-light) 0%, var(--wood-mid) 45%, var(--wood-dark) 100%);
    box-shadow: 0 14px 30px rgba(0, 0, 0, 0.85), inset 0 2px 3px rgba(255, 210, 165, 0.22), inset 0 -4px 8px rgba(0, 0, 0, 0.75);
    border: 2px solid #2b1307;
  }
  .felt-surface {
    position: relative; width: 100%; height: 100%; border-radius: 163px;
    border: 2px solid rgba(232, 196, 106, 0.78);
    box-shadow: inset 0 0 0 4px rgba(var(--felt-dark-rgb), 0.55), inset 0 10px 28px rgba(0, 0, 0, 0.65);
    background-color: var(--felt-dark);
    background-image:
      radial-gradient(ellipse at 50% 42%, rgba(var(--felt-light-rgb), 0.45) 0%, rgba(var(--felt-mid-rgb), 0.35) 55%, rgba(var(--felt-dark-rgb), 0.85) 100%),
      repeating-linear-gradient(45deg, rgba(255, 255, 255, 0.015) 0px, rgba(255, 255, 255, 0.015) 1px, transparent 1px, transparent 3px),
      repeating-linear-gradient(-45deg, rgba(0, 0, 0, 0.04) 0px, rgba(0, 0, 0, 0.04) 1px, transparent 1px, transparent 3px),
      radial-gradient(circle at 50% 45%, var(--felt-light) 0%, var(--felt-mid) 52%, var(--felt-dark) 100%);
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px;
  }
  .felt-surface::before {
    content: ''; position: absolute; inset: 14px; border-radius: 149px;
    border: 1px solid rgba(232, 196, 106, 0.2); pointer-events: none;
  }
  .hand-badge {
    position: absolute; top: 4px; left: 6px; z-index: 5; padding: 4px 11px; border-radius: 999px;
    background: var(--leather-solid); border: 1px solid var(--gold-dark); color: var(--gold-bright);
    font-size: 12px; font-weight: 700; letter-spacing: 0.2px; box-shadow: 0 3px 8px rgba(0, 0, 0, 0.6);
  }

  /* Seats */
  .seat-wrap { position: absolute; left: 50%; transform: translateX(-50%); z-index: 6; display: flex; align-items: center; }
  .seat-wrap.top { top: 2px; }
  .seat-wrap.bottom { bottom: 2px; }
  .plate {
    background: var(--leather-bg); border: 1.5px solid var(--gold-dark); border-radius: 12px;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.65), inset 0 1px 0 rgba(232, 196, 106, 0.25); color: var(--text-main);
  }
  .plate.active-turn {
    border-color: var(--gold-bright);
    box-shadow: 0 0 0 1px var(--gold), 0 0 16px rgba(232, 196, 106, 0.42), 0 6px 14px rgba(0, 0, 0, 0.7);
  }
  .seat-plate { display: flex; align-items: center; gap: 12px; padding: 7px 13px; min-width: 280px; }
  .seat-info { display: flex; flex-direction: column; gap: 3px; flex: 1; min-width: 0; }
  .seat-name-row { display: flex; align-items: center; gap: 6px; font-size: 16px; font-weight: 800; white-space: nowrap; }
  .seat-stack-row { display: flex; align-items: center; gap: 7px; font-size: 18px; font-weight: 700; color: var(--gold-bright); }
  .seat-bet { font-size: 12px; font-weight: 600; color: var(--text-sub); }
  .seat-cards { display: flex; gap: 6px; flex-shrink: 0; }

  .dealer-btn {
    display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 50%;
    background: radial-gradient(circle at 35% 30%, #ffffff 0%, #e7e1d1 70%, #c8bfa8 100%);
    color: #1c1610; font-family: var(--font-num); font-weight: 800; font-size: 12px;
    border: 1.5px solid var(--gold-dark); box-shadow: 0 2px 5px rgba(0, 0, 0, 0.65), inset 0 1px 1px #fff; flex-shrink: 0;
  }
  .badge-gold {
    display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px;
    background: rgba(232, 196, 106, 0.16); border: 1px solid var(--gold-dark); color: var(--gold-bright); font-size: 11px; font-weight: 700;
  }
  .badge-rebuy {
    display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px;
    background: rgba(200, 50, 58, 0.25); border: 1px solid #d95b62; color: #ffd5d8; font-size: 11px; font-weight: 700;
  }

  /* Playing Cards — bigger corner indexes for compressed 1080p stream readability */
  .card {
    position: relative; display: inline-flex; flex-direction: column; justify-content: space-between;
    width: 56px; height: 78px; border-radius: 7px;
    background: linear-gradient(165deg, #ffffff 0%, #f5f1e6 100%); color: var(--suit-black);
    border: 1px solid #d5ccb8; box-shadow: 0 4px 10px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.9);
    padding: 4px 5px; flex-shrink: 0;
  }
  .card.red { color: var(--suit-red); }
  .card .corner {
    display: flex; flex-direction: column; align-items: center; line-height: 0.9; align-self: flex-start;
    font-family: var(--font-num); font-weight: 800;
  }
  .card .corner .rank { font-size: 20px; letter-spacing: -0.8px; }
  .card .corner .suit-sm { font-size: 15px; margin-top: 1px; }
  .card .pip-center {
    position: absolute; top: 59%; left: 58%; transform: translate(-50%, -50%);
    font-size: 26px; line-height: 1; font-family: var(--font-num); opacity: 0.95;
  }
  .card.back { background: #ffffff; padding: 4px; border: 1px solid #d9d2c2; }
  .card.back::after {
    content: ''; display: block; width: 100%; height: 100%; border-radius: 4px;
    border: 1.5px solid rgba(232, 196, 106, 0.75); background-color: #961922;
    background-image:
      repeating-linear-gradient(45deg, rgba(255, 255, 255, 0.18) 0px, rgba(255, 255, 255, 0.18) 1.5px, transparent 1.5px, transparent 7px),
      repeating-linear-gradient(-45deg, rgba(255, 255, 255, 0.18) 0px, rgba(255, 255, 255, 0.18) 1.5px, transparent 1.5px, transparent 7px),
      radial-gradient(circle at center, #b3222d 0%, #6f1017 100%);
    box-shadow: inset 0 0 0 2px rgba(111, 16, 23, 0.8);
  }
  .card.empty {
    background: rgba(var(--felt-dark-rgb), 0.6); border: 1.5px dashed rgba(232, 196, 106, 0.35);
    box-shadow: inset 0 2px 8px rgba(0, 0, 0, 0.45);
  }
  .card.win-glow {
    border: 2px solid var(--gold-bright);
    box-shadow: 0 0 0 2px rgba(232, 196, 106, 0.85), 0 0 18px 4px rgba(232, 196, 106, 0.75), 0 6px 14px rgba(0, 0, 0, 0.7);
    transform: translateY(-3px);
  }
  .card.dimmed { filter: grayscale(0.7) brightness(0.66); }

  /* Chips & Pot */
  .chip-stack { display: inline-flex; flex-direction: column-reverse; align-items: center; vertical-align: middle; }
  .chip-disc {
    width: 22px; height: 6px; border-radius: 50%; border-bottom: 2px solid rgba(0, 0, 0, 0.45);
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.5); margin-top: -2px;
    background-image: repeating-linear-gradient(90deg, transparent 0px, transparent 4px, rgba(255, 255, 255, 0.82) 4px, rgba(255, 255, 255, 0.82) 7px);
  }
  .chip-disc.red { background-color: #c8323a; }
  .chip-disc.gold { background-color: #d6a338; }
  .chip-disc.blue { background-color: #225ca8; }
  .chip-disc.green { background-color: #1d8a4e; }
  .num { font-family: var(--font-num); font-variant-numeric: tabular-nums; }

  .board-row { display: flex; align-items: center; gap: 8px; z-index: 2; }
  .pot-pill {
    display: inline-flex; align-items: center; gap: 10px; padding: 6px 16px; border-radius: 999px;
    background: rgba(12, 10, 8, 0.8); border: 1.5px solid var(--gold); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.55); z-index: 2;
  }
  .pot-label { font-size: 13px; font-weight: 700; color: var(--text-sub); }
  .pot-amount { font-size: 22px; font-weight: 700; color: var(--gold-bright); letter-spacing: 0.3px; }

  /* Right HUD Console */
  .hud-console {
    height: 454px; display: flex; flex-direction: column; justify-content: space-between; padding: 14px 15px;
    border-radius: 16px; background: var(--leather-bg); border: 1.5px solid var(--gold-dark);
    box-shadow: 0 10px 24px rgba(0, 0, 0, 0.7), inset 0 1px 0 rgba(232, 196, 106, 0.22);
  }
  .console-head { display: flex; align-items: center; justify-content: space-between; padding-bottom: 10px; border-bottom: 1px solid rgba(232, 196, 106, 0.2); }
  .console-title { display: flex; flex-direction: column; gap: 2px; }
  .console-title strong { font-size: 16px; font-weight: 800; color: var(--gold-bright); }
  .console-title span { font-size: 12px; color: var(--text-muted); }

  .timer-ring {
    position: relative; width: 44px; height: 44px; border-radius: 50%;
    background: conic-gradient(var(--gold-bright) calc(var(--pct, 100) * 1%), rgba(232, 196, 106, 0.16) 0);
    display: inline-flex; align-items: center; justify-content: center;
    box-shadow: 0 0 10px rgba(232, 196, 106, 0.35), inset 0 0 4px rgba(0, 0, 0, 0.6); flex-shrink: 0;
  }
  .timer-ring::before { content: ''; position: absolute; inset: 4px; border-radius: 50%; background: #14100c; border: 1px solid rgba(232, 196, 106, 0.3); }
  .timer-ring span { position: relative; z-index: 1; font-family: var(--font-num); font-weight: 700; font-size: 14px; color: var(--gold-bright); font-variant-numeric: tabular-nums; }

  .vote-list { display: flex; flex-direction: column; gap: 9px; margin: 6px 0; }
  .vote-list.dense { gap: 4px; margin: 3px 0; }
  .vote-row { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 700; padding: 6px 8px; border-radius: 8px; background: rgba(255, 255, 255, 0.03); }
  .vote-list.dense .vote-row { padding: 3px 7px; font-size: 13px; }
  .vote-row.leader { color: var(--gold-bright); background: rgba(232, 196, 106, 0.12); border: 1px solid rgba(232, 196, 106, 0.45); }
  .vote-cmd { width: 78px; flex-shrink: 0; white-space: nowrap; font-weight: 800; }
  .vote-track { flex: 1; height: 13px; border-radius: 999px; background: rgba(0, 0, 0, 0.48); border: 1px solid rgba(255, 255, 255, 0.12); overflow: hidden; padding: 1px; }
  .vote-row.leader .vote-track { border-color: rgba(232, 196, 106, 0.65); box-shadow: 0 0 8px rgba(232, 196, 106, 0.28); }
  .vote-fill { display: block; height: 100%; border-radius: 999px; transition: width 0.2s ease; }
  .vote-fill.call { background: linear-gradient(90deg, #1b8c52, #38cf7d); }
  .vote-fill.raise { background: linear-gradient(90deg, #b88322, #f2cf6c); }
  .vote-fill.fold { background: linear-gradient(90deg, #991e26, #e04750); }
  .vote-count { width: 26px; text-align: right; font-family: var(--font-num); font-variant-numeric: tabular-nums; font-weight: 700; font-size: 15px; }

  .last-action-box {
    padding: 10px 12px; border-radius: 10px; background: rgba(var(--felt-mid-rgb), 0.55);
    border: 1px solid rgba(232, 196, 106, 0.35); display: flex; align-items: center; justify-content: space-between; gap: 8px;
  }
  .last-action-label { font-size: 11px; font-weight: 700; color: var(--gold); }
  .last-action-text { font-size: 14px; font-weight: 800; color: #ffffff; }

  .showdown-banner {
    padding: 15px 10px; border-radius: 12px;
    background: linear-gradient(180deg, rgba(232, 196, 106, 0.24) 0%, rgba(156, 116, 38, 0.16) 100%);
    border: 1.5px solid var(--gold-bright); box-shadow: 0 0 22px rgba(232, 196, 106, 0.25);
    text-align: center; display: flex; flex-direction: column; gap: 5px;
  }
  .showdown-kicker { font-size: 11px; font-weight: 800; letter-spacing: 1.2px; color: var(--gold); }
  .showdown-title { font-size: 17px; font-weight: 900; color: #fff8e1; text-shadow: 0 2px 6px rgba(0, 0, 0, 0.65); }
  .showdown-sub { font-size: 13px; font-weight: 700; color: var(--gold-bright); }
  .hand-compare { display: flex; flex-direction: column; gap: 9px; }
  .compare-row {
    display: flex; align-items: center; justify-content: space-between; padding: 10px 12px;
    border-radius: 10px; background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.08);
  }
  .compare-row.winner { background: rgba(var(--felt-light-rgb), 0.35); border-color: var(--gold); }
  .compare-row .who { font-size: 13.5px; font-weight: 800; }
  .compare-row .hand-rank { font-size: 13px; font-weight: 700; color: var(--text-sub); }
  .compare-row.winner .hand-rank { color: var(--gold-bright); }

  .team-link-box {
    padding: 8px 11px; border-radius: 9px; background: rgba(0, 0, 0, 0.38); border: 1px solid rgba(255, 255, 255, 0.1);
    display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--text-sub);
  }
  .team-link-box strong { color: var(--gold); flex-shrink: 0; }
  .team-link-box span { font-family: 'Consolas', monospace; font-size: 12px; color: #e4ebf5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .team-join-box {
    display: flex; align-items: center; gap: 10px; padding: 4px 8px; border-radius: 10px;
    background: rgba(0, 0, 0, 0.42); border: 1px solid rgba(232, 196, 106, 0.32);
  }
  .team-qr-wrap {
    width: 124px; height: 124px; padding: 0; border-radius: 6px; border: 2px solid var(--gold);
    background: #ffffff; flex-shrink: 0; overflow: hidden; display: flex; align-items: center; justify-content: center;
  }
  .team-qr-wrap svg { width: 100%; height: 100%; display: block; }
  .team-join-info { width: 146px; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .team-join-title { font-size: 13px; font-weight: 800; color: var(--gold-bright); }
  .team-join-sub { font-size: 11.5px; color: var(--text-sub); }
  .team-join-url { font-family: 'Consolas', monospace; font-size: 11px; color: #e4ebf5; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .fairness-strip {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 4px 9px; border-radius: 8px; background: rgba(0, 0, 0, 0.34);
    border: 1px solid rgba(232, 196, 106, 0.22); font-size: 11.5px; color: var(--text-sub);
  }
  .fairness-strip .f-label { font-weight: 700; color: var(--gold); }
  .fairness-strip .f-hash { font-family: 'Consolas', monospace; font-size: 11.5px; color: var(--text-main); }
`;

// 효과 (보통 / 화려): a separate stylesheet, added only while effects are on. Transforms and opacity only; looping ones take their
// phase from the clock (inline negative delay), so a re-render of the table never restarts them.
const FX_CSS = `
  .plate { position: relative; }
  .fx-layer { position: absolute; inset: 0; pointer-events: none; z-index: 30; }
  .fx-canvas { position: absolute; left: 0; top: 0; width: 960px; height: 480px; pointer-events: none; z-index: 40; }
  .fx-glow { position: absolute; inset: -3px; border-radius: 14px; pointer-events: none; opacity: 0; will-change: opacity; animation: fx-pulse 1.6s ease-in-out infinite;
    box-shadow: 0 0 0 2px rgba(247, 223, 150, 0.9), 0 0 22px 5px rgba(232, 196, 106, 0.8); }
  .fx-glow.win { animation-duration: 0.9s; box-shadow: 0 0 0 3px rgba(255, 244, 196, 1), 0 0 34px 10px rgba(247, 205, 90, 0.95); }
  .fx-ring-pulse { position: absolute; inset: -4px; border-radius: 50%; pointer-events: none; opacity: 0; will-change: opacity; animation: fx-pulse 0.7s ease-in-out infinite;
    box-shadow: 0 0 0 2px rgba(255, 90, 95, 0.95), 0 0 14px 3px rgba(255, 70, 80, 0.9); }
  .timer-ring.fx-hot { background: conic-gradient(#ff5a5f calc(var(--pct, 100) * 1%), rgba(255, 90, 95, 0.2) 0); }
  .timer-ring.fx-hot span { color: #ffb3b6; }
  /* a narrow soft band that fades in and out inside the oval: no clipping mask, so the felt is not re-rasterised every frame */
  .fx-shimmer { position: absolute; left: 50%; top: 20%; width: 90px; height: 60%; margin-left: -45px; pointer-events: none; opacity: 0; will-change: transform, opacity;
    animation: fx-shimmer 9s ease-in-out infinite; background: linear-gradient(90deg, transparent 0%, rgba(255, 255, 255, 0.09) 50%, transparent 100%); }
  .fx-banner, .fx-win-text { position: absolute; left: 50%; top: 128px; white-space: nowrap; font-weight: 900; letter-spacing: 1px; opacity: 0; will-change: transform, opacity; }
  .fx-banner { font-size: 64px; color: #ff6a6f; text-shadow: 0 0 22px rgba(255, 60, 70, 0.95), 0 4px 0 #6d0f16, 0 8px 18px rgba(0, 0, 0, 0.85); }
  .fx-win-text { font-size: 56px; color: #fff3c4; text-shadow: 0 0 24px rgba(247, 205, 90, 0.95), 0 4px 0 #7a5410, 0 8px 18px rgba(0, 0, 0, 0.85); }
  .fx-chip { position: absolute; left: 50%; top: 50%; width: 22px; height: 22px; margin: -11px 0 0 -11px; border-radius: 50%; opacity: 0; will-change: transform, opacity;
    background: radial-gradient(circle at 35% 30%, #fff1b8 0%, #e8c46a 55%, #9c7426 100%); border: 2px dashed rgba(255, 255, 255, 0.7); box-shadow: 0 2px 5px rgba(0, 0, 0, 0.6); }
  @keyframes fx-deal { from { opacity: 0; transform: translate(0, var(--dy, -110px)) rotate(-16deg) scale(0.55); } to { opacity: 1; transform: none; } }
  @keyframes fx-slide { from { opacity: 0; transform: translateX(-72px) scale(0.85); } to { opacity: 1; transform: none; } }
  @keyframes fx-flip-out { from { opacity: 1; transform: perspective(520px) rotateY(0deg); } to { opacity: 1; transform: perspective(520px) rotateY(90deg); } }
  @keyframes fx-flip-in { from { opacity: 1; transform: perspective(520px) rotateY(90deg); } to { opacity: 1; transform: perspective(520px) rotateY(0deg) translateY(var(--lift, 0px)); } }
  @keyframes fx-pulse { 0%, 100% { opacity: 0.1; } 50% { opacity: 1; } }
  @keyframes fx-shimmer { 0% { transform: translateX(-230px); opacity: 0; } 20% { opacity: 1; } 80% { opacity: 1; } 100% { transform: translateX(230px); opacity: 0; } }
  @keyframes fx-shake { 0%, 100% { transform: translate(0, 0); } 15% { transform: translate(-7px, 3px); } 30% { transform: translate(6px, -4px); } 45% { transform: translate(-5px, -2px); } 60% { transform: translate(4px, 3px); } 80% { transform: translate(-2px, 1px); } }
  @keyframes fx-pop { 0% { opacity: 0; transform: translate(-50%, -50%) scale(2.4); } 14% { opacity: 1; transform: translate(-50%, -50%) scale(0.94); } 24% { opacity: 1; transform: translate(-50%, -50%) scale(1); } 82% { opacity: 1; transform: translate(-50%, -50%) scale(1); } 100% { opacity: 0; transform: translate(-50%, -50%) scale(1.06); } }
  @keyframes fx-chip { 0% { opacity: 0; transform: translate(0, 0) scale(0.6); } 12% { opacity: 1; } 100% { opacity: 0; transform: translate(var(--tx, 0), var(--ty, 0)) scale(0.9); } }
`;
const FLIP_OUT = 160, FLIP_IN = 200, FLIP_GAP = 90, DEAL_GAP = 130, REVEAL_MS = 1000;
const LAST_FLIP_END = 3 * FLIP_GAP + FLIP_OUT + FLIP_IN;

const RESULT_CUES = new Set(['showdown', 'winChat', 'winStan', 'split']);
const SUIT = { c: '♣', d: '♦', h: '♥', s: '♠' };
const LABEL = { check: '체크', call: '콜', raise: '레이즈', raise2x: '레이즈 2배', raisepot: '레이즈 팟', fold: '폴드', allin: '올인' };
const STREET = { preflop: '프리플랍', flop: '플롭', turn: '턴', river: '리버' };
const NAME = { team: '채팅 팀', stan: '호시아' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => Number(n || 0).toLocaleString('en-US');
const rankOf = (c) => (c[0] === 'T' ? '10' : c[0]);
const isRed = (c) => c[1] === 'd' || c[1] === 'h';

function face(c, extraCls = '', attrs = '') {
  const r = esc(rankOf(c));
  const u = SUIT[c[1]] || '';
  return `<div class="card${isRed(c) ? ' red' : ''}${extraCls ? ` ${extraCls}` : ''}"${attrs}><span class="corner"><span class="rank">${r}</span><span class="suit-sm">${u}</span></span><span class="pip-center">${u}</span></div>`;
}
function chipStack(n) {
  const discs = n > 1500 ? ['gold', 'gold', 'red', 'green'] : n > 500 ? ['gold', 'red', 'blue'] : n > 0 ? ['red', 'blue'] : ['blue'];
  return `<span class="chip-stack" aria-hidden="true">${discs.map((c) => `<span class="chip-disc ${c}"></span>`).join('')}</span>`;
}
const fillClass = (o) => (o === 'fold' ? 'fold' : (o === 'raise' || o === 'raise2x' || o === 'raisepot' || o === 'allin') ? 'raise' : 'call');

const DEMO = {
  phase: 'hand', hasHand: true, handNo: 3, hands: 10, button: 'stan', street: 'flop', board: ['Qs', 'As', '5h'], pot: 2000,
  rebuys: { team: 1, stan: 0 }, stacks: { team: 980, stan: 990 }, bets: { team: 0, stan: 40 }, toAct: 'team',
  holes: { team: null, stan: null },
  vote: { endsAt: 0, counts: { call: 12, raise: 7, fold: 3 }, total: 22, options: ['call', 'raise', 'fold'] },
  last: { label: '호시아: 레이즈 40' }, result: null, session: { over: false }, link: 'https://poker.example.com/aNRwgy8yfYhe',
  showQr: true,
  fairness: { v: 1, handNo: 3, commit: 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0', short: 'a1b2c3d4e5f6', outcome: null, board: null, holes: null, reveal: null },
};

export function mount(root, api) {
  const kit = createKit(api);
  root.innerHTML = `<style>${CSS}</style>`;
  const st = kit.stage(root, W, H);
  const body = document.createElement('div');
  st.el.append(body);
  let view = null;
  let skew = 0;
  let tick = null;
  let voteEnd = 0;
  let voteTotalMs = 20000;

  // ---------- 효과 (끔 / 보통 / 화려) ----------
  // Driven only by the public feed (fxEvents); a hole-card face is drawn only once the feed carries it, after the showdown.
  let lvl = fxLevel(api.opts?.fx);
  let fxStyleEl = null;
  const starts = new Map(); // effect key -> when it began (ms); an element drawn later resumes from here, so a re-render never restarts it
  let fxPrev = null;
  let preFlipStacks = null;
  let allinKey = '';
  let roll = null; // { from, to, t0 }
  let rollTimer = null;
  const fxTimers = new Set();
  const parts = [];
  let canvas = null, ctx = null, raf = 0, lastT = 0, res = 1;
  const clock = () => Date.now();
  const animCss = (key, name, dur, delay = 0, vars = '') => {
    const t0 = starts.get(key);
    if (t0 === undefined) return '';
    const el = clock() - t0;
    if (el >= delay + dur) return '';
    return `${vars}animation:${name} ${dur}ms cubic-bezier(.2,.8,.2,1) ${Math.round(delay - el)}ms both;`;
  };
  const A = (...a) => { const c = animCss(...a); return c ? ` style="${c}"` : ''; };
  const phase = (period) => `animation-delay:${-(clock() % period)}ms`;

  function syncFxStyle() {
    if (lvl === 'off') { fxStyleEl?.remove(); fxStyleEl = null; return; }
    if (fxStyleEl) return;
    fxStyleEl = document.createElement('style');
    fxStyleEl.tag = 'style';
    fxStyleEl.textContent = FX_CSS;
    root.append(fxStyleEl);
  }
  function stopRoll() {
    roll = null;
    if (rollTimer !== null) { window.clearInterval(rollTimer); rollTimer = null; }
  }
  const potNow = () => {
    if (!roll) return view.pot;
    return rollValue(roll.from, roll.to, (clock() - roll.t0) / ROLL_MS);
  };
  function startRoll(from, to) {
    if (lvl === 'off' || from === to) return;
    roll = { from, to, t0: clock() };
    if (rollTimer === null) {
      rollTimer = kit.setInterval(() => {
        if (!roll || clock() - roll.t0 >= ROLL_MS) stopRoll();
        if (!view) return;
        const potEl = body.querySelector?.('.pot-amount');
        if (potEl) potEl.textContent = num(potNow());
        else render();
      }, 60);
    }
  }
  function ensureCanvas() {
    if (canvas) return !!ctx;
    const c = document.createElement('canvas');
    c.tag = 'canvas';
    c.className = 'fx-canvas';
    res = 1; // keep 960x480 logical backing store so software/OBS compositing never quadruples fill cost
    c.width = W; c.height = H;
    const g = c.getContext?.('2d');
    if (!g) return false;
    canvas = c; ctx = g;
    st.el.append(c);
    return true;
  }
  function step(now) {
    raf = 0;
    if (!ctx) return;
    const dt = lastT ? Math.min(0.05, Math.max(0, (now - lastT) / 1000)) : 1 / 60;
    lastT = now;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.age += dt;
      if (p.age >= p.life) { parts.splice(i, 1); continue; }
      p.vy += 900 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.rot += p.vr * dt;
      ctx.globalAlpha = Math.min(1, (p.life - p.age) * 2.5);
      ctx.fillStyle = p.color;
      if (p.coin) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 0.5, 0, 6.2832);
        ctx.fill();
      } else {
        const c = Math.cos(p.rot), s = Math.sin(p.rot);
        ctx.setTransform(c, s, -s, c, p.x, p.y);
        ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    if (parts.length) raf = kit.requestAnimationFrame(step);
    else lastT = 0;
  }
  function burst(side, n) {
    if (lvl !== 'fancy' || !ensureCanvas()) return;
    parts.push(...makeBurst(n, parts.length, Math.random, 318, side === 'stan' ? 47 : 433, side === 'stan' ? 1 : -1));
    if (!raf && !kit.dead && parts.length) raf = kit.requestAnimationFrame(step);
  }
  function dropCanvas() {
    parts.length = 0;
    if (raf) { window.cancelAnimationFrame(raf); raf = 0; }
    lastT = 0;
    canvas?.remove?.();
    canvas = null; ctx = null;
  }
  function fxLater(fn, ms) {
    const id = kit.setTimeout(() => { fxTimers.delete(id); fn(); }, ms);
    fxTimers.add(id);
    return id;
  }
  function clearFxTimers() {
    for (const id of fxTimers) window.clearTimeout(id);
    fxTimers.clear();
  }
  function fxOff() {
    clearFxTimers();
    starts.clear(); allinKey = ''; preFlipStacks = null;
    stopRoll(); dropCanvas();
  }
  function fxStart(v) {
    if (lvl === 'off') return;
    if (!v || v.phase === 'idle' || v.session?.reason === 'error') { fxOff(); return; }
    const t = clock();
    for (const [k, t0] of starts) if (t - t0 > 8000) starts.delete(k);
    for (const e of fxEvents(fxPrev, v)) {
      if (e.type === 'deal') { clearFxTimers(); preFlipStacks = null; starts.set(`deal:${e.handNo}`, t); }
      else if (e.type === 'board') for (let i = e.from; i < e.to; i++) starts.set(`board:${v.handNo}:${i}`, t);
      else if (e.type === 'allin') { allinKey = `allin:${v.actionNo}`; starts.set(allinKey, t); }
      else if (e.type === 'pot') startRoll(roll ? potNow() : e.from, e.to);
      else if (e.type === 'result') {
        starts.set(`win:${v.handNo}`, t);
        starts.set(`chips:${v.handNo}`, t);
        if (e.reveal) {
          preFlipStacks = fxPrev?.handNo === v.handNo && fxPrev?.stacks ? { team: fxPrev.stacks.team, stan: fxPrev.stacks.stan } : null;
          starts.set(`flip:${v.handNo}`, t);
          for (let idx = 0; idx < 4; idx++) {
            fxLater(() => { if (view) render(); }, idx * FLIP_GAP + FLIP_OUT + 4);
          }
          fxLater(() => { if (view) render(); }, LAST_FLIP_END + 4);
        }
        const wait = e.reveal ? REVEAL_MS : 150;
        if (e.split) { fxLater(() => burst('stan', 35), wait); fxLater(() => burst('team', 35), wait); }
        else if (e.winners[0]) fxLater(() => burst(e.winners[0], 70), wait);
      }
    }
  }
  function setFx(level) {
    const next = fxLevel(level);
    if (next === lvl) return;
    lvl = next;
    fxOff();
    syncFxStyle();
    if (view) render();
  }
  kit.onCleanup(() => { fxOff(); fxStyleEl?.remove(); fxStyleEl = null; });
  syncFxStyle();

  // Hold back winner cues and result details while an animated showdown is still flipping
  function isFlipping() {
    const v = view;
    if (!v || lvl === 'off' || !v.result?.reveal) return false;
    const t0 = starts.get(`flip:${v.handNo}`);
    return t0 !== undefined && clock() - t0 < LAST_FLIP_END;
  }
  function cardCls(c) {
    const r = view?.result;
    if (!r?.reveal || !r?.winCards || isFlipping()) return '';
    return r.winCards.includes(c) ? 'win-glow' : 'dimmed';
  }
  function cardsHtml(side) {
    const v = view;
    if (!v.hasHand) return '';
    const cs = v.holes?.[side];
    const fx = lvl !== 'off';
    const si = side === 'stan' ? 0 : 1;
    if (!cs) {
      const dealKey = `deal:${v.handNo}`;
      const dy = `--dy:${side === 'stan' ? '120px' : '-120px'};`;
      const back = (i) => `<span class="card back" aria-label="뒷면 카드"${fx ? A(dealKey, 'fx-deal', 520, (si * 2 + i) * DEAL_GAP, dy) : ''}></span>`;
      return `<div class="seat-cards">${back(0)}${back(1)}</div>`;
    }
    const flipKey = `flip:${v.handNo}`;
    if (fx && starts.has(flipKey)) {
      // keep a generic back during each slot's stagger delay and first half of the flip; create the face DOM only once it swaps
      const el = clock() - starts.get(flipKey);
      return `<div class="seat-cards">${cs.map((c, i) => {
        const delay = (si * 2 + i) * FLIP_GAP;
        const swapAt = delay + FLIP_OUT;
        if (el < swapAt) return `<span class="card back" aria-label="뒷면 카드"${A(flipKey, 'fx-flip-out', FLIP_OUT, delay)}></span>`;
        const cls = cardCls(c);
        return face(c, `${cls} hole-face`.trim(), A(flipKey, 'fx-flip-in', FLIP_IN, swapAt, cls === 'win-glow' ? '--lift:-3px;' : ''));
      }).join('')}</div>`;
    }
    return `<div class="seat-cards">${cs.map((c) => face(c, cardCls(c))).join('')}</div>`;
  }
  function seat(side, pos) {
    const v = view;
    const isWin = !isFlipping() && v.result && !v.result.split && v.result.winners?.[0] === side;
    const active = v.toAct === side || isWin;
    const glow = lvl !== 'off' && active ? `<i class="fx-glow${isWin ? ' win' : ''}" style="${phase(isWin ? 900 : 1600)}"></i>` : '';
    const bet = v.bets?.[side] ? `<span class="seat-bet">· 베팅 <span class="num">${num(v.bets[side])}</span></span>` : '';
    const badges = [
      v.button === side && v.hasHand ? '<span class="dealer-btn" title="딜러">D</span>' : '',
      v.rebuys?.[side] ? `<span class="badge-rebuy">리바이 ${v.rebuys[side]}</span>` : '',
      isWin ? '<span class="badge-gold">승자</span>' : '',
    ].join('');
    const displayStack = (isFlipping() && preFlipStacks ? preFlipStacks : v.stacks)?.[side];
    return `<div class="seat-wrap ${pos}"><div class="plate seat-plate${active ? ' active-turn' : ''}">${glow}<div class="seat-info">`
      + `<div class="seat-name-row"><span>${NAME[side]}</span>${badges}</div>`
      + `<div class="seat-stack-row">${chipStack(displayStack)}<span class="num">${num(displayStack)}</span>${bet}</div>`
      + `</div>${cardsHtml(side)}</div></div>`;
  }
  function boardHtml() {
    const b = view.board || [];
    const enter = (i) => {
      if (lvl === 'off') return '';
      const key = `board:${view.handNo}:${i}`;
      return i < 3 ? A(key, 'fx-slide', 420, i * 150) : A(key, 'fx-flip-in', 380);
    };
    return `<div class="board-row">${Array.from({ length: 5 }, (_, i) => (b[i] ? face(b[i], cardCls(b[i]), enter(i)) : '<div class="card empty"></div>')).join('')}</div>`;
  }
  // banners, the winner's text and the chips flying to the winner; only while effects are on
  function fxHtml() {
    if (lvl === 'off') return '';
    const v = view;
    let h = '';
    const ai = allinKey ? animCss(allinKey, 'fx-pop', 1500) : '';
    if (ai) h += `<div class="fx-banner" style="${ai}">올인!</div>`;
    const r = v.result;
    if (r && !isFlipping()) {
      const wait = r.reveal ? REVEAL_MS : 150;
      const wa = animCss(`win:${v.handNo}`, 'fx-pop', 2600, wait);
      if (wa) h += `<div class="fx-win-text" style="${wa}">${esc(winText({ split: r.split, reveal: r.reveal, hand: r.reveal && !r.split ? r.desc?.[r.winners?.[0]] : null }))}</div>`;
      if (lvl === 'fancy') {
        const sides = r.split ? ['team', 'stan'] : [r.winners?.[0] || 'team'];
        for (let i = 0; i < 8; i++) {
          const ca = animCss(`chips:${v.handNo}`, 'fx-chip', 780, wait + i * 70, `--tx:${Math.round(((i % 4) - 1.5) * 14)}px;--ty:${sides[i % sides.length] === 'stan' ? -190 : 190}px;`);
          if (ca) h += `<i class="fx-chip" style="${ca}"></i>`;
        }
      }
    }
    return h ? `<div class="fx-layer">${h}</div>` : '';
  }
  let qrLink = '', qrMarkup = '';
  const qrFor = (link) => { // '' when the link does not fit in a QR code: the URL box is shown instead
    if (link !== qrLink) { qrLink = link; try { qrMarkup = qrSvg(link); } catch { qrMarkup = ''; } }
    return qrMarkup;
  };
  function consoleHtml() {
    const v = view;
    const f = v.fairness;
    const fairnessHtml = f
      ? `<div class="fairness-strip"><span class="f-label">${f.reveal ? '✓ 해시 공개됨' : f.outcome === 'fold' ? '🔒 폴드 비공개' : '🔒 덱 해시'}</span><span class="f-hash">${esc(f.short)}</span></div>`
      : '';
    let linkBox = '';
    if (v.link) {
      const dispUrl = esc(v.link.replace(/^https?:\/\//, ''));
      if (v.showQr && qrFor(v.link)) {
        linkBox = `<div class="team-join-box"><div class="team-qr-wrap">${qrFor(v.link)}</div>`
          + `<div class="team-join-info"><div class="team-join-title">팀 카드 참가</div><div class="team-join-sub">폰 카메라로 스캔</div><div class="team-join-url">${dispUrl}</div></div></div>`;
      } else {
        linkBox = `<div class="team-link-box"><strong>팀 카드</strong><span>${dispUrl}</span></div>`;
      }
    }
    if (isFlipping() && (v.session?.over || v.result)) {
      return `<aside class="hud-console"><div class="showdown-banner"><span class="showdown-kicker">쇼다운</span>`
        + `<div class="showdown-title">카드 공개 중…</div><div class="showdown-sub">결과를 확인하는 중</div></div>`
        + `<div class="hand-compare">`
        + `<div class="compare-row"><span class="who">채팅 팀</span><span class="hand-rank">—</span></div>`
        + `<div class="compare-row"><span class="who">호시아</span><span class="hand-rank">—</span></div>`
        + `</div>${fairnessHtml}${linkBox}</aside>`;
    }
    if (v.session?.over) {
      const msg = v.session.reason === 'error' ? '포커가 오류로 멈췄어요' : `포커 끝! ${v.session.winner ? `${NAME[v.session.winner]} 승리` : '무승부'}`;
      return `<aside class="hud-console"><div class="showdown-banner"><span class="showdown-kicker">게임 종료</span><div class="showdown-title">${esc(msg)}</div></div>`
        + `<div class="hand-compare">`
        + `<div class="compare-row${v.session.winner === 'team' ? ' winner' : ''}"><span class="who">채팅 팀</span><span class="hand-rank num">${num(v.stacks?.team)}</span></div>`
        + `<div class="compare-row${v.session.winner === 'stan' ? ' winner' : ''}"><span class="who">호시아</span><span class="hand-rank num">${num(v.stacks?.stan)}</span></div>`
        + `</div>${fairnessHtml}${linkBox}</aside>`;
    }
    if (v.result) {
      const r = v.result;
      const winTitle = r.split ? `무승부 · 팟 ${num(r.pot)}` : `${NAME[r.winners[0]]} 승리! 팟 ${num(r.pot)}`;
      const sub = r.reveal && r.desc && !r.split ? `${r.desc[r.winners[0]]}로 팟 획득` : (r.reason === 'fold' ? '폴드로 팟 획득' : '쇼다운');
      const fmtHole = (side) => (v.holes?.[side] ? ` (${v.holes[side].map((c) => esc(rankOf(c) + (SUIT[c[1]] || ''))).join(' ')})` : '');
      const row = (side) => `<div class="compare-row${r.winners?.includes(side) ? ' winner' : ''}"><span class="who">${NAME[side]}${fmtHole(side)}</span><span class="hand-rank">${esc(r.desc?.[side] || (r.winners?.includes(side) ? '승리' : '폴드'))}</span></div>`;
      return `<aside class="hud-console"><div class="showdown-banner"><span class="showdown-kicker">${r.reveal ? '쇼다운' : '결과'}</span>`
        + `<div class="showdown-title">${esc(winTitle)}</div><div class="showdown-sub">${esc(sub)}</div></div>`
        + `<div class="hand-compare">${row('team')}${row('stan')}</div>${fairnessHtml}${linkBox}</aside>`;
    }
    const vt = v.vote;
    let headHtml;
    let bodyHtml;
    if (vt) {
      const leftMs = Math.max(0, (vt.endsAt || 0) - (Date.now() + skew));
      const left = Math.ceil(leftMs / 1000);
      const pct = vt.endsAt ? Math.max(0, Math.min(100, Math.round((leftMs / voteTotalMs) * 100))) : 0;
      headHtml = `<div class="console-head"><div class="console-title"><strong>채팅 투표 중</strong><span>총 ${vt.total || 0}명 참여 · 채팅창에 입력</span></div>`
        + `<div class="timer-ring${lvl !== 'off' && vt.endsAt && left <= 5 ? ' fx-hot' : ''}" style="--pct: ${pct};">`
        + `${lvl !== 'off' && vt.endsAt && left <= 5 ? `<i class="fx-ring-pulse" style="${phase(700)}"></i>` : ''}<span>${vt.endsAt ? `${left}s` : '—'}</span></div></div>`;
      const counts = Object.values(vt.counts || {});
      const top = Math.max(0, ...counts);
      const scale = Math.max(1, top);
      const denseCls = (vt.options || []).length >= 5 ? ' dense' : '';
      bodyHtml = `<div class="vote-list${denseCls}">${(vt.options || []).map((o) => {
        const n = vt.counts?.[o] || 0;
        const leader = top > 0 && n === top ? ' leader' : '';
        return `<div class="vote-row${leader}"><span class="vote-cmd">!${esc(LABEL[o] || o)}</span>`
          + `<span class="vote-track"><i class="vote-fill ${fillClass(o)}" style="width: ${Math.round((n / scale) * 100)}%;"></i></span>`
          + `<span class="vote-count">${n}</span></div>`;
      }).join('')}</div>`;
    } else {
      const title = v.toAct === 'stan' ? '호시아의 차례' : '진행 중';
      const sub = v.toAct === 'stan' ? '액션 선택 중…' : '보드 카드 진행 중…';
      headHtml = `<div class="console-head"><div class="console-title"><strong>${title}</strong><span>${sub}</span></div></div>`;
      bodyHtml = '<div class="vote-list"></div>';
    }
    const lastHtml = `<div class="last-action-box"><span class="last-action-label">직전 액션</span><span class="last-action-text">${esc(v.last?.label || '대기 중')}</span></div>`;
    return `<aside class="hud-console">${headHtml}${bodyHtml}${lastHtml}${fairnessHtml}${linkBox}</aside>`;
  }

  function render() {
    if (!view || view.phase === 'idle') { body.innerHTML = ''; return; }
    const v = view;
    const badge = v.handNo
      ? `${v.handNo}${v.hands ? ` / ${v.hands}` : ''}번째 판 · ${v.result?.reveal ? '쇼다운' : (STREET[v.street] || '')}`
      : '대기 중';
    const shake = lvl === 'fancy' && allinKey ? animCss(allinKey, 'fx-shake', 480) : '';
    const shimmer = lvl === 'fancy' ? `<i class="fx-shimmer" style="${phase(9000)}"></i>` : '';
    const pot = potNow();
    body.innerHTML = `<section class="poker-layer${v.result?.reveal ? ' showdown' : ''}" data-felt="${feltId(v.felt)}" style="${feltStyle(v.felt)}${shake ? `;${shake}` : ''}" aria-label="포커 오버레이">`
      + `<div class="table-stage"><div class="hand-badge">${esc(badge)}</div>`
      + seat('stan', 'top')
      + `<div class="wood-rail"><div class="felt-surface">${shimmer}${boardHtml()}`
      + `<div class="pot-pill">${chipStack(pot)}<span class="pot-label">팟</span><span class="pot-amount num">${num(pot)}</span></div>`
      + `</div></div>`
      + seat('team', 'bottom')
      + `${fxHtml()}</div>${consoleHtml()}</section>`;
  }

  function syncTimer() {
    const need = !!view?.vote?.endsAt && !kit.dead;
    if (need && tick === null) tick = kit.setInterval(() => { if (view?.vote) render(); }, 250);
    else if (!need && tick !== null) { window.clearInterval(tick); tick = null; }
  }
  // ---------- sounds: none in the demo or the editor preview ----------
  let synth = null;
  let heard = null; // the state the next sounds are measured from; null = the next one is only a baseline
  let tickEnd = 0;
  const ticks = new Set();
  const queued = new Set();
  const failed = (e) => console.error('[poker] sounds', e);
  // OBS allows autoplay, so audio unlocked now is running before the first event
  function use(s) { synth = s; s.unlock().catch(failed); }
  if (!api.demo && !api.preview) {
    if (api.createPokerSynth) use(api.createPokerSynth());
    else import('./poker-sounds.js').then((m) => { if (!kit.dead) use(m.createPokerSynth()); }).catch(failed);
  }
  kit.onCleanup(() => { synth?.close(); synth = null; });

  // an audio failure must never take the table off the stream
  const play = (name) => { try { synth?.play(name, (heard?.sound?.volume || 0) / 100); } catch (e) { failed(e); } };
  function later(set, ms, name) {
    const id = kit.setTimeout(() => { set.delete(id); play(name); }, ms);
    set.add(id);
  }
  function clear(set) {
    for (const id of set) window.clearTimeout(id);
    set.clear();
  }
  function hush() {
    clear(ticks);
    clear(queued);
    tickEnd = 0;
    synth?.stopAll();
  }
  // 5..2 s left, then the last second; a baseline never plays a tick whose moment has already passed
  function armTicks(v, baseline) {
    const end = (v.phase === 'hand' && v.vote?.endsAt) || 0;
    if (end === tickEnd) return;
    clear(ticks);
    tickEnd = end;
    if (!end) return;
    const left = end - (Date.now() + skew);
    for (let s = 5; s >= 1; s--) {
      const wait = left - s * 1000;
      if (wait > (baseline ? 0 : -500)) later(ticks, Math.max(0, wait), s === 1 ? 'tickLast' : 'tick');
    }
  }
  function playInTurn(names) {
    let wait = 0;
    for (const name of names) {
      if (wait) later(queued, wait, name);
      else play(name);
      wait += SOUND_GAP[name] || 0;
    }
  }
  function sound(v) {
    const prev = heard;
    heard = v;
    if (!v?.sound?.on || v.phase === 'idle' || v.session?.reason === 'error') { hush(); return; }
    // the session ending cuts everything; only the last hand's result, arriving with that same change, is still heard
    if (v.phase === 'ended') {
      if (!prev || prev.phase === 'ended') return;
      hush();
      playInTurn(soundsFor(prev, v).filter((name) => RESULT_CUES.has(name)));
      return;
    }
    armTicks(v, !prev);
    playInTurn(soundsFor(prev, v));
  }

  function onState(v) {
    if (kit.dead) return;
    if (v?.now) skew = v.now - Date.now();
    if (v?.vote?.endsAt && v.vote.endsAt !== voteEnd) {
      voteEnd = v.vote.endsAt;
      voteTotalMs = Math.max(1000, voteEnd - (Date.now() + skew));
    } else if (!v?.vote?.endsAt) {
      voteEnd = 0;
    }
    view = v;
    fxStart(v);
    fxPrev = v;
    render();
    syncTimer();
    sound(v);
  }

  if (api.demo) {
    const now = Date.now();
    onState({ ...DEMO, now, vote: { ...DEMO.vote, endsAt: now + 15000 } });
  } else {
    const es = kit.es();
    es.addEventListener('state', (e) => onState(e.data));
    es.addEventListener('reconnect', () => { hush(); heard = null; fxPrev = null; fxOff(); });
    es.addEventListener('reward', (e) => {
      if (kit.dead || !e.data?.url) return;
      try { const a = kit.audio(new Audio(e.data.url)); a.volume = 0.8; a.play().catch(() => {}); } catch {}
    });
  }

  return {
    resize: () => st.resize(),
    update: (opts) => setFx(opts?.fx),
    unmount: () => { if (tick !== null) { window.clearInterval(tick); tick = null; } kit.unmount(); view = null; st.el.replaceChildren?.(); },
  };
}
