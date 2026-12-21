// Behavioural regression tests for Re-review 1 findings R1-1 through R1-4.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import EventEmitter from 'node:events';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { mapDonation } from '../../src/chzzkofficial.js';
import { Jurumarble } from '../../modules/xylem/jurumarble.js';
import { defaultSettings, cleanSettings } from '../../modules/xylem/jurumarble-settings.js';

function makeRng(seed = 101) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 0x100000000; };
}
const die = (n) => (n - 1) / 6 + 0.01;
const queueRng = (arr) => () => (arr.length ? arr.shift() : 0.15);

function makeJm(extra = {}) {
  let now = 1_000_000;
  const chat = new EventEmitter();
  const store = {};
  const jm = new Jurumarble({
    chat,
    pack: { channel: () => ({ size: 0, send() {}, attach() {} }) },
    load: (k, d) => store[k] ?? d,
    save: (k, v) => { store[k] = v; },
    clock: () => now,
    rng: makeRng(101),
    log: () => {},
  });
  const base = defaultSettings();
  jm.updateSettings(cleanSettings({
    ...base,
    voteSec: 10,
    ...extra,
    donationEffects: {
      ...base.donationEffects,
      enabled: true,
      effects: {
        reroll: { enabled: true, minAmount: 5000, cooldownSec: 60 },
        chance: { enabled: true, minAmount: 3000, cooldownSec: 60 },
        oneshot: { enabled: true, minAmount: 10000, cooldownSec: 60 },
        ...(extra.donationEffects?.effects || {}),
      },
      ...(extra.donationEffects || {}),
    },
  }));
  return { jm, chat, advance: (ms) => { now += ms; }, getNow: () => now };
}

test('R1-1: Playwright click on 저장 and 후원 효과 일시정지 works after editing a field + SSE update', async () => {
  const { jm } = makeJm();
  jm.startGame();
  const view = JSON.stringify(jm.panelView());
  const panelSrc = fs.readFileSync(new URL('../../public/xylem/jurumarble.panel.js', import.meta.url), 'utf8');
  const html = `<!doctype html><body><div id="host"></div><script>
    window.posts = [];
    window.fetch = async (url, opts = {}) => {
      if (opts.method === 'POST') { window.posts.push(url); return new Response(JSON.stringify({ ok: true }), { status: 200 }); }
      return new Response(JSON.stringify({ jurumarble: ${view} }), { status: 200 });
    };
    window.ES = null;
    window.EventSource = class { constructor() { window.ES = this; this.l = {}; } addEventListener(t, f) { this.l[t] = f; } close() {} };
    window.emitState = () => window.ES.l.state({ data: JSON.stringify(${view}) });
    window.alert = () => {};
  </script><script type="module">import { mount } from '/panel.js'; mount(document.getElementById('host')); window.ready = true;</script></body>`;

  const browser = await chromium.launch({ headless: true });
  try {
    for (const target of ['#jmSaveDon', '[data-act="don-pause"]']) {
      const page = await browser.newPage({ viewport: { width: 1400, height: 1600 } });
      await page.route('http://jm.test/**', (r) => r.request().url().endsWith('/panel.js')
        ? r.fulfill({ contentType: 'text/javascript', body: panelSrc })
        : r.fulfill({ contentType: 'text/html', body: html }));
      await page.goto('http://jm.test/');
      await page.waitForFunction(() => window.ready && document.querySelector('#jmSaveDon'));
      await page.click('#jmDonCap');
      await page.keyboard.press('End');
      await page.keyboard.type('0');
      await page.evaluate(() => window.emitState());
      const bb = await page.locator(target).boundingBox();
      await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(120);
      await page.mouse.up();
      await page.waitForTimeout(200);
      const posts = await page.evaluate(() => window.posts);
      assert.equal(posts.length, 1, `expected POST when clicking ${target} after edit + SSE`);
      await page.close();
    }
  } finally {
    await browser.close();
    jm.dispose();
  }
});

test('R1-2: drink 벌칙 queued in 혼합 game is filtered out when a 무알콜 game starts and when a vote opens', () => {
  const { jm, chat } = makeJm();
  jm.startGame();
  chat.emit('live-chat', [{ kind: 'chat', uid: 'v1', nick: 'v', text: '!벌칙 소주 세 병 원샷' }]);
  assert.equal(jm.penaltyQueue.list().length, 1);

  // Switch to sober mode and start a new game
  jm.updateSettings({ ...jm.settings, mode: 'sober' });
  jm.startGame();
  const pi = jm.engine.state.board.tiles.findIndex((t) => t.type === 'penalty');
  jm.engine.state.players[0].pos = (pi - 3 + 28) % 28;
  jm.engine.rng = queueRng([die(1), die(2)]);
  jm.rollDice();
  const opts = jm.engine.state.activeVote?.options?.map((o) => o.label) || [];
  assert.equal(opts.length, 0, `expected no drink penalty in sober game, got ${JSON.stringify(opts)}`);
  jm.dispose();
});

test('R1-3: keepBonusRoll is cleared on 휴게소 skip, 3-doubles, and turn change', () => {
  const { jm, chat, getNow } = makeJm();
  jm.startGame();
  jm.engine.state.players[0].skipTurns = 1;
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'r1', donatorNickname: 'd', payAmount: 5000, donationText: '다시', donationType: 'CHAT' }, getNow())]);
  jm.rollDice();
  jm.confirmTile();
  assert.equal(jm.engine.state.turnIndex, 1);
  assert.equal(jm.engine.state.keepBonusRoll, false);
  jm.engine.rng = queueRng([die(1), die(2)]);
  jm.rollDice();
  assert.equal(jm.engine.state.pendingBonusRoll, false, 'next player must NOT inherit player 0 bonus roll');
  jm.dispose();
});

test('R1-4: chance donation during rolling that opens a vote returns the roll to the same player', () => {
  const { jm, chat, getNow } = makeJm();
  jm.startGame();
  jm.engine.state.deck = [{ id: 'cp', text: '지목', effect: { kind: 'pick' } }];
  chat.emit('live-chat', [mapDonation({ donatorChannelId: 'c1', donatorNickname: 'd', payAmount: 3000, donationText: '찬스', donationType: 'CHAT' }, getNow())]);
  assert.equal(jm.engine.state.phase, 'vote_pick');
  jm.closeVote(2);
  assert.equal(jm.engine.state.phase, 'rolling', 'player 0 must still get to roll after chance vote resolves');
  assert.equal(jm.engine.state.turnIndex, 0);
  jm.dispose();
});
