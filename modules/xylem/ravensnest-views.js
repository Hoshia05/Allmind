// What each audience may see of the Raven's Nest feed. TWO serializers, both built on the server from the validated snapshot cache
// (there is no viewer page in M2); nothing is filtered in the browser.
//   overlay (OBS, no PIN)     = the public HUD state + the vote + `visible`; while the HUD is hidden it gets no state at all
//   panel   (Stan, PIN)       = the bridge's health, his vote controls and settings, a short attempt summary
// Neither carries a token, a bridge address, a chat uid or chat text. The assistant's /api/v1 summary is `summary()` below.
import { PHASE, WORD, BOSS, targetLabel } from '../../public/xylem/ravensnest-labels.js';

export const BANNER_MS = 8000;

export const bridgeLabel = (status) => (status === 'connected' ? WORD.connected : status === 'stale' ? WORD.stale : WORD.waitingBridge);

// up to four live targets: the boss first (only once it has arrived), then live mobs by number
export function liveTargets(state) {
  const e = state?.enemies;
  if (!e) return [];
  const out = [];
  if (e.boss && e.boss.parts.some((p) => !p.destroyed)) out.push(e.boss.area ? `${BOSS} (${e.boss.area})` : BOSS);
  for (const m of [...e.mobs].sort((a, b) => a.n - b.n)) if (m.alive) out.push(targetLabel(m));
  return out.slice(0, 4);
}

const attemptOf = (state) => (state?.attempt ? { ...state.attempt } : null);

// snapshot s: { now, status, state, visible, vote, lastVote, clearedToast, bridge, settings, presets }
function hudState(s) {
  const st = s.state;
  if (!st) return null;
  const c = s.clearedToast;
  const toasts = c && c.attemptId === st.attempt?.id ? st.toasts.filter((t) => t.seq > c.seq) : st.toasts;
  return { ...st, toasts };
}

export function overlayView(s) {
  return {
    v: 1,
    now: s.now,
    visible: s.visible,
    status: s.status,
    state: s.visible ? hudState(s) : null,
    vote: s.visible ? s.vote : null,
  };
}

export function panelView(s) {
  const st = s.state;
  return {
    v: 1,
    now: s.now,
    status: s.status,
    bridge: { status: s.status, label: bridgeLabel(s.status), ...s.bridge },
    visible: s.visible,
    settings: { ...s.settings },
    empty: st ? st.empty : true,
    attempt: attemptOf(st),
    phaseLabel: st?.attempt ? PHASE[st.attempt.phase] : null,
    toasts: st ? hudState(s).toasts.length : 0,
    vote: s.vote,
    last: s.lastVote,
    presets: s.presets,
  };
}

// the additive part of GET /api/v1/m/xylem/state: no snapshot body, no link, no token
export function summary(s) {
  return { status: s.status, visible: s.visible, empty: s.state ? s.state.empty : true, attempt: attemptOf(s.state), vote: s.vote, lastVote: s.lastVote };
}
