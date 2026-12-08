# OpenStream PC

A Windows app that plays video sent from the **OpenStream** phone app. Your phone finds the PC like a
TV, sends what you are watching, and becomes the remote control.

> Status: first version. It was written and unit-tested without a Windows machine; the first real
> run on a PC and phone is the real test. Please report problems with a screenshot.

## Use it
1. Install `OpenStream-PC-Setup-<version>.exe` (or run the portable `.exe`). Windows may show a
   SmartScreen warning because the app is not code-signed: choose **More info > Run anyway**.
2. When Windows Firewall asks, allow OpenStream PC on **private networks**.
3. Open OpenStream PC. It shows a pairing PIN, this PC's address and a QR code.
4. On the phone: **start playing something, then tap the TV button inside the player** and choose
   this PC (or scan the QR code / enter the PIN). The video opens fullscreen on the PC.
5. The phone now controls it: play/pause, seek, volume. Keyboard on the PC also works
   (Space, arrows, F for fullscreen, Esc leaves fullscreen).

Phone and PC must be on the same Wi-Fi/LAN.

## Limits (v1)
- It plays the stream URL the phone sends. The **TV button on the details page** does not include a
  stream, so use the TV button **inside the player**. (The PC does not look up streams itself.)
- Videos that are local files or P2P/torrent streams can't be sent (the phone removes them).
- Chromium plays most MP4/H.264 and HLS streams. MKV, HEVC and DTS/AC3 audio may fail.
- "Next/previous episode" and text-input buttons on the phone remote are not supported yet.
- Windows only for now.

## Security
- LAN only: requests from non-private addresses are refused.
- Pairing needs the 6-digit PIN shown on the PC; 5 wrong tries lock pairing for 60 s; the PIN
  changes after every successful pairing.
- Each phone gets a random token; only its SHA-256 hash is stored on the PC.
- The phone's "config push" (it contains debrid API keys) is **ignored**, never stored.
- The player window only loads local files plus the stream; permissions are denied, navigation and
  pop-ups are blocked.
- Traffic is plain HTTP on your local network. Do not use it on public Wi-Fi.
- "Forget all phones" in the app revokes every pairing.

## Build
GitHub Actions does it for you: **Actions > Build OpenStream PC > Run workflow**, type a version
(for example `1.0.0`), optionally tick **Publish**. The installer and portable `.exe` are in the run's
artifacts (and in the release if you published).

Locally (Node 22):

    npm install
    npm test        # 16 tests for the protocol, pairing, WebSocket, discovery
    npm start       # run the app
    npm run dist    # build installers into dist/

## Troubleshooting
| Problem | Fix |
|---|---|
| Phone doesn't list the PC | Same Wi-Fi? Allow the Firewall prompt (private networks). Use "Enter IP" on the phone with the address shown here. |
| "Port 47831 in use" | Another OpenStream TV/PC receiver is running. Close it. |
| Wrong IP shown first | The list shows every adapter; pick the one on your Wi-Fi/Ethernet. VPNs and virtual adapters appear too. |
| "TV rejected playback handoff" on the phone | Start playback on the phone first and tap TV inside the player. |
| Black screen / "format not supported" | The video format isn't supported by Chromium (MKV, HEVC, DTS). |
| Pairing "Too many attempts" | Wait 60 s, then use the PIN currently shown. |

## Protocol
The app implements the receiver side of the OpenStream TV protocol (HTTP/WebSocket on port 47831,
UDP discovery on 47832). See `docs/PROTOCOL.md`. The network identifiers keep the original
`euthopiar` names on purpose, because the phone app looks for exactly those values.

## License
MIT (see `LICENSE`). Third-party notices: `NOTICE.md`.
Co-authored-by: mim-makes-monsters <278130742+mim-makes-monsters@users.noreply.github.com>
