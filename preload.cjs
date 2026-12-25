'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('brs', {
  getState: () => ipcRenderer.invoke('app:state'),
  chooseReplayFolder: () => ipcRenderer.invoke('library:choose-folder'),
  chooseGameFolder: () => ipcRenderer.invoke('game:choose-folder'),
  chooseExportFolder: () => ipcRenderer.invoke('export:choose-folder'),
  refreshLibrary: () => ipcRenderer.invoke('library:refresh'),
  scanAssets: () => ipcRenderer.invoke('assets:scan'),
  openReplay: (filePath) => ipcRenderer.invoke('replay:open', filePath),
  diagnoseReplay: (filePath) => ipcRenderer.invoke('replay:diagnose', filePath),
  simulateReplay: (filePath) => ipcRenderer.invoke('replay:simulate', filePath),
  setupMovementEngine: () => ipcRenderer.invoke('engine:setup'),
  openFolder: (folderPath) => ipcRenderer.invoke('shell:open-folder', folderPath),
  requestExport: () => ipcRenderer.invoke('export:request'),
  configureUpdateRepository: (input) => ipcRenderer.invoke('app:update-configure', input),
  checkUpdates: () => ipcRenderer.invoke('app:update-check'),
  installUpdate: () => ipcRenderer.invoke('app:update-install'),
  onUpdateStatus: (callback) => ipcRenderer.on('app:update-status', (_event, data) => callback(data)),
  onLibraryChanged: (callback) => ipcRenderer.on('library:changed', (_event, data) => callback(data)),
  onGameStatus: (callback) => ipcRenderer.on('game:status', (_event, data) => callback(data)),
  onAssetsStatus: (callback) => ipcRenderer.on('assets:status', (_event, data) => callback(data)),
  onNotice: (callback) => ipcRenderer.on('app:notice', (_event, data) => callback(data))
});
