fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "load_workspace",
            "change_workspace",
            "show_chat",
        ]),
    ))
    .expect("Failed to build BetterChat permissions");
}
