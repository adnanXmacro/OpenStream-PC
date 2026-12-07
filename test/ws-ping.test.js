'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { ReceiverServer } = require('../src/server');
const { Store, PinGuard } = require('../src/store');

// The phone's OkHttp client sends a ping every 15 s and drops the connection if no pong comes back.
test('server answers a masked ping frame with a pong', async () => {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'osp-')));
  const guard = new PinGuard();
  const server = new ReceiverServer({ store, pinGuard: guard, getTvName: () => 'PC', appVersion: '0' });
  const port = await server.listen(0, '127.0.0.1');
  const token = (await (await fetch(`http://127.0.0.1:${port}/api/v1/pair`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: guard.pin, deviceName: 'raw' }),
  })).json()).token;

  const sock = net.connect(port, '127.0.0.1');
  await new Promise((r) => sock.once('connect', r));
  sock.write(`GET /ws?token=${token} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`);

  let data = Buffer.alloc(0);
  sock.on('data', (d) => { data = Buffer.concat([data, d]); });
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(data.toString('latin1').startsWith('HTTP/1.1 101'));
  assert.ok(data.toString('latin1').includes('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=')); // RFC 6455 sample accept value

  const before = data.length;
  const mask = Buffer.from([1, 2, 3, 4]);
  const payload = Buffer.from('hi');
  const masked = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
  sock.write(Buffer.concat([Buffer.from([0x89, 0x80 | payload.length]), mask, masked]));
  await new Promise((r) => setTimeout(r, 150));
  const reply = data.subarray(before);
  const pong = reply.indexOf(0x8a);
  assert.ok(pong >= 0, 'expected a pong frame (0x8A)');
  assert.equal(reply[pong + 1], 2);
  assert.equal(reply.subarray(pong + 2, pong + 4).toString(), 'hi');
  sock.destroy();
  await server.close();
});
