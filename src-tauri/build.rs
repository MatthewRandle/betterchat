fn main() {
    println!(
        "cargo:rustc-env=BETTERCHAT_TARGET_TRIPLE={}",
        std::env::var("TARGET").unwrap()
    );
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "load_workspace",
            "change_workspace",
            "show_chat",
            "request_chat_move",
            "open_chat",
            "task_command",
            "start_task_chat",
            "resume_task_chat",
            "task_handoff",
            "task_handoff_result",
            "mcp_status",
            "connection_command",
            "update_command",
        ]),
    ))
    .expect("Failed to build BetterChat permissions");
}
