// YouTube archive guard (docs/plans/google-archive.md).
//
// The owner simulcasts every stream to YouTube as a PRIVATE archive (OBS Multi-RTMP plugin).
// The persistent "Stream now" broadcast sometimes doesn't start (Studio still on the last stream's
// results), and sometimes isn't private. So Allmind keeps its own reusable stream key and always
// has one fresh broadcast ready: private, auto-start, auto-stop, bound to that key.
// While OBS streams it checks once a minute: privacy (fixed at once) and "is it live yet".
// Only network requests to YouTube — nothing extra asked of OBS.
import { EventEmitter } from 'node:events';
import { loadState, saveStateCritical } from './config.js';

const CHECK_MS = Number(process.env.ALLMIND_YT_CHECK_MS) || 60 * 1000; // env only for mock tests
const NOT_LIVE_AFTER_MS = CHECK_MS * 1.5;
const READY = new Set(['created', 'ready', 'testStarting', 'testing']);
// Which broadcasts are Allmind's (only those are ever reused or deleted): the ids it made, kept in st.made.
// Before 0.36.7 they were marked by this description prefix instead — still recognised.
const OLD_MARK = '[allmind]';
// description of our broadcasts: the day it was streamed
export const descFor = (d) => `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일 방송`;

const p2 = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
export function fillTemplate(tpl, { date, title }) {
  return String(tpl || '{date} - {title}').replace(/\{date\}/g, ymd(date)).replace(/\{title\}/g, title).replace(/\s+/g, ' ').trim();
}

// how public the archive may be (settings: 유튜브 공개 범위). Allmind only ever makes a broadcast LESS
// public than it is, never more — a private test stays private even with 'public' chosen.
const RANK = { private: 0, unlisted: 1, public: 2 };
const PRIV_KO = { private: '비공개', unlisted: '일부 공개', public: '공개' };

export class YouTubeGuard extends EventEmitter {
  // getTitle(): the current stream title (방송 준비 panel / Chzzk), '' if unknown
  // getFullTitle(): a title typed separately for YouTube (used as is), '' if none
  constructor(google, config, { getTitle, getFullTitle }) {
    super();
    this.g = google;
    this.config = config;
    this.getTitle = getTitle;
    this.getFullTitle = getFullTitle || (() => '');
    this.st = loadState('youtube', {}); // { streamId, broadcastId }
    this.b = null; // last seen broadcast summary
    this.alert = null; // { level, text } shown on the dashboard while live
    this.error = null;
    this.streaming = false;
    this.liveSince = 0;
    this.timer = null;
    this.busy = null;
    this.nextPart = null; // prepared by 파트 나누기, not switched to yet
    this._lastRecoverAt = 0;
    this.retry = null; // timer for a held key (see _retryHeld)
    this.afterTimer = null; // ends the broadcast a bit after the stream stopped
    this.tries = 0;
    this.retryMs = 5000;
    this.retryMaxMs = 5 * 60000;
    google.on('youtube-login', () => this._onSignIn());
    google.on('login', () => this.ensureReady('login').catch(() => {}));
  }

  // A new YouTube sign-in: is the saved key still this channel's? Ids that are both known answer it. Otherwise the key is
  // held back (st.unverified: kept, not used) until YouTube says whether the logged-in channel has it.
  _onSignIn() {
    if (!this.st.streamId) return;
    const ch = this.g.auth?.channelId;
    if (ch && this.st.channelId) {
      if (ch !== this.st.channelId) return this._keyGone('다른 채널로 로그인했어요');
      delete this.st.unverified;
      return this._save();
    }
    this.st.unverified = true;
    this.tries = 0;
    this.elsewhere = null;
    this._save();
    const check = () => this.ensureReady('channel check').catch(() => {});
    if (this.busy) this.busy.then(check, check); // that one started before this sign-in
    else check();
  }

  // Never delete the saved key on a lookup result (even an empty list: YouTube also returns [] when the logged-in
  // account lacks access). Keep it held (st.unverified: saved, not used) until confirmed or replaced by the user.
  async _verifyKey() {
    const id = this.st.streamId;
    const signIn = this.g.auth?.tokens?.youtube; // every sign-in makes a new one
    let items, failed;
    try { ({ items } = await this.g.api('GET', '/youtube/v3/liveStreams', { query: { part: 'id', id } })); } catch (e) { failed = e; }
    // a new key or a new sign-in meanwhile: this answer is about something else
    if (this.st.streamId !== id || this.g.auth?.tokens?.youtube !== signIn) return;
    if (Array.isArray(items) && !items.length) {
      throw new Error('저장된 스트림 키를 지금 로그인한 채널에서 확인하지 못했어요 — 사용을 보류했고, 설정 창 → 연동에서 "키 다시 만들기"로 새로 바꿀 수 있어요');
    }
    if (!Array.isArray(items) || !items.some((x) => x?.id === id)) {
      throw new Error(`스트림 키가 지금 로그인한 채널 것인지 확인하지 못했어요 (${failed?.message || 'YouTube 응답이 이상해요'})`);
    }
    this.st.channelId = this.g.auth?.channelId || '';
    delete this.st.unverified;
    this._save();
  }

  // while the key is held back, ask again without waiting for a stream or a title change: 5 s, doubling up to 5 min
  _retryHeld() {
    clearTimeout(this.retry);
    if (!this.st.unverified) { this.tries = 0; return; }
    this.retry = setTimeout(() => this.ensureReady('channel check').catch(() => {}), Math.min(this.retryMaxMs, this.retryMs * 2 ** this.tries++));
    this.retry.unref?.();
  }

  get cfg() { return this.config.youtube || {}; }
  privacy() { return RANK[this.cfg.privacy] !== undefined ? this.cfg.privacy : 'private'; }
  _tooPublic(b) { return (RANK[b?.status?.privacyStatus] ?? 0) > RANK[this.privacy()]; }
  enabled() { return this.cfg.enabled !== false && this.g.has('youtube') && !!this.st.streamId && !this.st.unverified; }

  status() {
    return {
      enabled: this.cfg.enabled !== false,
      hasKey: !!this.st.streamId,
      broadcast: this.b,
      alert: this.alert,
      error: this.error,
      streaming: this.streaming,
    };
  }

  _save() { saveStateCritical('youtube', this.st); }
  _ours(b) { return !!b && ((this.st.made || []).includes(b.id) || String(b.snippet?.description || '').startsWith(OLD_MARK)); }
  _remember(id) { this.st.made = [...(this.st.made || []).filter((x) => x !== id), id].slice(-50); this._save(); }
  // "2026년 10월 29일 방송" for our broadcasts (old "[allmind] …" ones get it too); someone else's stays as it is
  _desc(b) { const cur = b?.snippet?.description || ''; return !cur || this._ours(b) ? descFor(new Date()) : cur; }
  _set(patch) {
    // the dashboard alert is only on screen while it lasts — keep it in the log too
    if ('alert' in patch && (patch.alert?.text || null) !== (this.alert?.text || null)) console.log(patch.alert ? `[youtube] alert: ${patch.alert.text}` : '[youtube] alert cleared');
    Object.assign(this, patch);
    this.emit('change');
  }

  title() { return this.titleFor(this.getTitle(), this.getFullTitle()); }
  // the broadcast title for a topic title (and optionally a separately typed full title)
  titleFor(topic, full = '') {
    full = String(full || '').trim();
    if (full) return full.slice(0, 100);
    const t = String(topic || '').trim() || '방송 아카이브';
    return fillTemplate(this.cfg.titleTemplate || '{date} - {title}', { date: new Date(), title: t }).slice(0, 100);
  }

  // One-time: Allmind's own reusable stream key. Returns the RTMP address + key to paste into OBS
  // (shown once in the local settings window; Allmind keeps only the stream id).
  async createKey() {
    const s = await this.g.api('POST', '/youtube/v3/liveStreams', {
      query: { part: 'snippet,cdn,contentDetails' },
      body: {
        snippet: { title: 'Allmind 아카이브' },
        cdn: { ingestionType: 'rtmp', resolution: 'variable', frameRate: 'variable' },
        contentDetails: { isReusable: true },
      },
    });
    this.st.streamId = s.id;
    this.st.channelId = this.g.auth?.channelId || '';
    this.st.broadcastId = null;
    delete this.st.unverified; // just made on this channel
    this._save();
    console.log(`[youtube] created stream key ${s.id}`);
    await this.ensureReady('new key').catch(() => {});
    return { address: s.cdn?.ingestionInfo?.ingestionAddress || '', key: s.cdn?.ingestionInfo?.streamName || '' };
  }

  async showKey() {
    if (!this.st.streamId) throw new Error('아직 스트림 키를 만들지 않았어요');
    const r = await this.g.api('GET', '/youtube/v3/liveStreams', { query: { part: 'cdn', id: this.st.streamId } });
    const s = r.items?.[0];
    if (!s) throw new Error('YouTube에서 스트림 키를 찾을 수 없어요 — 새로 만들어 주세요');
    return { address: s.cdn?.ingestionInfo?.ingestionAddress || '', key: s.cdn?.ingestionInfo?.streamName || '' };
  }

  async _get(id) {
    const r = await this.g.api('GET', '/youtube/v3/liveBroadcasts', { query: { part: 'id,snippet,status,contentDetails', id } });
    return r.items?.[0] || null;
  }

  _summary(b) {
    return b ? {
      id: b.id,
      title: b.snippet?.title || '',
      privacy: b.status?.privacyStatus || '',
      life: b.status?.lifeCycleStatus || '',
      chatId: b.snippet?.liveChatId || '',
      url: `https://studio.youtube.com/video/${b.id}/livestreaming`,
    } : null;
  }

  // Make sure a private, auto-starting broadcast is waiting (or running) for the next stream.
  ensureReady(why = '') {
    if (this.busy) {
      this._rerunWhy = why;
      return this.busy;
    }
    this.busy = (async () => {
      let cur = why;
      for (;;) {
        this._rerunWhy = null;
        this._staleExit = false;
        let r = null;
        let failed = null;
        try { r = await this._ensureReady(cur); } catch (e) { failed = e; }
        // a pass overtaken by a new key or sign-in, whether it returned or threw, runs again if someone asked.
        // No pass limit: while enabled, only such a replacement makes a pass stale, so each rerun answers a real one.
        if (!this._staleExit || !this._rerunWhy || !this.enabled()) {
          if (failed) throw failed;
          return r;
        }
        cur = this._rerunWhy;
      }
    })().finally(() => { this.busy = null; this._rerunWhy = null; this._staleExit = false; });
    return this.busy;
  }

  _stale(streamId, signIn) {
    return !this.enabled() || this.st.streamId !== streamId || this.g.auth?.tokens?.youtube !== signIn;
  }

  async _ensureReady(why) {
    const bail = () => { this._staleExit = true; return null; };
    let streamId;
    let signIn;
    try {
      if (this.st.unverified && this.g.has('youtube')) await this._verifyKey().finally(() => this._retryHeld());
      if (!this.enabled()) return null;
      streamId = this.st.streamId;
      signIn = this.g.auth?.tokens?.youtube;
      let b = this.st.broadcastId ? await this._get(this.st.broadcastId) : null;
      if (this._stale(streamId, signIn)) return bail();
      let life = b?.status?.lifeCycleStatus;
      // Off air, a broadcast still "live" is left over from a stream whose end was never handled (crash, reboot, sleep).
      if ((life === 'live' || life === 'liveStarting') && !this.streaming && !this.afterTimer) {
        const stale = await this._endStale(b, streamId);
        if (this._stale(streamId, signIn)) return bail();
        if (stale) {
          this.st.broadcastId = null;
          this._save();
          b = null;
          life = undefined;
        }
      }
      const usableStandby = b && (life === 'live' || life === 'liveStarting' || (READY.has(life) && (this.streaming || b.contentDetails?.enableAutoStart !== false)));
      if (usableStandby) {
        // a waiting one of ours also goes UP to the chosen privacy (the setting was changed since it was made)
        if (this._tooPublic(b) || (READY.has(life) && this._ours(b) && b.status?.privacyStatus !== this.privacy())) {
          b = await this._makePrivate(b);
          if (this._stale(streamId, signIn)) return bail();
        }
        if (READY.has(life) && b.contentDetails?.boundStreamId !== streamId) await this._bind(b.id, streamId, signIn);
        if (this._stale(streamId, signIn)) return bail();
        // also on stream start: the date in the title and description becomes the day it's really streamed
        if (READY.has(life) && (b.snippet?.title !== this.title() || b.snippet?.description !== this._desc(b))) {
          b = await this._retitle(b, this.title());
          if (this._stale(streamId, signIn)) return bail();
        }
      } else {
        // lost track of it (or it's used up): reuse one of our waiting broadcasts before making another
        // never a left-over 파트 나누기 part: it doesn't start by itself, so the next stream's archive wouldn't either
        const spare = await this._upcomingOurs().then((all) => {
          const l = all.filter((x) => x.contentDetails?.enableAutoStart !== false);
          return l.find((x) => x.contentDetails?.boundStreamId === streamId) || l.find((x) => !x.contentDetails?.boundStreamId);
        }).catch(() => null);
        if (this._stale(streamId, signIn)) return bail();
        if (spare) {
          b = spare;
          this.st.broadcastId = b.id;
          this._remember(b.id);
          if (b.status?.privacyStatus !== this.privacy()) {
            b = await this._makePrivate(b);
            if (this._stale(streamId, signIn)) return bail();
          }
          if (b.contentDetails?.boundStreamId !== streamId) await this._bind(b.id, streamId, signIn);
          if (this._stale(streamId, signIn)) return bail();
          if (b.snippet?.title !== this.title() || b.snippet?.description !== this._desc(b)) {
            b = await this._retitle(b, this.title());
            if (this._stale(streamId, signIn)) return bail();
          }
          console.log(`[youtube] reusing waiting broadcast (${why}): ${b.id}`);
        } else {
          b = await this._create({ streamId, signIn });
          if (!b || this._stale(streamId, signIn)) return bail();
          console.log(`[youtube] new ${this.privacy()} broadcast ready (${why}): ${b.id}`);
        }
      }
      if (this._stale(streamId, signIn)) return bail();
      this._set({ b: this._summary(b), error: null });
      // not while a stream is starting: one of them might be the broadcast YouTube is about to start
      if (!this.streaming) this._tidy(b.id).catch((e) => console.log(`[youtube] tidy: ${e.message}`));
      return b;
    } catch (e) {
      // this may mean the saved key isn't on the logged-in channel (deleted, or another account): only the lookup decides
      // an error about a key or sign-in replaced meanwhile says nothing about the current one
      const replaced = () => streamId !== undefined && (this.st.streamId !== streamId || this.g.auth?.tokens?.youtube !== signIn);
      if (!replaced() && !this.st.unverified && /stream not found|liveStreamNotFound/i.test(`${e.message} ${e.reason || ''}`)) {
        this.st.unverified = true;
        this._save();
        await this._verifyKey().catch((v) => { e = v; }).finally(() => this._retryHeld());
        if (!this.st.streamId) throw e;
      }
      // asked only now: the replacement may have come while the lookup above was waiting
      if (replaced()) this._staleExit = true;
      else this._set({ error: e.message });
      console.log(`[youtube] ensureReady failed: ${e.message}`);
      throw e;
    }
  }

  // → true when the left-over live broadcast is out of the way. Kept (false) while video still reaches its key —
  // OBS may be streaming without Allmind knowing yet — or when that can't be asked. Someone else's is never ended.
  async _endStale(b, streamId) {
    let status;
    try {
      const r = await this.g.api('GET', '/youtube/v3/liveStreams', { query: { part: 'status', id: b.contentDetails?.boundStreamId || streamId } });
      status = r?.items?.[0]?.status?.streamStatus;
    } catch (e) {
      console.log(`[youtube] can't tell whether ${b.id} is still fed: ${e.message}`);
      return false;
    }
    // only an explicit 'inactive' ends someone's live broadcast; an empty or unexpected answer keeps it
    if (status !== 'inactive' || this.streaming) return false;
    if (!this._ours(b)) return true;
    try {
      await this.g.api('POST', '/youtube/v3/liveBroadcasts/transition', { query: { broadcastStatus: 'complete', id: b.id, part: 'status' } });
      console.log(`[youtube] ended left-over broadcast ${b.id}`);
    } catch (e) {
      if (!/redundantTransition/i.test(`${e.message} ${e.reason || ''}`)) throw e;
    }
    return true;
  }

  // Allmind's broadcasts that are still waiting to go live (never the owner's own)
  async _upcomingOurs() {
    const r = await this.g.api('GET', '/youtube/v3/liveBroadcasts', { query: { part: 'id,snippet,status,contentDetails', broadcastStatus: 'upcoming', broadcastType: 'all', maxResults: 50 } });
    return (r.items || []).filter((x) => this._ours(x));
  }
  // exactly one waiting broadcast on our key: the extra ones (left behind by a lost broadcast id …) only
  // confuse YouTube about which one to start, so delete them — they never went live, nothing is lost.
  // Ones on another key stay: OBS may still be sending to that key, and they'd be its only archive.
  async _tidy(keepId) {
    for (const b of await this._upcomingOurs()) {
      // checked before every delete: 파트 나누기 may have made or switched to a part while we waited for YouTube
      if (b.id === keepId || b.id === this.st.broadcastId || b.id === this.nextPart) continue;
      const on = b.contentDetails?.boundStreamId;
      if (on && on !== this.st.streamId) continue;
      await this.g.api('DELETE', '/youtube/v3/liveBroadcasts', { query: { id: b.id } });
      console.log(`[youtube] deleted extra waiting broadcast ${b.id} ("${b.snippet?.title || ''}")`);
    }
  }

  // title / autoStart: a broadcast made for a 파트 나누기 gets the next part's title and does NOT start by itself (the key is
  // already receiving video while the previous part is live — Allmind switches them explicitly, see cut())
  async _create({ title = this.title(), autoStart = true, track = true, streamId = this.st.streamId, signIn = this.g.auth?.tokens?.youtube } = {}) {
    const b = await this.g.api('POST', '/youtube/v3/liveBroadcasts', {
      query: { part: 'snippet,status,contentDetails' },
      body: {
        snippet: { title, scheduledStartTime: new Date(Date.now() + 60000).toISOString(), description: descFor(new Date()) },
        status: { privacyStatus: this.privacy(), selfDeclaredMadeForKids: false },
        contentDetails: { enableAutoStart: autoStart, enableAutoStop: true, enableDvr: true, monitorStream: { enableMonitorStream: false } },
      },
    });
    if (this._stale(streamId, signIn)) return null;
    if (track) this.st.broadcastId = b.id;
    this._remember(b.id);
    if (!track) this.nextPart = b.id;
    await this._bind(b.id, streamId, signIn);
    if (this._stale(streamId, signIn)) return null;
    return (await this._get(b.id)) || b;
  }

  async _bind(id, streamId = this.st.streamId, signIn = this.g.auth?.tokens?.youtube) {
    if (this._stale(streamId, signIn)) return false;
    const res = await this.g.api('POST', '/youtube/v3/liveBroadcasts/bind', {
      query: { id, part: 'id,contentDetails', streamId },
      beforeSend: () => !this._stale(streamId, signIn),
    });
    return res !== null;
  }

  // (named for what it did before 유튜브 공개 범위 existed: down to the chosen privacy, private by default)
  async _makePrivate(b) {
    const to = this.privacy();
    const u = await this.g.api('PUT', '/youtube/v3/liveBroadcasts', {
      query: { part: 'status' },
      body: { id: b.id, status: { privacyStatus: to, selfDeclaredMadeForKids: b.status?.selfDeclaredMadeForKids ?? false } },
    });
    console.log(`[youtube] broadcast ${b.id} was ${b.status?.privacyStatus} — set to ${to}`);
    return { ...b, status: { ...b.status, ...u.status, privacyStatus: to } };
  }
  _fixedToast(from) { return `🔒 유튜브 방송이 '${PRIV_KO[from] || from}'(으)로 되어 있어서 '${PRIV_KO[this.privacy()]}'(으)로 바꿨어요`; }

  async _retitle(b, title) {
    if (this._ours(b)) this._remember(b.id); // an old "[allmind] …" one loses that mark with its new description
    const u = await this.g.api('PUT', '/youtube/v3/liveBroadcasts', {
      query: { part: 'snippet' },
      body: { id: b.id, snippet: { title, scheduledStartTime: b.snippet?.scheduledStartTime || new Date().toISOString(), description: this._desc(b) } },
    });
    return { ...b, snippet: { ...b.snippet, ...u.snippet, title } };
  }

  // 방송 준비 panel: set the archive title now (ready or already live).
  async setTitle(title, full = '') {
    if (this.st.unverified) await this.ensureReady('title');
    if (!this.enabled()) return { skipped: true };
    let b = await this.ensureReady('title');
    const t = (full || fillTemplate(this.cfg.titleTemplate || '{date} - {title}', { date: new Date(), title })).slice(0, 100);
    if (b && b.snippet?.title !== t) b = await this._retitle(b, t);
    this._set({ b: this._summary(b) });
    return { title: t };
  }

  // ---------- while OBS streams ----------

  onStreaming(active) {
    if (active === this.streaming) return;
    this.streaming = active;
    clearInterval(this.timer);
    this.timer = null;
    clearTimeout(this.afterTimer);
    this.afterTimer = null;
    if (active) {
      this.liveSince = Date.now();
      this.ensureReady('stream start').catch(() => {});
      this.timer = setInterval(() => this.check().catch(() => {}), CHECK_MS);
      setTimeout(() => this.streaming && this.check().catch(() => {}), CHECK_MS / 3);
    } else {
      this._set({ alert: null });
      // auto-stop ends it; if it's still live a bit later, end it ourselves, then prepare the next one
      this.afterTimer = setTimeout(() => {
        this.afterTimer = null;
        this._afterStream().catch((e) => console.log(`[youtube] after stream: ${e.message}`));
      }, 2 * 60000);
    }
    this.emit('change');
  }

  // ---------- 파트 나누기 (docs/plans/split.md): end the live archive and go on in a new one on the same key ----------
  // Step 1 (before OBS cuts its file; takes a few API calls while the current part keeps running): make the next broadcast.
  // → { from, to } or null when there is nothing live to cut.
  async prepareNext(title) {
    if (!this.enabled() || !this.streaming || !this.st.broadcastId) return null;
    const cur = await this._get(this.st.broadcastId);
    if (!cur || cur.status?.lifeCycleStatus !== 'live') return null;
    const t = String(title || '').trim().slice(0, 100) || this.title();
    const earlier = this.nextPart;
    let b;
    try {
      b = await this._create({ title: t, autoStart: false, track: false });
      if (!b) return null;
    } catch (e) {
      // no handle for the caller to discard(): drop what was made here (never an earlier split's part)
      if (this.nextPart !== earlier) await this.discard({ to: this.nextPart });
      throw e;
    }
    console.log(`[youtube] next part prepared: ${b.id} ("${t}") — current ${cur.id}`);
    return { from: cur.id, to: b.id };
  }
  // the cut was not made after all (OBS refused): the prepared broadcast is of no use
  async discard(h) {
    if (!h?.to) return;
    await this.g.api('DELETE', '/youtube/v3/liveBroadcasts', { query: { id: h.to } }).catch((e) => console.log(`[youtube] discard ${h.to}: ${e.message}`));
    this.st.made = (this.st.made || []).filter((x) => x !== h.to);
    this._save();
    if (this.nextPart === h.to) this.nextPart = null;
  }
  // Step 2 (right after OBS cut the file): the old part ends, the new one goes live. Resolves { live, waited }.
  async cut(h) {
    this.splitting = true;
    try {
      await this.g.api('POST', '/youtube/v3/liveBroadcasts/transition', { query: { broadcastStatus: 'complete', id: h.from, part: 'status' } });
      console.log(`[youtube] part ended: ${h.from}`);
      this.st.broadcastId = h.to;
      this.liveSince = Date.now();
      this._save();
      // → live. From "ready" this should be allowed straight away (monitor stream is off); some channels need "testing" first,
      // and YouTube may take a moment to see the stream — so try, and keep looking for a while.
      const t0 = Date.now();
      let b = await this._get(h.to);
      let triedTesting = false;
      while (b && b.status?.lifeCycleStatus !== 'live' && Date.now() - t0 < 25000) {
        try {
          await this.g.api('POST', '/youtube/v3/liveBroadcasts/transition', { query: { broadcastStatus: 'live', id: h.to, part: 'status' } });
        } catch (e) {
          // "ready" may have to go through "testing" first (invalidTransition); a redundant one just means it is starting
          if (!triedTesting && b.status?.lifeCycleStatus === 'ready' && /invalidTransition/i.test(`${e.message} ${e.reason || ''}`)) {
            triedTesting = true;
            await this.g.api('POST', '/youtube/v3/liveBroadcasts/transition', { query: { broadcastStatus: 'testing', id: h.to, part: 'status' } }).catch(() => {});
          }
        }
        await new Promise((r) => setTimeout(r, 1500));
        b = await this._get(h.to);
      }
      const live = b?.status?.lifeCycleStatus === 'live';
      this.liveSince = Date.now();
      if (b) this._set({ b: this._summary(b), alert: null, error: null });
      console.log(`[youtube] next part ${h.to} is ${b?.status?.lifeCycleStatus || '?'} after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      return { live, waited: Date.now() - t0 };
    } finally {
      this.splitting = false;
      if (this.nextPart === h.to) this.nextPart = null;
    }
  }

  async check() {
    if (this.st.unverified && this.streaming) await this.ensureReady('channel check');
    if (!this.enabled() || !this.streaming || this.splitting) return;
    const b = this.st.broadcastId ? await this._get(this.st.broadcastId) : null;
    if (!b) { await this.ensureReady('missing'); return; }
    let cur = b;
    let alert = null;
    if (this._tooPublic(b)) {
      try {
        cur = await this._makePrivate(b);
        this.emit('toast', { text: this._fixedToast(b.status.privacyStatus), bad: true });
      } catch (e) {
        const life0 = b.status?.lifeCycleStatus;
        if (life0 !== 'complete' && life0 !== 'revoked') throw e;
        console.log(`[youtube] couldn't make ended broadcast ${b.id} ${this.privacy()}: ${e.message}`);
      }
    }
    const life = cur.status.lifeCycleStatus;
    this.elsewhere = null;
    if (life === 'live') this._lastRecoverAt = 0;
    // A 파트 나누기 part created with autoStart=false that failed to switch to live during cut(): retry the transition on air
    if (life !== 'live' && life !== 'complete' && life !== 'revoked' && cur.contentDetails?.enableAutoStart === false && READY.has(life)) {
      try {
        await this.g.api('POST', '/youtube/v3/liveBroadcasts/transition', { query: { broadcastStatus: 'live', id: cur.id, part: 'status' } });
        const refreshed = await this._get(cur.id);
        if (refreshed) cur = refreshed;
        if (cur.status.lifeCycleStatus === 'live') {
          this.liveSince = Date.now();
          this._lastRecoverAt = 0;
          this._set({ b: this._summary(cur), alert: null, error: null });
          return;
        }
      } catch (e) {
        if (cur.status.lifeCycleStatus === 'ready' && /invalidTransition/i.test(`${e.message} ${e.reason || ''}`)) {
          await this.g.api('POST', '/youtube/v3/liveBroadcasts/transition', { query: { broadcastStatus: 'testing', id: cur.id, part: 'status' } }).catch(() => {});
        }
      }
    }
    if (life !== 'live' && Date.now() - this.liveSince > NOT_LIVE_AFTER_MS) {
      let fed = null;
      try {
        const r = await this.g.api('GET', '/youtube/v3/liveStreams', { query: { part: 'status', id: this.st.streamId } });
        fed = r.items?.[0]?.status?.streamStatus === 'active';
      } catch {}
      // Nothing on our key — is OBS sending to another key of this channel (YouTube's default "Stream now"
      // key, or an older key from before a new one was made)? Then the archive IS running, just not on ours.
      const other = await this._liveElsewhere().catch((e) => { console.log(`[youtube] active broadcasts: ${e.message}`); return null; });
      if (other && (other.streamId === this.st.streamId || (this._ours(other.b) && !fed))) {
        // Whatever is live on our key is the archive, whoever made it; one of our own broadcasts that went live
        // on another key (nothing on ours) too. Following doesn't make it ours: never reused or deleted.
        console.log(`[youtube] following live broadcast ${other.b.id}${this._ours(other.b) ? '' : ' (not made by Allmind)'} (was watching ${this.st.broadcastId})`);
        this.st.broadcastId = other.b.id;
        if (other.streamId) this.st.streamId = other.streamId;
        this._save();
        cur = other.b;
        if (this._tooPublic(other.b)) {
          cur = await this._makePrivate(other.b);
          this.emit('toast', { text: this._fixedToast(other.b.status.privacyStatus), bad: true });
        }
        this._tidy(cur.id).catch(() => {});
      } else if (other && !fed) {
        if (this._tooPublic(other.b)) {
          await this._makePrivate(other.b).catch((e) => console.log(`[youtube] couldn't make ${other.b.id} ${this.privacy()}: ${e.message}`));
          this.emit('toast', { text: this._fixedToast(other.b.status.privacyStatus), bad: true });
        }
        this.elsewhere = { broadcastId: other.b.id, streamId: other.streamId, keyName: other.keyName };
        alert = {
          level: 'warn',
          text: `유튜브 아카이브는 나가고 있지만 OBS가 Allmind 키가 아닌 다른 스트림 키${other.keyName ? ` ('${other.keyName}')` : ''}로 보내고 있어요 — 공개 범위(${PRIV_KO[this.privacy()]})는 지켜 드려요. 옆의 버튼으로 그 키를 Allmind가 쓰게 하거나, OBS Multi-RTMP의 키를 설정 창의 Allmind 키로 바꿔 주세요`,
          url: `https://studio.youtube.com/video/${other.b.id}/livestreaming`,
          adopt: !!other.streamId,
        };
      } else if ((life === 'complete' || life === 'revoked') && Date.now() - this._lastRecoverAt > CHECK_MS * 3) {
        this._lastRecoverAt = Date.now();
        console.log(`[youtube] watched broadcast ${cur.id} is ${life} while streaming — creating a replacement`);
        const replacement = await this.ensureReady(`ended (${life})`).catch(() => null);
        if (replacement) {
          this.liveSince = Date.now();
          this._set({ b: this._summary(replacement), alert: null, error: null });
          return;
        }
        alert = {
          level: 'bad',
          text: '유튜브 아카이브 방송이 이미 끝났고 새 방송을 만들지 못했어요 — YouTube 스튜디오에서 확인해 주세요',
          url: this._summary(cur).url,
        };
      } else {
        alert = {
          level: 'bad',
          text: fed === false
            ? `유튜브 아카이브에 영상이 들어가지 않고 있어요 — 로그인한 채널${this.g.auth?.account ? ` (${this.g.auth.account})` : ''}에 지금 나가는 방송이 없어요. OBS의 유튜브 송출(Multi-RTMP)이 켜져 있는지, 키가 이 채널 것인지 확인해 주세요`
            : '유튜브 아카이브 방송이 아직 시작되지 않았어요 — YouTube 스튜디오에서 확인해 주세요',
          url: this._summary(cur).url,
        };
      }
    }
    this._set({ b: this._summary(cur), alert, error: null });
  }

  // a broadcast that is live on the logged-in channel but isn't the one we watch, and the key it runs on
  async _liveElsewhere() {
    const r = await this.g.api('GET', '/youtube/v3/liveBroadcasts', { query: { part: 'id,snippet,status,contentDetails', broadcastStatus: 'active', broadcastType: 'all', maxResults: 5 } });
    const live = (r.items || []).filter((x) => x.id !== this.st.broadcastId && x.status?.lifeCycleStatus === 'live');
    // anything on our key first (ours before others: an extra one YouTube picked), then ours on another key, then anything
    const onKey = live.filter((x) => x.contentDetails?.boundStreamId === this.st.streamId);
    const b = onKey.find((x) => this._ours(x)) || onKey[0] || live.find((x) => this._ours(x)) || live[0];
    if (!b) return null;
    const streamId = b.contentDetails?.boundStreamId || '';
    let keyName = '';
    if (streamId) {
      try { keyName = (await this.g.api('GET', '/youtube/v3/liveStreams', { query: { part: 'snippet', id: streamId } })).items?.[0]?.snippet?.title || ''; } catch {}
    }
    console.log(`[youtube] our key ${this.st.streamId} is idle; live instead: broadcast ${b.id} on key ${streamId || '?'} ${keyName ? `("${keyName}")` : ''}`);
    return { b, streamId, keyName };
  }

  // "이 키 쓰기": take over the key OBS is really sending to, and its live broadcast
  adoptLive() {
    const e = this.elsewhere;
    if (!e?.streamId) throw new Error('지금 다른 키로 나가는 방송이 없어요');
    console.log(`[youtube] adopting stream key ${e.streamId}${e.keyName ? ` ("${e.keyName}")` : ''} and broadcast ${e.broadcastId} (was ${this.st.streamId})`);
    this.st.streamId = e.streamId;
    this.st.broadcastId = e.broadcastId;
    this.st.channelId = this.g.auth?.channelId || this.st.channelId || '';
    this._save();
    this.elsewhere = null;
    this._set({ alert: null });
    this.check().catch(() => {});
    return { keyName: e.keyName };
  }

  async _afterStream() {
    if (this.streaming || !this.enabled() || !this.st.broadcastId) return;
    const b = await this._get(this.st.broadcastId);
    const life = b?.status?.lifeCycleStatus;
    if (life === 'live') {
      await this.g.api('POST', '/youtube/v3/liveBroadcasts/transition', { query: { broadcastStatus: 'complete', id: b.id, part: 'status' } });
      console.log(`[youtube] ended broadcast ${b.id}`);
    }
    if (!b || life === 'live' || life === 'complete' || life === 'revoked') {
      this.st.broadcastId = null;
      this._save();
    }
    await this.ensureReady('after stream');
  }

  _keyGone(why) {
    console.log(`[youtube] ${why} — forgetting stream ${this.st.streamId}`);
    this.st = {};
    this._save();
    this._set({ b: null, alert: null, error: `${why} — 설정 창 → 연동에서 "스트림 키 만들기"를 다시 누르고, 새 주소·키를 OBS Multi-RTMP에 넣어 주세요` });
  }
}
