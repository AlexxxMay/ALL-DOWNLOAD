'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  selectFolder: () => ipcRenderer.invoke('dialog:selectFolder'),
  getClipboard: () => ipcRenderer.invoke('clipboard:get'),
  analyze: (input) => ipcRenderer.invoke('video:analyze', input),
  startDownload: (params) => ipcRenderer.invoke('download:start', params),
  cancelDownload: (id) => ipcRenderer.invoke('download:cancel', id),
  listDownloads: () => ipcRenderer.invoke('downloads:list'),
  openFolder: (target) => ipcRenderer.invoke('app:openFolder', target),
  getProperties: () => ipcRenderer.invoke('app:properties'),
  onUpdate: (cb) =>
    ipcRenderer.on('download:update', (_event, job) => {
      cb(job);
    }),
});
