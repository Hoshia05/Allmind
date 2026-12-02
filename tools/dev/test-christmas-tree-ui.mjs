// Focused Playwright UI integration tests for public/xylem/christmas-tree.{view,layer,panel}.js.
// Uses an ephemeral local HTTP server (port 0) serving public/ and mocked API/SSE endpoints
// so it never touches ports 8080/9333.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

let server;
let baseUrl;
let browser;

// Mock state shared per test
let mockTree = null;
let mockRequests = [];
let sseClients = new Set();

function resetMockState() {
  mockRequests = [];
  mockTree = {
    ok: true,
    enabled: true,
    accepting: true,
    visible: true,
    live: true,
    scene: '대기화면',
    scenes: ['대기화면', '게임화면', '채팅화면'],
    sceneNames: ['대기화면'],
    season: '2026-12',
    acceptingNow: true,
    star: false,
    starReady: true,
    ornaments: [
      { id: 'orn-1', slot: 0, icon: '공', nick: '별빛 <script>alert(1)</script>', caption: '메리 크리스마스! <b>안녕</b>', captionState: 'pending', hidden: false },
      { id: 'orn-2', slot: 1, icon: '종', nick: '루돌프', caption: '올해도 고생했어요', captionState: 'approved', hidden: false },
      { id: 'orn-3', slot: 2, icon: '선물', nick: '눈사람', caption: '', captionState: 'none', hidden: true },
    ],
    blockedWords: ['금지어1'],
    capacity: 120,
    revision: 1,
  };
}

function sendSse(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) res.write(payload);
}

function readJson(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
}

before(async () => {
  resetMockState();
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const p = u.pathname;

    if (p === '/api/xylem/state') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        allmind: '0.55.0',
        pack: {
          version: '1.8.0',
          builtin: '1.8.0',
          active: false,
          rollback: [],
          modules: [
            { id: 'christmas-tree', name: '크리스마스 트리', icon: '🎄', panel: 'christmas-tree.panel.js' },
          ],
        },
        christmasTree: { revision: mockTree.revision, starReady: mockTree.starReady },
      }));
      return;
    }

    if (p === '/xylem/manifest.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        version: '1.8.0',
        modules: [
          {
            id: 'christmas-tree',
            name: '크리스마스 트리',
            icon: '🎄',
            panel: 'christmas-tree.panel.js',
            layers: [
              {
                type: 'christmas-tree',
                name: '크리스마스 트리',
                icon: '🎄',
                script: 'christmas-tree.layer.js',
                topic: 'christmas-tree',
                defaultRect: { x: 40, y: 440, w: 420, h: 600, z: 8 },
                defaultVisible: true,
                minSize: { w: 180, h: 260 },
                fit: 'contain',
              },
            ],
          },
        ],
      }));
      return;
    }

    if (p === '/api/xylem/overlay/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      res.write(`event: hello\ndata: ${JSON.stringify({ version: '1.8.0' })}\n\n`);
      res.write(`event: layout\ndata: ${JSON.stringify({
        layers: [{ id: 'christmas-tree', type: 'christmas-tree', x: 0, y: 0, w: 420, h: 600, z: 8, visible: true, opacity: 1, fit: 'contain', opts: {} }],
      })}\n\n`);
      const pubOrnaments = mockTree.ornaments.filter((o) => !o.hidden).map(({ id, slot, icon }) => ({ id, slot, icon }));
      res.write(`event: christmas-tree:state\ndata: ${JSON.stringify({ visible: mockTree.visible, star: mockTree.star, ornaments: pubOrnaments })}\n\n`);
      return;
    }

    if (p === '/api/xylem/christmas-tree' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(mockTree));
      return;
    }

    if (p.startsWith('/api/xylem/christmas-tree/') && req.method === 'POST') {
      const body = await readJson(req);
      mockRequests.push({ path: p, body });
      if (p.endsWith('/settings')) {
        if (typeof body.enabled === 'boolean') mockTree.enabled = body.enabled;
        if (typeof body.accepting === 'boolean') mockTree.accepting = body.accepting;
        if (Array.isArray(body.sceneNames)) mockTree.sceneNames = body.sceneNames;
        if (Array.isArray(body.blockedWords)) mockTree.blockedWords = body.blockedWords;
      } else if (p.endsWith('/moderate')) {
        const o = mockTree.ornaments.find((x) => x.id === body.id);
        if (o) {
          if (body.action === 'approve') o.captionState = 'approved';
          if (body.action === 'reject') o.captionState = 'rejected';
          if (body.action === 'hide') o.hidden = true;
          if (body.action === 'show') o.hidden = false;
          if (body.action === 'remove') mockTree.ornaments = mockTree.ornaments.filter((x) => x.id !== body.id);
          if (body.action === 'block') o.hidden = true;
        }
      } else if (p.endsWith('/star')) {
        mockTree.star = true;
      } else if (p.endsWith('/reset') && body.confirm) {
        mockTree.ornaments = [];
        mockTree.star = false;
      }
      mockTree.revision++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (p === '/test-overlay.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:420px;height:600px;background:transparent}</style><div id="stage" style="position:relative;width:420px;height:600px"></div>');
      return;
    }

    const rel = p === '/xylem' ? '/xylem/index.html' : p;
    const filePath = path.resolve(PUBLIC_DIR, '.' + rel);
    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    try {
      const data = await fs.readFile(filePath);
      const ext = path.extname(filePath);
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  for (const res of sseClients) res.end();
  if (browser) await browser.close();
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('overlay layer renders SVG tree, ornaments, star, transient caption/twinkle, clears on hide, and escapes viewer text', async () => {
  resetMockState();
  const ctx = await browser.newContext({ viewport: { width: 420, height: 600 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(`${baseUrl}/test-overlay.html`);
    await page.evaluate(async () => {
      const { mount } = await import('/xylem/christmas-tree.layer.js');
      const stage = document.getElementById('stage');
      const root = stage.attachShadow({ mode: 'open' });
      const handlers = new Map();
      window.__emit = (ev, data) => {
        for (const fn of handlers.get(ev) || []) fn(data);
      };
      window.__inst = mount(root, {
        id: 'christmas-tree',
        type: 'christmas-tree',
        size: { w: 420, h: 600 },
        fit: 'contain',
        opts: {},
        demo: false,
        preview: false,
        on(ev, fn) {
          if (!handlers.has(ev)) handlers.set(ev, new Set());
          handlers.get(ev).add(fn);
          return () => handlers.get(ev).delete(fn);
        },
        post: async () => ({ ok: true }),
      });
    });

    const shadow = page.locator('#stage');
    await page.evaluate(() => {
      window.__emit('state', {
        visible: true,
        star: false,
        ornaments: [
          { id: 'orn-1', slot: 0, icon: '공' },
          { id: 'orn-2', slot: 119, icon: '리본' },
        ],
      });
    });

    // Public markup hooks present
    await shadow.locator('.tree-art').waitFor({ state: 'visible' });
    assert.equal(await shadow.locator('.tree-ornament[data-id]').count(), 2);
    assert.equal(await shadow.locator('.tree-ornament[data-id="orn-1"]').count(), 1);
    assert.equal(await shadow.locator('.tree-ornament[data-id="orn-2"]').count(), 1);
    assert.equal(await shadow.locator('.tree-star').isVisible().catch(() => false), false);

    // Arrival & caption escape viewer text via textContent (no script injection)
    await page.evaluate(() => {
      window.__emit('arrival', { id: 'orn-1', nick: '<img src=x onerror=window.__xss=1>별빛' });
      window.__emit('caption', { id: 'orn-1', nick: '<script>window.__xss=1</script>', text: '<b>메리 크리스마스</b>' });
    });
    const cap = shadow.locator('.tree-caption');
    await cap.waitFor({ state: 'visible' });
    assert.match(await cap.textContent(), /<b>메리 크리스마스<\/b>/);
    assert.equal(await page.evaluate(() => window.__xss || 0), 0);

    // Removing the ornament immediately clears its caption card
    await page.evaluate(() => {
      window.__emit('state', {
        visible: true,
        star: false,
        ornaments: [{ id: 'orn-2', slot: 119, icon: '리본' }],
      });
    });
    assert.equal(await shadow.locator('.tree-ornament[data-id]').count(), 1);
    assert.equal(await cap.isVisible().catch(() => false), false);

    // Twinkle adds .tree-twinkle class transiently
    await page.evaluate(() => window.__emit('twinkle', {}));
    assert.equal(await shadow.locator('.tree-twinkle').count() > 0, true);

    // Reconnect state with star:true renders .tree-star visible without .is-lit entrance animation
    await page.evaluate(() => {
      window.__emit('state', {
        visible: true,
        star: true,
        ornaments: [{ id: 'orn-2', slot: 119, icon: '리본' }],
      });
    });
    assert.equal(await shadow.locator('.tree-star').isVisible(), true);
    assert.equal(await shadow.locator('.tree-star.is-lit').count(), 0);

    // Transient star event adds .is-lit animation class
    await page.evaluate(() => window.__emit('star', {}));
    assert.equal(await shadow.locator('.tree-star').isVisible(), true);
    assert.equal(await shadow.locator('.tree-star.is-lit').count(), 1);

    // Hidden state clears DOM and leaves no active nodes
    await page.evaluate(() => {
      window.__emit('state', { visible: false, star: true, ornaments: [] });
    });
    assert.equal(await shadow.locator('.tree-art').isVisible().catch(() => false), false);
    assert.equal(errors.length, 0);
  } finally {
    await ctx.close();
  }
});

test('panel renders Korean controls, escapes viewer text, sends mutations, and runs local-only rehearsal', async () => {
  resetMockState();
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(`${baseUrl}/xylem#christmas-tree`);
    await page.locator('[data-tree-panel]').waitFor({ state: 'visible' });

    // Escaped viewer nick & caption in panel
    const panelText = await page.locator('[data-tree-panel]').textContent();
    assert.match(panelText, /별빛 <script>alert\(1\)<\/script>/);
    assert.match(panelText, /메리 크리스마스! <b>안녕<\/b>/);
    assert.equal(await page.locator('[data-tree-panel] script').count(), 0);

    // Rehearsal works with zero backend requests
    const reqsBeforeRehearsal = mockRequests.length;
    await page.locator('[data-rehearsal="add"]').click();
    await page.locator('[data-rehearsal="caption"]').click();
    await page.locator('[data-rehearsal="twinkle"]').click();
    await page.locator('[data-rehearsal="star"]').click();
    assert.equal(mockRequests.length, reqsBeforeRehearsal);
    assert.equal(await page.locator('[data-tree-rehearsal] .tree-star').isVisible(), true);
    assert.equal(await page.locator('[data-tree-rehearsal] .tree-caption').isVisible(), true);

    // Moderation approve posts to /moderate
    await page.locator('[data-mod="approve"][data-id="orn-1"]').click();
    await page.waitForFunction(() => true);
    assert.equal(mockRequests.some((r) => r.path.endsWith('/moderate') && r.body.id === 'orn-1' && r.body.action === 'approve'), true);

    // Star cue posts to /star
    await page.locator('[data-tree-star]').click();
    assert.equal(mockRequests.some((r) => r.path.endsWith('/star')), true);

    assert.equal(errors.length, 0);
  } finally {
    await ctx.close();
  }
});

test('panel preserves focused blocked-word input across revision refresh and enables star when starReady flips at same revision', async () => {
  resetMockState();
  mockTree.starReady = false;
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(`${baseUrl}/xylem#christmas-tree`);
    const starBtn = page.locator('[data-tree-star]');
    await starBtn.waitFor({ state: 'visible' });
    assert.equal(await starBtn.isDisabled(), true);

    // Focus and type into blocked-word input
    const blockedInput = page.locator('[data-blocked-input]');
    await blockedInput.focus();
    await blockedInput.fill('테스트금지어');

    // Flip starReady at identical revision and trigger Xylem's poll
    mockTree.starReady = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(() => !document.querySelector('[data-tree-star]')?.disabled);

    assert.equal(await blockedInput.inputValue(), '테스트금지어');
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-blocked-input')), true);
    assert.equal(errors.length, 0);
  } finally {
    await ctx.close();
  }
});
