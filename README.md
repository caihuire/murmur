# Murmur — Audio-Reactive Murmuration Visualizer

A lightweight Windows desktop overlay built with **Tauri v2**, **Rust**, **TypeScript**, and **Three.js** that renders a real-time 3D starling murmuration driven by your system audio.

## Features

- **System Audio Capture & Analysis (Rust / WASAPI Loopback)**
  - Captures live system audio directly via Windows WASAPI loopback — no virtual audio cables or microphone required.
  - Real-time FFT spectral bands (`bass`, `mid`, `high`), smoothed energy, log-spectral onset detection, continuous groove pulse envelope, and comb-filter hysteresis BPM tracking.
  - Rolling musical mood analysis (`arousal` and `valence`) with automatic silence detection.
- **3D Boids Flocking & 7 Mood-Coupled Formations (TypeScript / Three.js)**
  - Spatial-hash accelerated 3D boids simulation scaling up to 12,000 birds (default 300–3,500), with optional dynamic mood-reactive flock sizing.
  - Smoothly blends between 7 3D guide formations based on audio spectrum, mood, and musical phrasing:
    - *Orbital Drift*, *Figure-8 Ribbon*, *Swooping Wave*, *Rising Helix*, *Torus Ring*, *Dual Vortex*, and *Triple Cluster*.
  - Two visual modes (`starlings` with dark/light tint, or `luminous`) with configurable opacity, sensitivity, and silence behavior (`fade` or `glide`).
- **Stage Mode — Full-Screen Scenic Water & Sky Environment**
  - Switch seamlessly from transparent desktop overlay into an opaque scenic **Stage** window with a 5-pass WebGL pipeline:
    1. Half-resolution planar **bird reflection** render target.
    2. **Atmospheric sky & 3-layer distant landscape**: 2D perspective-projected domain-warped clouds with directional sunset under-lighting, solar Mie glow / crepuscular rays or starry crescent-moon twilight, craggy mountain ridges, organic multi-scale deciduous/conifer forests, and drifting horizon mist.
    3. **Reflective water surface**: rotated multi-octave wind ripples with calm glassy patches, seamless reflection of the sky, clouds, mountains, treeline, stars, and crescent moon, glittering sun/moon shimmer paths, planar flock reflection, and expanding concentric wakes from low-swooping birds.
    4. Main 3D starling murmuration with subtle dusk rim-tinting and water-floor clearance cushion.
    5. **3D instanced foreground foliage**: curved swaying reeds, smooth cattail seed heads with backlit sunset rim-lighting, and drifting dusk air motes.
  - **4 Themes:** *Dusk Marsh*, *Twilight Lake*, *Golden Estuary*, and *Random* (seeded per Stage session; press again to re-roll).
  - **Stage Controls:** Frosted-glass bottom-edge hover bar and keyboard shortcuts (`1`–`4` switch/re-roll themes, `Space` pause, `Esc` / `F11` exit Stage).
- **Native Windows Overlay Integration**
  - Supports 3 layering modes: **Desktop** (transparent, click-through behind windows), **Topmost** (transparent, click-through above windows), and **Stage** (opaque full-screen scenic mode with taskbar/Alt-Tab entry).
  - Excluded from Windows DWM Aero Peek fade, with fullscreen auto-pause, system tray menu, floating settings popover, and optional live HUD showing mood, BPM, and formation parameters.

## Tech Stack

- **Desktop / Backend:** Rust, Tauri v2, `windows` (WASAPI, Win32, DWM), `rustfft`
- **Frontend / Rendering:** TypeScript, Three.js, Vite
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

### Run Tests

```bash
# Frontend simulation & render tests
npm test

# Rust audio analysis & backend tests
cargo test --manifest-path src-tauri/Cargo.toml
```

## Project Structure

```text
├── src/
│   ├── overlay/
│   │   ├── render/
│   │   │   ├── stage/       # Stage 5-pass environment, sky/water shaders, themes, 3D reeds & wakes
│   │   │   ├── renderer.ts  # Three.js instanced flock renderer
│   │   │   └── shaders.ts   # Starling wing-flex, water-clip & luminous shaders
│   │   ├── sim/             # 3D boids flock, spatial hash, 7-formation attractors
│   │   ├── hud.ts           # Optional live audio & flock HUD
│   │   ├── stageControls.ts # Stage bottom hover bar & keyboard shortcuts
│   │   └── main.ts          # Overlay entry point
│   ├── settings/            # Floating tray settings popover UI
│   └── shared/              # Shared TypeScript types & defaults
└── src-tauri/
    └── src/
        ├── audio/       # WASAPI loopback capture & FFT/BPM/mood analysis
        ├── config/      # Persistent user settings
        ├── tray/        # System tray icon & menu
        └── window/      # Win32/DWM transparent click-through overlay
```
