'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const C = require('./constants');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Persistent receiver identity + paired-phone tokens (only SHA-256 hashes of tokens are stored). */
class Store {
  constructor(dir) {
    this.file = path.join(dir, 'openstream-pc.json');
    this.data = { tvId: '', tokens: [] };
    this._load();
  }

  _load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.data.tvId = typeof raw.tvId === 'string' ? raw.tvId : '';
        this.data.tokens = Array.isArray(raw.tokens) ? raw.tokens.filter((t) => t && typeof t.hash === 'string') : [];
      }
    } catch { /* first run or unreadable file */ }
    if (!this.data.tvId) {
      this.data.tvId = crypto.randomUUID();
      this._save();
    }
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('Could not save store:', e.message);
    }
  }

  get tvId() { return this.data.tvId; }
  get deviceCount() { return this.data.tokens.length; }

  /** Creates a new token for a phone and returns the raw token (shown to the phone only once). */
  addToken(deviceName) {
    const token = crypto.randomBytes(32).toString('hex');
    this.data.tokens.push({
      hash: sha256(token),
      deviceName: String(deviceName || 'Phone').slice(0, 80),
      createdAt: Date.now(),
    });
    while (this.data.tokens.length > C.MAX_PAIRED_DEVICES) this.data.tokens.shift();
    this._save();
    return token;
  }

  verifyToken(token) {
    if (typeof token !== 'string' || token.length < 16 || token.length > 256) return false;
    const h = Buffer.from(sha256(token), 'hex');
    let ok = false;
    for (const t of this.data.tokens) {
      const x = Buffer.from(t.hash, 'hex');
      if (x.length === h.length && crypto.timingSafeEqual(x, h)) ok = true;
    }
    return ok;
  }

  clearTokens() {
    this.data.tokens = [];
    this._save();
  }
}

/** Six-digit pairing PIN with brute-force protection. */
class PinGuard {
  constructor(now = () => Date.now()) {
    this.now = now;
    this.failures = 0;
    this.lockedUntil = 0;
    this.pin = this._generate();
  }

  _generate() {
    return String(crypto.randomInt(0, 10 ** C.PIN_LENGTH)).padStart(C.PIN_LENGTH, '0');
  }

  get locked() { return this.now() < this.lockedUntil; }
  get lockSecondsLeft() { return Math.max(0, Math.ceil((this.lockedUntil - this.now()) / 1000)); }

  rotate() {
    this.pin = this._generate();
    this.failures = 0;
  }

  /** @returns {{ok:boolean, locked?:boolean, error?:string}} */
  check(candidate) {
    if (this.locked) return { ok: false, locked: true, error: `Too many attempts. Try again in ${this.lockSecondsLeft} s.` };
    const given = String(candidate || '').replace(/\D/g, '');
    const a = Buffer.from(given.padEnd(C.PIN_LENGTH, ' '));
    const b = Buffer.from(this.pin.padEnd(C.PIN_LENGTH, ' '));
    const same = a.length === b.length && crypto.timingSafeEqual(a, b) && given.length === C.PIN_LENGTH;
    if (same) return { ok: true };
    this.failures += 1;
    if (this.failures >= C.MAX_PIN_ATTEMPTS) {
      this.lockedUntil = this.now() + C.PIN_LOCK_MS;
      this.failures = 0;
      return { ok: false, locked: true, error: `Too many attempts. Try again in ${Math.ceil(C.PIN_LOCK_MS / 1000)} s.` };
    }
    return { ok: false, error: 'Invalid pairing PIN' };
  }
}

module.exports = { Store, PinGuard, sha256 };
