#!/usr/bin/env node
// Hardening of src/: malformed websocket frames and a reconnect timer that outlives stop().
//   node --test tools/dev/test-src-hardening.mjs
// Local websocket servers only; no OBS, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocketServer } from 'ws';

process.env.ALLMIND_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'allmind-hardening-'));
const { OBSClient } = await import('../../src/obs.js');
const { Interact } = await import('../../src/donation.js');
const { ChzzkRemote } = await import('../../src/remote.js');
const { parseFrame } = await import('../../src/jsonframe.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BAD_FRAMES = ['not json at all', 'null', '42', '"text"', '[]', '{"op":5}', '{"id":1,"method":"Target.attachedToTarget"}', ''];

// every unexpected throw inside a websocket listener surfaces here
const uncaught = [];
process.on('uncaughtException', (e) => uncaught.push(e));

function server(onConnection) {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: (p) => [...p][0] || false });
    wss.on('connection', onConnection);
    wss.on('listening', () => resolve({ wss, port: wss.address().port }));
  });
}
const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test('parseFrame returns plain objects only', () => {
  assert.deepEqual(parseFrame('{"op":2,"d":{}}'), { op: 2, d: {} });
  assert.deepEqual(parseFrame(Buffer.from('{"a":1}')), { a: 1 });
  for (const bad of BAD_FRAMES.filter((f) => f !== '{"op":5}' && !f.startsWith('{"id"'))) assert.equal(parseFrame(bad), null, JSON.stringify(bad));
  assert.equal(parseFrame(undefined), null);
});

test('OBSClient survives malformed frames and still completes the handshake', async () => {
  const identified = new Promise((resolve) => { globalThis.__resolveIdentify = resolve; });
  const { wss, port } = await server((ws) => {
    ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.op === 1) globalThis.__resolveIdentify(m); });
    for (const f of BAD_FRAMES) ws.send(f);
    ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: '5.5.0' } }));
  });
  const obs = new OBSClient({ url: `ws://127.0.0.1:${port}`, password: '' });
  const before = uncaught.length;
  try {
    obs.start();
    const m = await Promise.race([identified, sleep(4000).then(() => null)]);
    assert.ok(m, 'the Hello after the garbage frames must still be answered with Identify');
    assert.deepEqual(uncaught.slice(before), [], 'a bad frame must not throw inside the listener');
  } finally { obs.stop(); wss.close(); }
});

test('OBSClient.stop() cancels a reconnect that is already scheduled', async () => {
  const port = await freePort();
  const obs = new OBSClient({ url: `ws://127.0.0.1:${port}`, password: '' });
  let connects = 0;
  try {
    await new Promise((resolve) => { obs.once('status', resolve); obs.start(); }); // first attempt failed, retry timer is armed
    obs.stop();
    const counter = net.createServer((s) => { connects++; s.destroy(); });
    await new Promise((r) => counter.listen(port, '127.0.0.1', r));
    await sleep(1600); // the first retry is due after 1 s
    counter.close();
    assert.equal(connects, 0, 'a stopped client must not reconnect');
  } finally { obs.stop(); }
});

test('Interact ignores malformed DevTools frames and an attach event without params', async () => {
  const { wss, port } = await server((ws) => {
    ws.on('message', (raw) => { const m = JSON.parse(raw); ws.send(JSON.stringify({ id: m.id, result: {} })); });
    for (const f of BAD_FRAMES) ws.send(f);
    ws.send(JSON.stringify({ method: 'Target.detachedFromTarget' }));
  });
  const interact = new Interact({ interact: { enabled: false, debugPort: 0 } });
  const before = uncaught.length;
  try {
    await interact._open({ url: 'https://example.test/', title: 't', webSocketDebuggerUrl: `ws://127.0.0.1:${port}` });
    await sleep(300);
    assert.deepEqual(uncaught.slice(before), []);
    assert.equal(interact.connected, true, 'a bad frame must not drop the connection');
    interact.ws?.close();
  } finally { wss.close(); }
});

test('ChzzkRemote ignores malformed DevTools frames', async () => {
  const { wss, port } = await server((ws) => {
    ws.on('message', (raw) => { const m = JSON.parse(raw); ws.send(JSON.stringify({ id: m.id, result: { result: { value: null } } })); });
    for (const f of BAD_FRAMES) ws.send(f);
  });
  const before = uncaught.length;
  const http = await import('node:http');
  const list = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify([{ type: 'page', url: 'https://studio.chzzk.naver.com/abc123/remotecontrol', webSocketDebuggerUrl: `ws://127.0.0.1:${port}` }]));
  });
  await new Promise((r) => list.listen(0, '127.0.0.1', r));
  class QuietRemote extends ChzzkRemote { _loop() {} } // no endless reconnect loop in a test
  const remote = new QuietRemote({ interact: { debugPort: list.address().port }, chzzk: {} });
  try {
    await remote._connect();
    await sleep(300);
    assert.deepEqual(uncaught.slice(before), []);
  } finally { remote.ws?.close(); list.close(); wss.close(); }
});
