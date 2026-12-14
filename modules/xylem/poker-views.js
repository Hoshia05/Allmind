// What each audience may see. THREE serializers, each built on the server from an engine snapshot; nothing is filtered on the client.
//   overlay (the stream, OBS) = public info only: hole cards appear only after a showdown
//   team    (the public team page) = public info + chat's own two cards + whether the friend test buttons are on (the legal actions are the vote's options)
//   stan    (Stan's panel in the dashboard) = public info + Stan's own two cards and his legal actions
// The assistant API's `poker` state is the overlay view. The only function that reads a side's hole cards is `holeCards`;
// the public part asks it for nobody unless the hand ended in a showdown.
import { cardStr } from './poker-eval.js';
import { feltVars } from '../../public/xylem/poker-felt.js';

const LABELS = { check: '체크', call: '콜', raise: '레이즈', raise2x: '레이즈 2배', raisepot: '레이즈 팟', fold: '폴드', allin: '올인' };
const WHO = { team: '채팅 팀', stan: '호시아' };
export const actionLabel = (a) => LABELS[a] || a;
export const whoLabel = (p) => WHO[p] || p;

// snapshot s: { phase, handNo, cfg, session, hand, vote, last, actionNo, felt, sound, showQr, fairness, fairnessLog, link, warning, now }
const holeCards = (hand, side) => hand.hole[side].map(cardStr);
const revealed = (s) => !!s.hand?.result?.reveal;

function publicFairness(f) {
  if (!f) return null;
  return {
    v: f.v,
    handNo: f.handNo,
    commit: f.commit,
    short: f.commit.slice(0, 12),
    outcome: f.outcome,
    board: f.revealed ? [...f.board] : null,
    holes: f.revealed && f.holes ? { team: [...f.holes.team], stan: [...f.holes.stan] } : null,
    reveal: f.revealed ? { salt: f.salt, deck: f.deck } : null,
  };
}

function publicPart(s) {
  const h = s.hand;
  const out = {
    v: 1,
    now: s.now,
    phase: s.phase,
    handNo: s.handNo,
    actionNo: s.actionNo,
    felt: s.felt,
    sound: { ...s.sound },
    showQr: !!s.showQr,
    fairness: publicFairness(s.fairness),
    hands: s.cfg && s.cfg.endMode !== 'bust' ? s.cfg.hands : null,
    betting: s.cfg?.betting ?? null,
    hasHand: !!h,
    button: h ? h.button : null,
    street: h ? h.street : null,
    board: h ? h.board.map(cardStr) : [],
    pot: h ? h.pot : 0,
    rebuys: s.session ? { ...s.session.rebuys } : { team: 0, stan: 0 },
    stacks: h ? { team: h.players.team.stack, stan: h.players.stan.stack } : (s.session ? { ...s.session.stacks } : { team: 0, stan: 0 }),
    bets: h ? { team: h.players.team.bet, stan: h.players.stan.bet } : { team: 0, stan: 0 },
    toAct: h && h.status === 'betting' ? h.toAct : null,
    holes: { team: null, stan: null }, // null = face-down
    vote: s.vote ? { endsAt: s.vote.endsAt, counts: s.vote.box.counts(), total: s.vote.box.total, options: [...s.vote.legal] } : null,
    last: s.last ? { actor: s.last.actor, action: s.last.action, amount: s.last.amount, label: s.last.label } : null,
    result: h?.result ? { reason: h.result.reason, winners: [...h.result.winners], split: h.result.split, pot: h.result.pot, reveal: h.result.reveal, desc: h.result.reveal ? { ...h.result.desc } : null, winCards: h.result.reveal && h.result.winCards ? h.result.winCards.map(cardStr) : null } : null,
    session: s.sessionEnd ? { over: true, reason: s.sessionEnd.reason, winner: s.sessionEnd.winner } : (s.session ? { over: false, reason: null, winner: null } : null), // over only once poker.js has ended it
    link: s.link || null,
  };
  if (h && revealed(s)) out.holes = { team: holeCards(h, 'team'), stan: holeCards(h, 'stan') };
  return out;
}

export function overlayView(s) {
  return publicPart(s);
}

export function teamView(s) {
  const v = publicPart(s);
  v.side = 'team';
  v.feltVars = feltVars(s.felt);
  v.me = s.hand ? holeCards(s.hand, 'team') : null;
  v.friend = !!s.friend;
  v.voteId = s.friend && s.vote ? s.vote.id : null; // the friend's POST must carry the id of the window it votes in
  v.link = null; // viewers are already on the page
  v.fairnessLog = (s.fairnessHistory || []).slice(-20).reverse().map(publicFairness);
  return v;
}

export function stanView(s) {
  const v = publicPart(s);
  v.side = 'stan';
  v.me = s.hand ? holeCards(s.hand, 'stan') : null;
  const l = s.hand && s.hand.status === 'betting' && s.hand.toAct === 'stan' ? s.hand.legal() : null;
  v.legal = l ? { actions: l.actions.slice(), callAmount: l.callAmount, raiseTo: { ...l.raiseTo } } : null;
  v.warning = s.warning || null;
  v.teamLink = s.link || null;
  v.fairnessLog = (s.fairnessHistory || []).slice(-20).reverse().map(publicFairness);
  return v;
}
