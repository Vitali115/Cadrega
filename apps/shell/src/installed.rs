//! The receipt identifies a published, unbundled owner installation.
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::ffi::{CStr, OsStr};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Component, Path, PathBuf};

pub const LAUNCH_PROOF: &str = "CADREGA_INSTALLED_PROOF";
static VERIFIED_STATE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
pub const RECEIPT: &str = "cadrega-install-receipt.json";

#[derive(Deserialize)]
struct Receipt {
    version: u32,
    folder: String,
    sha256: std::collections::BTreeMap<String, String>,
    commit: String,
    installed_at_ms: u64,
    // A later format can authenticate this payload with a signature.
}

pub const ROOT_NAMES: [&str; 2] = ["Cadrega Nativa (prova)", "Cadrega Nativa (sviluppo)"];

pub fn install_roots() -> Option<[PathBuf; 2]> {
    // HOME can be a check's home. Use the account's directory as reported by the OS.
    let home = unsafe {
        let user = libc::getpwuid(libc::geteuid()).as_ref()?;
        if user.pw_dir.is_null() { return None; }
        PathBuf::from(OsStr::from_bytes(CStr::from_ptr(user.pw_dir).to_bytes()))
    };
    Some(ROOT_NAMES.map(|name| home.join("Library/Application Support").join(name).join("versioni")))
}

pub fn receipt_in_ancestors(path: &Path) -> bool {
    path.ancestors().skip(1).any(|dir| match fs::symlink_metadata(dir.join(RECEIPT)) {
        Ok(_) => true,
        Err(error) => error.kind() != io::ErrorKind::NotFound,
    })
}

fn open_regular(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new().read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.uid() != unsafe { libc::geteuid() } {
        return Err(io::Error::other("expected a regular file owned by this user without aliases"));
    }
    Ok(file)
}

pub fn verify(executable: &Path, versions: &Path) -> bool {
    installation_state(executable, versions, true).is_ok_and(|stamp| {
        let _ = VERIFIED_STATE.set(stamp);
        true
    })
}

pub fn verify_receipt(executable: &Path, versions: &Path) -> io::Result<()> {
    installation_state(executable, versions, true).map(|_| ())
}

type Digests = std::collections::BTreeMap<String, String>;

fn installation_state(executable: &Path, versions: &Path, hash: bool) -> io::Result<String> {
    let invalid = || io::Error::other("the installation receipt does not match this version");
    let executable = fs::canonicalize(executable)?;
    let folder = executable.parent().ok_or_else(invalid)?;
    if executable.file_name() != Some(OsStr::new("cadrega-shell"))
        || folder.parent() != Some(fs::canonicalize(versions)?.as_path())
    {
        return Err(invalid());
    }
    let folder_info = fs::metadata(folder)?;
    if folder_info.uid() != unsafe { libc::geteuid() } {
        return Err(invalid());
    }
    let mut payload = Vec::new();
    let receipt_file = open_regular(&folder.join(RECEIPT))?;
    let receipt_info = fingerprint(&receipt_file.metadata()?);
    receipt_file.take(8193).read_to_end(&mut payload)?;
    if payload.len() > 8192 { return Err(invalid()); }
    let receipt: Receipt = serde_json::from_slice(&payload)?;
    let name = folder.file_name().and_then(OsStr::to_str).ok_or_else(invalid)?;
    let mut parts = name.split('-');
    let date = parts.next().unwrap_or_default();
    let time = parts.next().unwrap_or_default();
    let suffix = parts.next().ok_or_else(invalid)?;
    if parts.next().is_some_and(|part| part != "modificato") || parts.next().is_some() || date.len() != 8 || time.len() != 6
        || !date.bytes().chain(time.bytes()).all(|byte| byte.is_ascii_digit())
    {
        return Err(invalid());
    }
    if receipt.version != 2 || receipt.folder != name
        || receipt.installed_at_ms == 0
        || !(7..=64).contains(&receipt.commit.len())
        || !receipt.commit.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        || !(7..=receipt.commit.len()).contains(&suffix.len())
        || !receipt.commit.starts_with(suffix)
    {
        return Err(invalid());
    }
    let pieces: Vec<String> = serde_json::from_str(include_str!("../../../scripts/install-pieces.json"))?;
    if pieces.len() != receipt.sha256.len() { return Err(invalid()); }
    let manifest = "dist/build-manifest.json";
    let manifest_path = piece_path(folder, manifest)?;
    let manifest_info = fingerprint(&fs::symlink_metadata(&manifest_path)?);
    let mut expected = dist_manifest(&manifest_path, &pieces, receipt.sha256.get(manifest).ok_or_else(invalid)?)?;
    for (piece, digest) in receipt.sha256 {
        if expected.insert(piece, digest.clone()).is_some_and(|old| old != digest) { return Err(invalid()); }
    }
    expected.remove(manifest);
    let mut stamp = Sha256::new();
    stamp.update(folder.as_os_str().as_bytes());
    let folder_stamp = fingerprint(&folder_info);
    stamp.update(folder_stamp.as_bytes());
    stamp.update(receipt_info.as_bytes());
    stamp.update(manifest_info.as_bytes());

    let mut jobs = Vec::new();
    for (piece, digest) in expected {
        let path = piece_path(folder, &piece)?;
        let meta = fs::symlink_metadata(&path)?;
        if !meta.is_file() || meta.nlink() != 1 || meta.uid() != unsafe { libc::geteuid() }
            || ((piece == "cadrega-shell" || piece.contains("/Contents/MacOS/")) && meta.mode() & 0o100 == 0)
        { return Err(io::Error::other(format!("{piece}: invalid file or permissions"))); }
        let identity = fingerprint(&meta);
        stamp.update(path.as_os_str().as_bytes());
        stamp.update(identity.as_bytes());
        jobs.push((piece, path, identity, digest, meta.len()));
    }
    if hash {
        jobs.sort_unstable_by_key(|job| std::cmp::Reverse(job.4));
        let next = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|scope| {
            let workers: Vec<_> = (0..jobs.len().min(4)).map(|_| scope.spawn(|| -> io::Result<()> {
                let mut buffer = vec![0; 256 * 1024];
                while let Some((piece, path, identity, digest, _)) = jobs.get(next.fetch_add(1, std::sync::atomic::Ordering::Relaxed)) {
                    if piece_digest(path, identity, &mut buffer)? != *digest {
                        return Err(io::Error::other(format!("{piece}: digest mismatch")));
                    }
                }
                Ok(())
            })).collect();
            for worker in workers { worker.join().map_err(|_| invalid())??; }
            Ok::<_, io::Error>(())
        })?;
    }
    if fingerprint(&fs::symlink_metadata(folder)?) != folder_stamp
        || fingerprint(&fs::symlink_metadata(folder.join(RECEIPT))?) != receipt_info
        || fingerprint(&fs::symlink_metadata(&manifest_path)?) != manifest_info
    { return Err(invalid()); }
    Ok(format!("{:x}", stamp.finalize()))
}

fn fingerprint(info: &fs::Metadata) -> String {
    format!(":{}:{}:{}:{}:{}:{}:{}:{}:", info.dev(), info.ino(), info.ctime(), info.ctime_nsec(),
        info.len(), info.mode(), info.uid(), info.nlink())
}

fn piece_path(folder: &Path, piece: &str) -> io::Result<PathBuf> {
    let path = fs::canonicalize(folder.join(piece)).map_err(|error| io::Error::other(format!("{piece}: {error}")))?;
    if !path.starts_with(folder) { return Err(io::Error::other(format!("{piece}: outside the version"))); }
    Ok(path)
}

// CommonCrypto selects the platform's optimized SHA-256 implementation.
#[repr(C)]
struct CcSha256 { count: [u32; 2], hash: [u32; 8], buffer: [u32; 16] }

unsafe extern "C" {
    fn CC_SHA256_Init(context: *mut CcSha256) -> libc::c_int;
    fn CC_SHA256_Update(context: *mut CcSha256, data: *const libc::c_void, len: u32) -> libc::c_int;
    fn CC_SHA256_Final(digest: *mut u8, context: *mut CcSha256) -> libc::c_int;
}

fn piece_digest(path: &Path, identity: &str, buffer: &mut [u8]) -> io::Result<String> {
    let mut image = open_regular(path)?;
    let changed = || io::Error::other(format!("{}: file changed", path.display()));
    if fingerprint(&image.metadata()?) != identity { return Err(changed()); }
    let mut ctx = CcSha256 { count: [0; 2], hash: [0; 8], buffer: [0; 16] };
    unsafe { CC_SHA256_Init(&mut ctx); }
    loop {
        let count = image.read(buffer)?;
        if count == 0 { break; }
        unsafe { CC_SHA256_Update(&mut ctx, buffer.as_ptr().cast(), count as u32); }
    }
    let mut digest = [0u8; 32];
    unsafe { CC_SHA256_Final(digest.as_mut_ptr(), &mut ctx); }
    if fingerprint(&fs::symlink_metadata(path)?) != identity { return Err(changed()); }
    Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn dist_manifest(path: &Path, required: &[String], expected_digest: &str) -> io::Result<Digests> {
    #[derive(Deserialize)]
    struct Manifest {
        format: u32,
        files: std::collections::BTreeMap<String, String>,
    }

    let mut bytes = Vec::new();
    open_regular(path)?.take(1_048_577).read_to_end(&mut bytes)?;
    if bytes.len() > 1_048_576 { return Err(io::Error::other("build manifest is too large")); }
    if format!("{:x}", Sha256::digest(&bytes)) != expected_digest {
        return Err(io::Error::other("build manifest digest mismatch"));
    }
    let manifest: Manifest = serde_json::from_slice(&bytes)?;
    if manifest.format != 1 || required.iter().filter_map(|piece| piece.strip_prefix("dist/"))
        .filter(|piece| *piece != "build-manifest.json").any(|piece| !manifest.files.contains_key(piece))
    {
        return Err(io::Error::other("build manifest is incomplete"));
    }
    manifest.files.into_iter().map(|(piece, digest)| {
        if piece.is_empty() || Path::new(&piece).components().any(|part| !matches!(part, Component::Normal(_))) {
            return Err(io::Error::other("build manifest names a file outside dist"));
        }
        Ok((format!("dist/{piece}"), digest))
    }).collect()
}

pub fn ordinary_request(args: &[String], names: impl Iterator<Item = String>, data: &Path) -> bool {
    let ordinary_args = args.is_empty() || matches!(args, [door, key] if door == "--computer"
        && key.len() == 43 && key.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')));
    ordinary_args
        && !names.into_iter().any(|name| name.starts_with("CADREGA_CHECK_")
            || name.starts_with("CADREGA_SHELL_SHIELD") || name.starts_with("CADREGA_BENCH_")
            || matches!(name.as_str(), "CADREGA_SHELL_QUIET" | "CADREGA_SHELL_CHECK" | "CADREGA_TEST_WINDOW_LOG"))
        && !check_folder(data)
        && !data.ancestors().find_map(|part| fs::canonicalize(part).ok()).is_some_and(|path| check_folder(&path))
}

fn check_folder(path: &Path) -> bool {
    path.components().any(|component| component.as_os_str().to_str().is_some_and(|name|
        name.starts_with("check-anchor-") || name.starts_with("check-data-") || name.starts_with("shield-image-")))
}

/// A read-only preflight before either installer or launcher publishes an app.
pub fn installation_root(executable: &Path) -> io::Result<PathBuf> {
    let exe = executable.canonicalize()?;
    let roots = install_roots().ok_or_else(|| io::Error::other("cannot identify the account's installation roots"))?;
    let root = roots.iter().find(|root| root.canonicalize().is_ok_and(|path| exe.starts_with(path)))
        .ok_or_else(|| io::Error::other("no installed version at this executable"))?;
    Ok(root.clone())
}

fn process_birth(pid: u32) -> io::Result<(u64, u64)> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    let got = unsafe { libc::proc_pidinfo(pid as i32, libc::PROC_PIDTBSDINFO, 0, info.as_mut_ptr().cast(), size) };
    if got != size { return Err(io::Error::other("cannot identify the launcher process")); }
    let info = unsafe { info.assume_init() };
    Ok((info.pbi_start_tvsec, info.pbi_start_tvusec))
}

fn epoch_seconds() -> io::Result<u64> {
    Ok(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(io::Error::other)?.as_secs())
}

fn launch_digest(stamp: &str, pid: u32, data: &Path, deadline: u64) -> io::Result<String> {
    let (seconds, micros) = process_birth(pid)?;
    let mut sha = Sha256::new();
    sha.update(stamp.as_bytes());
    sha.update(pid.to_le_bytes());
    sha.update(seconds.to_le_bytes());
    sha.update(micros.to_le_bytes());
    sha.update(deadline.to_le_bytes());
    sha.update(data.as_os_str().as_bytes());
    Ok(format!("{:x}", sha.finalize()))
}

pub fn launch_proof(executable: &Path, versions: &Path, launcher: u32, data: &Path) -> io::Result<String> {
    if launcher != std::os::unix::process::parent_id() {
        return Err(io::Error::other("verification must be started by the launcher"));
    }
    let stamp = installation_state(executable, versions, true)?;
    timed_proof(&stamp, launcher, data)
}

fn timed_proof(stamp: &str, pid: u32, data: &Path) -> io::Result<String> {
    let deadline = epoch_seconds()? + 15;
    Ok(format!("{deadline}.{}", launch_digest(stamp, pid, data, deadline)?))
}

pub fn logger_proof(data: &Path) -> io::Result<String> {
    let stamp = VERIFIED_STATE.get().ok_or_else(|| io::Error::other("parent shell has no verified installation"))?;
    timed_proof(stamp, std::process::id(), data)
}

pub fn accept_proof(executable: &Path, versions: &Path, data: &Path, value: &str, logger: bool) -> io::Result<()> {
    let invalid = || io::Error::other("launch proof is stale or does not match this installation");
    let (deadline, digest) = value.split_once('.').ok_or_else(invalid)?;
    let deadline = deadline.parse::<u64>().map_err(|_| invalid())?;
    let now = epoch_seconds()?;
    if !(now..=now + 15).contains(&deadline) { return Err(invalid()); }
    let stamp = installation_state(executable, versions, false)?;
    let pid = if logger { std::os::unix::process::parent_id() } else { std::process::id() };
    if launch_digest(&stamp, pid, data, deadline)? != digest { return Err(invalid()); }
    if !logger { let _ = VERIFIED_STATE.set(stamp); }
    Ok(())
}

pub fn same_image_parent(executable: &Path) -> bool {
    let mut buffer = [0u8; 4096];
    let pid = std::os::unix::process::parent_id();
    let size = unsafe { libc::proc_pidpath(pid as i32, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
    if size <= 0 { return false; }
    let Ok(bytes) = CStr::from_bytes_until_nul(&buffer) else { return false; };
    let reported = Path::new(OsStr::from_bytes(bytes.to_bytes()));
    reported == executable
}

pub fn check_installation_metadata(executable: &Path, root: &Path) -> io::Result<()> {
    installation_state(executable, root, false).map(|_| ())
}

fn development_hashes(folder: &Path, executable: &Path, include_version: bool) -> io::Result<Digests> {
    let pieces: Vec<String> = serde_json::from_str(include_str!("../../../scripts/install-pieces.json"))?;
    let mut buffer = vec![0; 256 * 1024];
    pieces.into_iter().filter(|piece| include_version || piece != "versione.json").map(|piece| {
        let path = if piece == "cadrega-shell" { executable.to_path_buf() } else { piece_path(folder, &piece)? };
        let digest = piece_digest(&path, &fingerprint(&fs::symlink_metadata(&path)?), &mut buffer)?;
        Ok((piece, digest))
    }).collect()
}

pub fn development_build_id(executable: &Path, checkout: &Path) -> io::Result<String> {
    let checkout = checkout.canonicalize()?;
    if checkout.join("target/release/cadrega-shell") != executable {
        return Err(io::Error::other("expected the checkout's release shell"));
    }
    let hashes = development_hashes(&checkout, executable, false)?;
    Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(&hashes)?)))
}

pub fn write_development_receipt(executable: &Path) -> io::Result<String> {
    let roots = install_roots().ok_or_else(|| io::Error::other("missing development root"))?;
    let root = roots[1].canonicalize()?;
    let folder = executable.parent().filter(|folder| folder.parent() == Some(root.as_path()))
        .ok_or_else(|| io::Error::other("expected a version in the development installation root"))?;
    if executable.file_name() != Some(OsStr::new("cadrega-shell")) {
        return Err(io::Error::other("expected the installed development shell"));
    }
    #[derive(Deserialize)]
    struct Version { commit: String }
    let version: Version = serde_json::from_reader(open_regular(&folder.join("versione.json"))?)?;
    let name = folder.file_name().unwrap_or_default().to_string_lossy();
    let hashes = development_hashes(folder, executable, true)?;
    let receipt = serde_json::json!({
        "version": 2, "folder": name, "sha256": hashes, "commit": version.commit,
        "installed_at_ms": epoch_seconds()? * 1000, "signature": null,
    });
    use std::io::Write;
    let target = folder.join(RECEIPT);
    let mut out = OpenOptions::new().write(true).create_new(true).mode(0o600).open(&target)?;
    if let Err(error) = out.write_all(&serde_json::to_vec_pretty(&receipt)?).and_then(|()| verify_receipt(executable, &root)) {
        let _ = fs::remove_file(target);
        return Err(error);
    }
    Ok("installed-ready".into())
}

#[cfg(test)]
pub(crate) fn synthetic_launch_proof(executable: &Path, versions: &Path, data: &Path) -> io::Result<String> {
    timed_proof(&installation_state(executable, versions, true)?, std::process::id(), data)
}
