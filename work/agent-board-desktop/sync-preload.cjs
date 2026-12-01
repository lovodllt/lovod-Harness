const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lookoutSync', {
  pair: (origin, code) => ipcRenderer.invoke('lookout:pair', origin, code),
});
