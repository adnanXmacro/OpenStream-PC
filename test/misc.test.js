'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('dgram');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { isPrivateAddress, lanAddresses } = require('../src/netutil');
const { srtToVtt } = require('../src/subtitles');
const { Store, PinGuard } = require('../src/store');
const { startDiscovery } = require('../src/discovery');
const C = require('../src/constants');

test('isPrivateAddress', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.5', '172.31.9.9', '192.168.1.20', '169.254.1.1', '::1', '::ffff:192.168.0.4', 'fe80::1', 'fd00::5']) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '2001:4860:4860::8888', '', undefined, 'abc']) assert.equal(isPrivateAddress(a), false, String(a));
});

test('lanAddresses prefers real adapters over virtual ones', () => {
  const list = lanAddresses({
    'vEthernet (WSL)': [{ family: 'IPv4', address: '172.20.0.1', internal: false }],
    'Wi-Fi': [{ family: 'IPv4', address: '192.168.1.50', internal: false }],
    Loopback: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
    Public: [{ family: 'IPv4', address: '8.8.4.4', internal: false }],
  });
  assert.equal(list[0].address, '192.168.1.50');
  assert.equal(list.length, 2);
});

test('srtToVtt', () => {
  const out = srtToVtt('\uFEFF1\r\n00:00:01,500 --> 00:00:02,000\r\nHello\r\n');
  assert.ok(out.startsWith('WEBVTT\n\n1\n00:00:01.500 --> 00:00:02.000\nHello'));
  assert.equal(srtToVtt('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi'), 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n');
  assert.equal(srtToVtt(''), '');
});

test('store keeps only hashed tokens and persists identity', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-'));
  const a = new Store(dir);
  const token = a.addToken('Phone');
  assert.equal(a.verifyToken(token), true);
  assert.equal(a.verifyToken(token + 'x'), false);
  assert.ok(!fs.readFileSync(a.file, 'utf8').includes(token));
  const b = new Store(dir);
  assert.equal(b.tvId, a.tvId);
  assert.equal(b.verifyToken(token), true);
  b.clearTokens();
  assert.equal(b.verifyToken(token), false);
});

test('store caps paired devices', () => {
  const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'osp-')));
  const first = s.addToken('first');
  for (let i = 0; i < C.MAX_PAIRED_DEVICES; i++) s.addToken('p' + i);
  assert.equal(s.deviceCount, C.MAX_PAIRED_DEVICES);
  assert.equal(s.verifyToken(first), false);
});

test('PinGuard locks and unlocks with the clock', () => {
  let now = 1000;
  const g = new PinGuard(() => now);
  const wrong = g.pin === '111111' ? '222222' : '111111';
  for (let i = 0; i < C.MAX_PIN_ATTEMPTS - 1; i++) assert.equal(g.check(wrong).locked, undefined);
  assert.equal(g.check(wrong).locked, true);
  assert.equal(g.check(g.pin).locked, true);
  now += C.PIN_LOCK_MS + 1;
  assert.equal(g.check(g.pin).ok, true);
});

test('UDP discovery answers the phone probe', async () => {
  const d = await startDiscovery({ port: 0, getReply: () => ({ tvId: 'id1', tvName: 'PC', port: C.HTTP_PORT, version: '1', protocolVersion: C.PROTOCOL_VERSION }) });
  assert.ok(d);
  const client = dgram.createSocket('udp4');
  const reply = await new Promise((resolve, reject) => {
    client.on('message', (m) => resolve(JSON.parse(m.toString())));
    client.send(JSON.stringify({ magic: C.UDP_DISCOVER_MAGIC, nonce: 'abc' }), d.port, '127.0.0.1', (e) => e && reject(e));
    setTimeout(() => reject(new Error('timeout')), 2000);
  });
  assert.equal(reply.magic, C.UDP_ANNOUNCE_MAGIC);
  assert.equal(reply.tvId, 'id1');
  assert.equal(reply.port, 47831);
  // ignores wrong magic
  const silent = await new Promise((resolve) => {
    client.removeAllListeners('message');
    client.on('message', () => resolve(false));
    client.send(JSON.stringify({ magic: 'nope' }), d.port, '127.0.0.1');
    setTimeout(() => resolve(true), 300);
  });
  assert.equal(silent, true);
  client.close(); d.close();
});
