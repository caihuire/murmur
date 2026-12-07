pub mod audio;
pub mod config;
pub mod window;

use std::sync::{Arc, Mutex};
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
            let audio_status = Arc::new(Mutex::new(audio::AudioStatus::default()));
            app.manage(Arc::clone(&audio_status));
            audio::start_audio_thread(app.handle().clone(), audio_status);

            let overlay = app.get_webview_window("overlay").expect("overlay window");
            configure_overlay_window(&overlay, LayerMode::Desktop)
                .expect("configure overlay window");

            let desktop_item =
                MenuItem::with_id(app, "layer_desktop", "Layer: Desktop-level", true, None::<&str>)?;
            let topmost_item =
                MenuItem::with_id(app, "layer_topmost", "Layer: Always on Top", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&desktop_item, &topmost_item, &quit_item])?;

            let tray_icon =
                Image::from_bytes(include_bytes!("../icons/icon.png")).expect("load tray icon");

            TrayIconBuilder::new()
                .icon(tray_icon)
                .menu(&menu)
                .tooltip("Murmuration Visualizer (Phase 0 Spike)")
                .on_menu_event(|app, event| {
                    if let Some(overlay) = app.get_webview_window("overlay") {
                        match event.id.as_ref() {
                            "layer_desktop" => {
                                let _ = set_layer_mode(&overlay, LayerMode::Desktop);
                            }
                            "layer_topmost" => {
                                let _ = set_layer_mode(&overlay, LayerMode::Topmost);
                            }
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
