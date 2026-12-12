const { contextBridge, ipcRenderer } = require('electron');
const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);
contextBridge.exposeInMainWorld('bunbrowser', {
  init: call('sb-init'),
  add: call('sb-add'),
  addLink: call('sb-add-link'),
  setPreview: call('sb-set-preview'),
  setTarget: call('sb-set-target'),
  hint: call('sb-hint'),
  onFound: (fn) => ipcRenderer.on('sb-found', (e, d) => fn(d)),
  onAdded: (fn) => ipcRenderer.on('sb-added', (e, d) => fn(d)),
  onTarget: (fn) => ipcRenderer.on('sb-target', (e, d) => fn(d))
});
