// Raven's Nest (AC6 TRPG) on stream (M4):
// - Snapshot Contract v2 push → 1080p full-screen scene or compact top-left HUD
// - GM voice line push (gm-line v1) → OBS subtitle + authenticated SSE for StreamMaid
// - Stan's advisory chat votes (!1..!4) + layout mode switch + subtitle clear
import { Channel } from './pack.js';
import { loadState, saveState } from './host.js';
import { validateEnvelope, validateGmLine, MAX_BODY, MAX_GM_LINE_BODY, STALE_MS } from './ravensnest-schema.js';
import { PRESETS, parseVote, eligible, VoteBox, resolveVote, cleanSpec } from './ravensnest-votes.js';
import { overlayView, panelView, summary, liveTargets, BANNER_MS } from './ravensnest-views.js';
import { resultText } from '../../public/xylem/ravensnest-labels.js';

const DELAYS = { state: 100, banner: BANNER_MS, stale: STALE_MS, notice: 3000 };
const EXTEND_MS = 15000;
const NOTICE_MAX = 100;
const NOTICE_QUEUE = 4;
const SETTINGS_FILE = 'ravensnest';
const DEDUP_MAX = 32;

const realClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
const fail = (status, error, extra = {}) => ({ status, body: { ok: false, code: status === 409 ? 'conflict' : 'bad-request', error, ...extra } });
export const subtitleTtlMs = (text) => Math.min(14000, Math.max(6000, String(text || '').length * 75));

export class RavensNest {
  constructor({ chat, channel, chatSender = null, clock = realClock, layer = null, delays = {}, log = () => {} }) {
    this.chatSender = chatSender;
    this.clock = clock;
    this.layer = layer;
    this.delays = { ...DELAYS, ...delays };
    this.log = log;
    const saved = loadState(SETTINGS_FILE, {});
    this.settings = {
      notices: saved?.notices === true,
      layoutMode: saved?.layoutMode === 'compact' ? 'compact' : 'scene',
    };
    this.visible = false;
    this.cache = null;
    this.lastMsgAt = null;
    this.clearedToast = null;
    this.subtitle = null;
    this.gmLineIds = [];
    this.vote = null;
    this.lastVote = null;
    this.voteSeq = 0;
    this.timers = { state: null, stale: null, voteEnd: null, banner: null, notice: null, subtitle: null };
    this.noticeQueue = [];
    this.lastNoticeAt = -Infinity;
    this.ch = channel(() => [['state', this.overlayView()]]);
    this.panelCh = channel(() => [['state', this.panelView()]]);
    this.events = new Channel(() => [['hello', this.status()]]);
    chat.on('live-chat', (list) => { for (const m of list) this._onChat(m); });
  }

  _timer(name, ms, fn) { this._untimer(name); this.timers[name] = this.clock.setTimeout(() => { this.timers[name] = null; try { fn(); } catch (e) { this.log(`ravensnest: ${e.message}`); } }, ms); }
  _untimer(name) { if (this.timers[name] != null) this.clock.clearTimeout(this.timers[name]); this.timers[name] = null; }

  get status_() {
    if (this.lastMsgAt === null) return 'waiting';
    return this.clock.now() - this.lastMsgAt >= this.delays.stale ? 'stale' : 'connected';
  }
  _snap() {
    const status = this.status_;
    return {
      now: this.clock.now(),
      status,
      state: this.cache?.state ?? null,
      visible: this.visible,
      subtitle: this.subtitle,
      vote: this._publicVote(),
      lastVote: this.lastVote,
      clearedToast: this.clearedToast,
      bridge: { lastPushAt: this.cache?.acceptedAt ?? null, lastMessageAt: this.lastMsgAt, revision: this.cache?.state.attempt?.revision ?? null },
      settings: this.settings,
      presets: PRESETS.map((p) => {
        const options = p.options || liveTargets(this.cache?.state);
        return { id: p.id, name: p.name, sec: p.sec, question: p.question, options, disabled: options.length < 2 && !p.options };
      }),
    };
  }
  overlayView() { return overlayView(this._snap()); }
  panelView() { return panelView(this._snap()); }
  status() { return summary(this._snap()); }

  _publicVote() {
    const v = this.vote;
    if (!v) return null;
    const counts = v.box.counts();
    return {
      id: v.id, state: v.state, question: v.spec.question,
      options: v.spec.options.map((label, i) => ({ n: i + 1, label, count: counts[i] })),
      total: v.box.total, startedAt: v.startedAt, endsAt: v.endsAt,
      ...(v.state === 'closed' ? { result: v.result } : {}),
    };
  }

  _changed() {
    if (this.timers.state != null) return;
    this._timer('state', this.delays.state, () => {
      this.ch.send('state', this.overlayView());
      this.panelCh.send('state', this.panelView());
    });
  }

  _alive() {
    const was = this.status_;
    this.lastMsgAt = this.clock.now();
    this._timer('stale', this.delays.stale, () => this._changed());
    if (was !== 'connected') this._changed();
  }

  receive(body) {
    const v = validateEnvelope(body);
    if (!v.ok) return fail(422, 'schema', { path: v.path });
    const e = body;
    if (e.kind === 'heartbeat') {
      this._alive();
      return { status: 200, body: { ok: true, synced: !!this.cache && e.hash === this.cache.hash } };
    }
    if (this.cache && e.hash === this.cache.hash) {
      this._alive();
      return { status: 200, body: { ok: true, dup: true } };
    }
    if (this.cache && e.sentAt < this.cache.sentAt && !e.rollback) {
      this._alive();
      return fail(409, 'stale');
    }
    const prev = this.cache?.state ?? null;
    this.cache = { hash: e.hash, sentAt: e.sentAt, state: e.state, acceptedAt: this.clock.now() };
    if (e.rollback || prev?.attempt?.id !== e.state.attempt?.id) this.clearedToast = null;
    this._alive();
    this._changed();
    for (const m of milestones(prev, e.state, e.rollback)) this.events.send('milestone', m);
    return { status: 200, body: { ok: true } };
  }

  receiveGmLine(body) {
    const v = validateGmLine(body);
    if (!v.ok) return fail(422, 'schema', { path: v.path });
    const line = body;
    if (this.gmLineIds.includes(line.id)) {
      return { status: 200, body: { ok: true, dup: true } };
    }
    this.gmLineIds.push(line.id);
    while (this.gmLineIds.length > DEDUP_MAX) this.gmLineIds.shift();
    const now = this.clock.now();
    const ttl = subtitleTtlMs(line.text);
    this.subtitle = {
      id: line.id,
      speaker: line.speaker,
      text: line.text,
      emotion: line.emotion,
      priority: line.priority,
      at: now,
      expiresAt: now + ttl,
    };
    this._timer('subtitle', ttl, () => {
      if (this.subtitle && this.subtitle.id === line.id) {
        this.subtitle = null;
        this._changed();
      }
    });
    this._changed();
    // Broadcast immediately to StreamMaid / authenticated SSE subscribers
    this.events.send('gm_line', {
      v: 1,
      id: line.id,
      speaker: line.speaker,
      text: line.text,
      emotion: line.emotion,
      priority: line.priority,
      sentAt: line.sentAt,
    });
    return { status: 200, body: { ok: true } };
  }

  clearSubtitle() {
    this._untimer('subtitle');
    this.subtitle = null;
    this._changed();
  }

  _readJsonRaw(req, res, maxBytes, handler) {
    const send = (r) => {
      res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(r.status === 413 ? { Connection: 'close' } : {}) });
      res.end(JSON.stringify(r.body));
    };
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) { req.resume(); return send(fail(400, 'bad-request')); }
    if (Number(req.headers['content-length']) > maxBytes) { req.resume(); return send(fail(413, 'too-large')); }
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) { over = true; chunks.length = 0; return; }
      if (!over) chunks.push(c);
    });
    req.on('end', () => {
      if (over) return send(fail(413, 'too-large'));
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(fail(400, 'bad-request')); }
      send(handler(body));
    });
    req.on('error', () => { if (!res.headersSent) send(fail(400, 'bad-request')); });
  }

  handleState(req, res) {
    this._readJsonRaw(req, res, MAX_BODY, (body) => this.receive(body));
  }

  handleGmLine(req, res) {
    this._readJsonRaw(req, res, MAX_GM_LINE_BODY, (body) => this.receiveGmLine(body));
  }

  clearBridge() {
    this.cache = null;
    this.lastMsgAt = null;
    this.clearedToast = null;
    this._untimer('stale');
    this._changed();
  }

  setVisible(visible) {
    if (typeof visible !== 'boolean') throw new Error('visible은 true 또는 false여야 해요');
    if (visible === this.visible) return;
    if (visible) this.layer?.show?.(); else this.layer?.hide?.();
    this.visible = visible;
    this._changed();
  }

  clearToasts() {
    const st = this.cache?.state;
    const seq = st ? Math.max(0, ...st.toasts.map((t) => t.seq)) : 0;
    this.clearedToast = st?.attempt ? { attemptId: st.attempt.id, seq } : null;
    this._changed();
  }

  updateSettings(input) {
    if (input && 'notices' in input) this.settings.notices = input.notices === true;
    if (input && 'layoutMode' in input) this.settings.layoutMode = input.layoutMode === 'compact' ? 'compact' : 'scene';
    saveState(SETTINGS_FILE, { notices: this.settings.notices, layoutMode: this.settings.layoutMode });
    this._changed();
    return { ...this.settings };
  }

  openVote(input, { quiet = false } = {}) {
    if (this.vote?.state === 'open') throw new Error('이미 진행 중인 투표가 있어요');
    let spec;
    if (input?.preset !== undefined) {
      const p = PRESETS.find((x) => x.id === input.preset);
      if (!p) throw new Error('그런 프리셋이 없어요');
      const options = p.options || liveTargets(this.cache?.state);
      if (!p.options && options.length < 2) throw new Error('지금 필드에 고를 수 있는 적이 2명 이상 없어요');
      spec = cleanSpec({ question: p.question, options, sec: input.sec ?? p.sec });
    } else {
      spec = cleanSpec(input || {});
    }
    this._untimer('banner');
    const now = this.clock.now();
    this.vote = { id: ++this.voteSeq, spec, box: new VoteBox(spec.options.length), startedAt: now, endsAt: now + spec.sec * 1000, state: 'open', result: null, quiet };
    this._timer('voteEnd', spec.sec * 1000, () => this._finish());
    this.events.send('vote_opened', { id: this.vote.id, question: spec.question, options: [...spec.options], endsAt: this.vote.endsAt });
    this._notice(`🗳 시청자 추천 투표: ${spec.question} ${spec.options.map((o, i) => `!${i + 1} ${o}`).join(' / ')}`);
    this._changed();
  }

  extendVote() {
    if (this.vote?.state !== 'open') throw new Error('열린 투표가 없어요');
    this.vote.endsAt += EXTEND_MS;
    this._timer('voteEnd', Math.max(0, this.vote.endsAt - this.clock.now()), () => this._finish());
    this._changed();
  }

  closeVote() {
    if (this.vote?.state !== 'open') throw new Error('열린 투표가 없어요');
    this._finish();
  }

  cancelVote() {
    if (!this.vote) throw new Error('진행 중인 투표가 없어요');
    this._untimer('voteEnd');
    this._untimer('banner');
    this.vote = null;
    this._changed();
  }

  _finish() {
    const v = this.vote;
    if (!v || v.state !== 'open') return;
    this._untimer('voteEnd');
    v.state = 'closed';
    v.result = resolveVote(v.box.counts());
    const pub = this._publicVote();
    this.lastVote = { id: v.id, question: v.spec.question, options: pub.options, result: v.result, closedAt: this.clock.now() };
    this.events.send('vote_closed', { id: v.id, question: v.spec.question, options: pub.options.map((o) => ({ n: o.n, label: o.label, count: o.count })), result: v.result });
    this._notice(`🗳 시청자 추천: ${resultText(v.result, pub.options)}`);
    this._timer('banner', this.delays.banner, () => { if (this.vote === v) { this.vote = null; this._changed(); } });
    this._changed();
  }

  _onChat(m) {
    const v = this.vote;
    if (!v || v.state !== 'open' || !eligible(m)) return;
    if (this.clock.now() >= v.endsAt) return;
    const choice = parseVote(m.text);
    if (choice && v.box.cast(m.uid, choice)) this._changed();
  }

  _notice(text) {
    if (!this.settings.notices || this.vote?.quiet) return;
    if (!this.chatSender?.configured?.() || !this.chatSender?.loggedIn?.()) return;
    this.noticeQueue.push(text.length > NOTICE_MAX ? `${text.slice(0, NOTICE_MAX - 1)}…` : text);
    while (this.noticeQueue.length > NOTICE_QUEUE) this.noticeQueue.shift();
    this._pump();
  }

  _pump() {
    if (this.timers.notice != null || !this.noticeQueue.length) return;
    const wait = this.lastNoticeAt + this.delays.notice - this.clock.now();
    if (wait > 0) { this._timer('notice', wait, () => this._pump()); return; }
    const text = this.noticeQueue.shift();
    this.lastNoticeAt = this.clock.now();
    Promise.resolve(this.chatSender.sendChat(text)).catch((e) => this.log(`채팅 알림을 못 보냈어요: ${e.message}`));
    if (this.noticeQueue.length) this._timer('notice', this.delays.notice, () => this._pump());
  }
}

export function milestones(prev, next, rollback = false) {
  const out = [];
  if (!next.attempt) return out;
  if (!prev?.attempt || prev.attempt.id !== next.attempt.id) return [{ kind: 'attempt', attemptId: next.attempt.id, missionId: next.attempt.missionId, phase: next.attempt.phase }];
  if (rollback) out.push({ kind: 'rollback', revision: next.attempt.revision });
  const a = prev.attempt;
  const b = next.attempt;
  if (a.phase !== b.phase) out.push({ kind: 'phase', phase: b.phase, round: b.round });
  if (a.round !== b.round && b.phase === 'BATTLE') out.push({ kind: 'round', round: b.round });
  for (const m of next.markers) if (m.done && !prev.markers.some((p) => p.id === m.id && p.done)) out.push({ kind: 'marker', id: m.id });
  const pb = prev.enemies?.boss;
  const nb = next.enemies?.boss;
  if (nb && !pb) out.push({ kind: 'boss-arrived' });
  if (nb && pb) {
    if (nb.analyzed && !pb.analyzed) out.push({ kind: 'boss-analyzed' });
    for (const p of nb.parts) if (p.destroyed && !pb.parts.find((x) => x.id === p.id)?.destroyed) out.push({ kind: 'boss-part', part: p.id });
  }
  const units = [['pilot', prev.squad?.pilot, next.squad?.pilot], ...(next.squad?.wingmen || []).map((w) => [w.id, prev.squad?.wingmen.find((x) => x.id === w.id), w])];
  for (const [id, p, n] of units) if (n?.retired && p && !p.retired) out.push({ kind: 'retired', unit: id });
  if (next.settlement && !prev.settlement) out.push({ kind: 'settled', success: next.settlement.success, rounds: next.settlement.rounds });
  return out;
}
