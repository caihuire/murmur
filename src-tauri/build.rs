fn main() {
    // Declaring the app commands makes Tauri generate `allow-<command>` permissions,
    // so each window only gets the commands its capability file grants.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "get_config",
            "update_config",
            "get_audio_status",
        ]),
    ))
    .expect("failed to run tauri-build");
}
