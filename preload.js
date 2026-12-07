'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel, cb) => {
  const handler = (_e, ...args) => cb(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('osp', {
  onLoad: (cb) => on('player:load', cb),
  onCommand: (cb) => on('player:command', cb),
  onToast: (cb) => on('ui:toast', cb),
  onPaired: (cb) => on('ui:paired', cb),
  getPairing: () => ipcRenderer.invoke('ui:pairing'),
  forgetPhones: () => ipcRenderer.invoke('ui:forget-phones'),
  sendStatus: (s) => ipcRenderer.send('player:status', s),
  sendStopped: () => ipcRenderer.send('player:stopped'),
  setFullscreen: (on) => ipcRenderer.send('ui:fullscreen', !!on),
  toggleFullscreen: () => ipcRenderer.send('ui:toggle-fullscreen'),
});
