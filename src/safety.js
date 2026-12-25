// 원격 방송 안전 화면: with nobody at the stream PC, switch to a fallback scene when the voice feed is gone, and back
// when it returns. State table and limits: docs/plans/remote-safety-scene.md.
// Everything is driven by events OBS already sends; InputVolumeMeters is the only clock. It never touches stream or recording.
import { EventEmitter } from 'node:events';

const SIGNAL = 0.001; // -60 dB
const GAP_MS = 2000; // no meter events for longer: nothing was observed
const HOLE_MS = 1000; // pauses inside speech
const BACK_MS = 3000; // the voice has to be there this long
const WAIT_DEFAULT_S = 15;

export function cleanSafetySettings(raw) {
  const s = raw || {};
  const wait = Math.round(Number(s.waitSec));
  const out = {
    enabled: s.enabled === true,
    input: String(s.input || '').trim().slice(0, 200),
    scene: String(s.scene || '').trim().slice(0, 200),
    waitSec: Number.isFinite(wait) && wait > 0 ? Math.min(600, Math.max(5, wait)) : WAIT_DEFAULT_S,
  };
  if (out.enabled && (!out.input || !out.scene)) throw new Error('음성 입력과 대체 장면을 골라 주세요');
  return out;
}

// A dashboard on another device counts only while it answers the server's 15 s pings: a phone that lost
// signal stays on the socket until TCP gives up.
export const REMOTE_STALE_MS = 40000;
export const countRemote = (clients, now = Date.now()) =>
  [...clients].filter((c) => c.otherDevice && now - c.seen < REMOTE_STALE_MS).length;

export class SafetyScene extends EventEmitter {
  // settings() → { enabled, input, scene, waitSec }; save(patch) stores renames; isLive(); remoteDashboards() → count
  constructor(obs, { settings, save, isLive, remoteDashboards, now = Date.now, log = console.log }) {
    super();
    Object.assign(this, { obs, settings, save, isLive, remoteDashboards, now, log });
    this.gen = 0; // bumps whenever something happens that makes an action already under way wrong
    this.busy = false;
    this.lastMeter = null;
    this.inFlight = null;
    this.restoringTo = null;
    this.reset();

    obs.on('InputVolumeMeters', (d) => this._meters(d));
    obs.on('CurrentProgramSceneChanged', ({ sceneName }) => {
      if (this.engaged && sceneName === this.engaged.to) return; // our own fallback switch
      if (this.returning && sceneName === this.returning.to) return; // our own return switch
      if (this.restoringTo && sceneName === this.restoringTo) { this.restoringTo = null; return; } // our own compensating switch
      if (this.inFlight && sceneName === this.inFlight.to) return; // our own superseded switch landing late
      this._picked(sceneName);
    });
    obs.on('SceneTransitionStarted', () => this._touch());
    obs.on('StreamStateChanged', () => this._touch());
    obs.on('disconnected', () => this._forget('OBS 연결이 끊겼어요'));
    obs.on('SceneCollectionChanged', () => this._forget('OBS 장면 모음이 바뀌었어요'));
    obs.on('InputNameChanged', ({ oldInputName, inputName }) => {
      if (oldInputName && this.settings().input === oldInputName) this.save({ input: inputName });
    });
    obs.on('SceneNameChanged', ({ oldSceneName, sceneName }) => {
      if (!oldSceneName) return;
      if (this.settings().scene === oldSceneName) this.save({ scene: sceneName });
      const e = this.engaged;
      if (e?.from === oldSceneName) e.from = sceneName;
      if (e?.to === oldSceneName) e.to = sceneName;
      if (this.inFlight?.from === oldSceneName) this.inFlight.from = sceneName;
      if (this.inFlight?.pickedScene === oldSceneName) this.inFlight.pickedScene = sceneName;
    });
  }

  // forget everything (settings saved, OBS gone); the scene on air stays as it is
  reset() {
    this.gen++;
    this.engaged = null; // { from, to } while Allmind's switch stands
    this.returning = null; // { from, to } while switching back from fallback
    this.inFlight = null; // { kind: 'cut' | 'back', gen, from, to, pickedScene, voiceReturned }
    this.restoringTo = null;
    this.held = false; // somebody picked a scene over ours: no second cut until the voice has been back
    this.quietSince = null;
    this.loudSince = null;
    this.lastLoud = 0;
    this.lastMeter = null;
  }

  // a scene was chosen in Allmind (OBS sends nothing when it is the one already showing)
  picked(sceneName) {
    if (this.settings().enabled) this._picked(sceneName);
  }

  _picked(sceneName) {
    this._touch();
    if (this.inFlight && sceneName !== undefined) {
      this.inFlight.pickedScene = sceneName;
      this.inFlight.voiceReturned = false;
    }
    if (this.returning) {
      this.returning = null;
      this.held = true;
      this.log('[safety] the scene was changed by hand — staying there, not switching back');
      return;
    }
    if (!this.engaged) return;
    this.engaged = null;
    this.held = true;
    this.log('[safety] the scene was changed by hand — staying there, not switching back');
  }

  _metersFresh(t = this.now()) {
    return this.lastMeter !== null && t - this.lastMeter <= GAP_MS;
  }

  _touch() {
    this.gen++;
    this.quietSince = null;
  }

  _forget(why) {
    if (this.engaged) this.log(`[safety] ${why} — the fallback scene stays, no automatic switch back`);
    this.reset();
  }

  _meters({ inputs }) {
    const s = this.settings();
    if (!s.enabled || !s.input || !s.scene) {
      if (this.engaged || this.held || this.quietSince || this.loudSince) this.reset();
      return;
    }
    const t = this.now();
    if (!this._metersFresh(t)) this.quietSince = this.loudSince = null;
    this.lastMeter = t;

    const inp = inputs?.find((i) => i.inputName === s.input);
    if (!inp) { this.quietSince = this.loudSince = null; return; } // not active: can't tell, so never "silent"
    // [magnitude, peak, input peak]: the input peak counts too, so a muted mic with a voice in it is not silence
    const loud = (inp.inputLevelsMul || []).some((ch) => Math.max(ch[1] ?? 0, ch[2] ?? 0) >= SIGNAL);

    if (loud) {
      this.quietSince = null;
      if (this.loudSince === null || t - this.lastLoud > HOLE_MS) this.loudSince = t;
      this.lastLoud = t;
      if (t - this.loudSince < BACK_MS) return;
      this.held = false;
      if (this.engaged && !this.busy) this._run(() => this._back());
      else if (this.inFlight?.kind === 'cut' && this.inFlight.pickedScene === null) {
        this.inFlight.voiceReturned = true;
      }
      return;
    }
    if (this.loudSince !== null && t - this.lastLoud > HOLE_MS) this.loudSince = null;
    if (this.engaged || this.held || this.busy || !this.isLive() || this.remoteDashboards() > 0) {
      this.quietSince = null;
      return;
    }
    this.quietSince ??= t;
    if (t - this.quietSince >= s.waitSec * 1000) this._run(() => this._cut(s));
  }

  async _run(fn) {
    this.busy = true;
    try { await fn(); } catch (e) { this.log(`[safety] ${e.message}`); } finally { this.busy = false; }
  }

  async _restoreScene(target) {
    if (!target) return;
    this.restoringTo = target;
    try {
      await this.obs.call('SetCurrentProgramScene', { sceneName: target });
      this.log(`[safety] restored "${target}" after superseded switch`);
    } catch (e) {
      this.log(`[safety] failed to restore "${target}": ${e.message}`);
    } finally {
      if (this.restoringTo === target) this.restoringTo = null;
    }
  }

  async _cut({ input, scene }) {
    const { gen, quietSince } = this;
    const waited = Math.round((this.now() - quietSince) / 1000);
    const giveUp = (why) => { this.quietSince = null; this.log(`[safety] not switching: ${why}`); }; // wait a whole period again
    if (!this._metersFresh()) {
      this.loudSince = null;
      return giveUp('meter stream stalled');
    }
    let from, scenes;
    try {
      await this.obs.call('GetInputMute', { inputName: input });
      scenes = (await this.obs.call('GetSceneList')).scenes.map((x) => x.sceneName);
      from = (await this.obs.call('GetCurrentProgramScene')).currentProgramSceneName;
    } catch (e) {
      return gen === this.gen ? giveUp(e.message) : undefined;
    }
    // final synchronous guard (no await before SetCurrentProgramScene):
    // fresh meters, voice, dashboard, scene pick, settings or stream may have changed meanwhile
    if (gen !== this.gen || quietSince !== this.quietSince) return;
    if (this.engaged || this.held || !this.settings().enabled || !this.isLive() || this.remoteDashboards() > 0) return;
    if (!this._metersFresh()) {
      this.loudSince = null;
      return giveUp('meter stream stalled');
    }
    if (!scenes.includes(scene)) return giveUp(`there is no scene "${scene}"`);
    if (from === scene) return giveUp(`"${scene}" is already showing`);
    const mine = (this.engaged = { from, to: scene });
    const flight = (this.inFlight = { kind: 'cut', gen: this.gen, from, to: scene, pickedScene: null, voiceReturned: false });
    this.quietSince = null;
    try {
      await this.obs.call('SetCurrentProgramScene', { sceneName: scene });
    } catch (e) {
      if (this.inFlight === flight) this.inFlight = null;
      if (this.engaged === mine) {
        this.engaged = null;
        return giveUp(e.message);
      }
      return;
    }
    const sameFlight = this.inFlight === flight;
    if (sameFlight) this.inFlight = null;
    if (this.engaged !== mine) {
      if (sameFlight && flight.pickedScene && flight.pickedScene !== scene) {
        await this._restoreScene(flight.pickedScene);
      }
      return; // superseded while in flight
    }
    if (sameFlight && flight.voiceReturned && !this.held && this.settings().enabled) {
      this.engaged = null;
      await this._restoreScene(flight.from);
      return;
    }
    this.log(`[safety] no voice on "${input}" for ${waited} s and no dashboard on another device — "${from}" → "${scene}"`);
    this.emit('switched', { kind: 'fallback', from, to: scene, waited });
  }

  async _back() {
    const { gen, engaged } = this;
    if (!this._metersFresh()) {
      this.loudSince = null;
      return;
    }
    let scenes, current;
    try {
      scenes = (await this.obs.call('GetSceneList')).scenes.map((x) => x.sceneName);
      current = (await this.obs.call('GetCurrentProgramScene')).currentProgramSceneName;
    } catch (e) {
      if (gen === this.gen && engaged === this.engaged) this.loudSince = null;
      throw e;
    }
    // final synchronous guard (no await before SetCurrentProgramScene):
    // fresh meters, active voice, same engagement, no pick/reset meanwhile
    if (gen !== this.gen || engaged !== this.engaged || this.held || !this.settings().enabled) return;
    if (!this._metersFresh()) {
      this.loudSince = null;
      return;
    }
    if (this.loudSince === null) return;
    // a pick still in transition has not been announced yet, but OBS already names it as current
    if (current !== engaged.to) return this._picked();
    this.engaged = null;
    if (!scenes.includes(engaged.from)) return this.log(`[safety] the voice is back, but there is no scene "${engaged.from}" any more`);
    const ret = (this.returning = { from: engaged.to, to: engaged.from });
    const flight = (this.inFlight = { kind: 'back', gen: this.gen, from: engaged.to, to: engaged.from, pickedScene: null, voiceReturned: false });
    try {
      await this.obs.call('SetCurrentProgramScene', { sceneName: engaged.from });
    } catch (e) {
      if (this.inFlight === flight) this.inFlight = null;
      if (this.returning === ret) {
        this.returning = null;
        if (!this.engaged && !this.held) this.engaged = engaged;
        this.loudSince = null; // try again after another 3 s of voice
        throw e;
      }
      return;
    }
    const sameFlight = this.inFlight === flight;
    if (sameFlight) this.inFlight = null;
    if (this.returning !== ret) {
      if (sameFlight && flight.pickedScene && flight.pickedScene !== engaged.from) {
        await this._restoreScene(flight.pickedScene);
      }
      return; // superseded while in flight
    }
    this.returning = null;
    this.log(`[safety] the voice is back — "${engaged.to}" → "${engaged.from}"`);
    this.emit('switched', { kind: 'back', from: engaged.to, to: engaged.from });
  }
}

// the 방송 전 점검 line
export async function safetyPreflight(obs, raw) {
  const item = (status, detail, fix = '') => ({ id: 'safety', group: '화면 · 소리', label: '원격 방송 안전 화면', status, detail, fix });
  if (raw?.enabled !== true) return item('off', '꺼짐');
  const { input, scene, waitSec } = cleanSafetySettings({ ...raw, enabled: false });
  const where = '설정 창 → 원격 방송 안전 화면';
  if (!input || !scene) return item('bad', '음성 입력이나 대체 장면을 고르지 않았어요', where);
  const summary = `켜짐 · ${input} → ${scene} · ${waitSec}초`;
  if (!obs.connected) return item('warn', `${summary} (OBS에 연결되면 확인해요)`);
  try {
    const scenes = (await obs.call('GetSceneList')).scenes.map((x) => x.sceneName);
    const inputs = (await obs.call('GetInputList')).inputs.map((x) => x.inputName);
    if (!scenes.includes(scene)) return item('bad', `"${scene}" 장면이 OBS에 없어요`, where);
    if (!inputs.includes(input)) return item('bad', `"${input}" 입력이 OBS에 없어요`, where);
    // the voice must still be measured on the fallback scene, or there is no way back
    const global = Object.values(await obs.call('GetSpecialInputs')).includes(input);
    const inScene = global || (await obs.call('GetSceneItemList', { sceneName: scene })).sceneItems.some((x) => x.sourceName === input);
    if (!inScene) return item('warn', `대체 장면에 "${input}" 입력이 없어서, 자동으로 못 돌아올 수 있어요`, `OBS에서 "${scene}" 장면에도 음성 입력을 넣어 주세요`);
    return item('ok', summary);
  } catch (e) {
    return item('warn', `${summary} (OBS에서 확인하지 못했어요)`, '');
  }
}
