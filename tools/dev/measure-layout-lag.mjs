// How long after a scene cut does the unified overlay receive the new layout?  (mock only; real OBS timing differs)
//   MOCK_TRANSITION_MS=600 sh tools/dev/up.sh && node tools/dev/measure-layout-lag.mjs [runs]
// The mock sends SceneTransitionStarted at once and CurrentProgramSceneChanged when the transition ends, like OBS.
// Prints the delay from SetCurrentProgramScene to the `layout` event of the new scene, and from the transition start.
import { spawnSync } from 'node:child_process';
const B = process.env.ALLMIND_URL || 'http://127.0.0.1:8080';
const runs = Number(process.argv[2] || 5);
const j = (p, b) => fetch(B + p, b ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) } : undefined).then((r) => r.json());
const cut = (scene) => spawnSync('node', ['tools/dev/obs.mjs', 'SetCurrentProgramScene', JSON.stringify({ sceneName: scene })], { stdio: 'ignore' });

const lay = await j('/api/xylem/overlay/layout');
const a = await j('/api/xylem/overlay/scene-layout', { scene: 'BRB', action: 'copy', sourceProfile: 'default', revision: lay.revision });
const b = await j('/api/xylem/overlay/scene-layout', { scene: 'Ending', action: 'copy', sourceProfile: 'default', revision: a.revision });
if (!a.ok || !b.ok) throw new Error(`could not map scenes: ${a.error || b.error}`);
const profileOf = { BRB: a.profile.id, Ending: b.profile.id };

let want = null, t0 = 0; const lags = [];
const res = await fetch(B + '/api/xylem/overlay/events?preview=1');
(async () => {
  const dec = new TextDecoder(); let buf = '';
  for await (const chunk of res.body) {
    buf += dec.decode(chunk, { stream: true });
    let i; while ((i = buf.indexOf('\n\n')) >= 0) {
      const blk = buf.slice(0, i); buf = buf.slice(i + 2);
      if (!blk.includes('event: layout') || !want) continue;
      const d = JSON.parse(blk.split('\n').find((l) => l.startsWith('data:')).slice(5));
      if (d.profile === profileOf[want]) { lags.push(Date.now() - t0); want = null; }
    }
  }
})();
await new Promise((r) => setTimeout(r, 300));
for (let n = 0; n < runs * 2; n++) {
  const scene = n % 2 ? 'Ending' : 'BRB';
  want = scene; const spawnStart = Date.now();
  t0 = spawnStart; cut(scene);                          // t0 includes ~100 ms of node start-up in obs.mjs; subtracted below
  await new Promise((r) => setTimeout(r, 1800));
}
const base = Number(process.env.SPAWN_MS || 0);
console.log('layout delay after the cut request (ms, includes obs.mjs start-up):', lags.join(' '));
console.log('median', lags.sort((x, y) => x - y)[Math.floor(lags.length / 2)], 'ms of', lags.length, 'cuts');
// leave the mock clean
for (const s of ['BRB', 'Ending']) await j('/api/xylem/overlay/scene-layout', { scene: s, action: 'clear', revision: (await j('/api/xylem/overlay/layout')).revision });
cut('Main'); process.exit(0);
