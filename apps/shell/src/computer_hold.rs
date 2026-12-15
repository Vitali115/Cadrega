//! A window on another Computer, opened by ONE function (`open_window`: GPT-6.2 Astra's eighth
//! reading, the lead's D1): from this shell's own data folder and a key, it finds the pairing and the
//! window's folder, checks them, holds the folder, and gives back what it checked HELD OPEN. The door
//! (core.rs), the instance lock (instance.rs `claim_in`), the window's log (window_log.rs) and the
//! check of what the helper and the client take by path all use what it gave, never the path again.
//!
//! How it walks (macOS has `openat`, through libc): the data folder opened with
//! `O_DIRECTORY|O_NOFOLLOW` (the folders ABOVE it are this user's own and are not ours to judge),
//! then each level from it with `openat(parent, name, O_DIRECTORY|O_NOFOLLOW)`: `connect`,
//! `connect/computers`, the pairing `<key>.json` (`O_NOFOLLOW`, a regular file), and, under the hold,
//! `computers` and `computers/<key>`, made with `mkdirat(parent, name, 0700)` where missing. A link,
//! or something not a folder, at ANY of those levels refuses; nothing is ever made or opened through
//! one. Each level is reached from the descriptor of the one above.
//!
//! The use lock (docs/connect.md, «Dimentica»; Astra's third reading, rule 4): a file of its own
//! beside the folders of Connect, made once and never removed, `<data>/connect/.locks/profiles/<key>.lock`
//! (packages/connect/src/computer-locks.ts), reached from `connect`'s descriptor by the same walk and
//! rule 6 (below), taken SHARED for as long as the window runs. Under it: no «Dimentica» of that key is
//! open (`connect/computers/.staging/forget-<key>.json`), the pairing's name still names the very file
//! opened before the lock (device, inode: a file replaced by a link between the two is refused), and
//! that file pins this key. Only then is the window's folder made. Its helper takes its own shared hold
//! (apps/desktop/main.ts); «Dimentica» takes the lock exclusive and never waits.
//!
//! Where a PATH must still be used: verify it again from the data folder's full path, comparing
//! device and inode at every level against the held files and never following links below that
//! starting point. The shell does this before giving paths to the helper or accessing its own
//! profile files. It gives the Connect client the pairing opened by that walk as a descriptor:
//! the pairing's pathname travels only as a name, and a later rename cannot redirect its read.
//! Chromium takes userData by path. The helper checks the held folder identity under its own lock
//! and again once Electron is ready. A process of the same user can still change a path between
//! such a check and a subsequent open by name.
use serde_json::value::RawValue;
use std::borrow::Cow;
use std::collections::HashMap;
use std::ffi::CString;
use std::fs::{File, TryLockError};
use std::io::{ErrorKind, Read, Seek};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::io::{AsRawFd, FromRawFd};
use std::path::{Path, PathBuf};

/// A Computer's key: 43 base64url characters (a fingerprint).
pub(crate) fn is_key(name: &str) -> bool {
    name.len() == 43 && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Why a window does not open, and the status its process ends with: 2 at the door (a key, a
/// pairing, a folder not as it must be), 3 at the use lock (being forgotten, a «Dimentica» open,
/// or a lock error). After the door, main uses 4 for a failed instance claim or handover:
/// this launch neither holds its instance nor brought the existing one forward.
#[derive(Debug)]
pub struct Refusal {
    pub code: i32,
    pub why: String,
}
fn door(why: String) -> Refusal {
    Refusal { code: 2, why }
}
fn held(why: String) -> Refusal {
    Refusal { code: 3, why }
}

/// A window on a Computer, opened by `open_window`: what was checked, held open for the process's life.
pub struct Window {
    pub key: String,
    /// The window's folder by name, for what only takes a path (Electron's userData; the shell's own
    /// small files): checked against `identity`.
    pub folder: PathBuf,
    /// The pairing's name, for the helper's hold and the client's basename and identity checks.
    pub pairing: PathBuf,
    /// The window's folder as held (device, inode).
    pub identity: (u64, u64),
    /// The pairing's `name` as the file held says it, unchecked: core.rs `computer_name` takes it by
    /// the one rule for names.
    pub said_name: Option<String>,
    window: File,
    computers: File,
    pairings: File,
    pairing_file: File,
    lock: File,
    data_path: PathBuf,
    data: File,
    connect: File,
}

impl Window {
    /// Lets go of its use lock (the conductor's rule for «Dimentica» of a Computer the single window
    /// opened: its helper and client close first, then its window held lets go, then «Dimentica»
    /// removes). What the window opened stays open, never used again: its folder may go.
    pub fn let_go(&self) {
        let _ = self.lock.unlock();
    }

    /// The window's folder, held.
    pub fn dir(&self) -> &File {
        &self.window
    }
    /// The pairing's full path still leads to the file held.
    pub fn pairing_unchanged(&self) -> bool {
        self.verified_pairing().is_ok()
    }

    /// The checked pairing with a fresh read offset, to pass to the Connect client.
    pub fn verified_pairing(&self) -> std::io::Result<File> {
        self.verify_path(&[
            ("connect", DIRECTORY, &self.connect),
            ("computers", DIRECTORY, &self.pairings),
            (&format!("{}.json", self.key), PAIRING, &self.pairing_file),
        ])
    }

    /// The profile of this Computer's helper inside this Mac's single window (P1a, R2 of the door's
    /// reading): a folder of its own, `<window folder>/in-window`, never the window folder itself,
    /// which is the mirror window's («Apri») Electron userData. Two Electrons on one userData: the
    /// second one quits on Electron's single-instance lock, and the shell restarts it in a loop.
    /// Made here, under the window's hold, by descriptor, as the window folder is; its path still
    /// checked to lead to it, and its identity (device, inode) for the helper to check again
    /// (apps/desktop/main.ts `holdThisComputer`). Inside the window folder, «Dimentica» takes it
    /// with the rest.
    pub fn in_window_profile(&self) -> Result<(PathBuf, (u64, u64)), String> {
        let path = self.folder.join(IN_WINDOW_PROFILE);
        if !self.folder_unchanged() {
            return Err(format!("{} changed since this window opened it", self.folder.display()));
        }
        let profile = folder_at(&self.window, IN_WINDOW_PROFILE, &path, &self.key).map_err(|refusal| refusal.why)?;
        self.verify_path(&[("computers", DIRECTORY, &self.computers), (&self.key, DIRECTORY, &self.window), (IN_WINDOW_PROFILE, DIRECTORY, &profile)])
            .map_err(|error| format!("{} is not the folder made for it ({error})", path.display()))?;
        let meta = profile.metadata().map_err(|error| format!("{} cannot be looked at ({error})", path.display()))?;
        Ok((path, (meta.dev(), meta.ino())))
    }

    /// The window folder's full path still leads to the folder held.
    pub fn folder_unchanged(&self) -> bool {
        self.verify_path(&[("computers", DIRECTORY, &self.computers), (&self.key, DIRECTORY, &self.window)]).is_ok()
    }

    /// Walk from the current data folder pathname, comparing each freshly opened component with
    /// what the door holds. Starting from the old descriptor would miss a renamed ancestor.
    fn verify_path(&self, components: &[(&str, libc::c_int, &File)]) -> std::io::Result<File> {
        let mut current = open_data(&self.data_path)?;
        same_file(&current, &self.data)?;
        for &(name, flags, held) in components {
            current = openat(&current, name, flags, 0)?;
            same_file(&current, held)?;
        }
        Ok(current)
    }
}

const DIRECTORY: libc::c_int = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
/// The name of the single window's helper profile inside a Computer's window folder
/// (`Window::in_window_profile`; packages/connect/src/computer-locks.ts `IN_WINDOW_PROFILE`).
pub const IN_WINDOW_PROFILE: &str = "in-window";
const PAIRING: libc::c_int = libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;

fn open_data(path: &Path) -> std::io::Result<File> {
    std::fs::OpenOptions::new().read(true).custom_flags(DIRECTORY).open(path)
}

fn same_file(opened: &File, held: &File) -> std::io::Result<()> {
    let (opened, held) = (opened.metadata()?, held.metadata()?);
    if (opened.dev(), opened.ino()) == (held.dev(), held.ino()) {
        Ok(())
    } else {
        Err(std::io::Error::other("the path no longer names the file held"))
    }
}

/// `name` in the folder held as `at`, opened by descriptor.
pub(crate) fn openat(at: &File, name: &str, flags: libc::c_int, mode: u32) -> std::io::Result<File> {
    let name = CString::new(name)?;
    let fd = unsafe { libc::openat(at.as_raw_fd(), name.as_ptr(), flags, mode as libc::c_uint) };
    if fd < 0 { Err(std::io::Error::last_os_error()) } else { Ok(unsafe { File::from_raw_fd(fd) }) }
}
/// `from` renamed to `to`, both in the folder held as `at`.
pub(crate) fn renameat(at: &File, from: &str, to: &str) -> std::io::Result<()> {
    let (from, to) = (CString::new(from)?, CString::new(to)?);
    let fd = at.as_raw_fd();
    if unsafe { libc::renameat(fd, from.as_ptr(), fd, to.as_ptr()) } == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}
fn mkdirat(at: &File, name: &str) -> std::io::Result<()> {
    let name = CString::new(name)?;
    if unsafe { libc::mkdirat(at.as_raw_fd(), name.as_ptr(), 0o700) } == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}
/// What `name` in `at` is, as named (device, inode), or none.
pub(crate) fn stat_at(at: &File, name: &str) -> std::io::Result<Option<(u64, u64)>> {
    let name = CString::new(name)?;
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstatat(at.as_raw_fd(), name.as_ptr(), &mut stat, libc::AT_SYMLINK_NOFOLLOW) } == 0 {
        Ok(Some((stat.st_dev as u64, stat.st_ino)))
    } else {
        let error = std::io::Error::last_os_error();
        if error.kind() == ErrorKind::NotFound { Ok(None) } else { Err(error) }
    }
}
pub(crate) const NOT_OURS: &str = "is not a folder of this data folder's own (a link, or not a folder)";
fn named(error: &std::io::Error, path: &Path, key: &str) -> String {
    match error.raw_os_error() {
        Some(libc::ELOOP) | Some(libc::ENOTDIR) => format!("{} {NOT_OURS}", path.display()),
        Some(libc::ENOENT) => format!("this Mac is not paired with {key} (no {})", path.display()),
        _ => format!("{} cannot be opened ({error})", path.display()),
    }
}
/// `name` in `at`, a folder as named, made 0700 if missing (under the hold only).
fn folder_at(at: &File, name: &str, path: &Path, key: &str) -> Result<File, Refusal> {
    match openat(at, name, DIRECTORY, 0) {
        Ok(folder) => Ok(folder),
        Err(error) if error.raw_os_error() == Some(libc::ENOENT) => {
            match mkdirat(at, name) {
                Ok(()) => {}
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                Err(error) => return Err(door(format!("{} cannot be made ({error})", path.display()))),
            }
            openat(at, name, DIRECTORY, 0).map_err(|error| door(named(&error, path, key)))
        }
        Err(error) => Err(door(named(&error, path, key))),
    }
}

// Rule 6 (docs/connect.md, «I lock di un Computer»; GPT-6.2 Astra's fourth reading, F7): a lock is
// taken only on a file that is ours, by the same rule here and in Node
// (packages/connect/src/computer-locks.ts):
//   1. each folder from `<connect>` (the folder that holds `computers/` and `.locks/`) down to the
//      lock's folder (`.locks`, then `computers` or `profiles`) is made 0700 if missing, then looked
//      at without following a link: a real directory, owned by this user (effective uid), not
//      writable by group or others (here: reached by descriptor, `O_DIRECTORY|O_NOFOLLOW`, and fstat);
//   2. the lock file is opened with O_NOFOLLOW (a link refused), made 0600 if missing (O_EXCL: then
//      it is set to exactly 0600 on its descriptor, whatever the umask);
//   3. then fstat on the OPEN descriptor: a regular file, owned by this user, mode exactly 0600, one
//      link.
// Anything else refuses, and the descriptor is dropped before the lock means anything. A wrong mode
// is refused, never repaired: Connect makes these files 0600 and never changes them.

/// A folder held, checked by rule 6 (step 1).
fn private(folder: &File, path: &Path) -> Result<(), Refusal> {
    let meta = folder.metadata().map_err(|error| held(format!("{} cannot be looked at ({error})", path.display())))?;
    let why = if !meta.file_type().is_dir() {
        "not a directory"
    } else if meta.uid() != unsafe { libc::geteuid() } {
        "another user's"
    } else if meta.mode() & 0o022 != 0 {
        "writable by group or others"
    } else {
        return Ok(());
    };
    Err(held(format!("{} is not a private folder of Connect's ({why}): no lock is taken there", path.display())))
}
/// `name` in `at`, a private folder of Connect's (rule 6, step 1), made 0700 if missing.
fn private_at(at: &File, name: &str, path: &Path) -> Result<File, Refusal> {
    let refused = |error: std::io::Error| held(format!("{} is not a private folder of Connect's (a link, or not a directory): no lock is taken there ({error})", path.display()));
    let folder = match openat(at, name, DIRECTORY, 0) {
        Ok(folder) => folder,
        Err(error) if error.raw_os_error() == Some(libc::ENOENT) => {
            match mkdirat(at, name) {
                Ok(()) => {}
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                Err(error) => return Err(held(format!("{} cannot be made ({error})", path.display()))),
            }
            openat(at, name, DIRECTORY, 0).map_err(refused)?
        }
        Err(error) => return Err(refused(error)),
    };
    private(&folder, path)?;
    Ok(folder)
}
/// The lock file `name` in `at` (steps 2 and 3); not locked yet.
fn lock_at(at: &File, name: &str, path: &Path) -> Result<File, Refusal> {
    let flags = libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
    let (file, made) = match openat(at, name, libc::O_RDWR | libc::O_CREAT | libc::O_EXCL | flags, 0o600) {
        Ok(file) => (file, true),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => (
            openat(at, name, libc::O_RDONLY | flags, 0).map_err(|error| held(format!("the lock {} cannot be opened ({error})", path.display())))?,
            false,
        ),
        Err(error) => return Err(held(format!("the lock {} cannot be opened ({error})", path.display()))),
    };
    if made {
        file.set_permissions(std::fs::Permissions::from_mode(0o600)).map_err(|error| held(format!("the lock {} cannot be made 0600 ({error})", path.display())))?;
    }
    let meta = file.metadata().map_err(|error| held(format!("the lock {} cannot be looked at ({error})", path.display())))?;
    if !meta.file_type().is_file() || meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o7777 != 0o600 || meta.nlink() != 1 {
        return Err(held(format!(
            "the lock {} is not Connect's (a regular file, this user's, mode 0600, one link): with no window open on that Computer, remove it and Cadrega makes it again",
            path.display()
        )));
    }
    Ok(file)
}

/// JSON written by JS can carry a lone UTF-16 surrogate. Read the fields separately so a
/// non-string or undecodable display name cannot discard the pin.
fn pairing_fields(bytes: &[u8]) -> (Option<String>, Option<String>) {
    let text = match std::str::from_utf8(bytes) {
        Ok(text) => Cow::Borrowed(text),
        Err(_) => {
            let mut text = String::with_capacity(bytes.len());
            for chunk in bytes.utf8_chunks() {
                text.push_str(chunk.valid());
                if !chunk.invalid().is_empty() {
                    text.push(' ');
                }
            }
            Cow::Owned(text)
        }
    };
    let Ok(fields) = serde_json::from_str::<HashMap<String, &RawValue>>(&text) else { return (None, None) };
    let pin = fields.get("pin").and_then(|raw| serde_json::from_str(raw.get()).ok());
    let name = fields.get("name").and_then(|raw| pairing_name(raw.get()));
    (pin, name)
}

fn pairing_name(raw: &str) -> Option<String> {
    if !raw.starts_with('"') {
        return None;
    }
    if let Ok(name) = serde_json::from_str(raw) {
        return Some(name);
    }
    // RawValue has already checked the JSON syntax. Keep every escape except unpaired surrogates.
    let unicode = |text: &str| u16::from_str_radix(text.strip_prefix(r"\u")?.get(..4)?, 16).ok();
    let mut cleaned = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(at) = rest.find('\\') {
        cleaned.push_str(&rest[..at]);
        rest = &rest[at..];
        let length = match unicode(rest) {
            Some(0xd800..=0xdbff) if matches!(unicode(&rest[6..]), Some(0xdc00..=0xdfff)) => 12,
            Some(0xd800..=0xdfff) => {
                cleaned.push(' ');
                rest = &rest[6..];
                continue;
            }
            Some(_) => 6,
            None => 2,
        };
        cleaned.push_str(&rest[..length]);
        rest = &rest[length..];
    }
    cleaned.push_str(rest);
    serde_json::from_str(&cleaned).ok()
}

/// The window on the Computer of `key`, from the data folder `own` (see the module's comment).
pub fn open_window(own: &Path, key: &str) -> Result<Window, Refusal> {
    open_window_between(own, key, &|| {})
}

/// The same, `between` run after the pairing is opened and before the lock is taken (a test's hook:
/// what a file replaced in that moment does).
fn open_window_between(own: &Path, key: &str, between: &dyn Fn()) -> Result<Window, Refusal> {
    if !is_key(key) {
        return Err(door(format!("--computer needs a Computer's key (43 letters, digits, - or _), not «{}»", key.chars().take(60).collect::<String>())));
    }
    let data = open_data(own).map_err(|error| door(named(&error, own, key)))?;
    let connect_path = own.join("connect");
    let connect = openat(&data, "connect", DIRECTORY, 0).map_err(|error| door(named(&error, &connect_path, key)))?;
    let pairings_path = connect_path.join("computers");
    let pairings = openat(&connect, "computers", DIRECTORY, 0).map_err(|error| door(named(&error, &pairings_path, key)))?;
    let name = format!("{key}.json");
    let pairing = pairings_path.join(&name);
    let mut pairing_file = openat(&pairings, &name, PAIRING, 0).map_err(|error| {
        door(match error.raw_os_error() {
            Some(libc::ELOOP) => format!("{} is not a pairing file (a link, or not a file)", pairing.display()),
            Some(libc::ENOENT) => format!("this Mac is not paired with {key} (no {})", pairing.display()),
            _ => format!("{} cannot be read ({error})", pairing.display()),
        })
    })?;
    let meta = pairing_file.metadata().map_err(|error| door(format!("{} cannot be read ({error})", pairing.display())))?;
    if !meta.file_type().is_file() {
        return Err(door(format!("{} is not a pairing file (a link, or not a file)", pairing.display())));
    }
    let pairing_identity = (meta.dev(), meta.ino());
    between();
    // The use lock, by descriptor from `connect` (rule 6), taken shared.
    private(&connect, &connect_path)?;
    let locks = private_at(&connect, ".locks", &connect_path.join(".locks"))?;
    let profiles = private_at(&locks, "profiles", &connect_path.join(".locks/profiles"))?;
    let lock = lock_at(&profiles, &format!("{key}.lock"), &connect_path.join(".locks/profiles").join(format!("{key}.lock")))?;
    match lock.try_lock_shared() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => return Err(held("this Computer is being forgotten here («Dimentica»)".into())),
        Err(TryLockError::Error(error)) => return Err(held(format!("the lock of this Computer's folder cannot be taken ({error})"))),
    }
    // Under the hold: «Dimentica» cannot begin, so what is read now stays true while it is held.
    match openat(&pairings, ".staging", DIRECTORY, 0) {
        Ok(staging) => match stat_at(&staging, &format!("forget-{key}.json")) {
            Ok(None) => {}
            Ok(Some(_)) => return Err(held("a «Dimentica» of this Computer is open here: it ends at the next start of Cadrega".into())),
            Err(error) => return Err(held(format!("whether this Computer is being forgotten cannot be read ({error})"))),
        },
        Err(error) if error.raw_os_error() == Some(libc::ENOENT) => {}
        Err(error) => return Err(held(format!("whether this Computer is being forgotten cannot be read ({error})"))),
    }
    // The pairing's name still names the file opened before the lock: never one put in its place.
    if stat_at(&pairings, &name).ok().flatten() != Some(pairing_identity) {
        return Err(door(format!("{} changed while it was opened (replaced, or a link): this window does not trust it", pairing.display())));
    }
    let mut bytes = Vec::new();
    pairing_file
        .rewind()
        .and_then(|()| pairing_file.read_to_end(&mut bytes))
        .map_err(|error| door(format!("{} cannot be read ({error})", pairing.display())))?;
    let (pin, said_name) = pairing_fields(&bytes);
    if pin.as_deref() != Some(key) {
        return Err(door(format!("this Computer's pairing ({}) is not the one of {key}", pairing.display())));
    }
    // The window's folder, made under the hold, one level at a time, by descriptor.
    let folder = own.join("computers").join(key);
    let computers = folder_at(&data, "computers", &own.join("computers"), key)?;
    let window = folder_at(&computers, key, &folder, key)?;
    let meta = window.metadata().map_err(|error| door(format!("{} cannot be looked at ({error})", folder.display())))?;
    Ok(Window {
        key: key.to_owned(),
        folder,
        pairing,
        identity: (meta.dev(), meta.ino()),
        said_name,
        window,
        computers,
        pairings,
        pairing_file,
        lock,
        data_path: own.to_owned(),
        data,
        connect,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::OpenOptions;

    const KEY: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
    const OTHER: &str = "ERERERERERERERERERERERERERERERERERERERERERE";

    /// A data folder of its own: its pairing `connect/computers/<KEY>.json`; `computers/<KEY>` not made.
    fn data(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("cadrega-hold-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("connect").join("computers")).unwrap();
        // Connect makes its folder 0700 (whatever the umask a test runs under).
        std::fs::set_permissions(root.join("connect"), std::fs::Permissions::from_mode(0o700)).unwrap();
        let pairing = root.join("connect").join("computers").join(format!("{KEY}.json"));
        std::fs::write(&pairing, format!("{{\"name\":\"Studio\",\"pin\":\"{KEY}\"}}")).unwrap();
        (root.clone(), root.join("computers").join(KEY), pairing)
    }
    fn why(root: &Path, key: &str) -> String {
        open_window(root, key).err().map(|refusal| refusal.why).unwrap_or_default()
    }
    /// The lock as «Dimentica» takes it: exclusive, never waiting (a second open stands for another process: flock is per open file).
    fn exclusive(root: &Path) -> Result<File, TryLockError> {
        let file = OpenOptions::new().read(true).open(root.join("connect/.locks/profiles").join(format!("{KEY}.lock"))).unwrap();
        file.try_lock()?;
        Ok(file)
    }
    /// The same, once every holder has gone. A child another test forks holds a copy of a lock's
    /// descriptor until it starts its program (close-on-exec): a moment, waited for (instance.rs).
    fn free(root: &Path) -> Option<File> {
        (0..40).find_map(|_| {
            exclusive(root).ok().or_else(|| {
                std::thread::sleep(std::time::Duration::from_millis(25));
                None
            })
        })
    }

    /// The door's reading of the merge with the line: a window the single window held for a Computer
    /// (computer_helpers.rs `window_in`, kept for the app's life) held its use lock, and «Dimentica»
    /// (packages/connect/src/forget.ts, the lock exclusive, never waiting) was refused until the app
    /// restarted. Held, the lock is refused to «Dimentica»; let go (`let_go`, after its helper and
    /// client close: `Shell::computer_release`), «Dimentica» takes it and the folder can go, with the
    /// window still alive.
    #[test]
    fn a_window_held_for_a_computer_lets_dimentica_through_once_it_lets_go() {
        let (root, folder, _) = data("let-go");
        let window: &'static Window = Box::leak(Box::new(open_window(&root, KEY).unwrap()));
        assert!(matches!(exclusive(&root), Err(TryLockError::WouldBlock)), "held: «Dimentica» refused");
        window.let_go();
        let taken = exclusive(&root).expect("let go: «Dimentica» takes the lock");
        std::fs::remove_dir_all(&folder).unwrap();
        assert!(!folder.exists());
        drop(taken);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn legacy_names_do_not_discard_a_valid_pin() {
        let (root, _, pairing) = data("legacy-name");
        for (name, expected) in [
            (r#""\ud800abc""#, Some(" abc")),
            (r#""left\udc00right\ud83d\ude00\\ud800""#, Some("left right😀\\ud800")),
            ("42", None),
        ] {
            std::fs::write(&pairing, format!(r#"{{"pin":"{KEY}","name":{name}}}"#)).unwrap();
            let window = open_window(&root, KEY).unwrap();
            assert_eq!(window.said_name.as_deref(), expected);
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn ninth_missing_pairings_path_invalidates_the_check() {
        let (root, _, _) = data("pairings-moved");
        let window = open_window(&root, KEY).unwrap();
        std::fs::rename(root.join("connect/computers"), root.join("archive")).unwrap();
        assert!(!window.pairing.exists());
        assert!(!window.pairing_unchanged());
        assert!(window.folder_unchanged());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn ninth_missing_profile_path_invalidates_the_check() {
        let (root, _, _) = data("profile-moved");
        let window = open_window(&root, KEY).unwrap();
        std::fs::rename(root.join("computers"), root.join("archive")).unwrap();
        assert!(!window.folder.exists());
        assert!(!window.folder_unchanged());
        assert!(window.pairing_unchanged());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn the_verified_pairing_keeps_the_original_bytes_after_a_rename() {
        let (root, _, pairing) = data("pairing-fd");
        let window = open_window(&root, KEY).unwrap();
        let expected = std::fs::read_to_string(&pairing).unwrap();
        let mut client = window.verified_pairing().unwrap();
        std::fs::rename(&pairing, pairing.with_extension("old")).unwrap();
        std::fs::write(&pairing, "replacement").unwrap();
        let mut read = String::new();
        client.read_to_string(&mut read).unwrap();
        assert_eq!(read, expected);
        assert!(!window.pairing_unchanged());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_replaced_data_folder_invalidates_both_paths() {
        let (root, _, _) = data("data-moved");
        let window = open_window(&root, KEY).unwrap();
        let moved = root.with_extension("moved");
        std::fs::rename(&root, &moved).unwrap();
        std::fs::create_dir(&root).unwrap();
        for folder in ["connect", "computers"] {
            std::fs::rename(moved.join(folder), root.join(folder)).unwrap();
        }
        assert!(window.pairing.exists() && window.folder.exists());
        assert!(!window.pairing_unchanged() && !window.folder_unchanged());
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_dir_all(moved);
    }

    #[test]
    fn a_window_holds_its_computers_folder_shared_and_forget_cannot_take_it() {
        let (root, profile, _) = data("held");
        let first = open_window(&root, KEY).expect("a paired Computer with nothing open is held");
        // Its helper holds it too: two shared holders.
        let second = open_window(&root, KEY).expect("a second shared holder");
        assert!(matches!(exclusive(&root), Err(TryLockError::WouldBlock)), "«Dimentica» finds it held");
        drop(first);
        assert!(matches!(exclusive(&root), Err(TryLockError::WouldBlock)), "held while one holder remains (the helper outliving its shell)");
        // What it gave: the folder made under the hold, as named, 0700, and its identity.
        let meta = std::fs::symlink_metadata(&profile).unwrap();
        assert_eq!(meta.mode() & 0o777, 0o700);
        assert_eq!(second.identity, (meta.dev(), meta.ino()));
        assert!(second.folder_unchanged() && second.pairing_unchanged());
        drop(second);
        assert!(free(&root).is_some(), "free once both have gone");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn the_single_windows_helper_has_a_profile_of_its_own_never_the_mirror_windows() {
        let (root, folder, _) = data("in-window");
        let window = open_window(&root, KEY).unwrap();
        let (profile, identity) = window.in_window_profile().unwrap();
        assert_eq!(profile, folder.join(IN_WINDOW_PROFILE));
        assert_ne!(profile, window.folder, "never the mirror window's userData");
        let meta = std::fs::metadata(&profile).unwrap();
        assert!(meta.is_dir());
        assert_eq!(identity, (meta.dev(), meta.ino()));
        // Asked again: the same folder.
        assert_eq!(window.in_window_profile().unwrap(), (profile.clone(), identity));
        // A link put in its place is not followed.
        std::fs::remove_dir(&profile).unwrap();
        std::os::unix::fs::symlink(std::env::temp_dir(), &profile).unwrap();
        assert!(window.in_window_profile().is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_window_does_not_open_on_a_pairing_gone_or_not_its_keys() {
        let (root, profile, pairing) = data("gone");
        std::fs::remove_file(&pairing).unwrap();
        assert!(why(&root, KEY).contains("this Mac is not paired with"));
        std::fs::write(&pairing, format!("{{\"name\":\"Studio\",\"pin\":\"{OTHER}\"}}")).unwrap();
        assert!(why(&root, KEY).contains("is not the one of"));
        std::fs::write(&pairing, "{").unwrap();
        assert!(open_window(&root, KEY).is_err());
        // Refused, it holds nothing, and made nothing.
        assert!(free(&root).is_some());
        assert!(!profile.exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_window_does_not_open_while_a_forget_of_its_computer_is_open() {
        let (root, _, _) = data("mark");
        let staging = root.join("connect/computers/.staging");
        std::fs::create_dir_all(&staging).unwrap();
        std::fs::write(staging.join(format!("forget-{KEY}.json")), "{}").unwrap();
        let refusal = open_window(&root, KEY).err().unwrap();
        assert!(refusal.why.contains("«Dimentica»") && refusal.code == 3);
        assert!(free(&root).is_some(), "refused, it holds nothing");
        // Another Computer's mark is not this one's.
        std::fs::remove_file(staging.join(format!("forget-{KEY}.json"))).unwrap();
        std::fs::write(staging.join(format!("forget-{OTHER}.json")), "{}").unwrap();
        assert!(open_window(&root, KEY).is_ok());
        let _ = std::fs::remove_dir_all(root);
    }

    /// And her `eighth_forget_holders_profile_is_left_untouched_on_open_refusal`: refused under
    /// «Dimentica»'s lock, nothing is made or written in the profile (main.rs only says why on stderr).
    #[test]
    fn a_window_does_not_open_while_forget_holds_the_lock() {
        let (root, profile, _) = data("forgetting");
        drop(open_window(&root, KEY).unwrap());
        std::fs::remove_dir(&profile).unwrap();
        let forgetting = free(&root).expect("«Dimentica» takes it once the window has gone");
        let refusal = open_window(&root, KEY).err().unwrap();
        assert!(refusal.why.contains("being forgotten") && refusal.code == 3);
        assert!(!profile.exists(), "refused under «Dimentica»'s lock: nothing made in the profile");
        drop(forgetting);
        let again = (0..40).any(|_| {
            open_window(&root, KEY).is_ok() || {
                std::thread::sleep(std::time::Duration::from_millis(25));
                false
            }
        });
        assert!(again, "the window opens once «Dimentica» has let go (and the pairing is still there)");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_lock_that_cannot_be_taken_is_a_refusal() {
        let (root, _, _) = data("unopenable");
        // The lock's place taken by a folder: not a lock of Connect's, and that is never «free».
        std::fs::create_dir_all(root.join("connect/.locks/profiles").join(format!("{KEY}.lock"))).unwrap();
        assert!(why(&root, KEY).contains("is not Connect's"));
        assert!(why(&root, "unpaired").contains("needs a Computer's key"));
        let _ = std::fs::remove_dir_all(root);
    }

    // Rule 6, the cases of GPT-6.2 Astra's fourth reading (review-tests/fourth-locks.review.test.ts,
    // F7 and its control), here for the shell's hold.

    fn lock_of(root: &Path) -> PathBuf {
        root.join("connect/.locks/profiles").join(format!("{KEY}.lock"))
    }

    #[test]
    fn the_lock_and_its_folders_are_made_private() {
        let (root, _, _) = data("private");
        let held = open_window(&root, KEY).unwrap();
        let mode = |path: &Path| std::fs::symlink_metadata(path).unwrap().mode() & 0o7777;
        assert_eq!(mode(&lock_of(&root)), 0o600);
        assert_eq!(mode(&root.join("connect/.locks")), 0o700);
        assert_eq!(mode(&root.join("connect/.locks/profiles")), 0o700);
        drop(held);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn an_existing_lock_open_to_others_is_refused_not_repaired() {
        let (root, _, _) = data("open-to-others");
        drop(open_window(&root, KEY).unwrap());
        std::fs::set_permissions(lock_of(&root), std::fs::Permissions::from_mode(0o666)).unwrap();
        assert!(why(&root, KEY).contains("is not Connect's"));
        assert_eq!(std::fs::symlink_metadata(lock_of(&root)).unwrap().mode() & 0o7777, 0o666, "refused, never repaired");
        std::fs::set_permissions(lock_of(&root), std::fs::Permissions::from_mode(0o400)).unwrap();
        assert!(open_window(&root, KEY).is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_link_in_place_of_the_lock_folder_or_the_lock_is_refused() {
        let (root, _, _) = data("links");
        // A link in place of `profiles`, to an ordinary folder: refused, and nothing made there.
        let ordinary = root.join("empty-fixture");
        std::fs::create_dir_all(&ordinary).unwrap();
        std::fs::create_dir_all(root.join("connect/.locks")).unwrap();
        std::os::unix::fs::symlink(&ordinary, root.join("connect/.locks/profiles")).unwrap();
        assert!(why(&root, KEY).contains("not a private folder"));
        assert_eq!(std::fs::read_dir(&ordinary).unwrap().count(), 0);
        // A link in place of the lock itself (the control): refused, its target untouched.
        std::fs::remove_file(root.join("connect/.locks/profiles")).unwrap();
        std::fs::create_dir_all(root.join("connect/.locks/profiles")).unwrap();
        let target = root.join("fixture");
        std::fs::write(&target, "fixture").unwrap();
        std::os::unix::fs::symlink(&target, lock_of(&root)).unwrap();
        assert!(open_window(&root, KEY).is_err());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "fixture");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_folder_writable_by_others_or_a_lock_with_two_links_is_refused() {
        let (root, _, _) = data("shared-folder");
        drop(open_window(&root, KEY).unwrap());
        std::fs::set_permissions(root.join("connect/.locks"), std::fs::Permissions::from_mode(0o777)).unwrap();
        assert!(why(&root, KEY).contains("not a private folder"));
        std::fs::set_permissions(root.join("connect/.locks"), std::fs::Permissions::from_mode(0o700)).unwrap();
        std::fs::set_permissions(root.join("connect"), std::fs::Permissions::from_mode(0o775)).unwrap();
        assert!(why(&root, KEY).contains("not a private folder"));
        std::fs::set_permissions(root.join("connect"), std::fs::Permissions::from_mode(0o700)).unwrap();
        std::fs::hard_link(lock_of(&root), root.join("second-name")).unwrap();
        assert!(why(&root, KEY).contains("is not Connect's"));
        std::fs::remove_file(root.join("second-name")).unwrap();
        assert!(open_window(&root, KEY).is_ok());
        let _ = std::fs::remove_dir_all(root);
    }

    // GPT-6.2 Astra's eighth reading (review-tests/eighth-door.rs), adapted to the one function: her
    // `door` then `hold` are now `open_window`, which does both from the same descriptors.

    /// Her `eighth_profile_with_link_is_rejected_before_claim`, and the same at every level.
    #[test]
    fn a_link_at_any_level_is_refused_and_nothing_is_made_through_it() {
        for (name, place) in [
            ("window-link", format!("computers/{KEY}")),
            ("computers-link", "computers".to_owned()),
            ("pairings-link", "connect/computers".to_owned()),
            ("connect-link", "connect".to_owned()),
        ] {
            let (root, _, _) = data(name);
            let elsewhere = root.join("fixture-directory");
            let link = root.join(&place);
            if link.exists() {
                std::fs::rename(&link, &elsewhere).unwrap();
            } else {
                std::fs::create_dir_all(&elsewhere).unwrap();
                std::fs::create_dir_all(link.parent().unwrap()).unwrap();
            }
            let before = walk(&elsewhere);
            std::os::unix::fs::symlink(&elsewhere, &link).unwrap();
            let refusal = open_window(&root, KEY).err().unwrap_or_else(|| panic!("{name}: a link passed"));
            assert!(refusal.why.contains(NOT_OURS) && refusal.code == 2, "{name}: {}", refusal.why);
            assert_eq!(walk(&elsewhere), before, "{name}: nothing made through the link");
            let _ = std::fs::remove_dir_all(root);
        }
        // The data folder itself a link, and a file in place of the window's folder.
        let (root, profile, _) = data("data-link");
        let linked = root.with_extension("link");
        let _ = std::fs::remove_file(&linked);
        std::os::unix::fs::symlink(&root, &linked).unwrap();
        assert!(why(&linked, KEY).contains(NOT_OURS));
        std::fs::remove_file(&linked).unwrap();
        std::fs::create_dir_all(root.join("computers")).unwrap();
        std::fs::write(&profile, "").unwrap();
        assert!(why(&root, KEY).contains(NOT_OURS));
        let _ = std::fs::remove_dir_all(root);
    }
    fn walk(folder: &Path) -> Vec<PathBuf> {
        let mut found: Vec<PathBuf> = std::fs::read_dir(folder).map(|entries| entries.flatten().map(|entry| entry.path()).collect()).unwrap_or_default();
        found.sort();
        found
    }

    /// Her `eighth_pairing_is_still_a_real_file_when_it_is_reread_under_the_hold`: the pairing replaced
    /// by a link (to the same bytes) between its open and the lock.
    #[test]
    fn a_pairing_replaced_between_its_open_and_the_lock_is_refused() {
        let (root, profile, pairing) = data("replaced");
        let moved = root.join("old.json");
        let swap = || {
            std::fs::rename(&pairing, &moved).unwrap();
            std::os::unix::fs::symlink(&moved, &pairing).unwrap();
        };
        let refusal = open_window_between(&root, KEY, &swap).err().unwrap();
        assert!(refusal.why.contains("changed while it was opened"), "{}", refusal.why);
        assert!(!profile.exists(), "nothing made");
        // A link from the start: refused at its open.
        assert!(why(&root, KEY).contains("is not a pairing file"));
        let _ = std::fs::remove_dir_all(root);
    }

    /// Her `eighth_case_variant_never_identifies_a_different_pinned_key` (a disk that ignores case
    /// finds `<KEY>.json` for the lowercase key: its pin says otherwise), and nothing is made.
    #[test]
    fn a_key_in_another_case_never_opens_the_window_of_the_key_pinned() {
        let (root, profile, _) = data("case");
        assert!(open_window(&root, &KEY.to_ascii_lowercase()).is_err());
        assert!(!profile.exists() && !root.join("computers").join(KEY.to_ascii_lowercase()).exists());
        let _ = std::fs::remove_dir_all(root);
    }
}
