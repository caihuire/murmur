# Murmuration Music Visualizer — Design Spec

**Date:** 2026-12-06
**Target Platform:** Windows 11 (x64) *(primary verified target; Windows 10 best-effort)*
**Stack:** Tauri v2 (Rust backend) + Vite + TypeScript + Three.js (WebGL2)

---

## 1. Overview & Goals

A lightweight, always-available Windows desktop music visualizer that renders a lifelike 3D starling murmuration floating over the user's existing Windows wallpaper. It reacts in real time to audio playing through the **Windows default playback device** (e.g., Spotify, Apple Music, YouTube, browser audio) via Windows WASAPI loopback, without requiring music app integrations or virtual audio cables.

### Audio Scope & Limitations
- Captures the **system default render endpoint** (`eRender` / `eConsole`). Audio routed exclusively to a non-default output device (such as an ASIO interface or a separate secondary headset) or DRM-protected exclusive-mode audio paths that block loopback will not produce signal.
- When no usable audio signal is present, the Settings Popover displays the exact capture state (`Listening (<device>)`, `Silent / No Signal (<device>)`, `No Audio Device`, or `Capture Error (retrying...)`).

### Core User Experience
- **Transparent, click-through overlay:** Only the 3D birds are drawn; the existing Windows wallpaper shines through. All mouse clicks, drags, and hovers pass straight through to desktop icons and open windows.
- **Desktop-level by default, Always-on-Top toggleable:**
  - In **Desktop-level mode**, the overlay sits at the bottom of the normal top-level Z-order — floating **above the desktop (wallpaper and desktop icons, 100% click-through)** and **behind normal application windows**. *(This is intentionally NOT a `WorkerW` wallpaper-replacement hack wedged behind desktop icons.)*
  - In **Always-on-Top mode**, the overlay floats above open application windows while remaining 100% click-through.
- **System tray control:** All controls live behind a Windows notification-area (system tray) icon — right-click for quick toggles, left-click for a compact Settings Popover.
- **Dual visual styles:**
  1. **Realistic 3D Starlings (default):** Sculpted 3D birds with flexing 2-segment wings, banking turns, flap-and-glide cycles, sky/rim lighting shimmer waves, and adjustable Dark/Light tint for any wallpaper.
  2. **Luminous 3D Birds (toggleable):** The same sculpted 3D birds rendered with a glowing fresnel-rim shader whose colors shift smoothly with bass, mids, and highs.
- **Configurable silence behavior:** After **8 seconds** of silence, birds smoothly fly off / fade out (default, halting WebGL rendering to ~0% GPU) or remain in a slow calm ambient glide.

---

## 2. Phase 0 Prototype Gate (Before Full Implementation)

Before building the full audio and 3D murmuration pipeline, we will build and verify a **minimal transparent Tauri v2 overlay spike** on the target Windows 11 machine to prove:
1. Tauri `"transparent": true` + WebGL alpha renders crisp birds over the live Windows wallpaper.
2. Exact visual Z-order: `HWND_BOTTOM` + `WM_WINDOWPOSCHANGING` keeps the overlay behind normal application windows and above the desktop (wallpaper and desktop icons), and desktop icon labels remain readable as birds fly past. *(Note: `HWND_BOTTOM` places a window at the bottom of normal top-level windows; it does not create a layer between wallpaper and desktop icons.)*
3. `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE` passes 100% of clicks, double-clicks, and icon drags through to desktop icons and underlying apps, and hides the overlay from Taskbar and `Alt+Tab`.
4. `Win+D` (Show Desktop) and toggling to `HWND_TOPMOST` and back behave cleanly without stranding or breaking the overlay.

Only after this spike passes on Windows 11 do we proceed to the full simulation and shader implementation.

---

## 3. System Architecture

The application is cleanly separated into a native Rust backend and a WebGL2 TypeScript frontend communicating over Tauri IPC events and commands.

```
┌────────────────────────────────────────────────────────────────┐
│  Rust Backend (src-tauri/src/)                                 │
│  ├── audio/                                                    │
│  │   ├── capture.rs    WASAPI loopback, format conv, hot-swap  │
│  │   └── analysis.rs   2048-pt sliding FFT, bands, AGC, beat   │
│  ├── window/                                                   │
│  │   └── overlay.rs    Win32 click-through, Z-order, occlusion │
│  ├── tray/                                                     │
│  │   └── mod.rs        System tray icon, quick menu & popover  │
│  ├── config/                                                   │
│  │   └── mod.rs        JSON persistence (%APPDATA%)            │
│  └── lib.rs            App bootstrap, state wiring, commands   │
└───────────────────────────┬────────────────────────────────────┘
                            │ ~60 Hz `audio-frame` event
                            │ `config-changed` / `status-changed`
                            ▼
┌────────────────────────────────────────────────────────────────┐
│  Frontend (src/)                                               │
│  ├── overlay/          Transparent fullscreen WebGL2 canvas    │
│  │   ├── main.ts       Entry point, event listeners, loop      │
│  │   ├── sim/                                                  │
│  │   │   ├── spatialHash.ts   Bounded 3D spatial hash grid     │
│  │   │   ├── attractors.ts    Audio-driven 3D guide curves     │
│  │   │   └── flock.ts         Topological 3D Boids + flight    │
│  │   └── render/                                               │
│  │       ├── starlingGeometry.ts  Sculpted 3D starling mesh    │
│  │       ├── shaders.ts           Vertex wing-flex + dual frag │
│  │       └── renderer.ts          Three.js InstancedMesh scene │
│  ├── settings/         Compact tray-anchored Settings Popover  │
│  │   ├── main.ts       UI controls & Tauri command bindings    │
│  │   └── index.html    Popover layout                          │
│  └── shared/                                                   │
│      └── types.ts      Shared AudioFrame, Status & AppConfig   │
└────────────────────────────────────────────────────────────────┘
```

### Module Boundaries
- `audio/` knows nothing about windows or rendering; it produces `AudioFrame` and `AudioStatus` structs.
- `window/` owns all Win32 FFI (`WS_EX_LAYERED`, `WS_EX_TRANSPARENT`, `WS_EX_TOOLWINDOW`, `WS_EX_NOACTIVATE`, `HWND_BOTTOM` / `HWND_TOPMOST`, monitor bounds, and fullscreen-app detection).
- `sim/` is pure TypeScript math with zero Three.js or DOM dependencies so it is fast to unit-test in isolation.
- `render/` consumes read-only flock state arrays (`positions`, `velocities`, `banks`, `flapPhases`, `glideBlends`) and `AppConfig` to update GPU instance buffers.

---

## 4. Data Contracts

### `AudioFrame` (Rust → Overlay, 60 Hz)
```ts
export interface AudioFrame {
  bass: number;           // 0..1 normalized (30–250 Hz)
  mid: number;            // 0..1 normalized (250–2000 Hz)
  high: number;           // 0..1 normalized (2000–12000 Hz)
  energy: number;         // 0..1 overall smoothed energy
  beat: number;           // 0..1 decaying onset impulse (1.0 on beat hit)
  isSilent: boolean;      // true after RMS stays below -55 dBFS for 8 continuous seconds
  captureEpochMs: number; // Unix epoch ms when WASAPI packet was read (for render latency telemetry)
}
```

### `AudioStatus` (Rust → Settings Popover, on change)
```ts
export interface AudioStatus {
  state: 'listening' | 'silent' | 'no_device' | 'error';
  deviceName: string | null;
  detail: string | null;
}
```

### `AppConfig` (Persisted to `%APPDATA%\murmuration-visualizer\config.json`)
```ts
export interface AppConfig {
  paused: boolean;
  visualMode: 'starlings' | 'luminous';
  layerMode: 'desktop' | 'topmost';
  starlingTint: 'dark' | 'light';
  opacity: number;                    // 0.2..1.0 (default 0.92)
  flockSize: number;                  // 300..3500 (default 1500)
  sensitivity: number;                // 0.3..2.5 (default 1.0)
  silenceBehavior: 'fade' | 'glide';  // default 'fade' (fixed 8s silence timeout)
}
```

---

## 5. Audio Engine & Musical Choreography

### WASAPI Loopback & Format Handling (`audio/capture.rs`)
- Captures the system default render endpoint (`eRender` / `eConsole`) in shared loopback mode (`AUDCLNT_STREAMFLAGS_LOOPBACK`) on a dedicated OS thread.
- **Format inspection:** Queries `IAudioClient::GetMixFormat()` and inspects `WAVEFORMATEX` / `WAVEFORMATEXTENSIBLE` (`wFormatTag`, `SubFormat`, `wBitsPerSample`, `wValidBitsPerSample`, `nChannels`, `nSamplesPerSec`). Properly handles IEEE `f32`, integer `i16`, `i32`, and 24-bit PCM packed in a 32-bit container (`wBitsPerSample == 32, wValidBitsPerSample == 24`), normalizing multi-channel frames to mono `f32` (`-1.0..1.0`).
- **Device switching, loss & recovery:**
  - Registers an `IMMNotificationClient` on `IMMDeviceEnumerator` to listen for `OnDefaultDeviceChanged(eRender, eConsole, ...)`. On default device change, signals the capture thread to **immediately** release and re-open the new default endpoint (target reconnect: **< 500 ms**).
  - Also handles `AUDCLNT_E_DEVICE_INVALIDATED` (unplug / driver reset) with a 200 ms–2 s retry backoff.
  - **Capture loss behavior:** Whenever capture stops or no playback device is available, the audio thread immediately emits `AudioStatus { state: 'no_device' | 'error' }` **and** a zero-energy silent `AudioFrame` (`bass: 0, mid: 0, high: 0, energy: 0, beat: 0, isSilent: true`), retrying every 2 seconds without crashing. In addition, the overlay enforces a **500 ms stale-frame watchdog** that smoothly decays energy to 0 and enters silence if no `audio-frame` arrives, so birds never stay stuck reacting to old audio.

### Spectral Analysis & Timing (`audio/analysis.rs`)
- **High-sample-rate decimation:** If the device sample rate exceeds 48 kHz (e.g., 96 kHz or 192 kHz), mono `f32` samples are integer-decimated (averaging/low-pass down to ≤ 48 kHz, e.g., 2× for 96 kHz, 4× for 192 kHz) before entering the FFT ring buffer.
- **Sliding window & hop:** Maintains a **2048-sample** ring buffer at the effective rate ≤ 48 kHz (≥ 42.7 ms window → **≤ 23.4 Hz** bin spacing across 44.1 / 48 / 96 / 192 kHz devices). Evaluates a Hann-windowed FFT via `rustfft` on a **~16.7 ms hop** (~800 samples at 48 kHz, ~61% overlap) to emit fresh `AudioFrame` updates at **60 Hz**.
- **Frequency bands** (computed dynamically from `sample_rate / 2048`):
  - **Bass:** 30–250 Hz (cleanly resolved from bin 2 upward at 48 kHz)
  - **Mid:** 250–2000 Hz
  - **High:** 2000–12000 Hz
- **Latency budget:** Target **< 60 ms** end-to-end from WASAPI buffer availability to rendered overlay frame.
- **Automatic Gain Control (AGC):** Rolling peak envelope (fast attack, ~4 s decay, noise-floor clamp) so quiet acoustic tracks and loud electronic tracks both span a dynamic 0..1 range.
- **Beat / Onset Detector:** Positive half-wave rectified spectral flux on low+mid bins compared against a short rolling mean; triggers `beat = 1.0` with a ~180 ms refractory cooldown and exponential decay.
- **Silence Detector:** Fixed **8-second** timeout — sets `isSilent = true` when raw RMS stays below `-55 dBFS` for 8 continuous seconds, and clears immediately (`isSilent = false`) on the first frame above threshold.

### Translating Audio to Murmuration Shapes (`sim/attractors.ts` & `sim/flock.ts`)
1. **Macro Shapes (Attractors):**
   - Low energy → wide, gentle single orbital drift.
   - Mid-dominant flow → sweeping 3D figure-8 ribbon curving across the monitor.
   - High bass / energetic chorus → tight swirling vortex that periodically splits into two counter-orbiting sub-flocks and merges back.
2. **Boids Physics Modulation:**
   - **Cohesion** scales with `bass` and `energy` (dense, high-contrast waves on bass swells; airy cloud on quiet parts).
   - **Alignment & Cruise Speed** scale with `mid` (smooth synchronized arcs on melodies).
   - **Wingbeat Frequency & Micro-turbulence** scale with `high` and `energy`.
3. **Propagating Beat Waves:**
   - On `beat > 0.7`, a brief lateral turn impulse is applied to birds near the leading front of the flock. Neighbor alignment carries the turn and bank angle bird-to-bird across the flock over ~0.3–0.5 seconds, creating natural starling shimmer ripples synchronized to the beat.
4. **Bounded Approximate Nearest-Neighbor Search:**
   - The 3D spatial hash caps neighbor inspection per bird (at most 24 candidates sampled from adjacent cells, selecting the closest 7 from that sample — approximate topological nearest neighbors), ensuring strictly **O(N)** frame cost even when the flock compresses tightly at 3,500 birds.

---

## 6. 3D Bird Geometry, Shaders & Visual Modes

### Sculpted 3D Starling Mesh (`render/starlingGeometry.ts`)
- Custom procedural 3D triangle mesh (~90 triangles per bird, rendered in a single GPU `InstancedMesh` draw call):
  - Tapered pointed beak, rounded head, plump aerodynamic torso, fanned/notched tail.
  - Cambered 2-segment wings (inner arm + swept outer primaries with feathered silhouette profile).
  - Vertex attributes encode normalized `wingSpan` (0 at body, 0.5 at wrist, 1.0 at primary tip) and `wingChord` so the vertex shader deforms wings organically.

### GPU Vertex Shader Wing Animation (`render/shaders.ts`)
- Per-instance attributes: `aFlapPhase`, `aGlideBlend`, `aBandIndex`, `aSeed`.
- Inner wing (`wingSpan` 0→0.5) oscillates with `sin(aFlapPhase)`; outer primaries (`wingSpan` 0.5→1.0) lag by ~0.85 rad for realistic feather whip/flex.
- As `aGlideBlend` approaches 1.0, wing amplitude damps to a slight arched glide posture and wings tuck backward slightly.

### Visual Modes
- **Realistic Starlings (`visualMode: 'starlings'`):**
  - Directional sky light + subtle grazing rim light on the 3D bird normals. When a wave of birds banks together, their sunlit backs vs. shadowed undersides create a lifelike murmuration shimmer.
  - `starlingTint: 'dark'` renders deep charcoal-iridescent plumage (ideal for light/sky/sunset wallpapers); `starlingTint: 'light'` renders soft silver-slate plumage (ideal for dark/night wallpapers).
- **Luminous Birds (`visualMode: 'luminous'`):**
  - Same sculpted 3D flapping birds with a fresnel-rim emissive shader whose hue flows across frequency bands (bass → violet/magenta, mid → cyan/teal, high → warm gold) and pulses subtly in brightness on beats.

---

## 7. Windows Overlay, System Tray & Performance Targets

### Overlay Window (`window/overlay.rs`)
- Created fullscreen over the primary monitor's exact bounds with Tauri's `"transparent": true` window configuration (required on Windows so WebView2 honors transparency rather than ignoring CSS background alpha), `WebGLRenderer({ alpha: true, premultipliedAlpha: true })`, no titlebar, no shadow, and `skip_taskbar(true)`.
- Applies Win32 extended styles: `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE`.
- **Desktop-level (`layerMode: 'desktop'`):** Enforces `HWND_BOTTOM` via `SetWindowPos` and `WM_WINDOWPOSCHANGING` subclassing, keeping the overlay behind normal windows while remaining visible over the desktop.
- **Always-on-Top (`layerMode: 'topmost'`):** Switches to `HWND_TOPMOST` (retaining `WS_EX_TRANSPARENT | WS_EX_NOACTIVATE`).
- Listens to display/resolution change events and resizes the overlay to match the primary monitor.

### System Tray & Settings Popover (`tray/mod.rs` & `src/settings/`)
- **Right-click tray menu:** Pause / Resume, Visual Mode (Starlings / Luminous), Layer (Desktop-level / Always on Top), Settings…, Quit.
- **Left-click tray icon:** Toggles a compact (~320×430 px) borderless Settings Popover anchored near the system tray (closes when focus is lost), exposing all `AppConfig` controls plus the live `AudioStatus` indicator.

### Performance & Idle Targets (Baseline: 1080p @ 60 Hz, Integrated GPU)
| State | Target FPS | CPU | GPU | Total RAM (Rust + WebView2) |
|---|---|---|---|---|
| Active (1,500 birds, default) | 60 FPS | < 8% | < 15% | < 120 MB |
| Active (3,500 birds, max) | ≥ 50 FPS | < 15% | < 30% | < 140 MB |
| Silent (faded out) or Paused | 0 FPS (halted) | < 1% | ~0% | < 100 MB |
| Fullscreen app / game active (`desktop` mode) | 0 FPS (auto-paused) | < 1% | ~0% | < 100 MB |

- **Fullscreen auto-pause:** In `desktop` mode, Rust checks every 1 second whether `SHQueryUserNotificationState` reports `QUNS_RUNNING_D3D_FULL_SCREEN` (exclusive Direct3D) **or** whether the current foreground window (excluding the desktop shell and overlay) is a visible, non-minimized window whose rect covers the full primary monitor (catching borderless fullscreen games and fullscreen videos without false-pausing on `QUNS_BUSY` Do-Not-Disturb/presentation flags). When active, rendering automatically pauses and resumes once the user returns to the desktop.

---

## 8. Testing & Verification Strategy

1. **Rust Unit Tests (`cargo test`):**
   - `audio::analysis`: Verify 40 Hz and 100 Hz sines → high bass / low high; 1 kHz sine → high mid; 6 kHz sine → high treble across **44.1 kHz, 48 kHz, and 96 kHz** (verifying decimation at 96 kHz); impulse train → beat trigger with ~180 ms refractory cooldown; 8 s zero buffer → `isSilent = true` and immediate recovery on signal.
   - `audio::capture` (format conversion helpers): Verify `f32`, `i16`, `i32`, and 24-bit-in-32-bit (`wValidBitsPerSample == 24`) multi-channel → mono `f32` conversion.
   - `config`: Verify default generation, JSON round-trip, and clamping of out-of-range values.
2. **Frontend Unit Tests (`vitest`):**
   - `spatialHash`: Verify bounded 3D neighbor queries match expected nearby birds and stay bounded under high density.
   - `flock`: Verify both **1,500-bird** and **3,500-bird** simulation steps produce finite (non-NaN) positions/velocities within speed and bounding limits across silent, calm, and high-beat `AudioFrame` inputs, and benchmark step time (< 4 ms/frame at 1,500 birds, < 10 ms/frame at 3,500 birds).
   - `attractors`: Verify smooth morphing across energy regimes and silence fade/glide state transitions.
3. **Manual Windows Verification Checklist:**
   - **Phase 0 Spike:** Confirm Tauri `"transparent": true` alpha rendering, visual Z-order (behind open apps, above wallpaper/icons with readable icon labels), 100% click-through over desktop icons, `Win+D` behavior, and `HWND_TOPMOST` toggle on Windows 11.
   - **Live Audio & Loss:** Play Spotify, Apple Music, or YouTube → birds swoop in and react visibly to bass, melody, and beat drops (< 60 ms latency feel). Disable/unplug output device → birds decay cleanly to silence (no frozen motion) and Settings shows `No Audio Device`.
   - **Device Switching:** Switch Windows default output device between speakers and headphones (while both remain plugged in) → `OnDefaultDeviceChanged` reconnects within < 500 ms and updates the Settings Popover device label.
   - **Idle & Fullscreen:** Pause music for 10 seconds → birds fly off/fade out and GPU drops to ~0%; test a borderless fullscreen game/video, a presentation window, and returning to the desktop in Desktop mode → pauses when covered and resumes cleanly on desktop return.
