// Xylem Jurumarble controller: engine + settings + chat votes + !벌칙 queue + donation guardrails + SSE channels.
import { JurumarbleEngine } from './jurumarble-engine.js';
import {
  defaultSettings, cleanSettings, activeBoardFor, exportPack, validateImportPack,
} from './jurumarble-settings.js';
import { parseChoice, parsePenaltyCommand, VoteBox, PenaltyQueue, resolveVote } from './jurumarble-votes.js';

const STATE_KEY = 'jurumarble';
const MAX_DONATION_QUEUE = 5;
const NOTICE_MIN_GAP_MS = 3000;
const DEFAULT_DONATION_GAP_MS = 8000;

function pickDonationEffect(message, cfg) {
  const txt = String(message || '').trim();
  const effects = cfg.effects || {};
  // Prefer explicit keyword match if the donor asked for a specific enabled effect.
  const keywordMap = [
    ['oneshot', /원샷|원 샷|oneshot/i],
    ['reroll', /다시|리롤|reroll/i],
    ['chance', /찬스|카드|chance/i],
  ];
  for (const [key, re] of keywordMap) {
    if (effects[key]?.enabled && re.test(txt)) return key;
  }
  // Fallback: highest minAmount enabled effect that the donation covers? Caller passes amount to check.
  return null;
}

function parseTargetNumber(message, maxPlayers) {
  const m = /(?:^|\s|#)([1-6])(?:\s|번|$)/.exec(String(message || ''));
  if (!m) return null;
  const n = Number(m[1]);
  return n >= 1 && n <= maxPlayers ? n - 1 : null;
}

export class Jurumarble {
  constructor({
    chat,
    pack,
    chatSender = null,
    load,
    save,
    clock = () => Date.now(),
    rng = Math.random,
    donationGapMs = DEFAULT_DONATION_GAP_MS,
    isRouletteDonation = () => false,
    log = (m) => console.log(`[jurumarble] ${m}`),
  }) {
    this.chat = chat;
    this.chatSender = chatSender;
    this.load = load;
    this.save = save;
    this.clock = clock;
    this.rng = rng;
    this.donationGapMs = Math.max(0, Number(donationGapMs) || 0);
    this.isRouletteDonation = isRouletteDonation;
    this.log = log;

    let saved = null;
    try { saved = load ? load(STATE_KEY, null) : null; } catch { saved = null; }
    try { this.settings = cleanSettings(saved || defaultSettings()); } catch { this.settings = defaultSettings(); }

    this.engine = new JurumarbleEngine({ rng: this.rng });
    this.penaltyQueue = new PenaltyQueue({ maxLen: this.settings.penaltyMaxLen });
    this.voteBox = null;
    this.voteEndsAt = 0;
    this._voteTimer = null;
    this._voteRemainingMs = 0;
    this._leftVotes = new Map(); // votes that were on screen: time left and ballots, for 되돌리기
    this._lastNoticeAt = 0;

    this.donationQueue = [];
    this.donationBusy = false;
    this.donationLastUsed = {};
    this._nextDonationAt = 0;
    this._donationTimer = null;
    this.donationStats = {
      used: 0,
      skippedOff: 0,
      skippedPaused: 0,
      skippedRoulette: 0,
      skippedCooldown: 0,
      skippedCap: 0,
      skippedQueueFull: 0,
    };

    this.ch = pack.channel(() => [['state', this.overlayView()]]);
    this.panelCh = pack.channel(() => [['state', this.panelView()]]);

    if (this.chat?.on) {
      this.chat.on('live-chat', (list) => {
        for (const m of list || []) {
          if (m.kind === 'donation') this.onDonation(m);
          else if (m.kind === 'chat') this.onChat(m);
        }
      });
    }
  }

  _persist() {
    try { this.save?.(STATE_KEY, this.settings); } catch {}
  }

  _broadcast() {
    const ov = this.overlayView();
    const pv = this.panelView();
    this.ch.send('state', ov);
    this.panelCh.send('state', pv);
  }

  _notice(text) {
    if (!this.settings.noticesEnabled || !this.chatSender?.sendChat) return;
    const now = this.clock();
    if (now - this._lastNoticeAt < NOTICE_MIN_GAP_MS) return;
    if (!(this.chatSender.configured?.() && this.chatSender.loggedIn?.())) return;
    this._lastNoticeAt = now;
    Promise.resolve(this.chatSender.sendChat(String(text).slice(0, 100))).catch(() => {});
  }

  _clearVoteTimer() {
    if (this._voteTimer) { clearTimeout(this._voteTimer); this._voteTimer = null; }
  }

  _clearDonationTimer() {
    if (this._donationTimer) { clearTimeout(this._donationTimer); this._donationTimer = null; }
  }

  _armVoteTimer(msOverride = null, keepBox = false) {
    this._clearVoteTimer();
    const s = this.engine.state;
    if (!s.activeVote) return;
    const ms = msOverride !== null
      ? Math.max(50, msOverride)
      : Math.max(5, Math.min(120, this.settings.voteSec || 20)) * 1000;
    if (!keepBox || !this.voteBox) {
      this.voteBox = new VoteBox(s.activeVote.options.map((o) => o.num));
    }
    this.voteEndsAt = this.clock() + ms;
    this._voteRemainingMs = 0;
    this._voteTimer = setTimeout(() => this.closeVote(), ms);
    this._voteTimer.unref?.();
  }

  // Call before anything that may end or replace the open vote.
  _stashVote(closing = true) {
    const s = this.engine.state;
    if (!s.activeVote || !this.voteEndsAt) return; // no vote with a running (or paused) clock
    const ms = s.phase === 'paused' ? this._voteRemainingMs : this.voteEndsAt - this.clock();
    this._leftVotes.set(JSON.stringify(s.activeVote), { ms: Math.max(0, ms), box: this.voteBox, closing });
  }

  _resetDonationCounters() {
    this._clearDonationTimer();
    this.donationQueue = [];
    this.donationBusy = false;
    this.donationLastUsed = {};
    this._nextDonationAt = 0;
    this.donationStats = {
      used: 0,
      skippedOff: 0,
      skippedPaused: 0,
      skippedRoulette: 0,
      skippedCooldown: 0,
      skippedCap: 0,
      skippedQueueFull: 0,
    };
  }

  startGame(opts = {}) {
    if (opts.players || opts.mode || opts.endCondition || opts.endValue) {
      this.settings = cleanSettings({ ...this.settings, ...opts }, this.settings);
      this._persist();
    }
    this._clearVoteTimer();
    this.voteBox = null;
    this.voteEndsAt = 0;
    this._resetDonationCounters();
    this._leftVotes.clear();
    if (this.settings.mode === 'sober') this.penaltyQueue.purgeDrinkWords();
    const board = activeBoardFor(this.settings);
    this.engine.startGame({
      players: this.settings.players,
      board,
      deck: this.settings.mode === 'sober' && Array.isArray(board.chanceDeck) ? board.chanceDeck : this.settings.chanceDeck,
      mode: this.settings.mode,
      endCondition: this.settings.endCondition,
      endValue: this.settings.endValue,
    });
    this._broadcast();
    return this.panelView();
  }

  rollDice() {
    const res = this.engine.rollDice();
    const s = this.engine.state;
    if (s.currentTile?.type === 'penalty' && !res.skipped) {
      const picks = this.penaltyQueue.pickThree(this.rng, { sober: s.mode === 'sober' });
      if (picks.length > 0) {
        this.engine.openPenaltyVote(picks);
        this._armVoteTimer();
        this._notice(`벌칙 투표 시작! !1~!${picks.length}로 골라 주세요`);
      }
    } else if (s.activeVote) {
      this._armVoteTimer();
      this._notice(`${s.activeVote.prompt}`);
    }
    this._broadcast();
    return res;
  }

  confirmTile() {
    this._stashVote();
    this._clearVoteTimer();
    this.voteBox = null;
    this.voteEndsAt = 0;
    const phase = this.engine.confirmTile();
    this._broadcast();
    return phase;
  }

  undo() {
    this._stashVote(false);
    this._clearVoteTimer();
    this.voteBox = null;
    this.voteEndsAt = 0;
    const ok = this.engine.undo();
    // undo may land in (or stay in) a vote, which needs its box and a timer again
    const s = this.engine.state;
    if (s.activeVote) {
      const was = this._leftVotes.get(JSON.stringify(s.activeVote));
      // a vote that had been closed gets at least the shortest vote length, or it would close again at once
      const ms = !was ? null : was.closing ? Math.max(5000, was.ms) : was.ms;
      this.voteBox = was?.box || null;
      this._armVoteTimer(ms, true);
      if (s.phase === 'paused') { this._voteRemainingMs = this.voteEndsAt - this.clock(); this._clearVoteTimer(); }
    }
    this._broadcast();
    return ok;
  }

  pause() {
    const ok = this.engine.pause();
    if (ok) {
      if (this.engine.state.activeVote && this.voteEndsAt > 0) {
        this._voteRemainingMs = Math.max(50, this.voteEndsAt - this.clock());
      }
      this._clearVoteTimer();
      this._clearDonationTimer();
    }
    this._broadcast();
    return ok;
  }

  resume() {
    const ok = this.engine.resume();
    if (ok) {
      if (this.engine.state.activeVote && this._voteRemainingMs > 0) {
        this._armVoteTimer(this._voteRemainingMs, true);
      }
      this._scheduleNextDonation();
    }
    this._broadcast();
    return ok;
  }

  endGame() {
    this._clearVoteTimer();
    this._clearDonationTimer();
    this.voteBox = null;
    this.voteEndsAt = 0;
    this._voteRemainingMs = 0;
    this.donationQueue = [];
    const sum = this.engine.endGame();
    this._broadcast();
    return sum;
  }

  closeVote(manualNum = null) {
    this._clearVoteTimer();
    const s = this.engine.state;
    if (!s.activeVote || s.phase === 'paused' || s.phase === 'idle' || s.phase === 'ended') return null;
    const optNums = s.activeVote.options.map((o) => o.num);
    const chosen = manualNum !== null
      ? Number(manualNum)
      : resolveVote(this.voteBox?.counts() || {}, optNums, this.rng);
    const kind = s.activeVote.kind;
    this._stashVote();
    this.voteBox = null;
    this.voteEndsAt = 0;
    this._voteRemainingMs = 0;
    if (kind === 'penalty') this.engine.resolvePenalty(chosen);
    else this.engine.resolvePick(Math.max(0, chosen - 1));
    this._broadcast();
    return chosen;
  }

  vetoPenalty() {
    this._stashVote();
    this._clearVoteTimer();
    this.voteBox = null;
    this.voteEndsAt = 0;
    const txt = this.engine.vetoPenalty();
    this._broadcast();
    return txt;
  }

  usePass(playerIdx) {
    const ok = this.engine.usePass(playerIdx);
    this._broadcast();
    return ok;
  }

  removePenalty(id) {
    const ok = this.penaltyQueue.remove(id);
    this._broadcast();
    return ok;
  }

  clearPenalties() {
    this.penaltyQueue.clear();
    this._broadcast();
  }

  setDonationPaused(paused) {
    this.settings.donationEffects.paused = !!paused;
    if (this.settings.donationEffects.paused) this._clearDonationTimer();
    else this._scheduleNextDonation();
    this._persist();
    this._broadcast();
    return this.settings.donationEffects.paused;
  }

  updateSettings(input) {
    this.settings = cleanSettings(input, this.settings);
    this.penaltyQueue.maxLen = this.settings.penaltyMaxLen;
    this._persist();
    this._broadcast();
    return this.settings;
  }

  importBoardJson(data) {
    const res = validateImportPack(data);
    if (!res.ok) throw new Error(res.errors[0]);
    const patch = { ...this.settings, mode: 'custom' };
    if (res.board) patch.customBoard = res.board;
    if (res.chanceDeck) patch.chanceDeck = res.chanceDeck;
    this.settings = cleanSettings(patch, this.settings);
    this._persist();
    this._broadcast();
    return this.settings;
  }

  exportBoardJson() {
    return exportPack(this.settings);
  }

  onChat(m) {
    if (!this.settings.chatEnabled) return;
    const s = this.engine.state;
    if (s.phase === 'idle' || s.phase === 'ended' || s.phase === 'paused') return;

    const text = String(m.text || '');
    const uid = m.uid || m.nick || '';

    // 1) Penalty queue suggestion
    const penaltyText = parsePenaltyCommand(text);
    if (penaltyText !== null) {
      const r = this.penaltyQueue.add(uid, m.nick, penaltyText, this.clock(), { sober: s.mode === 'sober' });
      if (r.ok) this._broadcast();
      return;
    }

    // 2) Active chat vote (!1–!6 or !1–!3)
    if (s.activeVote && this.voteBox) {
      const choice = parseChoice(text, s.activeVote.options.length);
      if (choice !== null && this.voteBox.cast(uid, choice)) {
        this._broadcast();
      }
    }
  }

  onDonation(d) {
    const cfg = this.settings.donationEffects;
    const s = this.engine.state;

    if (!cfg.enabled) { this.donationStats.skippedOff += 1; return { ok: false, reason: 'off' }; }
    if (cfg.paused || s.phase === 'idle' || s.phase === 'ended' || s.phase === 'paused') {
      this.donationStats.skippedPaused += 1;
      return { ok: false, reason: 'paused' };
    }
    // Critical rule: roulette-matched donations stay roulette spins, never also a board effect.
    if (this.isRouletteDonation(d)) {
      this.donationStats.skippedRoulette += 1;
      return { ok: false, reason: 'roulette' };
    }

    const amount = Number(d.amount) || 0;
    const donorText = String(d.text ?? d.message ?? '');
    let effect = pickDonationEffect(donorText, cfg);
    if (!effect) {
      const candidates = ['oneshot', 'reroll', 'chance']
        .filter((k) => cfg.effects[k]?.enabled && amount >= cfg.effects[k].minAmount)
        .sort((a, b) => cfg.effects[b].minAmount - cfg.effects[a].minAmount);
      effect = candidates[0] || null;
    }
    if (!effect || !cfg.effects[effect]?.enabled || amount < cfg.effects[effect].minAmount) {
      return { ok: false, reason: 'no-effect' };
    }

    if (this.donationQueue.length >= MAX_DONATION_QUEUE) {
      this.donationStats.skippedQueueFull += 1;
      return { ok: false, reason: 'queue-full' };
    }

    this.donationQueue.push({
      effect,
      amount,
      donorNick: String(d.nick || '익명').slice(0, 24),
      text: donorText,
      at: this.clock(),
    });
    return this._drainDonationQueue();
  }

  _scheduleNextDonation() {
    this._clearDonationTimer();
    if (!this.donationQueue.length) return;
    const s = this.engine.state;
    if (this.settings.donationEffects.paused || s.phase === 'paused' || s.phase === 'idle' || s.phase === 'ended') return;
    const waitMs = Math.max(50, this._nextDonationAt - this.clock());
    this._donationTimer = setTimeout(() => {
      this._donationTimer = null;
      this._drainDonationQueue();
    }, waitMs);
    this._donationTimer.unref?.();
  }

  _drainDonationQueue() {
    if (this.donationBusy || !this.donationQueue.length) return { ok: false, reason: 'busy-or-empty' };
    const cfgNow = this.settings.donationEffects;
    const sNow = this.engine.state;
    const nowCheck = this.clock();
    if (!cfgNow.enabled) { this.donationQueue = []; this.donationStats.skippedOff += 1; return { ok: false, reason: 'off' }; }
    if (cfgNow.paused || sNow.phase === 'idle' || sNow.phase === 'ended' || sNow.phase === 'paused') {
      this.donationStats.skippedPaused += 1;
      return { ok: false, reason: 'paused' };
    }
    if (this._nextDonationAt > 0 && nowCheck < this._nextDonationAt) {
      this._scheduleNextDonation();
      return { ok: false, reason: 'queued' };
    }

    this.donationBusy = true;
    let lastResult = { ok: false, reason: 'empty' };
    try {
      while (this.donationQueue.length) {
        const job = this.donationQueue.shift();
        const cfg = this.settings.donationEffects;
        const s = this.engine.state;
        const now = this.clock();

        if (!cfg.enabled) { this.donationStats.skippedOff += 1; lastResult = { ok: false, reason: 'off' }; continue; }
        if (cfg.paused || s.phase === 'idle' || s.phase === 'ended' || s.phase === 'paused') {
          this.donationStats.skippedPaused += 1;
          lastResult = { ok: false, reason: 'paused' };
          continue;
        }
        if (this.donationStats.used >= cfg.maxPerGame) {
          this.donationStats.skippedCap += 1;
          lastResult = { ok: false, reason: 'cap' };
          continue;
        }
        const eCfg = cfg.effects[job.effect];
        const lastAt = this.donationLastUsed[job.effect] || 0;
        if (lastAt && now - lastAt < eCfg.cooldownSec * 1000) {
          this.donationStats.skippedCooldown += 1;
          lastResult = { ok: false, reason: 'cooldown' };
          continue;
        }

        // Guest targeting guardrail: unless explicitly allowed, oneshot always targets Stan (index 0).
        let targetIdx = 0;
        if (job.effect === 'oneshot' && cfg.allowGuestTarget) {
          const parsed = parseTargetNumber(job.text, s.players.length);
          targetIdx = parsed === null ? 0 : parsed;
        }

        const hadVote = !!s.activeVote;
        const prevVote = s.activeVote;
        this._stashVote();
        const applied = this.engine.applyDonationEffect({
          effect: job.effect,
          donorNick: job.donorNick,
          targetPlayerIdx: targetIdx,
        });
        if (applied.ok) {
          this.donationStats.used += 1;
          this.donationLastUsed[job.effect] = now;
          this._nextDonationAt = now + this.donationGapMs;
          if (s.activeVote) {
            if (!hadVote || s.activeVote !== prevVote) this._armVoteTimer();
          } else if (hadVote) {
            this._clearVoteTimer();
            this.voteBox = null;
            this.voteEndsAt = 0;
            this._voteRemainingMs = 0;
          }
          this._notice(applied.msg);
          this.log(`donation effect ${job.effect} by ${job.donorNick} -> target=${targetIdx}`);
          this._broadcast();
          lastResult = applied;
          // Resolve at most ONE effect at a time; hold remaining queued jobs until gap passes.
          if (this.donationQueue.length) this._scheduleNextDonation();
          break;
        }
        lastResult = applied;
      }
    } finally {
      this.donationBusy = false;
    }
    return lastResult;
  }

  overlayView() {
    const s = this.engine.state;
    const vote = s.activeVote
      ? {
          kind: s.activeVote.kind,
          prompt: s.activeVote.prompt,
          endsAt: this.voteEndsAt,
          ...(s.phase === 'paused' ? { leftMs: this._voteRemainingMs } : {}),
          total: this.voteBox?.total || 0,
          counts: this.voteBox?.counts() || {},
          options: s.activeVote.options,
        }
      : null;
    return {
      v: 1,
      fx: this.settings.fx,
      phase: s.phase,
      mode: s.mode,
      endCondition: s.endCondition,
      endValue: s.endValue,
      round: s.round,
      turnIndex: s.turnIndex,
      pendingBonusRoll: s.pendingBonusRoll,
      penaltyMultiplier: s.penaltyMultiplier,
      board: s.board,
      players: s.players,
      lastRoll: s.lastRoll,
      currentTile: s.currentTile,
      currentCard: s.currentCard,
      activeBanner: s.activeBanner,
      vote,
      summary: s.phase === 'ended' ? this.engine.summary() : null,
      now: this.clock(),
    };
  }

  panelView() {
    return {
      overlay: this.overlayView(),
      settings: this.settings,
      canUndo: this.engine.undoStack.length > 0,
      penaltyQueue: this.penaltyQueue.list(),
      donationStats: { ...this.donationStats, pending: this.donationQueue.length },
      eventLog: [...this.engine.state.eventLog].reverse(),
      overlays: this.ch.size,
    };
  }

  status() {
    return {
      phase: this.engine.state.phase,
      mode: this.engine.state.mode,
      round: this.engine.state.round,
      players: this.engine.state.players.length,
      overlays: this.ch.size,
      fx: this.settings.fx,
      donationEnabled: this.settings.donationEffects.enabled,
    };
  }

  dispose() {
    this._clearVoteTimer();
    this._clearDonationTimer();
  }
}
