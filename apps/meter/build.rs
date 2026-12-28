use std::{env, path::Path};

fn main() {
    // `shared/build/build.mjs` makes the helper for Linux before it builds the app for Windows.
    println!("cargo::rerun-if-env-changed=METER_HELPER");
    if env::var("CARGO_CFG_WINDOWS").is_ok() {
        let helper = env::var("METER_HELPER").unwrap_or_default();
        assert!(
            Path::new(&helper).is_file(),
            "METER_HELPER has to name the helper for Linux"
        );
        println!("cargo::rerun-if-changed={helper}");
    }
    tauri_build::build();
}
