fn main() {
    // Declaring the app commands makes Tauri generate `allow-<command>` permissions,
    // so each window only gets the commands its capability file grants.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "get_config",
            "get_system_locale",
            "get_displays",
            "update_config",
            "get_audio_status",
            "set_stage_theme",
            "toggle_pause",
            "toggle_visual_mode",
            "open_settings",
            "exit_stage",
        ]),
    ))
    .expect("failed to run tauri-build");
}
