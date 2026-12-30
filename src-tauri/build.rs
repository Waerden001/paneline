fn main() {
    #[cfg(all(feature = "desktop", target_os = "macos"))]
    {
        println!("cargo:rerun-if-changed=src/dictation.m");
        println!("cargo:rerun-if-changed=Info.plist");
        cc::Build::new()
            .file("src/dictation.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("paneline_speech");
        for framework in ["Foundation", "AVFoundation", "Speech"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        println!("cargo:rustc-link-lib=objc");
    }
    #[cfg(feature = "desktop")]
    tauri_build::build()
}
