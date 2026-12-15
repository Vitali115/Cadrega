//! Applications offered for the folder of a local chat.
use crate::protocol::Opener;
use std::path::{Path, PathBuf};

const APPS: &[(&str, &str, &str)] = &[
    ("finder", "Finder", "Finder"),
    ("vscode", "VS Code", "Visual Studio Code"),
    ("cursor", "Cursor", "Cursor"),
    ("windsurf", "Windsurf", "Windsurf"),
    ("zed", "Zed", "Zed"),
    ("xcode", "Xcode", "Xcode"),
    ("terminal", "Terminale", "Terminal"),
    ("iterm", "iTerm", "iTerm"),
    ("ghostty", "Ghostty", "Ghostty"),
];

fn folder(path: &str) -> Option<PathBuf> {
    let path = Path::new(path);
    if !path.is_absolute() { return None }
    let path = path.canonicalize().ok()?;
    path.is_dir().then_some(path)
}

#[cfg(target_os = "macos")]
fn bundle(id: &str) -> Option<PathBuf> {
    let (_, _, app) = APPS.iter().find(|app| app.0 == id)?;
    if id == "finder" { return Some(PathBuf::from("/System/Library/CoreServices/Finder.app")) }
    ["/Applications", "/System/Applications/Utilities", "/Applications/Utilities", "/System/Applications"]
        .into_iter().map(PathBuf::from).chain(std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Applications")))
        .map(|root| root.join(format!("{app}.app"))).find(|path| path.is_dir())
}

#[cfg(target_os = "macos")]
fn icon(path: &Path) -> Option<String> {
    use base64::Engine;
    use cocoa::{base::{id, nil}, foundation::{NSRect, NSPoint, NSSize}};
    use objc::{class, msg_send, sel, sel_impl};
    let path = std::ffi::CString::new(path.to_str()?).ok()?;
    objc::rc::autoreleasepool(|| unsafe {
        let path: id = msg_send![class!(NSString), stringWithUTF8String: path.as_ptr()];
        let workspace: id = msg_send![class!(NSWorkspace), sharedWorkspace];
        let image: id = msg_send![workspace, iconForFile: path];
        let mut rect = NSRect::new(NSPoint::new(0., 0.), NSSize::new(64., 64.));
        let cg: *mut std::ffi::c_void = msg_send![image, CGImageForProposedRect: &mut rect as *mut NSRect context: nil hints: nil];
        if cg.is_null() { return None }
        let rep: id = msg_send![class!(NSBitmapImageRep), alloc];
        let rep: id = msg_send![rep, initWithCGImage: cg];
        let data: id = msg_send![rep, representationUsingType: 4usize properties: nil]; // NSBitmapImageFileTypePNG
        let _: () = msg_send![rep, release];
        let size: usize = msg_send![data, length];
        if size == 0 || size > 1_000_000 { return None }
        let bytes: *const u8 = msg_send![data, bytes];
        let bytes = std::slice::from_raw_parts(bytes, size);
        let bitmap = image::load_from_memory_with_format(bytes, image::ImageFormat::Png).ok()?;
        let mut thumbnail = std::io::Cursor::new(Vec::new());
        bitmap.thumbnail(64, 64).write_to(&mut thumbnail, image::ImageFormat::Png).ok()?;
        let encoded = base64::engine::general_purpose::STANDARD.encode(thumbnail.into_inner());
        Some(format!("data:image/png;base64,{encoded}"))
    })
}

pub(crate) fn list() -> Vec<Opener> {
    if crate::core::window().is_some() { return vec![] }
    #[cfg(target_os = "macos")]
    return APPS.iter().filter_map(|&(id, name, _)| Some(Opener {
        id: id.into(), name: name.into(), icon: icon(&bundle(id)?),
    })).collect();
    #[cfg(not(target_os = "macos"))]
    Vec::new()
}

pub(crate) fn open_with(id: &str, path: &str) -> Result<(), &'static str> {
    if crate::core::window().is_some() || crate::collaudo::background() {
        return Err("Apertura non disponibile in questa finestra")
    }
    if crate::shield::enabled() { crate::shield::fail("refused system handoff (open folder)") }
    let path = folder(path).ok_or("La cartella non esiste")?;
    #[cfg(target_os = "macos")]
    {
        let app = bundle(id).ok_or("Applicazione non disponibile")?;
        let mut command = std::process::Command::new("/usr/bin/open");
        command.arg("-a").arg(app);
        if command.arg("--").arg(path).status().is_ok_and(|s| s.success()) { return Ok(()) }
    }
    Err("Impossibile aprire la cartella")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_app_allowlist_and_only_absolute_existing_folders() {
        assert_eq!(APPS.iter().map(|a| a.0).collect::<Vec<_>>(), ["finder","vscode","cursor","windsurf","zed","xcode","terminal","iterm","ghostty"]);
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("file");
        std::fs::write(&file, "").unwrap();
        for bad in ["", "-foo", "/a\0b", "/a-missing-cadrega-folder", file.to_str().unwrap()] {
            assert!(folder(bad).is_none());
        }
        assert_eq!(folder(root.path().to_str().unwrap()), Some(root.path().canonicalize().unwrap()));
        #[cfg(target_os = "macos")]
        assert!(bundle("/tmp/rogue.app").is_none());
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn finder_icon_is_a_small_png() {
        use base64::Engine;
        let found = icon(&bundle("finder").unwrap()).unwrap();
        let data = base64::engine::general_purpose::STANDARD.decode(found.strip_prefix("data:image/png;base64,").unwrap()).unwrap();
        let bitmap = image::load_from_memory_with_format(&data, image::ImageFormat::Png).unwrap();
        assert!(bitmap.width() <= 64 && bitmap.height() <= 64);
    }

    #[test]
    fn both_local_menus_use_native_openers() {
        let header = include_str!("../header.rs");
        for old in ["ToHelper::Openers", "ToHelper::OpenWith"] { assert!(!header.contains(old)); }
        assert!(header.contains("platform::openers::open_with"));
        assert!(include_str!("../sidebar/menu.rs").contains("self.open_with_entries(&c.cwd)"));
    }
}
