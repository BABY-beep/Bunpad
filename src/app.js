/* BunPad renderer: UI + audio engine */
'use strict';

const $ = (id) => document.getElementById(id);
const api = window.bunpad;

let state = null;            // { list, config, hotkeys }
let cfg = {};
let sounds = [];
let categories = [];
let activeCatId = null;       // null = all sounds
let query = '';
let visible = [];            // sound indexes currently listed
let selected = -1;           // sound index
let devices = { inputs: [], outputs: [] };
const fxActive = new Set();     // effects that are switched on
let playSpeed = 1;              // YouTube-style speed (0.25x .. 2x)
const pitchRate = () => fxRate(fxActive) * playSpeed;
const fxFor = (sound) => sound && sound.fx && sound.fx.length ? new Set([...fxActive, ...sound.fx]) : fxActive;
const rateFor = (sound) => fxRate(fxFor(sound)) * playSpeed * (sound?.speed || 1);
const keepPitchFor = (sound) => cfg.keepPitch !== false && fxRate(fxFor(sound)) === 1;
// keep the voice's pitch when only the speed changes (like YouTube); effects like Chipmunk change pitch on purpose
const keepPitchNow = () => cfg.keepPitch !== false && fxRate(fxActive) === 1;
const autotuneCfg = () => ({ key: cfg.atKey ?? 0, scale: cfg.atScale || 'chromatic', strength: cfg.atStrength ?? 1, speed: cfg.atSpeed ?? 0.9 });

// ============================================================
// Audio engine
//   - each sound plays on two <audio> elements:
//       mix  -> "Send to" device (virtual cable)  -> heard by Discord/game
//       mon  -> "Hear it on" device (Sonar Media / headphones) -> heard by you
//   - mic passthrough: your mic -> WebAudio -> same "Send to" device
//     Windows mixes both streams in the cable, like Soundpad does.
// ============================================================
// Stand-in for an <audio> element that drives the hidden YouTube player in the main process
class LinkEl {
  constructor(sound, volume) {
    this.sound = sound; this._t = 0; this._d = sound.durationSec || 0; this._paused = false; this._rate = 1; this._vol = volume;
    this.listeners = { ended: [], error: [] };
  }
  get currentTime() { return this._t; }
  set currentTime(v) { this._t = v; api.linkCtl({ op: 'seek', value: v }); }
  get duration() { return this._d || NaN; }
  get paused() { return this._paused; }
  get playbackRate() { return this._rate; }
  set playbackRate(r) { this._rate = r; api.linkCtl({ op: 'rate', value: r }); }
  set defaultPlaybackRate(r) {} set preservesPitch(v) {} set src(v) {}
  addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  emit(ev) { (this.listeners[ev] || []).forEach(f => { try { f(); } catch {} }); }
  play() { this._paused = false; if (this.started) api.linkCtl({ op: 'resume' }); return Promise.resolve(); }
  pause() { this._paused = true; api.linkCtl({ op: 'pause' }); }
  removeAttribute() {} load() {}
}
let linkVoice = null;

const engine = {
  voices: [],                // { sound, mix, mon, previewOnly }
  chains: new Map(),         // output device id -> FxChain
  micCtx: null, micStream: null, micGain: null,
  paused: false,

  deviceId(kind, label) {
    if (!label) return '';
    const list = kind === 'in' ? devices.inputs : devices.outputs;
    const d = list.find(x => x.label === label);
    return d ? d.deviceId : null; // null = device missing
  },

  // one AudioContext per output device; the main effect chain + extra chains for sounds with their own effects
  ctxFor(sinkLabel) {
    const id = this.deviceId('out', sinkLabel) || '';
    let c = this.chains.get(id);
    if (!c) {
      let ctx;
      try { ctx = new AudioContext(id ? { latencyHint: 'interactive', sinkId: id } : { latencyHint: 'interactive' }); }
      catch { ctx = new AudioContext({ latencyHint: 'interactive' }); if (id && ctx.setSinkId) ctx.setSinkId(id).catch(() => {}); }
      c = new FxChain(ctx, autotuneCfg());
      c.apply(fxActive);
      c.variants = new Map();
      this.chains.set(id, c);
    }
    if (c.ctx.state === 'suspended') c.ctx.resume();
    return c;
  },

  chain(sinkLabel, extra = []) {
    const main = this.ctxFor(sinkLabel);
    if (!extra.length) return main;
    const key = [...extra].sort().join(',');
    let v = main.variants.get(key);
    if (!v) { v = { chain: new FxChain(main.ctx, autotuneCfg()), extra: new Set(extra) }; main.variants.set(key, v); }
    const u = new Set([...fxActive, ...v.extra]);
    if (!sameSet(v.chain.active, u)) v.chain.apply(u);
    return v.chain;
  },

  allChains() { const out = []; this.chains.forEach(c => { out.push({ chain: c, extra: null }); c.variants.forEach(v => out.push(v)); }); return out; },

  async makeEl(sinkLabel, volume, sound) {
    const el = new Audio();
    el.preload = 'auto';
    const c = this.chain(sinkLabel, sound?.fx || []);
    el._src = c.ctx.createMediaElementSource(el);
    el._gain = c.ctx.createGain();
    el._gain.gain.value = clamp01(volume) * (sound?.volume ?? 1);
    el._src.connect(el._gain).connect(c.input);
    return el;
  },

  resetChains() {
    this.stop();
    this.chains.forEach(c => c.close());
    this.chains.clear();
  },

  setFx() {
    this.chains.forEach(c => {
      c.apply(fxActive);
      c.variants.forEach(v => v.chain.apply(new Set([...fxActive, ...v.extra])));
    });
    this.voices.forEach(v => [v.mix, v.mon].forEach(el => { if (el) { el.preservesPitch = keepPitchFor(v.sound); el.playbackRate = rateFor(v.sound); } }));
    const at = autotuneCfg();
    this.allChains().forEach(x => x.chain.setAutotune(at));
  },

  // jump the playing sound to a point (0..1)
  seek(frac) {
    const v = this.lead(); if (!v) return;
    const a = v.mix || v.mon;
    const d = isFinite(a.duration) ? a.duration : v.sound.durationSec;
    if (!d) return;
    const t = Math.max(0, Math.min(d - 0.05, frac * d));
    [v.mix, v.mon].forEach(el => { if (el) el.currentTime = t; });
  },

  async play(sound, previewOnly = false, layer = false) {
    if (!sound) return;
    if (sound.link) return this.playLink(sound);
    if (!sound.exists) { toast(`File not found: ${sound.url}`); return; }
    if (layer) {
      // spam: keep the copies already playing, drop the oldest past the limit
      const same = this.voices.filter(v => v.sound.id === sound.id);
      const max = Math.max(1, cfg.spamMax || 12);
      same.slice(0, Math.max(0, same.length - max + 1)).forEach(v => this.drop(v));
    } else if (!cfg.overlap) this.stop(false);
    this.paused = false;

    const v = { sound, previewOnly, mix: null, mon: null };
    if (cfg.outputMode !== 'mix') {
      // single output: one clean stream, Sonar does the rest
      v.mix = await this.makeEl(cfg.outputId, cfg.volume, sound);
    } else {
      if (!previewOnly) v.mix = await this.makeEl(cfg.mixOutputId, cfg.soundVolume, sound);
      if (cfg.monitorEnabled || previewOnly) v.mon = await this.makeEl(cfg.monitorOutputId, cfg.monitorVolume, sound);
    }

    const els = [v.mix, v.mon].filter(Boolean);
    if (!els.length) { toast(t('No output enabled')); return; }
    // set the speed AFTER src: loading a file resets playbackRate, which made pitch effects skip new sounds
    const rate = rateFor(sound);
    els.forEach(el => { el.src = sound.fileUrl; el.defaultPlaybackRate = rate; el.playbackRate = rate; el.preservesPitch = keepPitchFor(sound); });
    els.forEach(el => el.addEventListener('loadedmetadata', () => {
      el.playbackRate = rateFor(sound); el.preservesPitch = keepPitchFor(sound);
      if (sound.trimStart > 0 && sound.trimStart < el.duration) el.currentTime = sound.trimStart;   // per-sound trim
    }, { once: true }));
    // make sure every output's effect chain matches the buttons right now
    this.chains.forEach(c => { if (!sameSet(c.active, fxActive)) c.apply(fxActive); });
    if (!previewOnly && !layer) {
      api.markPlayed(sound.id);
      const real = sounds.find(x => x.id === sound.id) || sound;
      real.plays = (real.plays || 0) + 1; real.lastPlayed = Date.now();
      clearTimeout(engine.smartT);
      engine.smartT = setTimeout(() => { ui.categories(); if (activeCatId === '_recent' || activeCatId === '_top') ui.rows(); }, 900);
    }
    else if (layer) { /* spam copies don't count as extra plays */ }
    const lead = els[0];
    lead.addEventListener('ended', () => this.drop(v));
    lead.addEventListener('error', () => { toast(`Can't play "${sound.title}" (unsupported file?)`); this.drop(v); });

    this.voices.push(v);
    try { await Promise.all(els.map(el => el.play())); }
    catch (e) { if (e.name !== 'AbortError') console.warn(e); }
    ui.nowPlaying();
  },

  // YouTube link: one at a time, played by the hidden player
  async playLink(sound) {
    if (linkVoice) this.drop(linkVoice);
    if (!cfg.overlap) this.stop(false);
    const vol = (cfg.outputMode === 'mix' ? cfg.soundVolume : cfg.volume) * (sound.volume ?? 1);
    const el = new LinkEl(sound, vol);
    const v = { sound, previewOnly: false, mix: el, mon: null, link: true };
    linkVoice = v;
    this.voices.push(v);
    ui.nowPlaying();
    api.markPlayed(sound.id);
    toast(t('Loading YouTube…'));
    const r = await api.linkPlay({ id: sound.id, volume: Math.min(1, vol), rate: playSpeed * (sound.speed || 1), start: sound.trimStart || 0 });
    if (r && r.error) { toast(r.error); this.drop(v); return; }
    el.started = true;
  },

  drop(v) {
    if (v.link) { api.linkCtl({ op: 'stop' }); if (linkVoice === v) linkVoice = null; }
    [v.mix, v.mon].forEach(el => { if (el) { el.pause(); try { el._gain.disconnect(); } catch {} el.removeAttribute('src'); el.load(); } });
    this.voices = this.voices.filter(x => x !== v);
    ui.nowPlaying();
  },

  stop(updateUi = true) {
    [...this.voices].forEach(v => this.drop(v));
    this.paused = false;
    if (updateUi) ui.nowPlaying();
  },

  togglePause() {
    if (!this.voices.length) return;
    this.paused = !this.paused;
    this.voices.forEach(v => [v.mix, v.mon].forEach(el => el && (this.paused ? el.pause() : el.play().catch(() => {}))));
    ui.nowPlaying();
  },

  setVolumes() {
    this.voices.forEach(v => {
      const set = (el, x) => { if (el && el._gain) el._gain.gain.value = clamp01(x) * (v.sound.volume ?? 1); else if (el instanceof LinkEl) api.linkCtl({ op: 'volume', value: Math.min(1, clamp01(x) * (v.sound.volume ?? 1)) }); };
      if (cfg.outputMode !== 'mix') { set(v.mix, cfg.volume); return; }
      set(v.mix, cfg.soundVolume);
      set(v.mon, cfg.monitorVolume);
    });
    if (this.micGain) this.micGain.gain.value = cfg.micVolume;
  },

  async startMic() {
    this.stopMic();
    if (cfg.outputMode !== 'mix' || !cfg.micPassthrough || !cfg.micInputId || !cfg.mixOutputId) return 'off';
    const inId = this.deviceId('in', cfg.micInputId);
    const outId = this.deviceId('out', cfg.mixOutputId);
    if (!inId || !outId) return 'missing';
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: { deviceId: { exact: inId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 }
      });
      let ctx;
      try { ctx = new AudioContext({ latencyHint: 'interactive', sinkId: outId }); }
      catch { ctx = new AudioContext({ latencyHint: 'interactive' }); if (ctx.setSinkId) await ctx.setSinkId(outId); }
      const src = ctx.createMediaStreamSource(this.micStream);
      this.micGain = ctx.createGain();
      this.micGain.gain.value = cfg.micVolume;
      src.connect(this.micGain).connect(ctx.destination);
      if (ctx.state === 'suspended') await ctx.resume();
      this.micCtx = ctx;
      return 'on';
    } catch (e) {
      console.error(e);
      toast('Could not open your mic: ' + (e.message || e.name));
      this.stopMic();
      return 'error';
    }
  },

  stopMic() {
    if (this.micStream) this.micStream.getTracks().forEach(t => t.stop());
    if (this.micCtx) this.micCtx.close().catch(() => {});
    this.micStream = this.micCtx = this.micGain = null;
  },

  // the voice shown in the top bar
  lead() { return this.voices[this.voices.length - 1] || null; }
};

// ============================================================
// Devices
// ============================================================
async function loadDevices() {
  // ask for mic permission once so device names are visible
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); } catch {}
  const all = await navigator.mediaDevices.enumerateDevices();
  const clean = (d) => d.deviceId !== 'default' && d.deviceId !== 'communications' && d.label;
  devices.inputs = all.filter(d => d.kind === 'audioinput' && clean(d));
  devices.outputs = all.filter(d => d.kind === 'audiooutput' && clean(d));
}

// first run: pick sensible defaults for Sonar + VB-Cable
function autoPickDevices() {
  const patch = {};
  const find = (list, ...needles) => {
    for (const n of needles) { const d = list.find(x => x.label.toLowerCase().includes(n)); if (d) return d.label; }
    return '';
  };
  if (!cfg.micInputId) patch.micInputId = find(devices.inputs, 'sonar - microphone', 'sonar microphone', 'microphone');
  if (!cfg.mixOutputId) patch.mixOutputId = find(devices.outputs.filter(d => !/sonar/i.test(d.label)), 'cable input', 'voicemeeter input');
  if (!cfg.monitorOutputId) patch.monitorOutputId = find(devices.outputs, 'sonar - media', 'sonar - aux');
  for (const k of Object.keys(patch)) if (!patch[k]) delete patch[k];
  return patch;
}


// ============================================================
// UI
// ============================================================
const curCat = () => categories.find(c => c.id === activeCatId) || null;
// colour for a sound: its first category's colour
function soundColor(s) {
  const c = categories.find(c => c.ids.includes(s.index) && !c.archived);
  return c ? catColor(c) : PASTELS[(s.title.charCodeAt(0) || 0) % PASTELS.length];
}
const catColor = (c) => pastel(c.color, categories.indexOf(c));
const idxOf = (id) => sounds.findIndex(s => s.id === id);

const SMART = [
  { id: null,       name: 'All sounds',  icon: '✦', color: '#ffb3d9' },
  { id: '_fav',     name: 'Favourites',  icon: '⭐', color: '#ffd59e' },
  { id: '_recent',  name: 'Recent',      icon: '🕘', color: '#a8d4ff' },
  { id: '_top',     name: 'Most played', icon: '🔥', color: '#ff9eb5' }
];
const isSmart = (id) => typeof id === 'string' && id.startsWith('_') || id === null;

// which sounds (indexes) the current view shows
function viewIndexes() {
  const live = (i) => sounds[i] && !sounds[i].archived;
  switch (activeCatId) {
    case null: return sounds.filter(s => !s.archived).map(s => s.index);
    case '_fav': return sounds.filter(s => s.fav && !s.archived).map(s => s.index);
    case '_recent': return sounds.filter(s => s.lastPlayed && !s.archived).sort((a, b) => b.lastPlayed - a.lastPlayed).slice(0, 40).map(s => s.index);
    case '_top': return sounds.filter(s => s.plays && !s.archived).sort((a, b) => b.plays - a.plays).slice(0, 40).map(s => s.index);
    case '_archived': return sounds.filter(s => s.archived).map(s => s.index);
    default: { const c = curCat(); return c ? (c.archived ? c.ids.slice() : c.ids.filter(live)) : []; }
  }
}

const ui = {
  categories() {
    const nav = $('cats');
    nav.innerHTML = '';
    const make = (cat, id, name, count, letter, color, extraClass = '') => {
      const b = document.createElement('button');
      b.className = 'cat ' + extraClass + (id === activeCatId ? ' active' : '');
      b.style.setProperty('--cat', color);
      b.dataset.cat = cat ? cat.id : '';
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = letter;
      const n = document.createElement('span'); n.className = 'cat-name'; n.textContent = name;
      const c = document.createElement('span'); c.className = 'cat-count'; c.textContent = count;
      b.append(badge, n, c);
      b.onclick = () => { activeCatId = id; ui.categories(); ui.rows(); };
      if (cat) b.oncontextmenu = (e) => { e.preventDefault(); catMenu(cat, e.clientX, e.clientY); };
      b.ondragover = (e) => { if (cat && dragSoundId) { e.preventDefault(); b.classList.add('drop'); } else if (id === '_fav' && dragSoundId) { e.preventDefault(); b.classList.add('drop'); } };
      b.ondragleave = () => b.classList.remove('drop');
      b.ondrop = async (e) => {
        b.classList.remove('drop');
        if (!dragSoundId) return;
        e.preventDefault(); e.stopPropagation();
        const sid = dragSoundId; dragSoundId = null;
        const s = sounds[idxOf(sid)];
        if (id === '_fav') { applyState(await api.updateSound(sid, { fav: true })); toast(`⭐ ${s.title}`); return; }
        if (!cat) return;
        const now = categories.filter(c => c.ids.includes(idxOf(sid))).map(c => c.id);
        if (!now.includes(cat.id)) { applyState(await api.setSoundCategories(sid, [...now, cat.id])); toast(`Added “${s.title}” to ${cat.name}`); }
      };
      nav.appendChild(b);
      return b;
    };
    const live = sounds.filter(s => !s.archived);
    const counts = { null: live.length, _fav: live.filter(s => s.fav).length, _recent: Math.min(40, live.filter(s => s.lastPlayed).length), _top: Math.min(40, live.filter(s => s.plays).length) };
    for (const sm of SMART) {
      if (sm.id && sm.id !== '_fav' && cfg.showSmart === false) continue;
      make(null, sm.id, t(sm.name), counts[sm.id], sm.icon, sm.color, 'smart');
    }
    const lab = document.createElement('div'); lab.className = 'side-label inner'; lab.innerHTML = '<span></span>'; lab.firstChild.textContent = t('Categories');
    const nb = document.createElement('button'); nb.className = 'mini'; nb.textContent = t('+ New'); nb.title = t('New category'); nb.onclick = newCategory;
    lab.appendChild(nb); nav.appendChild(lab);
    categories.forEach((c) => { if (!c.archived) make(c, c.id, c.name, c.ids.filter(i => sounds[i] && !sounds[i].archived).length, (c.letter || c.name.charAt(0) || '?').toUpperCase(), catColor(c)); });
    const archCount = sounds.filter(s => s.archived).length + categories.filter(c => c.archived).length;
    if (archCount) make(null, '_archived', t('Archived'), archCount, '🗄', '#b0a3c9', 'archive');

    const cur = curCat();
    const sm = SMART.find(x => x.id === activeCatId);
    const title = cur ? cur.name : sm ? t(sm.name) : activeCatId === '_archived' ? t('Archived') : t('All sounds');
    $('catTitle').textContent = (cur && cur.archived ? '🗄 ' : '') + title;
    const idx = viewIndexes();
    const hk = idx.filter(i => sounds[i]?.accelerator).length;
    $('catSub').textContent = t(idx.length === 1 ? '{n} sound' : '{n} sounds', { n: idx.length }) + (hk ? ' · ' + t('{n} with hotkeys', { n: hk }) : '') +
      (activeCatId === '_recent' ? ' · ' + t('last 40 played') : activeCatId === '_top' ? ' · ' + t('your top 40') : '');
    document.documentElement.style.setProperty('--cat-active', cur ? catColor(cur) : (sm ? sm.color : '#b0a3c9'));
  },

  rows() {
    const q = query.trim().toLowerCase();
    // searching looks through everything that isn't archived
    const base = q && activeCatId !== '_archived' ? sounds.filter(s => !s.archived).map(s => s.index) : viewIndexes();
    visible = q ? base.filter(i => {
      const s = sounds[i];
      return (s.title + ' ' + s.artist + ' ' + s.tag + ' ' + s.hotkeyLabel + ' ' + s.emoji).toLowerCase().includes(q);
    }) : base;
    visible = sortIndexes(visible);

    const grid = cfg.viewMode === 'grid';
    $('rows').classList.toggle('grid', grid);
    $('listHead').classList.toggle('hidden', grid);
    $('viewList').classList.toggle('on', !grid); $('viewGrid').classList.toggle('on', grid);

    const frag = document.createDocumentFragment();
    // archived categories show up as cards on the Archived page
    if (activeCatId === '_archived' && !q) {
      const ac = categories.filter(c => c.archived);
      if (ac.length) {
        const box = document.createElement('div'); box.className = 'arch-cats';
        for (const c of ac) {
          const b = document.createElement('button'); b.className = 'arch-cat'; b.style.setProperty('--cat', catColor(c));
          b.innerHTML = '<span class="badge"></span><span class="nm"></span><span class="muted small"></span>';
          b.children[0].textContent = (c.letter || c.name.charAt(0)).toUpperCase(); b.children[1].textContent = c.name; b.children[2].textContent = c.ids.length + ' sounds';
          b.onclick = () => { activeCatId = c.id; ui.categories(); ui.rows(); };
          b.oncontextmenu = (e) => { e.preventDefault(); catMenu(c, e.clientX, e.clientY); };
          box.appendChild(b);
        }
        frag.appendChild(box);
      }
    }
    visible.forEach((i, n) => {
      const s = sounds[i];
      const r = document.createElement('div');
      r.dataset.i = i;
      r.draggable = true;
      const cls = (i === selected ? ' sel' : '') + (s.exists ? '' : ' missing') + (isPlaying(i) ? ' playing' : '') + (s.archived ? ' archived' : '');
      if (grid) {
        r.className = 'tile' + cls;
        const col = s.color || soundColor(s);
        r.style.setProperty('--tile', col);
        r.innerHTML = `<div class="tile-top"><span class="tile-ico"></span><span class="tile-fav"></span></div><div class="tile-name"></div><div class="tile-foot"><span class="tile-key"></span><span class="tile-dur"></span></div><span class="eq"><i></i><i></i><i></i></span>`;
        r.querySelector('.tile-ico').textContent = s.emoji || (s.title.trim().charAt(0) || '♪').toUpperCase();
        r.querySelector('.tile-fav').textContent = s.fav ? '⭐' : '';
        r.querySelector('.tile-name').textContent = s.title;
        if (s.hotkeyLabel) { const kb = document.createElement('kbd'); kb.textContent = s.hotkeyLabel; r.querySelector('.tile-key').appendChild(kb); }
        r.querySelector('.tile-dur').textContent = s.duration;
        r.title = s.title + (s.exists ? '' : ' (file missing)');
      } else {
        r.className = 'row-item' + cls;
        r.innerHTML = `<div class="c-num"><span class="n"></span><span class="eq"><i></i><i></i><i></i></span></div><div class="c-title"><span class="t"></span><span class="sub"></span></div><div class="c-key"></div><div class="c-dur"></div><div class="c-added"></div>`;
        r.querySelector('.n').textContent = n + 1;
        r.querySelector('.t').textContent = (s.emoji ? s.emoji + ' ' : '') + s.title + (s.fav ? ' ⭐' : '');
        const extras = [];
        if (s.fx && s.fx.length) extras.push('✨ ' + s.fx.map(id => FX_DEFS.find(d => d.id === id)?.label || id).join(', '));
        if (s.volume !== 1) extras.push('🔊 ' + Math.round(s.volume * 100) + '%');
        if (s.speed !== 1) extras.push('⏩ ' + s.speed + '×');
        if (s.trimStart || s.trimEnd) extras.push('✂ trimmed');
        r.querySelector('.sub').textContent = [s.artist, s.tag, ...extras].filter(Boolean).join(' · ') + (s.exists ? '' : ' (file missing)');
        const k = r.children[2];
        if (s.hotkeyLabel) { const kb = document.createElement('kbd'); kb.textContent = s.hotkeyLabel; k.appendChild(kb); }
        else { const add = document.createElement('button'); add.className = 'add-key'; add.textContent = t('+ hotkey'); add.dataset.act = 'hotkey'; k.appendChild(add); }
        r.children[3].textContent = s.duration;
        r.children[4].textContent = s.addedOn;
      }
      frag.appendChild(r);
    });
    $('rows').replaceChildren(frag);

    const empty = $('empty');
    if (!visible.length && !(activeCatId === '_archived' && categories.some(c => c.archived))) {
      if (q) {
        const parts = [el('div', '(・・ ) ?'), el('p', t('No sounds match your search.'))];
        if (cfg.showSearch !== false) { const b = document.createElement('button'); b.className = 'cta'; b.textContent = '🌐 ' + t('Search “{q}” online', { q: query.trim() }); b.onclick = () => openBrowser(query.trim()); parts.push(b); }
        empty.replaceChildren(...parts);
      }
      else if (!sounds.length) {
        const b = document.createElement('button'); b.className = 'cta'; b.textContent = t('+ Add your first sounds');
        b.onclick = () => addSounds();
        empty.replaceChildren(el('div', '(=^･ω･^=)'), el('h3', t('Your board is empty')), el('p', t('Drag audio or video files in here, or')), b);
      } else if (activeCatId === '_fav') empty.replaceChildren(el('div', '☆'), el('p', t('No favourites yet. Right-click a sound → Favourite, or drag it here.')));
      else if (activeCatId === '_recent' || activeCatId === '_top') empty.replaceChildren(el('div', '♪'), el('p', t('Play some sounds and they show up here.')));
      else if (activeCatId === '_archived') empty.replaceChildren(el('div', '🗄'), el('p', t('Nothing archived.')));
      else empty.replaceChildren(el('div', '( ˘ ³˘)'), el('p', t('This category is empty. Drag sounds onto it from All sounds, or drop files here.')));
      empty.classList.remove('hidden');
    } else empty.classList.add('hidden');
  },

  select(i, scroll = true) {
    selected = i;
    document.querySelectorAll('#rows .sel').forEach(r => r.classList.remove('sel'));
    const r = document.querySelector(`#rows [data-i="${i}"]`);
    if (r) { r.classList.add('sel'); if (scroll) r.scrollIntoView({ block: 'nearest' }); }
  },

  nowPlaying() {
    const v = engine.lead();
    $('npTitle').textContent = v ? (v.previewOnly ? '🎧 ' : '') + v.sound.title + (engine.paused ? '  ⏸' : '') : t('Nothing playing');
    document.body.classList.toggle('is-playing', !!v && !engine.paused);
    document.querySelectorAll('#rows .playing').forEach(r => r.classList.remove('playing'));
    engine.voices.forEach(x => { const r = document.querySelector(`#rows [data-i="${idxOf(x.sound.id)}"]`); if (r) r.classList.add('playing'); });
    loadWave(v);
    if (!v) { $('npFill').style.width = '0%'; $('npTime').textContent = '0:00 / 0:00'; }
  },

  status() {
    const hk = state.hotkeys;
    $('stSounds').textContent = t('{n} sounds', { n: sounds.length }) + ' · ' + t('{n} categories', { n: categories.length });
    const btn = $('stHotkeys');
    btn.textContent = hk.off ? t('Hotkeys off') : t('{n} hotkeys active', { n: hk.ok }) + (hk.failed.length ? ' · ' + t('{n} not working', { n: hk.failed.length }) : '');
    btn.classList.toggle('bad', hk.failed.length > 0);
    $('stSource').textContent = state.list.path;
  },

  audioStatus(micState) {
    const parts = [];
    if (cfg.outputMode !== 'mix') { $('stAudio').textContent = '→ ' + (cfg.outputId ? short(cfg.outputId) : t('Windows default (route it in Sonar)')); return; }
    parts.push(cfg.mixOutputId ? `→ ${short(cfg.mixOutputId)}` : '→ default output');
    if (cfg.micPassthrough) parts.push(micState === 'on' ? 'mic mixed in' : micState === 'missing' ? 'mic device missing' : micState === 'error' ? 'mic error' : 'mic off');
    $('stAudio').textContent = parts.join(' · ');
  }
};

function isPlaying(i) { const s = sounds[i]; return !!s && engine.voices.some(v => v.sound.id === s.id); }

function tick() {
  // per-sound trim: stop each copy at its end point
  for (const x of [...engine.voices]) {
    const a = x.mix || x.mon, te = x.sound.trimEnd;
    if (te > 0 && a && a.currentTime >= te) engine.drop(x);
  }
  const v = engine.lead();
  if (v && !seeking) {
    const a = v.mix || v.mon;
    const d = isFinite(a.duration) ? a.duration : v.sound.durationSec;
    const f = d ? Math.min(1, a.currentTime / d) : 0;
    $('npFill').style.width = f * 100 + '%';
    $('npTime').textContent = `${fmt(a.currentTime)} / ${fmt(d)}`;
    drawWave(f);
  } else if (v && seeking) drawWave(parseFloat($('npFill').style.width) / 100 || 0);
  requestAnimationFrame(tick);
}

// ============================================================
// Menus + dialogs
// ============================================================
function showMenu(x, y, items) {
  const m = $('ctx');
  m.replaceChildren();
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { m.appendChild(Object.assign(document.createElement('div'), { className: 'sep' })); continue; }
    const b = document.createElement('button');
    b.innerHTML = `<span class="mi"></span><span class="ml"></span><span class="mk"></span>`;
    b.children[0].textContent = it.icon || '';
    b.children[1].textContent = it.label;
    b.children[2].textContent = it.key || '';
    if (it.danger) b.classList.add('danger');
    b.onclick = () => { hideMenu(); it.run(); };
    m.appendChild(b);
  }
  m.classList.remove('hidden');
  m.style.left = Math.min(x, innerWidth - m.offsetWidth - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - m.offsetHeight - 8) + 'px';
}
function hideMenu() { $('ctx').classList.add('hidden'); }

function soundMenu(i, x, y) {
  const s = sounds[i]; if (!s) return;
  showMenu(x, y, [
    { icon: '▶', label: t('Play'), key: 'Enter', run: () => engine.play(s) },
    cfg.outputMode === 'mix' && { icon: '🎧', label: t('Play only for me'), run: () => engine.play(s, true) },
    '-',
    { icon: '✎', label: t('Rename'), key: 'F2', run: () => renameSound(s) },
    { icon: '⌨', label: s.accelerator ? `Change hotkey (${s.hotkeyLabel})` : 'Set hotkey', run: () => setSoundHotkey(s) },
    s.accelerator && { icon: '⌫', label: t('Remove hotkey'), run: async () => applyState(await api.updateSound(s.id, { accelerator: '' })) },
    { icon: s.fav ? '★' : '☆', label: s.fav ? 'Unfavourite' : 'Favourite', run: async () => applyState(await api.updateSound(s.id, { fav: !s.fav })) },
    { icon: '⚙', label: t('Sound settings…'), key: 'S', run: () => soundSettings(s) },
    { icon: '🏷', label: t('Categories…'), run: () => editSoundCategories(s) },
    curCat() && { icon: '↩', label: `Remove from ${curCat().name}`, run: () => removeFromCategory(s, curCat()) },
    '-',
    { icon: '📁', label: t('Show in folder'), run: () => api.showInFolder(s.url) },
    { icon: '🗄', label: s.archived ? 'Unarchive' : 'Archive (hide)', run: async () => { applyState(await api.updateSound(s.id, { archived: !s.archived })); toast(s.archived ? 'Unarchived' : '🗄 Archived. Find it under Archived at the bottom of the sidebar.'); } },
    { icon: '🗑', label: t('Delete sound'), key: 'Del', danger: true, run: () => deleteSound(s) }
  ]);
}

function catMenu(c, x, y) {
  const i = categories.indexOf(c);
  showMenu(x, y, [
    { icon: '✎', label: t('Rename'), run: () => renameCategory(c) },
    { icon: '🎨', label: t('Colour'), run: () => colourCategory(c) },
    i > 0 && { icon: '↑', label: t('Move up'), run: async () => applyState(await api.moveCategory(c.id, -1)) },
    i < categories.length - 1 && { icon: '↓', label: t('Move down'), run: async () => applyState(await api.moveCategory(c.id, 1)) },
    { icon: '📦', label: t('Export as board…'), run: () => exportBoard([c.id], c.name) },
    { icon: '🗄', label: c.archived ? 'Unarchive' : 'Archive (hide)', run: async () => { if (activeCatId === c.id && !c.archived) activeCatId = null; applyState(await api.updateCategory(c.id, { archived: !c.archived })); } },
    '-',
    { icon: '🗑', label: t('Delete category'), danger: true, run: () => deleteCategory(c) }
  ]);
}

// generic dialog: returns a promise resolved by the buttons
function dialog({ title, body, buttons, onOpen }) {
  return new Promise((resolve) => {
    const d = $('dlg');
    $('dlgTitle').textContent = title;
    const bodyEl = $('dlgBody'); bodyEl.replaceChildren(...(Array.isArray(body) ? body : [body]).filter(Boolean));
    const foot = $('dlgFoot'); foot.replaceChildren();
    const close = (v) => { d.classList.add('hidden'); document.removeEventListener('keydown', onKey, true); resolve(v); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(null); }
      if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { const p = buttons.find(b => b.primary); if (p) { e.preventDefault(); e.stopPropagation(); close(p.value()); } }
    };
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.textContent = b.label;
      if (b.primary) btn.className = 'primary';
      if (b.danger) btn.className = 'danger-btn';
      btn.onclick = () => close(b.value());
      foot.appendChild(btn);
    }
    document.addEventListener('keydown', onKey, true);
    d.classList.remove('hidden');
    onOpen && onOpen(close);
  });
}

function promptText(title, value, placeholder = '') {
  const inp = document.createElement('input');
  inp.className = 'text'; inp.value = value || ''; inp.placeholder = placeholder; inp.spellcheck = false;
  return dialog({ title, body: inp,
    buttons: [{ label: t('Cancel'), value: () => null }, { label: t('Save'), primary: true, value: () => inp.value.trim() || null }],
    onOpen: () => { inp.focus(); inp.select(); } });
}

function confirmBox(title, text, okLabel = t('Delete')) {
  return dialog({ title, body: el('p', text), buttons: [{ label: t('Cancel'), value: () => false }, { label: okLabel, danger: true, value: () => true }] });
}

const SWATCHES = ['#ffb3d9', '#ff9eb5', '#ffb7a8', '#ffd59e', '#fff09e', '#d8f59e', '#9ee8d0', '#9ee3f5', '#a8d4ff', '#c3a8ff', '#e2a8ff', '#f5a8ff'];
function pickColour(title, current) {
  let chosen = current;
  const wrap = document.createElement('div'); wrap.className = 'swatches';
  for (const c of SWATCHES) {
    const b = document.createElement('button');
    b.className = 'sw' + (c === current ? ' on' : '');
    b.style.background = c;
    b.onclick = () => { chosen = c; wrap.querySelectorAll('.sw').forEach(x => x.classList.remove('on')); b.classList.add('on'); };
    wrap.appendChild(b);
  }
  return dialog({ title, body: wrap, buttons: [{ label: t('Cancel'), value: () => null }, { label: t('Save'), primary: true, value: () => chosen }] });
}

// ---------- sound actions ----------
async function addSounds() {
  const r = await api.pickFiles(activeCatId);
  applyState(r);
  if (r.added && r.added.length) toast(`Added ${r.added.length} sound${r.added.length === 1 ? '' : 's'} ✨` + (r.failed?.length ? ` · ${r.failed.length} couldn't be read` : ''));
}

async function renameSound(s) {
  const name = await promptText(t('Rename sound'), s.title);
  if (name && name !== s.title) applyState(await api.updateSound(s.id, { title: name }));
}

// shows the "press keys" dialog; returns an accelerator string or null
async function captureHotkey(title, ownerOf) {
  const box = document.createElement('div'); box.className = 'keybox'; box.textContent = t('Press the keys you want…');
  const hint = el('p', t('Hold Ctrl / Shift / Alt and press a key. Esc cancels.')); hint.className = 'muted small';
  await api.suspendHotkeys(true);
  let acc = null;
  const res = await dialog({
    title, body: [box, hint],
    buttons: [{ label: t('Cancel'), value: () => null }, { label: t('Save'), primary: true, value: () => acc }],
    onOpen: () => {
      const onKey = (e) => {
        if ($('dlg').classList.contains('hidden')) { window.removeEventListener('keydown', onKey, true); return; }
        if (e.key === 'Escape' || e.key === 'Enter' && acc) return;
        e.preventDefault(); e.stopPropagation();
        if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
        const k = codeToKey(e.code); if (!k) return;
        acc = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', k].filter(Boolean).join('+');
        box.innerHTML = ''; const kb = document.createElement('kbd'); kb.textContent = labelAcc(acc); box.appendChild(kb);
        const owner = ownerOf && ownerOf(acc);
        hint.textContent = owner ? `⚠ ${owner} uses this now.` : t('Looks good! Press Save (or Enter).');
      };
      window.addEventListener('keydown', onKey, true);
    }
  });
  if (!res) state.hotkeys = await api.suspendHotkeys(false);
  return res;
}

// who already uses a hotkey (sounds, effects, control keys)
function hotkeyOwner(acc, except) {
  const s = sounds.find(x => x.accelerator === acc && x.id !== except);
  if (s) return `“${s.title}”`;
  const f = Object.entries(cfg.fxHotkeys || {}).find(([id, a]) => a === acc && id !== except);
  if (f) return `The ${FX_DEFS.find(d => d.id === f[0])?.label || f[0]} effect`;
  for (const [k, n] of [['stopHotkey', 'Stop'], ['pauseHotkey', 'Pause'], ['toggleHotkey', 'Hotkeys on/off']]) if (cfg[k] === acc && k !== except) return n;
  return null;
}

async function setSoundHotkey(s) {
  const acc = await captureHotkey(`Hotkey for “${s.title}”`, (a) => hotkeyOwner(a, s.id));
  if (acc) applyState(await api.updateSound(s.id, { accelerator: acc }));
  ui.status();
}

async function editSoundCategories(s) {
  const i = idxOf(s.id);
  const wrap = document.createElement('div'); wrap.className = 'catpick';
  if (!categories.length) wrap.appendChild(el('p', t('No categories yet. Make one with “+ New category”.')));
  for (const c of categories) {
    const l = document.createElement('label'); l.className = 'switch';
    l.style.setProperty('--cat', catColor(c));
    l.innerHTML = `<input type="checkbox"><span class="knob"></span><span class="dot"></span><span></span>`;
    l.querySelector('input').checked = c.ids.includes(i);
    l.querySelector('input').dataset.id = c.id;
    l.lastChild.textContent = c.name;
    wrap.appendChild(l);
  }
  const res = await dialog({ title: `Categories for “${s.title}”`, body: wrap,
    buttons: [{ label: t('Cancel'), value: () => null }, { label: t('Save'), primary: true, value: () => [...wrap.querySelectorAll('input:checked')].map(x => x.dataset.id) }] });
  if (res) applyState(await api.setSoundCategories(s.id, res));
}

async function removeFromCategory(s, c) {
  const now = categories.filter(x => x.ids.includes(idxOf(s.id))).map(x => x.id).filter(id => id !== c.id);
  applyState(await api.setSoundCategories(s.id, now));
}

async function deleteSound(s) {
  if (cfg.confirmDelete !== false && !await confirmBox(t('Delete sound?'), t('“{name}” will be removed from BunPad and its copy in the BunPad folder deleted.', { name: s.title }))) return;
  engine.voices.filter(v => v.sound.id === s.id).forEach(v => engine.drop(v));
  applyState(await api.deleteSounds([s.id]));
}

// ---------- category actions ----------
async function newCategory() {
  const name = await promptText(t('New category'), '', 'e.g. Memes, Music, Valorant…');
  if (!name) return;
  const color = SWATCHES[categories.length % SWATCHES.length];
  const r = await api.createCategory({ name, color });
  activeCatId = r.id;
  applyState(r);
}
async function renameCategory(c) {
  const name = await promptText(t('Rename category'), c.name);
  if (name && name !== c.name) applyState(await api.updateCategory(c.id, { name }));
}
async function colourCategory(c) {
  const color = await pickColour(`Colour for ${c.name}`, catColor(c));
  if (color) applyState(await api.updateCategory(c.id, { color }));
}
async function deleteCategory(c) {
  if (cfg.confirmDelete !== false && !await confirmBox(t('Delete category?'), t('“{name}” will be deleted. The sounds in it stay in All sounds.', { name: c.name }))) return;
  if (activeCatId === c.id) activeCatId = null;
  applyState(await api.deleteCategory(c.id));
}

// ============================================================
// First run: import from Soundpad once
// ============================================================
async function showSetup(reimport = false) {
  const m = $('setup');
  const info = await api.soundpadInfo();
  $('setupTitle').textContent = reimport ? 'Import from Soundpad' : 'Welcome to BunPad!';
  $('setupIntro').textContent = reimport
    ? 'Adds any Soundpad sounds you don’t have yet. Sounds already in BunPad are skipped.'
    : 'Let’s bring your sounds over. This happens once. After that BunPad has its own folder and never needs Soundpad again.';
  const box = $('spInfo');
  if (info.found && !info.error) {
    box.className = 'sp-found';
    box.replaceChildren(el('b', 'Found your Soundpad list'),
      el('div', `${info.sounds} sounds · ${info.categories} categories · ${info.hotkeys} hotkeys`));
  } else {
    box.className = 'sp-missing';
    box.replaceChildren(el('b', info.error ? 'Couldn’t read the Soundpad list' : 'No Soundpad list found'), el('div', info.error || info.path));
  }
  $('btnImport').disabled = !(info.found && !info.error);
  $('btnFresh').classList.toggle('hidden', reimport);
  $('btnSetupClose').classList.toggle('hidden', !reimport);
  $('setupProgress').classList.add('hidden');
  $('setupDone').classList.add('hidden');
  $('setupActions').classList.remove('hidden');
  m.classList.remove('hidden');
}

async function runImport() {
  $('setupActions').classList.add('hidden');
  $('setupProgress').classList.remove('hidden');
  $('impFill').style.width = '0%';
  const r = await api.importSoundpad({ copy: $('chkCopy').checked });
  $('setupProgress').classList.add('hidden');
  if (r.error) { toast('Import failed: ' + r.error); $('setupActions').classList.remove('hidden'); return; }
  const rep = r.report;
  $('setupDone').classList.remove('hidden');
  const lines = [`${rep.added} sounds imported`, `${rep.categories} categories`, `${rep.hotkeys} hotkeys`];
  if (rep.copied) lines.push(`${rep.copied} files copied into your BunPad folder`);
  if (rep.skipped) lines.push(`${rep.skipped} already in BunPad (skipped)`);
  if (rep.duplicates) lines.push(`${rep.duplicates} duplicate entries merged`);
  if (rep.missing) lines.push(`${rep.missing} files were missing on disk`);
  $('doneList').replaceChildren(...lines.map(t => el('li', t)));
  activeCatId = null;
  applyState(r);
}

// fill in lengths for sounds added in BunPad (Soundpad imports already have them)
const durTried = new Set();
async function fillDurations() {
  for (const s of sounds) {
    if (s.durationSec || !s.exists || durTried.has(s.id)) continue;
    durTried.add(s.id);
    const sec = await new Promise((res) => {
      const a = new Audio(); a.preload = 'metadata';
      a.onloadedmetadata = () => res(isFinite(a.duration) ? a.duration : 0);
      a.onerror = () => res(0);
      a.src = s.fileUrl;
      setTimeout(() => res(0), 5000);
    });
    if (sec > 0) applyState(await api.updateSound(s.id, { durationSec: sec }));
  }
}

// ============================================================
// Drag & drop files in
// ============================================================
let dragDepth = 0;
let dragSoundId = null;
function setupDrop() {
  const isFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!isFiles(e)) return; dragDepth++; document.body.classList.add('dropping'); });
  window.addEventListener('dragleave', (e) => { if (!isFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dropping'); } });
  window.addEventListener('dragover', (e) => { if (isFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', async (e) => {
    if (!isFiles(e)) return;
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dropping');
    let paths = [...e.dataTransfer.files].map(f => api.pathForFile(f)).filter(Boolean);
    const boardsIn = paths.filter(p => p.toLowerCase().endsWith('.bunpad'));
    for (const b of boardsIn) await importBoard(b);
    paths = paths.filter(p => !p.toLowerCase().endsWith('.bunpad'));
    if (!paths.length) return;
    const r = await api.addFiles(paths, activeCatId);
    applyState(r);
    toast(r.added?.length ? `Added ${r.added.length} sound${r.added.length === 1 ? '' : 's'} ✨` + (r.failed?.length ? ` · ${r.failed.length} couldn't be read` : '') : (r.failed?.length ? `Couldn't read ${r.failed.join(', ')}` : 'No audio or video files in there'));
  });
  // dragging rows onto categories
  $('rows').addEventListener('dragstart', (e) => {
    const r = e.target.closest('[data-i]'); if (!r) return;
    dragSoundId = sounds[+r.dataset.i].id;
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData('text/plain', sounds[+r.dataset.i].title);
    document.body.classList.add('dragging-sound');
  });
  $('rows').addEventListener('dragend', () => { document.body.classList.remove('dragging-sound'); setTimeout(() => dragSoundId = null, 50); });
}
// ============================================================
// Settings panel
// ============================================================
function fillSelect(sel, list, value, emptyLabel) {
  sel.innerHTML = '';
  const o0 = document.createElement('option'); o0.value = ''; o0.textContent = emptyLabel; sel.appendChild(o0);
  list.forEach(d => { const o = document.createElement('option'); o.value = d.label; o.textContent = d.label; sel.appendChild(o); });
  if (value && !list.some(d => d.label === value)) {
    const o = document.createElement('option'); o.value = value; o.textContent = value + ' (not connected)'; sel.appendChild(o);
  }
  sel.value = value || '';
}

function renderSettings() {
  $('libPath').textContent = state.list.path;
  renderLook(); renderEffectsSettings(); renderAppTab(); renderRemote();
  const mix = cfg.outputMode === 'mix';
  $('modeSingle').checked = !mix; $('modeMix').checked = mix;
  $('singleBox').classList.toggle('hidden', mix); $('mixBox').classList.toggle('hidden', !mix);
  fillSelect($('selOut'), devices.outputs, cfg.outputId, t('Windows default (let Sonar route it)'));
  fillSelect($('selMic'), devices.inputs, cfg.micInputId, '— none —');
  fillSelect($('selMix'), devices.outputs, cfg.mixOutputId, 'Windows default output');
  fillSelect($('selMon'), devices.outputs, cfg.monitorOutputId, 'Windows default output');
  $('chkPass').checked = !!cfg.micPassthrough;
  $('chkMon').checked = !!cfg.monitorEnabled;
  $('chkOverlap').checked = !!cfg.overlap;
  $('chkSpam').checked = !!cfg.holdSpam;
  $('spamSpeed').value = cfg.spamInterval; $('spamSpeedVal').textContent = cfg.spamInterval + ' ms';
  $('spamMax').value = cfg.spamMax; $('spamMaxVal').textContent = cfg.spamMax;
  $('spamOpts').classList.toggle('dim', !cfg.holdSpam);
  paintRanges();
  $('volMic').value = cfg.micVolume;
  document.querySelectorAll('.hk').forEach(b => { b.textContent = labelAcc(cfg[b.dataset.hk]) || t('Click to set'); });
  $('ver').textContent = `BunPad v${state.version}`;

  const warn = [];
  if (!mix) {}
  else if (!cfg.mixOutputId) warn.push('“Send to” is the Windows default output, so other people won’t hear the sounds. Pick a virtual cable (see the guide below).');
  else if (cfg.mixOutputId === cfg.monitorOutputId && cfg.monitorEnabled) warn.push('“Send to” and “Hear it on” are the same device, so you will hear sounds twice.');
  if (mix && cfg.micPassthrough && cfg.mixOutputId && (/sonar/i.test(cfg.mixOutputId) || !/cable|voicemeeter/i.test(cfg.mixOutputId))) warn.push('Mic mixing is on but “Send to” doesn’t look like a virtual cable. You may hear your own voice.');
  $('routeWarn').classList.toggle('hidden', !warn.length);
  $('routeWarn').replaceChildren(...warn.map(w => el('div', w)));

  const f = state.hotkeys.failed;
  const box = $('hkFailed');
  box.innerHTML = '';
  if (f.length) {
    box.appendChild(el('h4', t('Hotkeys that couldn’t be registered')));
    const ul = document.createElement('ul');
    f.forEach(x => ul.appendChild(el('li', `${labelAcc(x.acc)} — ${x.label}: ${x.reason}`)));
    box.appendChild(ul);
  }
}

async function save(patch, { restartMic = false } = {}) {
  state = await api.saveConfig(patch);
  cfg = state.config;
  engine.setVolumes();
  if (restartMic) ui.audioStatus(await engine.startMic());
  ui.status(); renderHkSwitch();
  applyTheme(cfg, state.bgUrl);   // presets used to only show after switching dark/light
  if (!$('settings').classList.contains('hidden')) renderSettings();
}

// hotkey recorder
const CODE_MAP = { Space: 'Space', Tab: 'Tab', Enter: 'Enter', Backspace: 'Backspace', Escape: 'Escape', CapsLock: 'Capslock',
  Insert: 'Insert', Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Pause: 'Pause', ScrollLock: 'Scrolllock',
  NumpadMultiply: 'nummult', NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadDecimal: 'numdec', NumpadDivide: 'numdiv',
  Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`' };
function codeToKey(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return 'num' + code.slice(6);
  if (/^F\d{1,2}$/.test(code)) return code;
  return CODE_MAP[code] || null;
}
let recording = null;
async function startRecord(btn) {
  if (recording) return;
  recording = btn;
  btn.classList.add('rec'); btn.textContent = 'Press keys… (Esc cancels)';
  await api.suspendHotkeys(true);
  const onKey = async (e) => {
    e.preventDefault(); e.stopPropagation();
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    window.removeEventListener('keydown', onKey, true);
    const key = e.code === 'Escape' ? null : codeToKey(e.code);
    btn.classList.remove('rec');
    recording = null;
    if (key) {
      const acc = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super', key].filter(Boolean).join('+');
      await save({ [btn.dataset.hk]: acc });   // re-registers hotkeys in main
    } else {
      state.hotkeys = await api.suspendHotkeys(false);
      renderSettings();
    }
  };
  window.addEventListener('keydown', onKey, true);
}

// ============================================================
// helpers
// ============================================================
function sameSet(a, b) { if (a.size !== b.size) return false; for (const x of a) if (!b.has(x)) return false; return true; }
function clamp01(v) { return Math.max(0, Math.min(1, Number(v) || 0)); }
function fmt(s) { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); }
function el(tag, text) { const e = document.createElement(tag); e.textContent = text; return e; }
function short(label) { return label.replace(/\s*\(.*\)\s*$/, ''); }
function labelAcc(a) { return (a || '').replace('Control', 'Ctrl').replace('Super', 'Win').replace(/num(\d)/, 'Num $1'); }
let toastTimer;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 3500); }

// Hold-to-spam: Windows repeats a held hotkey ~30x/sec. The first press plays normally;
// repeats of the same sound while it's still playing stack a new copy every spamInterval ms.
const spam = { id: null, last: 0, lastSpawn: 0 };
function onPlayHotkey(i) {
  const s = sounds[i]; if (!s) return;
  const now = performance.now();
  const held = cfg.holdSpam && spam.id === s.id && now - spam.last < 1000 && isPlaying(i);
  spam.id = s.id; spam.last = now;
  if (!held) { spam.lastSpawn = now; engine.play(s); return; }
  if (now - spam.lastSpawn < (cfg.spamInterval || 90)) return;
  spam.lastSpawn = now;
  engine.play(s, false, true);
}

// filled track for range sliders
function paintRange(r) {
  const min = +r.min || 0, max = +r.max || 1, v = +r.value;
  let p = (v - min) / (max - min) * 100;
  if (getComputedStyle(r).direction === 'rtl') p = 100 - p;
  r.style.setProperty('--p', p + '%');
}
function paintRanges() { document.querySelectorAll('input[type=range]').forEach(paintRange); }
document.addEventListener('input', (e) => { if (e.target.type === 'range') paintRange(e.target); });

// turn any category colour into a soft pastel that reads well on dark
const PASTELS = ['#ffb3d9', '#c3a8ff', '#9ee8d0', '#ffd59e', '#a8d4ff', '#ffb7a8', '#d8f59e', '#f5a8ff'];
function pastel(hex, i) {
  if (!hex) return PASTELS[(i + 1) % PASTELS.length];
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (d < 0.12) return PASTELS[(i + 1) % PASTELS.length]; // black / grey -> pick a pastel
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = Math.round(h * 60 + 360) % 360;
  return `hsl(${h} 85% 80%)`;
}

// ============================================================
// Effects bar
// ============================================================
let earrapeWarned = false;
function renderFx() {
  const box = $('fxChips');
  box.replaceChildren();
  const hidden = new Set(cfg.fxHidden || []);
  for (const d of FX_DEFS) {
    if (hidden.has(d.id) && !fxActive.has(d.id)) continue;
    const b = document.createElement('button');
    b.className = 'fx' + (fxActive.has(d.id) ? ' on' : '') + (d.id === 'earrape' ? ' wild' : '');
    b.style.setProperty('--fx', d.color);
    b.title = (d.hint ? d.hint + '. ' : '') + 'Click to toggle, right-click for a hotkey';
    b.innerHTML = '<span class="e"></span><span class="l"></span>';
    b.children[0].textContent = d.icon;
    b.children[1].textContent = t(d.label);
    const acc = (cfg.fxHotkeys || {})[d.id];
    if (acc) { const k = document.createElement('kbd'); k.textContent = labelAcc(acc); b.appendChild(k); }
    b.onclick = () => toggleFx(d.id);
    b.oncontextmenu = (e) => { e.preventDefault(); fxMenu(d, e.clientX, e.clientY); };
    box.appendChild(b);
  }
  $('fxClear').classList.toggle('hidden', !fxActive.size);
  document.body.classList.toggle('fx-on', fxActive.size > 0);
}

function toggleFx(id) {
  const d = FX_DEFS.find(x => x.id === id); if (!d) return;
  if (fxActive.has(id)) fxActive.delete(id);
  else {
    if (d.group) FX_DEFS.filter(x => x.group === d.group).forEach(x => fxActive.delete(x.id)); // one pitch at a time
    fxActive.add(id);
    if (id === 'earrape' && !earrapeWarned) { earrapeWarned = true; toast(t('💥 Earrape is ON, careful with your ears 🙉')); }
  }
  engine.setFx();
  renderFx();
}

function fxMenu(d, x, y) {
  const acc = (cfg.fxHotkeys || {})[d.id];
  showMenu(x, y, [
    { icon: fxActive.has(d.id) ? '⏻' : '▶', label: fxActive.has(d.id) ? 'Turn off' : 'Turn on', run: () => toggleFx(d.id) },
    { icon: '⌨', label: acc ? `Change hotkey (${labelAcc(acc)})` : 'Set hotkey', run: async () => {
      const a = await captureHotkey(`Hotkey for ${d.icon} ${d.label}`, (k) => hotkeyOwner(k, d.id));
      if (a) await save({ fxHotkeys: { ...(cfg.fxHotkeys || {}), [d.id]: a } });
      renderFx();
    } },
    acc && { icon: '⌫', label: t('Remove hotkey'), run: async () => { const h = { ...(cfg.fxHotkeys || {}) }; delete h[d.id]; await save({ fxHotkeys: h }); renderFx(); } }
  ]);
}

// ============================================================
// Seek bar (click / drag)
// ============================================================
let seeking = false;
function setupSeek() {
  const bar = $('npBar');
  const frac = (e) => { const r = bar.getBoundingClientRect(); return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); };
  bar.addEventListener('pointerdown', (e) => {
    if (!engine.lead()) return;
    seeking = true; bar.classList.add('dragging'); bar.setPointerCapture(e.pointerId);
    $('npFill').style.width = frac(e) * 100 + '%';
  });
  bar.addEventListener('pointermove', (e) => {
    if (!seeking) return;
    const f = frac(e), v = engine.lead();
    $('npFill').style.width = f * 100 + '%';
    if (v) { const a = v.mix || v.mon; const d = isFinite(a.duration) ? a.duration : v.sound.durationSec; $('npTime').textContent = `${fmt(f * d)} / ${fmt(d)}`; }
  });
  const end = (e) => {
    if (!seeking) return;
    seeking = false; bar.classList.remove('dragging');
    engine.seek(frac(e));
  };
  bar.addEventListener('pointerup', end);
  bar.addEventListener('pointercancel', () => { seeking = false; bar.classList.remove('dragging'); });
}

// ============================================================
// Hotkeys on/off switch
// ============================================================
function renderHkSwitch() {
  const on = cfg.hotkeysEnabled !== false;
  const b = $('btnHk');
  b.classList.toggle('on', on); b.classList.toggle('off', !on);
  $('hkLabel').textContent = on ? t('Hotkeys on') : t('Hotkeys off');
  b.title = (on ? t('Hotkeys are ON, click to turn them off') : t('Hotkeys are OFF, click to turn them on')) + (cfg.toggleHotkey ? ` (${labelAcc(cfg.toggleHotkey)})` : '');
}

// ============================================================
// Sorting
// ============================================================
const SORTS = [
  { id: 'default', label: 'Default order' },
  { id: 'name', label: 'Name A → Z' },
  { id: 'name-desc', label: 'Name Z → A' },
  { id: 'long', label: 'Longest first' },
  { id: 'short', label: 'Shortest first' },
  { id: 'new', label: 'Newest first' },
  { id: 'old', label: 'Oldest first' },
  { id: 'plays', label: 'Most played first' }
];
const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function sortIndexes(list) {
  const by = cfg.sortBy || 'default';
  if (by === 'default') return list;
  const S = (i) => sounds[i];
  const dur = (i) => S(i).durationSec || 0;
  const added = (i) => S(i).addedOn || '';
  const cmp = {
    'name': (a, b) => coll.compare(S(a).title, S(b).title),
    'name-desc': (a, b) => coll.compare(S(b).title, S(a).title),
    'long': (a, b) => dur(b) - dur(a),
    'short': (a, b) => dur(a) - dur(b),
    'new': (a, b) => added(b).localeCompare(added(a)) || b - a,
    'old': (a, b) => added(a).localeCompare(added(b)) || a - b,
    'plays': (a, b) => (S(b).plays || 0) - (S(a).plays || 0)
  }[by];
  return cmp ? list.slice().sort(cmp) : list;
}
function renderSort() {
  const s = SORTS.find(x => x.id === (cfg.sortBy || 'default')) || SORTS[0];
  $('sortLabel').textContent = s.id === 'default' ? t('Sort') : t(s.label);
  $('btnSort').classList.toggle('on', s.id !== 'default');
  document.querySelectorAll('#listHead .sortable').forEach(h => {
    const k = h.dataset.sort, by = cfg.sortBy || 'default';
    const pair = { name: ['name', 'name-desc'], long: ['long', 'short'], new: ['new', 'old'] }[k];
    h.classList.toggle('active', pair.includes(by));
    h.dataset.dir = by === pair[0] ? '↓' : by === pair[1] ? '↑' : '';
  });
}
async function setSort(id) { await save({ sortBy: id }); renderSort(); ui.rows(); }
function sortMenu() {
  const r = $('btnSort').getBoundingClientRect();
  showMenu(r.left, r.bottom + 6, SORTS.map(s => ({ icon: (cfg.sortBy || 'default') === s.id ? '✓' : '', label: t(s.label), run: () => setSort(s.id) })));
}

function topVolumes() {
  const mix = cfg.outputMode === 'mix';
  $('volMainWrap').classList.toggle('hidden', mix);
  $('volMixWrap').classList.toggle('hidden', !mix);
  $('volMain').value = cfg.volume;
  $('volSound').value = cfg.soundVolume;
  $('volMonitor').value = cfg.monitorVolume;
  paintRanges();
}

// ============================================================
// Look: themes + background
// ============================================================
const COLOR_FIELDS = [['bg', 'Background'], ['surface', 'Panels'], ['text', 'Text'], ['a1', 'Accent 1'], ['a2', 'Accent 2'], ['a3', 'Accent 3'], ['a4', 'Accent 4']];

function renderThemeGrid() {
  const g = $('themeGrid'); g.replaceChildren();
  const cur = currentTheme(cfg);
  for (const t of allThemes(cfg)) {
    const c = t.colors;
    const b = document.createElement('button');
    b.className = 'theme-card' + (cfg.themeId === t.id ? ' on' : '');
    b.innerHTML = `<div class="tc-prev"><div class="tc-bar"></div><div class="tc-dots"><i></i><i></i><i></i><i></i></div></div><div class="tc-name"><span></span></div>`;
    const prev = b.querySelector('.tc-prev');
    prev.style.background = `linear-gradient(160deg, ${c.bg} 0%, ${c.surface} 100%)`;
    b.querySelector('.tc-bar').style.background = `linear-gradient(90deg, ${c.a1}, ${c.a2})`;
    b.querySelectorAll('.tc-dots i').forEach((d, i) => d.style.background = c['a' + (i + 1)]);
    b.querySelector('.tc-name span').textContent = (t.mode === 'light' ? '☀️ ' : '🌙 ') + t.name;
    if (t.custom) {
      const del = document.createElement('span'); del.className = 'tc-del'; del.textContent = '✕'; del.title = 'Delete preset';
      del.onclick = async (e) => {
        e.stopPropagation();
        if (!await confirmBox(t('Delete preset?'), `“${t.name}” will be removed.`)) return;
        await save({ customThemes: (cfg.customThemes || []).filter(x => x.id !== t.id), themeId: cfg.themeId === t.id ? 'lavender' : cfg.themeId });
        renderLook();
      };
      b.querySelector('.tc-name').appendChild(del);
    }
    b.onclick = async () => { await save({ themeId: t.id }); renderLook(); };
    g.appendChild(b);
  }
}

function renderColorEditor() {
  const t = currentTheme(cfg);
  $('tmDark').checked = t.mode !== 'light'; $('tmLight').checked = t.mode === 'light';
  const grid = $('colorGrid'); grid.replaceChildren();
  for (const [k, label] of COLOR_FIELDS) {
    const l = document.createElement('label'); l.className = 'color-in';
    const inp = document.createElement('input'); inp.type = 'color'; inp.value = t.colors[k];
    inp.oninput = () => editDraft({ colors: { ...currentTheme(cfg).colors, [k]: inp.value } }, false);
    inp.onchange = () => editDraft({ colors: { ...currentTheme(cfg).colors, [k]: inp.value } }, true);
    l.append(inp, document.createTextNode(label));
    grid.appendChild(l);
  }
}

// live-edit colours: becomes an unsaved "draft" theme
let draftTimer;
function editDraft(patch, persist) {
  const base = currentTheme(cfg);
  cfg.themeDraft = { id: 'draft', name: 'My colours', mode: base.mode, colors: { ...base.colors }, ...patch };
  cfg.themeId = 'draft';
  applyTheme(cfg, state.bgUrl);
  clearTimeout(draftTimer);
  if (persist) draftTimer = setTimeout(() => { save({ themeDraft: cfg.themeDraft, themeId: 'draft' }); renderThemeGrid(); }, 150);
}

function renderBgControls() {
  const p = $('bgPreview');
  p.style.backgroundImage = state.bgUrl ? `url("${state.bgUrl}")` : '';
  p.querySelector('span').style.display = state.bgUrl ? 'none' : '';
  $('clearBg').classList.toggle('hidden', !state.bgUrl);
  $('bgBlur').value = cfg.bgBlur ?? 14; $('bgBlurVal').textContent = (cfg.bgBlur ?? 14) + 'px';
  $('bgDim').value = cfg.bgDim ?? 0.55; $('bgDimVal').textContent = Math.round((cfg.bgDim ?? 0.55) * 100) + '%';
  $('panelAlpha').value = cfg.panelAlpha ?? 0.82; $('panelAlphaVal').textContent = Math.round((cfg.panelAlpha ?? 0.82) * 100) + '%';
  ['bgBlur', 'bgDim', 'panelAlpha'].forEach(id => $(id).closest('.slim').classList.toggle('dim', !state.bgUrl));
}

function renderAppTab() {
  document.querySelectorAll('[data-opt]').forEach(i => { i.checked = cfg[i.dataset.opt] !== false && !!(cfg[i.dataset.opt] ?? true); });
  $('setPanel').querySelector('[data-opt="startHidden"]').closest('.switch').classList.toggle('dim', !cfg.startWithWindows);
  document.querySelectorAll('input[name="lang"]').forEach(r => r.checked = r.value === (cfg.language || 'auto'));
}

function renderLook() { renderThemeGrid(); renderColorEditor(); renderBgControls(); paintRanges(); }

// ============================================================
// Effects settings
// ============================================================
const KEYS = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
function renderEffectsSettings() {
  const k = $('atKey');
  if (!k.options.length) KEYS.forEach((n, i) => k.add(new Option(n, i)));
  k.value = cfg.atKey ?? 9;
  $('atScale').value = cfg.atScale || 'minor';
  $('atStrength').value = cfg.atStrength ?? 1; $('atStrengthVal').textContent = Math.round((cfg.atStrength ?? 1) * 100) + '%';
  $('atSpeed').value = cfg.atSpeed ?? 0.9; $('atSpeedVal').textContent = t((cfg.atSpeed ?? 0.9) > 0.8 ? 'Robotic' : (cfg.atSpeed ?? 0.9) > 0.4 ? 'Medium' : 'Natural');
  const vis = $('fxVis'); vis.replaceChildren();
  const hidden = new Set(cfg.fxHidden || []);
  for (const d of FX_DEFS) {
    const b = document.createElement('button');
    b.className = 'fx' + (hidden.has(d.id) ? ' hid' : ' on');
    b.style.setProperty('--fx', d.color);
    b.innerHTML = '<span class="e"></span><span></span>';
    b.children[0].textContent = d.icon; b.children[1].textContent = t(d.label);
    b.onclick = async () => {
      const h = new Set(cfg.fxHidden || []);
      h.has(d.id) ? h.delete(d.id) : h.add(d.id);
      await save({ fxHidden: [...h] }); renderEffectsSettings(); renderFx();
    };
    vis.appendChild(b);
  }
  paintRanges();
}

// ============================================================
// Speed menu (YouTube style)
// ============================================================
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
function setSpeed(v) {
  playSpeed = Math.round(Math.max(0.25, Math.min(2, v)) * 100) / 100;
  engine.setFx();
  renderSpeed();
}
function renderSpeed() {
  const label = (playSpeed % 1 === 0 ? playSpeed.toFixed(0) : String(playSpeed)) + '×';
  $('btnSpeed').textContent = label;
  $('btnSpeed').classList.toggle('changed', playSpeed !== 1);
  $('speedVal').textContent = label;
  $('speedSlider').value = playSpeed;
  $('chkKeepPitch').checked = cfg.keepPitch !== false;
  const chips = $('speedChips');
  if (!chips.children.length) SPEEDS.forEach(v => { const b = document.createElement('button'); b.textContent = (v === 1 ? t('Normal') : v + '×'); b.dataset.v = v; b.onclick = () => setSpeed(v); chips.appendChild(b); });
  [...chips.children].forEach(b => b.classList.toggle('on', +b.dataset.v === playSpeed));
  paintRanges();
}
function toggleSpeedPop(show) {
  const pop = $('speedPop');
  const open = show ?? pop.classList.contains('hidden');
  if (!open) { pop.classList.add('hidden'); return; }
  renderSpeed();
  pop.classList.remove('hidden');
  const r = $('btnSpeed').getBoundingClientRect();
  pop.style.left = Math.max(8, Math.min(r.left - 20, innerWidth - pop.offsetWidth - 8)) + 'px';
  pop.style.top = (r.bottom + 10) + 'px';
}

async function setLanguage() {
  const info = await api.appInfo();
  LANG = pickLanguage(cfg.language, info.locale);
  document.documentElement.lang = LANG;
  document.documentElement.dir = LANG === 'ar' ? 'rtl' : 'ltr';
  translateDom();
  ui.categories(); ui.rows(); ui.status(); ui.nowPlaying(); renderFx(); renderHkSwitch(); renderSpeed();
  if (cfg.outputMode !== 'mix') ui.audioStatus('off');
  if (!$('settings').classList.contains('hidden')) renderSettings();
}

function setupPhase3() {
  document.querySelectorAll('[data-opt]').forEach(i => i.onchange = async () => {
    await save({ [i.dataset.opt]: i.checked });
    renderAppTab(); applyFeatures(); ui.categories(); ui.rows();
  });
  document.querySelectorAll('input[name="lang"]').forEach(r => r.onchange = async () => { await save({ language: r.value }); await setLanguage(); });
  $('btnQuit').onclick = () => api.quitApp();
}

// show/hide whole parts of the UI from the Features switches
function applyFeatures() {
  document.querySelector('.fxbar').classList.toggle('hidden', cfg.showFxBar === false);
  $('btnOnline').classList.toggle('hidden', cfg.showSearch === false);
  if (cfg.showWaveform === false) $('npBar').classList.remove('wave');
}

function setupPhase1() {
  // settings tabs
  $('setTabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]'); if (!b) return;
    $('setPanel').dataset.tab = b.dataset.tab;
    [...$('setTabs').children].forEach(x => x.classList.toggle('on', x === b));
    $('setPanel').scrollTop = 0;
  });
  // theme editor
  $('tmDark').onchange = () => editDraft({ mode: 'dark' }, true);
  $('tmLight').onchange = () => editDraft({ mode: 'light' }, true);
  $('saveTheme').onclick = async () => {
    const name = await promptText(t('Name your preset'), 'My theme');
    if (!name) return;
    const t = currentTheme(cfg);
    const preset = { id: 'c' + Date.now().toString(36), name, mode: t.mode, colors: { ...t.colors }, custom: true };
    await save({ customThemes: [...(cfg.customThemes || []), preset], themeId: preset.id });
    renderLook(); toast(`Saved “${name}” 🎨`);
  };
  $('resetLook').onclick = async () => {
    if (!await confirmBox(t('Reset look?'), t('Goes back to Lavender Night and removes the background image. Your saved presets stay.'), t('Reset'))) return;
    if (state.bgUrl) applyState(await api.clearBg());
    await save({ themeId: 'lavender', themeDraft: null, bgBlur: 14, bgDim: 0.55, panelAlpha: 0.82 });
    renderLook(); toast(t('Look reset ✨'));
  };
  $('resetTheme').onclick = async () => {
    const id = THEME_PRESETS.some(p => p.id === cfg.themeId) ? cfg.themeId : 'lavender';
    await save({ themeId: id, themeDraft: null }); renderLook();
  };
  // background
  $('pickBg').onclick = async () => { applyState(await api.pickBg()); renderLook(); };
  $('clearBg').onclick = async () => { applyState(await api.clearBg()); renderLook(); };
  const live = (id, key, fmt) => {
    $(id).oninput = (e) => { cfg[key] = +e.target.value; $(id + 'Val').textContent = fmt(+e.target.value); applyTheme(cfg, state.bgUrl); };
    $(id).onchange = (e) => save({ [key]: +e.target.value });
  };
  live('bgBlur', 'bgBlur', v => v + 'px');
  live('bgDim', 'bgDim', v => Math.round(v * 100) + '%');
  live('panelAlpha', 'panelAlpha', v => Math.round(v * 100) + '%');
  // autotune
  const atSave = async (patch) => { await save(patch); engine.setFx(); renderEffectsSettings(); };
  $('atKey').onchange = (e) => atSave({ atKey: +e.target.value });
  $('atScale').onchange = (e) => atSave({ atScale: e.target.value });
  $('atStrength').oninput = (e) => { $('atStrengthVal').textContent = Math.round(e.target.value * 100) + '%'; };
  $('atStrength').onchange = (e) => atSave({ atStrength: +e.target.value });
  $('atSpeed').onchange = (e) => atSave({ atSpeed: +e.target.value });
  $('fxShowAll').onclick = async () => { await save({ fxHidden: [] }); renderEffectsSettings(); renderFx(); };
  $('fxHideAll').onclick = async () => { await save({ fxHidden: FX_DEFS.map(d => d.id) }); renderEffectsSettings(); renderFx(); };
  // speed
  $('btnSpeed').onclick = (e) => { e.stopPropagation(); toggleSpeedPop(); };
  $('speedSlider').oninput = (e) => setSpeed(+e.target.value);
  $('chkKeepPitch').onchange = async (e) => { await save({ keepPitch: e.target.checked }); engine.setFx(); };
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('#speedPop') && !e.target.closest('#btnSpeed')) toggleSpeedPop(false); });
}

// ============================================================
// Waveform in the seek bar
// ============================================================
const peakCache = new Map();
let waveFor = null;
async function getPeaks(id) {
  if (peakCache.has(id)) return peakCache.get(id);
  const p = await api.peaks(id);
  peakCache.set(id, p);
  return p;
}
async function loadWave(v) {
  const bar = $('npBar');
  const on = cfg.showWaveform !== false && !!v;
  if (!on) { bar.classList.remove('wave'); waveFor = null; return; }
  if (waveFor === v.sound.id) return;
  waveFor = v.sound.id;
  const p = await getPeaks(v.sound.id);
  if (waveFor !== v.sound.id) return;
  bar.classList.toggle('wave', !!p);
  bar._peaks = p;
}
function drawWave(frac) {
  const bar = $('npBar'), cv = $('npWave');
  if (!bar.classList.contains('wave') || !bar._peaks) return;
  const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const p = bar._peaks, bars = Math.max(20, Math.floor(w / 3.2)), step = p.length / bars;
  const css = getComputedStyle(document.documentElement);
  const a = css.getPropertyValue('--pink').trim(), b = css.getPropertyValue('--lav').trim(), dim = css.getPropertyValue('--surface-3').trim();
  const grad = g.createLinearGradient(0, 0, w, 0); grad.addColorStop(0, a); grad.addColorStop(1, b);
  for (let i = 0; i < bars; i++) {
    let m = 0; for (let j = Math.floor(i * step); j < Math.floor((i + 1) * step); j++) m = Math.max(m, p[j] || 0);
    const bh = Math.max(2, (m / 255) * (h - 2)), x = i * (w / bars);
    g.fillStyle = (i / bars) <= frac ? grad : dim;
    g.beginPath(); g.roundRect(x, (h - bh) / 2, Math.max(1.5, w / bars - 1.4), bh, 1.5); g.fill();
  }
}

// ============================================================
// Sound settings (volume, speed, trim, default effects, look)
// ============================================================
const EMOJIS = ['😂', '💀', '🔥', '💥', '🎺', '📢', '🐐', '🤡', '😈', '👻', '🎵', '🎤', '🚨', '💩', '🍆', '👀', '🗿', '🤖', '🐸', '⚡'];
async function soundSettings(s) {
  const patch = { volume: s.volume, speed: s.speed, trimStart: s.trimStart, trimEnd: s.trimEnd, fx: [...(s.fx || [])], emoji: s.emoji, color: s.color };
  const wrap = document.createElement('div'); wrap.className = 'ss';
  const dur = s.durationSec || 0;
  wrap.innerHTML = `
    <div class="ss-sec"><div class="ss-lab">Trim</div>
      <div class="trim" id="ssTrim"><canvas></canvas><div class="trim-shade l"></div><div class="trim-shade r"></div><div class="trim-h l" title="Start"></div><div class="trim-h r" title="End"></div></div>
      <div class="row gap ss-trimrow"><span class="muted small" id="ssTrimTxt"></span><span class="grow"></span><button id="ssPreview">▶ Preview</button><button id="ssTrimReset" class="ghost-btn">Reset</button></div></div>
    <div class="grid">
      <label>Volume</label><div class="slim"><input type="range" id="ssVol" min="0" max="2" step="0.01"><span class="val" id="ssVolVal"></span></div>
      <label>Speed</label><div class="slim"><input type="range" id="ssSpeed" min="0.25" max="2" step="0.05"><span class="val" id="ssSpeedVal"></span></div>
    </div>
    <div class="ss-sec"><div class="ss-lab">Always play with these effects</div><div class="fx-vis" id="ssFx"></div></div>
    <div class="ss-sec"><div class="ss-lab">Icon <span class="muted small">(shows in grid view)</span></div>
      <div class="emoji-row" id="ssEmoji"></div></div>
    <div class="ss-sec"><div class="ss-lab">Tile colour</div><div class="swatches sm" id="ssColor"></div></div>`;
  const $$ = (id) => wrap.querySelector('#' + id);
  // trim editor
  let tS = patch.trimStart || 0, tE = patch.trimEnd || dur;
  const trimTxt = () => { $$('ssTrimTxt').textContent = dur ? `${fmt(tS)} → ${fmt(tE)}  (${fmt(Math.max(0, tE - tS))})` : 'Length unknown'; };
  const layoutTrim = () => {
    const t = $$('ssTrim'); if (!dur) return;
    const l = tS / dur * 100, r = tE / dur * 100;
    t.querySelector('.trim-h.l').style.left = l + '%'; t.querySelector('.trim-h.r').style.left = r + '%';
    t.querySelector('.trim-shade.l').style.width = l + '%'; t.querySelector('.trim-shade.r').style.left = r + '%';
    trimTxt();
  };
  const drawTrim = async () => {
    const cv = $$('ssTrim').querySelector('canvas'), p = await getPeaks(s.id);
    const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext('2d'); g.scale(dpr, dpr);
    const col = getComputedStyle(document.documentElement).getPropertyValue('--lav').trim();
    g.fillStyle = col;
    if (!p) { g.fillRect(0, h / 2 - 1, w, 2); return; }
    const bars = Math.floor(w / 3), step = p.length / bars;
    for (let i = 0; i < bars; i++) { let m = 0; for (let j = Math.floor(i * step); j < Math.floor((i + 1) * step); j++) m = Math.max(m, p[j]); const bh = Math.max(2, m / 255 * (h - 4)); g.fillRect(i * 3, (h - bh) / 2, 2, bh); }
  };
  const dragH = (which) => (e) => {
    if (!dur) return;
    const t = $$('ssTrim'), rect = t.getBoundingClientRect();
    const move = (ev) => {
      const v = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)) * dur;
      if (which === 'l') tS = Math.min(v, tE - 0.05); else tE = Math.max(v, tS + 0.05);
      layoutTrim();
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
    e.preventDefault();
  };
  // volume / speed
  const vol = $$('ssVol'), sp = $$('ssSpeed');
  vol.value = patch.volume ?? 1; sp.value = patch.speed ?? 1;
  const vtxt = () => { $$('ssVolVal').textContent = Math.round(vol.value * 100) + '%'; $$('ssSpeedVal').textContent = (+sp.value) + '×'; };
  vol.oninput = sp.oninput = vtxt; vtxt();
  // effects
  const fxBox = $$('ssFx');
  for (const d of FX_DEFS) {
    const b = document.createElement('button'); b.className = 'fx' + (patch.fx.includes(d.id) ? ' on' : ' hid');
    b.style.setProperty('--fx', d.color); b.innerHTML = '<span class="e"></span><span></span>';
    b.children[0].textContent = d.icon; b.children[1].textContent = d.label;
    b.onclick = () => {
      if (patch.fx.includes(d.id)) patch.fx = patch.fx.filter(x => x !== d.id);
      else { if (d.group) patch.fx = patch.fx.filter(x => FX_DEFS.find(f => f.id === x)?.group !== d.group); patch.fx.push(d.id); }
      [...fxBox.children].forEach((c, i) => { const on = patch.fx.includes(FX_DEFS[i].id); c.classList.toggle('on', on); c.classList.toggle('hid', !on); });
    };
    fxBox.appendChild(b);
  }
  // emoji
  const er = $$('ssEmoji');
  const custom = document.createElement('input'); custom.className = 'text emoji-in'; custom.maxLength = 4; custom.placeholder = '✍'; custom.value = patch.emoji || '';
  const renderE = () => [...er.querySelectorAll('.em')].forEach(b => b.classList.toggle('on', b.textContent === patch.emoji));
  const none = document.createElement('button'); none.className = 'em none'; none.textContent = 'Aa'; none.title = 'First letter'; none.onclick = () => { patch.emoji = ''; custom.value = ''; renderE(); };
  er.appendChild(none);
  EMOJIS.forEach(em => { const b = document.createElement('button'); b.className = 'em'; b.textContent = em; b.onclick = () => { patch.emoji = em; custom.value = em; renderE(); }; er.appendChild(b); });
  custom.oninput = () => { patch.emoji = custom.value.trim(); renderE(); };
  er.appendChild(custom); renderE();
  // colour
  const sw = $$('ssColor');
  const auto = document.createElement('button'); auto.className = 'sw auto' + (!patch.color ? ' on' : ''); auto.textContent = 'Auto'; auto.title = 'Use the category colour';
  auto.onclick = () => { patch.color = ''; [...sw.children].forEach(x => x.classList.remove('on')); auto.classList.add('on'); };
  sw.appendChild(auto);
  SWATCHES.forEach(c => { const b = document.createElement('button'); b.className = 'sw' + (patch.color === c ? ' on' : ''); b.style.background = c; b.onclick = () => { patch.color = c; [...sw.children].forEach(x => x.classList.remove('on')); b.classList.add('on'); }; sw.appendChild(b); });

  const preview = () => {
    const tmp = { ...s, volume: +vol.value, speed: +sp.value, trimStart: tS > 0.01 ? tS : 0, trimEnd: dur && tE < dur - 0.01 ? tE : 0, fx: patch.fx };
    engine.stop(); engine.play(tmp);
  };
  const res = await dialog({
    title: `${t('Sound settings')} · ${s.title}`, body: wrap,
    buttons: [{ label: t('Cancel'), value: () => null }, { label: t('Save'), primary: true, value: () => true }],
    onOpen: () => {
      $('dlg').querySelector('.panel').classList.add('wide');
      wrap.querySelector('.trim-h.l').onpointerdown = dragH('l');
      wrap.querySelector('.trim-h.r').onpointerdown = dragH('r');
      $$('ssPreview').onclick = preview;
      $$('ssTrimReset').onclick = () => { tS = 0; tE = dur; layoutTrim(); };
      layoutTrim(); drawTrim();
    }
  });
  $('dlg').querySelector('.panel').classList.remove('wide');
  if (!res) return;
  applyState(await api.updateSound(s.id, {
    volume: +vol.value, speed: +sp.value,
    trimStart: tS > 0.01 ? +tS.toFixed(2) : 0, trimEnd: dur && tE < dur - 0.01 ? +tE.toFixed(2) : 0,
    fx: patch.fx, emoji: patch.emoji, color: patch.color
  }));
  toast(t('Saved ✨'));
}

// ============================================================
// Boards: export / import
// ============================================================
async function exportBoard(catIds, name) {
  toast(t('Exporting…'));
  const r = await api.exportBoard({ catIds, name });
  if (r.canceled) return;
  if (r.error) return toast('Export failed: ' + r.error);
  toast(`Exported ${r.sounds} sounds 📦`);
}
async function importBoard(file) {
  const r = await api.importBoard(file);
  if (r.canceled) return;
  applyState(r);
  if (r.error) return toast('Import failed: ' + r.error);
  const rep = r.report;
  toast(`Imported “${rep.name}”: ${rep.sounds} sounds, ${rep.categories} new categories` + (rep.hotkeysDropped ? ` (${rep.hotkeysDropped} hotkeys skipped, you already use them)` : ''));
}

// ============================================================
// "+ Add sounds" menu
// ============================================================
function addMenu() {
  const r = $('btnAdd').getBoundingClientRect();
  showMenu(r.left, r.bottom + 6, [
    { icon: '📁', label: t('Files or videos from my PC…'), run: addSounds },
    cfg.showLinks !== false && { icon: '🔗', label: t('YouTube link…'), run: addLinkDialog },
    cfg.showSearch !== false && { icon: '🌐', label: t('Browse sound websites…'), run: () => openBrowser() },
    cfg.showSearch !== false && { icon: '🔍', label: t('Search Freesound (API key)…'), run: () => searchDialog() },
    cfg.showRecorder !== false && { icon: '🎙', label: t('Record a sound…'), run: recorderDialog }
  ]);
}

// ============================================================
// YouTube links (played live, no download)
// ============================================================
function openBrowser(q) {
  const c = curCat();
  api.openBrowser({ catId: c && !c.archived ? c.id : null, catName: c ? c.name : '', query: q || '' });
}

async function addLinkDialog() {
  const inp = document.createElement('input'); inp.className = 'text'; inp.placeholder = 'https://www.youtube.com/watch?v=…'; inp.spellcheck = false;
  const info = el('p', t('BunPad plays the video’s sound live inside itself, so Sonar sends it to your mic like any other sound. You can give it a hotkey too. Effects don’t work on links.'));
  info.className = 'muted small';
  const prev = document.createElement('div'); prev.className = 'link-prev';
  let timer;
  inp.oninput = () => {
    clearTimeout(timer);
    const v = inp.value.trim(); if (!v) { prev.textContent = ''; return; }
    timer = setTimeout(async () => {
      const r = await api.linkLookup(v);
      prev.className = 'link-prev ' + (r.ok ? 'ok' : 'bad');
      prev.textContent = r.ok ? '▶ ' + r.title + (r.author ? ' · ' + r.author : '') : r.reason === 'spotify' ? t('Spotify songs are copy-protected and can only play inside Spotify, sorry.') : t('That doesn’t look like a YouTube link.');
    }, 350);
  };
  const res = await dialog({ title: '🔗 ' + t('Add a YouTube link'), body: [inp, prev, info],
    buttons: [{ label: t('Cancel'), value: () => null }, { label: t('Add'), primary: true, value: () => inp.value.trim() || null }],
    onOpen: () => inp.focus() });
  if (!res) return;
  const r = await api.linkAdd({ url: res, catId: isSmart(activeCatId) || activeCatId === '_archived' ? null : activeCatId });
  if (r.linkError) { toast(r.linkError === 'spotify' ? t('Spotify songs are copy-protected and can only play inside Spotify, sorry.') : t('That doesn’t look like a YouTube link.')); return; }
  applyState(r);
  toast('🔗 ' + t('Added'));
}

// ============================================================
// Online sound search (Freesound)
// ============================================================
let previewAudio = null;
async function searchDialog(initial = '') {
  const wrap = document.createElement('div'); wrap.className = 'fsd';
  wrap.innerHTML = `<div class="fs-bar"><input class="text" id="fsQ" spellcheck="false"><button class="primary" id="fsGo"></button></div>
    <div class="fs-key hidden" id="fsKey"><p class="small"></p><div class="row gap"><input class="text" id="fsKeyIn" placeholder="API key"><button id="fsKeySave"></button></div></div>
    <div class="fs-res" id="fsRes"></div><div class="row"><button class="ghost-btn hidden" id="fsMore"></button></div>
    <p class="muted small fs-note"></p>`;
  const $$ = (id) => wrap.querySelector('#' + id);
  $$('fsQ').placeholder = t('airhorn, vine boom, bruh, laugh…'); $$('fsGo').textContent = t('Search');
  $$('fsMore').textContent = t('More results');
  wrap.querySelector('.fs-note').textContent = t('Sounds come from Freesound.org (Creative Commons). If a sound says CC BY, credit the creator when you share it.');
  const keyBox = $$('fsKey');
  keyBox.querySelector('p').innerHTML = '';
  keyBox.querySelector('p').append(t('Sound search needs a free Freesound API key (takes 1 minute):') + ' ', Object.assign(document.createElement('a'), { textContent: 'freesound.org/apiv2/apply', href: 'https://freesound.org/apiv2/apply', target: '_blank' }));
  $$('fsKeySave').textContent = t('Save key');
  let page = 1, q = '';
  const showKey = () => keyBox.classList.remove('hidden');
  const run = async (more = false) => {
    q = $$('fsQ').value.trim(); if (!q) return;
    if (!more) { page = 1; $$('fsRes').replaceChildren(el('p', t('Searching…'))); } else page++;
    const r = await api.fsSearch({ query: q, page });
    if (r.error === 'nokey' || r.error === 'badkey') { showKey(); $$('fsRes').replaceChildren(el('p', r.error === 'badkey' ? t('That API key didn’t work.') : '')); return; }
    if (r.error) { $$('fsRes').replaceChildren(el('p', t('Search failed') + ': ' + r.error)); return; }
    if (!more) $$('fsRes').replaceChildren();
    if (!r.results.length && !more) $$('fsRes').appendChild(el('p', t('No sounds found.')));
    for (const it of r.results) {
      const row = document.createElement('div'); row.className = 'fs-item';
      row.innerHTML = `<button class="icon fs-play">▶</button><div class="fs-info"><b></b><span class="muted small"></span></div><button class="fs-add"></button>`;
      row.querySelector('b').textContent = it.name;
      row.querySelector('.fs-info span').textContent = `${fmt(it.duration)} · ${it.user} · ${/zero/i.test(it.license) ? 'CC0' : /by-nc/i.test(it.license) ? 'CC BY-NC' : 'CC BY'}`;
      row.querySelector('.fs-add').textContent = '+ ' + t('Add');
      row.querySelector('.fs-play').onclick = () => {
        if (previewAudio) { previewAudio.pause(); if (previewAudio._row === row) { previewAudio = null; row.classList.remove('on'); return; } previewAudio._row.classList.remove('on'); }
        previewAudio = new Audio(it.preview); previewAudio._row = row; row.classList.add('on');
        previewAudio.volume = Math.min(1, cfg.volume ?? 1); previewAudio.play().catch(() => {});
        previewAudio.onended = () => row.classList.remove('on');
      };
      row.querySelector('.fs-add').onclick = async (e) => {
        e.target.disabled = true; e.target.textContent = '…';
        const res = await api.fsAdd({ item: it, catId: isSmart(activeCatId) || activeCatId === '_archived' ? null : activeCatId });
        if (res.error) { e.target.textContent = '✕'; toast(res.error); return; }
        applyState(res); e.target.textContent = '✓ ' + t('Added');
      };
      $$('fsRes').appendChild(row);
    }
    $$('fsMore').classList.toggle('hidden', !r.next);
  };
  await dialog({ title: '🔍 ' + t('Search online sounds'), body: wrap, buttons: [{ label: t('Done'), primary: true, value: () => true }],
    onOpen: () => {
      $('dlg').querySelector('.panel').classList.add('wide');
      $$('fsGo').onclick = () => run(false);
      $$('fsQ').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); run(false); } };
      $$('fsMore').onclick = () => run(true);
      $$('fsKeySave').onclick = async () => { await save({ freesoundKey: $$('fsKeyIn').value.trim() }); keyBox.classList.add('hidden'); run(false); };
      if (!cfg.freesoundKey) showKey();
      if (initial) { $$('fsQ').value = initial; if (cfg.freesoundKey) run(false); }
      $$('fsQ').focus();
    } });
  $('dlg').querySelector('.panel').classList.remove('wide');
  if (previewAudio) { previewAudio.pause(); previewAudio = null; }
}

// ============================================================
// Recorder: mic or PC audio -> trim -> save as a sound
// ============================================================
async function recorderDialog() {
  await loadDevices();
  const wrap = document.createElement('div'); wrap.className = 'rec';
  wrap.innerHTML = `<div class="grid"><label></label><select id="recSrc"></select></div>
    <div class="rec-stage"><button class="rec-btn" id="recBtn"><span></span></button><div class="rec-meter"><div id="recLvl"></div></div><div class="rec-time" id="recTime">0:00</div></div>
    <div class="hidden" id="recEdit"><div class="trim" id="recTrim"><canvas></canvas><div class="trim-shade l"></div><div class="trim-shade r"></div><div class="trim-h l"></div><div class="trim-h r"></div></div>
      <div class="row gap ss-trimrow"><span class="muted small" id="recTrimTxt"></span><span class="grow"></span><button id="recPlay">▶ ${t('Preview')}</button><button id="recAgain" class="ghost-btn">${t('Record again')}</button></div>
      <div class="grid"><label>${t('Name')}</label><input class="text" id="recName"></div></div>`;
  const $$ = (id) => wrap.querySelector('#' + id);
  wrap.querySelector('.grid label').textContent = t('Record from');
  const src = $$('recSrc');
  src.add(new Option('🖥 ' + t('PC audio (everything you hear)'), '__pc'));
  devices.inputs.forEach(d => src.add(new Option('🎤 ' + d.label, d.deviceId)));
  let rec = null, stream = null, chunks = [], started = 0, raf = 0, blob = null, buf = null, tS = 0, tE = 0, prevEl = null, ctx = null;
  const stopAll = () => { cancelAnimationFrame(raf); if (stream) stream.getTracks().forEach(x => x.stop()); stream = null; if (ctx) ctx.close().catch(() => {}); ctx = null; };
  const layout = () => {
    const d = buf ? buf.duration : 0; if (!d) return;
    const T = $$('recTrim');
    T.querySelector('.trim-h.l').style.left = tS / d * 100 + '%'; T.querySelector('.trim-h.r').style.left = tE / d * 100 + '%';
    T.querySelector('.trim-shade.l').style.width = tS / d * 100 + '%'; T.querySelector('.trim-shade.r').style.left = tE / d * 100 + '%';
    $$('recTrimTxt').textContent = `${fmt(tS)} → ${fmt(tE)}  (${(tE - tS).toFixed(1)}s)`;
  };
  const drawBuf = () => {
    const cv = $$('recTrim').querySelector('canvas'), w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext('2d'); g.scale(dpr, dpr);
    g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--pink').trim();
    const data = buf.getChannelData(0), bars = Math.floor(w / 3), step = Math.floor(data.length / bars);
    for (let i = 0; i < bars; i++) { let m = 0; for (let j = i * step; j < (i + 1) * step; j += 8) m = Math.max(m, Math.abs(data[j])); const bh = Math.max(2, Math.min(1, m * 1.4) * (h - 4)); g.fillRect(i * 3, (h - bh) / 2, 2, bh); }
  };
  const drag = (which) => (e) => {
    const rect = $$('recTrim').getBoundingClientRect(), d = buf.duration;
    const move = (ev) => { const v = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)) * d; if (which === 'l') tS = Math.min(v, tE - 0.05); else tE = Math.max(v, tS + 0.05); layout(); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); e.preventDefault();
  };
  const startRec = async () => {
    try {
      if (src.value === '__pc') {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
        stream.getVideoTracks().forEach(x => { x.stop(); stream.removeTrack(x); });
        if (!stream.getAudioTracks().length) throw new Error(t('No PC audio available'));
      } else stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: src.value }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) { toast(t('Couldn’t start recording') + ': ' + (e.message || e.name)); return; }
    chunks = []; rec = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 192000 });
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      stopAll();
      blob = new Blob(chunks, { type: 'audio/webm' });
      try { const ac = new AudioContext(); buf = await ac.decodeAudioData(await blob.arrayBuffer()); ac.close(); } catch { buf = null; }
      if (!buf) { toast(t('Recording was empty')); return; }
      tS = 0; tE = buf.duration;
      $$('recEdit').classList.remove('hidden'); wrap.querySelector('.rec-stage').classList.add('done');
      $$('recName').value = (src.value === '__pc' ? t('PC clip') : t('Recording')) + ' ' + new Date().toTimeString().slice(0, 5).replace(':', 'h');
      drawBuf(); layout();
    };
    rec.start(250); started = performance.now();
    $$('recBtn').classList.add('on'); src.disabled = true;
    // level meter + timer
    ctx = new AudioContext(); const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an);
    const d = new Float32Array(an.fftSize);
    const loop = () => { an.getFloatTimeDomainData(d); let m = 0; for (const x of d) m = Math.max(m, Math.abs(x)); $$('recLvl').style.width = Math.min(100, m * 140) + '%'; $$('recTime').textContent = fmt((performance.now() - started) / 1000); raf = requestAnimationFrame(loop); };
    loop();
  };
  const stopRec = () => { if (rec && rec.state !== 'inactive') rec.stop(); $$('recBtn').classList.remove('on'); src.disabled = false; };
  const res = await dialog({ title: '🎙 ' + t('Record a sound'), body: wrap,
    buttons: [{ label: t('Cancel'), value: () => null }, { label: t('Save sound'), primary: true, value: () => (blob && buf ? true : null) }],
    onOpen: () => {
      $('dlg').querySelector('.panel').classList.add('wide');
      $$('recBtn').onclick = () => (rec && rec.state === 'recording') ? stopRec() : startRec();
      $$('recAgain').onclick = () => { blob = null; buf = null; $$('recEdit').classList.add('hidden'); wrap.querySelector('.rec-stage').classList.remove('done'); $$('recTime').textContent = '0:00'; };
      $$('recPlay').onclick = () => { if (prevEl) prevEl.pause(); prevEl = new Audio(URL.createObjectURL(blob)); prevEl.currentTime = tS; prevEl.play(); const stopAt = () => { if (prevEl && prevEl.currentTime >= tE) prevEl.pause(); else if (prevEl && !prevEl.paused) requestAnimationFrame(stopAt); }; stopAt(); };
      wrap.querySelector('.trim-h.l').onpointerdown = (e) => buf && drag('l')(e);
      wrap.querySelector('.trim-h.r').onpointerdown = (e) => buf && drag('r')(e);
    } });
  $('dlg').querySelector('.panel').classList.remove('wide');
  stopRec(); stopAll(); if (prevEl) prevEl.pause();
  if (!res) return;
  const r = await api.saveRecording({ data: await blob.arrayBuffer(), title: $$('recName').value.trim() || t('Recording'),
    trimStart: tS > 0.02 ? +tS.toFixed(2) : 0, trimEnd: tE < buf.duration - 0.02 ? +tE.toFixed(2) : 0,
    catId: isSmart(activeCatId) || activeCatId === '_archived' ? null : activeCatId });
  applyState(r);
  toast(r.error ? t('Couldn’t save') + ': ' + r.error : '🎙 ' + t('Saved ✨'));
}

// ============================================================
// Phone remote
// ============================================================
let remoteState = { running: false };
async function renderRemote() {
  remoteState = await api.remoteInfo();
  $('chkRemote').checked = !!remoteState.running;
  $('fsKeySet').value = cfg.freesoundKey || '';
  $('remoteBox').classList.toggle('hidden', !remoteState.running);
  if (remoteState.running) {
    $('remoteQr').src = remoteState.qr || '';
    $('remoteUrl').textContent = remoteState.url || t('No Wi-Fi network found');
  }
}
// what the phone sees: sounds, categories, effects (sent whenever the board changes)
function pushRemoteBoard() {
  if (!remoteState.running && !cfg.remoteEnabled) return;
  api.remoteBoard({
    sounds: sounds.filter(s => !s.archived).map(s => ({ id: s.id, title: s.title, emoji: s.emoji, fav: s.fav, color: s.color || soundColor(s) })),
    categories: categories.filter(c => !c.archived).map(c => ({ id: c.id, name: c.name, ids: c.ids.map(i => sounds[i]?.id).filter(Boolean) })),
    fx: FX_DEFS.filter(d => !(cfg.fxHidden || []).includes(d.id)).map(d => ({ id: d.id, icon: d.icon, label: t(d.label) }))
  });
}
function pushRemoteStatus() {
  const v = engine.lead();
  api.remoteStatus({ playing: v ? v.sound.title : '', fx: [...fxActive], hotkeysOn: cfg.hotkeysEnabled !== false });
}
function setupPhase4() {
  $('btnAdd').onclick = (e) => { e.stopPropagation(); addMenu(); };
  $('btnOnline').onclick = () => openBrowser();
  $('btnSort').onclick = (e) => { e.stopPropagation(); sortMenu(); };
  document.querySelectorAll('#listHead .sortable').forEach(h => h.onclick = () => {
    const pair = { name: ['name', 'name-desc'], long: ['long', 'short'], new: ['new', 'old'] }[h.dataset.sort];
    const by = cfg.sortBy || 'default';
    setSort(by === pair[0] ? pair[1] : by === pair[1] ? 'default' : pair[0]);
  });
  api.onStatePush((st) => applyState(st));
  renderSort();
  api.onLinkProgress((d) => {
    if (!linkVoice || linkVoice.sound.id !== d.id) return;
    const el = linkVoice.mix;
    if (d.needsUser) { toast(t('YouTube wants you to accept its cookie notice once. A window opened, accept it and the sound starts.')); return; }
    if (d.ended) { engine.drop(linkVoice); return; }
    el._t = d.t; if (d.d) el._d = d.d; el._paused = d.paused;
  });
  api.onRemote(async (d) => {
    if (d.action === 'play') { const i = idxOf(d.id); if (i >= 0) { engine.play(sounds[i]); ui.select(i, false); } }
    else if (d.action === 'stop') engine.stop();
    else if (d.action === 'fx') toggleFx(d.id);
    else if (d.action === 'clearfx') { fxActive.clear(); engine.setFx(); renderFx(); }
    else if (d.action === 'hotkeys') { await save({ hotkeysEnabled: cfg.hotkeysEnabled === false }); }
    pushRemoteStatus();
  });
  $('fsKeySetBtn').onclick = async () => { await save({ freesoundKey: $('fsKeySet').value.trim() }); toast(t('Saved ✨')); };
  $('chkRemote').onchange = async (e) => { remoteState = await api.remoteSet(e.target.checked); await save({ remoteEnabled: e.target.checked }); pushRemoteBoard(); renderRemote(); };
  $('remoteNew').onclick = async () => { remoteState = await api.remoteNewLink(); renderRemote(); toast(t('New link made. Old phone links stop working.')); };
  $('remoteCopy').onclick = () => { navigator.clipboard.writeText(remoteState.url || ''); toast(t('Link copied')); };
  setInterval(pushRemoteStatus, 1500);
  api.remoteInfo().then(r => { remoteState = r; pushRemoteBoard(); });
}

function applyState(s) {
  if (!s || !s.list) return;
  const selId = sounds[selected]?.id;
  state = s; cfg = s.config; sounds = s.list.sounds || []; categories = s.list.categories || [];
  if (activeCatId && !isSmart(activeCatId) && activeCatId !== '_archived' && !categories.some(c => c.id === activeCatId)) activeCatId = null;
  selected = selId ? idxOf(selId) : -1;
  ui.categories(); ui.rows(); ui.status(); ui.nowPlaying();
  renderFx(); renderHkSwitch(); applyTheme(cfg, s.bgUrl); applyFeatures(); pushRemoteBoard();
  if (!$('settings').classList.contains('hidden')) renderSettings();
  if (s.error) toast('Something went wrong: ' + s.error);
  clearTimeout(applyState.t); applyState.t = setTimeout(fillDurations, 400);
}

// ============================================================
// wiring
// ============================================================
async function init() {
  applyState(await api.getState());
  await setLanguage();
  topVolumes();
  if (state.needsSetup) showSetup(false);

  await loadDevices();
  if (cfg.outputMode === 'mix') { const picks = autoPickDevices(); if (Object.keys(picks).length) await save(picks); }
  ui.audioStatus(await engine.startMic());
  navigator.mediaDevices.addEventListener('devicechange', async () => { await loadDevices(); ui.audioStatus(await engine.startMic()); if (!$('settings').classList.contains('hidden')) renderSettings(); });

  api.onHotkey((d) => {
    if (d.type === 'play') { const i = idxOf(d.id); if (i >= 0) { onPlayHotkey(i); ui.select(i, false); } }
    else if (d.type === 'stop') engine.stop();
    else if (d.type === 'pause') engine.togglePause();
    else if (d.type === 'fx') toggleFx(d.id);
    else if (d.type === 'toggled') { applyState(d.state); toast(d.enabled ? '⌨ Hotkeys on' : '⌨ Hotkeys off'); }
  });
  api.onImportProgress(({ done, total, title }) => {
    $('impFill').style.width = (done / total * 100) + '%';
    $('impText').textContent = `${done} / ${total} · ${title}`;
  });

  // setup screen
  $('btnImport').onclick = runImport;
  $('btnFresh').onclick = async () => { applyState(await api.startFresh()); $('setup').classList.add('hidden'); };
  $('btnSetupClose').onclick = () => $('setup').classList.add('hidden');
  $('btnOtherSpl').onclick = async () => { await api.pickSpl(); showSetup(!state.needsSetup); };
  $('btnDone').onclick = () => $('setup').classList.add('hidden');

  // list
  const rows = $('rows');
  rows.addEventListener('click', (e) => {
    const r = e.target.closest('[data-i]'); if (!r) return;
    ui.select(+r.dataset.i, false);
    if (e.target.dataset.act === 'hotkey') setSoundHotkey(sounds[+r.dataset.i]);
    else if (r.classList.contains('tile')) engine.play(sounds[+r.dataset.i]);   // grid: one click plays
  });
  rows.addEventListener('dblclick', (e) => { if (e.target.closest('button')) return; const r = e.target.closest('.row-item'); if (r) engine.play(sounds[+r.dataset.i]); });
  rows.addEventListener('contextmenu', (e) => {
    const r = e.target.closest('[data-i]'); if (!r) return;
    e.preventDefault(); ui.select(+r.dataset.i, false);
    soundMenu(+r.dataset.i, e.clientX, e.clientY);
  });
  document.addEventListener('mousedown', (e) => { if (!e.target.closest('#ctx')) hideMenu(); });
  window.addEventListener('blur', hideMenu);

  $('btnAdd').onclick = addSounds;   // replaced by the add menu in setupPhase4
  $('fxClear').onclick = () => { fxActive.clear(); engine.setFx(); renderFx(); };
  $('btnHk').onclick = async () => { await save({ hotkeysEnabled: cfg.hotkeysEnabled === false }); toast(cfg.hotkeysEnabled ? '⌨ Hotkeys on' : '⌨ Hotkeys off'); };
  setupSeek();
  setupPhase1();
  setupPhase3();
  setupPhase4();
  // effects bar: mouse wheel scrolls sideways, arrows scroll a page
  $('fxChips').addEventListener('wheel', (e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); $('fxChips').scrollLeft += e.deltaY; } }, { passive: false });
  $('fxLeft').onclick = () => $('fxChips').scrollLeft -= 300;
  $('fxRight').onclick = () => $('fxChips').scrollLeft += 300;
  renderSpeed();
  $('viewList').onclick = () => save({ viewMode: 'list' }).then(() => ui.rows());
  $('viewGrid').onclick = () => save({ viewMode: 'grid' }).then(() => ui.rows());
  $('btnExport').onclick = () => exportBoard(null, 'My BunPad board');
  $('btnImportBoard').onclick = () => importBoard();
  api.onAddProgress(({ done, total, name }) => {
    if (done >= total) { clearTimeout(toastTimer); $('toast').classList.add('hidden'); return; }
    const t = $('toast'); t.textContent = `⏳ Adding ${done + 1} / ${total} · ${name}`; t.classList.remove('hidden'); clearTimeout(toastTimer);
  });
  setupDrop();

  const modalOpen = () => ['settings', 'dlg', 'setup'].some(id => !$(id).classList.contains('hidden'));
  document.addEventListener('keydown', (e) => {
    if (recording) return;
    if (!$('dlg').classList.contains('hidden') || !$('setup').classList.contains('hidden')) return;
    if (e.key === 'Escape') { hideMenu(); if (!$('settings').classList.contains('hidden')) $('settings').classList.add('hidden'); else engine.stop(); return; }
    if (modalOpen()) return;
    const typing = e.target.tagName === 'INPUT' && e.target.type !== 'range';
    if (typing && !['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!visible.length) return;
      let p = visible.indexOf(selected);
      p = e.key === 'ArrowDown' ? Math.min(visible.length - 1, p + 1) : Math.max(0, p - 1);
      ui.select(visible[p]); if (e.target.id === 'search') rows.focus();
    }
    if (e.key === 'Enter' && selected >= 0) { e.preventDefault(); engine.play(sounds[selected]); }
    if (e.key === 'F2' && selected >= 0) { e.preventDefault(); renameSound(sounds[selected]); }
    if ((e.key === 's' || e.key === 'S') && !e.ctrlKey && !typing && selected >= 0) { e.preventDefault(); soundSettings(sounds[selected]); }
    if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !typing && selected >= 0) { e.preventDefault(); const s = sounds[selected]; api.updateSound(s.id, { fav: !s.fav }).then(applyState); }
    if (e.key === 'Delete' && selected >= 0 && !typing) { e.preventDefault(); deleteSound(sounds[selected]); }
  });

  $('search').addEventListener('input', (e) => { query = e.target.value; ui.rows(); });

  $('btnPlay').onclick = () => { if (engine.paused) engine.togglePause(); else if (selected >= 0) engine.play(sounds[selected]); };
  $('btnPause').onclick = () => engine.togglePause();
  $('btnStop').onclick = () => engine.stop();
  $('volMain').oninput = (e) => { cfg.volume = +e.target.value; engine.setVolumes(); };
  $('volMain').onchange = (e) => save({ volume: +e.target.value });
  $('volSound').oninput = (e) => { cfg.soundVolume = +e.target.value; engine.setVolumes(); };
  $('volSound').onchange = (e) => save({ soundVolume: +e.target.value });
  $('volMonitor').oninput = (e) => { cfg.monitorVolume = +e.target.value; engine.setVolumes(); };
  $('volMonitor').onchange = (e) => save({ monitorVolume: +e.target.value });

  // settings
  $('btnSettings').onclick = async () => { await loadDevices(); renderSettings(); $('settings').classList.remove('hidden'); };
  $('stHotkeys').onclick = $('btnSettings').onclick;
  $('closeSettings').onclick = () => $('settings').classList.add('hidden');
  $('settings').addEventListener('mousedown', (e) => { if (e.target.id === 'settings') $('settings').classList.add('hidden'); });
  $('openLib').onclick = () => api.openLibrary();
  $('reimport').onclick = () => { $('settings').classList.add('hidden'); showSetup(true); };
  const setMode = async (m) => { engine.resetChains(); await save({ outputMode: m }, { restartMic: true }); topVolumes(); };
  $('modeSingle').onchange = () => setMode('single');
  $('modeMix').onchange = () => setMode('mix');
  $('selOut').onchange = (e) => { engine.resetChains(); save({ outputId: e.target.value }); ui.audioStatus('off'); };
  $('selMic').onchange = (e) => save({ micInputId: e.target.value }, { restartMic: true });
  $('selMix').onchange = (e) => { engine.resetChains(); save({ mixOutputId: e.target.value }, { restartMic: true }); };
  $('selMon').onchange = (e) => { engine.resetChains(); save({ monitorOutputId: e.target.value }); };
  $('chkPass').onchange = (e) => save({ micPassthrough: e.target.checked }, { restartMic: true });
  $('chkMon').onchange = (e) => save({ monitorEnabled: e.target.checked });
  $('chkOverlap').onchange = (e) => save({ overlap: e.target.checked });
  $('chkSpam').onchange = (e) => save({ holdSpam: e.target.checked });
  $('spamSpeed').oninput = (e) => { $('spamSpeedVal').textContent = e.target.value + ' ms'; };
  $('spamSpeed').onchange = (e) => save({ spamInterval: +e.target.value });
  $('spamMax').oninput = (e) => { $('spamMaxVal').textContent = e.target.value; };
  $('spamMax').onchange = (e) => save({ spamMax: +e.target.value });
  $('volMic').oninput = (e) => { cfg.micVolume = +e.target.value; engine.setVolumes(); };
  $('volMic').onchange = (e) => save({ micVolume: +e.target.value });
  document.querySelectorAll('.hk').forEach(b => b.onclick = () => startRecord(b));
  document.querySelectorAll('.clear').forEach(b => b.onclick = () => save({ [b.dataset.clear]: '' }));

  requestAnimationFrame(tick);
}

init().catch(e => { console.error(e); toast('Startup error: ' + e.message); });
