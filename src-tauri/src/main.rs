// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(feature = "app")]
    paneline_lib::run();
    #[cfg(not(feature = "app"))]
    eprintln!("built without the `app` feature: this binary has no UI");
}
