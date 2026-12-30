fn main() {
    link_clang_runtime_on_macos();
    #[cfg(feature = "app")]
    tauri_build::build()
}

/// whisper.cpp's Metal code checks OS versions with `@available`, which compiles to a call
/// into clang's runtime library (`___isPlatformVersionAtLeast`). rustc links without that
/// library (rust-lang/rust#109717), so the final link fails unless it is named here.
fn link_clang_runtime_on_macos() {
    let voice = std::env::var_os("CARGO_FEATURE_VOICE").is_some();
    let macos = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos");
    if !(voice && macos) {
        return;
    }
    // `clang --print-search-dirs` has a line `libraries: =<toolchain>/usr/lib/clang/<version>`.
    let dir = std::process::Command::new("clang")
        .arg("--print-search-dirs")
        .output()
        .ok()
        .and_then(|out| {
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .find_map(|l| l.strip_prefix("libraries: =").map(str::to_string))
        })
        .and_then(|libs| libs.split(':').next().map(str::to_string));
    match dir {
        Some(dir) => {
            println!("cargo:rustc-link-search=native={dir}/lib/darwin");
            println!("cargo:rustc-link-lib=clang_rt.osx");
        }
        None => println!(
            "cargo:warning=couldn't find clang's runtime library; linking whisper.cpp may fail"
        ),
    }
}
