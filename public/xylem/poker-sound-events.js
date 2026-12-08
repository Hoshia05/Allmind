// Which sounds a change of the overlay's public feed makes. Pure, and it reads public fields only, so hidden cards can't be heard.
// Names are the SOUND_NAMES of poker-sounds.js; the vote ticks are timed by the layer.
const ACTION = { check: 'check', call: 'call', raise: 'raise', raise2x: 'raise', raisepot: 'raise', allin: 'raise', fold: 'fold' };
const STREETS = { 0: 0, 3: 1, 4: 2, 5: 3 };

// ms until the next sound of the same change starts
export const SOUND_GAP = { deal: 400, check: 300, call: 350, raise: 400, fold: 350, flip: 450, showdown: 1100 };

export function soundsFor(prev, next) {
  if (!prev || !next || next.phase === 'idle' || !next.hasHand || next.session?.reason === 'error') return [];
  const newHand = next.handNo !== prev.handNo;
  // anything more than one step ahead means events were missed: stay silent rather than replay them
  if (newHand && (next.handNo !== (prev.handNo || 0) + 1 || (prev.handNo && !prev.result))) return [];
  const acted = (next.actionNo || 0) - (prev.actionNo || 0);
  if (acted < 0 || acted > 1) return [];
  const streets = STREETS[next.board?.length || 0] - STREETS[newHand ? 0 : prev.board?.length || 0];
  if (streets < 0 || streets > 1) return [];

  const out = [];
  if (newHand) out.push('deal');
  if (acted && ACTION[next.last?.action]) out.push(ACTION[next.last.action]);
  if (streets) out.push('flip');
  const r = next.result;
  if (r && (newHand || !prev.result)) {
    if (r.reveal) out.push('showdown');
    out.push(r.split ? 'split' : r.winners?.[0] === 'team' ? 'winChat' : 'winStan');
  }
  return out;
}
