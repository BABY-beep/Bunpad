// YouTube links: played live in a hidden YouTube window inside BunPad (no downloading).
// Because the audio comes out of BunPad itself, Sonar routes it like any other BunPad sound.
const { BrowserWindow, net } = require('electron');

let lw = null, timer = null, current = null, cb = {};

function youtubeId(url) {
  try {
    const u = new URL(url.trim());
    const host = u.hostname.replace(/^www\.|^m\.|^music\./, '');
    if (host === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null;
    if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      if (u.searchParams.get('v')) return u.searchParams.get('v');
      const m = u.pathname.match(/^\/(shorts|embed|live|v)\/([\w-]{6,})/);
      if (m) return m[2];
    }
  } catch {}
  return null;
}

function classify(url) {
  if (/spotify\.com|spotify:/i.test(url)) return { ok: false, reason: 'spotify' };
  const id = youtubeId(url);
  if (id) return { ok: true, kind: 'youtube', id, url: `https://www.youtube.com/watch?v=${id}` };
  return { ok: false, reason: 'unknown' };
}

async function lookup(url) {
  const c = classify(url);
  if (!c.ok) return c;
  try {
    const r = await net.fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(c.url)}`);
    if (r.ok) { const j = await r.json(); return { ...c, title: j.title, author: j.author_name }; }
  } catch {}
  return { ...c, title: 'YouTube ' + c.id, author: '' };
}

const PROBE = `(() => {
  const v = document.querySelector('video');
  if (!v) return null;
  const ad = !!document.querySelector('.ad-showing, .ad-interrupting');
  const skip = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern');
  if (skip) skip.click();
  return { t: v.currentTime, d: v.duration || 0, paused: v.paused, ended: v.ended, ad };
})()`;

async function play(url, { volume = 1, rate = 1, start = 0, onProgress, onEnd, onNeedsUser } = {}) {
  stop();
  const c = classify(url);
  if (!c.ok) throw new Error(c.reason === 'spotify' ? 'Spotify links can’t be played outside Spotify' : 'Not a YouTube link');
  cb = { onProgress, onEnd, onNeedsUser };
  current = { url: c.url, volume, rate, started: false, shown: false };
  lw = new BrowserWindow({
    show: false, width: 960, height: 600, title: 'BunPad · YouTube', autoHideMenuBar: true,
    webPreferences: { partition: 'persist:bunpad-links', autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false, contextIsolation: true, sandbox: true }
  });
  lw.webContents.setAudioMuted(false);
  lw.on('closed', () => { lw = null; });
  // the first time, YouTube may ask about cookies: show the window so the person can accept
  lw.webContents.on('did-navigate', (e, u) => {
    if (/consent\.|accounts\.google/.test(u) && lw && !current.shown) { current.shown = true; lw.show(); cb.onNeedsUser && cb.onNeedsUser(); }
    else if (/youtube\.com\/watch/.test(u) && lw && current.shown) { lw.hide(); current.shown = false; }
  });
  await lw.loadURL(c.url + (start ? `&t=${Math.floor(start)}s` : ''));
  timer = setInterval(tickLink, 400);
}

async function tickLink() {
  if (!lw || !current) return;
  try {
    const s = await lw.webContents.executeJavaScript(PROBE, true);
    if (!s) return;
    if (!current.started && !s.ad) {
      current.started = true;
      await lw.webContents.executeJavaScript(`(() => { const v = document.querySelector('video'); v.volume = ${Math.max(0, Math.min(1, current.volume))}; v.playbackRate = ${current.rate}; v.loop = false; v.play(); })()`, true);
    }
    cb.onProgress && cb.onProgress({ t: s.ad ? 0 : s.t, d: s.ad ? 0 : s.d, paused: s.paused, ad: s.ad });
    if (current.started && !s.ad && (s.ended || (s.d && s.t >= s.d - 0.25))) { const end = cb.onEnd; stop(); end && end(); }
  } catch {}
}

function js(code) { if (lw) lw.webContents.executeJavaScript(`(() => { const v = document.querySelector('video'); if (v) { ${code} } })()`, true).catch(() => {}); }
const seek = (t) => js(`v.currentTime = ${+t || 0};`);
const pause = () => js('v.pause();');
const resume = () => js('v.play();');
const setVolume = (x) => { if (current) current.volume = x; js(`v.volume = ${Math.max(0, Math.min(1, x))};`); };
const setRate = (r) => { if (current) current.rate = r; js(`v.playbackRate = ${Math.max(0.25, Math.min(2, r))};`); };

function stop() {
  clearInterval(timer); timer = null;
  if (lw) { try { lw.destroy(); } catch {} lw = null; }
  current = null;
}

module.exports = { classify, lookup, play, stop, seek, pause, resume, setVolume, setRate, youtubeId };
