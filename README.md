<div align="center">

<img src="docs/images/banner.png" alt="BunPad — the cute soundboard with superpowers" width="100%" />

<br/>

[![Download](https://img.shields.io/github/v/release/BABY-beep/Bunpad?label=download&style=for-the-badge&color=ff8cc6&logo=windows&logoColor=white)](https://github.com/BABY-beep/Bunpad/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/BABY-beep/Bunpad/total?style=for-the-badge&color=c3a8ff&label=downloads)](https://github.com/BABY-beep/Bunpad/releases)
[![License](https://img.shields.io/badge/license-MIT-9ee8d0?style=for-the-badge)](LICENSE)
[![Platform](https://img.shields.io/badge/Windows-10%20%7C%2011-a8d4ff?style=for-the-badge&logo=windows11&logoColor=white)](#-install)
[![Electron](https://img.shields.io/badge/built%20with-Electron-ffd59e?style=for-the-badge&logo=electron&logoColor=white)](https://www.electronjs.org/)

**A free, open-source soundboard for Windows.**<br/>
Global hotkeys, 21 live voice-changer effects, a built-in sound browser, a phone remote and a look you can make your own.

[**⬇️ Download for Windows**](https://github.com/BABY-beep/Bunpad/releases/latest) &nbsp;·&nbsp; [Features](#-features) &nbsp;·&nbsp; [Screenshots](#-screenshots) &nbsp;·&nbsp; [Setup with Sonar](#-route-it-to-your-mic) &nbsp;·&nbsp; [FAQ](#-faq)

<br/>

<img src="docs/images/demo.gif" alt="BunPad in action" width="92%" />

</div>

<br/>

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🎛️ Play
- **Global hotkeys** for every sound, effect and control, even while gaming
- **Hold to spam**: hold a hotkey and copies stack up, no awkward restarts
- **Seekable waveform** and a YouTube-style **speed menu** (0.25× to 2×, keep pitch or not)
- **Hotkeys on/off switch** with its own hotkey

</td>
<td width="50%" valign="top">

### 🪄 21 live effects
**Earrape**, **Travis** (autotune + reverb), **Autotune** with key and scale, Echo, Reverb, Cave, **8D**, Slowed + Reverb, Nightcore, Chipmunk, Demon, Robot, Alien, Underwater, Megaphone, Radio, Lo-fi, Bitcrush, Vibrato, Chorus, Bass boost.<br/>
Stack them, give them hotkeys, or set "always on" effects per sound.

</td>
</tr>
<tr>
<td valign="top">

### 📚 Organise
- **List or grid** view with emoji icons and tile colours
- **Favourites**, **Recent** and **Most played** that fill themselves
- **Archive** sounds or categories instead of deleting them
- **Sort** by name, length, date added or plays
- **Per-sound settings**: trim, volume, speed, default effects

</td>
<td valign="top">

### ➕ Add sounds your way
- **Drag & drop** audio *or video* (mp4, mkv, mov… audio is pulled out automatically)
- **🌐 Sound browser** with 14 free sound sites. Preview, then one click to add
- **🔗 YouTube links**, played live
- **🎙 Recorder** for your mic or your PC audio, with trimming
- **Import from Soundpad** in one click (sounds, categories and hotkeys)

</td>
</tr>
<tr>
<td valign="top">

### 📱 Phone remote
Turn it on, scan the QR code and your phone becomes a soundboard over Wi-Fi: pads, categories, search, effects and stop.

</td>
<td valign="top">

### 🎨 Make it yours
10 themes (dark and light), your own colour presets, a **custom background image** with blur and dim, and **English, Français, العربية** with full right-to-left layout.

</td>
</tr>
</table>

<br/>

## 📸 Screenshots

<div align="center">
<img src="docs/images/hero.png" alt="Main window" width="92%" />
<br/><sub><b>Your board</b> with live effects and the waveform seek bar</sub>
<br/><br/>
</div>

<table>
<tr>
<td width="50%"><img src="docs/images/grid.png" alt="Grid view" /><p align="center"><sub><b>Grid view</b>: one click plays a pad</sub></p></td>
<td width="50%"><img src="docs/images/sound-settings.png" alt="Sound settings" /><p align="center"><sub><b>Per-sound settings</b>: trim, volume, speed, effects</sub></p></td>
</tr>
<tr>
<td><img src="docs/images/themes.png" alt="Themes" /><p align="center"><sub><b>Themes</b> and your own colour presets</sub></p></td>
<td><img src="docs/images/light.png" alt="Light theme" /><p align="center"><sub><b>Light mode</b> (Strawberry Milk)</sub></p></td>
</tr>
<tr>
<td><img src="docs/images/background.png" alt="Background image" /><p align="center"><sub><b>Background image</b> with blur and glass panels</sub></p></td>
<td><img src="docs/images/effects-settings.png" alt="Autotune settings" /><p align="center"><sub><b>Autotune</b>: key, scale, strength, snap speed</sub></p></td>
</tr>
<tr>
<td><img src="docs/images/remote-settings.png" alt="Phone remote" /><p align="center"><sub><b>Phone remote</b>: scan and play</sub></p></td>
<td><img src="docs/images/arabic.png" alt="Arabic" /><p align="center"><sub><b>العربية</b>, fully right-to-left</sub></p></td>
</tr>
</table>

<div align="center">
<img src="docs/images/phone.png" alt="Phone remote page" width="300" />
<br/><sub>What your phone shows</sub>
</div>

<br/>

## ⬇️ Install

1. Download **`BunPad-Setup-x.x.x.exe`** from the [latest release](https://github.com/BABY-beep/Bunpad/releases/latest).
2. Run it. It installs just for you (no admin needed) and adds desktop and Start menu shortcuts.
3. Windows may show a SmartScreen warning because the app isn't code-signed yet: click **More info → Run anyway**.

On first start BunPad offers to **import your Soundpad sounds** (if you have Soundpad), or you can start with an empty board.

> Your sounds live in `Documents\BunPad`. Uninstalling BunPad never deletes them.

## 🎧 Route it to your mic

BunPad plays every sound on **one output**, so you choose where it goes.

**With SteelSeries Sonar (easiest):** leave BunPad on *Windows default* and drag **BunPad** to the Sonar channel you send to your mic or stream.<br/>
**With a virtual cable:** Settings → Audio → **Advanced**, install the free [VB-Audio Virtual Cable](https://vb-audio.com/Cable/), then pick your mic, `CABLE Input` and your headphones. In Discord or your game, set the input to `CABLE Output`. BunPad mixes your voice and the sounds together.

## ⌨️ Shortcuts

| Key | Action |
|---|---|
| `Enter` / double-click | Play the selected sound |
| `Esc` | Stop all sounds |
| `↑` `↓` | Move through the list |
| `F2` | Rename |
| `S` | Sound settings |
| `F` | Favourite |
| `Del` | Delete |
| Right-click | Everything else (hotkeys, categories, archive, export…) |

Hold any sound hotkey to **spam** it. Right-click an effect to give it a hotkey.

## ❓ FAQ

<details>
<summary><b>Does it work without Soundpad?</b></summary>
<br/>Yes. The Soundpad import is optional and only reads your own <code>soundlist.spl</code> once. After that BunPad has its own library.
</details>

<details>
<summary><b>Can friends use my board?</b></summary>
<br/>Yes: Settings → Library → <b>Export my board</b> makes a <code>.bunpad</code> file with all sounds, categories and settings. Friends drag it onto BunPad to import it.
</details>

<details>
<summary><b>Why can't I add Spotify songs?</b></summary>
<br/>Spotify audio is copy-protected and only plays inside Spotify's own apps. YouTube links work (played live, never downloaded).
</details>

<details>
<summary><b>Is the phone remote safe?</b></summary>
<br/>It's off by default, only works on your own Wi-Fi, and uses a secret link. You can make a new link any time, and old ones stop working.
</details>

<details>
<summary><b>Does BunPad collect any data?</b></summary>
<br/>No. There's no account, telemetry or analytics. Everything stays on your PC.
</details>

## 🛠️ Build from source

You need [Node.js](https://nodejs.org) LTS on Windows.

```bash
git clone https://github.com/BABY-beep/Bunpad.git
cd Bunpad
npm install
npm start          # run the app
npm run dist       # build the installer into dist\
```

Or just double-click **`build-installer.bat`**.

<details>
<summary><b>Project layout</b></summary>

```
main.js              app window, tray, hotkeys, library, remote, downloads
preload*.js          safe bridges between the app and its windows
src/
  app.js             the main UI
  fx.js              effect chain (Web Audio)
  fx-worklet.js      autotune + bitcrusher (AudioWorklet)
  library.js         sounds, categories, settings per sound
  boards.js          .bunpad export / import
  media.js           ffmpeg: video to audio, waveforms
  links.js           YouTube live links
  remote.js          phone remote web server
  browser.*          the sound browser window
  themes.js          themes + background image
  i18n.js            English / Français / العربية
  spl.js             Soundpad list reader
```
</details>

## 🤝 Contributing

Bug reports and ideas are very welcome: [open an issue](https://github.com/BABY-beep/Bunpad/issues/new/choose). Pull requests too; see [CONTRIBUTING.md](CONTRIBUTING.md).

## 📜 Licence and credits

BunPad is released under the [MIT licence](LICENSE).

- [Electron](https://www.electronjs.org/) and the Web Audio API power the app and effects.
- The installer bundles [FFmpeg](https://ffmpeg.org) (LGPL/GPL) for video and audio conversion.
- [Nunito](https://fonts.google.com/specimen/Nunito) font (SIL Open Font License).
- Sounds you find through the sound browser belong to their creators; check each site's licence before sharing them.

<sub>BunPad is an independent project and isn't affiliated with Soundpad / Leppsoft, SteelSeries, YouTube or any of the sites in the sound browser.</sub>

<div align="center">
<br/>
<img src="docs/images/icon.png" width="64" alt="" />
<br/>
<sub>Made with 💜 by <a href="https://github.com/BABY-beep">BABY-beep</a></sub>
</div>
