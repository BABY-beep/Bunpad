// .bunpad board files: a zip with board.json + the audio files. Streams, so big boards don't eat RAM.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const yazl = require('yazl');
const yauzl = require('yauzl');

const newId = () => crypto.randomUUID().slice(0, 12);

// catIds = null -> whole library (archived stuff included), else only these categories
function exportBoard(lib, outFile, { catIds = null, name = 'My board' } = {}) {
  return new Promise((resolve, reject) => {
    const d = lib.data;
    const cats = catIds ? d.categories.filter(c => catIds.includes(c.id)) : d.categories;
    const wanted = catIds ? new Set(cats.flatMap(c => c.ids)) : new Set(d.sounds.map(s => s.id));
    const sounds = d.sounds.filter(s => wanted.has(s.id));
    const zip = new yazl.ZipFile();
    const used = new Set();
    const outSounds = [];
    for (const s of sounds) {
      if (s.link) { const { origin, plays, lastPlayed, ...rest } = s; outSounds.push({ ...rest, file: '' }); continue; }
      const abs = lib.abs(s);
      if (!abs || !fs.existsSync(abs)) continue;
      let fname = path.basename(abs), n = 2;
      while (used.has(fname.toLowerCase())) fname = path.basename(abs, path.extname(abs)) + ` (${n++})` + path.extname(abs);
      used.add(fname.toLowerCase());
      zip.addFile(abs, 'sounds/' + fname, { compress: false });   // audio is already compressed
      const { file, origin, plays, lastPlayed, ...rest } = s;
      outSounds.push({ ...rest, file: fname });
    }
    const board = {
      bunpad: 1, name, exportedAt: new Date().toISOString(),
      sounds: outSounds,
      categories: cats.map(c => ({ id: c.id, name: c.name, color: c.color, letter: c.letter, archived: c.archived, ids: c.ids.filter(id => outSounds.some(s => s.id === id)) }))
    };
    zip.addBuffer(Buffer.from(JSON.stringify(board, null, 2)), 'board.json');
    zip.end();
    const out = fs.createWriteStream(outFile);
    zip.outputStream.pipe(out).on('close', () => resolve({ sounds: outSounds.length, categories: board.categories.length })).on('error', reject);
  });
}

function openZip(file) {
  return new Promise((res, rej) => yauzl.open(file, { lazyEntries: true, autoClose: false }, (e, z) => e ? rej(e) : res(z)));
}
function readEntries(zip) {
  return new Promise((res, rej) => {
    const list = [];
    zip.on('entry', (e) => { list.push(e); zip.readEntry(); });
    zip.on('end', () => res(list));
    zip.on('error', rej);
    zip.readEntry();
  });
}
function entryStream(zip, entry) { return new Promise((res, rej) => zip.openReadStream(entry, (e, s) => e ? rej(e) : res(s))); }
async function entryBuffer(zip, entry) {
  const s = await entryStream(zip, entry); const chunks = [];
  for await (const c of s) chunks.push(c);
  return Buffer.concat(chunks);
}

// merges a board into the library; hotkeys that clash with yours are dropped
async function importBoard(lib, file, { onProgress = () => {} } = {}) {
  if (!lib.data) lib.create();
  const zip = await openZip(file);
  try {
    const entries = await readEntries(zip);
    const bj = entries.find(e => e.fileName === 'board.json');
    if (!bj) throw new Error('Not a BunPad board file');
    const board = JSON.parse((await entryBuffer(zip, bj)).toString('utf8'));
    const byName = new Map(entries.filter(e => e.fileName.startsWith('sounds/')).map(e => [e.fileName.slice(7), e]));
    const idMap = new Map();
    const report = { sounds: 0, categories: 0, hotkeysDropped: 0 };
    fs.mkdirSync(lib.soundsDir, { recursive: true });
    for (let i = 0; i < board.sounds.length; i++) {
      const s = board.sounds[i];
      onProgress(i, board.sounds.length, s.title);
      if (s.link && !s.file) {
        const id = newId(); idMap.set(s.id, id);
        const { id: _o, ...rest } = s;
        if (rest.accelerator && lib.hotkeyOwner(rest.accelerator)) { delete rest.accelerator; report.hotkeysDropped++; }
        lib.data.sounds.push({ ...rest, id, file: '' }); report.sounds++; continue;
      }
      const entry = byName.get(s.file);
      if (!entry || s.file.includes('..') || s.file.includes('/') || s.file.includes('\\')) continue;
      const ext = path.extname(s.file), base = path.basename(s.file, ext);
      const name = lib.uniqueName(base, ext);
      const rs = await entryStream(zip, entry);
      await new Promise((res, rej) => rs.pipe(fs.createWriteStream(path.join(lib.soundsDir, name))).on('close', res).on('error', rej));
      const id = newId();
      idMap.set(s.id, id);
      const { id: _old, file: _f, ...rest } = s;
      if (rest.accelerator && lib.hotkeyOwner(rest.accelerator)) { delete rest.accelerator; report.hotkeysDropped++; }
      lib.data.sounds.push({ ...rest, id, file: name });
      report.sounds++;
    }
    for (const c of board.categories || []) {
      let cat = lib.data.categories.find(x => x.name.toLowerCase() === String(c.name).toLowerCase());
      if (!cat) { cat = { id: newId(), name: c.name, color: c.color || null, letter: c.letter || String(c.name).charAt(0), ids: [] }; lib.data.categories.push(cat); report.categories++; }
      for (const old of c.ids || []) { const nid = idMap.get(old); if (nid && !cat.ids.includes(nid)) cat.ids.push(nid); }
    }
    lib.save();
    onProgress(board.sounds.length, board.sounds.length, '');
    return { ...report, name: board.name };
  } finally { zip.close(); }
}

module.exports = { exportBoard, importBoard };
