const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  loadSettings: () => ipcRenderer.invoke('settings:load'),
  saveSettings: settings => ipcRenderer.invoke('settings:save', settings),
  revealResult: file => ipcRenderer.invoke('result:reveal', file),
  chooseDirectory: kind => ipcRenderer.invoke('directory:choose', kind),
});
