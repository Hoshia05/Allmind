// Pure seeded game engine for Xylem Jurumarble (주루마블판).
// Zero I/O, zero timers, deterministic when an rng function is injected.

const BOARD_LEN = 28;
const MAX_UNDO = 20;

const AMOUNT_LABEL = { sip: '한 모금', glass: '한 잔', shot: '원샷' };

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function shuffle(arr, rng) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const idx = Math.max(0, Math.min(i, j));
    [out[i], out[idx]] = [out[idx], out[i]];
  }
  return out;
}

function rollDie(rng) {
  const n = Math.floor(rng() * 6) + 1;
  return Math.max(1, Math.min(6, n));
}

export class JurumarbleEngine {
  constructor({ rng = Math.random } = {}) {
    this.rng = rng;
    this.undoStack = [];
    this.state = this._idleState();
  }

  _idleState() {
    return {
      phase: 'idle', // idle | rolling | tile_result | vote_pick | vote_penalty | paused | ended
      resumePhase: null,
      mode: 'mixed', // mixed | sober | custom
      endCondition: 'manual', // manual | laps | rounds
      endValue: 3,
      board: null,
      players: [],
      turnIndex: 0,
      round: 1,
      turnsTakenInRound: 0,
      doublesStreak: 0,
      pendingBonusRoll: false,
      keepBonusRoll: false,
      returnToRollingAfterVote: false,
      penaltyMultiplier: 1,
      lastRoll: null, // { d1, d2, sum, double, fromPos, toPos, wrapped, sentToRest, seq }
      rollSeq: 0,
      currentTile: null,
      currentCard: null,
      cardSeq: 0,
      deck: [],
      discard: [],
      activeVote: null, // { kind: 'pick'|'penalty', prompt, options: [{ num, id, label, playerIdx? }] }
      activeBanner: null, // { text, tone, kind, atSeq }
      bannerSeq: 0,
      eventLog: [], // latest 30 short Korean event strings
      deckSource: [],
    };
  }

  _pushUndo() {
    this.undoStack.push(clone(this.state));
    if (this.undoStack.length > MAX_UNDO) this.undoStack.shift();
  }

  _log(text) {
    this.state.eventLog.push(text);
    if (this.state.eventLog.length > 30) this.state.eventLog.shift();
  }

  _banner(text, tone = 'info', kind = 'info') {
    this.state.bannerSeq += 1;
    this.state.activeBanner = { text, tone, kind, seq: this.state.bannerSeq };
  }

  startGame({ players, board, deck, mode = 'mixed', endCondition = 'manual', endValue = 3 }) {
    if (!Array.isArray(players) || players.length < 2 || players.length > 6) {
      throw new Error('참가자는 2~6명이어야 합니다.');
    }
    if (!board || !Array.isArray(board.tiles) || board.tiles.length !== BOARD_LEN) {
      throw new Error('보드는 28칸이어야 합니다.');
    }
    this.undoStack = [];
    this.state = {
      ...this._idleState(),
      phase: 'rolling',
      mode,
      endCondition,
      endValue: Math.max(1, Number(endValue) || 3),
      board: clone(board),
      deckSource: clone(deck || []),
      deck: shuffle(clone(deck || []), this.rng),
      discard: [],
      players: players.map((p, i) => ({
        id: String(p.id || `p${i + 1}`),
        name: String(p.name || `참가자 ${i + 1}`),
        color: p.color || '#ff6b6b',
        pos: 0,
        laps: 0,
        skipTurns: 0,
        passes: 0,
        drinks: 0,
        shots: 0,
        missions: 0,
        penalties: 0,
      })),
    };
    this._log(`게임 시작! (${mode === 'sober' ? '무알콜' : mode === 'custom' ? '커스텀' : '혼합'})`);
    this._banner(`${this.state.players[0].name}님부터 출발!`, 'info', 'start');
    return this.state;
  }

  currentPlayer() {
    return this.state.players[this.state.turnIndex] || null;
  }

  rollDice() {
    const s = this.state;
    if (s.phase !== 'rolling') throw new Error('지금은 주사위를 굴릴 수 없습니다.');
    this._pushUndo();

    const p = s.players[s.turnIndex];
    if (!p) throw new Error('참가자가 없습니다.');

    if (p.skipTurns > 0) {
      p.skipTurns -= 1;
      s.pendingBonusRoll = false;
      s.keepBonusRoll = false;
      s.returnToRollingAfterVote = false;
      s.doublesStreak = 0;
      const msg = `${p.name}님 휴게소 휴식으로 이번 턴을 쉽니다.`;
      this._log(msg);
      this._banner(msg, 'muted', 'skip');
      s.currentTile = s.board.tiles[p.pos];
      s.phase = 'tile_result';
      return { skipped: true };
    }

    const d1 = rollDie(this.rng);
    const d2 = rollDie(this.rng);
    const sum = d1 + d2;
    const isDouble = d1 === d2;
    s.rollSeq += 1;
    s.penaltyMultiplier = 1;
    s.currentCard = null;
    s.activeVote = null;

    if (isDouble) s.doublesStreak += 1;
    else s.doublesStreak = 0;

    // 3rd consecutive double -> straight to rest (index 7), skip 1 turn, no bonus roll.
    if (s.doublesStreak >= 3) {
      const fromPos = p.pos;
      p.pos = 7;
      p.skipTurns = 1;
      s.doublesStreak = 0;
      s.pendingBonusRoll = false;
      s.keepBonusRoll = false;
      s.returnToRollingAfterVote = false;
      s.lastRoll = { d1, d2, sum, double: true, fromPos, toPos: 7, wrapped: false, sentToRest: true, seq: s.rollSeq };
      s.currentTile = clone(s.board.tiles[7]);
      const msg = `${p.name}님 더블 3연속! 휴게소로 직행합니다.`;
      this._log(msg);
      this._banner(msg, 'warn', 'rest');
      s.phase = 'tile_result';
      return { ...s.lastRoll };
    }

    const fromPos = p.pos;
    const rawNext = fromPos + sum;
    const wrapped = rawNext >= BOARD_LEN;
    const toPos = rawNext % BOARD_LEN;
    p.pos = toPos;
    s.pendingBonusRoll = isDouble || !!s.keepBonusRoll;
    s.keepBonusRoll = false;

    if (wrapped) {
      p.laps += 1;
      if (s.mode === 'sober') {
        for (const pl of s.players) pl.missions += 1;
        this._log(`${p.name}님 출발선 통과! 다 같이 건배 미션!`);
      } else {
        for (const pl of s.players) pl.drinks += 1;
        this._log(`${p.name}님 출발선 통과! 다 같이 건배 한 모금!`);
      }
    }

    s.lastRoll = { d1, d2, sum, double: isDouble, fromPos, toPos, wrapped, sentToRest: false, seq: s.rollSeq };
    const tile = clone(s.board.tiles[toPos]);
    s.currentTile = tile;
    this._log(`${p.name}님 ${d1}+${d2}=${sum}${isDouble ? ' (더블!)' : ''} → [${tile.label}]`);
    this._applyTile(tile, p);
    return { ...s.lastRoll };
  }

  _applyDrinkTo(player, amount = 'sip', mult = 1) {
    if (this.state.mode === 'sober') {
      player.missions += mult;
      return;
    }
    player.drinks += mult;
    if (amount === 'shot') player.shots += mult;
  }

  _applyTile(tile, p) {
    const s = this.state;
    const idx = s.turnIndex;
    const n = s.players.length;
    const mult = s.penaltyMultiplier || 1;

    switch (tile.type) {
      case 'start':
        this._banner(
          s.mode === 'sober' ? `${p.name}님 출발 칸 도착! 다 같이 인사!` : `${p.name}님 출발 칸 도착! 다 같이 건배!`,
          'good', 'start',
        );
        s.phase = 'tile_result';
        break;
      case 'rest':
        p.skipTurns += 1;
        s.pendingBonusRoll = false;
        this._banner(`${p.name}님 휴게소 도착! 다음 턴 1회 휴식.`, 'warn', 'rest');
        s.phase = 'tile_result';
        break;
      case 'oneshot':
        s.penaltyMultiplier = 2;
        this._banner(
          s.mode === 'sober' ? `${p.name}님 벌칙두배 구역! 벌칙 2배!` : `${p.name}님 원샷 구역! 벌칙 2배!`,
          'danger', 'oneshot',
        );
        s.phase = 'tile_result';
        break;
      case 'blank':
        this._banner(`${p.name}님 잠시 쉬어 갑니다.`, 'muted', 'blank');
        s.phase = 'tile_result';
        break;
      case 'mission':
        p.missions += 1;
        this._banner(`${p.name}님 미션: ${tile.text}`, 'info', 'mission');
        s.phase = 'tile_result';
        break;
      case 'drink': {
        const amt = tile.amount || 'sip';
        const tgt = tile.target || 'self';
        if (tgt === 'pick') {
          this._openPickVote(`${p.name}님 지목 마시기 (${AMOUNT_LABEL[amt] || '한 모금'})`);
          return;
        }
        if (tgt === 'all') {
          for (const pl of s.players) this._applyDrinkTo(pl, amt, mult);
          this._banner(`전원 ${AMOUNT_LABEL[amt] || '한 모금'}!`, 'accent', 'drink');
        } else if (tgt === 'left') {
          const target = s.players[(idx - 1 + n) % n];
          this._applyDrinkTo(target, amt, mult);
          this._banner(`${target.name}님 ${AMOUNT_LABEL[amt] || '한 모금'}!`, 'accent', 'drink');
        } else if (tgt === 'right') {
          const target = s.players[(idx + 1) % n];
          this._applyDrinkTo(target, amt, mult);
          this._banner(`${target.name}님 ${AMOUNT_LABEL[amt] || '한 모금'}!`, 'accent', 'drink');
        } else {
          this._applyDrinkTo(p, amt, mult);
          this._banner(`${p.name}님 ${AMOUNT_LABEL[amt] || '한 모금'}!`, 'accent', 'drink');
        }
        s.phase = 'tile_result';
        break;
      }
      case 'pick':
        this._openPickVote(`${p.name}님 지목 타임! !1~!${s.players.length}로 투표`);
        break;
      case 'penalty':
        p.penalties += 1;
        this._banner(`${p.name}님 벌칙: ${tile.text}`, 'danger', 'penalty');
        s.phase = 'tile_result';
        break;
      case 'chance':
        this.drawChanceCard();
        break;
      default:
        s.phase = 'tile_result';
        break;
    }
  }

  _openPickVote(prompt) {
    const s = this.state;
    s.activeVote = {
      kind: 'pick',
      prompt,
      options: s.players.map((pl, i) => ({ num: i + 1, id: pl.id, label: pl.name, color: pl.color, playerIdx: i })),
    };
    s.phase = 'vote_pick';
  }

  openPenaltyVote(suggestions) {
    const s = this.state;
    const p = this.currentPlayer();
    if (!p || !Array.isArray(suggestions) || suggestions.length === 0) return false;
    s.activeVote = {
      kind: 'penalty',
      prompt: `${p.name}님 벌칙 투표! !1~!${suggestions.length}`,
      options: suggestions.slice(0, 3).map((sg, i) => ({
        num: i + 1,
        id: sg.id,
        label: sg.text,
        nick: sg.nick,
      })),
    };
    s.phase = 'vote_penalty';
    return true;
  }

  resolvePick(playerIdx) {
    const s = this.state;
    if (s.phase === 'paused' || s.phase === 'idle' || s.phase === 'ended') return null;
    const idx = Math.max(0, Math.min(s.players.length - 1, Number(playerIdx) || 0));
    const target = s.players[idx];
    if (!target) throw new Error('대상을 찾을 수 없습니다.');

    if (s.currentCard?.effect?.kind === 'swap') {
      const cur = s.players[s.turnIndex];
      const tmp = cur.pos;
      cur.pos = target.pos;
      target.pos = tmp;
      const msg = `${cur.name}님과 ${target.name}님 자리 바꾸기!`;
      this._log(msg);
      this._banner(msg, 'accent', 'chance');
    } else if (s.currentTile?.type === 'drink') {
      this._applyDrinkTo(target, s.currentTile.amount || 'sip', s.penaltyMultiplier || 1);
      const msg = `${target.name}님 지목 당첨! (${AMOUNT_LABEL[s.currentTile.amount] || '한 모금'})`;
      this._log(msg);
      this._banner(msg, 'accent', 'drink');
    } else {
      target.missions += 1;
      const msg = `${target.name}님 지목 당첨!`;
      this._log(msg);
      this._banner(msg, 'accent', 'pick');
    }
    s.activeVote = null;
    if (s.returnToRollingAfterVote) {
      s.returnToRollingAfterVote = false;
      s.phase = 'rolling';
    } else {
      s.phase = 'tile_result';
    }
    return target;
  }

  resolvePenalty(choiceNum) {
    const s = this.state;
    if (s.phase === 'paused' || s.phase === 'idle' || s.phase === 'ended') return null;
    if (s.phase !== 'vote_penalty' || !s.activeVote) return null;
    const opt = s.activeVote.options.find((o) => o.num === Number(choiceNum)) || s.activeVote.options[0];
    const p = this.currentPlayer();
    const text = opt ? opt.label : s.currentTile?.text || '벌칙 수행!';
    if (s.currentTile) s.currentTile.text = text;
    this._log(`${p?.name || ''}님 벌칙 확정: ${text}`);
    this._banner(`벌칙 확정: ${text}`, 'danger', 'penalty');
    s.activeVote = null;
    s.phase = 'tile_result';
    return opt;
  }

  vetoPenalty() {
    const s = this.state;
    const fallbackText = s.board?.tiles[s.players[s.turnIndex]?.pos || 0]?.text || '가벼운 응원 멘트 하기!';
    if (s.currentTile) s.currentTile.text = fallbackText;
    s.activeVote = null;
    s.phase = 'tile_result';
    this._log(`벌칙 변경됨: ${fallbackText}`);
    this._banner(`다른 벌칙: ${fallbackText}`, 'info', 'penalty');
    return fallbackText;
  }

  usePass(playerIdx = this.state.turnIndex) {
    const p = this.state.players[playerIdx];
    if (!p || p.passes <= 0) return false;
    this._pushUndo();
    p.passes -= 1;
    this._log(`${p.name}님 면제권 사용! (남은 면제권 ${p.passes}장)`);
    this._banner(`${p.name}님 면제권 발동!`, 'good', 'pass');
    return true;
  }

  drawChanceCard() {
    const s = this.state;
    const p = s.players[s.turnIndex];
    if (!p) throw new Error('참가자가 없습니다.');
    if (s.deck.length === 0) {
      const refill = s.discard.length ? s.discard : clone(s.deckSource);
      s.deck = shuffle(refill, this.rng);
      s.discard = [];
    }
    if (s.deck.length === 0) {
      this._banner('찬스 카드가 비어 있습니다.', 'muted', 'chance');
      s.activeVote = null;
      s.phase = 'tile_result';
      return null;
    }
    const card = s.deck.shift();
    s.discard.push(card);
    s.cardSeq += 1;
    s.currentCard = { ...clone(card), seq: s.cardSeq };
    const text = s.mode === 'sober' && card.soberText ? card.soberText : card.text;
    s.currentCard.displayText = text;
    this._log(`찬스: ${text}`);

    s.activeVote = null;
    const eff = card.effect || {};
    if (eff.kind === 'pass') {
      p.passes += 1;
      this._banner(`${p.name}님 면제권 획득!`, 'good', 'chance');
      s.phase = 'tile_result';
    } else if (eff.kind === 'move') {
      const nextRaw = p.pos + eff.steps;
      const wrapped = nextRaw >= BOARD_LEN;
      p.pos = ((nextRaw % BOARD_LEN) + BOARD_LEN) % BOARD_LEN;
      if (wrapped) {
        p.laps += 1;
        for (const pl of s.players) this._applyDrinkTo(pl, 'sip', 1);
      }
      this._banner(`찬스 이동! ${p.name}님 → [${s.board.tiles[p.pos].label}]`, 'info', 'chance');
      s.phase = 'tile_result';
    } else if (eff.kind === 'goto') {
      p.pos = Math.max(0, Math.min(BOARD_LEN - 1, eff.index));
      if (p.pos === 7) {
        p.skipTurns += 1;
        s.pendingBonusRoll = false;
      }
      this._banner(`찬스! ${p.name}님 → [${s.board.tiles[p.pos].label}]`, 'info', 'chance');
      s.phase = 'tile_result';
    } else if (eff.kind === 'allDrink') {
      for (const pl of s.players) this._applyDrinkTo(pl, eff.amount || 'sip', 1);
      this._banner(`찬스! ${text}`, 'accent', 'chance');
      s.phase = 'tile_result';
    } else if (eff.kind === 'mission') {
      p.missions += 1;
      this._banner(`미션 찬스! ${p.name}님: ${text}`, 'good', 'mission');
      s.phase = 'tile_result';
    } else if (eff.kind === 'swap') {
      this._openPickVote(`${p.name}님 자리 바꾸기 대상 선택!`);
    } else if (eff.kind === 'pick') {
      this._openPickVote(`${p.name}님 찬스 지목! !1~!${s.players.length}`);
    } else {
      this._banner(`찬스! ${text}`, 'info', 'chance');
      s.phase = 'tile_result';
    }
    return s.currentCard;
  }

  confirmTile() {
    const s = this.state;
    if (s.phase !== 'tile_result') return s.phase;

    // End condition check (laps)
    if (s.endCondition === 'laps' && s.players.some((p) => p.laps >= s.endValue)) {
      this.endGame();
      return s.phase;
    }

    if (s.pendingBonusRoll) {
      s.pendingBonusRoll = false;
      s.activeVote = null;
      s.phase = 'rolling';
      const p = this.currentPlayer();
      this._banner(`${p.name}님 더블 보너스! 한 번 더!`, 'good', 'double');
      return s.phase;
    }

    s.activeVote = null;
    s.keepBonusRoll = false;
    s.returnToRollingAfterVote = false;
    s.turnIndex = (s.turnIndex + 1) % s.players.length;
    s.turnsTakenInRound += 1;
    if (s.turnsTakenInRound >= s.players.length) {
      s.turnsTakenInRound = 0;
      if (s.endCondition === 'rounds' && s.round >= s.endValue) {
        this.endGame();
        return s.phase;
      }
      s.round += 1;
    }
    s.phase = 'rolling';
    return s.phase;
  }

  applyDonationEffect({ effect, donorNick = '익명', targetPlayerIdx = 0 }) {
    const s = this.state;
    if (s.phase === 'idle' || s.phase === 'ended' || s.phase === 'paused') return { ok: false, reason: 'inactive' };
    this._pushUndo();
    const cur = this.currentPlayer();
    if (effect === 'reroll') {
      if (s.phase === 'rolling') {
        s.keepBonusRoll = true;
      } else {
        s.pendingBonusRoll = true;
        s.activeVote = null;
        s.phase = 'rolling';
      }
      const msg = `후원(${donorNick})! ${cur?.name || ''}님 다시 굴리기!`;
      this._log(msg);
      this._banner(msg, 'accent', 'donation');
      return { ok: true, msg };
    }
    if (effect === 'oneshot') {
      const idx = Math.max(0, Math.min(s.players.length - 1, Number(targetPlayerIdx) || 0));
      const tgt = s.players[idx];
      this._applyDrinkTo(tgt, 'shot', 1);
      const label = s.mode === 'sober' ? '미션 지정' : '원샷 지정';
      const msg = `후원(${donorNick})! ${tgt.name}님 ${label}!`;
      this._log(msg);
      this._banner(msg, s.mode === 'sober' ? 'good' : 'danger', 'donation');
      return { ok: true, msg, target: tgt.name };
    }
    if (effect === 'chance') {
      const wasRolling = s.phase === 'rolling';
      const card = this.drawChanceCard();
      if (wasRolling) {
        if (s.activeVote) s.returnToRollingAfterVote = true;
        else s.phase = 'rolling';
      }
      const msg = `후원(${donorNick})! 찬스 카드 발동!`;
      this._log(msg);
      if (!s.activeVote) this._banner(msg, 'accent', 'donation');
      return { ok: true, msg, card };
    }
    return { ok: false, reason: 'unknown' };
  }

  undo() {
    if (!this.undoStack.length) return false;
    if (this.state.phase === 'ended') return false;
    const wasPaused = this.state.phase === 'paused';
    this.state = this.undoStack.pop();
    if (wasPaused) {
      this.state.resumePhase = this.state.phase === 'paused' ? (this.state.resumePhase || 'rolling') : this.state.phase;
      this.state.phase = 'paused';
    }
    return true;
  }

  pause() {
    if (this.state.phase === 'idle' || this.state.phase === 'ended' || this.state.phase === 'paused') return false;
    this.state.resumePhase = this.state.phase;
    this.state.phase = 'paused';
    this._banner('게임 일시정지', 'muted', 'pause');
    return true;
  }

  resume() {
    if (this.state.phase !== 'paused') return false;
    this.state.phase = this.state.resumePhase || 'rolling';
    this.state.resumePhase = null;
    this._banner('게임 재개!', 'info', 'resume');
    return true;
  }

  endGame() {
    this.state.phase = 'ended';
    this.state.activeVote = null;
    this._banner('게임 종료! 최종 기록을 확인하세요.', 'good', 'end');
    this._log('게임 종료!');
    return this.summary();
  }

  summary() {
    return {
      mode: this.state.mode,
      round: this.state.round,
      players: this.state.players.map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        laps: p.laps,
        drinks: p.drinks,
        shots: p.shots,
        missions: p.missions,
        penalties: p.penalties,
        passes: p.passes,
      })),
    };
  }
}
