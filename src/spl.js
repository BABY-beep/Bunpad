// Reads Soundpad's soundlist.spl (XML) into a plain object.
// Format (as saved by Soundpad):
//   <Soundlist>
//     <Sound url=".." title=".." artist=".." duration="m:ss" key="70" keyModifiers="2" addedOn=".." customTag=".."/>
//     ...
//     <Categories>
//       <Category type="1" hidden="true"/>               <- built-in "All sounds"
//       <Category name="..." icon="gen_V" color="964B00">
//         <Sound id="59"/>                                <- 0-based index into the sound list
//       </Category>
//     </Categories>
//   </Soundlist>
// key = Windows virtual-key code, keyModifiers = MOD_ALT(1) | MOD_CONTROL(2) | MOD_SHIFT(4) | MOD_WIN(8)

const fs = require('fs');
const path = require('path');
const { XMLParser } = require('fast-xml-parser');

const VK = {
  8: 'Backspace', 9: 'Tab', 13: 'Enter', 19: 'Pause', 20: 'Capslock', 27: 'Escape', 32: 'Space',
  33: 'PageUp', 34: 'PageDown', 35: 'End', 36: 'Home', 37: 'Left', 38: 'Up', 39: 'Right', 40: 'Down',
  44: 'PrintScreen', 45: 'Insert', 46: 'Delete',
  106: 'nummult', 107: 'numadd', 109: 'numsub', 110: 'numdec', 111: 'numdiv',
  144: 'Numlock', 145: 'Scrolllock',
  173: 'VolumeMute', 174: 'VolumeDown', 175: 'VolumeUp',
  176: 'MediaNextTrack', 177: 'MediaPreviousTrack', 178: 'MediaStop', 179: 'MediaPlayPause',
  186: ';', 187: '=', 188: ',', 189: '-', 190: '.', 191: '/', 192: '`',
  219: '[', 220: '\\', 221: ']', 222: "'"
};

function vkToKey(vk) {
  if (vk >= 48 && vk <= 57) return String.fromCharCode(vk);            // 0-9
  if (vk >= 65 && vk <= 90) return String.fromCharCode(vk);            // A-Z
  if (vk >= 96 && vk <= 105) return 'num' + (vk - 96);                 // numpad 0-9
  if (vk >= 112 && vk <= 135) return 'F' + (vk - 111);                 // F1-F24
  return VK[vk] || null;
}

// Electron accelerator string, e.g. "Control+Shift+Tab"
function toAccelerator(vk, mods) {
  const key = vkToKey(vk);
  if (!key) return null;
  const parts = [];
  if (mods & 2) parts.push('Control');
  if (mods & 1) parts.push('Alt');
  if (mods & 4) parts.push('Shift');
  if (mods & 8) parts.push('Super');
  parts.push(key);
  return parts.join('+');
}

// Human label, e.g. "Ctrl+Shift+Tab"
function toLabel(acc) {
  if (!acc) return '';
  return acc.replace('Control', 'Ctrl').replace('Super', 'Win')
    .replace(/num(\d)/, 'Num $1').replace('nummult', 'Num *').replace('numadd', 'Num +')
    .replace('numsub', 'Num -').replace('numdec', 'Num .').replace('numdiv', 'Num /');
}

function asArray(x) { return x == null ? [] : Array.isArray(x) ? x : [x]; }

function durationToSec(d) {
  if (!d) return 0;
  return String(d).split(':').reduce((acc, p) => acc * 60 + (parseInt(p, 10) || 0), 0);
}

function parseSpl(xml) {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    parseAttributeValue: false,
    processEntities: true,
    htmlEntities: true,
    isArray: (name) => ['Sound', 'Category', 'HotbarPage'].includes(name)
  });
  const doc = parser.parse(xml);
  const root = doc.Soundlist || {};

  const sounds = asArray(root.Sound).map((s, i) => {
    const vk = s.key != null ? parseInt(s.key, 10) : null;
    const mods = s.keyModifiers != null ? parseInt(s.keyModifiers, 10) : 0;
    const accelerator = vk != null ? toAccelerator(vk, mods) : null;
    return {
      index: i,
      url: s.url || '',
      title: s.title || (s.url ? path.win32.basename(s.url).replace(/\.[^.]+$/, '') : `Sound ${i + 1}`),
      artist: s.artist || '',
      duration: s.duration || '',
      durationSec: durationToSec(s.duration),
      addedOn: s.addedOn || '',
      tag: s.customTag || '',
      hash: s.hash || '',
      vk, mods, accelerator,
      hotkeyLabel: toLabel(accelerator),
      hotkeyUnsupported: vk != null && !accelerator
    };
  });

  const cats = [];
  const catRoot = root.Categories || {};
  const walk = (list, depth) => {
    for (const c of asArray(list)) {
      if (c.type === '1') continue; // built-in "All sounds"
      const ids = asArray(c.Sound).map(x => parseInt(x.id, 10)).filter(n => Number.isInteger(n) && n >= 0 && n < sounds.length);
      cats.push({
        name: c.name || 'Category',
        icon: c.icon || '',
        letter: (c.icon && /^gen_(.)$/.test(c.icon)) ? c.icon.slice(4) : (c.name || '?').charAt(0),
        color: c.color ? '#' + c.color : null,
        depth,
        ids
      });
      if (c.Category) walk(c.Category, depth + 1); // sub-categories
    }
  };
  walk(catRoot.Category, 0);

  return { sounds, categories: cats };
}

function defaultSplPath() {
  const appdata = process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming');
  return path.join(appdata, 'Leppsoft', 'soundlist.spl');
}

function loadSpl(file) {
  const xml = fs.readFileSync(file, 'utf8');
  return parseSpl(xml);
}

module.exports = { parseSpl, loadSpl, defaultSplPath, toAccelerator, toLabel, vkToKey };
