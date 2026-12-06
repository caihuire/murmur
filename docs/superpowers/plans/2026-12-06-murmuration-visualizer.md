# Murmuration Music Visualizer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a lightweight Windows 11 desktop music visualizer in Tauri v2 (Rust) + Three.js (WebGL2) that renders a lifelike 3D starling murmuration floating over the existing Windows wallpaper, reacting in real time to system audio via WASAPI loopback and controlled solely through a system tray icon.

**Architecture:** The Rust backend captures the Windows default playback device via WASAPI loopback (with `IMMNotificationClient::OnDefaultDeviceChanged` hot-swap and mix-format conversion), runs a 2048-point sliding Hann FFT at ≤ 48 kHz (integer-decimated for 96/192 kHz devices) to emit 60 Hz `AudioFrame` events, manages Win32 click-through transparent overlay layering (`HWND_BOTTOM` / `HWND_TOPMOST`), and owns the system tray and JSON config. The Vite + TypeScript + Three.js frontend runs a bounded 3D Boids murmuration engine and renders 300–3,500 sculpted 3D starlings in a single GPU `InstancedMesh` draw call with vertex-shader wing animation and switchable Realistic Starlings / Luminous modes.

**Tech Stack:** Tauri v2, Rust (`windows`, `rustfft`, `serde`, `serde_json`), Vite, TypeScript, Three.js (WebGL2), Vitest.

## Global Constraints

- **Target Platform:** Windows 11 (x64) primary verified target (Windows 10 best-effort).
- **Phase 0 Gate:** Task 1 MUST pass live Windows 11 overlay verification (transparency, Z-order above wallpaper/icons & behind apps, icon label readability, 100% click-through, `Win+D`, `HWND_TOPMOST` toggle) before implementing Tasks 2–7.
- **Transparency:** Tauri window MUST declare `"transparent": true` (Windows ignores CSS alpha without it) and Three.js MUST use `WebGLRenderer({ alpha: true, premultipliedAlpha: true })`.
- **Audio Scope:** Default Windows playback endpoint (`eRender` / `eConsole`), inspected via `GetMixFormat()` including `wValidBitsPerSample` for 24-in-32 PCM.
- **FFT & Latency:** 2048-sample Hann window at ≤ 48 kHz (decimate > 48 kHz), ~16.7 ms hop (60 Hz), bands 30–250 Hz / 250–2000 Hz / 2000–12000 Hz, < 60 ms audio-to-motion latency target, fixed 8 s silence timeout (`-55 dBFS`).
- **Capture Loss:** Emit zero-energy silent `AudioFrame` immediately on capture loss/error + 500 ms stale-frame watchdog in the overlay.
- **Flock Bounds:** Approximate topological nearest neighbors (max 24 sampled candidates from spatial hash, closest 7 selected); support 300–3,500 birds (default 1,500); target 60 FPS / < 8% CPU / < 15% GPU / < 120 MB RAM at 1,500 birds, ≥ 50 FPS at 3,500 birds, ~0% GPU when paused/faded/occluded by fullscreen app.
- **PowerShell:** Use `npm.cmd` (or `npx.cmd`) in automated commands because local PowerShell execution policy may block `.ps1` shims.

---

## File Structure

| Path | Responsibility |
|---|---|
| `package.json` | Node dependencies (`three`, `@tauri-apps/api`, `vite`, `typescript`, `vitest`) & scripts |
| `tsconfig.json` | TypeScript strict config |
| `vite.config.ts` | Multi-entry Vite build (`index.html` overlay + `settings.html` popover) |
| `index.html` | Transparent overlay HTML shell |
| `settings.html` | Compact Settings Popover HTML shell |
| `src/shared/types.ts` | Shared `AudioFrame`, `AudioStatus`, `AppConfig` TypeScript interfaces |
| `src/overlay/sim/spatialHash.ts` | Bounded 3D spatial hash grid for O(N) approximate neighbor queries |
| `src/overlay/sim/attractors.ts` | Audio-driven 3D guide curves (drift / ribbon / vortex / split) |
| `src/overlay/sim/flock.ts` | 3D Boids simulation, banking, flap-glide cycles, propagating beat waves |
| `src/overlay/render/starlingGeometry.ts` | Sculpted 3D starling BufferGeometry with wing-span/chord attributes |
| `src/overlay/render/shaders.ts` | GPU vertex-shader wing flex + Realistic Starlings & Luminous fragment shaders |
| `src/overlay/render/renderer.ts` | Three.js WebGL2 `InstancedMesh` scene, lighting, opacity/tint, render loop |
| `src/overlay/main.ts` | Overlay bootstrap, Tauri event listeners, 500 ms stale-frame watchdog, idle halt |
| `src/settings/main.ts` | Settings Popover UI bindings & live `AudioStatus` indicator |
| `src-tauri/Cargo.toml` | Rust dependencies (`tauri`, `windows`, `rustfft`, `serde`, `serde_json`, `dirs`) |
| `src-tauri/tauri.conf.json` | Tauri v2 app config, transparent overlay & settings window definitions |
| `src-tauri/src/config/mod.rs` | `AppConfig` struct, validation/clamping, JSON persistence in `%APPDATA%` |
| `src-tauri/src/window/overlay.rs` | Win32 `WS_EX_LAYERED \| WS_EX_TRANSPARENT \| WS_EX_TOOLWINDOW \| WS_EX_NOACTIVATE`, `HWND_BOTTOM`/`HWND_TOPMOST` subclassing, monitor resize, fullscreen occlusion check |
| `src-tauri/src/audio/format.rs` | `WAVEFORMATEX`/`WAVEFORMATEXTENSIBLE` mix-format decoding (`f32`, `i16`, `i32`, 24-in-32) → mono `f32` + high-rate decimation |
| `src-tauri/src/audio/analysis.rs` | 2048-pt Hann FFT, 30–250 / 250–2000 / 2000–12000 Hz bands, AGC, spectral-flux beat detector, 8 s silence detector |
| `src-tauri/src/audio/capture.rs` | WASAPI loopback thread, `IMMNotificationClient::OnDefaultDeviceChanged`, error recovery, zero-frame emission |
| `src-tauri/src/audio/mod.rs` | Audio module exports & Tauri emitter wiring |
| `src-tauri/src/tray/mod.rs` | System tray icon, right-click quick menu, left-click Settings Popover toggle |
| `src-tauri/src/lib.rs` | Tauri builder, managed state, IPC commands (`get_config`, `update_config`, `get_audio_status`) |
| `src-tauri/src/main.rs` | Windows subsystem entrypoint |

---

### Task 1: Phase 0 — Tauri v2 Transparent Click-Through Overlay Prototype (Gate)

**Files:**
- Create: `.gitignore`, `package.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `settings.html`, `src/overlay/main.ts`
- Create: `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`
- Create: `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/window/mod.rs`, `src-tauri/src/window/overlay.rs`
- Create: `src-tauri/icons/icon.png` (generated minimal 32×32 bird tray icon)

**Interfaces:**
- Produces (Rust):
  - `window::overlay::LayerMode` (`Desktop | Topmost`)
  - `window::overlay::configure_overlay_window(window: &tauri::WebviewWindow, mode: LayerMode) -> Result<(), String>`
  - `window::overlay::set_layer_mode(window: &tauri::WebviewWindow, mode: LayerMode) -> Result<(), String>`
  - `window::overlay::is_fullscreen_app_active(overlay_hwnd: isize) -> bool`

- [ ] **Step 1: Create `.gitignore`, `package.json`, `tsconfig.json`, `vite.config.ts`, and placeholder `settings.html`**

Create `.gitignore`:
```gitignore
node_modules/
dist/
src-tauri/target/
*.log
.DS_Store
```

Create `package.json`:
```json
{
  "name": "murmuration-visualizer",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build",
    "test": "vitest run",
    "tauri": "tauri"
  },
  "dependencies": {
    "@tauri-apps/api": "^2.2.0",
    "three": "^0.172.0"
  },
  "devDependencies": {
    "@tauri-apps/cli": "^2.2.0",
    "@types/three": "^0.172.0",
    "typescript": "^5.7.2",
    "vite": "^6.0.7",
    "vitest": "^3.0.4"
  }
}
```

Create `tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "useDefineForClassFields": true,
    "module": "ESNext",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "skipLibCheck": true,
    "moduleResolution": "bundler",
    "allowImportingTsExtensions": true,
    "isolatedModules": true,
    "moduleDetection": "force",
    "noEmit": true,
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true
  },
  "include": ["src"]
}
```

Create `vite.config.ts` (ESM-safe path resolution with `fileURLToPath`):
```ts
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        overlay: resolve(rootDir, 'index.html'),
        settings: resolve(rootDir, 'settings.html'),
      },
    },
  },
});
```

Create placeholder `settings.html` (replaced with full UI in Task 7 so multi-page Vite builds cleanly at Phase 0):
```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Murmuration Settings</title>
  </head>
  <body>
    <p>Settings placeholder</p>
  </body>
</html>
```

- [ ] **Step 2: Install Node dependencies**

Run: `npm.cmd install`
Expected: `node_modules/` created cleanly with zero errors.

- [ ] **Step 3: Create Tauri v2 backend scaffold (`Cargo.toml`, `build.rs`, `tauri.conf.json`, `capabilities/default.json`)**

Create `src-tauri/Cargo.toml`:
```toml
[package]
name = "murmuration-visualizer"
version = "0.1.0"
edition = "2021"

[lib]
name = "murmuration_visualizer_lib"
crate-type = ["staticlib", "cdylib", "rlib"]

[build-dependencies]
tauri-build = { version = "2", features = [] }

[dependencies]
tauri = { version = "2", features = ["tray-icon", "image-png"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
rustfft = "6.2"
dirs = "6"

[target.'cfg(windows)'.dependencies]
windows = { version = "0.58", features = [
  "Win32_Foundation",
  "Win32_Graphics_Gdi",
  "Win32_Media_Audio",
  "Win32_Media_KernelStreaming",
  "Win32_Media_Multimedia",
  "Win32_System_Com",
  "Win32_System_Threading",
  "Win32_UI_Shell",
  "Win32_UI_WindowsAndMessaging",
] }
```

Create `src-tauri/build.rs`:
```rust
fn main() {
    tauri_build::build()
}
```

Create `src-tauri/tauri.conf.json`:
```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "Murmuration Visualizer",
  "version": "0.1.0",
  "identifier": "com.murmuration.visualizer",
  "build": {
    "beforeDevCommand": "npm.cmd run dev",
    "devUrl": "http://localhost:1420",
    "beforeBuildCommand": "npm.cmd run build",
    "frontendDist": "../dist"
  },
  "app": {
    "windows": [
      {
        "label": "overlay",
        "title": "Murmuration Overlay",
        "url": "index.html",
        "transparent": true,
        "decorations": false,
        "shadow": false,
        "skipTaskbar": true,
        "resizable": false,
        "focus": false,
        "visible": false
      }
    ],
    "security": {
      "csp": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost"
    }
  }
}
```

Create `src-tauri/capabilities/default.json`:
```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "default",
  "description": "Default capabilities for overlay and settings windows",
  "windows": ["overlay", "settings"],
  "permissions": [
    "core:default",
    "core:event:default",
    "core:window:default"
  ]
}
```

- [ ] **Step 4: Implement Win32 overlay layering & click-through (`src-tauri/src/window/overlay.rs`)**

Create `src-tauri/src/window/mod.rs`:
```rust
pub mod overlay;
```

Create `src-tauri/src/window/overlay.rs`:
```rust
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::WebviewWindow;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum LayerMode {
    Desktop = 0,
    Topmost = 1,
}

static CURRENT_LAYER_MODE: AtomicU8 = AtomicU8::new(LayerMode::Desktop as u8);

#[cfg(windows)]
mod win {
    use super::{LayerMode, CURRENT_LAYER_MODE};
    use std::sync::atomic::Ordering;
    use windows::Win32::Foundation::{
        GetLastError, SetLastError, ERROR_SUCCESS, HWND, LPARAM, LRESULT, RECT, WPARAM,
    };
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
    };
    use windows::Win32::UI::Shell::{
        DefSubclassProc, SHQueryUserNotificationState, SetWindowSubclass,
        QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, IsIconic,
        IsWindowVisible, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, HWND_BOTTOM,
        HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, WINDOWPOS,
        WM_DISPLAYCHANGE, WM_WINDOWPOSCHANGING, WS_EX_LAYERED, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
    };

    const SUBCLASS_ID: usize = 0x4D55_524D;

    unsafe extern "system" fn overlay_subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _uid: usize,
        _ref_data: usize,
    ) -> LRESULT {
        if msg == WM_WINDOWPOSCHANGING {
            let mode = CURRENT_LAYER_MODE.load(Ordering::Relaxed);
            if mode == LayerMode::Desktop as u8 && lparam.0 != 0 {
                let wp = &mut *(lparam.0 as *mut WINDOWPOS);
                wp.hwndInsertAfter = HWND_BOTTOM;
                wp.flags |= SWP_NOACTIVATE;
            }
        } else if msg == WM_DISPLAYCHANGE {
            let _ = resize_to_primary_monitor(hwnd, current_layer_mode());
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    fn current_layer_mode() -> LayerMode {
        if CURRENT_LAYER_MODE.load(Ordering::Relaxed) == LayerMode::Topmost as u8 {
            LayerMode::Topmost
        } else {
            LayerMode::Desktop
        }
    }

    pub fn primary_monitor_rect() -> RECT {
        unsafe {
            let pt = windows::Win32::Foundation::POINT { x: 0, y: 0 };
            let hmon = MonitorFromPoint(pt, MONITOR_DEFAULTTOPRIMARY);
            let mut mi = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(hmon, &mut mi).as_bool() {
                mi.rcMonitor
            } else {
                RECT { left: 0, top: 0, right: 1920, bottom: 1080 }
            }
        }
    }

    pub fn resize_to_primary_monitor(hwnd: HWND, mode: LayerMode) -> Result<(), String> {
        let rc = primary_monitor_rect();
        let insert_after = match mode {
            LayerMode::Desktop => HWND_BOTTOM,
            LayerMode::Topmost => HWND_TOPMOST,
        };
        unsafe {
            SetWindowPos(
                hwnd,
                insert_after,
                rc.left,
                rc.top,
                rc.right - rc.left,
                rc.bottom - rc.top,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
            .map_err(|e| format!("SetWindowPos failed: {e}"))
        }
    }

    pub fn apply_overlay_styles(hwnd: HWND, mode: LayerMode) -> Result<(), String> {
        CURRENT_LAYER_MODE.store(mode as u8, Ordering::Relaxed);
        unsafe {
            let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let desired = ex
                | (WS_EX_LAYERED.0 as isize)
                | (WS_EX_TRANSPARENT.0 as isize)
                | (WS_EX_TOOLWINDOW.0 as isize)
                | (WS_EX_NOACTIVATE.0 as isize);
            SetLastError(ERROR_SUCCESS);
            let prev = SetWindowLongPtrW(hwnd, GWL_EXSTYLE, desired);
            if prev == 0 {
                let err = GetLastError();
                if err != ERROR_SUCCESS {
                    return Err(format!("SetWindowLongPtrW failed with Win32 error {:?}", err));
                }
            }
            if !SetWindowSubclass(hwnd, Some(overlay_subclass_proc), SUBCLASS_ID, 0).as_bool() {
                return Err("SetWindowSubclass failed".to_string());
            }
        }
        resize_to_primary_monitor(hwnd, mode)
    }

    pub fn update_layer_mode(hwnd: HWND, mode: LayerMode) -> Result<(), String> {
        CURRENT_LAYER_MODE.store(mode as u8, Ordering::Relaxed);
        let insert_after = match mode {
            LayerMode::Desktop => HWND_BOTTOM,
            LayerMode::Topmost => HWND_TOPMOST,
        };
        unsafe {
            SetWindowPos(
                hwnd,
                insert_after,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
            .map_err(|e| format!("SetWindowPos layer update failed: {e}"))
        }
    }

    pub fn is_fullscreen_occluded(overlay_hwnd: isize) -> bool {
        unsafe {
            if let Ok(state) = SHQueryUserNotificationState() {
                if state == QUNS_RUNNING_D3D_FULL_SCREEN {
                    return true;
                }
            }
            let fg = GetForegroundWindow();
            if fg.0.is_null() || fg.0 as isize == overlay_hwnd {
                return false;
            }
            if !IsWindowVisible(fg).as_bool() || IsIconic(fg).as_bool() {
                return false;
            }
            let mut class_buf = [0u16; 64];
            let len = GetClassNameW(fg, &mut class_buf) as usize;
            let class_name = String::from_utf16_lossy(&class_buf[..len]);
            if matches!(
                class_name.as_str(),
                "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
            ) {
                return false;
            }
            let mut fg_rect = RECT::default();
            if GetWindowRect(fg, &mut fg_rect).is_err() {
                return false;
            }
            let mon = primary_monitor_rect();
            fg_rect.left <= mon.left
                && fg_rect.top <= mon.top
                && fg_rect.right >= mon.right
                && fg_rect.bottom >= mon.bottom
        }
    }
}

pub fn configure_overlay_window(window: &WebviewWindow, mode: LayerMode) -> Result<(), String> {
    window
        .set_ignore_cursor_events(true)
        .map_err(|e| format!("set_ignore_cursor_events failed: {e}"))?;
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| format!("hwnd error: {e}"))?;
        win::apply_overlay_styles(windows::Win32::Foundation::HWND(hwnd.0), mode)?;
    }
    window
        .show()
        .map_err(|e| format!("show overlay window failed: {e}"))?;
    Ok(())
}

pub fn set_layer_mode(window: &WebviewWindow, mode: LayerMode) -> Result<(), String> {
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().map_err(|e| format!("hwnd error: {e}"))?;
        win::update_layer_mode(windows::Win32::Foundation::HWND(hwnd.0), mode)?;
    }
    Ok(())
}

pub fn is_fullscreen_app_active(overlay_hwnd: isize) -> bool {
    #[cfg(windows)]
    {
        win::is_fullscreen_occluded(overlay_hwnd)
    }
    #[cfg(not(windows))]
    {
        let _ = overlay_hwnd;
        false
    }
}
```

- [ ] **Step 5: Create minimal Phase 0 overlay HTML/TS + `lib.rs` with tray layer toggle to test on Windows 11**

Create `index.html`:
```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Murmuration Overlay</title>
    <style>
      html, body, #app {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
        background: transparent !important;
      }
      canvas {
        display: block;
        width: 100%;
        height: 100%;
        background: transparent !important;
      }
    </style>
  </head>
  <body>
    <canvas id="canvas"></canvas>
    <script type="module" src="/src/overlay/main.ts"></script>
  </body>
</html>
```

Create minimal Phase 0 `src/overlay/main.ts` using **Three.js WebGL2** (`alpha: true, premultipliedAlpha: true`) to prove the exact WebGL2 transparent rendering path on Windows 11:
```ts
import * as THREE from 'three';

const canvas = document.getElementById('canvas') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({
  canvas,
  alpha: true,
  antialias: true,
  premultipliedAlpha: true,
});
renderer.setClearColor(0x000000, 0);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 1000);
camera.position.z = 120;

const count = 80;
const geo = new THREE.ConeGeometry(0.9, 2.8, 4);
geo.rotateZ(-Math.PI / 2);
const mat = new THREE.MeshBasicMaterial({ color: 0x161822, transparent: true, opacity: 0.85 });
const mesh = new THREE.InstancedMesh(geo, mat, count);
scene.add(mesh);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight, false);
});

const dummy = new THREE.Object3D();
let t = 0;
function loop() {
  t += 0.02;
  for (let i = 0; i < count; i++) {
    const a = t + i * 0.11;
    dummy.position.set(Math.sin(a * 0.9) * 52, Math.sin(a * 1.8) * 24, Math.cos(a * 0.7) * 20);
    dummy.rotation.set(0, 0, Math.cos(a * 0.9) * 0.5);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}
loop();
```

Create `src-tauri/src/main.rs`:
```rust
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    murmuration_visualizer_lib::run();
}
```

Create Phase 0 `src-tauri/src/lib.rs` (loading `icons/icon.png` for the tray icon):
```rust
mod window;

use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager,
};
use window::overlay::{configure_overlay_window, set_layer_mode, LayerMode};

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let overlay = app.get_webview_window("overlay").expect("overlay window");
            configure_overlay_window(&overlay, LayerMode::Desktop)
                .expect("configure overlay window");

            let desktop_item = MenuItem::with_id(app, "layer_desktop", "Layer: Desktop-level", true, None::<&str>)?;
            let topmost_item = MenuItem::with_id(app, "layer_topmost", "Layer: Always on Top", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&desktop_item, &topmost_item, &quit_item])?;

            let tray_icon = Image::from_bytes(include_bytes!("../icons/icon.png"))
                .expect("load tray icon");

            TrayIconBuilder::new()
                .icon(tray_icon)
                .menu(&menu)
                .tooltip("Murmuration Visualizer (Phase 0 Spike)")
                .on_menu_event(|app, event| {
                    if let Some(overlay) = app.get_webview_window("overlay") {
                        match event.id.as_ref() {
                            "layer_desktop" => { let _ = set_layer_mode(&overlay, LayerMode::Desktop); }
                            "layer_topmost" => { let _ = set_layer_mode(&overlay, LayerMode::Topmost); }
                            "quit" => app.exit(0),
                            _ => {}
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
```

- [ ] **Step 5b: Generate `src-tauri/icons/icon.png` and Windows `.ico` bundle icons**

Generate a clean 256×256 bird silhouette PNG at `src-tauri/icons/icon.png` (via a short Node/Python script writing a valid RGBA PNG), then generate the full Tauri icon set (`icon.ico`, `32x32.png`, `128x128.png`, etc.):
```powershell
npx.cmd tauri icon src-tauri/icons/icon.png
```
Expected: `src-tauri/icons/icon.ico` and PNG icon variants created cleanly.

- [ ] **Step 6: Verify production frontend build & run Phase 0 live Windows 11 gate**

Run production frontend build first: `npm.cmd run build`
Expected: `dist/index.html` and `dist/settings.html` build cleanly with zero TypeScript or Vite errors.

Then run: `npx.cmd tauri dev` (outside sandbox so Windows displays the overlay)
Verify on Windows 11:
1. WebGL2 Three.js 3D shapes render cleanly with 100% transparent background over existing Windows wallpaper.
2. Desktop icons underneath are 100% clickable, double-clickable, and draggable, and icon labels remain readable.
3. Opening Chrome/Explorer covers the overlay cleanly in Desktop-level mode.
4. `Win+D` (Show Desktop) behaves cleanly.
5. Tray icon appears cleanly in the Windows notification area; right-clicking → `Layer: Always on Top` brings shapes over open windows while remaining 100% click-through; switching back to `Layer: Desktop-level` sends them behind open windows.
6. Overlay does not appear in Taskbar or `Alt+Tab`.

- [ ] **Step 7: Commit Phase 0 verified scaffold**

```powershell
git add .gitignore package.json package-lock.json tsconfig.json vite.config.ts index.html settings.html src/ src-tauri/
git commit -m "feat: scaffold Tauri v2 transparent click-through Windows overlay (Phase 0)"
```

---

### Task 2: Persisted `AppConfig` & Shared Data Contracts

**Files:**
- Create: `src-tauri/src/config/mod.rs`
- Create: `src/shared/types.ts`

**Interfaces:**
- Produces (Rust):
  - `config::VisualMode` (`Starlings | Luminous`)
  - `config::LayerSetting` (`Desktop | Topmost`)
  - `config::StarlingTint` (`Dark | Light`)
  - `config::SilenceBehavior` (`Fade | Glide`)
  - `config::AppConfig` (`Default`, `clamp()`, `load()`, `save()`)
- Produces (TS): `AudioFrame`, `AudioStatus`, `AppConfig`, `DEFAULT_CONFIG`

- [ ] **Step 1: Wire `mod config;` in `src-tauri/src/lib.rs` and write failing Rust unit tests in `src-tauri/src/config/mod.rs`**

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_config_matches_spec() {
        let cfg = AppConfig::default();
        assert!(!cfg.paused);
        assert_eq!(cfg.visual_mode, VisualMode::Starlings);
        assert_eq!(cfg.layer_mode, LayerSetting::Desktop);
        assert_eq!(cfg.starling_tint, StarlingTint::Dark);
        assert!((cfg.opacity - 0.92).abs() < 1e-6);
        assert_eq!(cfg.flock_size, 1500);
        assert!((cfg.sensitivity - 1.0).abs() < 1e-6);
        assert_eq!(cfg.silence_behavior, SilenceBehavior::Fade);
    }

    #[test]
    fn clamp_enforces_spec_bounds() {
        let mut cfg = AppConfig {
            opacity: 5.0,
            flock_size: 99999,
            sensitivity: -2.0,
            ..Default::default()
        };
        cfg.clamp();
        assert_eq!(cfg.opacity, 1.0);
        assert_eq!(cfg.flock_size, 3500);
        assert_eq!(cfg.sensitivity, 0.3);
    }

    #[test]
    fn json_round_trip_uses_camel_case() {
        let cfg = AppConfig::default();
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(json.contains("\"visualMode\":\"starlings\""));
        assert!(json.contains("\"flockSize\":1500"));
        let decoded: AppConfig = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, cfg);
    }
}
```

- [ ] **Step 2: Run `cargo test` to verify failure before implementation**

Run: `cargo test --manifest-path src-tauri/Cargo.toml config::tests`
Expected: FAIL (module not yet wired / structs missing).

- [ ] **Step 3: Implement `src-tauri/src/config/mod.rs` and `src/shared/types.ts`**

Implement `AppConfig`, `clamp()`, `config_path()` (`%APPDATA%\murmuration-visualizer\config.json`), `load()`, and `save()` in `src-tauri/src/config/mod.rs`, plus `src/shared/types.ts`:
```ts
export interface AudioFrame {
  bass: number;
  mid: number;
  high: number;
  energy: number;
  beat: number;
  isSilent: boolean;
  captureEpochMs: number;
}

export interface AudioStatus {
  state: 'listening' | 'silent' | 'no_device' | 'error';
  deviceName: string | null;
  detail: string | null;
}

export interface AppConfig {
  paused: boolean;
  visualMode: 'starlings' | 'luminous';
  layerMode: 'desktop' | 'topmost';
  starlingTint: 'dark' | 'light';
  opacity: number;
  flockSize: number;
  sensitivity: number;
  silenceBehavior: 'fade' | 'glide';
}

export const DEFAULT_CONFIG: AppConfig = {
  paused: false,
  visualMode: 'starlings',
  layerMode: 'desktop',
  starlingTint: 'dark',
  opacity: 0.92,
  flockSize: 1500,
  sensitivity: 1.0,
  silenceBehavior: 'fade',
};
```

- [ ] **Step 4: Run `cargo test` and `npm.cmd run build` to verify pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml config::tests`
Expected: `test result: ok. 3 passed; 0 failed` (explicitly verify 3 tests ran).

- [ ] **Step 5: Commit**

```powershell
git add src-tauri/src/config/ src/shared/types.ts src-tauri/src/lib.rs
git commit -m "feat: add AppConfig persistence and shared data contracts"
```

---

### Task 3: PCM Format Decoder, High-Rate Decimator & 2048-pt FFT Analyzer

**Files:**
- Create: `src-tauri/src/audio/mod.rs` (exports `pub mod format; pub mod analysis;`)
- Create: `src-tauri/src/audio/format.rs`
- Create: `src-tauri/src/audio/analysis.rs`
- Modify: `src-tauri/src/lib.rs` (wire `mod audio;`)

**Interfaces:**
- Produces:
  - `audio::format::SampleFormat` (`Float32 | Int16 | Int32 { valid_bits: u16 }`)
  - `audio::format::decode_to_mono_f32(bytes: &[u8], channels: usize, fmt: SampleFormat) -> Vec<f32>`
  - `audio::format::Decimator::new(input_sample_rate: u32)` → `effective_sample_rate() -> u32`, `push(&mut self, samples: &[f32], out: &mut Vec<f32>)`
  - `audio::analysis::AudioFrame` (matches TS contract, `#[serde(rename_all = "camelCase")]`)
  - `audio::analysis::AudioAnalyzer::new(sample_rate: u32)` → `push_samples(&mut self, mono: &[f32]) -> Vec<AudioFrame>`

- [ ] **Step 1: Wire `mod audio;` in `src-tauri/src/lib.rs`, create `src-tauri/src/audio/mod.rs`, and write failing unit tests in `format.rs` and `analysis.rs`**

Tests to include:
1. `decode_to_mono_f32`: stereo `f32`, stereo `i16`, stereo `i32`, and **24-bit PCM packed in 32-bit container (`valid_bits = 24`)** where `0x7FFF_FF00` normalizes to `~1.0`.
2. `Decimator`:
   - 48 kHz stays 48 kHz (factor 1); 96 kHz decimates 2× to 48 kHz; 192 kHz decimates 4× to 48 kHz.
   - **Anti-aliasing test:** Inject a 32 kHz sine tone at 96 kHz input (above the 24 kHz output Nyquist) through `Decimator` → RMS of output is attenuated by **> 40 dB** (`< 0.01`) so it does not alias into measured audible bands.
3. `AudioAnalyzer`:
   - 40 Hz sine at **44.1 kHz, 48 kHz, and 96 kHz** (through `Decimator`) → `bass > 0.6`, `high < 0.15`.
   - 100 Hz sine at 48 kHz → `bass > 0.6`, `high < 0.15`.
   - 1 kHz sine at 48 kHz → `mid > 0.6`, `bass < 0.15`, `high < 0.15`.
   - 6 kHz sine at 48 kHz → `high > 0.6`, `bass < 0.15`.
   - **Irregular / multi-hop packets:** Pushing a 2,400-sample chunk at 48 kHz returns **3** `AudioFrame`s in one call (`2400 / 800 == 3`); pushing ten 160-sample chunks returns **2** `AudioFrame`s total without losing samples.
   - Impulse train (every 500 ms) → triggers `beat >= 0.8` and enforces ~180 ms refractory cooldown.
   - 8.1 seconds of zero samples → `is_silent == true`; subsequent non-silent buffer → `is_silent == false` immediately.

- [ ] **Step 2: Run `cargo test` to verify failure**

Run: `cargo test --manifest-path src-tauri/Cargo.toml audio::`
Expected: FAIL (compile error / stub panic).

- [ ] **Step 3: Implement `src-tauri/src/audio/format.rs` and `src-tauri/src/audio/analysis.rs`**

- `decode_to_mono_f32`: averages all channels per frame; for `Int32 { valid_bits: 24 }`, shifts right by 8 (`(sample >> 8) as f32 / 8_388_608.0`), for `valid_bits: 32`, divides by `2_147_483_648.0`.
- `Decimator`: computes integer `factor = ((input_rate as f32) / 48_000.0).ceil().max(1.0) as usize`. When `factor > 1`, applies a **31-tap Blackman-windowed sinc anti-aliasing low-pass FIR filter** (cutoff at `0.42 / factor` of input sample rate, normalized to unit DC gain) before emitting every `factor`-th sample.
- `AudioAnalyzer`: 2048-sample ring buffer, Hann window, `rustfft` planner, hop size `round(effective_rate / 60.0)` (~800 samples at 48 kHz); `push_samples` loops over all incoming samples and pushes an `AudioFrame` into the returned `Vec<AudioFrame>` every time `samples_since_hop >= hop_size`, dynamic bin indices for `30..250 Hz`, `250..2000 Hz`, `2000..12000 Hz`, rolling AGC (fast attack `0.35`, slow decay `0.994`, noise floor `0.002`), positive spectral flux onset detector with 180 ms refractory cooldown, fixed 8.0 s silence timer at `-55 dBFS` (`rms < 0.00178`).

- [ ] **Step 4: Run `cargo test` to verify all audio DSP tests pass**

Run: `cargo test --manifest-path src-tauri/Cargo.toml audio::`
Expected: `test result: ok.` with all format, decimation/anti-aliasing, 40/100/1k/6k Hz (44.1/48/96 kHz), multi-hop packet, beat, and 8 s silence tests passing (verify exact non-zero test count ≥ 10).

- [ ] **Step 5: Commit**

```powershell
git add src-tauri/src/audio/ src-tauri/src/lib.rs
git commit -m "feat: add WASAPI PCM decoder, anti-aliased decimator, and 2048-pt FFT analyzer"
```

---

### Task 4: WASAPI Loopback Capture Thread & Hot-Swap (`IMMNotificationClient`)

**Files:**
- Create: `src-tauri/src/audio/capture.rs`
- Create: `src-tauri/src/audio/mod.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Consumes: `audio::format::{decode_to_mono_f32, Decimator, SampleFormat}`, `audio::analysis::{AudioAnalyzer, AudioFrame}`
- Produces:
  - `audio::AudioStatus` (`state`, `device_name`, `detail`)
  - `audio::start_audio_thread(app: tauri::AppHandle, status_state: Arc<Mutex<AudioStatus>>)`

- [ ] **Step 1: Implement `src-tauri/src/audio/capture.rs` and `src-tauri/src/audio/mod.rs`**

Key implementation details:
- Dedicated OS thread initialized with `CoInitializeEx(None, COINIT_MULTITHREADED)`.
- Registers an `IMMNotificationClient` COM implementation (`#[implement(IMMNotificationClient)]`) on `IMMDeviceEnumerator` holding both an `AtomicBool` (`device_changed`) and a Win32 auto-reset event handle (`CreateEventW`, `device_change_event`). `OnDefaultDeviceChanged(eRender, eConsole, _)` sets `device_changed = true` **and** calls `SetEvent(device_change_event)` so the capture thread wakes up immediately even when the old device is completely silent.
- Opens default render endpoint via `GetDefaultAudioEndpoint(eRender, eConsole)`, queries friendly device name from `IPropertyStore` (`PKEY_Device_FriendlyName`), activates `IAudioClient`, inspects `GetMixFormat()` (`wFormatTag`, `SubFormat`, `wBitsPerSample`, `wValidBitsPerSample`, `nChannels`, `nSamplesPerSec`), calls `Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK, ...)` (separate `ShareMode` and OR-ed `StreamFlags` arguments, attaching an `audio_ready_event`), and waits in the capture loop via `WaitForMultipleObjects(&[audio_ready_event, device_change_event], false, 20)` (instant wake on audio or device change, bounded 20 ms fallback for silence) while draining all available packets via `IAudioCaptureClient::GetBuffer`.
- Stamps each emitted `AudioFrame.capture_epoch_ms` with Unix epoch milliseconds (`SystemTime::now().duration_since(UNIX_EPOCH).as_secs_f64() * 1000.0`) right when the WASAPI packet is read from `GetBuffer`. In the overlay, beat-event telemetry computes `(performance.timeOrigin + performance.now()) - frame.captureEpochMs` right after `renderer.render()` so Rust and WebView2 share the exact same local Unix epoch clock origin.
- On `AUDCLNT_E_DEVICE_INVALIDATED`, `device_changed == true`, or missing device:
  - Immediately emits `AudioFrame::zero_silent()` to `"audio-frame"` so the overlay never freezes on stale audio.
  - Emits updated `AudioStatus` to `"audio-status"`.
  - If `device_changed`, reconnects immediately; on error/missing device, waits via `WaitForSingleObject(device_change_event, backoff_ms)` (200 ms → 2 s backoff) so any default-device change interrupts the retry wait immediately instead of sleeping through it.
- Emits `AudioFrame` at ~60 Hz on `"audio-frame"` and updates `AudioStatus` (`listening` vs `silent`) when silence state flips.

- [ ] **Step 2: Wire `start_audio_thread` in `src-tauri/src/lib.rs` and verify build**

Run: `cargo test --manifest-path src-tauri/Cargo.toml`
Expected: Compiles cleanly and all unit tests PASS.

- [ ] **Step 3: Commit**

```powershell
git add src-tauri/src/audio/ src-tauri/src/lib.rs
git commit -m "feat: add WASAPI loopback capture with IMMNotificationClient hot-swap"
```

---

### Task 5: 3D Murmuration Simulation Engine (Spatial Hash, Attractors, Boids)

**Files:**
- Create: `src/overlay/sim/spatialHash.ts`
- Create: `src/overlay/sim/attractors.ts`
- Create: `src/overlay/sim/flock.ts`
- Test: `src/overlay/sim/__tests__/sim.test.ts`

**Interfaces:**
- Consumes: `AudioFrame`, `AppConfig` from `src/shared/types.ts`
- Produces:
  - `SpatialHash3D` (`clear()`, `insert(id, x, y, z)`, `queryApproximateNearest(x, y, z, selfId, maxCandidates, k, outIds) -> number`)
  - `AttractorSystem` (`update(dt, audio, sensitivity) -> AttractorState`)
  - `FlockSimulation` (`constructor(maxBirds)`, `setCount(n)`, `step(dt, audio, sensitivity, silenceBehavior)`, typed arrays `pos`, `vel`, `bank`, `flapPhase`, `glideBlend`, `bandIndex`, `seed`, `visibilityAlpha`)

- [ ] **Step 1: Write failing Vitest tests in `src/overlay/sim/__tests__/sim.test.ts`**

Tests to include:
1. `SpatialHash3D`: inserts 200 birds in 3D, queries approximate nearest 7 (with `maxCandidates = 24`), verifies self is excluded, returned count ≤ 7, and distances are sorted/within neighborhood radius; also verifies high-density cluster (all 200 birds in one cell) inspects at most 24 candidates.
2. `AttractorSystem`: verifies calm audio produces single drift, mid audio produces sweeping ribbon, high bass enables dual counter-vortex split.
3. `FlockSimulation`:
   - Steps 120 frames at **1,500 birds** across silent, calm, and `beat = 1.0` frames → all `pos`, `vel`, `bank` values are finite (no `NaN`/`Infinity`) and within speed/bounds limits.
   - Steps 60 frames at **3,500 birds** (max) → all values finite and within speed/bounds limits.
   - Silence fade: when `audio.isSilent = true` and `silenceBehavior = 'fade'`, `visibilityAlpha` smoothly drops to `0.0` within ~2 s and recovers toward `1.0` when `isSilent = false`.
4. Separate timing benchmark (`src/overlay/sim/__tests__/sim.bench.ts`, run via `npx.cmd vitest bench` on the target Windows 11 machine `Martin_HOME` — kept separate from deterministic unit tests): measures average step time at 1,500 birds (target < 4 ms/frame) and 3,500 birds (target < 10 ms/frame).

- [ ] **Step 2: Run Vitest to verify failure**

Run: `npm.cmd test`
Expected: FAIL (modules not yet created).

- [ ] **Step 3: Implement `spatialHash.ts`, `attractors.ts`, and `flock.ts`**

- `spatialHash.ts`: flat pre-allocated cell buckets (zero per-frame GC allocations) with `maxCandidates = 24`, keeping the closest `k = 7` approximate topological neighbors.
- `attractors.ts`: smoothly blends between wide orbital drift, sweeping 3D figure-8 ribbon, and dual counter-orbiting vortex attractors based on `bass`, `mid`, and `energy`.
- `flock.ts`: Structure-of-Arrays (`Float32Array`) for cache-friendly updates; modulates cohesion (`bass`), alignment & cruise speed (`mid`), wingbeat rate (`high`), propagating beat-wave turn impulse starting at the flock's leading front on `beat > 0.7`, centripetal banking, natural flap-and-glide rhythm, and smooth `visibilityAlpha` fade-out/swoop-in.

- [ ] **Step 4: Run Vitest to verify all simulation tests pass**

Run: `npm.cmd test`
Expected: All tests PASS within step-time budgets.

- [ ] **Step 5: Commit**

```powershell
git add src/overlay/sim/
git commit -m "feat: add 3D murmuration simulation engine with bounded spatial hash"
```

---

### Task 6: Sculpted 3D Starling Geometry, GPU Wing Shaders & Overlay Renderer

**Files:**
- Create: `src/overlay/render/starlingGeometry.ts`
- Create: `src/overlay/render/shaders.ts`
- Create: `src/overlay/render/renderer.ts`
- Modify: `src/overlay/main.ts`

**Interfaces:**
- Consumes: `FlockSimulation`, `AudioFrame`, `AppConfig`
- Produces: `MurmurationRenderer` (`updateConfig(cfg)`, `render(sim, audio)`, `clear()`, `resize(w, h)`, `dispose()`)

- [ ] **Step 1: Implement `src/overlay/render/starlingGeometry.ts`**

Build a sculpted procedural 3D `THREE.BufferGeometry` (~90 triangles) with:
- Tapered pointed beak, rounded head, contoured aerodynamic torso, fanned/notched tail.
- Cambered 2-segment left & right wings (inner arm + swept tapered primary feathers).
- Per-vertex attributes: `position`, `normal`, `aWingSpan` (`0.0` at torso, `0.5` at wrist, `1.0` at primary tip), `aWingSide` (`-1.0` left, `+1.0` right, `0.0` body), `aWingChord`.

- [ ] **Step 2: Implement `src/overlay/render/shaders.ts`**

Custom `ShaderMaterial` supporting both visual modes via `uVisualMode` uniform (`0 = starlings`, `1 = luminous`):
- **Vertex shader:**
  - Applies per-instance orientation matrix (aligned to velocity + rolled by `bank`), scale, and position.
  - Animates 2-segment wing flex using `aFlapPhase` and `aGlideBlend`: inner arm bends with `sin(aFlapPhase)`, outer primaries lag by `0.85 rad` for organic feather whip, and wings arch/tuck smoothly as `aGlideBlend → 1.0`.
- **Fragment shader:**
  - Mode 0 (**Realistic Starlings**): directional sky light + subtle grazing rim sheen on the 3D bird normals (creating real murmuration banking shimmer waves), with `uTint` switching cleanly between deep charcoal-iridescent (`dark`) and soft silver-slate (`light`), multiplied by `uOpacity * uVisibility`.
  - Mode 1 (**Luminous Birds**): fresnel-rim emissive glow whose hue shifts by `aBandIndex` + live `uBass`/`uMid`/`uHigh` (violet/magenta, cyan/teal, warm gold) with subtle beat brightness pulse.

- [ ] **Step 3: Implement `src/overlay/render/renderer.ts` and wire `src/overlay/main.ts`**

- `renderer.ts`: `THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'low-power' })`, `setClearColor(0x000000, 0)`, single `THREE.InstancedMesh` (capacity 3,500, `mesh.count = config.flockSize`), updates instance matrices and attribute buffers in-place each frame.
- `main.ts`:
  - Subscribes to Tauri events `"audio-frame"`, `"config-changed"`, and `"occlusion-changed"`.
  - Enforces **500 ms stale-frame watchdog**: if `performance.now() - lastFrameTime > 500`, decays active `AudioFrame` to zero-energy silent state.
  - Halts `requestAnimationFrame` and calls `renderer.clear()` whenever `config.paused`, `isOccluded`, or `(config.silenceBehavior === 'fade' && sim.visibilityAlpha <= 0.001)`, dropping GPU usage to ~0%; resumes immediately on next non-silent audio frame or unpause.

- [ ] **Step 4: Run TypeScript build & unit tests as separately checked commands**

Run:
```powershell
npm.cmd run build
```
Expected: Clean TypeScript + Vite build (`exit code 0`).

Then run:
```powershell
npm.cmd test
```
Expected: All Vitest tests PASS (`exit code 0`).

- [ ] **Step 5: Commit**

```powershell
git add src/overlay/render/ src/overlay/main.ts
git commit -m "feat: add sculpted 3D starling mesh, GPU wing shaders, and WebGL2 renderer"
```

---

### Task 7: System Tray Menu, Settings Popover, Fullscreen Auto-Pause & Final Verification

**Files:**
- Create: `settings.html`
- Create: `src/settings/main.ts`
- Create: `src-tauri/src/tray/mod.rs`
- Modify: `src-tauri/tauri.conf.json` (add hidden `"settings"` window)
- Modify: `src-tauri/src/lib.rs` (IPC commands `get_config`, `update_config`, `get_audio_status`, 1 Hz fullscreen occlusion poll)

**Interfaces:**
- Consumes: `config::AppConfig`, `window::overlay::{set_layer_mode, is_fullscreen_app_active}`, `audio::AudioStatus`
- Produces: Tauri IPC commands `get_config() -> AppConfig`, `update_config(cfg: AppConfig) -> AppConfig`, `get_audio_status() -> AudioStatus`

- [ ] **Step 1: Create `settings.html` and `src/settings/main.ts`**

Compact 320×430 px dark glassmorphic Windows 11-style Settings Popover:
- Live Audio Status badge (`Listening (<device>)` / `Silent (<device>)` / `No Audio Device` / `Capture Error`).
- Controls for all `AppConfig` fields: Pause/Resume toggle, Visual Mode (`Starlings` / `Luminous`), Starling Tint (`Dark` / `Light`), Opacity slider (`20%–100%`), Flock Size slider (`300–3,500`), Music Sensitivity slider (`0.3×–2.5×`), On Silence (`Fade out after 8s` / `Calm ambient glide`), Layer Mode (`Desktop-level` / `Always on Top`).
- Calls `invoke('update_config', { config })` on change and listens for `"config-changed"` and `"audio-status"` events so tray menu toggles stay in sync.

- [ ] **Step 2: Implement `src-tauri/src/tray/mod.rs` and wire `src-tauri/src/lib.rs`**

- Configure `TrayIconBuilder::new().icon(tray_icon).show_menu_on_left_click(false)` so right-click opens the quick menu and left-click toggles the Settings Popover cleanly.
- Right-click tray menu: *Pause / Resume*, *Mode: Starlings / Luminous*, *Layer: Desktop-level / Always on Top*, *Settings…*, *Quit*.
- Left-click tray icon (`TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }`): positions the `"settings"` window near the tray cursor / bottom-right work area and toggles visibility; hides automatically on `WindowEvent::Focused(false)`.
- Background 1 Hz occlusion thread in `lib.rs`: when `layer_mode == Desktop`, calls `is_fullscreen_app_active(overlay_hwnd)` and emits `"occlusion-changed"` on state transitions.

- [ ] **Step 3: Run full automated test suites**

Run:
```powershell
cargo test --manifest-path src-tauri/Cargo.toml
npm.cmd test
npm.cmd run build
```
Expected: All Rust unit tests, all Vitest tests, and production frontend build PASS.

- [ ] **Step 4: Run end-to-end Windows 11 verification checklist**

Launch via `npx.cmd tauri dev` (and test release build `npx.cmd tauri build`) and verify:
1. Play Spotify / Apple Music / YouTube → realistic 3D starlings swoop in, bank, flap-and-glide, and react to bass, melody, and beat drops; verify measured end-to-end pipeline latency from debug telemetry (`(performance.timeOrigin + performance.now()) - frame.captureEpochMs` on beat events) is **< 60 ms** on the target Windows 11 machine (`Martin_HOME`).
2. Switch to Luminous mode in tray / Settings Popover → glowing frequency-colored 3D birds appear immediately.
3. Click, double-click, and drag desktop icons under flying birds → 100% click-through; icon labels remain readable.
4. Switch Windows default playback device (speakers ↔ headphones) **while playing, while the old device is silent, and while capture is in error/no-device retry backoff** → `device_change_event` interrupts the wait and reconnects within < 500 ms, and Settings Popover updates the device name.
5. Disable/unplug playback device → birds decay cleanly to silence (no frozen motion) and Settings shows `No Audio Device`.
6. Pause music for 10 seconds → birds fade out and GPU drops to ~0%; resume playback → birds swoop back in.
7. Open borderless fullscreen game/video and presentation in Desktop-level mode → pauses cleanly when covered and resumes on return to desktop.
8. Run `npx.cmd vitest bench` and check Task Manager on `Martin_HOME` at 1,500 birds (target 60 FPS, < 8% CPU, < 15% GPU, < 120 MB RAM) and 3,500 birds (≥ 50 FPS).

- [ ] **Step 5: Commit final release-ready implementation**

```powershell
git add settings.html src/settings/ src-tauri/src/tray/ src-tauri/src/lib.rs src-tauri/tauri.conf.json
git commit -m "feat: add system tray menu, settings popover, and fullscreen auto-pause"
```
