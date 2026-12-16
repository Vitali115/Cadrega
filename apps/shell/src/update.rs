//! The core downloads the archive. Only this Mac's installed bundle can turn it into
//! a replacement, and only the normal, approved quit can launch the replacement.
use crate::installation::{Kind, Layout};
use semver::Version;
use sha2::{Digest, Sha256};
use std::ffi::CString;
use std::fs;
use std::os::unix::{ffi::OsStrExt, fs::{DirBuilderExt, MetadataExt, OpenOptionsExt}, process::CommandExt};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

const BUNDLE_ID: &str = "app.cadrega.desktop";
const NAME: &str = "Cadrega 3.app";
const CODESIGN: &str = "/usr/bin/codesign";

#[derive(Clone, Debug)]
pub struct VerifiedUpdate {
    pub version: String,
    staged_app: PathBuf,
    target_app: PathBuf,
    staging_dir: PathBuf,
    cdhash: String,
}

pub fn can_self_update(layout: &Layout) -> bool {
    matches!(layout.kind, Kind::Bundle { .. }) && !layout.check && layout.collaudo.is_none()
        && crate::core::computer_name().is_none()
}

fn directory(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|m| m.is_dir())
}

fn writable(path: &Path) -> bool {
    let Ok(path) = CString::new(path.as_os_str().as_bytes()) else { return false };
    // SAFETY: the C string is live and terminated for the duration of access.
    unsafe { libc::access(path.as_ptr(), libc::W_OK | libc::X_OK) == 0 }
}

fn app_path(path: &Path) -> bool {
    path.is_absolute() && path.extension().is_some_and(|ext| ext == "app")
        && !path.components().any(|c| c == Component::ParentDir)
}

fn replaceable(path: &Path) -> bool {
    app_path(path) && match path.symlink_metadata() {
        Ok(meta) => meta.is_dir() && (meta.uid() == unsafe { libc::geteuid() } || writable(path)),
        Err(error) => error.kind() == std::io::ErrorKind::NotFound,
    }
}

fn resolve_target_app(app: &Path, applications: &Path, home: &Path) -> Result<PathBuf, String> {
    if !app_path(app) || !directory(app) {
        return Err("Invalid running app bundle".into());
    }
    if !app.iter().any(|part| part == "AppTranslocation") && app.parent().is_some_and(writable) {
        return Ok(app.into());
    }
    let system = applications.join(NAME);
    if directory(applications) && writable(applications) && replaceable(&system) {
        return Ok(system);
    }
    let personal = home.join("Applications");
    let target = personal.join(NAME);
    let usable = match personal.symlink_metadata() {
        Ok(meta) => meta.is_dir() && writable(&personal),
        Err(error) => error.kind() == std::io::ErrorKind::NotFound && writable(home),
    };
    if usable && replaceable(&target) { Ok(target) } else { Err("No writable Applications directory".into()) }
}

fn target_app_for_layout(layout: &Layout) -> Result<PathBuf, String> {
    if can_self_update(layout) && let Kind::Bundle { app } = &layout.kind {
        return resolve_target_app(app, Path::new("/Applications"), &layout.home);
    }
    Err("This installation cannot update itself".into())
}

fn parse_semver(text: &str) -> Result<Version, String> {
    Version::parse(text.strip_prefix('v').unwrap_or(text)).map_err(|_| "Invalid Cadrega version".into())
}

fn validate_version(version: &str, expected: &str, current: &str) -> Result<(), String> {
    let new = parse_semver(version)?;
    if new.cmp_precedence(&parse_semver(expected)?).is_lt() || !new.cmp_precedence(&parse_semver(current)?).is_gt() {
        return Err("Update is older than requested or already installed".into());
    }
    Ok(())
}

fn validate_staged_zip(data: &Path, zip: &Path) -> Result<PathBuf, String> {
    let invalid = "Invalid update archive path";
    let updates = data.join("updates");
    let staging = updates.join("staging");
    let parent = zip.parent().ok_or(invalid)?;
    if !zip.is_absolute() || zip.components().any(|c| c == Component::ParentDir)
        || zip.extension().is_none_or(|ext| ext != "zip")
        || !directory(&updates) || !directory(&staging) || !directory(parent)
        || !zip.symlink_metadata().is_ok_and(|m| m.is_file() && m.nlink() == 1)
    {
        return Err(invalid.into());
    }
    let root = staging.canonicalize().map_err(|_| invalid)?;
    let path = zip.canonicalize().map_err(|_| invalid)?;
    // Exactly staging/<version>/<file>. Never hand the whole staging root to cleanup.
    if path.parent().and_then(Path::parent) != Some(root.as_path()) ||
        parent.parent() != Some(staging.as_path()) {
        return Err(invalid.into());
    }
    Ok(path)
}

fn validate_digest(path: &Path, expected: &str) -> Result<(), String> {
    let mut file = fs::File::options().read(true).custom_flags(libc::O_NOFOLLOW).open(path).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).map_err(|e| e.to_string())?;
    if format!("{:x}", hash.finalize()) != expected { return Err("Update archive SHA-256 mismatch".into()); }
    Ok(())
}

fn single_app(dir: &Path) -> Result<PathBuf, String> {
    let mut found = None;
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if app_path(&path) && (!directory(&path) || found.replace(path).is_some()) {
            return Err("Expected one real app bundle".into());
        }
    }
    found.ok_or_else(|| "No app bundle in the archive".into())
}

fn checked(command: &mut Command, reason: &str) -> Result<std::process::Output, String> {
    let output = command.output().map_err(|error| format!("{reason}: {error}"))?;
    if !output.status.success() { return Err(reason.into()); }
    Ok(output)
}

fn bundle_version(app: &Path) -> Result<String, String> {
    let contents = app.join("Contents");
    let plist = contents.join("Info.plist");
    if !directory(&contents) || !plist.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Err("Invalid Info.plist path".into());
    }
    let output = checked(Command::new("/usr/bin/plutil").args(["-convert","json","-o","-"]).arg(plist), "Cannot read Info.plist")?;
    let info: serde_json::Value = serde_json::from_slice(&output.stdout).map_err(|_| "Invalid Info.plist")?;
    if info["CFBundleIdentifier"] != BUNDLE_ID { return Err("Wrong Cadrega bundle identifier".into()); }
    info["CFBundleShortVersionString"].as_str().map(str::to_owned).ok_or_else(|| "Missing bundle version".into())
}

fn parse_team_identifier(stderr: &str) -> Option<&str> {
    stderr.lines().find_map(|line| line.strip_prefix("TeamIdentifier=")).map(str::trim)
        .filter(|team| !team.is_empty() && *team != "not set")
}

fn validate_team(current: Option<&str>, staged: Option<&str>) -> Result<(), String> {
    if current.is_some() && current != staged { return Err("Cadrega signing TeamIdentifier mismatch".into()); }
    Ok(())
}

fn signature(app: &Path) -> Result<String, String> {
    let output = checked(Command::new(CODESIGN).arg("-dvvv").arg(app), "Cannot read app signature")?;
    String::from_utf8(output.stderr).map_err(|_| "Invalid codesign output".into())
}

fn assess_distribution(team: Option<&str>, candidate: Option<&str>, gatekeeper: &mut Command) -> Result<(), String> {
    validate_team(team, candidate)?;
    if team.is_some() {
        checked(gatekeeper, "Gatekeeper rejected the update")?;
    }
    Ok(())
}

fn verify_signature(current: &Path, staged: &Path) -> Result<String, String> {
    checked(Command::new(CODESIGN).args(["--verify", "--deep", "--strict"]).arg(staged), "Invalid app signature")?;
    let running = signature(current)?;
    let candidate = signature(staged)?;
    let team = parse_team_identifier(&running);
    assess_distribution(team, parse_team_identifier(&candidate),
        Command::new("/usr/sbin/spctl").args(["--assess", "--type", "execute", "--verbose"]).arg(staged))?;
    // Bind the later handoff to this exact signed code directory, including its resource seal.
    candidate.lines().find_map(|line| line.strip_prefix("CDHash="))
        .filter(|hash| hash.len() == 40 && hash.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(str::to_owned).ok_or_else(|| "Missing code directory hash".into())
}

pub fn prepare(layout: &Layout, zip: &Path, sha256: &str, expected: &str, current: &str) -> Result<VerifiedUpdate, String> {
    // A reconnect can supersede an earlier job. Never clear a directory that
    // ditto or codesign is still using on another background worker.
    static EXTRACT: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _exclusive = EXTRACT.lock().map_err(|_| "Previous extraction failed")?;
    let target = target_app_for_layout(layout)?;
    let Kind::Bundle {app} = &layout.kind else { return Err("Not a bundle".into()) };
    let path = validate_staged_zip(&layout.data, zip)?;
    if let Err(error) = validate_digest(&path, sha256) {
        let _ = fs::remove_dir_all(path.parent().unwrap().join("extracted"));
        return Err(error);
    }
    prepare_staged_update(&layout.data, zip, expected, current, app, target)
}

fn prepare_staged_update(data_dir: &Path, staged_zip: &Path, expected_version: &str, current_version: &str,
    current_app: &Path, target_app: PathBuf) -> Result<VerifiedUpdate, String> {
    let zip = validate_staged_zip(data_dir, staged_zip)?;
    let staging_dir = zip.parent().unwrap().to_owned();
    if staging_dir.file_name().is_none_or(|v| v != expected_version) { return Err("Wrong update staging version".into()); }
    let extracted = staging_dir.join("extracted");
    if let Err(e) = fs::remove_dir_all(&extracted) && e.kind() != std::io::ErrorKind::NotFound {
        return Err(format!("Cannot clear old extraction: {e}"));
    }
    fs::DirBuilder::new().mode(0o700).create(&extracted).map_err(|e| e.to_string())?;
    let result = (|| {
        checked(Command::new("/usr/bin/ditto").arg("-xk").arg(zip).arg(&extracted), "Cannot unpack the update")?;
        let staged_app = single_app(&extracted)?;
        let version = bundle_version(&staged_app)?;
        validate_version(&version, expected_version, current_version)?;
        validate_version(&version, expected_version, &bundle_version(current_app)?)?;
        if target_app != current_app && target_app.try_exists().map_err(|e| e.to_string())? {
            validate_version(&version, expected_version, &bundle_version(&target_app)?)?;
        }
        let cdhash = verify_signature(current_app, &staged_app)?;
        Ok(VerifiedUpdate { version, staged_app, target_app, staging_dir, cdhash })
    })();
    if result.is_err() { let _ = fs::remove_dir_all(extracted); }
    result
}

// All paths come from argv. Production fixes PATH to system tools. On a different
// volume prepare a private copy beside the target first, so even there the two
// moves are renames and an incomplete copy never occupies the installed path.
const APPLY: &str = r#"
i=0
while kill -0 "$1" 2>/dev/null && [ "$i" -lt 150 ]; do sleep 0.2; i=$((i+1)); done
kill -0 "$1" 2>/dev/null && exit 1
umask 077
parent=$(dirname "$3") || exit 1
[ ! -L "$parent" ] && mkdir -p "$parent" || exit 1
[ -d "$2" ] && [ ! -L "$2" ] && [ ! -L "$3" ] && [ ! -L "$4" ] || exit 1
src=$2
device=$(stat -f %d "$parent") || exit 1
if [ "$(stat -f %d "$2")" != "$device" ]; then
    tmp=$(mktemp -d "$parent/.cadrega-update.XXXXXXXX") || exit 1
    trap 'rm -rf "$tmp"' EXIT
    src="$tmp/Cadrega 3.app"
    /usr/bin/ditto "$2" "$src" || exit 1
fi
/usr/bin/codesign --verify --deep --strict "$src" || exit 1
hash=$(/usr/bin/codesign -dvvv "$src" 2>&1 | sed -n 's/^CDHash=//p')
[ -n "$hash" ] && [ "$hash" = "$6" ] || exit 1
if [ -e "$4" ]; then
    if [ -e "$3" ]; then rm -rf "$4" || exit 1; else mv "$4" "$3" || exit 1; fi
fi
if [ -e "$3" ]; then
    [ -d "$3" ] && mv "$3" "$4" || exit 1
fi
if ! mv "$src" "$3"; then
    if [ -e "$4" ]; then rm -rf "$3"; mv "$4" "$3"; fi
    exit 1
fi
rm -rf "$4" "$5"
/usr/bin/xattr -dr com.apple.quarantine "$3" 2>/dev/null || true
open -n "$3"
"#;

impl VerifiedUpdate {
    fn applier(&self, pid: u32) -> Result<Command, String> {
        let extracted = self.staging_dir.join("extracted");
        if !directory(&self.staged_app) || self.staged_app.parent() != Some(&extracted)
            || self.staged_app.canonicalize().as_ref().ok() != Some(&self.staged_app)
            || !app_path(&self.target_app) || self.target_app.is_symlink() {
            return Err("Update paths changed after verification".into());
        }
        let mut command = Command::new("/bin/sh");
        command.env("PATH", "/usr/bin:/bin:/usr/sbin:/sbin")
            .args(["-c", APPLY, "cadrega-update"]).arg(pid.to_string())
            .arg(&self.staged_app).arg(&self.target_app)
            .arg(self.target_app.with_extension("app.prev-update"))
            .arg(&self.staging_dir).arg(&self.cdhash);
        Ok(command)
    }
}

/// Called once, only by the approved app-quit hook after releasing the helper.
pub fn launch_armed_applier(update: VerifiedUpdate) -> Result<(), String> {
    if target_app_for_layout(crate::installation::layout())? != update.target_app {
        return Err("Update destination changed".into());
    }
    let mut command = update.applier(std::process::id())?;
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // SAFETY: setsid is async-signal-safe and the error path only reads errno.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 { Err(std::io::Error::last_os_error()) } else { Ok(()) }
        });
    }
    command.spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};
    use tempfile::tempdir;

    fn layout(root: &Path) -> Layout {
        let mut layout = crate::installation::decide(&root.join("shell"), root, &|_| None, &[], &[]);
        layout.data = root.join("data");
        layout
    }

    #[test]
    fn only_a_normal_local_bundle_can_update() {
        let dir = tempdir().unwrap();
        let mut layout = layout(dir.path());
        assert_eq!(layout.kind, Kind::Repository);
        assert!(!can_self_update(&layout));
        assert!(target_app_for_layout(&layout).is_err());
        let app = dir.path().join(NAME);
        fs::create_dir(&app).unwrap();
        layout.kind = Kind::Bundle { app: app.clone() };
        assert!(can_self_update(&layout));
        assert_eq!(target_app_for_layout(&layout).unwrap(), app);
        layout.check = true;
        assert!(!can_self_update(&layout));
        layout.check = false;
        layout.collaudo = Some(dir.path().into());
        assert!(!can_self_update(&layout));
    }

    #[test]
    fn translocation_falls_back_to_real_writable_applications_directories() {
        let dir = tempdir().unwrap();
        let app = dir.path().join("AppTranslocation/random/d").join(NAME);
        let system = dir.path().join("Applications");
        let home = dir.path().join("home");
        for folder in [&app, &system, &home] { fs::create_dir_all(folder).unwrap(); }
        let resolve = || resolve_target_app(&app, &system, &home);
        assert_eq!(resolve().unwrap(), system.join(NAME));
        symlink(&app, system.join(NAME)).unwrap();
        assert_eq!(resolve().unwrap(), home.join("Applications").join(NAME));
        assert!(!home.join("Applications").exists());
        symlink(&system, home.join("Applications")).unwrap();
        assert!(resolve().is_err());
        assert!(resolve_target_app(&system.join(NAME), &system, &home).is_err());
        assert!(resolve_target_app(Path::new("/"), &system, &home).is_err());
        assert!(resolve_target_app(&home, &system, &home).is_err());
    }

    #[test]
    fn build_metadata_never_advances_version_precedence() {
        assert!(validate_version("3.5.2+abc", "3.5.2", "3.5.1+def").is_ok());
        assert!(validate_version("3.5.1+abc", "3.5.1", "3.5.1+def").is_err());
        assert!(validate_version("3.5.1", "3.5.1", "3.5.1").is_err());
        assert!(validate_version("3.5.0", "3.5.0", "3.5.1").is_err());
        assert!(validate_version("3.5.2", "3.5.3", "3.5.1").is_err());
        assert!(validate_version("3.5.2-rc.2", "3.5.2", "3.5.1").is_err());
        assert!(validate_version("3.5.2", "3.5.2", "3.5.2-rc.10").is_ok());
        assert!(parse_semver("3.5.b").is_err());
    }

    #[test]
    fn signing_team_is_pinned_for_distribution_builds() {
        let team = parse_team_identifier("Executable=/Applications/Cadrega 3.app/Contents/MacOS/Cadrega\nTeamIdentifier=AL769WJ2QR\nSealed Resources version=2\n");
        assert_eq!(team, Some("AL769WJ2QR"));
        assert_eq!(parse_team_identifier("Signature=adhoc\nTeamIdentifier=not set\n"), None);
        assert_eq!(parse_team_identifier("Identifier=app.cadrega.desktop"), None);
        assert!(validate_team(team, team).is_ok());
        assert!(validate_team(team, None).is_err());
        assert!(validate_team(team, Some("AL769WJ2QX")).is_err());
        assert!(validate_team(None, team).is_ok());
        assert!(assess_distribution(team, team, &mut Command::new("/usr/bin/true")).is_ok());
        assert!(assess_distribution(team, team, &mut Command::new("/usr/bin/false")).unwrap_err().contains("Gatekeeper"));
        assert!(assess_distribution(None, None, &mut Command::new("/usr/bin/false")).is_ok());
    }

    #[test]
    fn staging_rejects_traversal_links_and_non_archives() {
        let dir = tempdir().unwrap();
        let data = dir.path();
        let stage = data.join("updates/staging/3.5.2");
        fs::create_dir_all(&stage).unwrap();
        let zip = stage.join("app.zip");
        fs::write(&zip, b"zip").unwrap();
        assert_eq!(validate_staged_zip(data, &zip).unwrap(), zip.canonicalize().unwrap());
        symlink(&zip, stage.join("link.zip")).unwrap();
        symlink(&stage, stage.parent().unwrap().join("alias")).unwrap();
        fs::create_dir(stage.join("dir.zip")).unwrap();
        for path in [data.join("outside.zip"), stage.join("app.dmg"), stage.parent().unwrap().join("root.zip")] {
            fs::write(&path, b"x").unwrap();
            assert!(validate_staged_zip(data, &path).is_err());
        }
        for path in ["../3.5.2/app.zip", "../alias/app.zip", "link.zip", "dir.zip"] {
            assert!(validate_staged_zip(data, &stage.join(path)).is_err());
        }
        assert!(validate_staged_zip(data, &stage.parent().unwrap().join("alias/app.zip")).is_err());
        assert!(validate_digest(&zip, &"0".repeat(64)).is_err());
    }

    fn signed_app(app: &Path, version: &str, id: &str) {
        let contents = app.join("Contents");
        fs::create_dir_all(contents.join("MacOS")).unwrap();
        fs::copy("/usr/bin/true", contents.join("MacOS/fixture")).unwrap();
        fs::write(contents.join("Info.plist"), format!(r#"<plist version="1.0"><dict>
            <key>CFBundleExecutable</key><string>fixture</string>
            <key>CFBundlePackageType</key><string>APPL</string>
            <key>CFBundleIdentifier</key><string>{id}</string>
            <key>CFBundleShortVersionString</key><string>{version}</string>
            </dict></plist>"#)).unwrap();
        checked(Command::new(CODESIGN).args(["--force", "--sign", "-"]).arg(app), "sign test fixture").unwrap();
    }

    fn archive(root: &Path, id: &str, corrupt: bool) -> (Layout, PathBuf) {
        let mut layout = layout(root);
        let current = root.join("Cadrega ' $ app.app");
        signed_app(&current, "3.5.1+def", BUNDLE_ID);
        layout.kind = Kind::Bundle { app: current };
        let next = root.join(NAME);
        signed_app(&next, "3.5.2+abc", id);
        if corrupt {
            fs::write(next.join("Contents/unsigned"), "tampered").unwrap();
        }
        let stage = layout.data.join("updates/staging/3.5.2");
        fs::create_dir_all(&stage).unwrap();
        let zip = stage.join("Cadrega-3.zip");
        checked(Command::new("/usr/bin/ditto").args(["-c", "-k", "--keepParent"]).arg(next).arg(&zip), "create test zip").unwrap();
        (layout, zip)
    }

    fn verify(layout: &Layout, zip: &Path) -> Result<VerifiedUpdate, String> {
        let digest = format!("{:x}", Sha256::digest(fs::read(zip).unwrap()));
        prepare(layout, zip, &digest, "3.5.2", "3.5.1")
    }

    #[test]
    fn bad_bundle_id_or_broken_signature_leaves_no_extracted_app() {
        for (id, corrupt, why) in [("other.app", false, "identifier"), (BUNDLE_ID, true, "signature")] {
            let dir = tempdir().unwrap();
            let (layout, zip) = archive(dir.path(), id, corrupt);
            let error = verify(&layout, &zip).unwrap_err();
            assert!(error.contains(why), "{error}");
            assert!(!zip.parent().unwrap().join("extracted").exists());
        }
    }

    #[test]
    fn extraction_requires_exactly_one_real_app() {
        let dir = tempdir().unwrap();
        let app = dir.path().join(NAME);
        assert!(single_app(dir.path()).is_err());
        symlink(dir.path(), &app).unwrap();
        assert!(single_app(dir.path()).is_err());
        fs::remove_file(&app).unwrap();
        fs::create_dir(&app).unwrap();
        fs::create_dir(dir.path().join("Another.app")).unwrap();
        assert!(single_app(dir.path()).is_err());
    }

    pub(crate) fn verified_fixture(root: &Path) -> VerifiedUpdate {
        let (layout, zip) = archive(root, BUNDLE_ID, false);
        verify(&layout, &zip).unwrap()
    }

    fn stub(root: &Path, tool: &str, script: &str) {
        let path = root.join(tool);
        fs::write(&path, format!("#!/bin/sh\n{script}\n")).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    #[test]
    fn real_swap_and_failed_second_rename_restore_the_original() {
        for (fail, cross_device) in [(false, false), (true, false), (false, true)] {
            let dir = tempdir().unwrap();
            let root = dir.path();
            let verified = verified_fixture(root);
            let target = &verified.target_app;
            assert_eq!(verified.version, "3.5.2+abc");
            assert_eq!(verified.staged_app.parent().unwrap().metadata().unwrap().mode() & 0o777, 0o700);
            let backup = target.with_extension("app.prev-update");
            fs::create_dir(&backup).unwrap();
            // Run real ditto and renames. Simulate a different volume or one failed rename.
            if cross_device {
                stub(root, "stat", r#"case "$3" in */extracted/*) echo 1;; *) echo 2;; esac"#);
            }
            stub(root, "open", r#"[ "$1" = -n ] && echo "$2" > launched"#);
            if fail {
                stub(root, "mv", r#"case "$1" in */extracted/*) touch failed; exit 1;; esac
exec /bin/mv "$@""#);
            }
            let output = verified.applier(999999).unwrap().current_dir(root)
                .env("PATH", format!("{}:/usr/bin:/bin", root.display())).output().unwrap();
            assert_eq!(output.status.success(), !fail, "{}", String::from_utf8_lossy(&output.stderr));
            assert!(!backup.exists());
            if fail {
                assert!(root.join("failed").exists());
                assert_eq!(bundle_version(target).unwrap(), "3.5.1+def");
                assert!(!root.join("launched").exists());
                assert!(verified.staged_app.exists());
            } else {
                assert_eq!(bundle_version(target).unwrap(), "3.5.2+abc");
                assert_eq!(fs::read_to_string(root.join("launched")).unwrap().trim(), target.to_str().unwrap());
                assert!(!verified.staging_dir.exists());
            }
        }
    }

    #[test]
    fn late_bundle_substitution_does_not_replace_the_installed_version() {
        let dir = tempdir().unwrap();
        let verified = verified_fixture(dir.path());
        fs::remove_dir_all(&verified.staged_app).unwrap();
        symlink(&verified.target_app, &verified.staged_app).unwrap();
        assert!(verified.applier(999999).is_err());
        fs::remove_file(&verified.staged_app).unwrap();
        signed_app(&verified.staged_app, "3.5.3", BUNDLE_ID);
        stub(dir.path(), "open", "exit 0");
        let result = verified.applier(999999).unwrap().env("PATH", format!("{}:/usr/bin:/bin", dir.path().display())).status().unwrap();
        assert!(!result.success());
        assert_eq!(bundle_version(&verified.target_app).unwrap(), "3.5.1+def");
    }
}
