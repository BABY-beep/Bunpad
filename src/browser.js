/* BunPad sound browser: browse public sound sites, preview, add to your board */
'use strict';
const $ = (id) => document.getElementById(id);
const api = window.bunbrowser;
const view = $('view');

// public sites with free sounds. search: {q} gets replaced with what you type
const SITES = [
  { id: 'myinstants', name: 'MyInstants', icon: '🔘', note: 'meme buttons', home: 'https://www.myinstants.com/en/index/us/', search: 'https://www.myinstants.com/en/search/?name={q}', host: 'myinstants.com' },
  { id: '101sb', name: '101 Soundboards', icon: '🎛️', note: 'memes, games, TV', home: 'https://www.101soundboards.com/', search: 'https://www.101soundboards.com/search/{q}', host: '101soundboards.com' },
  { id: 'voicy', name: 'Voicy', icon: '🗣️', note: 'meme clips', home: 'https://www.voicy.network/', search: 'https://www.voicy.network/search/{q}-sound-effects', host: 'voicy.network' },
  { id: 'tuna', name: 'Tuna', icon: '🐟', note: 'Voicemod sounds', home: 'https://tuna.voicemod.net/', search: 'https://tuna.voicemod.net/search?search={q}', host: 'tuna.voicemod.net' },
  { id: 'freesound', name: 'Freesound', icon: '🌊', note: 'free login to download', home: 'https://freesound.org/', search: 'https://freesound.org/search/?q={q}', host: 'freesound.org' },
  { id: 'pixabay', name: 'Pixabay SFX', icon: '🎵', note: 'free', home: 'https://pixabay.com/sound-effects/', search: 'https://pixabay.com/sound-effects/search/{q}/', host: 'pixabay.com/sound-effects' },
  { id: 'pixmusic', name: 'Pixabay Music', icon: '🎶', note: 'free music', home: 'https://pixabay.com/music/', search: 'https://pixabay.com/music/search/{q}/', host: 'pixabay.com/music' },
  { id: 'mixkit', name: 'Mixkit', icon: '🎚️', note: 'free SFX', home: 'https://mixkit.co/free-sound-effects/', search: 'https://mixkit.co/free-sound-effects/{q}/', host: 'mixkit.co' },
  { id: 'soundbible', name: 'SoundBible', icon: '📗', note: 'free SFX', home: 'https://soundbible.com/', search: 'https://soundbible.com/search.php?q={q}', host: 'soundbible.com' },
  { id: 'orange', name: 'Orange Free Sounds', icon: '🍊', note: 'free', home: 'https://orangefreesounds.com/', search: 'https://orangefreesounds.com/?s={q}', host: 'orangefreesounds.com' },
  { id: 'zapsplat', name: 'ZapSplat', icon: '⚡', note: 'free login to download', home: 'https://www.zapsplat.com/', search: 'https://www.zapsplat.com/?s={q}', host: 'zapsplat.com' },
  { id: 'bbc', name: 'BBC Sound Effects', icon: '📻', note: 'personal use', home: 'https://sound-effects.bbcrewind.co.uk/', search: 'https://sound-effects.bbcrewind.co.uk/search?q={q}', host: 'bbcrewind.co.uk' },
  { id: 'archive', name: 'Internet Archive', icon: '🏛️', note: 'old & public domain', home: 'https://archive.org/details/audio', search: 'https://archive.org/search?query={q}&and%5B%5D=mediatype%3A%22audio%22', host: 'archive.org' },
  { id: 'youtube', name: 'YouTube', icon: '▶️', note: 'adds as live link', home: 'https://www.youtube.com/', search: 'https://www.youtube.com/results?search_query={q}', host: 'youtube.com' }
];

let cfg = {}, current = SITES[0], found = new Map(), previewEl = null, previewLabel = '';
let categories = [], targetId = null;
const newFirst = (list) => [...list].sort((a, b) => (b.name.toLowerCase() === 'new') - (a.name.toLowerCase() === 'new'));
const nameHints = new Map();          // sound url -> title from the page
let lastHint = { name: '', at: 0 };   // title next to what you last clicked
const looksLikeId = (n) => { const x = String(n || '').replace(/[\s_\-.]/g, ''); return !x || (x.replace(/\D/g, '').length / x.length) > 0.5 || /^(lq|hq|preview|audio|sound|file|download)\d*$/i.test(x); };
const urlKey = (u) => String(u).split(/[?#]/)[0];
// the webview throws if asked for its URL before it has loaded: this was the white-screen bug
const curUrl = () => { try { return view.getURL() || ''; } catch { return ''; } };
const isYouTubeVideo = (u) => /youtube\.com\/(watch|shorts\/)|youtu\.be\//.test(u);

function toast(msg) { const tEl = $('toast'); tEl.textContent = msg; tEl.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => tEl.classList.add('hidden'), 3500); }

function renderSites() {
  const box = $('sites'); box.replaceChildren();
  for (const s of SITES) {
    const b = document.createElement('button');
    b.className = 'sb-site' + (s === current ? ' on' : '');
    b.innerHTML = '<span class="ic"></span><b></b><small></small>';
    b.children[0].textContent = s.icon; b.children[1].textContent = s.name; b.children[2].textContent = t(s.note);
    b.onclick = () => { current = s; renderSites(); const q = $('url').value.trim(); go(q && !looksLikeUrl(q) ? s.search.replace('{q}', encodeURIComponent(q)) : s.home); };
    box.appendChild(b);
  }
}

const looksLikeUrl = (v) => /^https?:\/\//i.test(v) || (!/\s/.test(v) && /^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?(\/|$)/.test(v));
const go = (u) => { const p = view.loadURL(u); if (p && p.catch) p.catch(() => {}); };
$('urlForm').onsubmit = (e) => {
  e.preventDefault();
  const v = $('url').value.trim(); if (!v) return;
  if (looksLikeUrl(v)) go(/^https?:/i.test(v) ? v : (/^(localhost|\d+\.\d+\.\d+\.\d+)/.test(v) ? 'http://' : 'https://') + v);
  else go(current.search.replace('{q}', encodeURIComponent(v)));
};
$('back').onclick = () => { try { view.canGoBack() && view.goBack(); } catch {} };
$('fwd').onclick = () => { try { view.canGoForward() && view.goForward(); } catch {} };
$('reload').onclick = () => { try { view.reload(); } catch { view.src = current.home; } };

function onNav(url) {
  if (document.activeElement !== $('url')) $('url').value = url;
  const s = SITES.find(x => url.includes(x.host));
  if (s && s !== current) { current = s; renderSites(); }
  found.clear(); renderFound();
  $('pageBtn').classList.toggle('yt', isYouTubeVideo(url));
  updatePageBtn();
}
view.addEventListener('did-navigate', (e) => onNav(e.url));
view.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame) onNav(e.url); });
view.addEventListener('dom-ready', () => applyPreviewSink());
view.addEventListener('console-message', (e) => {
  const m = e.message || '';
  if (m.startsWith('__BPHINT__')) { const n = m.slice(10).trim(); if (n) { lastHint = { name: n, at: Date.now() }; api.hint(n); } }
  else if (m.startsWith('__BPPLAY__')) {
    try {
      const d = JSON.parse(m.slice(10));
      if (!d.src || !d.name) return;
      nameHints.set(d.src, d.name); nameHints.set(urlKey(d.src), d.name);
      for (const [u, f] of found) if (!f.added && (u === d.src || urlKey(u) === urlKey(d.src))) { f.name = d.name; renderFound(); }
    } catch {}
  }
});
let loadFailed = false;
view.addEventListener('did-start-loading', () => { loadFailed = false; $('status').textContent = '⏳ ' + t('Loading…'); });
view.addEventListener('did-stop-loading', () => { if (!loadFailed) $('status').textContent = t('Click a site’s Download button, or play a sound and add it from “sounds on this page”.'); });
view.addEventListener('did-fail-load', (e) => {
  if (!e.isMainFrame || e.errorCode === -3) return;   // -3 = cancelled (normal when you click fast)
  loadFailed = true;
  $('status').textContent = '⚠ ' + t('Couldn’t open this site') + ` (${e.errorDescription || e.errorCode}). ` + t('Check your internet, or try another site.');
});
view.addEventListener('page-title-updated', (e) => { document.title = 'BunPad · ' + e.title; });

// ---------- sounds this page played ----------
// best name for a sound: the page's title for it > what you just clicked > the file name > the page title
function bestName(url) {
  const h = nameHints.get(url) || nameHints.get(urlKey(url));
  if (h) return h;
  if (Date.now() - lastHint.at < 8000 && lastHint.name) return lastHint.name;
  const f = nameFrom(url);
  if (!looksLikeId(f)) return f;
  return pageTitle() || f;
}
const pageTitle = () => (document.title.replace(/^BunPad · /, '').split(/ [-|–•·] /)[0] || '').trim();
function nameFrom(url) {
  try { const p = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'sound'); return p.replace(/\.(mp3|wav|ogg|m4a|aac|flac|opus|webm|mp4)$/i, '').replace(/[-_]+/g, ' ').trim() || 'sound'; } catch { return 'sound'; }
}
function updatePageBtn() {
  const yt = isYouTubeVideo(curUrl());
  $('pageBtn').innerHTML = yt ? '🔗 ' + t('Add this video as a live link') : '♪ ' + t('{n} sounds on this page', { n: found.size });
  $('pageBtn').classList.toggle('has', yt || found.size > 0);
}
function renderFound() {
  const box = $('found'); box.replaceChildren();
  for (const [url, f] of found) {
    const row = document.createElement('div'); row.className = 'sb-item';
    row.innerHTML = '<button class="icon">▶</button><span class="nm"></span><button class="add primary"></button>';
    row.querySelector('.nm').textContent = f.name; row.querySelector('.nm').title = url;
    const add = row.querySelector('.add'); add.textContent = f.added ? '✓' : '+ ' + t('Add'); add.disabled = !!f.added;
    row.querySelector('.icon').onclick = () => preview(url, row);
    add.onclick = (e) => { e.stopPropagation(); pickCategory(add, async (target) => {
      add.disabled = true; add.textContent = '…';
      const r = await api.add({ url, name: f.name, referer: curUrl(), target });
      if (r && r.error) { add.disabled = false; add.textContent = '+ ' + t('Add'); toast(r.error); }
    }); };
    box.appendChild(row);
  }
  $('drawerHint').classList.toggle('hidden', found.size > 0);
  updatePageBtn();
}
async function preview(url, row) {
  if (previewEl) { previewEl.pause(); document.querySelectorAll('.sb-item.on').forEach(x => x.classList.remove('on')); if (previewEl._url === url) { previewEl = null; return; } }
  previewEl = new Audio(url); previewEl._url = url; row.classList.add('on');
  const id = await deviceIdFor(previewLabel); if (id) { try { await previewEl.setSinkId(id); } catch {} }
  previewEl.play().catch(() => toast(t('Can’t preview this one, but you can still add it.')));
  previewEl.onended = () => row.classList.remove('on');
}
$('pageBtn').onclick = async () => {
  if (isYouTubeVideo(curUrl())) { const r = await api.addLink(curUrl()); toast(r && r.error ? r.error : '🔗 ' + t('Added')); return; }
  $('drawer').classList.toggle('hidden');
};
$('drawerClose').onclick = () => $('drawer').classList.add('hidden');

api.onFound((f) => {
  if (found.has(f.url)) return;
  found.set(f.url, { name: f.name || bestName(f.url) });
  renderFound();
  if (found.size === 1) $('drawer').classList.remove('hidden');
});
api.onTarget((d) => { if (d.query) { $('url').value = d.query; go(current.search.replace('{q}', encodeURIComponent(d.query))); } });
api.onAdded((r) => {
  if (r.categories) { categories = r.categories; targetId = r.targetId; renderTarget(); }
  if (r.ok) {
    toast('✨ ' + (r.cat ? t('Added “{name}” to {cat}', { name: r.name, cat: r.cat }) : t('Added “{name}” to your board', { name: r.name })));
    if (found.has(r.url)) { found.get(r.url).added = true; renderFound(); }
  } else toast((r.name ? r.name + ': ' : '') + (r.error || t('Couldn’t add that file')));
});

// ---------- previews on your headphones (not your mic) ----------
async function deviceIdFor(label) {
  if (!label) return '';
  const ds = await navigator.mediaDevices.enumerateDevices();
  const d = ds.find(x => x.kind === 'audiooutput' && x.label === label);
  return d ? d.deviceId : '';
}
// Runs INSIDE the web page (sent as source text): routes page audio to the preview device and
// reports a readable name for sounds. Kept as a real function so nothing gets mangled.
function bpInject(label) {
  (async () => {
    let id = '';
    try { if (label) { const ds = await navigator.mediaDevices.enumerateDevices(); const d = ds.find(x => x.kind === 'audiooutput' && x.label === label); id = d ? d.deviceId : ''; } } catch {}
    window.__bpSink = id;
    const apply = (el) => { try { if (el && el.setSinkId && (el.sinkId || '') !== window.__bpSink) el.setSinkId(window.__bpSink).catch(() => {}); } catch {} };
    document.querySelectorAll('audio, video').forEach(apply);
    if (window.__bpHooked) return;
    window.__bpHooked = true;
    const BAD = /^(play|pause|stop|download|share|copy|favou?rite|like|embed|report|more|info|details|add|sound|audio|mp3|wav|[▶►⏵⏸+♪•·]|\d+(:\d+)*|\d[\d.,]*\s*(k|m)?\s*(views|plays|downloads|likes)?)$/i;
    const clean = (x) => String(x || '').replace(/\s+/g, ' ').trim();
    const ok = (x) => x && x.length > 1 && x.length < 90 && !BAD.test(x);
    const own = (e) => clean(e.getAttribute && (e.getAttribute('title') || e.getAttribute('aria-label') || e.getAttribute('data-title') || e.getAttribute('data-name') || e.getAttribute('alt')));
    const near = (el) => {
      let e = el && el.nodeType === 1 ? el : el && el.parentElement;
      for (let d = 0; e && e !== document.body && d < 7; d++, e = e.parentElement) {
        const a = own(e).replace(/^(play|download)\s+/i, '').replace(/\s+(sound|button)$/i, '');
        if (ok(a)) return a;
        for (const c of e.querySelectorAll('h1,h2,h3,h4,h5,[class*="title" i],[class*="name" i],a[href]')) {
          const x = clean((c.innerText || '').split('\n')[0]);
          if (ok(x)) return x;
        }
      }
      return '';
    };
    window.__bpLast = '';
    document.addEventListener('pointerdown', (e) => { const n = near(e.target); if (n) { window.__bpLast = n; console.log('__BPHINT__' + n); } }, true);
    const tell = (el) => { try { const src = el.currentSrc || el.src; if (src && !src.startsWith('blob:')) console.log('__BPPLAY__' + JSON.stringify({ src, name: (el.isConnected && near(el)) || window.__bpLast })); } catch {} };
    document.addEventListener('play', (e) => { apply(e.target); tell(e.target); }, true);
    const A = window.Audio;
    window.Audio = function (...a) { const x = new A(...a); x.addEventListener('play', () => { apply(x); tell(x); }); apply(x); return x; };
    window.Audio.prototype = A.prototype;
    for (const C of ['AudioContext', 'webkitAudioContext']) {
      const O = window[C]; if (!O) continue;
      window[C] = function (...a) { const c = new O(...a); if (window.__bpSink && c.setSinkId) c.setSinkId(window.__bpSink).catch(() => {}); return c; };
      window[C].prototype = O.prototype;
    }
  })();
}
function applyPreviewSink() {
  view.executeJavaScript(`(${bpInject.toString()})(${JSON.stringify(previewLabel || '')})`).catch((e) => console.warn('inject failed', e));
}
// ---------- where sounds go ----------
const NEW_LABEL = () => '✨ ' + t('New') + ' ' + t('(default)');
function renderTarget() {
  const sel = $('target'); sel.replaceChildren();
  const hasNew = categories.some(c => c.name.toLowerCase() === 'new');
  if (!hasNew) sel.add(new Option(NEW_LABEL(), '__new'));
  newFirst(categories).forEach(c => sel.add(new Option((c.name.toLowerCase() === 'new' ? '✨ ' : '') + c.name, c.id)));
  sel.add(new Option('＋ ' + t('New category…'), '__ask'));
  sel.value = targetId && categories.some(c => c.id === targetId) ? targetId : (hasNew ? categories.find(c => c.name.toLowerCase() === 'new').id : '__new');
}
async function setTarget(tgt) {
  const r = await api.setTarget(tgt);
  categories = r.categories; targetId = r.targetId; renderTarget();
  return targetId;
}
$('target').onchange = async (e) => {
  if (e.target.value === '__ask') { renderTarget(); pickCategory($('target'), () => {}); setTimeout(() => $('pick').querySelector('input')?.focus(), 50); return; }
  await setTarget(e.target.value);
};
// little menu next to "+ Add": pick a category (or make one). Nothing picked = "New"
function pickCategory(anchor, done) {
  const box = $('pick'); box.replaceChildren();
  const title = document.createElement('div'); title.className = 'pick-title'; title.textContent = t('Add to which category?'); box.appendChild(title);
  const opt = (label, tgt, cur) => { const b = document.createElement('button'); b.textContent = label; if (cur) b.classList.add('cur'); b.onclick = async () => { close(); const id = await setTarget(tgt); done(id); }; box.appendChild(b); };
  const close = () => { box.classList.add('hidden'); document.removeEventListener('mousedown', outside, true); };
  const outside = (e) => { if (!box.contains(e.target)) close(); };
  const hasNew = categories.some(c => c.name.toLowerCase() === 'new');
  if (!hasNew) opt(NEW_LABEL(), '__new', !targetId);
  newFirst(categories).forEach(c => opt((c.name.toLowerCase() === 'new' ? '✨ ' : '📁 ') + c.name, c.id, c.id === targetId));
  box.appendChild(Object.assign(document.createElement('div'), { className: 'sep' }));
  const inp = document.createElement('input'); inp.placeholder = '＋ ' + t('New category…');
  inp.onkeydown = async (e) => { if (e.key === 'Enter' && inp.value.trim()) { close(); done(await setTarget('__create:' + inp.value.trim())); } if (e.key === 'Escape') close(); };
  box.appendChild(inp);
  box.classList.remove('hidden');
  const r = anchor.getBoundingClientRect();
  box.style.left = Math.max(8, Math.min(r.right - box.offsetWidth, innerWidth - box.offsetWidth - 8)) + 'px';
  box.style.top = Math.min(r.bottom + 6, innerHeight - box.offsetHeight - 8) + 'px';
  setTimeout(() => document.addEventListener('mousedown', outside, true));
}

$('previewOut').onchange = async (e) => { previewLabel = e.target.value; await api.setPreview(previewLabel); applyPreviewSink(); };

async function fillPreview() {
  $('previewOut').replaceChildren(new Option(t('Windows default'), ''));
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(x => x.stop()); } catch {}
  const outs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput' && d.deviceId !== 'default' && d.deviceId !== 'communications' && d.label);
  const sel = $('previewOut'); sel.replaceChildren(new Option(t('Windows default'), ''));
  outs.forEach(d => sel.add(new Option(d.label, d.label)));
  sel.value = previewLabel;
}

(async () => {
  const init = await api.init();
  cfg = init.config;
  LANG = pickLanguage(cfg.language, init.locale);
  document.documentElement.lang = LANG; document.documentElement.dir = LANG === 'ar' ? 'rtl' : 'ltr';
  applyTheme(cfg, '');
  previewLabel = init.previewLabel || '';
  categories = init.categories || []; targetId = init.targetId || null; renderTarget();
  $('status').textContent = t('Click a site’s Download button, or play a sound and add it from “sounds on this page”.');
  $('url').placeholder = t('Search sounds or type a website…');
  if (init.query) { $('url').value = init.query; view.src = current.search.replace('{q}', encodeURIComponent(init.query)); } else view.src = current.home;
  try { translateDom(); renderSites(); renderFound(); } catch (e) { console.error(e); }
  fillPreview().catch(() => {});
  if (false) { $('url').value = init.query; view.src = current.search.replace('{q}', encodeURIComponent(init.query)); } else view.src = current.home;
})();
