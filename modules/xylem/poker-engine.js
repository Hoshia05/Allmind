// Heads-up Texas hold'em: deck, one hand's state machine, and a session of hands. Pure (no I/O); the server is the only authority.
// Players are 'team' (the chat) and 'stan'. The button is the small blind: it acts first before the flop and last after it.
// Actions are one string vocabulary shared with the chat votes: fold check call raise raise2x raisepot allin.
//   fixed limit: raise = one fixed step (big blind before the turn, two big blinds from the turn), at most maxRaises per street,
//                 no all-in key (a short stack that can't make the full step raises all-in for less)
//   no limit:    raise = the minimum raise, raise2x = double the current bet, raisepot = a pot-sized raise, allin = everything
// A bet nobody can call goes back to its owner when the street closes, so heads-up needs no side pots.
import crypto from 'node:crypto';
import { evaluate, bestFive, describe, cardStr } from './poker-eval.js';

export const SIDES = ['team', 'stan'];
const other = (p) => (p === 'team' ? 'stan' : 'team');
const STREETS = ['preflop', 'flop', 'turn', 'river'];
const BOARD_AT = { preflop: 0, flop: 3, turn: 4, river: 5 };

export const makeDeck = () => Array.from({ length: 52 }, (_, i) => i);
// Fisher–Yates; rng(n) → integer in [0, n). Node's crypto by default.
export function shuffle(deck, rng = (n) => crypto.randomInt(n)) {
  const a = deck.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = rng(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export class Hand {
  // { stacks, button, sb, bb, betting: 'fixed'|'nolimit', maxRaises, deck }. Deal order: team ×2, stan ×2, then the board ×5.
  constructor({ stacks, button, sb, bb, betting = 'fixed', maxRaises = 4, deck }) {
    this.button = button;
    this.sb = sb;
    this.bb = bb;
    this.betting = betting === 'nolimit' ? 'nolimit' : 'fixed';
    this.maxRaises = maxRaises;
    this.hole = { team: [deck[0], deck[1]], stan: [deck[2], deck[3]] };
    this.fullBoard = deck.slice(4, 9);
    this.players = {};
    for (const p of SIDES) this.players[p] = { stack: stacks[p], bet: 0, committed: 0, folded: false, allIn: false, acted: false };
    this.street = 'preflop';
    this.status = 'betting'; // betting | runout (all-in: the board is dealt step by step) | over
    this.raises = 0;         // bets/raises this street (fixed limit cap)
    this.lastRaise = bb;     // size of the last raise this street (no-limit minimum)
    this.last = null;        // { actor, action, amount }
    this.result = null;
    this.toAct = null;
    this._post(this.button, sb);
    this._post(other(this.button), bb);
    this.toAct = this.button;
    if (!this._needs(this.button)) this._afterAction(this.button); // blinds already put somebody all-in
  }

  get board() { return this.fullBoard.slice(0, BOARD_AT[this.street]); }
  get pot() { return this.players.team.committed + this.players.stan.committed; }
  get maxBet() { return Math.max(this.players.team.bet, this.players.stan.bet); }

  _post(p, amount) {
    const pl = this.players[p];
    const a = Math.min(amount, pl.stack);
    pl.stack -= a; pl.bet += a; pl.committed += a;
    if (pl.stack === 0) pl.allIn = true;
    return a;
  }
  // does p still have a decision to make on this street?
  _needs(p) {
    const me = this.players[p];
    const opp = this.players[other(p)];
    if (me.folded || me.allIn || opp.folded) return false;
    if (opp.allIn) return me.bet < opp.bet;
    return !me.acted || me.bet !== opp.bet;
  }
  _fixedStep() { return this.street === 'turn' || this.street === 'river' ? this.bb * 2 : this.bb; }

  // the targets ("raise to" totals for this street) each raise key would reach, and the action keys now legal
  legal() {
    if (this.status !== 'betting') return null;
    const p = this.toAct;
    const me = this.players[p];
    const opp = this.players[other(p)];
    const toCall = Math.max(0, Math.min(this.maxBet - me.bet, me.stack));
    const actions = ['fold'];
    if (this.maxBet === me.bet) actions.push('check'); else actions.push('call');
    const raiseTo = {};
    const allInTo = me.bet + me.stack;
    if (!opp.allIn && allInTo > this.maxBet) {
      if (this.betting === 'fixed') {
        if (this.raises < this.maxRaises) { raiseTo.raise = Math.min(this.maxBet + this._fixedStep(), allInTo); actions.push('raise'); }
      } else {
        const minTo = this.maxBet + Math.max(this.lastRaise, this.bb);
        const call = this.maxBet - me.bet;
        const sizes = {
          raise: minTo,
          raise2x: Math.max(minTo, this.maxBet > 0 ? this.maxBet * 2 : this.bb * 2),
          raisepot: Math.max(minTo, this.maxBet + this.pot + call),
        };
        for (const [k, to] of Object.entries(sizes)) {
          if (allInTo >= minTo) { raiseTo[k] = Math.min(to, allInTo); actions.push(k); }
        }
        raiseTo.allin = allInTo;
        actions.push('allin');
      }
    }
    return { actor: p, actions, callAmount: toCall, raiseTo };
  }

  act(actor, action) {
    if (this.status !== 'betting') throw new Error('지금은 할 수 없어요');
    if (actor !== this.toAct) throw new Error('지금은 상대 차례예요 (turn)');
    const l = this.legal();
    if (!l.actions.includes(action)) throw new Error(`지금은 할 수 없는 행동이에요 (not legal): ${action}`);
    const me = this.players[actor];
    let amount = 0;
    if (action === 'fold') {
      me.folded = true;
    } else if (action === 'check') {
      me.acted = true;
    } else if (action === 'call') {
      amount = this._post(actor, this.maxBet - me.bet);
      me.acted = true;
    } else {
      const to = l.raiseTo[action];
      const prevMax = this.maxBet;
      amount = this._post(actor, to - me.bet);
      if (me.bet - prevMax >= this.lastRaise) this.lastRaise = me.bet - prevMax; // a short all-in raise doesn't reopen a bigger minimum
      this.raises++;
      me.acted = true;
      this.players[other(actor)].acted = false;
    }
    this.last = { actor, action, amount };
    this._afterAction(actor);
    return this.last;
  }

  _afterAction(actor) {
    const opp = other(actor);
    if (this.players[actor].folded) { this._returnUncalled(); return this._finish('fold', opp); }
    if (this._needs(opp)) { this.toAct = opp; return; }
    if (this._needs(actor)) { this.toAct = actor; return; }
    this._closeStreet();
  }

  // the part of a bet the other side did not match goes back, and is not part of the pot
  _returnUncalled() {
    const [a, b] = [this.players.team, this.players.stan];
    if (a.bet !== b.bet) {
      const big = a.bet > b.bet ? a : b;
      const back = Math.abs(a.bet - b.bet);
      big.bet -= back; big.committed -= back; big.stack += back;
      if (big.stack > 0) big.allIn = false;
    }
  }

  _closeStreet() {
    const [a, b] = [this.players.team, this.players.stan];
    this._returnUncalled();
    a.bet = 0; b.bet = 0; a.acted = false; b.acted = false;
    this.toAct = null;
    if (this.street === 'river') return this._showdown();
    if (a.allIn || b.allIn) { this.status = 'runout'; return; }
    this._nextStreet();
  }

  _nextStreet() {
    this.street = STREETS[STREETS.indexOf(this.street) + 1];
    this.raises = 0;
    this.lastRaise = this.bb;
    this.status = 'betting';
    this.toAct = other(this.button); // the big blind acts first after the flop
  }

  // all-in: reveal flop, turn, river one step per call (the caller paces them)
  runoutStep() {
    if (this.status !== 'runout') return;
    if (this.street === 'river') return this._showdown();
    this.street = STREETS[STREETS.indexOf(this.street) + 1];
    if (this.street === 'river') this._showdown();
  }

  _showdown() {
    this.street = 'river';
    const teamCards = [...this.hole.team, ...this.fullBoard];
    const stanCards = [...this.hole.stan, ...this.fullBoard];
    const team = evaluate(teamCards);
    const stan = evaluate(stanCards);
    const desc = { team: describe(team), stan: describe(stan) };
    const winCards = [...new Set([
      ...(team >= stan ? bestFive(teamCards) : []),
      ...(stan >= team ? bestFive(stanCards) : []),
    ])];
    if (team === stan) return this._finish('showdown', null, desc, winCards);
    this._finish('showdown', team > stan ? 'team' : 'stan', desc, winCards);
  }

  _finish(reason, winner, desc = null, winCards = null) {
    const { team, stan } = this.players;
    const pot = this.pot;
    const payouts = { team: 0, stan: 0 };
    if (winner) payouts[winner] = pot;
    else { payouts.team = team.committed; payouts.stan = stan.committed; }
    team.stack += payouts.team; stan.stack += payouts.stan;
    this.result = { reason, winners: winner ? [winner] : [...SIDES], split: !winner, payouts, pot, desc, winCards, reveal: reason === 'showdown' };
    this.status = 'over';
    this.toAct = null;
    if (reason === 'showdown') this.street = 'river';
  }

  // the dealt cards as text, for the views
  cards(p) { return this.hole[p].map(cardStr); }
}

// A session: stacks that carry over hands, the button, the hand count, and when it ends. Settings are read per hand (cfg), so a change
// made mid-hand only takes effect at the next startHand().
export class Session {
  constructor({ stack, firstButton = null, rng = (n) => crypto.randomInt(n) }) {
    this.initial = stack;
    this.stacks = { team: stack, stan: stack };
    this.rebuys = { team: 0, stan: 0 };
    this.rebought = [];
    this.rng = rng;
    this.button = firstButton || SIDES[rng(2)];
    this.handsPlayed = 0;
    this.hand = null;
    this._closed = true;
  }

  // who is ahead: chips won or lost against what each side has put in (the starting stack plus every rebuy)
  leader() {
    const net = (p) => this.stacks[p] - this.initial * (1 + this.rebuys[p]);
    const t = net('team'), s = net('stan');
    return t === s ? null : (t > s ? 'team' : 'stan');
  }

  // null while it goes on; { reason: 'bust'|'hands', winner } when it is over.
  //   'bust'   ends when one side has no chips and ignores the hand count
  //   'hands'  ends after the hand count; a side with no chips buys in again with the starting stack (rebuys)
  //   'either' ends on whichever comes first
  over(cfg) {
    const { team, stan } = this.stacks;
    if ((team <= 0 || stan <= 0) && cfg.endMode !== 'hands') return { reason: 'bust', winner: team <= 0 ? 'stan' : 'team' };
    if (cfg.endMode !== 'bust' && this.handsPlayed >= cfg.hands) return { reason: 'hands', winner: this.leader() };
    return null;
  }

  startHand(cfg, deck = shuffle(makeDeck(), this.rng)) {
    if (this.hand && !this._closed) throw new Error('이전 판이 아직 끝나지 않았어요 (unfinished)');
    if (this.over(cfg)) throw new Error('세션이 이미 끝났어요 (over)');
    this.rebought = [];
    for (const side of SIDES) {
      if (this.stacks[side] <= 0) { this.stacks[side] = this.initial; this.rebuys[side]++; this.rebought.push(side); }
    }
    if (this.hand) this.button = other(this.button);
    this._closed = false;
    this.hand = new Hand({ stacks: { ...this.stacks }, button: this.button, sb: cfg.sb, bb: cfg.bb, betting: cfg.betting, maxRaises: cfg.maxRaises, deck });
    return this.hand;
  }

  finishHand(hand) {
    if (hand !== this.hand || hand.status !== 'over') throw new Error('판이 아직 끝나지 않았어요');
    this.stacks = { team: hand.players.team.stack, stan: hand.players.stan.stack };
    this.handsPlayed++;
    this._closed = true;
  }
}
