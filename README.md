<p align="center"><b>English</b> | <a href="README.zh-TW.md">繁體中文</a> | <a href="README.zh-CN.md">简体中文</a></p>

# Murmur — Audio-Reactive Murmuration Visualizer

A lightweight Windows desktop overlay built with **Tauri v2**, **Rust**, **TypeScript**, and native **WebGL2** that renders a real-time 3D starling murmuration driven by your system audio.

![Stage mode, Dusk Marsh theme, with the live HUD and the Stage control bar](assets/screenshots/stage-hud-en.jpg)

## Screenshots

### Stage mode: themes

<table>
  <tr>
    <td><img src="assets/screenshots/stage-dusk-marsh.jpg" alt="Dusk Marsh theme"></td>
    <td><img src="assets/screenshots/stage-twilight-lake.jpg" alt="Twilight Lake theme"></td>
    <td><img src="assets/screenshots/stage-golden-estuary.jpg" alt="Golden Estuary theme"></td>
  </tr>
  <tr>
    <td align="center"><i>Dusk Marsh</i></td>
    <td align="center"><i>Twilight Lake</i></td>
    <td align="center"><i>Golden Estuary</i></td>
  </tr>
</table>

*Random* mixes the sky, landscape, and lighting into a new scene each Stage session.

### Visual modes

<table>
  <tr>
    <td><img src="assets/screenshots/overlay-starlings.jpg" alt="Starlings visual mode in the desktop overlay"></td>
    <td><img src="assets/screenshots/overlay-luminous.jpg" alt="Luminous visual mode in the desktop overlay"></td>
    <td><img src="assets/screenshots/stage-luminous.jpg" alt="Luminous visual mode in Stage, Twilight Lake theme"></td>
  </tr>
  <tr>
    <td align="center"><b>Starlings</b> (dark tint), desktop overlay</td>
    <td align="center"><b>Luminous</b>, desktop overlay</td>
    <td align="center"><b>Luminous</b> in Stage</td>
  </tr>
</table>

In **Desktop** and **Topmost** layer modes the overlay is transparent. These shots use a plain backdrop; on your PC the birds fly over your own wallpaper and windows.

### Settings and HUD

<table>
  <tr>
    <td width="260"><img src="assets/screenshots/settings-en.png" alt="Settings popover" width="260"></td>
    <td>
      The <b>settings popover</b> opens from the system tray. It shows the audio device being captured and every option: visual mode, tint, opacity, flock size, bird size, music sensitivity, silence behaviour, layer mode, target display, Stage theme, cursor interaction, HUD, and language.<br><br>
      The optional <b>HUD</b> (in the first screenshot) shows the current mood, formation, flock count, BPM, beat, spectrum and mood meters, and flock parameters. In Stage, hovering the bottom edge reveals the <b>control bar</b> for themes, pause, visual mode, settings, and exiting Stage.
    </td>
  </tr>
</table>

## Features

- **System Audio Capture & Analysis (Rust / WASAPI Loopback)**
  - Captures live system audio directly via Windows WASAPI loopback — no virtual audio cables or microphone required.
  - Real-time FFT spectral bands (`bass`, `mid`, `high`), smoothed energy, log-spectral onset detection, continuous groove pulse envelope, and comb-filter hysteresis BPM tracking.
  - Rolling musical mood analysis (`arousal` and `valence`) with automatic silence detection.
- **3D Boids Flocking & 7 Mood-Coupled Formations (TypeScript / WebGL2)**
  - Spatial-hash accelerated 3D boids simulation with an adjustable flock of 300–12,000 birds (default 6,000). Optional mood-reactive sizing (on by default) treats that number as a cap and varies how many birds are flying, from about 28% of it up to the full flock, with the music's mood.
  - Smoothly blends between 7 3D guide formations based on audio spectrum, mood, and musical phrasing:
    - *Orbital Drift*, *Figure-8 Ribbon*, *Swooping Wave*, *Rising Helix*, *Torus Ring*, *Dual Vortex*, and *Triple Cluster*.
  - Two visual modes (`starlings` with dark/light tint, or `luminous`) with configurable opacity, sensitivity, and silence behavior (`fade` or `glide`).
- **Stage Mode — Full-Screen Scenic Water & Sky Environment**
  - Switch seamlessly from transparent desktop overlay into an opaque scenic **Stage** window powered by an optimized multi-pass native **WebGL2** pipeline:
    1. Half-resolution planar **bird reflection** render target (using the lightweight compact instanced starling mesh).
    2. **Atmospheric sky & 3-layer distant landscape**: quarter-resolution 30 Hz cloud & horizon-mist FBO composited at 60 Hz with audio-reactive sunset under-lighting, solar Mie glow / crepuscular rays or starry crescent-moon twilight, and a pre-baked `2048×1` 1D landscape LUT (craggy mountain ridges, deciduous/conifer forests, and shoreline spits) rendered into an above-horizon sky-band FBO and hardware-blitted to screen.
    3. **Reflective water surface**: single-pass analytic multi-octave wind-ripple gradients with calm glassy patches, direct texture-sampled reflection of the sky FBO (clouds, mountains, treeline, stars, and crescent moon), glittering sun/moon shimmer paths, planar flock reflection, and expanding concentric wakes from low-swooping birds (skipped when idle).
    4. Main 3D starling murmuration with subtle dusk rim-tinting and water-floor clearance cushion.
    5. **3D instanced foreground foliage**: curved swaying reeds (drawing only active density instances), smooth cattail seed heads with backlit sunset rim-lighting, and drifting dusk air motes.
  - **4 Themes:** *Dusk Marsh*, *Twilight Lake*, *Golden Estuary*, and *Random* (seeded per Stage session; press again to re-roll).
  - **Stage Controls:** Frosted-glass bottom-edge hover bar and keyboard shortcuts (`1`–`4` switch/re-roll themes, `Space` pause, `Esc` / `F11` exit Stage).
- **Native Windows Overlay Integration**
  - Supports 3 layering modes: **Desktop** (transparent, click-through behind windows), **Topmost** (transparent, click-through above windows), and **Stage** (opaque full-screen scenic mode with taskbar/Alt-Tab entry).
  - Multi-monitor display selection, excluded from Windows DWM Aero Peek fade, fullscreen/minimized auto-pause (in both Desktop and Stage modes), system tray menu, floating settings popover, and optional live HUD showing mood, BPM, and formation parameters (in Stage it sits just above the control bar).
- **Localisation: English, 繁體中文 (Taiwan), 简体中文 (PRC)**
  - Follows the Windows display language by default (**Auto**), or choose one under **Settings → Language**. Changes apply immediately to the settings popover, Stage bar, HUD, tray menu, and window titles.
  - Chinese builds use the app name **椋鳥飛 / 椋鸟飞**, with region-specific wording (e.g. 設定 / 设置, 全螢幕 / 全屏) rather than a character conversion.

## Localisation

All UI text lives in three flat, UTF-8 (no BOM) JSON string tables, shared by the frontend and the Rust tray menu:

```text
src/locales/en.json      # English (source of truth for keys)
src/locales/zh-TW.json   # Traditional Chinese, Taiwan
src/locales/zh-CN.json   # Simplified Chinese, PRC
```

- **Editing wording:** change the value in the relevant JSON file. The frontend reads it via `src/shared/i18n.ts`; Rust embeds the same files with `include_str!` (`src-tauri/src/i18n`), so rebuild the app after editing.
- **Adding a string:** add the key to **all three** files, then use `t('key')` in TypeScript, `data-i18n="key"` (or `data-i18n-title` / `data-i18n-aria-label`) in HTML, or `i18n::t(locale, "key")` in Rust. Placeholders use `{name}`, e.g. `"Listening ({device})"`.
- **Language detection:** the `get_system_locale` command maps the Windows display language: `zh-TW`, `zh-HK`, `zh-MO` and any `zh-Hant-*` give Traditional; other Chinese gives Simplified; everything else gives English. The persisted `language` setting (`auto` | `en` | `zh-TW` | `zh-CN`) overrides it.
- **Fonts:** `<html lang>` is set to `zh-Hant-TW` / `zh-Hans-CN`, selecting Microsoft JhengHei UI or Microsoft YaHei UI so characters use the correct regional forms.
- **Documentation:** this README also exists as [`README.zh-TW.md`](README.zh-TW.md) and [`README.zh-CN.md`](README.zh-CN.md), each with screenshots of the UI in its own language (`assets/screenshots/*-{en,zh-TW,zh-CN}.*`). Update all three when the docs change.
- **Safety nets:** tests fail if a locale file has a BOM or invalid UTF-8, is missing a key, or has mismatched placeholders; `.editorconfig` keeps editors saving as UTF-8. Audio error details from Windows are shown as-is (untranslated).

## Tech Stack

- **Desktop / Backend:** Rust, Tauri v2, `windows` (WASAPI, Win32, DWM), `rustfft`, `sys-locale`
- **Frontend / Rendering:** TypeScript, native WebGL2, Vite
- **Testing:** Vitest, `cargo test`

## Prerequisites

- Windows 10/11
- [Node.js](https://nodejs.org/) (v18+)
- [Rust](https://www.rust-lang.org/tools/install) (stable toolchain) and Visual Studio C++ Build Tools (required by Tauri on Windows)

## Getting Started

```bash
# Install frontend dependencies
npm install

# Run the Tauri desktop app in development mode
npm run tauri dev

# Or preview Stage mode directly in a browser (without Tauri/audio)
npm run dev
# Then open http://localhost:1420/?stage=1
```

### Build for Production

```bash
npm run tauri build
```

### Versioning on Commits

The app version starts at `1.0.0`. The `pre-commit` hook updates the app version in `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `package.json`, and `package-lock.json`. It increments the patch number from 0 to 99, then carries into the minor number: `1.0.99` becomes `1.1.0`. At `1.99.99`, it stops and requires a deliberate major-version change. An explicitly staged version change, including the initial `1.0.0` commit, is kept as written. Version parts are decimal and have no leading zeroes.

This checkout already uses `.githooks`. In a new checkout, enable the tracked hooks with `git config core.hooksPath .githooks`. This also enables the existing `post-commit` hook, which rebuilds the release executable and pushes the branch. Stage any manual edits to the version files before committing; the `pre-commit` hook will not stage other unstaged edits in those files.

### Run Tests

```bash
# Frontend simulation, render & localisation tests
npm test

# Rust audio analysis, backend & localisation tests
cargo test --manifest-path src-tauri/Cargo.toml
```

## Project Structure

```text
├── src/
│   ├── overlay/
│   │   ├── render/
│   │   │   ├── stage/       # Stage cloud/sky/water FBOs, 1D landscape LUT, themes, 3D reeds & wakes
│   │   │   ├── gl.ts        # Minimal native WebGL2 math, shader & FBO helpers
│   │   │   ├── renderer.ts  # Native WebGL2 instanced flock renderer
│   │   │   └── shaders.ts   # Starling wing-flex, water-clip & luminous shaders
│   │   ├── sim/             # 3D boids flock, spatial hash, 7-formation attractors
│   │   ├── hud.ts           # Optional live audio & flock HUD
│   │   ├── stageControls.ts # Stage bottom hover bar & keyboard shortcuts
│   │   └── main.ts          # Overlay entry point
│   ├── locales/             # UI string tables: en, zh-TW, zh-CN (shared with Rust)
│   ├── settings/            # Floating tray settings popover UI
│   └── shared/              # Shared TypeScript types, defaults & i18n helpers
└── src-tauri/
    └── src/
        ├── audio/       # WASAPI loopback capture & FFT/BPM/mood analysis
        ├── config/      # Persistent user settings
        ├── i18n/        # System language detection & tray/window-title translation
        ├── tray/        # System tray icon & menu
        └── window/      # Win32/DWM transparent click-through overlay
```

## License

[MIT](LICENSE)
