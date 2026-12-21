const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('khFloating', {
  action: (type, data = {}) => ipcRenderer.send('kh:floating-action', { ...data, type }),
  onFrame: callback => {
    const handle = (_event, frame) => callback(frame);
    ipcRenderer.on('kh:floating-frame', handle);
    return () => ipcRenderer.removeListener('kh:floating-frame', handle);
  },
});
