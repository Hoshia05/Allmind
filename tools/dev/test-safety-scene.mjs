// 원격 방송 안전 화면 (docs/plans/remote-safety-scene.md): the state table, against a fake OBS with a fake clock.
//   node --test tools/dev/test-safety-scene.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { SafetyScene, cleanSafetySettings, safetyPreflight, countRemote, REMOTE_STALE_MS } from '../../src/safety.js';

const tick = () => new Promise((r) => setImmediate(r));

class FakeObs extends EventEmitter {
  constructor() {
    super();
    this.connected = true;
    this.scene = 'Main';
    this.scenes = ['Main', 'Game', 'BRB'];
    this.inputs = ['Mic'];
    this.special = { mic1: 'Mic' };
    this.items = {};
    this.requests = [];
    this.autoEvents = true; // OBS announces a scene change by itself
    this.fail = new Set();
    this.hold = null; // a request name → its answer waits for release()
  }
  async call(type, data = {}) {
    this.requests.push(type);
    if (this.hold === type) { this.hold = null; await new Promise((r) => { this.release = r; }); }
    if (this.fail.has(type)) throw new Error(`${type} failed`);
    switch (type) {
      case 'GetInputMute': if (!this.inputs.includes(data.inputName)) throw new Error('no input'); return { inputMuted: false };
      case 'GetCurrentProgramScene': return { currentProgramSceneName: this.scene };
      case 'GetSceneList': return { currentProgramSceneName: this.scene, scenes: this.scenes.map((sceneName) => ({ sceneName })) };
      case 'GetInputList': return { inputs: this.inputs.map((inputName) => ({ inputName })) };
      case 'GetSpecialInputs': return this.special;
      case 'GetSceneItemList': return { sceneItems: (this.items[data.sceneName] || []).map((sourceName) => ({ sourceName })) };
      case 'SetCurrentProgramScene': {
        if (!this.scenes.includes(data.sceneName)) throw new Error('no scene');
        this.scene = data.sceneName;
        if (this.autoEvents) this.emit('CurrentProgramSceneChanged', { sceneName: data.sceneName });
        return {};
      }
      default: throw new Error(`unexpected request ${type}`);
    }
  }
  pick(name) { this.scene = name; this.emit('CurrentProgramSceneChanged', { sceneName: name }); } // somebody else
  get cuts() { return this.requests.filter((r) => r === 'SetCurrentProgramScene').length; }
}

function rig(over = {}) {
  const obs = new FakeObs();
  const r = {
    obs, t: 1000, live: true, dashboards: 0, switched: [], saved: [],
    settings: { enabled: true, input: 'Mic', scene: 'BRB', waitSec: 15, ...over },
  };
  r.safety = new SafetyScene(obs, {
    settings: () => r.settings,
    save: (patch) => { Object.assign(r.settings, patch); r.saved.push(patch); },
    isLive: () => r.live,
    remoteDashboards: () => r.dashboards,
    now: () => r.t,
    log: () => {},
  });
  r.safety.on('switched', (e) => r.switched.push(e));
  // `ms` of meter events every 100 ms; level = 'quiet' | 'loud' | 'muted' | 'empty' | 'unlisted' | 'noise'
  r.feed = async (ms, level = 'quiet') => {
    const ch = { quiet: [[0, 0, 0]], loud: [[0.1, 0.2, 0.3]], muted: [[0, 0, 0.3]], empty: [], noise: [[0.0001, 0.0005, 0.0005]] };
    for (let done = 0; done < ms; done += 100) {
      r.t += 100;
      obs.emit('InputVolumeMeters', { inputs: level === 'unlisted' ? [] : [{ inputName: r.settings.input, inputLevelsMul: ch[level] }] });
      await tick();
    }
  };
  return r;
}
const engaged = async (r) => { await r.feed(15500); assert.equal(r.obs.scene, 'BRB', 'precondition: cut to the fallback'); };

test('off: no request, no event, whatever happens', async () => {
  const r = rig({ enabled: false });
  await r.feed(60000);
  r.obs.pick('Game');
  await r.feed(60000, 'loud');
  assert.deepEqual(r.obs.requests, []);
  assert.deepEqual(r.switched, []);
});

test('no voice input or no fallback scene chosen: nothing', async () => {
  for (const over of [{ input: '' }, { scene: '' }]) {
    const r = rig(over);
    await r.feed(60000);
    assert.deepEqual(r.obs.requests, []);
  }
});

test('live, silent, nobody watching for the whole waiting time: one cut, then stays', async () => {
  const r = rig();
  await r.feed(14900);
  assert.equal(r.obs.scene, 'Main', 'not before the waiting time');
  await r.feed(300);
  assert.equal(r.obs.scene, 'BRB');
  await r.feed(60000);
  assert.equal(r.obs.cuts, 1);
  assert.deepEqual(r.switched.map((e) => [e.kind, e.from, e.to]), [['fallback', 'Main', 'BRB']]);
});

test('the waiting time is the setting', async () => {
  const r = rig({ waitSec: 40 });
  await r.feed(39000);
  assert.equal(r.obs.scene, 'Main');
  await r.feed(1500);
  assert.equal(r.obs.scene, 'BRB');
});

test('silence alone is not enough: another device is watching', async () => {
  const r = rig();
  r.dashboards = 1;
  await r.feed(60000);
  assert.equal(r.obs.cuts, 0);
  r.dashboards = 0;
  await r.feed(14000);
  assert.equal(r.obs.cuts, 0, 'the whole waiting time counts from when the dashboard left');
  await r.feed(1500);
  assert.equal(r.obs.scene, 'BRB');
});

test('not live: nothing; going live starts the waiting time', async () => {
  const r = rig();
  r.live = false;
  await r.feed(60000);
  assert.equal(r.obs.cuts, 0);
  r.live = true;
  await r.feed(14000);
  assert.equal(r.obs.cuts, 0);
  await r.feed(1500);
  assert.equal(r.obs.cuts, 1);
});

test('never while audible: one loud sample restarts the waiting time', async () => {
  const r = rig();
  for (let i = 0; i < 6; i++) { await r.feed(14000); await r.feed(100, 'loud'); }
  assert.equal(r.obs.cuts, 0);
  await r.feed(60000, 'loud');
  assert.equal(r.obs.cuts, 0);
});

test('a muted mic with a voice in it is not silence; hiss under -60 dB and an empty meter are', async () => {
  const muted = rig();
  await muted.feed(60000, 'muted');
  assert.equal(muted.obs.cuts, 0);
  for (const level of ['noise', 'empty']) {
    const r = rig();
    await r.feed(16000, level);
    assert.equal(r.obs.cuts, 1, level);
  }
});

test('an input that is not in the meters (other scene, removed, renamed elsewhere) is never called silent', async () => {
  const r = rig();
  await r.feed(60000, 'unlisted');
  assert.equal(r.obs.cuts, 0);
  await r.feed(14000);
  await r.feed(100, 'unlisted');
  await r.feed(14000);
  assert.equal(r.obs.cuts, 0);
});

test('a hole in the meter events is not observed silence', async () => {
  const r = rig();
  await r.feed(10000);
  r.t += 10000; // nothing arrived for 10 s
  await r.feed(10000);
  assert.equal(r.obs.cuts, 0);
  await r.feed(5500);
  assert.equal(r.obs.cuts, 1);
});

test('voice back for 3 s: back to the earlier scene', async () => {
  const r = rig();
  await engaged(r);
  await r.feed(2800, 'loud');
  assert.equal(r.obs.scene, 'BRB', 'not before 3 s');
  await r.feed(400, 'loud');
  assert.equal(r.obs.scene, 'Main');
  assert.deepEqual(r.switched.map((e) => e.kind), ['fallback', 'back']);
});

test('speech with short pauses counts as voice; isolated clicks do not', async () => {
  const talk = rig();
  await engaged(talk);
  for (let i = 0; i < 6; i++) { await talk.feed(400, 'loud'); await talk.feed(500); }
  assert.equal(talk.obs.scene, 'Main');
  const clicks = rig();
  await engaged(clicks);
  for (let i = 0; i < 10; i++) { await clicks.feed(100, 'loud'); await clicks.feed(2000); }
  assert.equal(clicks.obs.scene, 'BRB');
});

test('somebody picks a scene while engaged: stays there, no switch back, no second cut', async () => {
  const r = rig();
  await engaged(r);
  r.obs.pick('Game');
  await r.feed(60000);
  assert.equal(r.obs.scene, 'Game');
  assert.equal(r.obs.cuts, 1);
  await r.feed(10000, 'loud');
  assert.equal(r.obs.scene, 'Game');
  assert.equal(r.obs.cuts, 1);
  await r.feed(16000); // the voice was back once: armed again
  assert.equal(r.obs.scene, 'BRB');
});

test('away and back to the fallback by hand is a pick too', async () => {
  const r = rig();
  await engaged(r);
  r.obs.pick('Game');
  r.obs.pick('BRB');
  await r.feed(10000, 'loud');
  assert.equal(r.obs.scene, 'BRB');
  assert.equal(r.obs.cuts, 1);
});

test('the fallback pressed again in Allmind (no OBS event) is a pick', async () => {
  const r = rig();
  await engaged(r);
  r.safety.picked();
  await r.feed(10000, 'loud');
  assert.equal(r.obs.scene, 'BRB');
});

test('a scene change OBS has not announced yet still wins over the switch back', async () => {
  const r = rig();
  await engaged(r);
  r.obs.scene = 'Game'; // in transition: GetCurrentProgramScene names it already
  await r.feed(10000, 'loud');
  assert.equal(r.obs.scene, 'Game');
  assert.equal(r.obs.cuts, 1);
});

test('a scene change or a starting transition restarts the waiting time', async () => {
  const r = rig();
  await r.feed(14000);
  r.obs.pick('Game');
  await r.feed(14000);
  r.obs.emit('SceneTransitionStarted', {});
  await r.feed(14000);
  assert.equal(r.obs.cuts, 0);
});

test('voice or a dashboard arriving while OBS is being asked cancels the cut', async () => {
  for (const what of ['voice', 'dashboard', 'pick']) {
    const r = rig();
    r.obs.hold = 'GetSceneList';
    await r.feed(15500);
    if (what === 'voice') await r.feed(100, 'loud');
    if (what === 'dashboard') r.dashboards = 1;
    if (what === 'pick') r.obs.pick('Game');
    r.obs.release();
    await tick(); await tick();
    assert.equal(r.obs.cuts, 0, what);
  }
});

test('regression (in-flight race): delayed OBS queries before SetCurrentProgramScene cancel cut and return', async () => {
  // cut: voice/pick/disable while GetCurrentProgramScene is held
  for (const what of ['voice', 'pick', 'disabled']) {
    const r = rig();
    r.obs.hold = 'GetCurrentProgramScene';
    await r.feed(15500);
    if (what === 'voice') await r.feed(100, 'loud');
    if (what === 'pick') r.obs.pick('Game');
    if (what === 'disabled') { r.settings.enabled = false; r.safety.reset(); }
    r.obs.release();
    await tick(); await tick();
    assert.equal(r.obs.cuts, 0, `cut cancelled on ${what}`);
  }

  // back: unannounced scene change while GetSceneList is held must not be overwritten
  {
    const r = rig();
    await engaged(r);
    r.obs.hold = 'GetSceneList';
    await r.feed(3200, 'loud');
    r.obs.scene = 'Game'; // in transition, no event yet
    r.obs.release();
    await tick(); await tick();
    assert.equal(r.obs.scene, 'Game', 'unannounced pick wins over return');
    assert.equal(r.obs.cuts, 1, 'no return SetCurrentProgramScene');
  }

  // back: manual pick or voice drop while GetCurrentProgramScene is held cancels return
  for (const what of ['pick', 'voice-drop']) {
    const r = rig();
    await engaged(r);
    r.obs.hold = 'GetCurrentProgramScene';
    await r.feed(3200, 'loud');
    if (what === 'pick') r.obs.pick('Game');
    if (what === 'voice-drop') await r.feed(1200, 'quiet');
    r.obs.release();
    await tick(); await tick();
    assert.equal(r.obs.cuts, 1, `return cancelled on ${what}`);
  }
});

test('regression (in-flight race): stale SetCurrentProgramScene completion cannot leave wrong scene or resurrect engaged', async () => {
  // (a) cut superseded by manual pick while SetCurrentProgramScene is in flight -> final scene is the manual pick
  {
    const r = rig();
    r.obs.hold = 'SetCurrentProgramScene';
    await r.feed(15500);
    assert.equal(r.obs.cuts, 1);
    r.obs.pick('Game');
    r.obs.release();
    await tick(); await tick(); await tick();
    assert.equal(r.obs.scene, 'Game', 'manual pick must win as final scene over delayed fallback');
    assert.equal(r.obs.cuts, 2, 'manual pick must be re-issued after delayed fallback settles');
    assert.deepEqual(r.switched, [], 'stale cut must not emit switched');
    assert.equal(r.safety.engaged, null);
    assert.equal(r.safety.held, true);
  }

  // (b) voice returned during delayed fallback -> original scene is restored once fallback settles
  {
    const r = rig();
    r.obs.hold = 'SetCurrentProgramScene';
    await r.feed(15500);
    assert.equal(r.obs.cuts, 1);
    await r.feed(3200, 'loud');
    r.obs.release();
    await tick(); await tick(); await tick();
    assert.equal(r.obs.scene, 'Main', 'original scene must be restored when voice returns during delayed fallback');
    assert.equal(r.obs.cuts, 2, 'restore SetCurrentProgramScene issued after delayed fallback settles');
    assert.equal(r.safety.engaged, null);
    assert.equal(r.safety.returning, null);
    assert.deepEqual(r.switched, [], 'superseded cut must not emit switched');
  }

  // (b2) voice returned then manual pick during delayed fallback -> manual pick wins as final scene
  {
    const r = rig();
    r.obs.hold = 'SetCurrentProgramScene';
    await r.feed(15500);
    assert.equal(r.obs.cuts, 1);
    await r.feed(3200, 'loud');
    r.obs.pick('Game');
    r.obs.release();
    await tick(); await tick(); await tick();
    assert.equal(r.obs.scene, 'Game', 'manual pick must win over voice return during delayed fallback');
    assert.equal(r.obs.cuts, 2);
    assert.equal(r.safety.engaged, null);
    assert.equal(r.safety.held, true);
    assert.deepEqual(r.switched, []);
  }

  // (c) reset/disconnect during delayed fallback -> no follow-up command sent, state stays cleared
  for (const what of ['reset', 'disconnected']) {
    const r = rig();
    r.obs.hold = 'SetCurrentProgramScene';
    await r.feed(15500);
    assert.equal(r.obs.cuts, 1);
    if (what === 'reset') r.safety.reset();
    if (what === 'disconnected') r.obs.emit('disconnected');
    r.obs.release();
    await tick(); await tick(); await tick();
    assert.equal(r.obs.scene, 'BRB', `${what}: no compensating switch sent after reset/disconnect`);
    assert.equal(r.obs.cuts, 1, `${what}: must not issue another SetCurrentProgramScene`);
    assert.equal(r.safety.engaged, null);
    assert.equal(r.safety.returning, null);
    assert.deepEqual(r.switched, [], `${what}: stale cut must not emit switched`);
  }

  // back superseded by disconnect while SetCurrentProgramScene is in flight (reject path must not resurrect engaged)
  {
    const r = rig();
    await engaged(r);
    r.switched.length = 0;
    r.obs.hold = 'SetCurrentProgramScene';
    r.obs.fail.add('SetCurrentProgramScene');
    await r.feed(3200, 'loud');
    assert.equal(r.obs.cuts, 2);
    r.obs.emit('disconnected');
    r.obs.release();
    await tick(); await tick();
    assert.equal(r.obs.scene, 'BRB', 'failed/disconnected return leaves scene on BRB');
    assert.equal(r.safety.engaged, null, 'disconnected return must not resurrect engaged');
    assert.equal(r.safety.returning, null);
    assert.deepEqual(r.switched, [], 'failed/stale return must not emit switched');
  }
});

test('regression (stalled meters): OBS query stalling past meter gap does not cut or return without fresh meters', async () => {
  // cut: meters stop during GetSceneList
  {
    const r = rig();
    r.obs.hold = 'GetSceneList';
    await r.feed(15500);
    r.t += 3000; // > GAP_MS (2000) with no InputVolumeMeters arriving
    r.obs.release();
    await tick(); await tick();
    assert.equal(r.obs.cuts, 0, 'stalled meters must not trigger fallback cut');
    assert.equal(r.obs.scene, 'Main');
    // quiet timer was reset: must observe a full waiting period of fresh silent meters before cutting
    await r.feed(14000);
    assert.equal(r.obs.cuts, 0, 'must wait full period after stall reset');
    await r.feed(1500);
    assert.equal(r.obs.scene, 'BRB');
    assert.equal(r.obs.cuts, 1);
  }

  // back: meters stop during GetCurrentProgramScene
  {
    const r = rig();
    await engaged(r);
    r.obs.hold = 'GetCurrentProgramScene';
    await r.feed(3200, 'loud');
    r.t += 3000; // > GAP_MS (2000) with no InputVolumeMeters arriving
    r.obs.release();
    await tick(); await tick();
    assert.equal(r.obs.cuts, 1, 'stalled meters must not trigger return');
    assert.equal(r.obs.scene, 'BRB');
  }
});

test('missing fallback, missing input, or already showing: nothing, and not asked again for a waiting time', async () => {
  for (const setup of [(r) => { r.settings.scene = 'Gone'; }, (r) => { r.obs.inputs = []; }, (r) => { r.obs.scene = 'BRB'; }]) {
    const r = rig();
    setup(r);
    await r.feed(29000);
    assert.equal(r.obs.cuts, 0);
    assert.equal(r.obs.requests.filter((x) => x === 'GetInputMute').length, 1);
    await r.feed(10000, 'loud');
    assert.equal(r.obs.cuts, 0, 'already showing is not "switched by us"');
  }
});

test('a refused switch is not treated as switched', async () => {
  const r = rig();
  r.obs.fail.add('SetCurrentProgramScene');
  await r.feed(16000);
  assert.deepEqual(r.switched, []);
  r.obs.fail.clear();
  r.obs.pick('BRB');
  await r.feed(10000, 'loud');
  assert.equal(r.obs.scene, 'BRB');
});

test('the earlier scene is gone: nothing', async () => {
  const r = rig();
  await engaged(r);
  r.obs.scenes = ['Game', 'BRB'];
  await r.feed(10000, 'loud');
  assert.equal(r.obs.scene, 'BRB');
  assert.equal(r.obs.cuts, 1);
});

test('the stream stopping while engaged stops nothing', async () => {
  const r = rig();
  await engaged(r);
  r.live = false;
  await r.feed(30000);
  assert.equal(r.obs.cuts, 1);
  assert.ok(!r.obs.requests.some((x) => /Stream|Record/.test(x)));
});

test('OBS disconnect, scene collection change and a saved setting forget the switch', async () => {
  for (const what of [(r) => r.obs.emit('disconnected'), (r) => r.obs.emit('SceneCollectionChanged', {}), (r) => r.safety.reset()]) {
    const r = rig();
    await engaged(r);
    what(r);
    await r.feed(10000, 'loud');
    assert.equal(r.obs.scene, 'BRB');
  }
});

test('renames in OBS are followed, also while engaged', async () => {
  const r = rig();
  await engaged(r);
  r.obs.inputs = ['Voice'];
  r.obs.emit('InputNameChanged', { oldInputName: 'Mic', inputName: 'Voice' });
  r.obs.scenes = ['Start', 'Game', 'Break'];
  r.obs.scene = 'Break';
  r.obs.emit('SceneNameChanged', { oldSceneName: 'BRB', sceneName: 'Break' });
  r.obs.emit('SceneNameChanged', { oldSceneName: 'Main', sceneName: 'Start' });
  assert.equal(r.settings.input, 'Voice');
  assert.equal(r.settings.scene, 'Break');
  await r.feed(4000, 'loud');
  assert.equal(r.obs.scene, 'Start');
});

test('settings: off and 15 s by default, clamped, choices required when on', () => {
  assert.deepEqual(cleanSafetySettings({}), { enabled: false, input: '', scene: '', waitSec: 15 });
  assert.equal(cleanSafetySettings({ waitSec: 1 }).waitSec, 5);
  assert.equal(cleanSafetySettings({ waitSec: 99999 }).waitSec, 600);
  assert.equal(cleanSafetySettings({ waitSec: 'x' }).waitSec, 15);
  assert.throws(() => cleanSafetySettings({ enabled: true, input: 'Mic' }), /골라/);
  assert.equal(cleanSafetySettings({ enabled: true, input: 'Mic', scene: 'BRB' }).enabled, true);
});

test('방송 전 점검: off, on, missing scene or input, unreachable return', async () => {
  const obs = new FakeObs();
  const on = { enabled: true, input: 'Mic', scene: 'BRB', waitSec: 15 };
  assert.equal((await safetyPreflight(obs, { enabled: false })).status, 'off');
  assert.deepEqual(obs.requests, []);
  const good = await safetyPreflight(obs, on);
  assert.equal(good.status, 'ok');
  assert.match(good.detail, /Mic.*BRB.*15초/);
  assert.match((await safetyPreflight(obs, { ...on, scene: 'Gone' })).detail, /Gone/);
  assert.equal((await safetyPreflight(obs, { ...on, scene: 'Gone' })).status, 'bad');
  assert.equal((await safetyPreflight(obs, { ...on, input: 'Gone' })).status, 'bad');
  obs.special = {};
  assert.equal((await safetyPreflight(obs, on)).status, 'warn');
  obs.items = { BRB: ['Mic'] };
  assert.equal((await safetyPreflight(obs, on)).status, 'ok');
  obs.connected = false;
  assert.equal((await safetyPreflight(obs, on)).status, 'warn');
});

test('only other-device dashboards that answered lately count', () => {
  const now = 100000;
  const clients = [
    { otherDevice: false, seen: now },
    { otherDevice: true, seen: now - REMOTE_STALE_MS + 1 },
    { otherDevice: true, seen: now - REMOTE_STALE_MS },
  ];
  assert.equal(countRemote(clients, now), 1);
});

