// Xylem poker, Phase 1 — chat (one team, deciding by vote) against Stan, heads-up Texas hold'em, play money only.
// The server decides everything; the overlay, the team page and Stan's panel only draw what their serializer (poker-views.js) hands them.
//   session: start → hands (blinds, streets, votes) → session end (N hands / bust / whichever first) → the public page closes
//   chat's turn = a vote window (!체크 !콜 !레이즈 !폴드, in no-limit also !레이즈 2배 / 팟 and !올인); Stan acts with buttons in his panel
//   settings are read per hand, so a change applies from the next hand
import { Session, makeDeck, shuffle } from './poker-engine.js';
import { parseVote, VoteBox, resolveVote } from './poker-votes.js';
import { PokerStore, clean } from './poker-settings.js';
import { overlayView, teamView, stanView, actionLabel, whoLabel } from './poker-views.js';
import { readAsset } from './host.js';

const DELAYS = { between: 8000, runout: 1800, end: 20000, notice: 3000, state: 120 };
const NOTICE_QUEUE = 6;

const realClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };

export class Poker {
  constructor({ chat, pack, chatSender = null, tts = null, soundboard = null, publicPage = null, clock = realClock, deal = null, firstButton = null, delays = {}, log = () => {} }) {
    this.chat = chat;
    this.chatSender = chatSender;
    this.tts = tts;
    this.soundboard = soundboard;
    this.publicPage = publicPage;
    this.clock = clock;
    this.delays = { ...DELAYS, ...delays };
    this.log = log;
    this.deal = deal || (() => shuffle(makeDeck()));
    this.firstButton = firstButton;
    this.store = new PokerStore();
    this.phase = 'idle'; // idle | hand | between | ended
    this.session = null;
    this.hand = null;
    this.handNo = 0;
    this.cfg = null;          // the settings the running hand was dealt with
    this.vote = null;         // { box, legal, endsAt }
    this.last = null;         // the last action, for the overlay
    this.sessionEnd = null;   // { reason, winner } once the session is over
    this.pageInfo = null;     // { token, base, port } while the public listener is open
    this.warning = null;
    this.timers = { vote: null, runout: null, next: null, end: null, state: null, notice: null };
    this.noticeQueue = [];
    this.lastNoticeAt = -Infinity;
    this.starting = false;
    this.ch = pack.channel(() => [['state', this.overlayView()]]);        // the overlay (public view only)
    this.stanCh = pack.channel(() => [['state', this.stanView()]]);       // Stan's panel (dashboard side, PIN-protected route)
    chat.on('live-chat', (list) => { for (const m of list) this._onChat(m); });
  }

  // ---------- settings (applied from the next hand) ----------
  get settings() { return this.store.settings; }
  updateSettings(input) { const s = this.store.update(input); this._changed(); return s; }
  setPublicUrl(v) { const u = this.store.setPublicUrl(v); this._changed(); return u; }
  loadPreset(name) { const s = this.store.loadPreset(name); this._changed(); return s; }

  // ---------- views ----------
  get link() { return this.pageInfo && this.store.publicUrl ? `${this.store.publicUrl}${this.pageInfo.base}` : null; }
  _snap() {
    return { phase: this.phase, handNo: this.handNo, cfg: this.cfg, session: this.session, hand: this.hand, vote: this.vote, last: this.last, sessionEnd: this.sessionEnd, link: this.link, warning: this.warning, now: this.clock.now() };
  }
  overlayView() { return overlayView(this._snap()); }
  teamView() { return teamView(this._snap()); }
  stanView() { return stanView(this._snap()); }
  status() { return this.overlayView(); } // the assistant API's `poker` state: public info only

  // ---------- timers ----------
  _timer(name, ms, fn) { this._untimer(name); this.timers[name] = this.clock.setTimeout(() => { this.timers[name] = null; fn(); }, ms); }
  _untimer(name) { if (this.timers[name] != null) this.clock.clearTimeout(this.timers[name]); this.timers[name] = null; }
  _clearTimers() { for (const k of Object.keys(this.timers)) this._untimer(k); }

  // bursts of changes (votes coming in) become one push per audience
  _changed() {
    if (this.timers.state != null) return;
    this.timers.state = this.clock.setTimeout(() => { this.timers.state = null; this._flush(); }, this.delays.state);
  }
  _flush() {
    this.ch.send('state', this.overlayView());
    this.stanCh.send('state', this.stanView());
    if (this.pageInfo) this.publicPage?.broadcast('state', this.teamView());
  }

  // ---------- chat notices (paced; the team-page link is sent even with notices off) ----------
  _notice(text, force = false) {
    if (!force && !this.cfg?.notices) return;
    if (!this.chatSender?.configured?.() || !this.chatSender?.loggedIn?.()) return;
    this.noticeQueue.push(text);
    while (this.noticeQueue.length > NOTICE_QUEUE) this.noticeQueue.shift();
    this._pumpNotices();
  }
  _pumpNotices() {
    if (this.timers.notice != null || !this.noticeQueue.length) return;
    const wait = this.lastNoticeAt + this.delays.notice - this.clock.now();
    if (wait > 0) { this._timer('notice', wait, () => this._pumpNotices()); return; }
    this.lastNoticeAt = this.clock.now();
    Promise.resolve(this.chatSender.sendChat(this.noticeQueue.shift())).catch((e) => this.log(`채팅 알림을 못 보냈어요: ${e.message}`));
    if (this.noticeQueue.length) this._timer('notice', this.delays.notice, () => this._pumpNotices());
  }

  // ---------- session ----------
  async startSession({ preset } = {}) {
    if (this.phase !== 'idle' || this.starting) throw new Error('이미 진행 중인 포커 세션이 있어요');
    this.starting = true;
    try {
      if (preset) this.store.loadPreset(preset);
      const cfg = clean(this.settings);
      this.warning = null;
      this.sessionEnd = null;
      this.handNo = 0;
      this.last = null;
      this.noticeQueue = [];
      this.session = new Session({ stack: cfg.stack, firstButton: this.firstButton });
      this.cfg = cfg;
      if (cfg.teamPage) await this._openPage();
      this.phase = 'hand';
      if (this.link) this._notice(`🃏 채팅 팀 vs 호시아 포커! 카드는 여기서 봐요: ${this.link} (카드 얘기는 채팅 금지!)`, true);
      this._beginHand();
    } catch (e) {
      await this._closeSession();
      throw e;
    } finally {
      this.starting = false;
    }
  }

  async _openPage() {
    if (!this.publicPage) { this.warning = '공개 페이지를 쓸 수 없어서 채팅은 카드를 못 봐요'; return; }
    try {
      this.pageInfo = await this.publicPage.start((info) => this._pageRoutes(info));
      if (!this.store.publicUrl) this.warning = '공개 주소가 아직 없어요 (포커 설정에서 터널 주소를 적어 주세요). 채팅은 카드를 못 봐요';
    } catch (e) {
      this.pageInfo = null;
      this.warning = `팀 페이지를 열지 못했어요: ${e.message}`;
      this.log(this.warning);
    }
  }

  // exactly what the public listener may serve: the page, its two files, a state read and the live feed (chat's own view)
  _pageRoutes(info) {
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>팀 카드</title><link rel="stylesheet" href="${info.base}app.css"></head><body data-base="${info.base}"><main id="app"><p class="muted">불러오는 중…</p></main><p class="rule">카드 얘기는 채팅 금지!</p><script src="${info.base}app.js"></script></body></html>`;
    const file = (name) => readAsset(`public/xylem/${name}`) || Buffer.alloc(0);
    return {
      '': { body: html, type: 'text/html; charset=utf-8' },
      'app.js': { body: file('poker-team.js'), type: 'text/javascript; charset=utf-8' },
      'app.css': { body: file('poker-team.css'), type: 'text/css; charset=utf-8' },
      state: { json: () => this.teamView() },
      events: { live: () => [['state', this.teamView()]] },
    };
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
    const page = this.pageInfo;
    this.pageInfo = null;
    if (page) await this.publicPage?.stop().catch((e) => this.log(`공개 페이지를 닫지 못했어요: ${e.message}`));
    this._flush();
  }

  async stopSession() {
    if (this.phase === 'idle' && !this.pageInfo) return;
    await this._closeSession();
  }

  _beginHand() {
    this.cfg = clean(this.settings); // a new hand picks up every change made since the last one
    this.handNo++;
    this.hand = this.session.startHand(this.cfg, this.deal(this.handNo));
    this.phase = 'hand';
    this.vote = null;
    this.last = null;
    const { team, stan } = this.session.stacks;
    this._notice(`🃏 ${this.handNo}번째 판! 채팅 팀 ${team} vs 호시아 ${stan}`);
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
    this.vote = { box: new VoteBox(legal), legal, endsAt: this.clock.now() + ms };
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
    this.last = { actor, action, amount: r.amount, label: `${whoLabel(actor)}: ${actionLabel(action)}${r.amount ? ` ${r.amount}` : ''}` };
  }

  stanAct(action) {
    if (this.phase !== 'hand' || !this.hand) throw new Error('진행 중인 세션이 없어요');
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
    const winner = r.split ? '무승부' : `${whoLabel(r.winners[0])} 승리`;
    this._notice(`🏁 ${this.handNo}번째 판 결과: ${winner} (팟 ${r.pot})`);
    const end = this.session.over(this.settings);
    if (end) return this._endSession(end);
    this._changed();
    this._timer('next', this.delays.between, () => this._beginHand());
  }

  _endSession(end) {
    this.phase = 'ended';
    this.sessionEnd = end;
    const { team, stan } = this.session.stacks;
    this._notice(`🎉 포커 끝! ${end.winner ? `${whoLabel(end.winner)} 승리` : '무승부'} (채팅 팀 ${team} : 호시아 ${stan})`);
    if (end.winner) this._reward();
    this._changed();
    this._timer('end', this.delays.end, () => { this._closeSession(); });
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
