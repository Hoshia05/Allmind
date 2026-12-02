import { randomUUID } from 'node:crypto';

const STATE = 'christmas-tree';
const ICONS = new Set(['공', '종', '선물', '눈송이', '사탕', '리본']);
const CAPACITY = 120;
const VIEWER_MAX = 3;
const COOLDOWN = 60_000;
const TWINKLE_GAP = 3_000;
const HISTORY_MAX = 4096;
const BUILTIN_BLOCKS = ['시발', '시팔', '씨발', '개새끼', '병신', 'ㅅㅂ', 'ㅂㅅ', 'fuck', 'shit'].map((word) => word.normalize('NFKC'));
const LINK = /(?:https?:|www\.|[a-z\d-]+\.(?:com|net|org|kr|gg|io|tv|me)(?![a-z]))/iu;

function koreaDay(ms) {
  const d = new Date(ms + 9 * 3600_000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function cleanText(value, limit) {
  return [...String(value ?? '').normalize('NFKC').replace(/\s+/gu, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim()]
    .slice(0, limit).join('').trim();
}

function blocked(text, words) {
  const normal = text.toLowerCase();
  return LINK.test(normal) || [...BUILTIN_BLOCKS, ...words].some((word) => normal.includes(word));
}

function cleanList(value, limit, clean) {
  return Array.isArray(value) ? [...new Set(value.slice(0, limit).map(clean).filter(Boolean))] : [];
}

const sceneList = (value) => cleanList(value, 64, (name) => typeof name === 'string' && name.length <= 512 ? name : '');
const wordList = (value) => cleanList(value, 40, (word) => typeof word === 'string' ? cleanText(word, 32).toLowerCase() : '');
const publicOrnament = ({ id, slot, icon }) => ({ id, slot, icon });

export class ChristmasTree {
  constructor({ obs, channel, now = Date.now, load, save, deferObsProgram = false, isLayoutVisible = null, isV2Layout = null }) {
    this.obs = obs;
    this.now = now;
    this.save = save;
    this.deferObsProgram = !!deferObsProgram;
    this.isLayoutVisible = isLayoutVisible;
    this.isV2Layout = isV2Layout;
    const saved = load(STATE, {});
    const { year, month } = koreaDay(now());
    this.s = {
      enabled: saved.enabled === true,
      accepting: saved.accepting !== false,
      sceneNames: sceneList(saved.sceneNames),
      blockedWords: wordList(saved.blockedWords),
      season: Number.isInteger(saved.season) ? saved.season : month === 12 ? year : year - 1,
      ornaments: Array.isArray(saved.ornaments) ? saved.ornaments.slice(0, CAPACITY) : [],
      history: Object.assign(Object.create(null), Object.fromEntries(Object.entries(saved.history || {}).slice(0, HISTORY_MAX))),
      blockedViewers: cleanList(saved.blockedViewers, HISTORY_MAX, (uid) => typeof uid === 'string' ? uid : ''),
      star: saved.star === true,
    };
    this.scene = null;
    this.scenes = [];
    this.live = false;
    this.revision = 0;
    this.sceneEpoch = 0;
    this.scenesEpoch = 0;
    this.liveEpoch = 0;
    this.lastTwinkle = -Infinity;
    this.ch = channel(() => [['state', this.snapshot()]]);

    obs?.on('connected', () => this.refreshObs());
    obs?.on('disconnected', () => {
      this.scenesEpoch++;
      this.scenes = [];
      if (!deferObsProgram) this.setScene(null);
      else this.stageScene(null);
      this.setStreaming(false);
    });
    if (!deferObsProgram) {
      obs?.on('CurrentProgramSceneChanged', ({ sceneName }) => this.setScene(sceneName));
      obs?.on('SceneListChanged', ({ scenes } = {}) => {
        if (Array.isArray(scenes)) {
          this.scenesEpoch++;
          this.setScenes(scenes);
        } else this.refreshScenes();
      });
    }
    obs?.on('SceneNameChanged', ({ oldSceneName, sceneName }) => {
      if (!deferObsProgram && this.scene === oldSceneName) { this.scene = sceneName; this.sceneEpoch++; }
      this.scenes = sceneList(this.scenes.map((name) => name === oldSceneName ? sceneName : name));
      if (this.s.sceneNames.includes(oldSceneName)) {
        this.s.sceneNames = sceneList(this.s.sceneNames.map((name) => name === oldSceneName ? sceneName : name));
        if (!deferObsProgram) this.changed();
        else this.save(STATE, this.s);
      } else if (!deferObsProgram) this.broadcast();
    });
    if (month === 12 && this.s.season !== year) {
      this.newSeason(year);
      this.save(STATE, this.s);
    }
    if (obs?.connected) this.refreshObs();
  }

  refreshObs() {
    if (!this.deferObsProgram) {
      this.refreshScenes();
      const sceneEpoch = ++this.sceneEpoch;
      this.obs.call('GetCurrentProgramScene').then(({ currentProgramSceneName }) => {
        if (sceneEpoch === this.sceneEpoch) this.setScene(currentProgramSceneName);
      }).catch(() => {});
    }
    const liveEpoch = ++this.liveEpoch;
    this.obs.call('GetStreamStatus').then(({ outputActive }) => {
      if (liveEpoch === this.liveEpoch) this.setStreaming(outputActive === true);
    }).catch(() => {});
  }

  refreshScenes() {
    const epoch = ++this.scenesEpoch;
    this.obs.call('GetSceneList').then(({ scenes }) => {
      if (epoch === this.scenesEpoch) this.setScenes(scenes);
    }).catch(() => {});
  }

  setScenes(scenes) {
    const next = sceneList(scenes?.map((scene) => (typeof scene === 'string' ? scene : scene?.sceneName)));
    if (JSON.stringify(next) === JSON.stringify(this.scenes)) return;
    this.scenes = next;
    this.revision++;
  }

  setScene(name) {
    this.sceneEpoch++;
    this.scene = typeof name === 'string' ? name : null;
    this.broadcast();
  }

  setStreaming(active) {
    this.liveEpoch++;
    if (this.live === active) return;
    this.live = active;
    const { year, month } = koreaDay(this.now());
    if (active && month === 12 && this.s.season !== year) {
      this.newSeason(year);
      this.changed();
    } else this.broadcast();
  }

  stageScene(name) {
    this.sceneEpoch++;
    this.scene = typeof name === 'string' ? name : null;
  }

  visible() {
    if (this.isV2Layout?.()) return this.s.enabled && this.scene !== null && !!this.isLayoutVisible?.();
    return this.s.enabled && this.s.sceneNames.includes(this.scene);
  }

  snapshot() {
    const visible = this.visible();
    return {
      visible,
      star: visible && this.s.star,
      ornaments: visible ? this.s.ornaments.filter((o) => !o.hidden).map(publicOrnament) : [],
    };
  }

  status() {
    const { year, month, day } = koreaDay(this.now());
    const { enabled, accepting, season, star } = this.s;
    const visible = this.visible();
    return {
      enabled, accepting, season, star, visible, live: this.live, scene: this.scene, revision: this.revision,
      acceptingNow: enabled && accepting && this.live && month === 12,
      starReady: visible && this.live && month === 12 && day === 24 && (season !== year || !star),
    };
  }

  view() {
    const { sceneNames, ornaments, blockedWords } = this.s;
    return {
      ...this.status(), scenes: this.scenes, sceneNames, blockedWords, capacity: CAPACITY,
      ornaments: ornaments.map(({ uid, ...publicFields }) => publicFields),
    };
  }

  broadcast() {
    this.revision++;
    this.ch.send('state', this.snapshot());
  }

  changed() {
    this.save(STATE, this.s);
    this.broadcast();
  }

  newSeason(year) {
    Object.assign(this.s, { season: year, star: false, ornaments: [], history: Object.create(null) });
    this.lastTwinkle = -Infinity;
  }

  setSettings({ enabled, accepting, sceneNames, blockedWords }) {
    if (sceneNames !== undefined && this.isV2Layout?.()) {
      throw new Error('장면별 트리 표시는 오버레이 배치에서 설정해 주세요');
    }
    if (typeof enabled === 'boolean') this.s.enabled = enabled;
    if (typeof accepting === 'boolean') this.s.accepting = accepting;
    if (Array.isArray(sceneNames)) this.s.sceneNames = sceneList(sceneNames);
    if (Array.isArray(blockedWords)) this.s.blockedWords = wordList(blockedWords);
    this.changed();
  }

  handleChat(lines) {
    if (!this.s.enabled || !this.live) return;
    for (const msg of lines) {
      if (msg.kind === 'donation') {
        const at = this.now();
        if (this.visible() && at - this.lastTwinkle >= TWINKLE_GAP) {
          this.lastTwinkle = at;
          this.ch.send('twinkle', {});
        }
      } else if (msg.kind === 'chat' && this.s.accepting) {
        const command = /^!장식\s+(\S+)(?:\s+(.+))?$/u.exec(String(msg.text ?? '').trim());
        if (command && ICONS.has(command[1])) this.add(msg, command[1], command[2]);
      }
    }
  }

  add({ uid, nick, key }, icon, caption) {
    if (typeof uid !== 'string' || !uid || uid.length > 128 || uid.startsWith('test:') || this.s.blockedViewers.includes(uid)) return;
    const at = this.now();
    const { year, month } = koreaDay(at);
    if (month !== 12) return;
    if (this.s.season !== year) this.newSeason(year);
    const { ornaments, history, blockedWords } = this.s;
    if (ornaments.length >= CAPACITY) return;
    const past = history[uid];
    const messageKey = typeof key === 'string' ? key.slice(0, 128) : '';
    if (past && (past.count >= VIEWER_MAX || at - past.lastAt < COOLDOWN || (messageKey && past.key === messageKey))) return;
    if (!past && Object.keys(history).length >= HISTORY_MAX) return;
    const occupied = new Set(ornaments.map((o) => o.slot));
    let slot = 0;
    while (occupied.has(slot)) slot++;
    const name = cleanText(nick, 20);
    const line = cleanText(caption, 40);
    const rejected = line && blocked(line, blockedWords);
    const o = {
      id: randomUUID(), uid, slot, icon, nick: !name || blocked(name, blockedWords) ? '시청자' : name,
      caption: rejected ? '' : line, captionState: rejected ? 'rejected' : line ? 'pending' : 'none', hidden: false,
    };
    ornaments.push(o);
    history[uid] = { count: (past?.count || 0) + 1, lastAt: at, key: messageKey };
    this.changed();
    if (this.visible()) this.ch.send('arrival', { id: o.id, nick: o.nick });
  }

  ornament(id) {
    const o = this.s.ornaments.find((item) => item.id === id);
    if (!o) throw new Error('장식을 찾을 수 없어요');
    return o;
  }

  moderate(id, action) {
    const o = this.ornament(id);
    switch (action) {
      case 'approve':
        if (o.captionState !== 'pending' || blocked(o.caption, this.s.blockedWords)) throw new Error('승인할 문구가 없어요');
        o.captionState = 'approved';
        break;
      case 'reject':
        o.caption = '';
        o.captionState = 'rejected';
        break;
      case 'hide': o.hidden = true; break;
      case 'show':
        if (this.s.blockedViewers.includes(o.uid)) throw new Error('차단한 시청자의 장식이에요');
        o.hidden = false;
        break;
      case 'remove':
        this.s.ornaments = this.s.ornaments.filter((item) => item !== o);
        break;
      case 'block':
        if (!this.s.blockedViewers.includes(o.uid)) {
          if (this.s.blockedViewers.length >= HISTORY_MAX) throw new Error('차단 목록이 가득 찼어요');
          this.s.blockedViewers.push(o.uid);
        }
        for (const item of this.s.ornaments) if (item.uid === o.uid) item.hidden = true;
        break;
      default: throw new Error('장식 관리 동작이 올바르지 않아요');
    }
    this.changed();
  }

  cueCaption(id) {
    const o = this.ornament(id);
    if (o.hidden || o.captionState !== 'approved' || blocked(o.caption, this.s.blockedWords)) throw new Error('승인한 문구만 보여 줄 수 있어요');
    if (!this.visible()) throw new Error('트리가 보이는 장면에서 문구를 보여 줄 수 있어요');
    const nick = blocked(o.nick, this.s.blockedWords) ? '시청자' : o.nick;
    this.ch.send('caption', { id, nick, text: o.caption });
  }

  placeStar() {
    const { year, month, day } = koreaDay(this.now());
    if (month !== 12 || day !== 24) throw new Error('12월 24일(한국 시간)에 별을 올릴 수 있어요');
    if (!this.live || !this.visible()) throw new Error('방송 중에 트리가 보이는 장면에서 별을 올려 주세요');
    if (this.s.season !== year) this.newSeason(year);
    if (this.s.star) return;
    this.s.star = true;
    this.changed();
    this.ch.send('star', {});
  }

  reset(confirm) {
    if (confirm !== true) throw new Error('트리를 초기화하려면 확인해 주세요');
    const { year, month } = koreaDay(this.now());
    this.newSeason(month === 12 ? year : year - 1);
    this.changed();
  }
}

export function registerChristmasTreeRoutes(ctx, tree) {
  const base = '/api/xylem/christmas-tree';
  ctx.route('GET', base, () => tree.view());
  ctx.route('POST', base + '/settings', (body) => tree.setSettings(body));
  ctx.route('POST', base + '/moderate', ({ id, action }) => tree.moderate(id, action));
  ctx.route('POST', base + '/caption', ({ id }) => tree.cueCaption(id));
  ctx.route('POST', base + '/star', () => tree.placeStar());
  ctx.route('POST', base + '/reset', ({ confirm }) => tree.reset(confirm));
}
