#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // ChatGPT runs as remote web content with no native commands or capabilities.
    // WebView2's persistent app profile keeps cookies and website storage on disk.
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("BetterChat could not start");
}
