'use strict';
const dgram = require('dgram');
const C = require('./constants');
const { isPrivateAddress } = require('./netutil');

/**
 * Answers the phone's UDP broadcast probe so this PC shows up under "Nearby TVs".
 * getReply() must return the TvUdpReplyPacket fields (without magic).
 */
function startDiscovery({ port = C.UDP_PORT, getReply, log = () => {} }) {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('message', (msg, rinfo) => {
    if (!isPrivateAddress(rinfo.address)) return;
    let probe;
    try { probe = JSON.parse(msg.toString('utf8')); } catch { return; }
    if (!probe || probe.magic !== C.UDP_DISCOVER_MAGIC) return;
    const reply = Buffer.from(JSON.stringify({ magic: C.UDP_ANNOUNCE_MAGIC, ...getReply() }));
    sock.send(reply, rinfo.port, rinfo.address);
  });
  sock.on('error', (e) => { log(`UDP discovery error: ${e.message}`); try { sock.close(); } catch { /* already closed */ } });
  return new Promise((resolve) => {
    sock.bind(port, '0.0.0.0', () => resolve({ port: sock.address().port, close: () => { try { sock.close(); } catch { /* ignore */ } } }));
    sock.once('error', () => resolve(null));
  });
}

module.exports = { startDiscovery };
