const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lookoutDictation', {
  status: () => ipcRenderer.invoke('lookout:dictation-status'),
  setEnabled: (enabled) => ipcRenderer.invoke('lookout:dictation-enabled', enabled),
  start: (provider) => ipcRenderer.invoke('lookout:dictation-start', provider),
  cancel: () => ipcRenderer.invoke('lookout:dictation-cancel'),
});

contextBridge.exposeInMainWorld('lookoutFailureAcknowledgements', {
  read: () => ipcRenderer.invoke('lookout:failures-read'),
  mark: (id, at) => ipcRenderer.invoke('lookout:failures-mark', id, at),
});
