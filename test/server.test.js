'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { ReceiverServer, cleanHeaders } = require('../src/server');
const { Store, PinGuard } = require('../src/store');

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'osp-'));
  const store = new Store(dir);
  const pinGuard = new PinGuard();
  const server = new ReceiverServer({ store, pinGuard, getTvName: () => 'OpenStream PC (test)', appVersion: '0.0.0' });
  const port = await server.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (p, body, token) => fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { dir, store, pinGuard, server, port, base, post };
}

test('info is public and has the fields the phone expects', async () => {
  const { server, base } = await setup();
  const r = await fetch(base + '/api/v1/info');
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.ok, true);
  assert.equal(j.tvName, 'OpenStream PC (test)');
  assert.equal(j.protocolVersion, 2);
  assert.ok(j.tvId);
  await server.close();
});

test('pairing: wrong PIN 401, right PIN returns a token, PIN rotates', async () => {
  const { server, post, pinGuard } = await setup();
  const goodPin = pinGuard.pin;
  const bad = await post('/api/v1/pair', { pin: goodPin === '000000' ? '111111' : '000000', deviceName: 'x' });
  assert.equal(bad.status, 401);
  assert.equal((await bad.json()).ok, false);
  const ok = await post('/api/v1/pair', { pin: goodPin, deviceName: 'Test Phone' });
  const j = await ok.json();
  assert.equal(ok.status, 200);
  assert.equal(j.ok, true);
  assert.ok(j.token.length >= 32);
  assert.notEqual(pinGuard.pin, goodPin);
  await server.close();
});

test('five wrong PINs lock pairing', async () => {
  const { server, post, pinGuard } = await setup();
  const wrong = pinGuard.pin === '123456' ? '654321' : '123456';
  let last;
  for (let i = 0; i < 5; i++) last = await post('/api/v1/pair', { pin: wrong, deviceName: 'x' });
  assert.equal(last.status, 429);
  const afterLock = await post('/api/v1/pair', { pin: pinGuard.pin, deviceName: 'x' });
  assert.equal(afterLock.status, 429);
  await server.close();
});

test('protected routes need the token', async () => {
  const { server, post, base, pinGuard } = await setup();
  assert.equal((await fetch(base + '/api/v1/ping')).status, 401);
  assert.equal((await post('/api/v1/command', { command: 'pause' })).status, 401);
  const token = (await (await post('/api/v1/pair', { pin: pinGuard.pin, deviceName: 'p' })).json()).token;
  const ping = await fetch(base + '/api/v1/ping', { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(ping.status, 200);
  await server.close();
});

test('handoff: 422 without stream URL, 200 + event with one, headers cleaned', async () => {
  const { server, post, pinGuard } = await setup();
  const token = (await (await post('/api/v1/pair', { pin: pinGuard.pin, deviceName: 'p' })).json()).token;
  const events = [];
  server.on('handoff', (p) => events.push(p));
  const none = await post('/api/v1/handoff', { mediaId: '1', title: 'T', mediaType: 'MOVIE' }, token);
  assert.equal(none.status, 422);
  const local = await post('/api/v1/handoff', { mediaId: '1', title: 'T', mediaType: 'MOVIE', streamUrl: 'file:///x.mp4' }, token);
  assert.equal(local.status, 422);
  const good = await post('/api/v1/handoff', {
    mediaId: '1', title: 'T', mediaType: 'MOVIE', positionMs: 5000,
    streamUrl: 'https://cdn.example/video.m3u8', isM3u8: true,
    streamHeaders: { Referer: 'https://x', 'Bad\r\nKey': 'v', Host: 'evil', 'X-Ok': 'yes' },
  }, token);
  assert.equal(good.status, 200);
  assert.equal(events.length, 1);
  assert.equal(events[0].positionMs, 5000);
  assert.deepEqual(events[0].streamHeaders, { Referer: 'https://x', 'X-Ok': 'yes' });
  await server.close();
});

test('command and config push', async () => {
  const { server, post, pinGuard } = await setup();
  const token = (await (await post('/api/v1/pair', { pin: pinGuard.pin, deviceName: 'p' })).json()).token;
  const cmds = [];
  server.on('command', (c) => cmds.push(c));
  assert.equal((await post('/api/v1/command', { command: 'seek', valueMs: 1234 }, token)).status, 200);
  assert.deepEqual(cmds[0], { command: 'seek', valueMs: 1234 });
  assert.equal((await post('/api/v1/command', { nope: 1 }, token)).status, 400);
  const cfg = await post('/api/v1/config/push', { realDebridApiKey: 'SECRET' }, token);
  assert.equal(cfg.status, 200);
  assert.equal((await cfg.json()).ignored, true);
  assert.equal(cmds.length, 1);
  await server.close();
});

test('websocket: auth, initial status, command in, status out', async () => {
  const { server, post, pinGuard, port } = await setup();
  const token = (await (await post('/api/v1/pair', { pin: pinGuard.pin, deviceName: 'p' })).json()).token;

  const bad = new WebSocket(`ws://127.0.0.1:${port}/ws?token=nope`);
  await new Promise((res) => { bad.onerror = () => res(); bad.onclose = () => res(); });
  assert.notEqual(bad.readyState, WebSocket.OPEN);

  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
  const received = [];
  ws.onmessage = (e) => received.push(JSON.parse(e.data));
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(received[0].type, 'status_update');

  const cmds = [];
  server.on('command', (c) => cmds.push(c));
  ws.send(JSON.stringify({ type: 'command', command: { command: 'play_pause' } }));
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(cmds[0], { command: 'play_pause' });

  server.setStatus({ isPlaying: true, positionMs: 4200, durationMs: 90000, title: 'Hi' });
  await new Promise((r) => setTimeout(r, 50));
  const last = received[received.length - 1];
  assert.equal(last.status.positionMs, 4200);
  assert.equal(last.status.title, 'Hi');
  ws.close();
  await new Promise((r) => setTimeout(r, 50));
  await server.close();
});

test('cleanHeaders drops forbidden and malformed entries', () => {
  assert.deepEqual(cleanHeaders({ 'User-Agent': 'ua', Connection: 'x', 'content-length': '3', A: 1 }), { 'User-Agent': 'ua' });
});
