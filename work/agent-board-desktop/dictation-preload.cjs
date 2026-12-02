const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lookoutDictation', {
  status: () => ipcRenderer.invoke('lookout:dictation-status'),
  setEnabled: (enabled) => ipcRenderer.invoke('lookout:dictation-enabled', enabled),
  start: () => ipcRenderer.invoke('lookout:dictation-start'),
});

contextBridge.exposeInMainWorld('lookoutFailureAcknowledgements', {
  read: () => ipcRenderer.invoke('lookout:failures-read'),
  mark: (id, at) => ipcRenderer.invoke('lookout:failures-mark', id, at),
});
