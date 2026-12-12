const { contextBridge, ipcRenderer, webUtils } = require('electron');

const call = (ch) => (...a) => ipcRenderer.invoke(ch, ...a);

contextBridge.exposeInMainWorld('bunpad', {
  getState: call('get-state'),
  quitApp: call('quit-app'),
  appInfo: call('app-info'),
  saveConfig: call('save-config'),
  suspendHotkeys: call('suspend-hotkeys'),
  showInFolder: call('show-in-folder'),
  openLibrary: call('open-library'),

  soundpadInfo: call('soundpad-info'),
  pickSpl: call('pick-spl'),
  importSoundpad: call('import-soundpad'),
  startFresh: call('start-fresh'),

  pickBg: call('pick-bg'),
  clearBg: call('clear-bg'),

  pickFiles: call('pick-files'),
  addFiles: call('add-files'),
  updateSound: call('update-sound'),
  deleteSounds: call('delete-sounds'),
  markPlayed: call('mark-played'),
  peaks: call('peaks'),
  exportBoard: call('export-board'),
  importBoard: call('import-board'),
  setSoundCategories: call('set-sound-categories'),
  createCategory: call('create-category'),
  updateCategory: call('update-category'),
  deleteCategory: call('delete-category'),
  moveCategory: call('move-category'),

  remoteInfo: call('remote-info'),
  remoteSet: call('remote-set'),
  remoteNewLink: call('remote-newlink'),
  remoteBoard: (b) => ipcRenderer.send('remote-board', b),
  remoteStatus: (st) => ipcRenderer.send('remote-status', st),
  onRemote: (fn) => ipcRenderer.on('remote', (e, d) => fn(d)),
  saveRecording: call('save-recording'),
  linkLookup: call('link-lookup'),
  linkAdd: call('link-add'),
  linkPlay: call('link-play'),
  linkCtl: call('link-ctl'),
  onLinkProgress: (fn) => ipcRenderer.on('link-progress', (e, d) => fn(d)),
  fsSearch: call('fs-search'),
  openBrowser: call('open-browser'),
  onStatePush: (fn) => ipcRenderer.on('state-push', (e, d) => fn(d)),
  fsAdd: call('fs-add'),

  pathForFile: (file) => webUtils.getPathForFile(file),
  onHotkey: (fn) => ipcRenderer.on('hotkey', (e, d) => fn(d)),
  onImportProgress: (fn) => ipcRenderer.on('import-progress', (e, d) => fn(d)),
  onAddProgress: (fn) => ipcRenderer.on('add-progress', (e, d) => fn(d))
});
