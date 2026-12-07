# Murmur — Audio-Reactive Murmuration Visualizer

A lightweight Windows desktop overlay built with **Tauri v2**, **Rust**, **TypeScript**, and **Three.js** that renders a real-time 3D starling murmuration driven by your system audio.

## Features

- **System Audio Capture & Analysis (Rust / WASAPI Loopback)**
  - Captures live system audio directly via Windows WASAPI loopback — no virtual audio cables or microphone required.
  - Real-time FFT spectral bands (`bass`, `mid`, `high`), smoothed energy, log-spectral onset detection, continuous groove pulse envelope, and comb-filter hysteresis BPM tracking.
  - Rolling musical mood analysis (`arousal` and `valence`) with automatic silence detection.
- **3D Boids Flocking & 7 Mood-Coupled Formations (TypeScript / Three.js)**
  - Spatial-hash accelerated 3D boids simulation scaling from 300 to 3,500 birds, with optional dynamic mood-reactive flock sizing.
  - Smoothly blends between 7 3D guide formations based on audio spectrum, mood, and musical phrasing:
    - *Orbital Drift*, *Figure-8 Ribbon*, *Swooping Wave*, *Rising Helix*, *Torus Ring*, *Dual Vortex*, and *Triple Cluster*.
  - Two visual modes (`starlings` with dark/light tint, or `luminous`) with configurable opacity, sensitivity, and silence behavior (`fade` or `glide`).
- **Native Windows Overlay Integration**
  - Transparent, click-through overlay supporting **Desktop** (behind windows) and **Topmost** layering modes, excluded from Windows DWM Aero Peek fade.
  - Fullscreen auto-pause, system tray menu with a floating settings popover, and an optional live HUD showing mood, BPM, and formation parameters.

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
│   │   ├── render/      # Three.js renderer, custom shaders, starling geometry
│   │   ├── sim/         # 3D boids flock, spatial hash, 7-formation attractors
│   │   ├── hud.ts       # Optional live audio & flock HUD
│   │   └── main.ts      # Overlay entry point
│   ├── settings/        # Floating tray settings popover UI
│   └── shared/          # Shared TypeScript types & defaults
├── src-tauri/
│   └── src/
│       ├── audio/       # WASAPI loopback capture & FFT/BPM/mood analysis
│       ├── config/      # Persistent user settings
│       ├── tray/        # System tray icon & menu
│       └── window/      # Win32/DWM transparent click-through overlay
└── docs/                # Design specs and implementation plans
```
