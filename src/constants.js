'use strict';
// Protocol constants. They mirror the OpenStream phone app (data/tv/TvCompanionProtocol.kt).
// Do NOT rename them: the phone looks for exactly these values.
module.exports = {
  APP_NAME: 'OpenStream PC',
  PROTOCOL_VERSION: 2,
  HTTP_PORT: 47831,
  UDP_PORT: 47832,
  UDP_DISCOVER_MAGIC: 'EUTHOPIAR_DISCOVER_V1',
  UDP_ANNOUNCE_MAGIC: 'EUTHOPIAR_TV_V1',
  QR_SCHEME: 'euthopiar-tv',
  QR_HOST: 'pair',
  PIN_LENGTH: 6,
  MAX_PIN_ATTEMPTS: 5,
  PIN_LOCK_MS: 60_000,
  MAX_PAIRED_DEVICES: 10,
  MAX_BODY_BYTES: 256 * 1024,
  MAX_WS_CLIENTS: 4,
};
