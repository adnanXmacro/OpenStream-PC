'use strict';
const net = require('net');
const os = require('os');

/** True for loopback, RFC1918 private, link-local and IPv6 unique-local addresses. */
function isPrivateAddress(addr) {
  if (!addr || typeof addr !== 'string') return false;
  let a = addr.trim().toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (a === '::1') return true;
  if (net.isIPv4(a)) {
    const [b1, b2] = a.split('.').map(Number);
    return b1 === 10 || b1 === 127 || (b1 === 172 && b2 >= 16 && b2 <= 31) ||
      (b1 === 192 && b2 === 168) || (b1 === 169 && b2 === 254);
  }
  if (net.isIPv6(a)) return a.startsWith('fe80:') || a.startsWith('fc') || a.startsWith('fd');
  return false;
}

const VIRTUAL = /vethernet|virtualbox|vmware|vmnet|wsl|hyper-v|loopback|tailscale|zerotier|bluetooth|docker|vpn|tap-|tun/i;
const PREFERRED = /wi-?fi|wlan|wireless|ethernet|^eth|^en\d/i;

/** LAN IPv4 addresses of this PC, best guess first (real Wi-Fi/Ethernet before virtual adapters). */
function lanAddresses(interfaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const i of list || []) {
      if (i.family !== 'IPv4' && i.family !== 4) continue;
      if (i.internal) continue;
      if (!isPrivateAddress(i.address)) continue;
      let score = 0;
      if (PREFERRED.test(name)) score += 2;
      if (VIRTUAL.test(name)) score -= 3;
      if (i.address.startsWith('192.168.')) score += 1;
      out.push({ name, address: i.address, score });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

module.exports = { isPrivateAddress, lanAddresses };
