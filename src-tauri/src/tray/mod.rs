use crate::apply_config_update;
use crate::config::{AppConfig, LayerSetting, VisualMode};
use crate::i18n::{t, Locale};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, Monitor, PhysicalPosition, Position, Rect, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent, Wry,
};

const POPOVER_LOGICAL_WIDTH: f64 = 320.0;
const POPOVER_LOGICAL_HEIGHT: f64 = 689.0;
const POPOVER_DISPLAY_MAP_EXTRA_HEIGHT: f64 = 84.0;
const POPOVER_LOGICAL_MARGIN: f64 = 10.0;
const BLUR_DISMISS_SUPPRESS_MS: u64 = 300;
const SHOW_BLUR_GRACE_MS: u64 = 450;
const SETTINGS_IDLE_DESTROY_SECS: u64 = 15;

pub const MENU_ID_PAUSE_RESUME: &str = "pause_resume";
pub const MENU_ID_TOGGLE_MODE: &str = "toggle_mode";
pub const MENU_ID_TOGGLE_LAYER: &str = "toggle_layer";
pub const MENU_ID_TOGGLE_STAGE: &str = "toggle_stage";
pub const MENU_ID_SETTINGS: &str = "settings";
pub const MENU_ID_QUIT: &str = "quit";

pub const TRAY_ID: &str = "main";

pub struct TrayMenuState {
    pause_resume: MenuItem<Wry>,
    toggle_mode: MenuItem<Wry>,
    toggle_layer: MenuItem<Wry>,
    toggle_stage: MenuItem<Wry>,
    settings: MenuItem<Wry>,
    quit: MenuItem<Wry>,
}

impl TrayMenuState {
    pub fn sync_labels(&self, app: &AppHandle, cfg: &AppConfig, locale: Locale) {
        let _ = self.pause_resume.set_text(t(locale, pause_resume_label(cfg.paused)));
        let _ = self
            .toggle_mode
            .set_text(t(locale, visual_mode_label(cfg.visual_mode)));
        let _ = self.toggle_layer.set_text(t(locale, layer_mode_label(cfg.layer_mode)));
        let _ = self.toggle_stage.set_text(t(locale, stage_toggle_label(cfg.layer_mode)));
        let _ = self.settings.set_text(t(locale, "tray.settings"));
        let _ = self.quit.set_text(t(locale, "tray.quit"));
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_tooltip(Some(t(locale, "app.name")));
        }
    }
}

#[derive(Default)]
struct PopoverBlurState {
    last_hidden_from_blur: Mutex<Option<Instant>>,
    last_shown_at: Mutex<Option<Instant>>,
    visibility_gen: AtomicU64,
    /// Serializes off-main-thread settings window creation, showing, and idle destruction.
    /// Never acquired on the main UI thread.
    lifecycle_lock: Mutex<()>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WorkRect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

// Label functions return locale keys (see src/locales/*.json); translate with `t`.

pub fn pause_resume_label(paused: bool) -> &'static str {
    if paused {
        "common.resume"
    } else {
        "common.pause"
    }
}

pub fn visual_mode_label(mode: VisualMode) -> &'static str {
    match mode {
        VisualMode::Starlings => "tray.mode.starlings",
        VisualMode::Luminous => "tray.mode.luminous",
    }
}

pub fn layer_mode_label(layer: LayerSetting) -> &'static str {
    match layer {
        LayerSetting::Desktop => "tray.layer.desktop",
        LayerSetting::Topmost => "tray.layer.topmost",
        LayerSetting::Stage => "tray.layer.stage",
    }
}

pub fn stage_toggle_label(layer: LayerSetting) -> &'static str {
    if layer == LayerSetting::Stage {
        "tray.exitStage"
    } else {
        "tray.enterStage"
    }
}

pub fn compute_popover_position(
    work_area: WorkRect,
    win_size: (i32, i32),
    tray_rect: Option<WorkRect>,
    margin: i32,
) -> (i32, i32) {
    let (win_w, win_h) = win_size;
    let margin = margin.max(0);

    let (desired_x, desired_y) = match tray_rect {
        Some(tr) if tr.width > 0 && tr.height > 0 => {
            let x = tr.x + (tr.width - win_w) / 2;
            let tray_center_y = tr.y + tr.height / 2;
            let work_mid_y = work_area.y + work_area.height / 2;
            let y = if tray_center_y >= work_mid_y {
                tr.y - win_h - margin
            } else {
                tr.y + tr.height + margin
            };
            (x, y)
        }
        _ => (
            work_area.x + work_area.width - win_w - margin,
            work_area.y + work_area.height - win_h - margin,
        ),
    };

    let min_x = work_area.x + margin;
    let max_x = work_area.x + work_area.width - win_w - margin;
    let clamped_x = if max_x >= min_x {
        desired_x.clamp(min_x, max_x)
    } else {
        work_area.x + ((work_area.width - win_w) / 2).max(0)
    };

    let min_y = work_area.y + margin;
    let max_y = work_area.y + work_area.height - win_h - margin;
    let clamped_y = if max_y >= min_y {
        desired_y.clamp(min_y, max_y)
    } else {
        work_area.y + ((work_area.height - win_h) / 2).max(0)
    };

    (clamped_x, clamped_y)
}

fn find_monitor_for_tray(settings: &WebviewWindow, tray_rect: Option<&Rect>) -> Option<Monitor> {
    if let Some(tr) = tray_rect {
        if let Ok(monitors) = settings.available_monitors() {
            for monitor in monitors {
                let scale = monitor.scale_factor();
                let pos = tr.position.to_physical::<i32>(scale);
                let size = tr.size.to_physical::<i32>(scale);
                let cx = pos.x + size.width / 2;
                let cy = pos.y + size.height / 2;
                let m_pos = monitor.position();
                let m_size = monitor.size();
                if cx >= m_pos.x
                    && cx < m_pos.x + m_size.width as i32
                    && cy >= m_pos.y
                    && cy < m_pos.y + m_size.height as i32
                {
                    return Some(monitor);
                }
            }
        }
    }

    settings
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| settings.current_monitor().ok().flatten())
}

fn position_settings_window(settings: &WebviewWindow, tray_rect: Option<&Rect>) {
    let Some(monitor) = find_monitor_for_tray(settings, tray_rect) else {
        return;
    };

    let scale = monitor.scale_factor();
    let wa = monitor.work_area();
    let work_rect = WorkRect {
        x: wa.position.x,
        y: wa.position.y,
        width: wa.size.width as i32,
        height: wa.size.height as i32,
    };

    let outer = settings.outer_size().ok().filter(|s| s.width > 0 && s.height > 0);
    let win_size = match outer {
        Some(s) => (s.width as i32, s.height as i32),
        None => (
            (POPOVER_LOGICAL_WIDTH * scale).round() as i32,
            (POPOVER_LOGICAL_HEIGHT * scale).round() as i32,
        ),
    };

    let tray_work_rect = tray_rect.map(|r| {
        let p = r.position.to_physical::<i32>(scale);
        let s = r.size.to_physical::<i32>(scale);
        WorkRect {
            x: p.x,
            y: p.y,
            width: s.width,
            height: s.height,
        }
    });

    let margin = (POPOVER_LOGICAL_MARGIN * scale).round() as i32;
    let (x, y) = compute_popover_position(work_rect, win_size, tray_work_rect, margin);
    let _ = settings.set_position(Position::Physical(PhysicalPosition::new(x, y)));
}

fn schedule_idle_destroy(app: &AppHandle) {
    let Some(blur_state) = app.try_state::<PopoverBlurState>() else {
        return;
    };
    let gen = blur_state.visibility_gen.fetch_add(1, Ordering::AcqRel) + 1;
    let app_handle = app.clone();
    let _ = std::thread::Builder::new()
        .name("settings-idle-reap".to_string())
        .spawn(move || {
            std::thread::sleep(Duration::from_secs(SETTINGS_IDLE_DESTROY_SECS));
            let Some(blur_state) = app_handle.try_state::<PopoverBlurState>() else {
                return;
            };
            let _lifecycle = blur_state.lifecycle_lock.lock();
            if blur_state.visibility_gen.load(Ordering::Acquire) == gen {
                if let Some(settings) = app_handle.get_webview_window("settings") {
                    if !settings.is_visible().unwrap_or(false) {
                        let _ = settings.destroy();
                    }
                }
            }
        });
}

fn ensure_settings_window(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(existing) = app.get_webview_window("settings") {
        return Some(existing);
    }

    let title = app
        .try_state::<Mutex<AppConfig>>()
        .and_then(|s| s.lock().ok().map(|cfg| crate::effective_locale(app, &cfg)))
        .map(|locale| t(locale, "window.settingsTitle"))
        .unwrap_or_else(|| "Murmur Settings".to_string());

    let popover_height = if crate::window::overlay::list_displays().len() > 1 {
        POPOVER_LOGICAL_HEIGHT + POPOVER_DISPLAY_MAP_EXTRA_HEIGHT
    } else {
        POPOVER_LOGICAL_HEIGHT
    };

    let window = match WebviewWindowBuilder::new(
        app,
        "settings",
        WebviewUrl::App("settings.html".into()),
    )
    .title(title)
    .inner_size(POPOVER_LOGICAL_WIDTH, popover_height)
    .transparent(true)
    .decorations(false)
    .shadow(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .build()
    {
        Ok(window) => window,
        Err(e) => {
            eprintln!("[murmur] failed to create settings window: {e}");
            return None;
        }
    };

    attach_settings_events_to_window(app, &window);
    Some(window)
}

/// Must only be called from off the main UI thread (e.g. a worker thread or `spawn_blocking`).
/// On Windows, calling `WebviewWindowBuilder::build()` synchronously on the main UI thread
/// deadlocks WebView2's STA message pump (`wry#583`).
pub(crate) fn show_settings_popover_blocking(app: &AppHandle, tray_rect: Option<&Rect>) {
    let blur_state = app.try_state::<PopoverBlurState>();
    let _lifecycle = blur_state.as_ref().map(|s| s.lifecycle_lock.lock());
    if let Some(ref state) = blur_state {
        state.visibility_gen.fetch_add(1, Ordering::AcqRel);
        if tray_rect.is_none() {
            if let Ok(mut guard) = state.last_hidden_from_blur.lock() {
                *guard = None;
            }
        }
    }
    if let Some(settings) = ensure_settings_window(app) {
        position_settings_window(&settings, tray_rect);
        // Record show time right before showing so WebView2 creation latency doesn't consume
        // the transient-blur grace period.
        if let Some(ref state) = blur_state {
            if let Ok(mut shown) = state.last_shown_at.lock() {
                *shown = Some(Instant::now());
            }
        }
        let _ = settings.show();
        #[cfg(windows)]
        if let Ok(hwnd) = settings.hwnd() {
            unsafe {
                let _ = windows::Win32::UI::WindowsAndMessaging::SetForegroundWindow(
                    windows::Win32::Foundation::HWND(hwnd.0),
                );
            }
        }
        let _ = settings.set_focus();
    }
}

pub(crate) fn show_settings_popover(app: &AppHandle, tray_rect: Option<&Rect>) {
    if let Some(blur_state) = app.try_state::<PopoverBlurState>() {
        blur_state.visibility_gen.fetch_add(1, Ordering::AcqRel);
    }
    let app_handle = app.clone();
    let owned_rect = tray_rect.copied();
    let _ = std::thread::Builder::new()
        .name("settings-show".to_string())
        .spawn(move || {
            show_settings_popover_blocking(&app_handle, owned_rect.as_ref());
        });
}

fn toggle_settings_popover(app: &AppHandle, tray_rect: &Rect) {
    if let Some(settings) = app.get_webview_window("settings") {
        if settings.is_visible().unwrap_or(false) {
            let _ = settings.hide();
            schedule_idle_destroy(app);
            return;
        }
    }

    if let Some(blur_state) = app.try_state::<PopoverBlurState>() {
        if let Ok(mut guard) = blur_state.last_hidden_from_blur.lock() {
            if let Some(hidden_at) = guard.take() {
                if hidden_at.elapsed() < Duration::from_millis(BLUR_DISMISS_SUPPRESS_MS) {
                    return;
                }
            }
        }
    }

    show_settings_popover(app, Some(tray_rect));
}

fn attach_settings_events_to_window(app: &AppHandle, settings: &WebviewWindow) {
    let app_handle = app.clone();
    let settings_window = settings.clone();
    settings.on_window_event(move |event| match event {
        WindowEvent::Focused(false) => {
            if settings_window.is_visible().unwrap_or(false) {
                if let Some(blur_state) = app_handle.try_state::<PopoverBlurState>() {
                    // Ignore transient focus loss right after showing/creating the WebView2 window.
                    if let Ok(shown) = blur_state.last_shown_at.lock() {
                        if let Some(t) = *shown {
                            if t.elapsed() < Duration::from_millis(SHOW_BLUR_GRACE_MS) {
                                return;
                            }
                        }
                    }
                    if let Ok(mut guard) = blur_state.last_hidden_from_blur.lock() {
                        *guard = Some(Instant::now());
                    }
                }
                let _ = settings_window.hide();
                schedule_idle_destroy(&app_handle);
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = settings_window.hide();
            schedule_idle_destroy(&app_handle);
        }
        _ => {}
    });
}

pub fn attach_settings_window_events(app: &AppHandle) {
    if let Some(settings) = app.get_webview_window("settings") {
        attach_settings_events_to_window(app, &settings);
    }
}

fn toggle_config_field(app: &AppHandle, mutator: impl FnOnce(&mut AppConfig)) {
    let next = {
        let state = app.state::<Mutex<AppConfig>>();
        let Ok(guard) = state.lock() else {
            return;
        };
        let mut cfg = guard.clone();
        mutator(&mut cfg);
        cfg
    };
    let _ = apply_config_update(app, next);
}

pub fn setup_tray(
    app: &AppHandle,
    initial_config: &AppConfig,
    locale: Locale,
) -> tauri::Result<()> {
    app.manage(PopoverBlurState::default());

    let pause_item = MenuItem::with_id(
        app,
        MENU_ID_PAUSE_RESUME,
        t(locale, pause_resume_label(initial_config.paused)),
        true,
        None::<&str>,
    )?;
    let mode_item = MenuItem::with_id(
        app,
        MENU_ID_TOGGLE_MODE,
        t(locale, visual_mode_label(initial_config.visual_mode)),
        true,
        None::<&str>,
    )?;
    let layer_item = MenuItem::with_id(
        app,
        MENU_ID_TOGGLE_LAYER,
        t(locale, layer_mode_label(initial_config.layer_mode)),
        true,
        None::<&str>,
    )?;
    let stage_item = MenuItem::with_id(
        app,
        MENU_ID_TOGGLE_STAGE,
        t(locale, stage_toggle_label(initial_config.layer_mode)),
        true,
        None::<&str>,
    )?;
    let sep = PredefinedMenuItem::separator(app)?;
    let settings_item =
        MenuItem::with_id(app, MENU_ID_SETTINGS, t(locale, "tray.settings"), true, None::<&str>)?;
    let quit_item =
        MenuItem::with_id(app, MENU_ID_QUIT, t(locale, "tray.quit"), true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &pause_item,
            &mode_item,
            &layer_item,
            &stage_item,
            &sep,
            &settings_item,
            &quit_item,
        ],
    )?;

    app.manage(TrayMenuState {
        pause_resume: pause_item,
        toggle_mode: mode_item,
        toggle_layer: layer_item,
        toggle_stage: stage_item,
        settings: settings_item,
        quit: quit_item,
    });

    let tray_icon = Image::new(include_bytes!("../../icons/tray-32x32.rgba"), 32, 32);

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(tray_icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip(t(locale, "app.name"))
        .on_menu_event(|app, event| match event.id.as_ref() {
            MENU_ID_PAUSE_RESUME => {
                toggle_config_field(app, |cfg| cfg.paused = !cfg.paused);
            }
            MENU_ID_TOGGLE_MODE => {
                toggle_config_field(app, |cfg| {
                    cfg.visual_mode = match cfg.visual_mode {
                        VisualMode::Starlings => VisualMode::Luminous,
                        VisualMode::Luminous => VisualMode::Starlings,
                    };
                });
            }
            MENU_ID_TOGGLE_LAYER => {
                let fallback_layer = crate::get_last_overlay_layer(app);
                toggle_config_field(app, |cfg| {
                    cfg.layer_mode = match cfg.layer_mode {
                        LayerSetting::Desktop => LayerSetting::Topmost,
                        LayerSetting::Topmost => LayerSetting::Desktop,
                        LayerSetting::Stage => fallback_layer,
                    };
                });
            }
            MENU_ID_TOGGLE_STAGE => {
                let fallback_layer = crate::get_last_overlay_layer(app);
                toggle_config_field(app, |cfg| {
                    cfg.layer_mode = if cfg.layer_mode == LayerSetting::Stage {
                        fallback_layer
                    } else {
                        LayerSetting::Stage
                    };
                });
            }
            MENU_ID_SETTINGS => {
                if let Some(blur_state) = app.try_state::<PopoverBlurState>() {
                    if let Ok(mut guard) = blur_state.last_hidden_from_blur.lock() {
                        *guard = None;
                    }
                }
                show_settings_popover(app, None);
            }
            MENU_ID_QUIT => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = event
            {
                toggle_settings_popover(tray.app_handle(), &rect);
            }
        })
        .build(app)?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_labels_reflect_config() {
        assert_eq!(pause_resume_label(false), "common.pause");
        assert_eq!(pause_resume_label(true), "common.resume");
        assert_eq!(visual_mode_label(VisualMode::Starlings), "tray.mode.starlings");
        assert_eq!(visual_mode_label(VisualMode::Luminous), "tray.mode.luminous");
        assert_eq!(layer_mode_label(LayerSetting::Desktop), "tray.layer.desktop");
        assert_eq!(layer_mode_label(LayerSetting::Topmost), "tray.layer.topmost");
        assert_eq!(layer_mode_label(LayerSetting::Stage), "tray.layer.stage");
        assert_eq!(stage_toggle_label(LayerSetting::Desktop), "tray.enterStage");
        assert_eq!(stage_toggle_label(LayerSetting::Topmost), "tray.enterStage");
        assert_eq!(stage_toggle_label(LayerSetting::Stage), "tray.exitStage");

        assert_eq!(t(Locale::En, layer_mode_label(LayerSetting::Topmost)), "Layer: Always on Top");
        assert_eq!(t(Locale::ZhTw, layer_mode_label(LayerSetting::Topmost)), "層級：永遠置頂");
        assert_eq!(t(Locale::ZhCn, stage_toggle_label(LayerSetting::Stage)), "退出全屏场景");
        assert_eq!(t(Locale::ZhTw, pause_resume_label(true)), "繼續");
    }

    #[test]
    fn popover_position_places_above_bottom_taskbar_tray_and_clamps() {
        let work = WorkRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1032,
        };
        let win = (320, 430);
        let margin = 10;

        // Tray icon near bottom-right corner on a 1920x1080 display
        let tray_near_edge = WorkRect {
            x: 1860,
            y: 1040,
            width: 32,
            height: 32,
        };
        let (x, y) = compute_popover_position(work, win, Some(tray_near_edge), margin);
        assert_eq!(x, 1920 - 320 - 10);
        assert_eq!(y, 1032 - 430 - 10);

        // Tray icon near center-bottom places centered horizontally above tray
        let tray_mid = WorkRect {
            x: 1400,
            y: 1040,
            width: 32,
            height: 32,
        };
        let (x_mid, y_mid) = compute_popover_position(work, win, Some(tray_mid), margin);
        assert_eq!(x_mid, 1400 + (32 - 320) / 2);
        assert_eq!(y_mid, 1032 - 430 - 10);

        // Top taskbar places popover below tray icon
        let top_work = WorkRect {
            x: 0,
            y: 48,
            width: 1920,
            height: 1032,
        };
        let tray_top = WorkRect {
            x: 1700,
            y: 8,
            width: 32,
            height: 32,
        };
        let (x_top, y_top) = compute_popover_position(top_work, win, Some(tray_top), margin);
        assert_eq!(x_top, 1700 + (32 - 320) / 2);
        assert_eq!(y_top, 48 + 10);

        // Fallback when no tray rect is available (menu -> Settings…)
        let (x_fb, y_fb) = compute_popover_position(work, win, None, margin);
        assert_eq!(x_fb, 1920 - 320 - 10);
        assert_eq!(y_fb, 1032 - 430 - 10);
    }
}
