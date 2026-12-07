'use strict';
const { app, BrowserWindow, ipcMain, session, Menu, dialog } = require('electron');
const path = require('path');
const os = require('os');
const QRCode = require('qrcode');
const C = require('./src/constants');
const { Store, PinGuard } = require('./src/store');
const { ReceiverServer } = require('./src/server');
const { startDiscovery } = require('./src/discovery');
const { lanAddresses } = require('./src/netutil');
const { srtToVtt } = require('./src/subtitles');

const PARTITION = 'openstream-player';
const HTTP_URLS = { urls: ['http://*/*', 'https://*/*'] };

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let win = null;
let store = null;
let pinGuard = null;
let server = null;
let discovery = null;
let currentMedia = null;
let activeHeaders = {};
let qrCache = { key: '', dataUrl: null };

const tvName = () => `${C.APP_NAME} (${os.hostname()})`;
const send = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };

/** Streams usually need the Referer / User-Agent the phone used; inject them for this player only. */
function setupSession() {
  const ses = session.fromPartition(PARTITION);
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));

  ses.webRequest.onBeforeSendHeaders(HTTP_URLS, (details, cb) => {
    const headers = { ...details.requestHeaders };
    for (const [name, value] of Object.entries(activeHeaders)) {
      for (const existing of Object.keys(headers)) {
        if (existing.toLowerCase() === name.toLowerCase()) delete headers[existing];
      }
      headers[name] = value;
    }
    cb({ requestHeaders: headers });
  });

  // The player page is a local file, so remote media would be blocked by CORS. Allow it for this session only.
  ses.webRequest.onHeadersReceived(HTTP_URLS, (details, cb) => {
    const headers = { ...(details.responseHeaders || {}) };
    for (const key of Object.keys(headers)) {
      if (/^access-control-/i.test(key)) delete headers[key];
    }
    headers['Access-Control-Allow-Origin'] = ['*'];
    headers['Access-Control-Allow-Headers'] = ['*'];
    headers['Access-Control-Allow-Methods'] = ['GET, HEAD, OPTIONS'];
    cb({ responseHeaders: headers });
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1100,
    height: 700,
    minWidth: 720,
    minHeight: 480,
    backgroundColor: '#000000',
    title: C.APP_NAME,
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required',
      partition: PARTITION,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('closed', () => { win = null; });
}

async function prepareSubtitle(p) {
  if (!p.subtitleUrl) return null;
  try {
    const res = await fetch(p.subtitleUrl, { headers: p.streamHeaders, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const text = await res.text();
    if (text.length > 5_000_000) return null;
    return srtToVtt(text) || null;
  } catch {
    return null;
  }
}

async function buildPairingInfo() {
  const addrs = lanAddresses();
  const best = addrs[0] ? addrs[0].address : '';
  const qrKey = `${best}|${server.port}|${pinGuard.pin}`;
  if (best && qrCache.key !== qrKey) {
    const uri = `${C.QR_SCHEME}://${C.QR_HOST}?host=${best}&port=${server.port}&pin=${pinGuard.pin}&name=${encodeURIComponent(tvName())}`;
    qrCache = { key: qrKey, dataUrl: await QRCode.toDataURL(uri, { margin: 1, width: 240 }).catch(() => null) };
  }
  const pin = pinGuard.pin;
  return {
    name: tvName(),
    pin,
    pinFormatted: `${pin.slice(0, 3)} ${pin.slice(3)}`,
    port: server.port,
    addresses: addrs.map((a) => ({ name: a.name, address: a.address })),
    qr: best ? qrCache.dataUrl : null,
    devices: store.deviceCount,
    locked: pinGuard.locked,
    lockSeconds: pinGuard.lockSecondsLeft,
    version: app.getVersion(),
  };
}

function wireServer() {
  server.on('handoff', async (p) => {
    activeHeaders = p.streamHeaders;
    currentMedia = p;
    const subtitleVtt = await prepareSubtitle(p);
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.setFullScreen(true);
    send('player:load', { ...p, subtitleVtt });
  });
  server.on('handoff-rejected', (message) => send('ui:toast', message));
  server.on('command', (c) => send('player:command', c));
}

function wireIpc() {
  ipcMain.handle('ui:pairing', () => buildPairingInfo());
  ipcMain.handle('ui:forget-phones', () => {
    store.clearTokens();
    server.disconnectAll();
    pinGuard.rotate();
    return buildPairingInfo();
  });
  ipcMain.on('player:status', (_e, s) => {
    if (!currentMedia || !s) return;
    server.setStatus({
      isPlaying: !!s.isPlaying,
      mediaId: currentMedia.mediaId || null,
      title: currentMedia.title,
      episodeTitle: currentMedia.episodeTitle,
      seasonNumber: currentMedia.seasonNumber,
      episodeNumber: currentMedia.episodeNumber,
      positionMs: Math.max(0, Math.round(Number(s.positionMs) || 0)),
      durationMs: Math.max(0, Math.round(Number(s.durationMs) || 0)),
      posterUrl: currentMedia.posterUrl,
    });
  });
  ipcMain.on('player:stopped', () => {
    currentMedia = null;
    activeHeaders = {};
    server.setStatus({
      isPlaying: false, mediaId: null, title: null, episodeTitle: null, seasonNumber: null,
      episodeNumber: null, positionMs: 0, durationMs: 0, posterUrl: null,
    });
    if (win && win.isFullScreen()) win.setFullScreen(false);
  });
  ipcMain.on('ui:fullscreen', (_e, on) => { if (win) win.setFullScreen(!!on); });
  ipcMain.on('ui:toggle-fullscreen', () => { if (win) win.setFullScreen(!win.isFullScreen()); });
}

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  store = new Store(app.getPath('userData'));
  pinGuard = new PinGuard();
  server = new ReceiverServer({ store, pinGuard, getTvName: tvName, appVersion: app.getVersion() });
  server.on('paired', () => send('ui:paired'));
  try {
    await server.listen(C.HTTP_PORT, '0.0.0.0');
  } catch (e) {
    dialog.showErrorBox(C.APP_NAME, `Could not start on port ${C.HTTP_PORT}: ${e.message}\n\nIs another OpenStream TV or PC receiver already running?`);
    app.quit();
    return;
  }
  discovery = await startDiscovery({
    port: C.UDP_PORT,
    getReply: () => ({
      tvId: store.tvId, tvName: tvName(), port: server.port,
      version: app.getVersion(), protocolVersion: C.PROTOCOL_VERSION,
    }),
    log: (m) => console.error(m),
  });
  setupSession();
  wireServer();
  wireIpc();
  createWindow();
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  if (discovery) discovery.close();
  if (server) server.close();
});
