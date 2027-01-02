// Presses buttons on Chzzk's own 리모컨 page (studio.chzzk.naver.com/<id>/remotecontrol).
//
// 넘기기 / 알림 정지 are server-side commands that only the logged-in 리모컨
// can send. So the 리모컨 runs as an OBS custom browser dock (logged in once,
// OBS remembers it), and Allmind clicks its buttons through the same
// DevTools link it uses for the 영도. The labels we show are read live from
// the 리모컨 itself, so they always match its real state.
import { EventEmitter } from 'node:events';
import { parseFrame } from './jsonframe.js';

// Button text patterns (Korean UI). Kept loose on purpose; see `buttons` in
// status() for what was actually found if Chzzk renames them.
const SKIP = /넘기기|건너뛰기|스킵/;
// while paused the real 리모컨 shows "알림 재시작" (owner's log 2026-11-01), older UIs "알림 재개"
const PAUSE = /알림\s*(정지|재개|재시작|시작|켜기|끄기)/;
const PAUSED_LABEL = /재개|재시작|시작|켜기/;
const isPausedLabel = (label) => PAUSED_LABEL.test(label || '');

function pauseScript(desired) {
  const hasDesired = typeof desired === 'boolean';
  return `(() => {
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const re = new RegExp(${JSON.stringify(PAUSE.source)});
    const pausedRe = new RegExp(${JSON.stringify(PAUSED_LABEL.source)});
    const els = [...document.querySelectorAll('button, [role="button"]')];
    const b = els.find((e) => re.test(norm(e.innerText || e.getAttribute('aria-label'))) && !e.disabled);
    if (!b) return null;
    const label = norm(b.innerText || b.getAttribute('aria-label'));
    const curPaused = pausedRe.test(label);
    const hasDesired = ${hasDesired ? 'true' : 'false'};
    const desired = ${desired === true ? 'true' : 'false'};
    if (hasDesired && curPaused === desired) return { pressed: null, already: true, label, paused: curPaused };
    b.click();
    return { pressed: label, already: false, label, paused: !curPaused };
  })()`;
}

// The playing 영도 in the list has a round green button with a stop square
// (others have purple play buttons). It has no text, so look for a stop-ish
// label first, then for "the green button".
function stopScript(click) {
  return `(() => {
    const CLICK = ${click ? 'true' : 'false'};
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const btns = [...document.querySelectorAll('button, [role="button"]')];
    const isAlertBtn = (e) => /알림|넘기기/.test(norm(e.innerText));
    const isGreen = (el) => [el, ...el.querySelectorAll('*')].slice(0, 6).some((x) => {
      const cs = getComputedStyle(x);
      for (const c of [cs.backgroundColor, cs.fill, cs.color]) {
        const m = (c || '').match(/[\\d.]+/g);
        if (!m || m.length < 3) continue;
        const [r, g, b, a = 1] = m.map(Number);
        if (a > 0.5 && g > 140 && g > r + 50 && g > b + 20) return true;
      }
      return false;
    });
    const labelled = btns.find((e) => !isAlertBtn(e) && /정지|중지|멈춤|stop/i.test([e.getAttribute('aria-label'), e.title, norm(e.innerText)].join(' ')));
    const green = labelled ? null : btns.find((e) => !isAlertBtn(e) && isGreen(e));
    const btn = labelled || green;
    if (!btn) return null;
    const item = btn.closest('li, article, [class*="item"], [class*="Item"]');
    const info = item ? norm(item.innerText).slice(0, 90) : '';
    if (CLICK) btn.click();
    return { via: labelled ? 'label' : 'green', info };
  })()`;
}

const READ_SCRIPT = `(() => {
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
  const els = [...document.querySelectorAll('button, [role="button"]')];
  const buttons = els.map((b) => norm(b.innerText || b.getAttribute('aria-label'))).filter(Boolean);
  const text = norm(document.body ? document.body.innerText : '');
  return { buttons: [...new Set(buttons)].slice(0, 60), needsLogin: /로그인이 필요|로그인 하세요|로그인해 주세요/.test(text), title: document.title };
})()`;

function clickScript(pattern) {
  return `(() => {
    const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim();
    const re = new RegExp(${JSON.stringify(pattern.source)});
    const els = [...document.querySelectorAll('button, [role="button"]')];
    const b = els.find((e) => re.test(norm(e.innerText || e.getAttribute('aria-label'))) && !e.disabled);
    if (!b) return null;
    b.click();
    return norm(b.innerText || b.getAttribute('aria-label'));
  })()`;
}

const CHANNEL_ID = /^[0-9a-f]{32}$/i;
const bool = (v) => (typeof v === 'boolean' ? v : null);

// What Chzzk answers for the donation on/off settings. Only the PUT was captured from Chzzk Studio, so the GET
// shape is a guess: take an array of { donationType, active }, or an object with the flat / short / upper-case keys,
// or either of those under activeSettings. Anything else is "unknown" (null), never an exception.
export function parseDonationSettings(c) {
  if (Array.isArray(c)) {
    const out = { chat: null, video: null };
    for (const it of c) {
      const a = bool(it?.active);
      if (a === null) continue;
      if (it.donationType === 'CHAT') out.chat = a;
      else if (it.donationType === 'VIDEO') out.video = a;
    }
    return out.chat === null && out.video === null ? null : out;
  }
  if (!c || typeof c !== 'object') return null;
  const chat = [c.chatDonationActive, c.chat, c.CHAT].map(bool).find((v) => v !== null) ?? null;
  const video = [c.videoDonationActive, c.video, c.VIDEO].map(bool).find((v) => v !== null) ?? null;
  if (chat !== null || video !== null) return { chat, video };
  return c.activeSettings && typeof c.activeSettings === 'object' ? parseDonationSettings(c.activeSettings) : null;
}

export class ChzzkRemote extends EventEmitter {
  constructor(config) {
    super();
    this.port = config.interact.debugPort;
    this.ws = null;
    this.connected = false;
    this.error = null;
    this.state = { buttons: [], needsLogin: false };
    this.channelId = null; // from the dock's own address; fallbackChannelId() is the configured one
    this.fallbackChannelId = () => config.chzzk?.channelId || null;
    this.donations = { chat: null, video: null, error: null }; // 채팅 후원 / 영상 후원 on? null = not known (yet)
    this._donationGetLogged = false;
    this._donationGetAt = 0;
    this._donationQueue = Promise.resolve();
    this._gen = 0; // bumped by every PUT and every reset: an older GET answer is dropped
    this._epoch = 0; // bumped when the dock connection or its channel changes: nothing from before it may land
    this.nextId = 1;
    this.pending = new Map();
    this._end = null;
    this._stopped = false;
    this._loopTimer = null;
    this.retryMs = config.interact.retryMs ?? 5000;
    this.pollMs = config.interact.pollMs ?? 2000;
    this._loop();
  }

  stop() {
    this._stopped = true;
    clearTimeout(this._loopTimer);
    this._loopTimer = null;
    const ws = this.ws;
    const end = this._end;
    this._end = null;
    try { ws?.close(); } catch {}
    end?.();
  }

  async _loop() {
    while (!this._stopped) {
      if (!this.connected) {
        try {
          await this._connect();
        } catch (e) {
          this._set({ error: e.message });
        }
      } else {
        await this._read();
      }
      if (this._stopped) break;
      await new Promise((r) => { this._loopTimer = setTimeout(r, this.connected ? this.pollMs : this.retryMs); });
    }
  }

  _set(patch) {
    const before = JSON.stringify(this.status());
    Object.assign(this, patch);
    if (JSON.stringify(this.status()) !== before) this.emit('change');
  }

  async _connect() {
    let list;
    try {
      const res = await fetch(`http://127.0.0.1:${this.port}/json/list`, { signal: AbortSignal.timeout(2000) });
      list = await res.json();
    } catch {
      throw new Error('OBS를 Allmind에서 시작해야 해요 (클릭 전달과 같은 조건)');
    }
    const t = list.find((x) => x.type === 'page' && /studio\.chzzk\.naver\.com\/.+\/remotecontrol/.test(x.url));
    if (!t) throw new Error('OBS에 치지직 리모컨 독이 없어요');
    const channelId = /studio\.chzzk\.naver\.com\/([^/]+)\/remotecontrol/.exec(t.url)?.[1] || null;
    if (channelId !== this.channelId) this._resetDonations();
    this.channelId = channelId;
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      let ended = false;
      const end = () => {
        if (ended) return;
        ended = true;
        reject(new Error('리모컨 독에 연결하지 못했어요'));
        if (this.ws !== ws) return;
        this.ws = null;
        this._end = null;
        for (const p of this.pending.values()) p.reject(new Error('closed'));
        this.pending.clear();
        this._resetDonations();
        this._set({ connected: false, error: '리모컨 독 연결이 끊김 — 다시 연결 중…' });
      };
      this._end = end;
      ws.addEventListener('open', () => {
        this.ws = ws;
        this._timeouts = 0;
        this._set({ connected: true, error: null });
        console.log('[remote] connected to', t.url);
        resolve();
      });
      ws.addEventListener('message', (ev) => {
        this._timeouts = 0;
        const msg = parseFrame(ev.data);
        const p = msg?.id && this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
      });
      ws.addEventListener('error', end);
      ws.addEventListener('close', end);
    });
    await this._read();
    this.refreshDonations(true).catch(() => {});
  }

  // give up on a socket that stopped answering; close() alone may wait forever for the other side
  _drop(ws, why) {
    if (this.ws !== ws) return;
    console.log(`[remote] ${why} — closing CDP socket to reconnect`);
    const end = this._end;
    this._end = null;
    try { ws.close(); } catch {}
    end?.();
  }

  _eval(expression, { awaitPromise = false, timeoutMs = 3000 } = {}) {
    if (!this.ws) return Promise.reject(new Error('리모컨 독에 연결되어 있지 않아요'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this._timeouts = (this._timeouts || 0) + 1;
        const ws = this.ws;
        const max = this._maxTimeouts || 3;
        reject(new Error('리모컨이 응답하지 않아요'));
        if (this._timeouts >= max && ws && this.ws === ws) {
          this._timeouts = 0;
          this._drop(ws, `${max} consecutive timeouts`);
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (r) => { clearTimeout(timer); resolve(r?.result?.value); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise } }));
    });
  }

  // A Chzzk web API call made from inside the 리모컨 dock, i.e. with the streamer's Naver login (the dock's
  // cookies) — what chzzk.naver.com itself does for the viewer card and the 관리 actions. Returns `content`;
  // throws with Chzzk's own message when the answer isn't code 200.
  async request(url, { method = 'GET', body } = {}) {
    if (!this.connected) throw new Error('치지직 리모컨 독에 연결되어 있지 않아요 (OBS의 리모컨 독이 필요해요)');
    const REQ = { url, method, body: body === undefined ? null : JSON.stringify(body) };
    const expr = `(() => { const REQ = ${JSON.stringify(REQ)};
      return fetch(REQ.url, { method: REQ.method, credentials: 'include', headers: REQ.body ? { 'Content-Type': 'application/json' } : {}, body: REQ.body || undefined })
        .then(async (r) => ({ status: r.status, text: (await r.text()).slice(0, 20000) }))
        .catch((e) => ({ status: 0, text: String(e && e.message || e) })); })()`;
    const r = await this._eval(expr, { awaitPromise: true, timeoutMs: 8000 });
    let j = null;
    try { j = JSON.parse(r?.text || ''); } catch {}
    if (!r || r.status === 0) throw new Error(`치지직에 요청하지 못했어요 (${r?.text || '응답 없음'})`);
    if (r.status === 401 || j?.code === 401) throw new Error('리모컨 독의 네이버 로그인이 필요해요');
    if (r.status >= 400 || (j && j.code !== undefined && j.code !== 200)) {
      console.log(`[remote] ${method} ${url.replace(/^https:\/\/[^/]+/, '')} → ${r.status} ${String(r?.text || '').slice(0, 200)}`);
      throw new Error(j?.message || `치지직 오류 (HTTP ${r.status})`);
    }
    return j?.content ?? j;
  }

  _donationUrl() {
    const id = [this.channelId, this.fallbackChannelId()].find((x) => CHANNEL_ID.test(x || ''));
    if (!id) throw new Error('치지직 채널을 먼저 연결해 주세요');
    return `https://api.chzzk.naver.com/manage/v1/channels/${id}/donations/active-setting`;
  }

  // 채팅/영상 후원 state is only valid for one dock connection on one channel: forget it and invalidate what is in flight
  _resetDonations() {
    this._epoch++;
    this._gen++;
    this._donationGetAt = 0;
    this.donations = { chat: null, video: null, error: null };
  }

  _setDonations(patch) {
    this._set({ donations: { ...this.donations, ...patch } });
  }

  // Reads the current 채팅 후원 / 영상 후원 state. Runs on dock connect and when the 후원 popover opens with
  // an unknown state (not on the 2 s poll). A failing GET is logged once and leaves the state unknown:
  // the PUT toggles keep working without it.
  async refreshDonations(force = false) {
    if (!this.connected) return this.donations;
    const known = this.donations.chat !== null && this.donations.video !== null;
    if (!force && (known || Date.now() - this._donationGetAt < 30000)) return this.donations;
    this._donationGetAt = Date.now();
    const gen = this._gen;
    try {
      const content = await this.request(this._donationUrl());
      const parsed = parseDonationSettings(content);
      if (gen !== this._gen) return this.donations; // a PUT or a reconnect happened meanwhile: this answer is old
      if (parsed) {
        this._setDonations({ chat: parsed.chat ?? this.donations.chat, video: parsed.video ?? this.donations.video });
      } else {
        this._logDonationGet(`unknown answer (${content && typeof content === 'object' ? Object.keys(content).join(',') || 'empty' : typeof content})`);
      }
    } catch (e) {
      this._logDonationGet(e.message);
    }
    return this.donations;
  }

  _logDonationGet(why) {
    if (this._donationGetLogged) return;
    this._donationGetLogged = true;
    console.log(`[remote] donation setting GET not usable, state stays unknown: ${why}`);
  }

  // type: 'CHAT' | 'VIDEO'. Changes go through one at a time so two quick taps can't land out of order.
  setDonationActive(type, active) {
    if (type !== 'CHAT' && type !== 'VIDEO') return Promise.reject(new Error('후원 종류가 올바르지 않아요'));
    if (typeof active !== 'boolean') return Promise.reject(new Error('켜짐/꺼짐 값이 올바르지 않아요'));
    const run = async () => {
      const epoch = this._epoch;
      this._gen++; // a GET still on its way must not land on top of this change
      try {
        const content = await this.request(this._donationUrl(), { method: 'PUT', body: { donationType: type, active } });
        this._gen++;
        if (epoch !== this._epoch) return { donations: this.donations }; // the dock reconnected meanwhile: this belongs to the old connection
        const answered = parseDonationSettings(content);
        const key = type === 'CHAT' ? 'chat' : 'video';
        this._setDonations({ ...(answered ? { chat: answered.chat ?? this.donations.chat, video: answered.video ?? this.donations.video } : {}), [key]: active, error: null });
        console.log(`[remote] ${type === 'CHAT' ? '채팅' : '영상'} 후원 ${active ? 'ON' : 'OFF'}`);
        return { donations: this.donations };
      } catch (e) {
        this._setDonations({ error: e.message });
        throw e;
      }
    };
    const p = this._donationQueue.then(run, run);
    this._donationQueue = p.catch(() => {});
    return p;
  }

  async _read() {
    try {
      const st = await this._eval(READ_SCRIPT);
      const playing = await this._eval(stopScript(false)).catch(() => null);
      if (st) this._set({ state: { ...st, video: playing } });
    } catch {
      /* connection handler deals with drops */
    }
  }

  async _press(pattern, what) {
    const label = await this._eval(clickScript(pattern));
    if (!label) {
      const found = this.state.buttons.join(', ') || '(없음)';
      console.log(`[remote] no ${what} button; buttons on the page: ${found}`);
      throw new Error(`리모컨에서 "${what}" 버튼을 찾지 못했어요`);
    }
    console.log(`[remote] pressed "${label}"`);
    setTimeout(() => this._read(), 400); // label changes (알림 정지 → 알림 재시작)
    return { pressed: label };
  }

  skip() {
    return this._press(SKIP, '넘기기');
  }

  togglePause() {
    return this.setPaused();
  }

  async setPaused(desired) {
    if (this._pausePending) throw new Error('알림 정지/재개 요청이 이미 처리 중이에요');
    this._pausePending = true;
    try {
      const r = await this._eval(pauseScript(desired));
      if (!r) {
        const found = this.state.buttons.join(', ') || '(없음)';
        console.log(`[remote] no 알림 정지 button; buttons on the page: ${found}`);
        throw new Error('리모컨에서 "알림 정지" 버튼을 찾지 못했어요');
      }
      if (r.already) {
        if (r.label && this.state?.buttons) {
          const next = this.state.buttons.some((b) => PAUSE.test(b))
            ? this.state.buttons.map((b) => (PAUSE.test(b) ? r.label : b))
            : [...this.state.buttons, r.label];
          this._set({ state: { ...this.state, buttons: next } });
        }
        return { pressed: null, already: true, paused: r.paused };
      }
      console.log(`[remote] pressed "${r.pressed}"`);
      setTimeout(() => this._read(), 400); // label changes (알림 정지 → 알림 재시작)
      return { pressed: r.pressed, paused: r.paused };
    } finally {
      this._pausePending = false;
    }
  }

  // Stops the 영도 that's playing right now (the 리모컨's green ■ button).
  async stopVideo() {
    const r = await this._eval(stopScript(true));
    if (!r) throw new Error('지금 재생 중인 영도가 없어요 (리모컨에 정지 버튼이 없음)');
    console.log(`[remote] stopped 영도 (${r.via}): ${r.info}`);
    setTimeout(() => this._read(), 400);
    return { pressed: '영도 정지', info: r.info };
  }

  status() {
    const buttons = this.state?.buttons || [];
    return {
      connected: this.connected,
      error: this.connected ? null : this.error,
      needsLogin: !!this.state?.needsLogin,
      skipLabel: buttons.find((b) => SKIP.test(b)) || null,
      videoPlaying: !!this.state?.video,
      videoInfo: this.state?.video?.info || null,
      pauseLabel: buttons.find((b) => PAUSE.test(b)) || null,
      buttons,
      donations: this.donations,
    };
  }
}
