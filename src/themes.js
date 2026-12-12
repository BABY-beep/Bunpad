/* BunPad themes: presets, custom themes and the background image */
'use strict';

const THEME_PRESETS = [
  { id: 'lavender',   name: 'Lavender Night',  mode: 'dark',  colors: { bg: '#16131d', surface: '#1e1a28', text: '#f4effa', a1: '#ffb3d9', a2: '#c3a8ff', a3: '#9ee8d0', a4: '#ffd59e' } },
  { id: 'midnight',   name: 'Midnight',        mode: 'dark',  colors: { bg: '#0d111c', surface: '#151a28', text: '#eef2ff', a1: '#8ec5ff', a2: '#a5b4fc', a3: '#7ee7d4', a4: '#fcd34d' } },
  { id: 'matcha',     name: 'Matcha',          mode: 'dark',  colors: { bg: '#111712', surface: '#18211a', text: '#eef7ee', a1: '#b8e994', a2: '#8fe3c0', a3: '#d8f59e', a4: '#ffe08a' } },
  { id: 'cherry',     name: 'Cherry Cola',     mode: 'dark',  colors: { bg: '#1a0f12', surface: '#24151a', text: '#fbeef0', a1: '#ff7a93', a2: '#ffb3c1', a3: '#ffd59e', a4: '#ff9e7a' } },
  { id: 'galaxy',     name: 'Galaxy',          mode: 'dark',  colors: { bg: '#100c1f', surface: '#1a1430', text: '#f1ecff', a1: '#f0abfc', a2: '#818cf8', a3: '#67e8f9', a4: '#fde68a' } },
  { id: 'strawberry', name: 'Strawberry Milk', mode: 'light', colors: { bg: '#fff3f7', surface: '#ffffff', text: '#3b2430', a1: '#ff5c9d', a2: '#a26bff', a3: '#20b28a', a4: '#ff9534' } },
  { id: 'sakura',     name: 'Sakura',          mode: 'light', colors: { bg: '#fdf2f8', surface: '#ffffff', text: '#3a2a35', a1: '#ec4899', a2: '#8b5cf6', a3: '#10b981', a4: '#f97316' } },
  { id: 'mint',       name: 'Mint Cream',      mode: 'light', colors: { bg: '#edf9f4', surface: '#ffffff', text: '#1f3a33', a1: '#0fa977', a2: '#3b82f6', a3: '#0d9488', a4: '#f59e0b' } },
  { id: 'peach',      name: 'Peach Soda',      mode: 'light', colors: { bg: '#fff5ee', surface: '#ffffff', text: '#3d2a20', a1: '#ff7a45', a2: '#ec4899', a3: '#16a34a', a4: '#eab308' } },
  { id: 'cloud',      name: 'Cloud',           mode: 'light', colors: { bg: '#f3f5fb', surface: '#ffffff', text: '#1f2537', a1: '#6366f1', a2: '#ec4899', a3: '#14b8a6', a4: '#f59e0b' } }
];

const hex = (h) => { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map(c => c + c).join(''); const n = parseInt(h, 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const toHex = (rgb) => '#' + rgb.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const mixHex = (a, b, t) => { const x = hex(a), y = hex(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); };
const lum = (h) => { const [r, g, b] = hex(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

function allThemes(cfg) { return [...THEME_PRESETS, ...(cfg.customThemes || []).map(t => ({ ...t, custom: true }))]; }
function currentTheme(cfg) {
  if (cfg.themeId === 'draft' && cfg.themeDraft) return cfg.themeDraft;
  return allThemes(cfg).find(t => t.id === cfg.themeId) || THEME_PRESETS[0];
}

// turns a theme (+ background settings) into CSS variables on <html>
function applyTheme(cfg, bgUrl) {
  const t = currentTheme(cfg), c = t.colors, dark = t.mode !== 'light';
  const hasBg = !!bgUrl;
  const alpha = hasBg ? (cfg.panelAlpha ?? 0.82) : 1;
  const glass = (col, a = alpha) => a >= 1 ? col : `color-mix(in srgb, ${col} ${Math.round(a * 100)}%, transparent)`;
  const s2 = mixHex(c.surface, c.text, dark ? 0.06 : 0.045), s3 = mixHex(c.surface, c.text, dark ? 0.12 : 0.09);
  const v = {
    '--bg': c.bg,
    '--bg-deep': dark ? mixHex(c.bg, '#000000', 0.25) : mixHex(c.bg, c.text, 0.05),
    '--surface': glass(c.surface),
    '--surface-2': glass(s2, Math.min(1, alpha + 0.08)),
    '--surface-3': glass(s3, Math.min(1, alpha + 0.12)),
    '--line': glass(mixHex(c.surface, c.text, dark ? 0.1 : 0.12), Math.min(1, alpha + 0.1)),
    '--line-strong': mixHex(c.surface, c.text, dark ? 0.2 : 0.22),
    '--text': c.text,
    '--text-2': mixHex(c.text, c.surface, 0.22),
    '--muted': mixHex(c.text, c.surface, dark ? 0.45 : 0.42),
    '--pink': c.a1, '--lav': c.a2, '--mint': c.a3, '--peach': c.a4,
    '--pink-strong': dark ? mixHex(c.a1, '#ff2d8a', 0.25) : mixHex(c.a1, '#000000', 0.1),
    '--on-accent': lum(c.a1) > 0.45 ? '#2a1b38' : '#ffffff',
    '--kbd-text': dark ? mixHex(c.a2, '#ffffff', 0.55) : mixHex(c.a2, '#000000', 0.35),
    '--ink': dark ? '#ffffff' : c.text,
    '--ink-amt': dark ? '80%' : '45%',
    '--bg-blur': (cfg.bgBlur ?? 14) + 'px',
    '--bg-dim': String(cfg.bgDim ?? 0.55)
  };
  const root = document.documentElement;
  for (const [k, val] of Object.entries(v)) root.style.setProperty(k, val);
  root.dataset.mode = dark ? 'dark' : 'light';
  document.body.classList.toggle('has-bg', hasBg);
  root.style.setProperty('--bg-image', hasBg ? `url("${bgUrl}")` : 'none');
}
