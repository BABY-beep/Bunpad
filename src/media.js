// ffmpeg helpers: pull audio out of videos, and make waveform peaks
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

let ffmpegBin = null;
function findFfmpeg(resourcesPath, isPackaged) {
  if (ffmpegBin !== null) return ffmpegBin;
  const candidates = [];
  if (isPackaged && resourcesPath) candidates.push(path.join(resourcesPath, 'ffmpeg.exe'), path.join(resourcesPath, 'ffmpeg'));
  try { candidates.push(require('@ffmpeg-installer/win32-x64').path); } catch {}
  candidates.push(path.join(__dirname, '..', 'node_modules', '@ffmpeg-installer', 'win32-x64', 'ffmpeg.exe'));
  for (const c of candidates) {
    if (c && fs.existsSync(c) && (process.platform === 'win32' || !c.endsWith('.exe'))) { ffmpegBin = c; return c; }
  }
  ffmpegBin = 'ffmpeg'; // fall back to PATH (dev on Linux/macOS)
  return ffmpegBin;
}

function run(args, { collect = false, timeoutMs = 10 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegBin || 'ffmpeg', args, { windowsHide: true });
    const chunks = []; let err = '';
    p.stdout.on('data', d => { if (collect) chunks.push(d); });
    p.stderr.on('data', d => { err = (err + d).slice(-4000); });
    const t = setTimeout(() => { try { p.kill(); } catch {} reject(new Error('ffmpeg timed out')); }, timeoutMs);
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => {
      clearTimeout(t);
      if (code === 0) resolve(collect ? Buffer.concat(chunks) : null);
      else reject(new Error('ffmpeg failed: ' + err.split('\n').filter(Boolean).slice(-2).join(' ')));
    });
  });
}

// video (or odd audio format) -> mp3 inside outDir; returns the new file name
async function extractAudio(src, outDir, uniqueName) {
  const base = path.basename(src, path.extname(src));
  const name = uniqueName(base, '.mp3');
  await run(['-hide_banner', '-loglevel', 'error', '-y', '-i', src, '-vn', '-map', '0:a:0', '-ac', '2', '-ar', '48000',
    '-c:a', 'libmp3lame', '-b:a', '192k', path.join(outDir, name)]);
  return name;
}

// waveform: N peak values (0..255) for the whole file
async function peaks(file, n = 600) {
  const buf = await run(['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '3000', '-f', 's16le', '-'], { collect: true, timeoutMs: 120000 });
  const samples = new Int16Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 2));
  const out = new Uint8Array(n);
  if (!samples.length) return Array.from(out);
  const per = samples.length / n;
  let max = 1;
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0; const a = Math.floor(i * per), b = Math.max(a + 1, Math.floor((i + 1) * per));
    for (let j = a; j < b && j < samples.length; j++) { const v = Math.abs(samples[j]); if (v > m) m = v; }
    raw[i] = m; if (m > max) max = m;
  }
  for (let i = 0; i < n; i++) out[i] = Math.round(Math.pow(raw[i] / max, 0.7) * 255);
  return Array.from(out);
}

module.exports = { findFfmpeg, extractAudio, peaks, run };
