'use strict';
// Minimal RFC 6455 WebSocket SERVER (text messages, ping/pong, close, fragmentation).
// No dependencies, so it can be unit-tested with plain Node.
const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const acceptKey = (key) => crypto.createHash('sha1').update(key + GUID).digest('base64');

function frame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.from([0x80 | opcode, len]);
  } else if (len <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

class WsConnection extends EventEmitter {
  constructor(socket, { maxPayload = 1 << 20 } = {}) {
    super();
    this.socket = socket;
    this.maxPayload = maxPayload;
    this.buf = Buffer.alloc(0);
    this.fragments = null;
    this.closed = false;
    socket.setNoDelay(true);
    socket.on('data', (d) => this._onData(d));
    socket.on('close', () => this._finish());
    socket.on('error', () => this._finish());
  }

  _finish() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }

  _write(buf) {
    if (!this.closed && this.socket.writable) this.socket.write(buf);
  }

  send(text) { this._write(frame(0x1, Buffer.from(String(text), 'utf8'))); }
  ping(payload = Buffer.alloc(0)) { this._write(frame(0x9, payload)); }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const r = Buffer.from(reason);
    const body = Buffer.alloc(2 + r.length);
    body.writeUInt16BE(code, 0);
    r.copy(body, 2);
    this._write(frame(0x8, body));
    this.socket.end();
  }

  _fail(code) {
    this.close(code);
    this.socket.destroy();
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = !!(b0 & 0x80);
      const opcode = b0 & 0x0f;
      const masked = !!(b1 & 0x80);
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2); offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const big = this.buf.readBigUInt64BE(2);
        if (big > BigInt(this.maxPayload)) return this._fail(1009);
        len = Number(big); offset = 10;
      }
      if (!masked) return this._fail(1002); // clients must mask
      if (len > this.maxPayload) return this._fail(1009);
      if (opcode >= 0x8 && (!fin || len > 125)) return this._fail(1002);
      if (this.buf.length < offset + 4 + len) return;
      const mask = this.buf.subarray(offset, offset + 4);
      const payload = Buffer.from(this.buf.subarray(offset + 4, offset + 4 + len));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
      this.buf = this.buf.subarray(offset + 4 + len);

      if (opcode === 0x8) { // close
        this._write(frame(0x8, payload.subarray(0, 2)));
        this.socket.end();
        return;
      }
      if (opcode === 0x9) { this._write(frame(0xa, payload)); continue; } // ping -> pong
      if (opcode === 0xa) continue; // pong
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) this._deliver(opcode, payload);
        else this.fragments = { opcode, parts: [payload], size: payload.length };
      } else if (opcode === 0x0) {
        if (!this.fragments) return this._fail(1002);
        this.fragments.parts.push(payload);
        this.fragments.size += payload.length;
        if (this.fragments.size > this.maxPayload) return this._fail(1009);
        if (fin) {
          const { opcode: op, parts } = this.fragments;
          this.fragments = null;
          this._deliver(op, Buffer.concat(parts));
        }
      } else {
        return this._fail(1002);
      }
    }
  }

  _deliver(opcode, payload) {
    if (opcode === 0x1) this.emit('message', payload.toString('utf8'));
  }
}

/** Completes the HTTP -> WebSocket upgrade. Returns a WsConnection, or null if the request is bad. */
function acceptUpgrade(req, socket) {
  const key = req.headers['sec-websocket-key'];
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  if (!key || upgrade !== 'websocket') {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return null;
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`
  );
  return new WsConnection(socket);
}

module.exports = { WsConnection, acceptUpgrade, acceptKey };
