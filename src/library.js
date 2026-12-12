// BunPad's own sound library: <libraryDir>/library.json + <libraryDir>/Sounds/
// Soundpad's file is only read once, during import.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { toLabel } = require('./spl');

const AUDIO_EXT = ['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'weba'];
// these get their audio pulled out with ffmpeg (videos + audio formats Chromium can't play)
const CONVERT_EXT = ['mp4', 'm4v', 'mkv', 'mov', 'avi', 'webm', 'flv', 'wmv', '3gp', 'ts', 'mts', 'mpg', 'mpeg', 'ogv',
  'wma', 'aiff', 'aif', 'amr', 'ac3', 'ape', 'caf', 'mka', 'dts', 'au'];
const ALL_EXT = [...AUDIO_EXT, ...CONVERT_EXT];
// per-sound settings that can be changed from the app
const SOUND_FIELDS = ['fav', 'archived', 'volume', 'trimStart', 'trimEnd', 'fx', 'speed', 'emoji', 'color', 'artist', 'tag'];
const newId = () => crypto.randomUUID().slice(0, 12);
const today = () => new Date().toISOString().slice(0, 10);

class Library {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'library.json');
    this.soundsDir = path.join(dir, 'Sounds');
    this.data = null;
  }

  exists() { return fs.existsSync(this.file); }

  load() {
    if (!this.exists()) { this.data = null; return null; }
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      // corrupted file: fall back to the last good backup
      const bak = this.file + '.bak';
      if (fs.existsSync(bak)) this.data = JSON.parse(fs.readFileSync(bak, 'utf8'));
      else throw e;
    }
    this.data.sounds ||= []; this.data.categories ||= [];
    return this.data;
  }

  create() {
    this.data = { version: 1, createdAt: new Date().toISOString(), sounds: [], categories: [] };
    this.save();
    return this.data;
  }

  save() {
    fs.mkdirSync(this.soundsDir, { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    if (fs.existsSync(this.file)) fs.copyFileSync(this.file, this.file + '.bak');
    fs.renameSync(tmp, this.file);
  }

  // absolute path of a sound's audio file ('' for link sounds)
  abs(s) { if (!s.file) return ''; return path.isAbsolute(s.file) || /^[A-Za-z]:[\\/]/.test(s.file) ? s.file : path.join(this.soundsDir, s.file); }

  sound(id) { return this.data.sounds.find(s => s.id === id); }
  category(id) { return this.data.categories.find(c => c.id === id); }

  // copy a file into Sounds/, never overwriting; returns the stored (relative) name
  async copyIn(src) {
    fs.mkdirSync(this.soundsDir, { recursive: true });
    const ext = path.extname(src);
    const base = path.basename(src, ext).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'sound';
    let name = base + ext, n = 2;
    while (fs.existsSync(path.join(this.soundsDir, name))) name = `${base} (${n++})${ext}`;
    await fs.promises.copyFile(src, path.join(this.soundsDir, name));
    return name;
  }

  hotkeyOwner(acc, exceptId) {
    if (!acc) return null;
    return this.data.sounds.find(s => s.accelerator === acc && s.id !== exceptId) || null;
  }

  // ---------- import from Soundpad (one time) ----------
  // spl = output of parseSpl(); copy = copy audio files into Sounds/
  async importSoundpad(spl, { copy = true, onProgress = () => {} } = {}) {
    if (!this.data) this.create();
    const byOrigin = new Map(this.data.sounds.filter(s => s.origin).map(s => [s.origin.toLowerCase(), s]));
    const idByIndex = [];
    const report = { added: 0, skipped: 0, duplicates: 0, missing: 0, copied: 0, hotkeys: 0, categories: 0 };
    const fresh = new Set();
    const total = spl.sounds.length;

    for (let i = 0; i < total; i++) {
      const s = spl.sounds[i];
      const key = (s.url || '').toLowerCase();
      const existing = key && byOrigin.get(key);
      if (existing) {
        idByIndex[i] = existing.id;
        if (fresh.has(existing)) report.duplicates++; else report.skipped++;
        onProgress(i + 1, total, s.title); continue;
      }

      const there = !!s.url && fs.existsSync(s.url);
      let file = s.url;
      if (copy && there) {
        try { file = await this.copyIn(s.url); report.copied++; }
        catch (e) { file = s.url; }
      }
      if (!there) report.missing++;

      let accelerator = s.accelerator || '';
      if (accelerator && this.hotkeyOwner(accelerator)) accelerator = ''; // keep hotkeys you already set in BunPad
      if (accelerator) report.hotkeys++;

      const entry = {
        id: newId(), file, title: s.title, artist: s.artist || '', tag: s.tag || '',
        duration: s.duration || '', durationSec: s.durationSec || 0,
        addedOn: s.addedOn || today(), accelerator, origin: s.url || ''
      };
      this.data.sounds.push(entry);
      if (key) { byOrigin.set(key, entry); fresh.add(entry); }
      idByIndex[i] = entry.id;
      report.added++;
      onProgress(i + 1, total, s.title);
    }

    for (const c of spl.categories) {
      const ids = c.ids.map(i => idByIndex[i]).filter(Boolean);
      let cat = this.data.categories.find(x => x.name.toLowerCase() === c.name.toLowerCase());
      if (!cat) {
        cat = { id: newId(), name: c.name, color: c.color || null, letter: c.letter || c.name.charAt(0), ids: [] };
        this.data.categories.push(cat);
        report.categories++;
      }
      for (const id of ids) if (!cat.ids.includes(id)) cat.ids.push(id);
    }
    this.data.importedFrom = { soundpad: true, at: new Date().toISOString() };
    this.save();
    return report;
  }

  // ---------- editing ----------
  // convert(src, soundsDir) -> stored file name (used for videos); onProgress(done, total, name)
  async addFiles(paths, catId, { convert, onProgress = () => {} } = {}) {
    if (!this.data) this.create();
    const added = [], failed = [];
    const list = paths.filter(p => ALL_EXT.includes(path.extname(p).slice(1).toLowerCase()));
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const ext = path.extname(p).slice(1).toLowerCase();
      onProgress(i, list.length, path.basename(p));
      try {
        let file;
        if (CONVERT_EXT.includes(ext)) {
          if (!convert) { failed.push(path.basename(p)); continue; }
          fs.mkdirSync(this.soundsDir, { recursive: true });
          file = await convert(p, this.soundsDir);
          if (!file) { failed.push(path.basename(p)); continue; }
        } else file = await this.copyIn(p);
        const entry = { id: newId(), file, title: path.basename(p, path.extname(p)), artist: '', tag: '',
          duration: '', durationSec: 0, addedOn: today(), accelerator: '', origin: '' };
        this.data.sounds.push(entry);
        added.push(entry.id);
      } catch (e) { console.error('add failed', p, e); failed.push(path.basename(p)); }
    }
    onProgress(list.length, list.length, '');
    const cat = catId && this.category(catId);
    if (cat) cat.ids.push(...added);
    if (added.length) this.save();
    this.lastFailed = failed;
    return added;
  }

  // unique file name inside Sounds/ (for converters)
  uniqueName(base, ext) {
    base = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'sound';
    let name = base + ext, n = 2;
    while (fs.existsSync(path.join(this.soundsDir, name))) name = `${base} (${n++})${ext}`;
    return name;
  }

  // a finished file already inside Sounds/ (recordings, downloads)
  addEntry(fields, catId) {
    if (!this.data) this.create();
    const entry = { id: newId(), file: '', title: 'Sound', artist: '', tag: '', duration: '', durationSec: 0, addedOn: today(), accelerator: '', origin: '', ...fields };
    this.data.sounds.push(entry);
    const cat = catId && this.category(catId);
    if (cat) cat.ids.push(entry.id);
    this.save();
    return entry.id;
  }

  // YouTube link sounds: no file, played live
  addLink({ url, title, author }, catId) {
    return this.addEntry({ file: '', link: url, title: title || url, artist: author || '', tag: 'YouTube' }, catId);
  }

  markPlayed(id) {
    const s = this.sound(id); if (!s) return;
    s.plays = (s.plays || 0) + 1;
    s.lastPlayed = Date.now();
  }

  updateSound(id, patch) {
    const s = this.sound(id); if (!s) return;
    for (const k of SOUND_FIELDS) if (k in patch) {
      const v = patch[k];
      if (v === null || v === '' || (Array.isArray(v) && !v.length) || (k === 'volume' && v === 1) || (k === 'speed' && v === 1) || v === false) delete s[k];
      else s[k] = v;
    }
    if ('title' in patch) s.title = String(patch.title).trim() || s.title;
    if ('accelerator' in patch) {
      const acc = patch.accelerator || '';
      const other = this.hotkeyOwner(acc, id);
      if (other) other.accelerator = ''; // a hotkey can only belong to one sound
      s.accelerator = acc;
    }
    if ('durationSec' in patch) {
      s.durationSec = Math.round(patch.durationSec);
      const m = Math.floor(s.durationSec / 60), x = s.durationSec % 60;
      s.duration = `${m}:${String(x).padStart(2, '0')}`;
    }
    this.save();
  }

  deleteSounds(ids, { deleteFiles = true } = {}) {
    const set = new Set(ids);
    for (const s of this.data.sounds.filter(s => set.has(s.id))) {
      // only ever delete files BunPad copied into its own Sounds folder
      if (deleteFiles && s.file && !path.isAbsolute(s.file) && !/^[A-Za-z]:[\\/]/.test(s.file)) {
        try { fs.unlinkSync(path.join(this.soundsDir, s.file)); } catch {}
      }
    }
    this.data.sounds = this.data.sounds.filter(s => !set.has(s.id));
    for (const c of this.data.categories) c.ids = c.ids.filter(i => !set.has(i));
    this.save();
  }

  setSoundCategories(id, catIds) {
    const want = new Set(catIds);
    for (const c of this.data.categories) {
      const has = c.ids.includes(id);
      if (want.has(c.id) && !has) c.ids.push(id);
      if (!want.has(c.id) && has) c.ids = c.ids.filter(x => x !== id);
    }
    this.save();
  }

  createCategory({ name, color }) {
    if (!this.data) this.create();
    const c = { id: newId(), name: String(name).trim() || 'New category', color: color || null, letter: '', ids: [] };
    c.letter = c.name.charAt(0);
    this.data.categories.push(c);
    this.save();
    return c.id;
  }

  updateCategory(id, patch) {
    const c = this.category(id); if (!c) return;
    if ('name' in patch && String(patch.name).trim()) { c.name = String(patch.name).trim(); c.letter = c.name.charAt(0); }
    if ('color' in patch) c.color = patch.color || null;
    if ('archived' in patch) { if (patch.archived) c.archived = true; else delete c.archived; }
    this.save();
  }

  deleteCategory(id) {
    this.data.categories = this.data.categories.filter(c => c.id !== id);
    this.save();
  }

  moveCategory(id, dir) {
    const i = this.data.categories.findIndex(c => c.id === id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= this.data.categories.length) return;
    const arr = this.data.categories; [arr[i], arr[j]] = [arr[j], arr[i]];
    this.save();
  }

  // ---------- what the window gets ----------
  toList(pathToFileURL) {
    const d = this.data || { sounds: [], categories: [] };
    const indexOf = new Map();
    const sounds = d.sounds.map((s, i) => {
      indexOf.set(s.id, i);
      const abs = this.abs(s);
      return {
        index: i, id: s.id, url: s.link || abs, fileUrl: s.link ? '' : pathToFileURL(abs).href, exists: s.link ? true : (!!abs && fs.existsSync(abs)), link: s.link || '',
        title: s.title, artist: s.artist, tag: s.tag, duration: s.duration, durationSec: s.durationSec,
        addedOn: s.addedOn, accelerator: s.accelerator || null, hotkeyLabel: toLabel(s.accelerator || ''),
        fav: !!s.fav, archived: !!s.archived, plays: s.plays || 0, lastPlayed: s.lastPlayed || 0,
        volume: s.volume ?? 1, trimStart: s.trimStart || 0, trimEnd: s.trimEnd || 0, fx: s.fx || [], speed: s.speed || 1,
        emoji: s.emoji || '', color: s.color || ''
      };
    });
    const categories = d.categories.map(c => ({
      id: c.id, name: c.name, color: c.color, letter: c.letter || c.name.charAt(0), depth: 0, archived: !!c.archived,
      ids: c.ids.map(id => indexOf.get(id)).filter(i => i != null)
    }));
    return { found: !!this.data, path: this.dir, sounds, categories };
  }
}

module.exports = { Library, AUDIO_EXT, CONVERT_EXT, ALL_EXT };
