pub mod audio;
pub mod config;
pub mod tray;
pub mod window;

use audio::AudioStatus;
use config::{AppConfig, LayerSetting};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use window::overlay::{
    configure_overlay_window, get_cursor_ndc, is_fullscreen_app_active, set_layer_mode, LayerMode,
};

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct CursorPayload {
    nx: f32,
    ny: f32,
    active: bool,
}

pub struct OcclusionState(pub Arc<AtomicBool>);

pub fn layer_setting_to_mode(setting: LayerSetting) -> LayerMode {
    match setting {
        LayerSetting::Desktop => LayerMode::Desktop,
        LayerSetting::Topmost => LayerMode::Topmost,
    }
}

pub(crate) fn apply_config_update(app: &AppHandle, mut next: AppConfig) -> Result<AppConfig, String> {
    next.clamp();
    next.save()?;

    let prev_layer = {
        let state = app.state::<Mutex<AppConfig>>();
        let guard = state
            .lock()
            .map_err(|_| "failed to lock AppConfig state".to_string())?;
        guard.layer_mode
    };

    if prev_layer != next.layer_mode {
        if let Some(overlay) = app.get_webview_window("overlay") {
            set_layer_mode(&overlay, layer_setting_to_mode(next.layer_mode))?;
        }
    }

    {
        let state = app.state::<Mutex<AppConfig>>();
        let mut guard = state
            .lock()
            .map_err(|_| "failed to lock AppConfig state".to_string())?;
        *guard = next.clone();
    }

    if next.layer_mode == LayerSetting::Topmost {
        if let Some(occlusion) = app.try_state::<OcclusionState>() {
            if occlusion.0.swap(false, Ordering::SeqCst) {
                let _ = app.emit("occlusion-changed", false);
            }
        }
    }

    if let Some(tray_state) = app.try_state::<tray::TrayMenuState>() {
        tray_state.sync_labels(&next);
    }

    let _ = app.emit("config-changed", &next);
    Ok(next)
}

#[tauri::command]
fn get_config(state: State<'_, Mutex<AppConfig>>) -> AppConfig {
    state
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_else(|_| AppConfig::default())
}

#[tauri::command]
fn update_config(app: AppHandle, config: AppConfig) -> Result<AppConfig, String> {
    apply_config_update(&app, config)
}

#[tauri::command]
fn get_audio_status(status_state: State<'_, Arc<Mutex<AudioStatus>>>) -> AudioStatus {
    status_state
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

fn start_occlusion_poll_thread(app: AppHandle, overlay_hwnd: isize, occlusion: Arc<AtomicBool>) {
    let _ = std::thread::Builder::new()
        .name("occlusion-poll".to_string())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_secs(1));

            let layer_mode = app
                .state::<Mutex<AppConfig>>()
                .lock()
                .map(|guard| guard.layer_mode)
                .unwrap_or(LayerSetting::Desktop);

            let detected = if layer_mode == LayerSetting::Desktop {
                is_fullscreen_app_active(overlay_hwnd)
            } else {
                false
            };

            let current_layer = app
                .state::<Mutex<AppConfig>>()
                .lock()
                .map(|guard| guard.layer_mode)
                .unwrap_or(LayerSetting::Desktop);

            let next_occluded = if current_layer == LayerSetting::Desktop {
                detected
            } else {
                false
            };

            let prev = occlusion.swap(next_occluded, Ordering::SeqCst);
            if prev != next_occluded {
                let _ = app.emit("occlusion-changed", next_occluded);
            }
        });
}

fn start_cursor_poll_thread(app: AppHandle, overlay_hwnd: isize, occlusion: Arc<AtomicBool>) {
    let _ = std::thread::Builder::new()
        .name("cursor-poll".to_string())
        .spawn(move || {
            let mut last_nx = 0.0f32;
            let mut last_ny = 0.0f32;
            let mut last_active = false;

            loop {
                std::thread::sleep(Duration::from_millis(33));

                if occlusion.load(Ordering::Relaxed) {
                    if last_active {
                        last_active = false;
                        let _ = app.emit(
                            "cursor-move",
                            CursorPayload {
                                nx: last_nx,
                                ny: last_ny,
                                active: false,
                            },
                        );
                    }
                    continue;
                }

                let (paused, enabled) = app
                    .state::<Mutex<AppConfig>>()
                    .lock()
                    .map(|guard| (guard.paused, guard.cursor_interact))
                    .unwrap_or((false, true));

                if paused || !enabled {
                    if last_active {
                        last_active = false;
                        let _ = app.emit(
                            "cursor-move",
                            CursorPayload {
                                nx: last_nx,
                                ny: last_ny,
                                active: false,
                            },
                        );
                    }
                    continue;
                }

                match get_cursor_ndc(overlay_hwnd) {
                    Some((nx, ny)) => {
                        let moved =
                            (nx - last_nx).abs() > 0.0012 || (ny - last_ny).abs() > 0.0012;
                        if !last_active || moved {
                            last_nx = nx;
                            last_ny = ny;
                            last_active = true;
                            let _ = app.emit(
                                "cursor-move",
                                CursorPayload {
                                    nx,
                                    ny,
                                    active: true,
                                },
                            );
                        }
                    }
                    None => {
                        if last_active {
                            last_active = false;
                            let _ = app.emit(
                                "cursor-move",
                                CursorPayload {
                                    nx: last_nx,
                                    ny: last_ny,
                                    active: false,
                                },
                            );
                        }
                    }
                }
            }
        });
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let initial_config = AppConfig::load();
            let initial_layer = layer_setting_to_mode(initial_config.layer_mode);
            app.manage(Mutex::new(initial_config.clone()));

            let occlusion_flag = Arc::new(AtomicBool::new(false));
            app.manage(OcclusionState(Arc::clone(&occlusion_flag)));

            let audio_status = Arc::new(Mutex::new(AudioStatus::default()));
            app.manage(Arc::clone(&audio_status));
            audio::start_audio_thread(app.handle().clone(), Arc::clone(&audio_status));

            let overlay = app.get_webview_window("overlay").expect("overlay window");
            configure_overlay_window(&overlay, initial_layer)
                .expect("configure overlay window");

            #[cfg(windows)]
            let overlay_hwnd = overlay.hwnd().map(|h| h.0 as isize).unwrap_or(0);
            #[cfg(not(windows))]
            let overlay_hwnd = 0isize;

            tray::attach_settings_window_events(app.handle());
            tray::setup_tray(app.handle(), &initial_config)?;

            start_occlusion_poll_thread(
                app.handle().clone(),
                overlay_hwnd,
                Arc::clone(&occlusion_flag),
            );
            start_cursor_poll_thread(app.handle().clone(), overlay_hwnd, occlusion_flag);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            update_config,
            get_audio_status
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layer_setting_maps_to_overlay_layer_mode() {
        assert_eq!(
            layer_setting_to_mode(LayerSetting::Desktop),
            LayerMode::Desktop
        );
        assert_eq!(
            layer_setting_to_mode(LayerSetting::Topmost),
            LayerMode::Topmost
        );
    }
}
