# Receiver protocol (what the phone expects)

Derived from the OpenStream phone app (`data/tv/TvCompanionProtocol.kt`, `TvCompanionManager.kt`).
All constants are in `src/constants.js`. Do not rename them.

| Item | Value |
|---|---|
| HTTP + WebSocket | port `47831` |
| UDP discovery | port `47832`; phone broadcasts `{"magic":"EUTHOPIAR_DISCOVER_V1","nonce":"..."}`; reply `{"magic":"EUTHOPIAR_TV_V1","tvId","tvName","port","version","protocolVersion"}` |
| `GET /api/v1/info` | public; `{ok, tvId, tvName, port, appVersion, protocolVersion}` |
| `POST /api/v1/pair` | `{pin, deviceName, protocolVersion}` -> `{ok, token, tvId, tvName, error}`. Non-2xx responses carry `{ok:false, error}` and the phone shows `error`. |
| `GET /api/v1/ping` | `Authorization: Bearer <token>`; 401/403 makes the phone forget the pairing |
| `POST /api/v1/handoff` | Bearer; `TvHandoffPayload` (title, mediaId, positionMs, streamUrl, streamHeaders, isM3u8, subtitleUrl, ...). Non-2xx shows "TV rejected playback handoff". |
| `POST /api/v1/command` | Bearer; `{command, valueMs?, text?, key?}` |
| `WS /ws?token=<token>` | phone -> receiver `{type:"command", command:{...}}`; receiver -> phone `{type:"status_update", status:{isPlaying, mediaId, title, episodeTitle, seasonNumber, episodeNumber, positionMs, durationMs, posterUrl}}`. The phone pings every 15 s and expects pongs. |
| `POST /api/v1/config/push` | carries debrid keys; this app answers `{ok:true, ignored:true}` and stores nothing |
| QR | `euthopiar-tv://pair?host=<ip>&port=<port>&pin=<6 digits>&name=<url-encoded>` |

Commands handled: `play_pause`, `play`, `pause`, `stop`, `seek` (valueMs), `seek_relative` (valueMs),
`volume_up`, `volume_down`, `key` (`dpad_left/right/up/down/center`, `back`, `home`, `menu`).
Accepted but ignored: `next_episode`, `prev_episode`, `text_input`.

mDNS (`_euthopiar._tcp.`) is not advertised in v1; UDP discovery, QR and manual IP cover discovery.
