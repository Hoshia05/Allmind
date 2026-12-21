// What each audience may see of the Raven's Nest feed (M4 Snapshot Contract v2).
//   overlay (OBS, no PIN) = public HUD state + vote + subtitle + layoutMode + visible; hidden => null state/vote/subtitle
//   panel   (Stan, PIN)   = bridge health, layoutMode, vote controls, settings, attempt summary
import { PHASE, CAMPAIGN_PHASE, WORD, BOSS, targetLabel } from '../../public/xylem/ravensnest-labels.js';

export const BANNER_MS = 8000;

export const bridgeLabel = (status) => (status === 'connected' ? WORD.connected : status === 'stale' ? WORD.stale : WORD.waitingBridge);

export function liveTargets(state) {
  const e = state?.enemies;
  if (!e) return [];
  const out = [];
  if (e.boss && e.boss.parts.some((p) => !p.destroyed)) out.push(e.boss.area ? `${BOSS} (${e.boss.area})` : BOSS);
  for (const m of [...e.mobs].sort((a, b) => a.n - b.n)) if (m.alive) out.push(targetLabel(m));
  return out.slice(0, 4);
}

const attemptOf = (state) => (state?.attempt ? { ...state.attempt } : null);

function hudState(s) {
  const st = s.state;
  if (!st) return null;
  const c = s.clearedToast;
  const toasts = c && c.attemptId === st.attempt?.id ? st.toasts.filter((t) => t.seq > c.seq) : st.toasts;
  return { ...st, toasts };
}

function activeSubtitle(s) {
  const sub = s.subtitle;
  if (!sub) return null;
  if (sub.expiresAt <= s.now) return null;
  return { id: sub.id, speaker: sub.speaker, text: sub.text, priority: sub.priority, at: sub.at, expiresAt: sub.expiresAt };
}

export function overlayView(s) {
  const layoutMode = s.settings?.layoutMode === 'compact' ? 'compact' : 'scene';
  return {
    v: 2,
    now: s.now,
    visible: s.visible,
    status: s.status,
    layoutMode,
    state: s.visible ? hudState(s) : null,
    vote: s.visible ? s.vote : null,
    subtitle: s.visible ? activeSubtitle(s) : null,
  };
}

export function panelView(s) {
  const st = s.state;
  const layoutMode = s.settings?.layoutMode === 'compact' ? 'compact' : 'scene';
  return {
    v: 2,
    now: s.now,
    status: s.status,
    bridge: { status: s.status, label: bridgeLabel(s.status), ...s.bridge },
    visible: s.visible,
    layoutMode,
    settings: { notices: !!s.settings?.notices, layoutMode },
    empty: st ? st.empty : true,
    campaignPhase: st?.campaignPhase ?? null,
    campaignPhaseLabel: st?.campaignPhase ? CAMPAIGN_PHASE[st.campaignPhase] : null,
    attempt: attemptOf(st),
    phaseLabel: st?.attempt ? PHASE[st.attempt.phase] : null,
    toasts: st ? hudState(s).toasts.length : 0,
    subtitle: activeSubtitle(s),
    vote: s.vote,
    last: s.lastVote,
    presets: s.presets,
  };
}

export function summary(s) {
  return {
    status: s.status,
    visible: s.visible,
    layoutMode: s.settings?.layoutMode === 'compact' ? 'compact' : 'scene',
    empty: s.state ? s.state.empty : true,
    campaignPhase: s.state?.campaignPhase ?? null,
    attempt: attemptOf(s.state),
    vote: s.vote,
    lastVote: s.lastVote,
  };
}
