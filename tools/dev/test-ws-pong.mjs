// GHSA-37g9-w4hg-h9qr: a peer that floods pings and never reads must not make the bundled `ws` client queue pongs without limit.
// The mock peer is a raw TCP socket on 127.0.0.1; the client is the app's own Socket.IO client (src/socketio.js, which uses `ws`).
//   node --test tools/dev/test-ws-pong.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
import { SioClient } from '../../src/socketio.js';

const PINGS = 50000;
const frame = Buffer.concat([Buffer.from([0x89, 125]), Buffer.alloc(125, 0x61)]); // unmasked server ping, largest control payload

test('a ping flood from a peer that never reads closes the connection instead of buffering pongs', async () => {
  const peers = [];
  const server = net.createServer((sock) => {
    peers.push(sock);
    sock.on('error', () => {});
    sock.once('data', (head) => {
      const key = /sec-websocket-key: (.+)\r\n/i.exec(head.toString())[1];
      const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
      sock.pause(); // from here on the peer never reads a pong
      sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      sock.write(Buffer.concat(Array(PINGS).fill(frame)));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const client = new SioClient(`ws://127.0.0.1:${server.address().port}/`);
  let peak = 0;
  let ended = false;
  client.on('error', () => {});
  client.on('close', () => { ended = true; });
  client.connect();
  const watch = setInterval(() => { peak = Math.max(peak, client.ws.bufferedAmount); }, 1);
  try {
    for (let i = 0; i < 300 && !ended; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ended, `connection stayed open; peak queued pong bytes: ${peak}`);
  } finally {
    clearInterval(watch);
    client.close();
    for (const s of peers) s.destroy();
    server.close();
  }
});
