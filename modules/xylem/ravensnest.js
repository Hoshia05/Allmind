// Raven's Nest (AC6 TRPG) on stream: the engine on the main PC pushes a sanitized snapshot, this module caches it, shows the HUD layer in the
// unified overlay, runs Stan's advisory chat votes (!1..!4) and tells the assistant what happened. One-way: nothing here writes back to Raven's Nest.
//
// Snapshot acceptance (vault note "M2 Snapshot Contract v1"):
//   POST …/state ──► 400 bad type / JSON · 413 > 64 KB · 422 schema (+ JSON pointer) · else, by envelope kind:
//     heartbeat ──► alive; 200 { synced: hash == cached hash }                (synced:false ⇒ the bridge sends a full snapshot at once)
//     snapshot  ──► hash == cached hash                           ⇒ alive; 200 { dup:true }
//                   rollback:true  OR  sentAt ≥ cached sentAt     ⇒ alive; cache replaced; 200
//                   otherwise (older sentAt, no rollback)          ⇒ alive; 409 stale   (the bridge is alive, the snapshot is old)
//   alive = 45 s window restarts. status: waiting (nothing since start / since 지우기) → connected → stale (45 s of silence) → connected (any message).
//   stale keeps the cached state (the HUD stays as it was); only Stan's 연결 지우기 empties the cache.
//
// Vote lifecycle (one at a time):
//   idle ──open──► open ──(endsAt | 마감)──► closed (banner 8 s, result kept as `last`) ──► idle
//                    │ ▲ extend: endsAt += 15 s
//                    └─cancel──► idle (no banner, no `last`)
//   chat counts only while open and before endsAt: kind=chat, not hidden, a uid, not test:, not the streamer; one vote per uid, last one wins.
import { Channel } from './pack.js';
import { loadState, saveState } from './host.js';
import { validateEnvelope, MAX_BODY, STALE_MS } from './ravensnest-schema.js';
import { PRESETS, parseVote, eligible, VoteBox, resolveVote, cleanSpec } from './ravensnest-votes.js';
import { overlayView, panelView, summary, liveTargets, BANNER_MS } from './ravensnest-views.js';
import { resultText } from '../../public/xylem/ravensnest-labels.js';

const DELAYS = { state: 100, banner: BANNER_MS, stale: STALE_MS, notice: 3000 };
const EXTEND_MS = 15000;
const NOTICE_MAX = 100; // chat's message limit
const NOTICE_QUEUE = 4;
const SETTINGS_FILE = 'ravensnest';

const realClock = { now: () => Date.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (id) => clearTimeout(id) };
const fail = (status, error, extra = {}) => ({ status, body: { ok: false, code: status === 409 ? 'conflict' : 'bad-request', error, ...extra } });

export class RavensNest {
  constructor({ chat, channel, chatSender = null, clock = realClock, layer = null, delays = {}, log = () => {} }) {
    this.chatSender = chatSender;
    this.clock = clock;
    this.layer = layer;
    this.delays = { ...DELAYS, ...delays };
    this.log = log;
    const saved = loadState(SETTINGS_FILE, {});
    this.settings = { notices: saved?.notices === true }; // vote chat notices: OFF unless Stan turned them on
    this.visible = false;       // the HUD is hidden until Stan taps 표시
    this.cache = null;          // { hash, sentAt, state, acceptedAt }
    this.lastMsgAt = null;      // the last valid message (snapshot, dup, stale-409 or heartbeat)
    this.clearedToast = null;   // { attemptId, seq }: 토스트 지우기
    this.vote = null;           // { id, spec, box, startedAt, endsAt, state: 'open' | 'closed', result, quiet }
    this.lastVote = null;
    this.voteSeq = 0;
    this.timers = { state: null, stale: null, voteEnd: null, banner: null, notice: null };
    this.noticeQueue = [];
    this.lastNoticeAt = -Infinity;
    this.ch = channel(() => [['state', this.overlayView()]]);        // the unified overlay topic `ravensnest` (public view)
    this.panelCh = channel(() => [['state', this.panelView()]]);     // Stan's panel (PIN-protected route)
    this.events = new Channel(() => [['hello', this.status()]]);     // /api/v1/m/xylem/ravensnest/events: its own client set, never counts as a dashboard
    chat.on('live-chat', (list) => { for (const m of list) this._onChat(m); });
  }

  // ---------- timers ----------
  _timer(name, ms, fn) { this._untimer(name); this.timers[name] = this.clock.setTimeout(() => { this.timers[name] = null; try { fn(); } catch (e) { this.log(`ravensnest: ${e.message}`); } }, ms); }
  _untimer(name) { if (this.timers[name] != null) this.clock.clearTimeout(this.timers[name]); this.timers[name] = null; }

  // ---------- views ----------
  get status_() {
    if (this.lastMsgAt === null) return 'waiting';
    return this.clock.now() - this.lastMsgAt >= this.delays.stale ? 'stale' : 'connected';
  }
  _snap() {
    const status = this.status_;
    return {
      now: this.clock.now(), status, state: this.cache?.state ?? null, visible: this.visible,
      vote: this._publicVote(), lastVote: this.lastVote, clearedToast: this.clearedToast,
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

  // bursts of changes (votes coming in) become one push per audience
  _changed() {
    if (this.timers.state != null) return;
    this._timer('state', this.delays.state, () => {
      this.ch.send('state', this.overlayView());
      this.panelCh.send('state', this.panelView());
    });
  }

  // ---------- the snapshot feed ----------
  _alive() {
    const was = this.status_;
    this.lastMsgAt = this.clock.now();
    this._timer('stale', this.delays.stale, () => this._changed());
    if (was !== 'connected') this._changed();
  }

  // body: the parsed JSON → { status, body } (the HTTP answer)
  receive(body) {
    const v = validateEnvelope(body);
    if (!v.ok) return fail(422, 'schema', { path: v.path });
    const e = body;
    if (e.kind === 'heartbeat') {
      this._alive();
      return { status: 200, body: { ok: true, synced: !!this.cache && e.hash === this.cache.hash } };
    }
    if (this.cache && e.hash === this.cache.hash) {
      // a duplicate changes nothing (contract): not even the cached sentAt, or a later different snapshot could be judged against it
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

  // the raw route: POST /api/v1/m/xylem/ravensnest/state (the platform has already checked the token)
  handleState(req, res) {
    const send = (r) => {
      res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(r.status === 413 ? { Connection: 'close' } : {}) });
      res.end(JSON.stringify(r.body));
    };
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) { req.resume(); return send(fail(400, 'bad-request')); }
    if (Number(req.headers['content-length']) > MAX_BODY) { req.resume(); return send(fail(413, 'too-large')); }
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { over = true; chunks.length = 0; return; }
      if (!over) chunks.push(c);
    });
    req.on('end', () => {
      if (over) return send(fail(413, 'too-large'));
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(fail(400, 'bad-request')); }
      send(this.receive(body));
    });
    req.on('error', () => { if (!res.headersSent) send(fail(400, 'bad-request')); });
  }

  // Stan's 연결 지우기: forget the cached state and wait for the bridge again
  clearBridge() {
    this.cache = null;
    this.lastMsgAt = null;
    this.clearedToast = null;
    this._untimer('stale');
    this._changed();
  }

  // ---------- Stan's controls ----------
  setVisible(visible) {
    if (typeof visible !== 'boolean') throw new Error('visible은 true 또는 false여야 해요');
    if (visible === this.visible) return;
    if (visible) this.layer?.show?.(); else this.layer?.hide?.(); // a failing layer call changes nothing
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
    saveState(SETTINGS_FILE, { notices: this.settings.notices });
    this._changed();
    return { ...this.settings };
  }

  // ---------- votes ----------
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

  // ---------- chat notices (OFF by default; never for assistant-started votes) ----------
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

// the assistant's milestones: ids and numbers only (enums and ints the schema has already checked), never a string from the snapshot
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
