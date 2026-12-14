// Xylem poker, Phase 1 — chat (one team, deciding by vote) against Stan, heads-up Texas hold'em, play money only.
// The server decides everything; the overlay, the team page and Stan's panel only draw what their serializer (poker-views.js) hands them.
//   session: start → hands (blinds, streets, votes) → session end (N hands / bust / whichever first) → the public page closes
//   chat's turn = a vote window (!체크 !콜 !레이즈 !폴드, in no-limit also !레이즈 2배 / 팟 and !올인); Stan acts with buttons in his panel
//   settings are read per hand, so a change applies from the next hand
import { Session, makeDeck, shuffle } from './poker-engine.js';
import { parseVote, VoteBox, resolveVote } from './poker-votes.js';
import { PokerStore, clean } from './poker-settings.js';
import { overlayView, teamView, stanView, actionLabel, whoLabel } from './poker-views.js';
import { cardStr } from './poker-eval.js';
import { fairnessPreimage } from '../../public/xylem/poker-fairness.js';
import crypto from 'node:crypto';
import { readAsset } from './host.js';

const DELAYS = { between: 8000, runout: 1800, end: 20000, notice: 3000, state: 120, page: 1000 };
const NOTICE_QUEUE = 6;
const FRIEND_UID = '\u0000friend';
const LINK_MAX = 100; // chat's message limit (src/chzzkopen.js sendChat)

const realClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };

export class Poker {
  constructor({ chat, pack, chatSender = null, tts = null, soundboard = null, publicPage = null, clock = realClock, deal = null, makeSalt = null, firstButton = null, delays = {}, log = () => {} }) {
    this.chat = chat;
    this.chatSender = chatSender;
    this.tts = tts;
    this.soundboard = soundboard;
    this.publicPage = publicPage;
    this.clock = clock;
    this.delays = { ...DELAYS, ...delays };
    this.log = log;
    this.deal = deal || (() => shuffle(makeDeck()));
    this.makeSalt = makeSalt || (() => crypto.randomBytes(32).toString('hex'));
    this.firstButton = firstButton;
    this.store = new PokerStore();
    this.phase = 'idle'; // idle | hand | between | ended
    this.session = null;
    this.hand = null;
    this.handNo = 0;
    this.cfg = null;          // the settings the running hand was dealt with
    this.vote = null;         // { id, box, legal, endsAt }
    this.last = null;         // the last action, for the overlay
    this.actionNo = 0;        // public actions this session: the overlay tells a new action from a missed one
    this.sessionEnd = null;   // { reason, winner } once the session is over
    this.fairness = null;
    this.fairnessHistory = [];
    this.pageInfo = null;     // { token, base, port } while the public listener is open
    this.warning = null;
    this.timers = { vote: null, runout: null, next: null, end: null, state: null, notice: null, page: null };
    this.pageSentAt = -Infinity; // when the team page was last sent a state, and what it was (without the clock)
    this.pageSent = null;
    this.noticeQueue = [];
    this.lastNoticeAt = -Infinity;
    this.starting = false;
    this.pageOp = Promise.resolve(); // team-page open/close work, one at a time
    this.ch = pack.channel(() => [['state', this.overlayView()]]);        // the overlay (public view only)
    this.stanCh = pack.channel(() => [['state', this.stanView()]]);       // Stan's panel (dashboard side, PIN-protected route)
    chat.on('live-chat', (list) => { for (const m of list) this._onChat(m); });
  }

  // ---------- settings (applied from the next hand) ----------
  get settings() { return this.store.settings; }
  updateSettings(input) { const s = this.store.update(input); this._settingsChanged(); return s; }
  setPublicUrl(v) {
    const before = this.store.publicUrl;
    const u = this.store.setPublicUrl(v);
    if (this.pageInfo && u && u !== before) { this.warning = null; this._announceLink(); }
    this._changed();
    return u;
  }
  loadPreset(name) { const s = this.store.loadPreset(name); this._settingsChanged(); return s; }
  // rules apply from the next hand, but the team-page switch controls a running session at once
  _settingsChanged() {
    if (this._alive()) this._syncPage();
    this._changed();
  }
  _alive() { return this.phase === 'hand' || this.phase === 'between'; }
  pageIdle() { return this.pageOp; }

  // ---------- views ----------
  get friendOn() { return !!(this.settings.friendTest && this.pageInfo); }
  get link() {
    return this._alive() && this.settings.teamPage && this.pageInfo && this.store.publicUrl
      ? `${this.store.publicUrl}${this.pageInfo.base}`
      : null;
  }
  _snap() {
    return { phase: this.phase, handNo: this.handNo, cfg: this.cfg, session: this.session, hand: this.hand, vote: this.vote, last: this.last, actionNo: this.actionNo, felt: this.settings.felt, sound: this.settings.sound, showQr: this.settings.showQr, fairness: this.fairness, fairnessHistory: this.fairnessHistory, sessionEnd: this.sessionEnd, link: this.link, warning: this.warning, friend: this.friendOn, now: this.clock.now() };
  }
  overlayView() { return overlayView(this._snap()); }
  teamView() { return teamView(this._snap()); }
  stanView() { return stanView(this._snap()); }
  status() { return { ...this.overlayView(), link: null }; } // the assistant API's `poker` state: public info only, no team link

  // ---------- timers ----------
  _timer(name, ms, fn) { this._untimer(name); this.timers[name] = this.clock.setTimeout(() => { this.timers[name] = null; try { fn(); } catch (e) { this._fail(e); } }, ms); }
  _untimer(name) { if (this.timers[name] != null) this.clock.clearTimeout(this.timers[name]); this.timers[name] = null; }
  _clearTimers() { for (const k of Object.keys(this.timers)) this._untimer(k); }

  // bursts of changes (votes coming in) become one push per audience
  _changed() {
    if (this.timers.state != null) return;
    this.timers.state = this.clock.setTimeout(() => { this.timers.state = null; try { this._flush(); } catch (e) { this._fail(e); } }, this.delays.state);
  }
  _flush() {
    this.ch.send('state', this.overlayView());
    this.stanCh.send('state', this.stanView());
    this._pushPage();
  }
  // the team page may be watched by hundreds of viewers: it gets a state at most once a second (delays.page), never one that differs only in the clock,
  // and always the latest one (the overlay and Stan's panel keep the 120 ms pace)
  _pushPage() {
    if (!this.pageInfo || !this.publicPage) return;
    const view = this.teamView();
    const { now, ...rest } = view;
    const key = JSON.stringify(rest);
    if (key === this.pageSent) { this._untimer('page'); return; }
    const wait = this.pageSentAt + this.delays.page - this.clock.now();
    if (wait > 0) {
      if (this.timers.page == null) this._timer('page', wait, () => this._pushPage());
      return;
    }
    this._untimer('page');
    this.pageSentAt = this.clock.now();
    this.pageSent = key;
    this.publicPage.broadcast('state', view);
  }

  // ---------- chat notices (paced; the team-page link is sent even with notices off) ----------
  _notice(text, force = false, token = null) {
    if (!force && !this.cfg?.notices) return;
    if (!this.chatSender?.configured?.() || !this.chatSender?.loggedIn?.()) return;
    this.noticeQueue.push({ text, token });
    while (this.noticeQueue.length > NOTICE_QUEUE) this.noticeQueue.shift();
    this._pumpNotices();
  }
  _pumpNotices() {
    while (this.noticeQueue.length && this.noticeQueue[0].token && this.noticeQueue[0].token !== this.pageInfo?.token) {
      this.noticeQueue.shift();
    }
    if (this.timers.notice != null || !this.noticeQueue.length) return;
    const wait = this.lastNoticeAt + this.delays.notice - this.clock.now();
    if (wait > 0) { this._timer('notice', wait, () => this._pumpNotices()); return; }
    const next = this.noticeQueue.shift();
    this.lastNoticeAt = this.clock.now();
    Promise.resolve(this.chatSender.sendChat(next.text)).catch((e) => this.log(`채팅 알림을 못 보냈어요: ${e.message}`));
    if (this.noticeQueue.length) this._timer('notice', this.delays.notice, () => this._pumpNotices());
  }

  // ---------- session ----------
  async startSession({ preset } = {}) {
    if (this.phase !== 'idle' || this.starting) throw new Error('이미 진행 중인 포커 세션이 있어요');
    this.starting = true;
    try {
      if (preset) this.store.loadPreset(preset); // only when asked for: Start otherwise plays the saved rules
      const cfg = clean(this.settings);
      this.warning = null;
      this.sessionEnd = null;
      this.handNo = 0;
      this.last = null;
      this.actionNo = 0;
      this.fairness = null;
      this.fairnessHistory = [];
      this.noticeQueue = [];
      this.session = new Session({ stack: cfg.stack, firstButton: this.firstButton });
      this.cfg = cfg;
      this.phase = 'hand';
      this._notice('🃏 채팅 팀 vs 호시아 포커 시작! 카드 얘기는 채팅 금지!');
      await this._syncPage();
      if (!this.session || this.phase !== 'hand') return; // stopped while the listener was opening
      this._beginHand();
    } catch (e) {
      await this._closeSession();
      throw e;
    } finally {
      this.starting = false;
    }
  }

  // ---------- the team page: open while the session runs and the switch is on; closed otherwise ----------
  _queuePage(fn) {
    this.pageOp = this.pageOp.then(fn).catch((e) => this.log(`팀 페이지 처리 중 오류: ${e.message}`));
    return this.pageOp;
  }
  _syncPage() {
    return this._queuePage(async () => {
      const want = this._alive() && this.settings.teamPage;
      if (want && !this.pageInfo) {
        await this._openPage();
        if (this.pageInfo && this._alive()) this._announceLink(); // Stop may have landed while the listener was opening
      } else if (!want && this.pageInfo) await this._closePage('closed');
      this._syncFriend();
      this._flush();
    });
  }

  // 친구 테스트 모드: while it is on (and the page is open) the public listener takes one POST action, <link>vote
  _syncFriend() {
    this.publicPage?.setPost?.('vote', this.friendOn ? (body) => this._friendVote(body) : null);
  }

  // the friend counts as one voter ('\u0000friend' can't be a chat id), replaces its own vote, and only ever acts inside chat's open vote.
  // Visitor mistakes (illegal action, no open vote, Stan's turn) are ignored quietly; only a body without a text action is a 400.
  _friendVote(body) {
    if (typeof body?.action !== 'string') return 400;
    const v = this.vote;
    if (!this.friendOn || !v || this.clock.now() >= v.endsAt || this.hand?.status !== 'betting' || this.hand.toAct !== 'team') return 204;
    if (typeof body.id !== 'string' || body.id !== v.id) return 400; // the id of the window that is open now, checked when the body has finished
    if (v.box.cast(FRIEND_UID, body.action)) this._changed();
    return 204;
  }

  // the link goes out as a message of its own (chat's limit is 100 characters), never inside a longer sentence
  _announceLink() {
    if (!this.link || !this.pageInfo) return;
    if ([...this.link].length > LINK_MAX) { this.warning = '링크가 너무 길어서 채팅으로 못 보내요. 위 링크를 복사해서 직접 채팅에 올려 주세요'; return; }
    this._notice(this.link, true, this.pageInfo.token);
  }

  _assets() {
    const js = readAsset('public/xylem/poker-team.js');
    const css = readAsset('public/xylem/poker-team.css');
    if (!js?.length || !css?.length) throw new Error('팀 페이지 파일(poker-team.js/css)을 읽을 수 없어요');
    return { js, css };
  }

  async _openPage() {
    this.warning = null;
    if (!this.publicPage) { this.warning = '공개 페이지를 쓸 수 없어서 채팅은 카드를 못 봐요'; return; }
    try {
      const assets = this._assets();
      this.pageInfo = await this.publicPage.start((info) => this._pageRoutes(info, assets));
      if (!this.store.publicUrl) this.warning = '공개 주소가 아직 없어요 (포커 설정에서 터널 주소를 적어 주세요). 채팅은 카드를 못 봐요';
    } catch (e) {
      this.pageInfo = null;
      this.warning = `팀 페이지를 열지 못했어요: ${e.message}`;
      this.log(this.warning);
    }
  }

  // closes the listener: the page is told first (final state, then why it ends), then the link is dead
  async _closePage(reason) {
    const page = this.pageInfo;
    if (!page) return;
    this.noticeQueue = this.noticeQueue.filter((item) => item.token !== page.token);
    try { this.publicPage.broadcast('state', this.teamView()); this.publicPage.broadcast('end', { reason }); } catch {}
    this._untimer('page');
    this.pageSent = null;
    this.pageSentAt = -Infinity;
    this.pageInfo = null;
    this.warning = null;
    await this.publicPage?.stop().catch((e) => this.log(`공개 페이지를 닫지 못했어요: ${e.message}`));
  }

  // exactly what the public listener may serve: the page, its two files and one live feed (chat's own view)
  _pageRoutes(info, assets) {
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>팀 카드</title><link rel="stylesheet" href="${info.base}app.css"></head><body data-base="${info.base}"><main id="app"><p class="muted">불러오는 중…</p></main><p class="rule">카드 얘기는 채팅 금지!</p><script src="${info.base}app.js"></script></body></html>`;
    return {
      '': { body: html, type: 'text/html; charset=utf-8' },
      'app.js': { body: assets.js, type: 'text/javascript; charset=utf-8' },
      'app.css': { body: assets.css, type: 'text/css; charset=utf-8' },
      events: { live: () => [['state', this.teamView()]] },
    };
  }

  // a scheduled step that failed: the session ends with a log line instead of taking Allmind down
  _fail(e) {
    this.log(`포커 진행 중 오류로 세션을 끝냈어요: ${e?.message || e}`);
    if (this.phase === 'idle' || this.phase === 'ended') return;
    try { this._endSession({ reason: 'error', winner: null }); } catch (e2) { this.log(`포커 세션 정리 오류: ${e2.message}`); this._closeSession().catch(() => {}); }
  }

  async _closeSession() {
    this._clearTimers();
    this.noticeQueue = [];
    this.phase = 'idle';
    this.hand = null;
    this.session = null;
    this.vote = null;
    this.last = null;
    this.sessionEnd = null;
    this.handNo = 0;
    this.actionNo = 0;
    this.fairness = null;
    this.fairnessHistory = [];
    if (this.settings.friendTest) this.store.update({ friendTest: false }); // the test switch is for one session
    await this._queuePage(() => this._closePage('over'));
    this._flush();
  }

  async stopSession() {
    if (this.phase === 'idle' && !this.pageInfo) return;
    await this._closeSession();
  }

  _beginHand() {
    const cfg = clean(this.settings); // a new hand picks up every change made since the last one
    const nextHandNo = this.handNo + 1;
    const deck = this.deal(nextHandNo);
    const deckStr = deck.map(cardStr).join(' ');
    const salt = this.makeSalt(nextHandNo);
    const commit = crypto.createHash('sha256').update(fairnessPreimage(nextHandNo, salt, deckStr)).digest('hex');
    const fairness = {
      v: 1,
      handNo: nextHandNo,
      commit,
      salt,
      deck: deckStr,
      outcome: null,
      revealed: false,
      boardLen: 0,
      holes: null,
      board: [],
    };
    const hand = this.session.startHand(cfg, deck);
    this.cfg = cfg;
    this.hand = hand;
    this.handNo = nextHandNo;
    this.fairness = fairness;
    this.fairnessHistory.push(fairness);
    if (this.fairnessHistory.length > 500) this.fairnessHistory.shift();
    this.phase = 'hand';
    this.vote = null;
    this.last = null;
    const { team, stan } = this.session.stacks;
    for (const side of this.session.rebought) this._notice(`🔁 ${whoLabel(side)} 리바이! 칩 ${this.session.initial}으로 다시 시작`);
    this._notice(`🃏 ${this.handNo}번째 판! 채팅 팀 ${team} vs 호시아 ${stan} (해시 ${commit.slice(0, 8)})`);
    this._turn();
  }

  _turn() {
    const h = this.hand;
    this._untimer('vote');
    this.vote = null;
    if (h.status === 'over') return this._handOver();
    if (h.status === 'runout') {
      this._changed();
      this._timer('runout', this.delays.runout, () => { h.runoutStep(); this._turn(); });
      return;
    }
    if (h.toAct === 'team') this._openVote();
    this._changed();
  }

  _openVote() {
    const legal = this.hand.legal().actions;
    const ms = this.cfg.voteSec * 1000;
    this.vote = { id: crypto.randomBytes(9).toString('base64url'), box: new VoteBox(legal), legal, endsAt: this.clock.now() + ms };
    this._timer('vote', ms, () => this._closeVote());
  }

  _closeVote() {
    const v = this.vote;
    if (!v || this.hand.status !== 'betting' || this.hand.toAct !== 'team') return;
    const action = resolveVote(v.box.counts(), v.legal, this.cfg.fallback);
    const votes = v.box.total;
    this.vote = null;
    this._act('team', action);
    this._notice(`🗳 채팅 팀의 선택: ${actionLabel(action)}${votes ? ` (${votes}명 투표)` : ' (투표 없음)'}`);
    this._turn();
  }

  _act(actor, action) {
    const r = this.hand.act(actor, action);
    this.actionNo++;
    this.last = { actor, action, amount: r.amount, label: `${whoLabel(actor)}: ${actionLabel(action)}${r.amount ? ` ${r.amount}` : ''}` };
  }

  // actionNo = the view the button was drawn from: a repeated tap (or a second device) must not play the next decision
  stanAct(action, actionNo) {
    if (this.phase !== 'hand' || !this.hand) throw new Error('진행 중인 세션이 없어요');
    if (actionNo !== undefined && actionNo !== this.actionNo) throw new Error('이미 지나간 차례예요. 화면을 확인하고 다시 눌러 주세요');
    this._act('stan', action);
    this._turn();
  }

  _onChat(m) {
    const v = this.vote;
    if (!v || !m || m.kind !== 'chat' || m.hidden || !m.uid || m.role === 'streamer') return;
    if (this.clock.now() >= v.endsAt) return;
    const action = parseVote(m.text);
    if (action && v.box.cast(m.uid, action)) this._changed();
  }

  _handOver() {
    const h = this.hand;
    this.session.finishHand(h);
    this.phase = 'between';
    const r = h.result;
    if (this.fairness) {
      this.fairness.outcome = r.reason;
      this.fairness.board = h.board.map(cardStr);
      this.fairness.boardLen = this.fairness.board.length;
      if (r.reveal) {
        this.fairness.revealed = true;
        this.fairness.holes = { team: h.cards('team'), stan: h.cards('stan') };
      }
    }
    const winner = r.split ? '무승부' : `${whoLabel(r.winners[0])} 승리`;
    this._notice(`🏁 ${this.handNo}번째 판 결과: ${winner} (팟 ${r.pot})`);
    const end = this.session.over(clean(this.settings));
    if (end) return this._endSession(end);
    this._changed();
    this._timer('next', this.delays.between, () => this._nextHand());
  }

  // rules may have changed during the pause: check the end again before dealing
  _nextHand() {
    const end = this.session.over(clean(this.settings));
    if (end) return this._endSession(end);
    this._beginHand();
  }

  _endSession(end) {
    this.phase = 'ended';
    this.sessionEnd = end;
    if (end.reason !== 'error') {
      for (const entry of this.fairnessHistory) {
        if (entry.outcome !== null) entry.revealed = true;
      }
    }
    const { team, stan } = this.session.stacks;
    this._notice(`🎉 포커 끝! ${end.winner ? `${whoLabel(end.winner)} 승리` : '무승부'} (채팅 팀 ${team} : 호시아 ${stan})`);
    if (end.winner) this._reward();
    this._flush();
    this._queuePage(() => this._closePage('over')); // the team page closes with the session; the overlay keeps the result for its own window
    this._timer('end', this.delays.end, () => { this._closeSession().catch((e) => this.log(e.message)); });
  }

  // the session winner's reward (play-money only): a spoken line and/or a soundboard sound
  _reward() {
    const { reward, rewardText, rewardSound } = this.cfg;
    if ((reward === 'tts' || reward === 'both') && rewardText && this.tts?.synth) {
      this.tts.synth(rewardText).then((r) => this.ch.send('reward', { url: `/api/poker/tts/${r.id}.wav`, ms: r.ms })).catch((e) => this.log(`승리 음성: ${e.message}`));
    }
    if ((reward === 'sound' || reward === 'both') && rewardSound && this.soundboard?.play) {
      Promise.resolve(this.soundboard.play(rewardSound)).catch((e) => this.log(`승리 효과음: ${e.message}`));
    }
  }
}
