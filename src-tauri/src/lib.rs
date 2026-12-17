pub mod audio;
pub mod config;
pub mod i18n;
pub mod tray;
pub mod window;

use audio::AudioStatus;
use config::{AppConfig, LayerSetting, StageTheme, VisualMode};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use window::overlay::{
    configure_overlay_window, get_cursor_ndc, is_fullscreen_app_active, list_displays,
    set_layer_mode, set_target_display, store_target_display_id, DisplayInfo, LayerMode,
};

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct CursorPayload {
    nx: f32,
    ny: f32,
    active: bool,
}

pub struct OcclusionState(pub Arc<AtomicBool>);

/// Shared condition variable to wake background poll threads only when config or occlusion changes.
pub struct RuntimeWake(pub Arc<(Mutex<u64>, Condvar)>);

impl RuntimeWake {
    pub fn new() -> Self {
        Self(Arc::new((Mutex::new(0), Condvar::new())))
    }

    pub fn notify_all(&self) {
        if let Ok(mut guard) = self.0 .0.lock() {
            *guard = guard.wrapping_add(1);
            self.0 .1.notify_all();
        }
    }
}

/// The Windows display language mapped to a supported UI locale, detected once at startup.
pub struct SystemLocale(pub i18n::Locale);

pub(crate) fn effective_locale(app: &AppHandle, cfg: &AppConfig) -> i18n::Locale {
    let system = app
        .try_state::<SystemLocale>()
        .map(|s| s.0)
        .unwrap_or(i18n::Locale::En);
    i18n::resolve(cfg.language, system)
}

/// Applies the current locale to native UI owned by Rust: tray menu, tray tooltip and window titles.
fn sync_native_locale(app: &AppHandle, cfg: &AppConfig) {
    let locale = effective_locale(app, cfg);
    if let Some(tray_state) = app.try_state::<tray::TrayMenuState>() {
        tray_state.sync_labels(app, cfg, locale);
    }
    if let Some(settings) = app.get_webview_window("settings") {
        let _ = settings.set_title(&i18n::t(locale, "window.settingsTitle"));
    }
    if let Some(overlay) = app.get_webview_window("overlay") {
        let _ = overlay.set_title(&i18n::t(locale, "window.overlayTitle"));
    }
}

/// The most recent non-Stage overlay layer (`Desktop` or `Topmost`), restored on exiting Stage
/// and written to disk in place of `Stage`.
pub struct LastOverlayLayer(pub Mutex<LayerSetting>);

pub(crate) fn get_last_overlay_layer(app: &AppHandle) -> LayerSetting {
    app.try_state::<LastOverlayLayer>()
        .and_then(|s| s.0.lock().ok().map(|g| *g))
        .filter(|l| *l != LayerSetting::Stage)
        .unwrap_or(LayerSetting::Desktop)
}

pub fn layer_setting_to_mode(setting: LayerSetting) -> LayerMode {
    match setting {
        LayerSetting::Desktop => LayerMode::Desktop,
        LayerSetting::Topmost => LayerMode::Topmost,
        LayerSetting::Stage => LayerMode::Stage,
    }
}

pub(crate) fn apply_config_update(app: &AppHandle, mut next: AppConfig) -> Result<AppConfig, String> {
    next.clamp();

    let persist_layer = if next.layer_mode != LayerSetting::Stage {
        next.layer_mode
    } else {
        get_last_overlay_layer(app)
    };

    let (prev_layer, prev_display) = {
        let state = app.state::<Mutex<AppConfig>>();
        let guard = state
            .lock()
            .map_err(|_| "failed to lock AppConfig state".to_string())?;
        (guard.layer_mode, guard.display_id.clone())
    };

    if prev_layer != next.layer_mode {
        store_target_display_id(next.display_id.as_deref());
        if let Some(overlay) = app.get_webview_window("overlay") {
            set_layer_mode(&overlay, layer_setting_to_mode(next.layer_mode))?;
        }
    } else if prev_display != next.display_id {
        if let Some(overlay) = app.get_webview_window("overlay") {
            set_target_display(
                &overlay,
                next.display_id.as_deref(),
                layer_setting_to_mode(next.layer_mode),
            )?;
        }
    }

    if let Err(e) = next.save_with_fallback(persist_layer) {
        eprintln!("[murmur] failed to persist config: {e}");
    }

    if next.layer_mode != LayerSetting::Stage {
        if let Some(last_state) = app.try_state::<LastOverlayLayer>() {
            if let Ok(mut guard) = last_state.0.lock() {
                *guard = next.layer_mode;
            }
        }
    }

    {
        let state = app.state::<Mutex<AppConfig>>();
        let mut guard = state
            .lock()
            .map_err(|_| "failed to lock AppConfig state".to_string())?;
        *guard = next.clone();
    }

    if next.layer_mode == LayerSetting::Topmost
        || (next.layer_mode == LayerSetting::Stage && prev_layer != LayerSetting::Stage)
    {
        if let Some(occlusion) = app.try_state::<OcclusionState>() {
            if occlusion.0.swap(false, Ordering::SeqCst) {
                let _ = app.emit_to("overlay", "occlusion-changed", false);
            }
        }
    }

    if let Some(wake) = app.try_state::<RuntimeWake>() {
        wake.notify_all();
    }

    sync_native_locale(app, &next);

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
fn get_system_locale(state: State<'_, SystemLocale>) -> i18n::Locale {
    state.0
}

#[tauri::command]
fn update_config(app: AppHandle, config: AppConfig) -> Result<AppConfig, String> {
    apply_config_update(&app, config)
}

fn mutate_config(
    app: &AppHandle,
    mutator: impl FnOnce(&mut AppConfig),
) -> Result<AppConfig, String> {
    let mut next = {
        let state = app.state::<Mutex<AppConfig>>();
        let guard = state
            .lock()
            .map_err(|_| "failed to lock AppConfig state".to_string())?;
        guard.clone()
    };
    mutator(&mut next);
    apply_config_update(app, next)
}

#[tauri::command]
fn set_stage_theme(app: AppHandle, theme: StageTheme) -> Result<AppConfig, String> {
    mutate_config(&app, |cfg| cfg.stage_theme = theme)
}

#[tauri::command]
fn toggle_pause(app: AppHandle) -> Result<AppConfig, String> {
    mutate_config(&app, |cfg| cfg.paused = !cfg.paused)
}

#[tauri::command]
fn toggle_visual_mode(app: AppHandle) -> Result<AppConfig, String> {
    mutate_config(&app, |cfg| {
        cfg.visual_mode = match cfg.visual_mode {
            VisualMode::Starlings => VisualMode::Luminous,
            VisualMode::Luminous => VisualMode::Starlings,
        };
    })
}

#[tauri::command]
async fn open_settings(app: AppHandle) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        tray::show_settings_popover_blocking(&app, None);
    })
    .await;
}

#[tauri::command]
fn exit_stage(app: AppHandle) -> Result<AppConfig, String> {
    let fallback = get_last_overlay_layer(&app);
    mutate_config(&app, |cfg| cfg.layer_mode = fallback)
}

#[tauri::command]
fn get_displays() -> Vec<DisplayInfo> {
    list_displays()
}

#[tauri::command]
fn get_audio_status(status_state: State<'_, Arc<Mutex<AudioStatus>>>) -> AudioStatus {
    status_state
        .lock()
        .map(|guard| guard.clone())
        .unwrap_or_default()
}

fn start_occlusion_poll_thread(
    app: AppHandle,
    overlay_hwnd: isize,
    occlusion: Arc<AtomicBool>,
    wake: Arc<(Mutex<u64>, Condvar)>,
) {
    let _ = std::thread::Builder::new()
        .name("occlusion-poll".to_string())
        .spawn(move || loop {
            let (paused, layer_mode) = app
                .state::<Mutex<AppConfig>>()
                .lock()
                .map(|guard| (guard.paused, guard.layer_mode))
                .unwrap_or((false, LayerSetting::Desktop));

            // Park with zero CPU wakeups when paused or in Topmost layer mode
            if paused || !matches!(layer_mode, LayerSetting::Desktop | LayerSetting::Stage) {
                if let Ok(guard) = wake.0.lock() {
                    drop(wake.1.wait(guard));
                }
                continue;
            }

            if let Ok(guard) = wake.0.lock() {
                let _ = wake.1.wait_timeout(guard, Duration::from_millis(1500));
            }

            let current_layer = app
                .state::<Mutex<AppConfig>>()
                .lock()
                .map(|guard| guard.layer_mode)
                .unwrap_or(LayerSetting::Desktop);

            let next_occluded =
                if matches!(current_layer, LayerSetting::Desktop | LayerSetting::Stage) {
                    is_fullscreen_app_active(overlay_hwnd)
                } else {
                    false
                };

            let prev = occlusion.swap(next_occluded, Ordering::SeqCst);
            if prev != next_occluded {
                let _ = app.emit_to("overlay", "occlusion-changed", next_occluded);
                if let Ok(mut g) = wake.0.lock() {
                    *g = g.wrapping_add(1);
                    wake.1.notify_all();
                }
            }
        });
}

fn start_cursor_poll_thread(
    app: AppHandle,
    overlay_hwnd: isize,
    occlusion: Arc<AtomicBool>,
    wake: Arc<(Mutex<u64>, Condvar)>,
) {
    let _ = std::thread::Builder::new()
        .name("cursor-poll".to_string())
        .spawn(move || {
            let mut last_nx = 0.0f32;
            let mut last_ny = 0.0f32;
            let mut last_active = false;

            loop {
                let is_occluded = occlusion.load(Ordering::Relaxed);
                let (paused, enabled, layer_mode) = app
                    .state::<Mutex<AppConfig>>()
                    .lock()
                    .map(|guard| (guard.paused, guard.cursor_interact, guard.layer_mode))
                    .unwrap_or((false, true, LayerSetting::Desktop));

                // Stage receives native DOM pointer events directly; park with zero wakeups when inactive
                if is_occluded || paused || !enabled || layer_mode == LayerSetting::Stage {
                    if last_active {
                        last_active = false;
                        let _ = app.emit_to(
                            "overlay",
                            "cursor-move",
                            CursorPayload {
                                nx: last_nx,
                                ny: last_ny,
                                active: false,
                            },
                        );
                    }
                    if let Ok(guard) = wake.0.lock() {
                        drop(wake.1.wait(guard));
                    }
                    continue;
                }

                std::thread::sleep(Duration::from_millis(33));

                match get_cursor_ndc(overlay_hwnd) {
                    Some((nx, ny)) => {
                        let moved =
                            (nx - last_nx).abs() > 0.0012 || (ny - last_ny).abs() > 0.0012;
                        if !last_active || moved {
                            last_nx = nx;
                            last_ny = ny;
                            last_active = true;
                            let _ = app.emit_to(
                                "overlay",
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
                            let _ = app.emit_to(
                                "overlay",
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
            let system_locale = i18n::system_locale();
            app.manage(SystemLocale(system_locale));
            let initial_locale = i18n::resolve(initial_config.language, system_locale);
            app.manage(LastOverlayLayer(Mutex::new(initial_config.layer_mode)));

            let occlusion_flag = Arc::new(AtomicBool::new(false));
            app.manage(OcclusionState(Arc::clone(&occlusion_flag)));

            let runtime_wake = RuntimeWake::new();
            let wake_handle = Arc::clone(&runtime_wake.0);
            app.manage(runtime_wake);

            let audio_status = Arc::new(Mutex::new(AudioStatus::default()));
            app.manage(Arc::clone(&audio_status));
            audio::start_audio_thread(app.handle().clone(), Arc::clone(&audio_status));

            let overlay = app.get_webview_window("overlay").expect("overlay window");
            configure_overlay_window(&overlay, initial_layer, initial_config.display_id.as_deref())
                .expect("configure overlay window");

            #[cfg(windows)]
            let overlay_hwnd = overlay.hwnd().map(|h| h.0 as isize).unwrap_or(0);
            #[cfg(not(windows))]
            let overlay_hwnd = 0isize;

            tray::attach_settings_window_events(app.handle());
            tray::setup_tray(app.handle(), &initial_config, initial_locale)?;
            sync_native_locale(app.handle(), &initial_config);

            start_occlusion_poll_thread(
                app.handle().clone(),
                overlay_hwnd,
                Arc::clone(&occlusion_flag),
                Arc::clone(&wake_handle),
            );
            start_cursor_poll_thread(
                app.handle().clone(),
                overlay_hwnd,
                occlusion_flag,
                wake_handle,
            );

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            get_system_locale,
            get_displays,
            update_config,
            get_audio_status,
            set_stage_theme,
            toggle_pause,
            toggle_visual_mode,
            open_settings,
            exit_stage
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
        assert_eq!(
            layer_setting_to_mode(LayerSetting::Stage),
            LayerMode::Stage
        );
    }
}
