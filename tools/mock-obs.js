// Fake OBS for testing Allmind without the stream PC.
//  - obs-websocket v5 on ws://127.0.0.1:4455 (MOCK_OBS_PORT) (password via MOCK_OBS_PASSWORD)
//  - Chrome DevTools endpoint on http://127.0.0.1:9222 (MOCK_CDP_PORT) pretending to be the 영도 browser source
// Simulates: a BGM media source that "plays" (20s per track), a 영도 that
// makes sound for 8s every 25s, and a YouTube ad with a skip button.
// Run: npm install && npm run mock
import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { WebSocketServer } from 'ws';

const DONATION = process.env.MOCK_DONATION || '영도';
const MOCK_START = Date.now();
const BGM = process.env.MOCK_BGM || 'BGM Player';
const PASSWORD = process.env.MOCK_OBS_PASSWORD || '';
// Ports: the defaults match a real setup; parallel sessions override them (MOCK_OBS_PORT / MOCK_CDP_PORT / MOCK_CHZZK_PORT).
const OBS_PORT = Number(process.env.MOCK_OBS_PORT || 4455);
const CDP_PORT = Number(process.env.MOCK_CDP_PORT || 9222);
const CHZZK_PORT = Number(process.env.MOCK_CHZZK_PORT || 9333);
const TRACK_MS = Number(process.env.MOCK_TRACK_MS || 20000);

const inputs = new Map([
  [DONATION, { kind: 'browser_source', settings: { url: 'https://chzzk.naver.com/widget/video-donation?token=abc', width: 1280, height: 720 }, volumeDb: 0 }],
  ['Mic', { kind: 'wasapi_input_capture', settings: {}, volumeDb: 0 }],
  ['도네 알림', { kind: 'browser_source', settings: { url: 'https://weflab.com/page/alert', width: 1280, height: 720 }, volumeDb: 0 }],
]);
// more sources for the OBS panel (pins): audio ones + video-only ones (GetInputVolume fails for those, like OBS)
inputs.set('Desktop Audio', { kind: 'wasapi_output_capture', settings: {}, volumeDb: -3 });
inputs.set('Discord', { kind: 'wasapi_process_output_capture', settings: {}, volumeDb: -8 });
inputs.set('Webcam', { kind: 'dshow_input', settings: {}, noAudio: true });
inputs.set('공지 텍스트', { kind: 'text_gdiplus_v3', settings: {}, noAudio: true });
inputs.set('Game Capture', { kind: 'game_capture', settings: {}, noAudio: true });
// scene items with an enabled state (ids ≥ 10; the BGM items keep 2/3)
const items = {
  Main: [{ sourceName: 'Game Capture', sceneItemId: 10, enabled: true }, { sourceName: 'Webcam', sceneItemId: 11, enabled: true }, { sourceName: '공지 텍스트', sceneItemId: 12, enabled: false }],
  'Just Chatting': [{ sourceName: 'Webcam', sceneItemId: 10, enabled: true }, { sourceName: '공지 텍스트', sceneItemId: 11, enabled: true }],
};
const findItem = (sceneName, pred) => (items[sceneName] || []).find(pred);
if (!process.env.MOCK_NO_BGM) inputs.set(BGM, { kind: 'ffmpeg_source', settings: {}, volumeDb: 0 });

let statSkips = 0;
let shotCount = 0;
if (process.env.MOCK_COUNT) setInterval(() => { console.log('SHOTS/s', shotCount); shotCount = 0; }, 1000);
const scene = { list: ['Main', 'Just Chatting', 'BRB', 'Ending'], current: 'Main' };
const media = { state: 'OBS_MEDIA_STATE_NONE', cursor: 0, duration: TRACK_MS, file: null };
// MOCK_BGM_AUTOPLAY=1: like real OBS loading a visible media source — it starts playing on its own
if (process.env.MOCK_BGM_AUTOPLAY) Object.assign(media, { state: 'OBS_MEDIA_STATE_PLAYING', file: 'autoplay' });
const t0 = Date.now();
// MOCK_YD_INTRO=1: a real 영도's shape — 1 s alert, 5 s silence, then the video
const donationLoud = process.env.MOCK_YD_INTRO
  ? () => { const t = (Date.now() - t0) % 40000; return (t > 5000 && t < 6000) || (t > 11000 && t < 25000); }
  : () => (Date.now() - t0) % 25000 > 5000 && (Date.now() - t0) % 25000 < 13000;
const adShowing = () => donationLoud() && !adSkipped;
let adSkipped = false;
setInterval(() => { if (!donationLoud()) adSkipped = false; }, 500);

// Optional real JPEG frames (MOCK_FRAMES=dir with v00.jpg… and idle.jpg) so
// frame rates can be measured; otherwise SVG drawings are used.
import fs from 'node:fs';
import path from 'node:path';
const FRAMES_DIR = process.env.MOCK_FRAMES;
const frames = FRAMES_DIR ? fs.readdirSync(FRAMES_DIR).filter((f) => /^v\d+\.jpg$/.test(f)).sort().map((f) => fs.readFileSync(`${FRAMES_DIR}/${f}`)) : [];
const idleFrame = FRAMES_DIR ? fs.readFileSync(`${FRAMES_DIR}/idle.jpg`) : null;
// "video" plays at 30 fps while a 영도 is on
const VIDEO_FPS = Number(process.env.MOCK_VIDEO_FPS || 30);
const currentJpeg = () => (donationLoud() ? frames[Math.floor((Date.now() / (1000 / VIDEO_FPS)) % frames.length)] : idleFrame);
const SCREENSHOT_MS = Number(process.env.MOCK_SCREENSHOT_MS || 40); // OBS screenshot cost
const NO_SCREENCAST = !!process.env.MOCK_NO_SCREENCAST;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------------- obs-websocket ----------------
const wss = new WebSocketServer({ port: OBS_PORT });
const clients = new Set();
function broadcast(eventType, eventData, mask) {
  for (const c of clients) {
    if (c.subs & mask) c.ws.send(JSON.stringify({ op: 5, d: { eventType, eventIntent: mask, eventData } }));
  }
}

wss.on('connection', (ws) => {
  const c = { ws, subs: 0, identified: false };
  const salt = crypto.randomBytes(16).toString('base64');
  const challenge = crypto.randomBytes(16).toString('base64');
  ws.send(JSON.stringify({
    op: 0,
    d: { obsWebSocketVersion: '5.5.0-mock', rpcVersion: 1, ...(PASSWORD ? { authentication: { salt, challenge } } : {}) },
  }));
  ws.on('message', (raw) => {
    const { op, d } = JSON.parse(raw);
    if (op === 1) {
      if (PASSWORD) {
        const h = (s) => crypto.createHash('sha256').update(s).digest('base64');
        if (d.authentication !== h(h(PASSWORD + salt) + challenge)) return ws.close(4009, 'Authentication failed.');
      }
      c.subs = d.eventSubscriptions;
      c.identified = true;
      clients.add(c);
      ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
      log('client identified');
    }
    // MOCK_OBS_LOADING_MS=8000: like real OBS right after it starts — the WebSocket accepts connections
    // but every request fails with 207 "not ready" until the scene collection has loaded
    if (op === 6 && c.identified && Date.now() - MOCK_START < Number(process.env.MOCK_OBS_LOADING_MS || 0)) {
      return ws.send(JSON.stringify({ op: 7, d: { requestType: d.requestType, requestId: d.requestId, requestStatus: { result: false, code: 207, comment: 'OBS is not ready to perform the request.' } } }));
    }
    if (op === 6 && d.requestType === 'GetSourceScreenshot') shotCount++;
    if (op === 6 && c.identified && d.requestType === 'GetSourceScreenshot' && FRAMES_DIR && inputs.has(d.requestData.sourceName)) {
      // real JPEG, with a realistic delay for OBS rendering + encoding
      setTimeout(() => ws.send(JSON.stringify({ op: 7, d: { requestType: d.requestType, requestId: d.requestId, requestStatus: { result: true, code: 100 }, responseData: { imageData: 'data:image/jpg;base64,' + currentJpeg().toString('base64') } } })), SCREENSHOT_MS);
      return;
    }
    if (op === 6 && c.identified) {
      let responseData = {};
      let ok = true;
      let comment = '';
      try {
        if (process.env.MOCK_REQS) reqCounts[d.requestType] = (reqCounts[d.requestType] || 0) + 1;
        responseData = handle(d.requestType, d.requestData || {}) || {};
      } catch (e) {
        ok = false;
        comment = e.message;
      }
      ws.send(JSON.stringify({ op: 7, d: { requestType: d.requestType, requestId: d.requestId, requestStatus: { result: ok, code: ok ? 100 : 600, comment }, responseData } }));
    }
  });
  ws.on('close', () => clients.delete(c));
});

function need(name) {
  const i = inputs.get(name);
  if (!i) throw new Error(`No source was found by the name of \`${name}\`.`);
  return i;
}

// recording (for the ⭐ marker feature). MOCK_REC_DIR = where "videos" go;
// MOCK_NO_CHAPTERS = behave like an OBS without Hybrid MP4 chapter support.
const REC_DIR = process.env.MOCK_REC_DIR || '/tmp/mock-rec';
const sceneAdds = {};
const reqCounts = {};
if (process.env.MOCK_REQS) setInterval(() => { console.log('REQS/20s', JSON.stringify(reqCounts)); for (const k in reqCounts) delete reqCounts[k]; }, 20000);
const rec = { active: false, paused: false, acc: 0, since: 0, path: '', firstPath: '', chapters: [], splits: 0 };
// OBS's stream output: live unless MOCK_OFFLINE; StartStream / StopStream switch it (and the mock YouTube)
const stream = { active: !process.env.MOCK_OFFLINE };
const recMs = () => rec.acc + (rec.active && !rec.paused ? Date.now() - rec.since : 0);
const recState = (s, extra = {}) => broadcast('RecordStateChanged', { outputActive: rec.active, outputState: 'OBS_WEBSOCKET_OUTPUT_' + s, outputPath: null, ...extra }, 1 << 6);
function recHandle(type, d) {
  const pad = (n) => String(n).padStart(2, '0');
  switch (type) {
    case 'GetRecordStatus': return { outputActive: rec.active, outputPaused: rec.paused, outputTimecode: '', outputDuration: Math.round(recMs()), outputBytes: 0 };
    case 'GetRecordDirectory': return { recordDirectory: REC_DIR };
    case 'GetOutputSettings': // like OBS: the record output's path stays the first file through splits
      if (d.outputName !== 'adv_file_output' || !rec.firstPath) throw new Error('No output was found by the name.');
      return { outputSettings: { path: rec.firstPath } };
    case 'StartRecord': {
      if (rec.active) throw new Error('Record is already active.');
      const n = new Date();
      Object.assign(rec, { active: true, paused: false, acc: 0, since: Date.now(), chapters: [],
        path: `${REC_DIR}/${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())} ${pad(n.getHours())}-${pad(n.getMinutes())}-${pad(n.getSeconds())}.mp4` });
      rec.firstPath = rec.path; // like real OBS, STARTED / STOPPED keep reporting this one after a split
      fs.mkdirSync(REC_DIR, { recursive: true });
      log('record start', rec.path);
      setTimeout(() => recState('STARTING'), 10);
      setTimeout(() => recState('STARTED', { outputPath: rec.firstPath }), 60);
      return;
    }
    case 'StopRecord': {
      if (!rec.active) throw new Error('Record is not active.');
      rec.acc = recMs(); rec.active = false; rec.paused = false;
      // MOCK_REC_SIZE=bytes: write a "video" of that size (for the Drive upload tests)
      fs.writeFileSync(rec.path, process.env.MOCK_REC_SIZE ? crypto.randomBytes(Number(process.env.MOCK_REC_SIZE)) : JSON.stringify({ mock: true, durationMs: rec.acc, chapters: rec.chapters }));
      log('record stop', rec.path, (rec.acc / 1000).toFixed(1) + 's', rec.chapters.length, 'chapters');
      setTimeout(() => recState('STOPPING'), 10);
      const outputPath = rec.firstPath;
      setTimeout(() => recState('STOPPED', { outputPath }), Number(process.env.MOCK_STOP_MS || 2500)); // OBS finishes the file first
      return { outputPath };
    }
    // 파트 나누기: MOCK_SPLIT_FAIL=1 → OBS refuses (like a format without splitting);
    // MOCK_SPLIT_RESET=1 → the output duration starts at 0 again in the new file (otherwise it keeps counting)
    case 'SplitRecordFile': {
      if (!rec.active) throw Object.assign(new Error('Record is not active.'), { code: 501 });
      if (process.env.MOCK_SPLIT_FAIL) throw Object.assign(new Error('Recording format does not support splitting.'), { code: 702 });
      const old = rec.path;
      fs.writeFileSync(old, process.env.MOCK_REC_SIZE ? crypto.randomBytes(Number(process.env.MOCK_REC_SIZE)) : JSON.stringify({ mock: true, durationMs: recMs(), chapters: rec.chapters }));
      const n = new Date();
      rec.splits++;
      rec.path = `${REC_DIR}/${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())} ${pad(n.getHours())}-${pad(n.getMinutes())}-${pad(n.getSeconds())}_${rec.splits}.mp4`;
      if (process.env.MOCK_SPLIT_RESET) { rec.acc = 0; rec.since = Date.now(); }
      rec.chapters = [];
      log('record split', old, '→', rec.path);
      setTimeout(() => broadcast('RecordFileChanged', { oldOutputPath: old, newOutputPath: rec.path }, 1 << 6), 150);
      return;
    }
    case 'PauseRecord': rec.acc = recMs(); rec.paused = true; setTimeout(() => recState('PAUSED'), 10); return;
    case 'ResumeRecord': rec.since = Date.now(); rec.paused = false; setTimeout(() => recState('RESUMED'), 10); return;
    case 'CreateRecordChapter':
      if (process.env.MOCK_NO_CHAPTERS) throw new Error('Current recording format does not support chapters.');
      if (!rec.active) throw new Error('Record is not active.');
      rec.chapters.push({ t: recMs() / 1000, name: d.chapterName ?? `Unnamed ${rec.chapters.length + 1}` });
      log('chapter', rec.chapters.at(-1));
      return;
  }
  return undefined;
}

// MOCK_SKIP_EVERY_MS: OBS skips a few frames every N ms (like a heavy stinger);
// MOCK_SKIP_TRANSITION=1: those bursts happen during a scene transition.
let burstSkips = 0;
if (process.env.MOCK_SKIP_EVERY_MS) setInterval(() => {
  if (process.env.MOCK_SKIP_TRANSITION) broadcast('SceneTransitionStarted', { transitionName: 'Stinger' }, 1 << 4);
  setTimeout(() => { burstSkips += 8; }, 300);
  if (process.env.MOCK_SKIP_TRANSITION) setTimeout(() => broadcast('SceneTransitionEnded', { transitionName: 'Stinger' }, 1 << 4), 1500);
}, Number(process.env.MOCK_SKIP_EVERY_MS));

function handle(type, d) {
  switch (type) {
    case 'GetRecordStatus': case 'GetRecordDirectory': case 'GetOutputSettings': case 'StartRecord': case 'StopRecord': case 'SplitRecordFile': case 'PauseRecord': case 'ResumeRecord': case 'CreateRecordChapter':
      return recHandle(type, d);
    case 'GetVersion': return { obsVersion: '31.0.0-mock' };
    // test helper: node tools/dev/obs.mjs MockEmit '{"eventType":"StreamStateChanged","eventData":{…}}' sends any event
    case 'MockEmit': broadcast(d.eventType, d.eventData || {}, 0x7ff); return {};
    case 'GetProfileParameter': { // recording settings for the 방송 전 점검 (MOCK_REC_FORMAT, MOCK_REC_TRACKS = bitmask)
      const v = { 'Output/Mode': 'Advanced', 'AdvOut/RecFormat2': process.env.MOCK_REC_FORMAT || 'hybrid_mp4', 'AdvOut/RecTracks': process.env.MOCK_REC_TRACKS || '31' }[`${d.parameterCategory}/${d.parameterName}`];
      return { parameterValue: v ?? null, defaultParameterValue: null };
    }
    // MOCK_OBS_STRUGGLES=1: OBS skips frames while it's busy making screenshots
    case 'GetStats': { const sec = (Date.now() - t0) / 1000; return { renderSkippedFrames: process.env.MOCK_OBS_STRUGGLES ? (statSkips += 3) : burstSkips, renderTotalFrames: Math.round(sec * 60), outputSkippedFrames: 0, outputTotalFrames: Math.round(sec * 60), activeFps: 60, cpuUsage: 7.5 }; }
    case 'GetInputList': return { inputs: [...inputs].map(([n, i]) => ({ inputName: n, inputKind: i.kind })) };
    case 'GetCurrentProgramScene': return { currentProgramSceneName: scene.current };
    case 'SetCurrentProgramScene':
      if (!scene.list.includes(d.sceneName)) throw new Error('no scene');
      scene.current = d.sceneName; log('scene →', d.sceneName);
      // MOCK_TRANSITION_MS=N: like OBS, SceneTransitionStarted goes out at once and CurrentProgramSceneChanged only when the transition ends
      // (GetCurrentProgramScene already names the destination in between)
      if (process.env.MOCK_TRANSITION_MS) {
        setTimeout(() => broadcast('SceneTransitionStarted', { transitionName: 'Fade' }, 1 << 4), 5);
        setTimeout(() => broadcast('CurrentProgramSceneChanged', { sceneName: d.sceneName }, 1 << 2), Number(process.env.MOCK_TRANSITION_MS));
      } else setTimeout(() => broadcast('CurrentProgramSceneChanged', { sceneName: d.sceneName }, 1 << 2), 30);
      return;
    case 'GetSpecialInputs': return { desktop1: 'Desktop Audio', mic1: 'Mic' };
    case 'GetInputMute': need(d.inputName); return { inputMuted: !!need(d.inputName).muted };
    case 'ToggleInputMute': {
      const i = need(d.inputName); i.muted = !i.muted; log('mute', d.inputName, i.muted);
      setTimeout(() => broadcast('InputMuteStateChanged', { inputName: d.inputName, inputMuted: i.muted }, 1 << 3), 20);
      return { inputMuted: i.muted };
    }
    case 'StartStream':
      if (stream.active) throw new Error('Stream is already active.');
      stream.active = true; log('stream start');
      setTimeout(() => broadcast('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' }, 1 << 6), 50);
      mockYouTubeStreaming(true);
      return;
    case 'StopStream':
      if (!stream.active) throw new Error('Stream is not active.');
      stream.active = false; log('stream stop');
      setTimeout(() => broadcast('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' }, 1 << 6), 50);
      mockYouTubeStreaming(false);
      return;
    case 'GetStreamStatus': {
      const sec = (Date.now() - t0) / 1000;
      const drops = process.env.MOCK_DROPS ? Math.floor(sec * 2) : 0;
      return { outputActive: stream.active, outputReconnecting: false, outputBytes: Math.round(sec * 6000 * 125 * (0.95 + Math.random() * 0.1)),
        outputTotalFrames: Math.round(sec * 60), outputSkippedFrames: drops, outputCongestion: process.env.MOCK_DROPS ? 0.4 : 0.02, outputDuration: sec * 1000 };
    }
    case 'GetVideoSettings': return { baseWidth: 1920, baseHeight: 1080, outputWidth: 1920, outputHeight: 1080 };
    case 'GetSceneList': return { currentProgramSceneName: scene.current, scenes: scene.list.map((n, i, a) => ({ sceneName: n, sceneIndex: a.length - 1 - i })).reverse() };
    case 'GetInputSettings': { const i = need(d.inputName); return { inputKind: i.kind, inputSettings: i.settings }; }
    case 'GetInputDefaultSettings': return { defaultInputSettings: d.inputKind === 'browser_source' ? { width: 800, height: 600 } : {} };
    case 'SetInputSettings': {
      const i = need(d.inputName);
      Object.assign(i.settings, d.inputSettings);
      if (d.inputName === BGM && d.inputSettings.local_file) {
        // Like OBS: switching files fires a stray "ended" for the old one, then opens the new one.
        if (media.file) broadcast('MediaInputPlaybackEnded', { inputName: BGM }, 1 << 8);
        media.file = d.inputSettings.local_file;
        media.cursor = 0;
        media.duration = mockDuration(media.file);
        // Like OBS: after a song has ended, loading a new file doesn't start it.
        if (media.state === 'OBS_MEDIA_STATE_ENDED' && process.env.MOCK_STICKY_END) { log('BGM loaded but stays ENDED:', media.file.split(/[\\/]/).pop()); return; }
        media.state = 'OBS_MEDIA_STATE_OPENING';
        setTimeout(() => { if (media.state === 'OBS_MEDIA_STATE_OPENING') { media.state = 'OBS_MEDIA_STATE_PLAYING'; broadcast('MediaInputPlaybackStarted', { inputName: BGM }, 1 << 8); } }, 300);
        log('BGM loading:', media.file.split(/[\\/]/).pop());
      }
      broadcast('InputSettingsChanged', { inputName: d.inputName, inputSettings: i.settings }, 1 << 3);
      return;
    }
    case 'GetSceneItemList': {
      // Main / Just Chatting hold the BGM directly; BRB has it inside the "Music" group
      const has = inputs.has(BGM);
      if (d.sceneName === 'BRB') return { sceneItems: [{ sourceName: 'Music', isGroup: true, sceneItemId: 1 }] };
      return { sceneItems: [...(items[d.sceneName] || []).map((x) => ({ sourceName: x.sourceName, isGroup: false, sceneItemId: x.sceneItemId, sceneItemEnabled: x.enabled })),
        ...(has && ['Main', 'Just Chatting'].includes(d.sceneName) ? [{ sourceName: BGM, isGroup: false, sceneItemId: 2 }] : []), ...(sceneAdds[d.sceneName] || [])] };
    }
    case 'GetSceneItemId': {
      const it = findItem(d.sceneName, (x) => x.sourceName === d.sourceName);
      if (it) return { sceneItemId: it.sceneItemId };
      if (d.sourceName === BGM && ['Main', 'Just Chatting'].includes(d.sceneName)) return { sceneItemId: 2 };
      if (d.sourceName === BGM && d.sceneName === 'Music') return { sceneItemId: 3 };
      throw Object.assign(new Error('No scene items were found in the specified scene by that name or offset.'), { code: 600 });
    }
    case 'GetSceneItemEnabled': {
      const it = findItem(d.sceneName, (x) => x.sceneItemId === d.sceneItemId);
      return { sceneItemEnabled: it ? it.enabled : true };
    }
    case 'SetSceneItemEnabled': {
      const it = findItem(d.sceneName, (x) => x.sceneItemId === d.sceneItemId);
      if (!it) throw Object.assign(new Error('No scene item'), { code: 600 });
      it.enabled = !!d.sceneItemEnabled; log('item', d.sceneName, it.sourceName, it.enabled ? 'on' : 'off');
      setTimeout(() => broadcast('SceneItemEnableStateChanged', { sceneName: d.sceneName, sceneItemId: d.sceneItemId, sceneItemEnabled: it.enabled }, 1 << 7), 20);
      return;
    }
    case 'GetGroupSceneItemList': return { sceneItems: d.sceneName === 'Music' ? [{ sourceName: BGM, isGroup: false, sceneItemId: 3 }] : [] };
    case 'CreateSceneItem': {
      need(d.sourceName);
      (sceneAdds[d.sceneName] ||= []).push({ sourceName: d.sourceName, isGroup: false, sceneItemId: 9 });
      log('added', d.sourceName, 'to scene', d.sceneName);
      return { sceneItemId: 9 };
    }
    case 'GetInputAudioTracks': need(d.inputName); return { inputAudioTracks: need(d.inputName).tracks || { 1: true, 2: false, 3: true, 4: false, 5: false, 6: false } };
    case 'SetInputAudioTracks': need(d.inputName).tracks = d.inputAudioTracks; log('tracks', d.inputName, JSON.stringify(d.inputAudioTracks)); return;
    case 'CreateInput': {
      if (d.sceneName === 'Music' && !process.env.MOCK_GROUP_OK) throw new Error('Scene is a group');
      inputs.set(d.inputName, { kind: d.inputKind, settings: d.inputSettings || {}, volumeDb: 0 });
      log('created input', d.inputName, 'in', d.sceneName);
      return { inputUuid: crypto.randomUUID(), sceneItemId: 7 };
    }
    case 'SetInputAudioMonitorType': need(d.inputName).monitor = d.monitorType; log('monitor', d.inputName, '→', d.monitorType.replace('OBS_MONITORING_TYPE_', '')); return;
    case 'GetInputAudioMonitorType': return { monitorType: need(d.inputName).monitor || 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT' };
    case 'SetInputVolume': {
      const i = need(d.inputName); if (i.noAudio) throw new Error('The specified input does not support audio.');
      i.volumeDb = d.inputVolumeDb; log(`volume ${d.inputName} → ${d.inputVolumeDb} dB`);
      setTimeout(() => broadcast('InputVolumeChanged', { inputName: d.inputName, inputVolumeMul: 10 ** (i.volumeDb / 20), inputVolumeDb: i.volumeDb }, 1 << 3), 20);
      return;
    }
    case 'GetInputVolume': { const i = need(d.inputName); if (i.noAudio) throw new Error('The specified input does not support audio.'); return { inputVolumeDb: i.volumeDb ?? 0 }; }
    case 'SetInputMute': {
      const i = need(d.inputName); i.muted = !!d.inputMuted; log('mute', d.inputName, i.muted);
      setTimeout(() => broadcast('InputMuteStateChanged', { inputName: d.inputName, inputMuted: i.muted }, 1 << 3), 20);
      return;
    }
    case 'GetSourceActive': return { videoActive: !process.env.MOCK_BGM_INACTIVE || d.sourceName !== BGM, videoShowing: true };
    case 'GetMediaInputStatus': need(d.inputName); return { mediaState: media.state, mediaCursor: Math.round(media.cursor), mediaDuration: media.file ? media.duration : null };
    case 'SetMediaInputCursor': media.cursor = d.mediaCursor; return;
    case 'TriggerMediaInputAction': {
      need(d.inputName);
      if (d.inputName !== BGM) { // e.g. the soundboard: plays for MOCK_SB_MS, then "ended"
        const a = d.mediaAction.replace('OBS_WEBSOCKET_MEDIA_INPUT_ACTION_', '');
        const i = need(d.inputName);
        clearTimeout(i.endTimer);
        log('media action', d.inputName, a, (i.settings.local_file || '').split(/[\\/]/).pop());
        if (a === 'RESTART' || a === 'PLAY') i.endTimer = setTimeout(() => broadcast('MediaInputPlaybackEnded', { inputName: d.inputName }, 1 << 8), Number(process.env.MOCK_SB_MS || 1500));
        return;
      }
      const a = d.mediaAction.replace('OBS_WEBSOCKET_MEDIA_INPUT_ACTION_', '');
      if (a === 'PLAY' && media.file && !['OBS_MEDIA_STATE_OPENING', 'OBS_MEDIA_STATE_ENDED'].includes(media.state)) media.state = 'OBS_MEDIA_STATE_PLAYING';
      if (a === 'RESTART' && media.file) { media.cursor = 0; media.state = 'OBS_MEDIA_STATE_OPENING'; setTimeout(() => { if (media.state === 'OBS_MEDIA_STATE_OPENING') media.state = 'OBS_MEDIA_STATE_PLAYING'; }, 250); }
      if (a === 'PAUSE' && media.state === 'OBS_MEDIA_STATE_PLAYING') media.state = 'OBS_MEDIA_STATE_PAUSED';
      broadcast('MediaInputActionTriggered', { inputName: d.inputName, mediaAction: d.mediaAction }, 1 << 8);
      if (a === 'STOP') media.state = 'OBS_MEDIA_STATE_STOPPED';
      log('media action', a, '→', media.state);
      return;
    }
    case 'PressInputPropertiesButton': need(d.inputName); log('pressed', d.propertyName, 'on', d.inputName); return;
    case 'GetSourceScreenshot': {
      if (scene.list.includes(d.sourceName) && process.env.MOCK_PROGRAM_JPG) return { imageData: 'data:image/jpeg;base64,' + fs.readFileSync(process.env.MOCK_PROGRAM_JPG).toString('base64') };
      if (scene.list.includes(d.sourceName)) return { imageData: 'data:image/svg+xml;base64,' + Buffer.from(fakeProgram()).toString('base64') };
      need(d.sourceName);
      const svg = fakeFrame();
      return { imageData: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') };
    }
    default: throw new Error(`mock: ${type} not implemented`);
  }
}

// real length for loop files (and any file when MOCK_REAL_DURATION=1); else MOCK_TRACK_MS
function mockDuration(file) {
  if (!(/\.opus$/i.test(file) || process.env.MOCK_REAL_DURATION)) return TRACK_MS;
  try {
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim();
    return Math.round(Number(out) * 1000) || TRACK_MS;
  } catch { return TRACK_MS; }
}
// media clock + end events (MOCK_MEDIA_SPEED=60 plays a minute per second, for loop tests)
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  if (media.state === 'OBS_MEDIA_STATE_PLAYING') {
    media.cursor += (now - lastTick) * Number(process.env.MOCK_MEDIA_SPEED || 1);
    const bgmIn = inputs.get(BGM);
    if (media.cursor >= media.duration && bgmIn?.settings?.looping) { media.cursor -= media.duration; log('BGM looped (OBS looping on)'); }
    else if (media.cursor >= media.duration) {
      media.cursor = media.duration;
      media.state = 'OBS_MEDIA_STATE_ENDED';
      broadcast('MediaInputPlaybackEnded', { inputName: BGM }, 1 << 8);
      log('track ended');
    }
  }
  lastTick = now;
}, 100);

// volume meters at 20 Hz
setInterval(() => {
  const loud = donationLoud();
  const amp = loud ? 0.1 + Math.random() * 0.2 : 0;
  const bgmAmp = media.state === 'OBS_MEDIA_STATE_PLAYING' ? 0.2 : 0;
  broadcast('InputVolumeMeters', {
    inputs: [
      { inputName: DONATION, inputLevelsMul: [[amp * 0.6, amp, amp], [amp * 0.6, amp, amp]] },
      ...(inputs.has(BGM) ? [{ inputName: BGM, inputLevelsMul: [[bgmAmp, bgmAmp, bgmAmp]] }] : []),
      { inputName: 'Desktop Audio', inputLevelsMul: inputs.get('Desktop Audio')?.muted ? [[0, 0, 0]] : [[0.1, 0.05 + Math.random() * 0.15, 0.3]] },
      { inputName: 'Discord', inputLevelsMul: inputs.get('Discord')?.muted || Math.random() < 0.6 ? [[0, 0, 0]] : [[0.1, 0.1 + Math.random() * 0.3, 0.4]] },
      { inputName: 'Mic', inputLevelsMul: inputs.get('Mic')?.muted ? [[0, 0, 0]] : [[0.05, Math.random() < 0.5 ? 0.02 + Math.random() * 0.3 : 0.003, 0.3]] },
    ],
  }, 1 << 16);
}, 50);

function fakeFrame() {
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  const loud = donationLoud();
  const ad = adShowing();
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720">
  <rect width="1280" height="720" fill="${loud ? '#1d2a3a' : '#111'}"/>
  ${loud ? `<rect x="140" y="80" width="1000" height="560" rx="16" fill="${ad ? '#3a2a12' : '#203a5a'}"/>
  <text x="640" y="350" fill="#fff" font-size="54" font-family="sans-serif" text-anchor="middle">${ad ? 'AD — 광고' : '영도 영상 재생 중'}</text>
  ${ad ? '<rect x="900" y="540" width="200" height="60" rx="6" fill="#000a" stroke="#fff"/><text x="1000" y="580" fill="#fff" font-size="24" font-family="sans-serif" text-anchor="middle">광고 건너뛰기 ▶</text>' : ''}
  <text x="640" y="420" fill="#9bd" font-size="28" font-family="sans-serif" text-anchor="middle">후원자: 테스트 · 1,000 치즈</text>`
    : '<text x="640" y="370" fill="#555" font-size="32" font-family="sans-serif" text-anchor="middle">(대기 중 — 영도 없음)</text>'}
  <text x="20" y="700" fill="#888" font-size="20" font-family="monospace">mock t=${sec}s</text>
</svg>`;
}

// ---------------- fake DevTools (the 영도 browser source) ----------------
// runtime controls for the 리모컨 dock: /mock/remote?channel=<id>&get=<mode>&getDelay=<ms>&putDelay=<ms>; changing the channel drops the dock sockets so Allmind reconnects
const rcCtl = { channel: '0e0fbee493aba6660d50a0ca215ebe10', get: process.env.MOCK_DONATION_GET, getDelay: 0, putDelay: 0 };
const rcSockets = new Set();
const cdpHttp = http.createServer((req, res) => {
  if (req.url.startsWith('/mock/remote')) {
    const q = new URL(req.url, 'http://x').searchParams;
    if (q.has('channel')) rcCtl.channel = q.get('channel');
    if (q.has('get')) rcCtl.get = q.get('get') || undefined;
    if (q.has('getDelay')) rcCtl.getDelay = Number(q.get('getDelay')) || 0;
    if (q.has('putDelay')) rcCtl.putDelay = Number(q.get('putDelay')) || 0;
    if (q.has('channel') || q.has('drop')) for (const w of rcSockets) w.close();
    res.writeHead(200).end('ok');
  } else if (req.url.startsWith('/json')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify([
      { id: 'dock1', type: 'page', title: 'Chat dock', url: 'https://chzzk.naver.com/live/abc/chat', webSocketDebuggerUrl: `ws://127.0.0.1:${CDP_PORT}/devtools/page/dock1` },
      { id: 'yd1', type: 'page', title: '영도', url: inputs.get(DONATION).settings.url, webSocketDebuggerUrl: `ws://127.0.0.1:${CDP_PORT}/devtools/page/yd1` },
      { id: 'al1', type: 'page', title: 'Alerts', url: 'https://example.com/alerts', webSocketDebuggerUrl: `ws://127.0.0.1:${CDP_PORT}/devtools/page/al1` },
      ...(process.env.MOCK_NO_REMOTE ? [] : [{ id: 'rc1', type: 'page', title: '호시아의 치지직 스튜디오', url: `https://studio.chzzk.naver.com/${rcCtl.channel}/remotecontrol`, webSocketDebuggerUrl: `ws://127.0.0.1:${CDP_PORT}/devtools/page/rc1` }]),
    ]));
  } else {
    res.writeHead(404).end();
  }
});
const cdpWss = new WebSocketServer({ server: cdpHttp });
// fake 치지직 리모컨 dock: buttons "TTS 넘기기" and "알림 정지" ⇄ "알림 재시작" (the real label)
let rcPaused = false;
let videoStopped = false;
setInterval(() => { if (!donationLoud()) videoStopped = false; }, 500);
// what chzzk.naver.com's own web API answers the logged-in streamer (viewer card + 관리 actions)
const mod = { roles: new Map(), restricted: new Set(), temp: new Map(), restrictCount: new Map() };
function mockProfileCard(uid) {
  const nick = names.find((n) => uidOf(n) === uid) || '알 수 없음';
  const p = JSON.parse(fakeProfile(nick, mod.roles.get(uid) || (nick === '호시아팬1호' ? 'streaming_chat_manager' : 'common_user')));
  return { ...p, userIdHash: uid, profileImageUrl: SUB_BADGE('#7aa7ff'), streamingProperty: { ...p.streamingProperty, following: nick === '새벽감성' ? null : { followDate: '2024-02-26 21:13:05' } } };
}
const donationActive = { CHAT: true, VIDEO: true };
function dockFetch(REQ) {
  const ok = (content) => ({ status: 200, text: JSON.stringify({ code: 200, message: null, content }) });
  const body = REQ.body ? JSON.parse(REQ.body) : {};
  const path = REQ.url.replace(/^https?:\/\/[^/]+/, '');
  log(`리모컨 dock fetch: ${REQ.method} ${path}${REQ.body ? ' ' + REQ.body : ''}`);
  if (process.env.MOCK_REMOTE_LOGIN) return { status: 401, text: JSON.stringify({ code: 401, message: '로그인이 필요합니다' }) };
  let m;
  if (/\/live-detail/.test(path)) return ok({ status: 'OPEN', adult: !!process.env.MOCK_CHZZK_ADULT, chatChannelId: CHAT_CID, openDate });
  if ((m = /profile-card/.test(path) && /users\/([0-9a-f]{32})\//.exec(path))) return ok(mockProfileCard(m[1]));
  if ((m = /\/users\/([0-9a-f]{32})\/chat-activity-count/.exec(path))) {
    const uid = m[1];
    return ok({ chatMessageCount: 900 + parseInt(uid.slice(0, 2), 16), restrict: mod.restricted.has(uid), restrictCount: mod.restrictCount.get(uid) || 0, temporaryRestrict: false, temporaryRestrictCount: mod.temp.get(uid) || 0 });
  }
  if (/\/streaming-roles$/.test(path) && REQ.method === 'POST') { mod.roles.set(body.targetId, 'streaming_chat_manager'); return ok({ nickname: 'x', userIdHash: body.targetId }); }
  if ((m = /\/streaming-roles\/([0-9a-f]{32})$/.exec(path)) && REQ.method === 'DELETE') { mod.roles.set(m[1], 'common_user'); return ok(null); }
  if (/\/temporary-restrict-users$/.test(path)) { mod.temp.set(body.targetId, (mod.temp.get(body.targetId) || 0) + 1); return ok({ userIdHash: body.targetId }); }
  if (/\/restrict-users$/.test(path) && REQ.method === 'POST') { mod.restricted.add(body.targetId); mod.restrictCount.set(body.targetId, (mod.restrictCount.get(body.targetId) || 0) + 1); return ok({ userIdHash: body.targetId }); }
  if ((m = /\/restrict-users\/([0-9a-f]{32})$/.exec(path)) && REQ.method === 'DELETE') { mod.restricted.delete(m[1]); return ok(null); }
  if (/\/donations\/active-setting$/.test(path)) {
    // GET shape: MOCK_DONATION_GET = (unset: array) | object | 404 | weird
    if (REQ.method === 'GET') {
      const g = rcCtl.get;
      if (g === '404') return { status: 404, text: JSON.stringify({ code: 404, message: 'mock: no GET' }) };
      if (g === 'partial') return ok({ chatDonationActive: true });
      if (g === 'weird') return ok({ hello: 'world' });
      if (g === 'object') return ok({ chatDonationActive: donationActive.CHAT, videoDonationActive: donationActive.VIDEO });
      return ok(Object.entries(donationActive).map(([donationType, active]) => ({ donationType, active })));
    }
    if (REQ.method === 'PUT' && (body.donationType === 'CHAT' || body.donationType === 'VIDEO') && typeof body.active === 'boolean') { donationActive[body.donationType] = body.active; return ok(null); }
    return { status: 400, text: JSON.stringify({ code: 400, message: 'mock: bad donation setting' }) };
  }
  if (/\/chats\/notices$/.test(path)) return ok(null);
  if (/\/chats\/blind-message$/.test(path)) { for (const push of chatPushers) push(94008, { messageTime: body.messageTime, userId: body.messageUserIdHash }); return ok(null); }
  return { status: 404, text: JSON.stringify({ code: 404, message: 'mock: unknown path' }) };
}
function remoteDock(ws) {
  rcSockets.add(ws);
  ws.on('close', () => rcSockets.delete(ws));
  ws.on('message', (raw) => {
    const { id, method, params } = JSON.parse(raw);
    let value = null;
    let delay = 0;
    if (method === 'Runtime.evaluate') {
      const buttons = ['전체', '영상 후원', '미션 후원', '파티', 'TTS 넘기기', rcPaused ? '알림 재시작' : '알림 정지'];
      if (params.expression.includes('const REQ = ')) {
        const REQ = JSON.parse(/const REQ = (\{.*?\});\n/s.exec(params.expression)[1]);
        value = dockFetch(REQ);
        if (/active-setting/.test(REQ.url)) delay = REQ.method === 'GET' ? rcCtl.getDelay : rcCtl.putDelay;
      } else if (params.expression.includes('isGreen')) {
        const playing = donationLoud() && !videoStopped;
        if (playing && params.expression.includes('CLICK = true')) { videoStopped = true; log('리모컨: pressed ■ (stop 영도)'); }
        value = playing ? { via: 'green', info: '라이너류트 님이 1,000 치즈를 후원하였습니다. 너 혼자 거기 살아' } : null;
      } else if (params.expression.includes('b.click()')) {
        const pattern = new RegExp(JSON.parse(/new RegExp\((".*?")\)/.exec(params.expression)[1]));
        const hit = buttons.find((b) => pattern.test(b));
        if (hit === '알림 정지' || hit === '알림 재시작') rcPaused = !rcPaused;
        if (hit) log(`리모컨: pressed "${hit}"`);
        value = hit || null;
      } else {
        value = { buttons, needsLogin: !!process.env.MOCK_REMOTE_LOGIN, title: '리모컨' };
      }
    }
    const out = JSON.stringify({ id, result: { result: { type: 'object', value } } });
    if (delay) setTimeout(() => ws.readyState === 1 && ws.send(out), delay); else ws.send(out);
  });
}

cdpWss.on('connection', (ws, req) => {
  log('DevTools client attached to', req.url);
  if (req.url.endsWith('/rc1')) return remoteDock(ws);
  ws.on('close', () => clearInterval(ws._cast));
  ws.on('message', (raw) => {
    const { id, method, params, sessionId } = JSON.parse(raw);
    let result = {};
    if (method === 'Target.setAutoAttach') {
      setTimeout(() => ws.send(JSON.stringify({ method: 'Target.attachedToTarget', params: { sessionId: 'yt-iframe', targetInfo: { type: 'iframe', targetId: 'yt-frame', url: 'https://www.youtube.com/embed/x' } } })), 50);
    }
    if (method === 'Page.startScreencast') {
      if (NO_SCREENCAST) {
        ws.send(JSON.stringify({ id, error: { code: -32000, message: 'Screencast not supported (mock)' } }));
        return;
      }
      log('screencast started', JSON.stringify(params));
      let last = null;
      ws._cast = setInterval(() => {
        if (!FRAMES_DIR) return;
        const jpg = currentJpeg();
        if (jpg === last) return; // like Chrome: no repaint, no frame
        last = jpg;
        ws.send(JSON.stringify({ method: 'Page.screencastFrame', params: { data: jpg.toString('base64'), sessionId: 1, metadata: {} } }));
      }, 33);
    }
    if (method === 'Page.stopScreencast') { clearInterval(ws._cast); log('screencast stopped'); }
    if (method === 'Page.getFrameTree') result = { frameTree: { frame: { id: 'main' }, childFrames: [] } };
    if (method === 'Page.createIsolatedWorld') result = { executionContextId: 1 };
    if (method === 'Runtime.evaluate') {
      // The YouTube player is an out-of-process iframe at (140,80), 1000x560 on the page.
      // Its skip button sits at (760,460) 200x60 inside it = (900..1100, 540..600) on the page.
      const inYt = sessionId === 'yt-iframe' && adShowing() && /getBoundingClientRect/.test(params.expression);
      result = { result: inYt ? { type: 'object', value: { sel: '.ytp-skip-ad-button', x: 760, y: 460, w: 200, h: 60, vw: 1000, vh: 560 } } : { type: 'object', value: null } };
    }
    if (method === 'DOM.getFrameOwner') result = params.frameId === 'yt-frame' ? { backendNodeId: 5 } : (ws.send(JSON.stringify({ id, error: { message: 'no owner' } })), null);
    if (result === null) return;
    if (method === 'DOM.getBoxModel') result = { model: { content: [140, 80, 1140, 80, 1140, 640, 140, 640], width: 1000, height: 560 } };
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') log(`click at ${Math.round(params.x)},${Math.round(params.y)}`);
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed' && adShowing() && params.x > 900 && params.x < 1100 && params.y > 540 && params.y < 600) {
      adSkipped = true;
      log('ad skipped via click-through');
    }
    ws.send(JSON.stringify({ id, result, ...(sessionId ? { sessionId } : {}) }));
  });
});
// MOCK_NO_DEBUG=1: OBS was opened from its own shortcut, without --remote-debugging-port
if (!process.env.MOCK_NO_DEBUG) cdpHttp.listen(CDP_PORT, '127.0.0.1');

log(`mock OBS on ws://127.0.0.1:${OBS_PORT}${PASSWORD ? ' (password set)' : ''}, DevTools on http://127.0.0.1:${CDP_PORT}`);

// ---------------- fake Chzzk (live info + chat) on :9333 (MOCK_CHZZK_PORT) ----------------
// Point the helper at it with chzzk.apiBase / gameApiBase = http://127.0.0.1:9333
// and chzzk.chatServer = ws://127.0.0.1:9333/chat
const CHAT_CID = 'N1mockChat';
const names = ['치즈냥', '별빛여행자', 'pogchamp99', '호시아팬1호', '야근하는개발자', '새벽감성', 'Gura_KR', '라면조아'];
const lines = ['ㅋㅋㅋㅋㅋ', '안녕하세요!', '오늘 방송 몇시까지 해요?', '{:d_33:} {:d_33:}', 'BGM 좋다', '영도 개웃기네', '이거 무슨 게임이에요?', 'ㄹㅇㅋㅋ', '하이하이', '목소리 좋아요 {:d_2:}'];
const EMOJIS = { d_33: 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22"><circle cx="11" cy="11" r="10" fill="#ffd34d"/><circle cx="7.5" cy="9" r="1.6"/><circle cx="14.5" cy="9" r="1.6"/><path d="M6 13q5 5 10 0" stroke="#000" fill="none" stroke-width="1.6"/></svg>').toString('base64'),
  d_2: 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22"><path d="M11 19 3 11a4.5 4.5 0 0 1 8-5 4.5 4.5 0 0 1 8 5z" fill="#ff5c8a"/></svg>').toString('base64') };
const recent = [];
const chatPushers = new Set(); // connected chat sockets: chats sent through the Open API show up here
const sentChats = [];
let viewers = 37;
let openDate = new Date(Date.now() - 83 * 60000 + 9 * 3600000).toISOString().replace('T', ' ').slice(0, 19);

// Chzzk's profile shape: subscription (months, tier, badge image) under streamingProperty, channel viewer badges
const svgUri = (svg) => 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
const SUB_BADGE = (c) => svgUri(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18"><path d="M9 1l2.4 5 5.4.6-4 3.7 1.1 5.4L9 13l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z" fill="${c}"/></svg>`);
const SUBS = { '치즈냥': [3, '#b9a4ff'], '호시아팬1호': [14, '#ffcf5c'], 'Gura_KR': [1, '#8fd3ff'] };
const VIEWER_BADGE = svgUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#ff7a59"/><text x="8" y="11.5" font-size="9" text-anchor="middle" fill="#fff" font-family="sans-serif" font-weight="700">1</text></svg>');
// Chzzk user ids are 32-hex channel ids (userIdHash)
const uidOf = (nick) => crypto.createHash('md5').update('mock:' + nick).digest('hex');
function fakeProfile(nick, role) {
  const sub = SUBS[nick];
  return JSON.stringify({
    nickname: nick, userRoleCode: role, verifiedMark: nick === 'Gura_KR', activityBadges: [],
    badge: role === 'common_user' ? null : { imageUrl: 'https://ssl.pstatic.net/static/nng/glive/icon/manager.png' },
    streamingProperty: sub ? { subscription: { accumulativeMonth: sub[0], tier: 1, badge: { imageUrl: SUB_BADGE(sub[1]) } }, nicknameColor: { colorCode: 'CC000' } } : { nicknameColor: { colorCode: 'CC000' } },
    viewerBadges: nick === '라면조아' ? [{ badge: { badgeNo: 1, badgeId: 'donation_rank_1', imageUrl: VIEWER_BADGE, scope: 'CHANNEL' } }] : [],
  });
}
function fakeMsg(kind) {
  const nick = names[Math.floor(Math.random() * names.length)];
  const role = nick === '호시아팬1호' ? 'streaming_chat_manager' : 'common_user';
  const base = { uid: uidOf(nick), msgTime: Date.now(), profile: fakeProfile(nick, role) };
  if (kind === 'donation') {
    const video = Math.random() < 0.4;
    const amt = video ? 1000 : [1000, 1480, 2000, 5000, 10000][Math.floor(Math.random() * 5)];
    const msg = video ? '영도 보냅니다~' : ['방송 재밌어요!', '호시아 화이팅 {:d_2:}', 'BGM 제목 뭐예요?', '오늘도 고생 많으셨어요'][Math.floor(Math.random() * 4)];
    return { ...base, msgTypeCode: 10, msg, extras: JSON.stringify({ payAmount: amt, donationType: video ? 'VIDEO' : 'CHAT', emojis: EMOJIS }) };
  }
  if (kind === 'sub') return { ...base, msgTypeCode: 11, msg: '구독 3개월 됐어요!', extras: JSON.stringify({ month: 3, emojis: {} }) };
  return { ...base, msgTypeCode: 1, msg: lines[Math.floor(Math.random() * lines.length)], extras: JSON.stringify({ emojis: EMOJIS }) };
}
for (let i = 0; i < 12; i++) {
  const m = fakeMsg('chat');
  m.msgTime -= (12 - i) * 7000;
  recent.push(m);
}

// MOCK_UPDATE=9.9.9 pretends GitHub has a release v9.9.9 (for the updater):
//   GET /repos/<o>/<r>/releases/latest  and  /mock-release/Allmind-9.9.9.exe (3 MB, sent slowly)
//   MOCK_UPDATE_BAD=size|hash|mz makes the download wrong; MOCK_UPDATE_NODIGEST=1 omits the digest.
const UPD = process.env.MOCK_UPDATE || '';
const updExe = Buffer.concat([Buffer.from('MZ'), crypto.randomBytes(3 * 1024 * 1024 - 2)]);
const updHash = crypto.createHash('sha256').update(updExe).digest('hex');
function updateRoutes(req, res) {
  if (!UPD) return false;
  if (/^\/repos\/[^/]+\/[^/]+\/releases\/latest/.test(req.url)) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      tag_name: `v${UPD}`, name: `Allmind ${UPD}`,
      body: '## 0.99 테스트 릴리스\n- 업데이트 기능 시험용 가짜 릴리스예요\n- 두 번째 줄',
      assets: [
        { name: 'THIRD_PARTY_NOTICES.txt', size: 10, browser_download_url: `http://127.0.0.1:${CHZZK_PORT}/mock-release/notices.txt` },
        { name: `Allmind-${UPD}.exe`, size: updExe.length, browser_download_url: `http://127.0.0.1:${CHZZK_PORT}/mock-release/Allmind-${UPD}.exe`, ...(process.env.MOCK_UPDATE_NODIGEST ? {} : { digest: 'sha256:' + (process.env.MOCK_UPDATE_BAD === 'hash' ? '0'.repeat(64) : updHash) }) },
      ],
    }));
    return true;
  }
  if (req.url.startsWith('/mock-release/Allmind-')) {
    let body = updExe;
    if (process.env.MOCK_UPDATE_BAD === 'size') body = updExe.subarray(0, updExe.length - 1000);
    if (process.env.MOCK_UPDATE_BAD === 'mz') { body = Buffer.from(updExe); body[0] = 0x50; }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length });
    let off = 0;
    const tick = setInterval(() => { // ~3 s for 3 MB
      if (off >= body.length) { clearInterval(tick); return res.end(); }
      res.write(body.subarray(off, off + 256 * 1024)); off += 256 * 1024;
    }, 250);
    res.on('close', () => clearInterval(tick));
    return true;
  }
  return false;
}

const chzzkHttp = http.createServer((req, res) => {
  if (updateRoutes(req, res)) return;
  const send = (content, code = 200) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ code, message: null, content })); };
  if (/\/service\/v3\/channels\/[0-9a-f]{32}\/live-detail/.test(req.url)) {
    viewers = Math.max(5, viewers + Math.round((Math.random() - 0.45) * 4));
    // MOCK_CHZZK_ADULT=1: a 19+ broadcast — anonymous requests get no chatChannelId (the 리모컨 dock, logged in, does)
    const adult = !!process.env.MOCK_CHZZK_ADULT;
    return send({ liveTitle: chzzkSetting.defaultLiveTitle, status: 'OPEN', concurrentUserCount: viewers, accumulateCount: 412, openDate, liveCategoryValue: 'ARMORED CORE VI', adult, chatChannelId: adult ? null : CHAT_CID, channel: { channelName: '호시아' } });
  }
  // POST /mock/new-broadcast: Chzzk reports a new broadcast (new openDate, same chat room)
  if (req.url === '/mock/new-broadcast' && req.method === 'POST') { openDate = new Date(Date.now() + 9 * 3600000).toISOString().replace('T', ' ').slice(0, 19); return send({ openDate }); }
  const pc = /^\/nng_main\/v1\/chats\/[^/]+\/users\/([0-9a-f]{32})\/profile-card/.exec(req.url);
  if (pc) return send(mockProfileCard(pc[1]));
  if (req.url.startsWith('/nng_main/v1/chats/access-token')) return send({ accessToken: 'mock-token', extraToken: 'x' });
  // POST /mock/chat {nick, text, amount?, type?, sub?: months, role?: 'streamer'|'manager'} → a viewer chat (or donation when amount is set) in the fake chat
  if (req.url === '/mock/chat' && req.method === 'POST') {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const j = JSON.parse(b || '{}'); const nick = j.nick || '테스터';
      const x = { uid: uidOf(nick), msgTime: Date.now(), profile: JSON.stringify({ nickname: nick, userRoleCode: j.role === 'streamer' ? 'streamer' : j.role === 'manager' ? 'streaming_chat_manager' : 'common_user', activityBadges: [], ...(j.sub ? { streamingProperty: { subscription: { accumulativeMonth: Number(j.sub) || 1, tier: 1, badge: { imageUrl: '' } } } } : {}) }), msgTypeCode: j.amount ? 10 : 1, msg: j.text || '', extras: JSON.stringify({ emojis: {}, ...(j.amount ? { payAmount: j.amount, donationType: j.type || 'CHAT' } : {}) }) };
      if (!j.amount) recent.push(x);
      for (const push of chatPushers) push(j.amount ? 93102 : 93101, [x]);
      res.writeHead(200).end('{}');
    });
    return;
  }
  if (req.url.startsWith('/g/') || req.url.startsWith('/c/') || req.url.startsWith('/xylem-pack/')) return mockApis(req, res);
  res.writeHead(404).end();
});
let chatSilentDone = false;
const chatWss = new WebSocketServer({ server: chzzkHttp, path: '/chat' });
chatWss.on('connection', (ws) => {
  log('chat client connected');
  const timers = [];
  const push = (cmd, bdy) => ws.readyState === 1 && ws.send(JSON.stringify({ ver: '2', cmd, svcid: 'game', cid: CHAT_CID, bdy }));
  chatPushers.add(push); ws.on('close', () => chatPushers.delete(push));
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.cmd === 0) push(10000, null); // like Chzzk: answer our PING
    if (m.cmd === 100) {
      log('chat CONNECT with token', m.bdy.accTkn, 'auth', m.bdy.auth);
      push(10100, { sid: 'mock-sid', uuid: 'x' });
      // MOCK_CHAT_SILENT=1: the first connection goes quiet after CONNECTED, like a half-open socket (watchdog test)
      if (process.env.MOCK_CHAT_SILENT && !chatSilentDone) { chatSilentDone = true; ws.removeAllListeners('message'); chatPushers.delete(push); log('chat: silent connection'); return; }
      timers.push(setInterval(() => { const x = fakeMsg('chat'); recent.push(x); push(93101, [x]); }, 1800));
      timers.push(setInterval(() => push(93102, [fakeMsg('donation')]), 2500));
      timers.push(setTimeout(() => push(93102, [fakeMsg('sub')]), 4000));
      timers.push(setTimeout(() => push(0, null), 3000));
      timers.push(setTimeout(() => { const v = recent[recent.length - 1]; push(94008, { messageTime: v.msgTime, userId: v.uid }); log('blinded one message'); }, 6000));
    }
    if (m.cmd === 5101) {
      push(15101, { messageList: recent.slice(-m.bdy.recentMessageCount).map((r) => ({ content: r.msg, messageTime: r.msgTime, userId: r.uid, profile: r.profile, extras: r.extras, messageTypeCode: r.msgTypeCode })) });
    }
    if (m.cmd === 10000) log('chat got PONG');
  });
  ws.on('close', () => timers.forEach((t) => { clearInterval(t); clearTimeout(t); }));
});
chzzkHttp.listen(CHZZK_PORT, '127.0.0.1');

function fakeProgram() {
  const t = ((Date.now() - t0) / 1000);
  const x = 200 + Math.round(Math.sin(t) * 600);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080"><rect width="1920" height="1080" fill="#20304a"/><text x="60" y="110" fill="#fff" font-size="72" font-family="sans-serif">방송 화면 (Main scene)</text><circle cx="${960 + x - 200}" cy="600" r="90" fill="#ffd34d"/><text x="60" y="1040" fill="#9bd" font-size="36" font-family="monospace">t=${t.toFixed(1)}s</text></svg>`;
}


// ---------------- fake Google (OAuth, YouTube Live, Drive) under /g/ and CHZZK Open API under /c/ ----------------
// Point Allmind at it with google.{authUrl,tokenUrl,apiBase,uploadBase,revokeUrl} = http://127.0.0.1:9333/g/…
// and chzzkOpen.{authUrl,apiBase} = http://127.0.0.1:9333/c/…  (tools/dev/fixtures.sh does this).
// MOCK_YT_NOSTART=1: the broadcast never goes live.  MOCK_YT_PUBLIC=1: new broadcasts turn public when live.
// MOCK_YT_NOFEED=1: YouTube gets no video (stream inactive).  MOCK_DRIVE_FAIL=n: the n-th chunk PUT fails once (503).
// Uploaded files land in MOCK_DRIVE_DIR (default /tmp/mock-drive).
const chzzkSetting = { defaultLiveTitle: '[테스트] 아머드코어 6 하면서 수다', category: { categoryType: 'GAME', categoryId: 'ARMORED_CORE_VI', categoryValue: 'ARMORED CORE VI', posterImageUrl: '' }, tags: ['아머드코어'] };
const yt = { streams: new Map(), broadcasts: new Map(), n: 0 };
// MOCK_YT_OTHERKEY=1: OBS's Multi-RTMP sends to YouTube's own default key ("Stream now"), not to Allmind's
const OTHERKEY = !!process.env.MOCK_YT_OTHERKEY;
if (OTHERKEY) {
  yt.streams.set('default', { id: 'default', snippet: { title: '기본 스트림 키' }, cdn: { ingestionInfo: { ingestionAddress: 'rtmp://a.rtmp.youtube.com/live2', streamName: 'mock-default-key' } }, contentDetails: { isReusable: true }, status: { streamStatus: 'inactive' } });
  yt.broadcasts.set('bcdefault', { id: 'bcdefault', snippet: { title: '호시아 라이브 (Stream now)' }, status: { privacyStatus: 'unlisted', lifeCycleStatus: 'ready' }, contentDetails: { boundStreamId: 'default', enableAutoStart: true, enableAutoStop: true } });
}
const fedKey = (id) => (OTHERKEY ? id === 'default' : true); // which key OBS really sends to
const drv = { files: new Map(), sessions: new Map(), n: 0, puts: 0, failAt: Number(process.env.MOCK_DRIVE_FAIL || 0) };
const DRIVE_DIR = process.env.MOCK_DRIVE_DIR || '/tmp/mock-drive';
const codes = new Map();
const scopes = new Map();
function mockYouTubeStreaming(on) {
  for (const s of yt.streams.values()) s.status.streamStatus = on && !process.env.MOCK_YT_NOFEED && fedKey(s.id) ? 'active' : 'inactive';
  for (const b of yt.broadcasts.values()) {
    if (on && b.contentDetails.boundStreamId && fedKey(b.contentDetails.boundStreamId) && ['ready', 'created'].includes(b.status.lifeCycleStatus) && b.contentDetails.enableAutoStart && !process.env.MOCK_YT_NOSTART && !process.env.MOCK_YT_NOFEED) {
      setTimeout(() => { b.status.lifeCycleStatus = 'live'; if (process.env.MOCK_YT_PUBLIC) b.status.privacyStatus = 'public'; log('yt broadcast live', b.id, b.status.privacyStatus); }, 3000);
    }
    if (!on && b.status.lifeCycleStatus === 'live' && b.contentDetails.enableAutoStop && b.id !== 'bcdefault') { b.status.lifeCycleStatus = 'complete'; log('yt broadcast complete', b.id); }
  }
}
function readReq(req) {
  return new Promise((resolve) => { const parts = []; req.on('data', (c) => parts.push(c)); req.on('end', () => resolve(Buffer.concat(parts))); });
}
async function mockApis(req, res) {
  const u = new URL(req.url, 'http://x');
  const raw = await readReq(req);
  const bodyText = raw.toString('utf8');
  const j = (() => { try { return JSON.parse(bodyText); } catch { return null; } })();
  const out = (code, obj, headers = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', ...headers }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
  const auth = req.headers.authorization || '';
  const p = u.pathname;

  // --- Google OAuth: consent is skipped, we bounce straight back with a code ---
  if (p === '/g/auth') {
    // like real Google: YouTube + Drive scopes can't be requested together
    const sc = u.searchParams.get('scope') || '';
    if (/youtube/.test(sc) && /drive/.test(sc)) return out(400, { error: 'invalid_request: scopes that cannot be requested together' });
    const code = 'gcode' + (++yt.n);
    codes.set(code, u.searchParams.get('code_challenge'));
    scopes.set(code, u.searchParams.get('scope') || '');
    res.writeHead(302, { Location: `${u.searchParams.get('redirect_uri')}?code=${code}&state=${u.searchParams.get('state')}&scope=x` });
    return res.end();
  }
  if (p === '/g/token') {
    const f = new URLSearchParams(bodyText);
    if (f.get('grant_type') === 'authorization_code') {
      if (!codes.has(f.get('code'))) return out(400, { error: 'invalid_grant' });
      const ch = codes.get(f.get('code'));
      const ok = crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url') === ch;
      if (!ok) return out(400, { error: 'invalid_grant', error_description: 'PKCE mismatch' });
      log('google login');
      return out(200, { access_token: 'gat1', expires_in: 3600, refresh_token: 'grt', scope: process.env.MOCK_DRIVE_OLDSCOPE ? 'https://www.googleapis.com/auth/drive.file' : scopes.get(f.get('code')) || '', token_type: 'Bearer' });
    }
    if (f.get('grant_type') === 'refresh_token') return f.get('refresh_token') === 'grt' ? out(200, { access_token: 'gat' + Date.now(), expires_in: 3600 }) : out(400, { error: 'invalid_grant' });
    return out(400, { error: 'unsupported_grant_type' });
  }
  if (p === '/g/revoke') return out(200, {});
  if (p.startsWith('/g/') && !p.startsWith('/g/upload/session/') && !auth.startsWith('Bearer gat')) return out(401, { error: { message: 'Invalid Credentials' } });

  // --- YouTube ---
  if (p === '/g/youtube/v3/channels') return out(200, { items: [{ id: 'UCmock', snippet: { title: 'Hoshia Archive Ch.' } }] });
  if (p === '/g/youtube/v3/liveStreams' && req.method === 'POST') {
    const id = 'stream' + (++yt.n);
    const s = { id, snippet: j.snippet, cdn: { ...j.cdn, ingestionInfo: { ingestionAddress: 'rtmp://a.rtmp.youtube.com/live2', streamName: 'mock-' + id + '-key' } }, contentDetails: j.contentDetails, status: { streamStatus: stream.active && !process.env.MOCK_YT_NOFEED && !OTHERKEY ? 'active' : 'inactive' } };
    yt.streams.set(id, s);
    log('yt stream key created', id);
    return out(200, s);
  }
  if (p === '/g/youtube/v3/liveStreams') return out(200, { items: [yt.streams.get(u.searchParams.get('id'))].filter(Boolean) });
  if (p === '/g/youtube/v3/liveBroadcasts' && req.method === 'GET') {
    if (u.searchParams.get('broadcastStatus') === 'active') return out(200, { items: [...yt.broadcasts.values()].filter((b) => ['live', 'liveStarting', 'testing'].includes(b.status.lifeCycleStatus)) });
    if (u.searchParams.get('broadcastStatus') === 'upcoming') return out(200, { items: [...yt.broadcasts.values()].filter((b) => ['created', 'ready'].includes(b.status.lifeCycleStatus)) });
    return out(200, { items: [yt.broadcasts.get(u.searchParams.get('id'))].filter(Boolean) });
  }
  if (p === '/g/youtube/v3/liveBroadcasts' && req.method === 'POST') {
    const id = 'bc' + (++yt.n);
    const b = { id, snippet: { ...j.snippet, liveChatId: 'chat_' + id }, status: { ...j.status, lifeCycleStatus: 'created' }, contentDetails: { ...j.contentDetails } };
    yt.broadcasts.set(id, b);
    log('yt broadcast created', id, b.status.privacyStatus, JSON.stringify(b.snippet.title));
    return out(200, b);
  }
  if (p === '/g/youtube/v3/liveBroadcasts' && req.method === 'DELETE') {
    if (!yt.broadcasts.delete(u.searchParams.get('id'))) return out(404, { error: { message: 'Broadcast not found' } });
    log('yt broadcast deleted', u.searchParams.get('id'));
    res.writeHead(204); return res.end();
  }
  if (p === '/g/youtube/v3/liveBroadcasts' && req.method === 'PUT') {
    const b = yt.broadcasts.get(j.id);
    if (!b) return out(404, { error: { message: 'Broadcast not found' } });
    if (j.status) Object.assign(b.status, j.status);
    if (j.snippet) Object.assign(b.snippet, j.snippet);
    log('yt broadcast updated', b.id, b.status.privacyStatus, JSON.stringify(b.snippet.title));
    return out(200, b);
  }
  if (p === '/g/youtube/v3/liveBroadcasts/bind') {
    const b = yt.broadcasts.get(u.searchParams.get('id'));
    // like YouTube: a key from another channel (or deleted) isn't found
    if (!yt.streams.has(u.searchParams.get('streamId'))) return out(404, { error: { message: 'Stream not found', errors: [{ reason: 'liveStreamNotFound' }] } });
    b.contentDetails.boundStreamId = u.searchParams.get('streamId');
    b.status.lifeCycleStatus = 'ready';
    if (stream.active) mockYouTubeStreaming(true);
    return out(200, b);
  }
  if (p === '/g/youtube/v3/liveBroadcasts/transition') {
    const b = yt.broadcasts.get(u.searchParams.get('id'));
    if (!b) return out(404, { error: { message: 'Broadcast not found' } });
    const to = u.searchParams.get('broadcastStatus');
    const life = b.status.lifeCycleStatus;
    const bad = (reason, msg) => out(403, { error: { message: msg, errors: [{ reason }] } });
    // like YouTube: complete only from live/testing; live from ready (or testing) while video arrives on the bound key, and only
    // one broadcast per key at a time (MOCK_YT_NEEDTEST=1: ready → live is refused, it has to go through testing first;
    // MOCK_YT_LIVEMS=ms: how long "liveStarting" lasts)
    if (to === 'complete') {
      if (!['live', 'testing', 'liveStarting'].includes(life)) return bad('invalidTransition', 'Invalid transition');
      b.status.lifeCycleStatus = 'complete';
      log('yt broadcast complete', b.id);
      return out(200, b);
    }
    if (to === 'testing') {
      if (life !== 'ready') return bad('invalidTransition', 'Invalid transition');
      b.status.lifeCycleStatus = 'testing';
      return out(200, b);
    }
    if (to === 'live') {
      if (life === 'live' || life === 'liveStarting') return bad('redundantTransition', 'Redundant transition');
      if (!['ready', 'testing'].includes(life) || (life === 'ready' && process.env.MOCK_YT_NEEDTEST)) return bad('invalidTransition', 'Invalid transition');
      const key = b.contentDetails.boundStreamId;
      if (!stream.active || !yt.streams.get(key) || yt.streams.get(key).status.streamStatus !== 'active') return bad('errorStreamInactive', 'Stream inactive');
      if ([...yt.broadcasts.values()].some((x) => x.id !== b.id && x.contentDetails.boundStreamId === key && ['live', 'liveStarting'].includes(x.status.lifeCycleStatus))) return bad('invalidTransition', 'Another broadcast is live on this stream');
      b.status.lifeCycleStatus = 'liveStarting';
      setTimeout(() => { if (b.status.lifeCycleStatus === 'liveStarting') { b.status.lifeCycleStatus = 'live'; log('yt broadcast live', b.id, b.status.privacyStatus); } }, Number(process.env.MOCK_YT_LIVEMS || 1500));
      return out(200, b);
    }
    return bad('invalidTransition', 'Invalid transition');
  }
  // live chat (liveChatMessages.list): only for a live, non-private broadcast; new fake messages every few seconds
  if (p === '/g/youtube/v3/liveChat/messages') {
    yt.chatCalls = (yt.chatCalls || 0) + 1;
    const b = [...yt.broadcasts.values()].find((x) => x.snippet?.liveChatId === u.searchParams.get('liveChatId'));
    if (!b) return out(404, { error: { message: 'The live chat that you are trying to retrieve cannot be found.', errors: [{ reason: 'liveChatNotFound' }] } });
    if (process.env.MOCK_YT_QUOTA) return out(403, { error: { message: 'quota', errors: [{ reason: 'quotaExceeded' }] } });
    if (b.status.privacyStatus === 'private') return out(403, { error: { message: 'The live chat is disabled.', errors: [{ reason: 'liveChatDisabled' }] } });
    if (b.status.lifeCycleStatus === 'complete') return out(403, { error: { message: 'The live chat is no longer live.', errors: [{ reason: 'liveChatEnded' }] } });
    const since = Number(u.searchParams.get('pageToken') || 0);
    const now = Date.now();
    yt.chat ||= [];
    // make up what was said since the last call
    const ytNames = ['YT_시청자', 'Alex from Seoul', 'hoshia clips', '유튜브고양이'];
    const ytLines = ['hello from youtube!', '유튜브에서 보고 있어요', 'lol', '오늘 무슨 게임해요?', '👋👋'];
    let last = yt.chatLast || now - 20000;
    while (last + 2500 < now) {
      last += 2500;
      const n = ++yt.n, who = ytNames[n % ytNames.length];
      const type = n % 11 === 0 ? 'superChatEvent' : n % 17 === 0 ? 'newSponsorEvent' : 'textMessageEvent';
      const text = ytLines[n % ytLines.length];
      yt.chat.push({ t: last, item: { id: 'ytm' + n, snippet: { type, publishedAt: new Date(last).toISOString(), displayMessage: type === 'newSponsorEvent' ? `${who} 님이 멤버가 되었습니다` : text,
        ...(type === 'superChatEvent' ? { superChatDetails: { amountDisplayString: '₩5,000', userComment: '슈퍼챗 테스트!', tier: 2 } } : {}) },
        authorDetails: { channelId: 'UCv' + (n % ytNames.length), displayName: who, isChatOwner: false, isChatModerator: who === 'hoshia clips', isChatSponsor: who === 'Alex from Seoul', isVerified: false } } });
    }
    yt.chatLast = last;
    if (yt.chat.length > 200) yt.chat.splice(0, yt.chat.length - 200);
    return out(200, { pollingIntervalMillis: 3000, nextPageToken: String(now), items: yt.chat.filter((c) => c.t > since).map((c) => c.item) });
  }
  // test helper: GET /g/_yt/chat → how many chat calls (quota)
  if (p === '/g/_yt/chat') return out(200, { calls: yt.chatCalls || 0 });
  // test helper: POST /g/_yt/set {id, status?, contentDetails?} → change a broadcast as YouTube would
  if (p === '/g/_yt/set') { const b = yt.broadcasts.get(j.id); if (!b) return out(404, {}); Object.assign(b.status, j.status || {}); Object.assign(b.contentDetails, j.contentDetails || {}); return out(200, b); }
  // test helper: GET /g/_yt → everything
  if (p === '/g/_yt') return out(200, { streams: [...yt.streams.values()], broadcasts: [...yt.broadcasts.values()] });

  // --- Drive ---
  if (p === '/g/drive/v3/files' && req.method === 'POST') {
    const id = 'f' + (++drv.n);
    drv.files.set(id, { id, ...j });
    log('drive create', j.name);
    return out(200, { id });
  }
  if (p.startsWith('/g/drive/v3/files/')) {
    const id = p.split('/').pop();
    // MOCK_DRIVE_FOLDER=<id>: a folder the owner made in the browser ("방송 녹화")
    if (id === process.env.MOCK_DRIVE_FOLDER) return out(200, { id, name: '방송 녹화', mimeType: 'application/vnd.google-apps.folder', trashed: false, capabilities: { canAddChildren: true } });
    const f = drv.files.get(id);
    return f ? out(200, { id: f.id, name: f.name, mimeType: f.mimeType || 'application/octet-stream', trashed: false, capabilities: { canAddChildren: true } }) : out(404, { error: { message: 'File not found' } });
  }
  if (p === '/g/upload/drive/v3/files' && u.searchParams.get('uploadType') === 'resumable') {
    const sid = 's' + (++drv.n);
    drv.sessions.set(sid, { meta: j, size: Number(req.headers['x-upload-content-length']), got: 0, parts: [] });
    return out(200, {}, { Location: `http://127.0.0.1:${CHZZK_PORT}/g/upload/session/${sid}` });
  }
  if (p.startsWith('/g/upload/session/')) {
    const s = drv.sessions.get(p.split('/').pop());
    if (!s) return out(404, { error: { message: 'session gone' } });
    const cr = String(req.headers['content-range'] || '');
    const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(cr);
    if (m) {
      drv.puts++;
      if (drv.failAt && drv.puts === drv.failAt) { log('drive: failing a chunk on purpose'); return out(503, { error: { message: 'backend error' } }); }
      if (Number(m[1]) !== s.got) return out(400, { error: { message: `offset ${m[1]} != ${s.got}` } });
      s.parts.push(raw);
      s.got += raw.length;
    }
    if (s.got >= s.size) {
      const id = 'f' + (++drv.n);
      fs.mkdirSync(DRIVE_DIR, { recursive: true });
      fs.writeFileSync(path.join(DRIVE_DIR, s.meta.name), Buffer.concat(s.parts));
      drv.files.set(id, { id, ...s.meta });
      log('drive upload done', s.meta.name, s.size, 'bytes, parent', s.meta.parents?.[0]);
      return out(200, { id });
    }
    return out(308, undefined, s.got ? { Range: `bytes=0-${s.got - 1}` } : {});
  }

  // --- Xylem pack server (pack updates): MOCK_PACK_DIR=<folder> → GET /xylem-pack/<file> ---
  if (p.startsWith('/xylem-pack/') && process.env.MOCK_PACK_DIR) {
    const f = path.join(process.env.MOCK_PACK_DIR, path.basename(decodeURIComponent(p.slice(12))));
    if (!fs.existsSync(f)) return out(404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': f.endsWith('.json') ? 'application/json' : 'text/plain' });
    return res.end(fs.readFileSync(f));
  }
  // --- CHZZK Open API ---
  if (p === '/c/account-interlock') {
    res.writeHead(302, { Location: `${u.searchParams.get('redirectUri')}?code=ccode&state=${u.searchParams.get('state')}` });
    return res.end();
  }
  const cs = (content, code = 200) => out(code, code === 200 ? { code: 200, message: null, content } : { code, message: content });
  if (p === '/c/auth/v1/token') {
    if (j.clientId !== 'mock-chzzk-id') return cs('INVALID_CLIENT', 401);
    if (j.grantType === 'authorization_code' && j.code === 'ccode') return cs({ accessToken: 'cat1', refreshToken: 'crt1', tokenType: 'Bearer', expiresIn: 86400 });
    if (j.grantType === 'refresh_token' && /^crt/.test(j.refreshToken)) return cs({ accessToken: 'cat' + Date.now(), refreshToken: 'crt' + Date.now(), tokenType: 'Bearer', expiresIn: 86400 });
    return cs('INVALID_TOKEN', 401);
  }
  if (p === '/c/auth/v1/token/revoke') return cs({});
  if (p === '/c/open/v1/categories/search') {
    if (req.headers['client-id'] !== 'mock-chzzk-id') return cs('INVALID_CLIENT', 401);
    const all = [
      { categoryType: 'GAME', categoryId: 'ARMORED_CORE_VI', categoryValue: 'ARMORED CORE VI', posterImageUrl: '' },
      { categoryType: 'GAME', categoryId: 'ACE_COMBAT_7', categoryValue: 'ACE COMBAT 7', posterImageUrl: '' },
      { categoryType: 'ETC', categoryId: 'talk', categoryValue: 'talk', posterImageUrl: '' },
      { categoryType: 'GAME', categoryId: 'Trickcal', categoryValue: '트릭컬 리바이브', posterImageUrl: '' },
    ];
    const q = (u.searchParams.get('query') || '').toLowerCase();
    return cs({ data: all.filter((c) => c.categoryValue.toLowerCase().includes(q)) });
  }
  if (!auth.startsWith('Bearer cat')) return cs('INVALID_TOKEN', 401);
  if (p === '/c/open/v1/chats/send' && req.method === 'POST') {
    const m = j?.message || '';
    if (process.env.MOCK_CHZZK_NOCHAT) return cs('INSUFFICIENT_SCOPE', 403);
    log('chat send:', m); sentChats.push(m);
    const x = { uid: '0123456789abcdef0123456789abcdef', msgTime: Date.now(), profile: JSON.stringify({ nickname: '호시아', userRoleCode: 'streamer', activityBadges: [] }), msgTypeCode: 1, msg: m, extras: JSON.stringify({ emojis: {} }) };
    recent.push(x); for (const push of chatPushers) push(93101, [x]);
    return cs({ messageId: 'mock-' + Date.now() });
  }
  if (p === '/c/open/v1/chats/blind-message' && req.method === 'POST') {
    if (process.env.MOCK_CHZZK_NOBLIND) return cs('INSUFFICIENT_SCOPE', 403);
    log('open api blind:', JSON.stringify(j));
    for (const push of chatPushers) push(94008, { messageTime: j.messageTime, userId: j.senderChannelId });
    return cs({});
  }
  if (p === '/c/open/v1/users/me') return cs({ channelId: '0123456789abcdef0123456789abcdef', channelName: '호시아' });
  if (p === '/c/open/v1/lives/setting' && req.method === 'GET') return cs(chzzkSetting);
  if (p === '/c/open/v1/lives/setting' && req.method === 'PATCH') {
    if ('defaultLiveTitle' in j) { if (!j.defaultLiveTitle) return cs('제목은 비울 수 없어요', 400); chzzkSetting.defaultLiveTitle = j.defaultLiveTitle; }
    if ('categoryId' in j) chzzkSetting.category = j.categoryId ? { categoryType: j.categoryType, categoryId: j.categoryId, categoryValue: j.categoryId.replace(/_/g, ' '), posterImageUrl: '' } : null;
    if (j.tags) { if (j.tags.some((t) => /[\s!@#]/.test(t))) return cs('INVALID_TAG', 400); chzzkSetting.tags = j.tags; }
    log('chzzk setting', JSON.stringify(chzzkSetting.defaultLiveTitle), chzzkSetting.category?.categoryId, chzzkSetting.tags.join(','));
    return cs({});
  }
  return out(404, { error: { message: 'mock: unknown ' + p } });
}
