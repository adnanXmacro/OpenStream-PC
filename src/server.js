'use strict';
const http = require('http');
const { EventEmitter } = require('events');
const C = require('./constants');
const { isPrivateAddress } = require('./netutil');
const { acceptUpgrade } = require('./ws');

const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'cookie2']);

/** Keeps only safe string headers from a handoff payload. */
function cleanHeaders(h) {
  const out = {};
  if (!h || typeof h !== 'object') return out;
  for (const [k, v] of Object.entries(h)) {
    if (typeof v !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(k)) continue;
    if (FORBIDDEN_HEADERS.has(k.toLowerCase())) continue;
    if (/[\r\n]/.test(v) || v.length > 4096) continue;
    out[k] = v;
  }
  return out;
}

/**
 * HTTP + WebSocket receiver that speaks the OpenStream TV protocol (port 47831).
 * Events: 'handoff' (payload), 'command' (cmd), 'paired' (deviceCount), 'log' (message)
 */
class ReceiverServer extends EventEmitter {
  constructor({ store, pinGuard, getTvName, appVersion }) {
    super();
    this.store = store;
    this.pinGuard = pinGuard;
    this.getTvName = getTvName;
    this.appVersion = appVersion;
    this.clients = new Set();
    this.status = { isPlaying: false, positionMs: 0, durationMs: 0, activeInputFocused: false };
    this.server = http.createServer((req, res) => this._handle(req, res));
    this.server.on('upgrade', (req, socket) => this._upgrade(req, socket));
    this.server.headersTimeout = 10_000;
    this.server.requestTimeout = 15_000;
    this.port = 0;
  }

  listen(port = C.HTTP_PORT, host = '0.0.0.0') {
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, host, () => {
        this.server.off('error', reject);
        this.port = this.server.address().port;
        resolve(this.port);
      });
    });
  }

  /** Drops every phone connection (used when pairings are forgotten). */
  disconnectAll() {
    for (const c of this.clients) c.close(1008, 'unpaired');
    this.clients.clear();
  }

  close() {
    for (const c of this.clients) c.close(1001, 'shutdown');
    this.clients.clear();
    return new Promise((r) => this.server.close(() => r()));
  }

  /** Pushes the current playback status to every connected phone. */
  setStatus(status) {
    this.status = { ...this.status, ...status };
    const msg = JSON.stringify({ type: 'status_update', status: this.status });
    for (const c of this.clients) c.send(msg);
  }

  _json(res, code, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  _readJson(req) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      req.on('data', (c) => {
        size += c.length;
        if (size > C.MAX_BODY_BYTES) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) return resolve({});
        try { resolve(JSON.parse(raw)); } catch { reject(Object.assign(new Error('bad json'), { code: 400 })); }
      });
      req.on('error', reject);
    });
  }

  _bearer(req) {
    const h = req.headers.authorization || '';
    return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  }

  _authorized(req) { return this.store.verifyToken(this._bearer(req)); }

  async _handle(req, res) {
    try {
      if (!isPrivateAddress(req.socket.remoteAddress)) return this._json(res, 403, { ok: false, error: 'LAN only' });
      const url = new URL(req.url, 'http://receiver');
      const route = `${req.method} ${url.pathname}`;

      if (route === 'GET /api/v1/info') {
        return this._json(res, 200, {
          ok: true, tvId: this.store.tvId, tvName: this.getTvName(), port: this.port,
          appVersion: this.appVersion, protocolVersion: C.PROTOCOL_VERSION,
        });
      }

      if (route === 'POST /api/v1/pair') {
        const body = await this._readJson(req);
        const result = this.pinGuard.check(body.pin);
        if (!result.ok) {
          return this._json(res, result.locked ? 429 : 401, { ok: false, error: result.error });
        }
        const token = this.store.addToken(body.deviceName);
        this.pinGuard.rotate();
        this.emit('paired', this.store.deviceCount);
        return this._json(res, 200, { ok: true, token, tvId: this.store.tvId, tvName: this.getTvName() });
      }

      // Everything below needs a paired phone.
      if (!this._authorized(req)) return this._json(res, 401, { ok: false, error: 'Not paired' });

      if (route === 'GET /api/v1/ping') return this._json(res, 200, { ok: true });

      if (route === 'POST /api/v1/handoff') {
        const p = await this._readJson(req);
        const streamUrl = typeof p.streamUrl === 'string' ? p.streamUrl.trim() : '';
        let valid = false;
        try { valid = /^https?:$/.test(new URL(streamUrl).protocol); } catch { /* invalid */ }
        if (!valid) {
          this.emit('log', 'Handoff rejected: no playable stream URL. Start playing on the phone first, then tap TV in the player.');
          this.emit('handoff-rejected', 'Start playing on the phone first, then tap the TV button inside the player.');
          return this._json(res, 422, { ok: false, error: 'No stream URL' });
        }
        const payload = {
          mediaId: String(p.mediaId || ''), title: String(p.title || 'Untitled'),
          mediaType: String(p.mediaType || ''), episodeTitle: p.episodeTitle || null,
          seasonNumber: Number.isInteger(p.seasonNumber) ? p.seasonNumber : null,
          episodeNumber: Number.isInteger(p.episodeNumber) ? p.episodeNumber : null,
          positionMs: Math.max(0, Number(p.positionMs) || 0), durationMs: Math.max(0, Number(p.durationMs) || 0),
          posterUrl: typeof p.posterUrl === 'string' ? p.posterUrl : null,
          backdropUrl: typeof p.backdropUrl === 'string' ? p.backdropUrl : null,
          streamUrl, streamHeaders: cleanHeaders(p.streamHeaders), isM3u8: !!p.isM3u8,
          subtitleUrl: typeof p.subtitleUrl === 'string' ? p.subtitleUrl : null,
          subtitleLabel: typeof p.subtitleLabel === 'string' ? p.subtitleLabel : null,
        };
        this.emit('handoff', payload);
        return this._json(res, 200, { ok: true });
      }

      if (route === 'POST /api/v1/command') {
        const c = await this._readJson(req);
        if (typeof c.command !== 'string') return this._json(res, 400, { ok: false, error: 'command required' });
        this.emit('command', c);
        return this._json(res, 200, { ok: true });
      }

      if (route === 'POST /api/v1/config/push') {
        await this._readJson(req).catch(() => ({}));
        // Deliberately ignored: this payload carries debrid API keys and plugin lists.
        // OpenStream PC does not resolve streams itself, so it never needs them.
        return this._json(res, 200, { ok: true, ignored: true });
      }

      return this._json(res, 404, { ok: false, error: 'Not found' });
    } catch (e) {
      const code = e.code === 413 || e.code === 400 ? e.code : 500;
      if (!res.headersSent) this._json(res, code, { ok: false, error: e.message });
    }
  }

  _upgrade(req, socket) {
    const reject = (code, text) => { socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (!isPrivateAddress(req.socket.remoteAddress)) return reject(403, 'Forbidden');
    const url = new URL(req.url, 'http://receiver');
    if (url.pathname !== '/ws') return reject(404, 'Not Found');
    const token = url.searchParams.get('token') || this._bearer(req);
    if (!this.store.verifyToken(token)) return reject(401, 'Unauthorized');
    if (this.clients.size >= C.MAX_WS_CLIENTS) return reject(503, 'Busy');

    const ws = acceptUpgrade(req, socket);
    if (!ws) return;
    this.clients.add(ws);
    ws.on('close', () => this.clients.delete(ws));
    ws.on('message', (text) => {
      let env;
      try { env = JSON.parse(text); } catch { return; }
      if (env && env.type === 'command' && env.command && typeof env.command.command === 'string') {
        this.emit('command', env.command);
      }
    });
    ws.send(JSON.stringify({ type: 'status_update', status: this.status }));
  }
}

module.exports = { ReceiverServer, cleanHeaders };
