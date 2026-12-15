#[path = "src/shield_root.rs"]
mod shield_root;

fn main() {
    let manifest = std::path::PathBuf::from(std::env::var_os("CARGO_MANIFEST_DIR").unwrap());
    let root = manifest.ancestors().nth(2).unwrap().canonicalize().unwrap();
    println!("cargo:rerun-if-changed=src/shield_root.rs");
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    if std::env::var_os("CARGO_FEATURE_FRAME_PROBE").is_some() && out.starts_with(root.join("target/release")) {
        panic!("the ordinary release shell can be bundled: build the frame probe with --target-dir target/riposo");
    }
    println!("cargo:rustc-env=SHELL_BUILD_CHECKOUT_ID={:016x}", shield_root::id(&root));
    // Build scripts run on the host. Select frameworks and native objects for Cargo's target.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }
    println!("cargo:rerun-if-changed=src/shield-backstop.m");
    println!("cargo:rerun-if-changed=../native/shield-backstop.h");
    println!("cargo:rerun-if-changed=../native/shield-window-fixture.h");
    let object = out.join("shield-backstop.o");
    println!("cargo:rerun-if-changed=src/platform/broker-watch.m");
    println!("cargo:rustc-link-lib=framework=Network");
    let monitor = out.join("broker-system.o");
    assert!(std::process::Command::new("/usr/bin/clang")
        .args(["-fblocks", "-fobjc-arc", "-c", "src/platform/broker-watch.m", "-o"]).arg(&monitor)
        .status().unwrap().success(), "compile broker notifications");
    // The cold start's splash (splash.rs): its view, its display link and its Metal frames.
    // Its picture (splash.metal) is compiled by Metal at the app's start, from the binary.
    println!("cargo:rerun-if-changed=src/splash.m");
    println!("cargo:rustc-link-lib=framework=Metal");
    println!("cargo:rustc-link-lib=framework=QuartzCore");
    println!("cargo:rustc-link-lib=framework=ImageIO");
    let splash = out.join("splash.o");
    assert!(std::process::Command::new("/usr/bin/clang")
        .args(["-fblocks", "-fobjc-arc", "-O2", "-c", "src/splash.m", "-o"]).arg(&splash)
        .status().unwrap().success(), "compile the splash");
    let library = out.join("libcadrega_shield_backstop.a");
    assert!(std::process::Command::new("/usr/bin/clang")
        .args(["-fblocks", "-c", "src/shield-backstop.m", "-o"]).arg(&object)
        .status().unwrap().success(), "compile the AppKit shield");
    // Made anew each build: `ar rcs` into an archive left by an earlier one would keep its members.
    let _ = std::fs::remove_file(&library);
    assert!(std::process::Command::new("/usr/bin/ar")
        .arg("rcs").arg(&library).arg(&object).arg(&monitor).arg(&splash)
        .status().unwrap().success(), "archive the AppKit shield");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=cadrega_shield_backstop");
}
