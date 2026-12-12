const { app, BrowserWindow, ipcMain, globalShortcut, dialog, session, shell, Tray, Menu, nativeImage, desktopCapturer, net } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { loadSpl, defaultSplPath } = require('./src/spl');
const { Library, AUDIO_EXT, ALL_EXT } = require('./src/library');
const media = require('./src/media');
const boards = require('./src/boards');
const remote = require('./src/remote');
const links = require('./src/links');
const os = require('os');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

let win = null;
let lib = null;
let tray = null;
let quitting = false;
const startedHidden = process.argv.includes('--hidden');

// ---------- config ----------
const configFile = () => path.join(app.getPath('userData'), 'config.json');
const DEFAULTS = {
  libraryDir: null,          // null = Documents\BunPad
  splPath: null,             // only used when importing from Soundpad
  outputMode: 'single',      // 'single' = one output, Sonar does the routing | 'mix' = mic + sounds into a virtual cable
  outputId: '',              // single mode: '' = Windows default (Sonar can route the app)
  volume: 1.0,
  micInputId: '',
  mixOutputId: '',
  monitorOutputId: '',
  micPassthrough: false,
  soundVolume: 0.8,
  monitorVolume: 0.6,
  micVolume: 1.0,
  monitorEnabled: true,
  overlap: false,
  holdSpam: true,
  spamInterval: 90,
  spamMax: 12,
  stopHotkey: '',
  pauseHotkey: '',
  hotkeysEnabled: true,      // the on/off switch for all sound + effect hotkeys
  toggleHotkey: '',          // turns hotkeys on/off (works even while they're off)
  fxHotkeys: {},             // effect id -> accelerator
  fxHidden: [],              // effects hidden from the effects bar
  keepPitch: true,           // speed changes keep the voice's pitch (like YouTube)
  atKey: 9, atScale: 'minor', atStrength: 1, atSpeed: 0.9,   // autotune: A minor, full strength
  themeId: 'lavender',       // preset id or a custom theme id
  customThemes: [],          // [{ id, name, mode, colors: { bg, surface, text, a1, a2, a3, a4 } }]
  bgImage: '',               // file name inside userData/backgrounds
  bgBlur: 14, bgDim: 0.55, panelAlpha: 0.82,
  viewMode: 'list',          // 'list' | 'grid'
  closeToTray: true,         // X hides to the tray so hotkeys keep working
  startWithWindows: false,
  startHidden: true,         // when started with Windows, stay in the tray
  trayHintShown: false,
  language: 'auto',          // 'auto' | 'en' | 'fr' | 'ar'
  showFxBar: true, confirmDelete: true,
  remoteEnabled: false, remoteToken: '', remotePort: 4848,   // phone remote
  freesoundKey: '',          // free API key from freesound.org (sound search)
  showLinks: true, showSearch: true, showRecorder: true,
  previewOutputId: '',       // sound browser: where you hear previews (label), '' = Windows default
  sortBy: 'default',         // list order: default | name | name-desc | long | short | new | old | plays
  showWaveform: true, showSmart: true,
  window: { width: 1200, height: 760 }
};
let config = { ...DEFAULTS };
function readConfig() {
  try {
    const saved = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    const migrate = !saved.outputMode;
    if (migrate) { saved.micPassthrough = false; saved.mixOutputId = ''; saved.micInputId = ''; saved.monitorOutputId = ''; }
    config = { ...DEFAULTS, ...saved };
    if (migrate) writeConfig();
  } catch { config = { ...DEFAULTS }; }
}
function writeConfig() {
  try { fs.mkdirSync(path.dirname(configFile()), { recursive: true }); fs.writeFileSync(configFile(), JSON.stringify(config, null, 2)); } catch (e) { console.error(e); }
}

// ---------- library ----------
const libraryDir = () => config.libraryDir || path.join(app.getPath('documents'), 'BunPad');
function openLibrary() {
  lib = new Library(libraryDir());
  try { lib.load(); } catch (e) { console.error(e); lib.data = null; }
}
const splPath = () => config.splPath || defaultSplPath();

function soundpadInfo() {
  const p = splPath();
  if (!fs.existsSync(p)) return { path: p, found: false };
  try {
    const d = loadSpl(p);
    return { path: p, found: true, sounds: d.sounds.length, categories: d.categories.length, hotkeys: d.sounds.filter(s => s.accelerator).length };
  } catch (e) { return { path: p, found: true, error: String(e.message || e) }; }
}

// ---------- hotkeys ----------
let hotkeyStatus = { ok: 0, failed: [] };
function registerHotkeys() {
  globalShortcut.unregisterAll();
  const failed = [];
  let ok = 0;
  const reg = (acc, fn, label) => {
    if (!acc) return;
    try {
      if (globalShortcut.register(acc, fn)) ok++;
      else failed.push({ acc, label, reason: 'taken by another app (is Soundpad running?)' });
    } catch (e) { failed.push({ acc, label, reason: 'not supported' }); }
  };
  const send = (d) => win && win.webContents.send('hotkey', d);
  // the on/off hotkey always stays registered
  reg(config.toggleHotkey, () => {
    config.hotkeysEnabled = !config.hotkeysEnabled;
    writeConfig(); registerHotkeys();
    send({ type: 'toggled', enabled: config.hotkeysEnabled, state: payload() });
  }, 'Hotkeys on/off');
  if (!config.hotkeysEnabled) { hotkeyStatus = { ok, failed, off: true }; refreshTray(); return; }

  const seen = new Set();
  const list = lib?.data?.sounds || [];
  list.forEach((s, index) => {
    if (!s.accelerator || s.archived) return;
    if (seen.has(s.accelerator)) { failed.push({ acc: s.accelerator, label: s.title, reason: 'same hotkey used twice' }); return; }
    seen.add(s.accelerator);
    const id = s.id;
    reg(s.accelerator, () => win && win.webContents.send('hotkey', { type: 'play', id }), s.title);
  });
  reg(config.stopHotkey, () => send({ type: 'stop' }), 'Stop');
  reg(config.pauseHotkey, () => send({ type: 'pause' }), 'Pause');
  for (const [id, acc] of Object.entries(config.fxHotkeys || {})) {
    if (acc && !seen.has(acc)) { seen.add(acc); reg(acc, () => send({ type: 'fx', id }), 'Effect: ' + id); }
  }
  hotkeyStatus = { ok, failed, off: false };
  refreshTray();
}

const bgDir = () => path.join(app.getPath('userData'), 'backgrounds');
function bgUrl() {
  if (!config.bgImage) return '';
  const f = path.join(bgDir(), config.bgImage);
  if (!fs.existsSync(f)) return '';
  return pathToFileURL(f).href;
}

function payload() {
  return {
    bgUrl: bgUrl(),
    list: lib.toList(pathToFileURL),
    needsSetup: !lib.data,
    config, hotkeys: hotkeyStatus, version: app.getVersion()
  };
}
const changed = () => { registerHotkeys(); return payload(); };

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: config.window.width, height: config.window.height,
    show: !(startedHidden && config.startHidden),
    minWidth: 900, minHeight: 560,
    backgroundColor: '#16131d',
    title: 'BunPad',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  if (process.env.BUNPAD_SHOT) { try { require('./test/shot-hook')(app, win); } catch {} }
  win.loadFile(path.join(__dirname, 'src', 'index.html'));
  win.on('close', (e) => {
    if (!win.isMinimized() && win.isVisible()) { const [width, height] = win.getSize(); config.window = { width, height }; }
    writeConfig();
    if (config.closeToTray && !quitting && tray) {
      e.preventDefault();
      win.hide();
      if (!config.trayHintShown) {
        config.trayHintShown = true; writeConfig();
        try { tray.displayBalloon({ iconType: 'info', title: 'BunPad is still running', content: 'Your hotkeys still work. Click the bunny in the tray to open BunPad again.' }); } catch {}
      }
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  // don't navigate away when a file is dropped outside the drop zone
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

function showWindow() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
app.on('second-instance', showWindow);

// ---------- tray ----------
function trayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Open BunPad', click: showWindow },
    { type: 'separator' },
    { label: 'Hotkeys on', type: 'checkbox', checked: config.hotkeysEnabled !== false, click: (item) => {
      config.hotkeysEnabled = item.checked; writeConfig(); registerHotkeys();
      win && win.webContents.send('hotkey', { type: 'toggled', enabled: config.hotkeysEnabled, state: payload() });
    } },
    { label: 'Stop all sounds', click: () => win && win.webContents.send('hotkey', { type: 'stop' }) },
    { type: 'separator' },
    { label: 'Quit BunPad', click: () => { quitting = true; app.quit(); } }
  ]);
}
function createTray() {
  if (tray) return;
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 32, height: 32 });
    tray = new Tray(img);
    tray.setToolTip('BunPad');
    tray.setContextMenu(trayMenu());
    tray.on('click', showWindow);
  } catch (e) { console.error('tray failed', e); tray = null; }
}
const refreshTray = () => { if (tray) tray.setContextMenu(trayMenu()); };
function applyStartup() {
  try { app.setLoginItemSettings({ openAtLogin: !!config.startWithWindows, args: ['--hidden'] }); } catch {}
}
app.on('before-quit', () => { quitting = true; });

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(['media', 'speaker-selection', 'display-capture'].includes(perm)));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => ['media', 'speaker-selection', 'display-capture'].includes(perm));
  // recorder: "PC audio" = everything your PC is playing (Windows loopback)
  session.defaultSession.setDisplayMediaRequestHandler((req, cb) => {
    desktopCapturer.getSources({ types: ['screen'] }).then(src => cb({ video: src[0], audio: 'loopback' })).catch(() => cb({}));
  });
  readConfig();
  media.findFfmpeg(process.resourcesPath, app.isPackaged);
  openLibrary();
  registerHotkeys();
  createWindow();
  createTray();
  applyStartup();
  if (config.remoteEnabled) startRemote().catch(e => console.error('remote', e));
});

app.on('will-quit', () => { globalShortcut.unregisterAll(); links.stop(); remote.stop(); });
app.on('window-all-closed', () => { if (!tray || !config.closeToTray) app.quit(); });

// ---------- IPC ----------
const handle = (name, fn) => ipcMain.handle(name, async (e, ...args) => {
  try { return await fn(...args); }
  catch (err) { console.error(name, err); return { ...payload(), error: String(err.message || err) }; }
});

handle('get-state', () => payload());
handle('quit-app', () => { quitting = true; app.quit(); });
handle('app-info', () => ({ locale: app.getLocale(), version: app.getVersion() }));
handle('save-config', (patch) => {
  const hk = ['stopHotkey', 'pauseHotkey', 'toggleHotkey', 'fxHotkeys', 'hotkeysEnabled'].some(k => k in patch);
  config = { ...config, ...patch };
  writeConfig();
  if (hk) registerHotkeys();
  if ('startWithWindows' in patch) applyStartup();
  refreshTray();
  return payload();
});
handle('suspend-hotkeys', (on) => { if (on) globalShortcut.unregisterAll(); else registerHotkeys(); return hotkeyStatus; });
handle('show-in-folder', (p) => { if (p && fs.existsSync(p)) shell.showItemInFolder(p); });
handle('open-library', () => { fs.mkdirSync(lib.soundsDir, { recursive: true }); shell.openPath(lib.dir); });

// setup / import
handle('soundpad-info', () => soundpadInfo());
handle('pick-spl', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Pick a Soundpad sound list', defaultPath: path.dirname(splPath()),
    filters: [{ name: 'Soundpad list', extensions: ['spl'] }], properties: ['openFile'] });
  if (!r.canceled && r.filePaths[0]) { config.splPath = r.filePaths[0]; writeConfig(); }
  return soundpadInfo();
});
handle('import-soundpad', async ({ copy }) => {
  const spl = loadSpl(splPath());
  const report = await lib.importSoundpad(spl, {
    copy,
    onProgress: (done, total, title) => win && win.webContents.send('import-progress', { done, total, title })
  });
  return { ...changed(), report };
});
handle('start-fresh', () => { if (!lib.data) lib.create(); return changed(); });

// background image: copied into BunPad's own folder so it keeps working if you move the original
handle('pick-bg', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choose a background image', properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }] });
  if (r.canceled || !r.filePaths[0]) return payload();
  fs.mkdirSync(bgDir(), { recursive: true });
  const name = 'bg-' + Date.now() + path.extname(r.filePaths[0]).toLowerCase();
  fs.copyFileSync(r.filePaths[0], path.join(bgDir(), name));
  if (config.bgImage) { try { fs.unlinkSync(path.join(bgDir(), config.bgImage)); } catch {} }
  config.bgImage = name; writeConfig();
  return payload();
});
handle('clear-bg', () => {
  if (config.bgImage) { try { fs.unlinkSync(path.join(bgDir(), config.bgImage)); } catch {} }
  config.bgImage = ''; writeConfig();
  return payload();
});

// editing
// adding files: videos get their audio pulled out by ffmpeg
const addOpts = () => ({
  convert: (src, dir) => media.extractAudio(src, dir, (b, e) => lib.uniqueName(b, e)),
  onProgress: (done, total, name) => win && win.webContents.send('add-progress', { done, total, name })
});
handle('pick-files', async (catId) => {
  const r = await dialog.showOpenDialog(win, { title: 'Add sounds or videos', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio + video', extensions: ALL_EXT }, { name: 'All files', extensions: ['*'] }] });
  if (r.canceled) return { ...payload(), added: [] };
  const added = await lib.addFiles(r.filePaths, catId, addOpts());
  return { ...changed(), added, failed: lib.lastFailed };
});
handle('add-files', async (paths, catId) => {
  // folders dropped in: take the audio files inside (one level)
  const files = [];
  for (const p of paths) {
    try {
      if (fs.statSync(p).isDirectory()) fs.readdirSync(p).forEach(f => files.push(path.join(p, f)));
      else files.push(p);
    } catch {}
  }
  const added = await lib.addFiles(files, catId, addOpts());
  return { ...changed(), added, failed: lib.lastFailed };
});

// play counts (for Recent / Most played) are saved a few seconds later, so spamming doesn't hammer the disk
let playSaveTimer = null;
handle('mark-played', (id) => {
  lib.markPlayed(id);
  clearTimeout(playSaveTimer);
  playSaveTimer = setTimeout(() => { try { lib.save(); } catch {} }, 4000);
  return true;
});
app.on('before-quit', () => { if (playSaveTimer) { clearTimeout(playSaveTimer); try { lib.save(); } catch {} } });

// waveform peaks, cached next to the library
handle('peaks', async (id) => {
  const s = lib.sound(id); if (!s || s.link) return null;
  const file = lib.abs(s);
  if (!file || !fs.existsSync(file)) return null;
  const st = fs.statSync(file);
  const cacheDir = path.join(lib.dir, '.cache', 'peaks');
  const cf = path.join(cacheDir, id + '.json');
  try { const c = JSON.parse(fs.readFileSync(cf, 'utf8')); if (c.mtime === st.mtimeMs && c.size === st.size) return c.peaks; } catch {}
  try {
    const p = await media.peaks(file, 600);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(cf, JSON.stringify({ mtime: st.mtimeMs, size: st.size, peaks: p }));
    return p;
  } catch (e) { return null; }
});

// ---------- phone remote ----------
let remoteBoard = { sounds: [], categories: [], fx: [] };
async function startRemote() {
  if (!config.remoteToken) { config.remoteToken = remote.newToken(); writeConfig(); }
  return remote.start({
    port: config.remotePort, token: config.remoteToken,
    handlers: {
      board: () => remoteBoard,
      action: (action, body) => win && win.webContents.send('remote', { action, ...body })
    }
  });
}
ipcMain.on('remote-board', (e, b) => { remoteBoard = b; });
ipcMain.on('remote-status', (e, st) => remote.setStatus(st));
handle('remote-info', () => remote.info());
handle('remote-set', async (on) => {
  config.remoteEnabled = !!on; writeConfig();
  if (on) await startRemote(); else await remote.stop();
  return remote.info();
});
handle('remote-newlink', async () => {
  config.remoteToken = remote.newToken(); writeConfig();
  if (config.remoteEnabled) await startRemote();
  return remote.info();
});

// ---------- recorder: renderer sends the recording, ffmpeg trims + turns it into mp3 ----------
handle('save-recording', async ({ data, title, trimStart = 0, trimEnd = 0, catId }) => {
  const tmp = path.join(os.tmpdir(), 'bunpad-rec-' + Date.now() + '.webm');
  fs.writeFileSync(tmp, Buffer.from(data));
  try {
    fs.mkdirSync(lib.soundsDir, { recursive: true });
    const name = lib.uniqueName(title || 'Recording', '.mp3');
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', tmp];
    if (trimStart > 0) args.push('-ss', String(trimStart));
    if (trimEnd > 0) args.push('-to', String(trimEnd));
    args.push('-vn', '-ac', '2', '-ar', '48000', '-c:a', 'libmp3lame', '-b:a', '192k', path.join(lib.soundsDir, name));
    await media.run(args);
    const len = Math.max(0, (trimEnd || 0) - (trimStart || 0));
    const id = lib.addEntry({ file: name, title: title || 'Recording', tag: '🎙 recorded', durationSec: Math.round(len), duration: len ? `${Math.floor(len / 60)}:${String(Math.round(len % 60)).padStart(2, '0')}` : '' }, catId);
    return { ...changed(), added: [id] };
  } finally { try { fs.unlinkSync(tmp); } catch {} }
});

// ---------- YouTube links (live, no download) ----------
handle('link-lookup', (url) => links.lookup(url));
handle('link-add', async ({ url, catId }) => {
  const info = await links.lookup(url);
  if (!info.ok) return { ...payload(), linkError: info.reason };
  const id = lib.addLink({ url: info.url, title: info.title, author: info.author }, catId);
  return { ...changed(), added: [id] };
});
handle('link-play', async ({ id, volume, rate, start }) => {
  const s = lib.sound(id); if (!s || !s.link) return { error: 'not a link' };
  await links.play(s.link, {
    volume, rate, start,
    onProgress: (p) => win && win.webContents.send('link-progress', { id, ...p }),
    onEnd: () => win && win.webContents.send('link-progress', { id, ended: true }),
    onNeedsUser: () => win && win.webContents.send('link-progress', { id, needsUser: true })
  });
  return { ok: true };
});
handle('link-ctl', ({ op, value }) => {
  if (op === 'stop') links.stop(); else if (op === 'seek') links.seek(value); else if (op === 'pause') links.pause();
  else if (op === 'resume') links.resume(); else if (op === 'volume') links.setVolume(value); else if (op === 'rate') links.setRate(value);
  return true;
});

// ---------- online sound search (Freesound, free API key) ----------
handle('fs-search', async ({ query, page = 1 }) => {
  if (!config.freesoundKey) return { error: 'nokey' };
  const u = `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(query)}&page=${page}&page_size=30&fields=id,name,previews,duration,username,license,tags&token=${encodeURIComponent(config.freesoundKey)}`;
  const r = await net.fetch(u);
  if (r.status === 401) return { error: 'badkey' };
  if (!r.ok) return { error: 'HTTP ' + r.status };
  const j = await r.json();
  return {
    count: j.count, next: !!j.next,
    results: (j.results || []).map(x => ({ id: x.id, name: x.name, duration: x.duration, user: x.username, license: x.license, preview: x.previews && (x.previews['preview-hq-mp3'] || x.previews['preview-lq-mp3']) }))
  };
});
handle('fs-add', async ({ item, catId }) => {
  if (!item || !/^https:\/\/([a-z0-9-]+\.)*freesound\.org\//.test(item.preview || '')) return { ...payload(), error: 'bad preview url' };
  const r = await net.fetch(item.preview);
  if (!r.ok) return { ...payload(), error: 'download failed' };
  const buf = Buffer.from(await r.arrayBuffer());
  fs.mkdirSync(lib.soundsDir, { recursive: true });
  const title = String(item.name || 'Freesound').replace(/\.(wav|mp3|ogg|flac|aiff?)$/i, '');
  const name = lib.uniqueName(title, '.mp3');
  fs.writeFileSync(path.join(lib.soundsDir, name), buf);
  const d = Math.round(item.duration || 0);
  const lic = /by-nc/i.test(item.license || '') ? 'CC BY-NC' : /by\//i.test(item.license || '') ? 'CC BY' : /zero|publicdomain/i.test(item.license || '') ? 'CC0' : 'CC';
  const id = lib.addEntry({ file: name, title, artist: item.user || '', tag: `Freesound · ${lic}`, durationSec: d, duration: `${Math.floor(d / 60)}:${String(d % 60).padStart(2, '0')}` }, catId);
  return { ...changed(), added: [id] };
});

// ---------- sound browser: browse public sound sites, add what you like ----------
let sbWin = null, sbTarget = null;
let nameHint = { name: '', at: 0 };   // the title next to whatever you last clicked on the page

// where browser downloads go: a category id, '__new' (the "New" category, made if missing) or '__create:Name'
function resolveTarget(tgt) {
  if (!lib.data) lib.create();
  if (tgt && !String(tgt).startsWith('__') && lib.category(tgt)) return tgt;
  let name = 'New';
  if (tgt && String(tgt).startsWith('__create:')) name = String(tgt).slice(9).trim() || 'New';
  const ex = lib.data.categories.find(c => c.name.toLowerCase() === name.toLowerCase() && !c.archived);
  if (ex) return ex.id;
  const id = lib.createCategory({ name, color: '#9ee8d0' });
  win && win.webContents.send('state-push', payload());
  return id;
}
const sbCats = () => (lib.data ? lib.data.categories.filter(c => !c.archived).map(c => ({ id: c.id, name: c.name })) : []);
// "885759_7395592-lq" -> looks like a number id, not a name
const looksLikeId = (n) => { const x = String(n || '').replace(/[\s_\-.]/g, ''); return !x || (x.replace(/\D/g, '').length / x.length) > 0.5 || /^(lq|hq|preview|audio|sound|file|download)\d*$/i.test(x); };
const cleanName = (n) => String(n || '').replace(/[-_]+/g, ' ').replace(/\b(lq|hq|preview|mp3|wav)\b/gi, '').replace(/\s+/g, ' ').trim();
const AUDIO_URL = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|weba)(\?|#|$)/i;
const pendingNames = new Map();   // download url -> nice name

function setupBrowserSession() {
  const ses = session.fromPartition('persist:bunpad-browser');
  // sites may see speaker names (for headphone previews) but never get your mic or camera
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(['speaker-selection', 'fullscreen', 'clipboard-sanitized-write'].includes(perm)));
  ses.setPermissionCheckHandler((wc, perm) => ['speaker-selection', 'media'].includes(perm));
  // spot every sound file a page plays
  ses.webRequest.onResponseStarted({ urls: ['http://*/*', 'https://*/*'] }, (d) => {
    if (!sbWin || sbWin.isDestroyed()) return;
    if (/googlevideo\.com|doubleclick|googlesyndication|adservice/.test(d.url)) return;
    const ct = String((d.responseHeaders && (d.responseHeaders['content-type'] || d.responseHeaders['Content-Type']) || [''])[0] || '').toLowerCase();
    const isAudio = ct.startsWith('audio/') || (d.resourceType === 'media' && !ct.startsWith('video/')) || AUDIO_URL.test(d.url);
    if (!isAudio || d.statusCode >= 400) return;
    sbWin.webContents.send('sb-found', { url: d.url.replace(/#.*$/, ''), name: '' });
  });
  // the site's own Download buttons
  ses.on('will-download', (e, item) => {
    const fname = item.getFilename() || 'sound.mp3';
    const ext = path.extname(fname).slice(1).toLowerCase();
    const url = item.getURL();
    const base = path.basename(fname, path.extname(fname));
    const recentHint = Date.now() - nameHint.at < 20000 ? nameHint.name : '';
    const nice = pendingNames.get(url) || (looksLikeId(base) && recentHint ? recentHint : cleanName(base) || recentHint || 'Sound');
    if (!ALL_EXT.includes(ext)) {
      item.cancel();
      if (ext === 'zip') sbWin && sbWin.webContents.send('sb-added', { ok: false, name: fname, error: 'That’s a zip file. Download single sounds instead.' });
      else sbWin && sbWin.webContents.send('sb-added', { ok: false, name: fname, error: 'Not an audio file' });
      return;
    }
    const dir = path.join(os.tmpdir(), 'bunpad-dl'); fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, Date.now() + '-' + fname.replace(/[<>:"/\\|?*]/g, '_'));
    item.setSavePath(tmp);
    item.once('done', async (ev, state) => {
      pendingNames.delete(url);
      if (state !== 'completed') { sbWin && !sbWin.isDestroyed() && sbWin.webContents.send('sb-added', { ok: false, name: nice, error: 'Download ' + state }); return; }
      try {
        sbTarget = resolveTarget(sbTarget);
        const added = await lib.addFiles([tmp], sbTarget, addOpts());
        if (added.length && nice) lib.updateSound(added[0], { title: nice });
        if (added.length) lib.updateSound(added[0], { tag: '🌐 ' + (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return 'web'; } })() });
        registerHotkeys();
        win && win.webContents.send('state-push', payload());
        const cat = lib.category(sbTarget);
        sbWin && !sbWin.isDestroyed() && sbWin.webContents.send('sb-added', { ok: !!added.length, name: nice, url, cat: cat ? cat.name : '', categories: sbCats(), targetId: sbTarget, error: added.length ? '' : 'Couldn’t read that file' });
      } finally { try { fs.unlinkSync(tmp); } catch {} }
    });
  });
  return ses;
}

handle('open-browser', ({ catId, catName, query } = {}) => {
  sbTarget = catId || null;   // null = ask / use "New" when adding
  if (sbWin && !sbWin.isDestroyed()) { sbWin.webContents.send('sb-target', { catName, query }); sbWin.show(); sbWin.focus(); return true; }
  setupBrowserSession();
  sbWin = new BrowserWindow({
    width: 1240, height: 820, minWidth: 820, minHeight: 520, title: 'BunPad · Sound browser',
    backgroundColor: '#16131d', autoHideMenuBar: true, icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload-browser.js'), contextIsolation: true, nodeIntegration: false, webviewTag: true }
  });
  sbWin._targetName = catName || ''; sbWin._query = query || '';
  sbWin.loadFile(path.join(__dirname, 'src', 'browser.html'));
  sbWin.on('closed', () => { sbWin = null; });
  return true;
});
handle('sb-init', () => ({ config, locale: app.getLocale(), previewLabel: config.previewOutputId || (config.outputMode === 'mix' ? config.monitorOutputId : ''), targetId: sbTarget, categories: sbCats(), query: sbWin ? sbWin._query : '' }));
handle('sb-set-target', (tgt) => { sbTarget = resolveTarget(tgt); return { targetId: sbTarget, categories: sbCats() }; });
handle('sb-hint', (name) => { if (name) nameHint = { name: String(name).slice(0, 90), at: Date.now() }; return true; });
handle('sb-set-preview', (label) => { config.previewOutputId = label || ''; writeConfig(); return true; });
handle('sb-add', ({ url, name, referer, target }) => {
  if (!sbWin || !/^https?:\/\//i.test(url || '')) return { error: 'bad url' };
  sbTarget = resolveTarget(target !== undefined ? target : sbTarget);
  pendingNames.set(url, name || '');
  const opts = {}; if (referer) opts.headers = { Referer: referer };
  try { sbWin.webContents.session && session.fromPartition('persist:bunpad-browser').downloadURL(url, opts); } catch (e) { return { error: String(e.message || e) }; }
  return { ok: true };
});
handle('sb-add-link', async (url) => {
  const info = await links.lookup(url);
  if (!info.ok) return { error: 'Not a YouTube video' };
  sbTarget = resolveTarget(sbTarget);
  lib.addLink({ url: info.url, title: info.title, author: info.author }, sbTarget);
  win && win.webContents.send('state-push', changed());
  return { ok: true };
});

// webview popups (download pages etc.) open in the same view instead of new windows
app.on('web-contents-created', (e, wc) => {
  if (wc.getType() === 'webview') {
    wc.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) wc.loadURL(url); return { action: 'deny' }; });
  }
});

// .bunpad boards
handle('export-board', async ({ catIds = null, name } = {}) => {
  const def = (name || 'My BunPad board').replace(/[<>:"/\\|?*]/g, '_') + '.bunpad';
  const r = await dialog.showSaveDialog(win, { title: 'Export board', defaultPath: path.join(app.getPath('desktop'), def), filters: [{ name: 'BunPad board', extensions: ['bunpad'] }] });
  if (r.canceled || !r.filePath) return { canceled: true };
  const res = await boards.exportBoard(lib, r.filePath, { catIds, name: name || 'My board' });
  shell.showItemInFolder(r.filePath);
  return { ...res, file: r.filePath };
});
handle('import-board', async (file) => {
  if (!file) {
    const r = await dialog.showOpenDialog(win, { title: 'Import a board', properties: ['openFile'], filters: [{ name: 'BunPad board', extensions: ['bunpad'] }] });
    if (r.canceled || !r.filePaths[0]) return { ...payload(), canceled: true };
    file = r.filePaths[0];
  }
  const report = await boards.importBoard(lib, file, { onProgress: (done, total, name) => win && win.webContents.send('add-progress', { done, total, name }) });
  return { ...changed(), report };
});
handle('update-sound', (id, patch) => { lib.updateSound(id, patch); return changed(); });
handle('delete-sounds', (ids) => { lib.deleteSounds(ids); return changed(); });
handle('set-sound-categories', (id, catIds) => { lib.setSoundCategories(id, catIds); return payload(); });
handle('create-category', (data) => { const id = lib.createCategory(data); return { ...payload(), id }; });
handle('update-category', (id, patch) => { lib.updateCategory(id, patch); return payload(); });
handle('delete-category', (id) => { lib.deleteCategory(id); return payload(); });
handle('move-category', (id, dir) => { lib.moveCategory(id, dir); return payload(); });
