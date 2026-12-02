// Browser + actual Allmind process, using only local OBS and Chzzk mocks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const BASE = 'http://127.0.0.1:8080';
const MOCK = 'http://127.0.0.1:9333';
const TREE = '/api/xylem/christmas-tree';

async function request(url, body) {
  const res = await fetch(url, body === undefined ? undefined : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const reply = await res.json();
  assert.equal(res.status, 200, reply.error);
  return reply;
}
const tree = (suffix = '', body) => request(BASE + TREE + suffix, body);
const say = (nick, text, amount) => request(MOCK + '/mock/chat', { nick, text, amount });
const obsScene = (sceneName) => {
  const output = execFileSync(process.execPath, [path.join(ROOT, 'tools/dev/obs.mjs'), 'SetCurrentProgramScene', JSON.stringify({ sceneName })], { encoding: 'utf8', cwd: ROOT });
  assert.match(output, / ok /);
};
async function until(get, description) {
  for (let i = 0; i < 40; i++) {
    const value = await get();
    if (value) return value;
    await sleep(150);
  }
  assert.fail('Timed out waiting for ' + description);
}

test('tree joins live Chzzk chat, moderation, finale, OBS scene events and overlay reconnect', { timeout: 60000 }, async () => {
  // Advance the two mock processes to Christmas Eve. Test-runner time and real settings stay untouched.
  const clock = "const realNow = Date.now.bind(Date); const offset = Date.parse('2026-12-24T19:00:00+09:00') - realNow(); Date.now = () => realNow() + offset;";
  const nodeOptions = [process.env.NODE_OPTIONS, '--import=data:text/javascript,' + encodeURIComponent(clock)].filter(Boolean).join(' ');
  const up = spawnSync('sh', ['tools/dev/up.sh'], { cwd: ROOT, env: { ...process.env, NODE_OPTIONS: nodeOptions }, stdio: 'inherit' });
  assert.equal(up.status, 0, up.error?.message);

  let browser;
  let initial;
  try {
    await until(async () => (await request(BASE + '/api/xylem/state')).chat === 'connected', 'mock Chzzk chat');
    initial = await until(async () => {
      const d = await tree();
      return d.live && d.scene ? d : null;
    }, 'OBS scene and live status');
    const otherScene = initial.scenes.find((scene) => scene !== initial.scene);
    assert.ok(otherScene);
    await tree('/reset', { confirm: true });
    await tree('/settings', { enabled: true, accepting: true, blockedWords: [] });
    // In v2, sceneNames on christmas-tree settings is rejected with a Korean message pointing to layout editor
    const rejected = await fetch(BASE + TREE + '/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sceneNames: [initial.scene] }),
    });
    assert.equal(rejected.status, 400);
    const ly0 = await (await fetch(BASE + '/api/xylem/overlay/layout')).json();
    const copy = await request(BASE + '/api/xylem/overlay/scene-layout', {
      scene: initial.scene, action: 'copy', sourceProfile: 'default', replace: true, revision: ly0.revision,
    });
    await request(BASE + '/api/xylem/overlay/layer', {
      profile: copy.profile.id, id: 'christmas-tree', patch: { visible: true }, revision: copy.revision,
    });

    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const overlay = await context.newPage();
    const panel = await context.newPage();
    const errors = [];
    for (const page of [overlay, panel]) {
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
    }
    await overlay.goto(BASE + '/overlay?only=christmas-tree');
    await overlay.locator('.tree-art').waitFor();
    await panel.goto(BASE + '/xylem#christmas-tree');

    await say('<img id=x>', '!장식 공 <b>메리</b>');
    const ornament = await until(async () => (await tree()).ornaments[0], 'viewer ornament');
    const marker = overlay.locator(`.tree-ornament[data-id="${ornament.id}"]`);
    await marker.waitFor();
    await panel.locator(`[data-mod="approve"][data-id="${ornament.id}"]`).click();
    const caption = overlay.locator('.tree-caption');
    assert.equal(await caption.isVisible(), false, 'approval is private until the operator cues it');
    await panel.locator(`[data-caption="${ornament.id}"]`).click();
    await caption.waitFor();
    assert.equal(await caption.locator('.tree-card-text').textContent(), '<b>메리</b>');
    assert.equal(await caption.locator('img, b').count(), 0);

    await say('Mock donation', '!장식 리본', 1000);
    await overlay.locator('.tree-twinkle').waitFor();
    assert.equal((await tree()).ornaments.length, 1, 'the donation never earned an ornament');
    const star = overlay.locator('.tree-star');
    assert.equal(await star.isVisible(), false);
    await panel.locator('[data-tree-star]').click();
    await star.waitFor();

    await overlay.reload();
    await marker.waitFor();
    await star.waitFor();
    assert.equal(await caption.isVisible(), false, 'reconnect replays the tree and lit star only');
    obsScene(otherScene);
    await overlay.locator('.tree-art').waitFor({ state: 'detached' });
    obsScene(initial.scene);
    await marker.waitFor();
    await panel.locator(`[data-mod="hide"][data-id="${ornament.id}"]`).click();
    await marker.waitFor({ state: 'detached' });
    await request(BASE + '/api/xylem/overlay/layer', { profile: copy.profile.id, id: 'christmas-tree', patch: { visible: false } });
    await overlay.locator('.tree-art').waitFor({ state: 'detached' });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    try {
      await tree('/reset', { confirm: true });
      await tree('/settings', { enabled: false, accepting: true, blockedWords: [] });
      const lyEnd = await (await fetch(BASE + '/api/xylem/overlay/layout')).json();
      if (initial?.scene && lyEnd.layout?.sceneMap?.[initial.scene]) {
        await request(BASE + '/api/xylem/overlay/scene-layout', { scene: initial.scene, action: 'clear', revision: lyEnd.revision });
      }
      await request(BASE + '/api/xylem/overlay/reset', { id: 'christmas-tree' });
    } finally {
      spawnSync('sh', ['tools/dev/down.sh'], { cwd: ROOT, stdio: 'inherit' });
    }
  }
});
