const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lookoutDictation', {
  status: () => ipcRenderer.invoke('lookout:dictation-status'),
  setEnabled: (enabled) => ipcRenderer.invoke('lookout:dictation-enabled', enabled),
  start: () => ipcRenderer.invoke('lookout:dictation-start'),
});
