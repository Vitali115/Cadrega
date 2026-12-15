//! A Cadrega Collaudo while it runs (docs/collaudo.md; where it runs from and with which folders:
//! installation.rs `collaudo`).
//!
//! Started by its scripts (`--collaudo-background`) it is theirs, and in the background: nothing of
//! it shows on any screen (no window, no Dock icon, no app switcher entry; its helper in its own
//! background mode, apps/desktop/background.ts) and its scripts may read its state and ask it to
//! quit. Opened by the person, or turned to by them once (a second launch, macOS's reopen), it is
//! the person's: it shows as an app, a quit its scripts had asked is called off (app.rs
//! `person_took_over`), and that holds after a restart and an update, because it is written in its
//! data (`CLAIM`) until the scripts are told to let it go (machine.sh `release`). While it is the
//! person's, the scripts read its state and never close it, nor start it in the background.
//!
//! The scripts ask on the instance's own socket (instance.rs), through the bundle's own executable
//! (`--collaudo-control status|quit`): never a signal, never a process found in a list. A quit asked
//! so is ⌘Q without a question (app.rs `unattended_quit`): the app quits when every editor confirmed
//! its content saved; else it stays as it is, and its state says `busy`.
//!
//! Every file of the installation the Collaudo's own code opens (its instance lock, its core's
//! record, its claim) is opened by `own`, the one way: down from the installation's root by
//! descriptors, no link followed at any level, a regular file of this user's with one name only,
//! and checked again by identity right before it is written (`Own::check`). The rest of the
//! installation, which the core, the helper and the providers' commands open, is verified at every
//! start (installation.rs `collaudo::unlinked`).
use std::ffi::CString;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::time::Duration;

/// The installation, once the Collaudo has started.
static ROOT: OnceLock<PathBuf> = OnceLock::new();
/// The scripts started it, and the person has not taken it over since.
static MANAGED: AtomicBool = AtomicBool::new(false);
/// Nothing of it shows on any screen (until the person takes it over).
static BACKGROUND: AtomicBool = AtomicBool::new(false);
/// The scripts' last quit: none, asked, or refused.
static QUIT: AtomicU8 = AtomicU8::new(NONE);
const NONE: u8 = 0;
const ASKED: u8 = 1;
const REFUSED: u8 = 2;

/// The person's claim, in the data: written when they open it or take it over; it makes them its
/// owner after a restart or an update too, until machine.sh `release` moves it away.
pub const CLAIM: &str = "data/collaudo-person";

/// Read only this installation's optional 0/1 preference. Absent or malformed uses the default.
pub(crate) fn focus_preference(root: &Path) -> Option<&'static str> {
    let file = own(root, "data/focus-after-choice", Open::Read).ok()?.file;
    let mut value = Vec::new();
    file.take(3).read_to_end(&mut value).ok()?;
    match value.as_slice() {
        b"0" | b"0\n" => Some("0"),
        b"1" | b"1\n" => Some("1"),
        _ => None,
    }
}

/// Said once, at the start: by the scripts in the background, or by the person. A Collaudo the
/// person has claimed never starts in the background: the reason, and it does not start.
pub fn started(root: &Path, background: bool) -> Result<(), String> {
    let _ = ROOT.set(root.to_path_buf());
    if background {
        match own(root, CLAIM, Open::Read) {
            Ok(_) => return Err("the person has taken it over (its claim is in its data): the scripts do not start it; machine.sh release lets it go".into()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("its claim cannot be read ({error})")),
        }
        MANAGED.store(true, Ordering::SeqCst);
        BACKGROUND.store(true, Ordering::SeqCst);
    } else {
        MANAGED.store(false, Ordering::SeqCst);
        BACKGROUND.store(false, Ordering::SeqCst);
        claim(root);
    }
    Ok(())
}

/// The claim written, once (`CLAIM`): what it holds is only when.
fn claim(root: &Path) {
    let written = own(root, CLAIM, Open::CreateIfAbsent).and_then(|mut own| {
        own.check()?;
        if own.file.metadata()?.len() == 0 {
            let when = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
            writeln!(own.file, "taken over by the person at {when}")?;
        }
        Ok(())
    });
    if let Err(error) = written {
        eprintln!("collaudo: the person's claim could not be written ({error}); it is theirs while it runs");
    }
}

/// The person turned to it (a second launch, macOS's reopen, its window made active): it is theirs,
/// now and after a restart or an update. True when it was in the background until now: the caller
/// shows it as an app (app.rs `person_took_over`).
pub fn take_over() -> bool {
    let was_background = BACKGROUND.swap(false, Ordering::SeqCst);
    if MANAGED.swap(false, Ordering::SeqCst) || was_background {
        eprintln!("collaudo: taken over by the person: theirs now, and after a restart or an update; the scripts no longer close it");
        if let Some(root) = ROOT.get() {
            claim(root);
        }
    }
    was_background
}

/// Its window was left full screen: opened windowed in the background, made full screen again when
/// the person takes it over (app.rs `show`).
static FULL_SCREEN_LATER: AtomicBool = AtomicBool::new(false);

pub fn full_screen_later() {
    FULL_SCREEN_LATER.store(true, Ordering::SeqCst);
}

/// Whether the window waits to go full screen (without taking it): the frame kept meanwhile keeps
/// its full screen (window_state.rs `frame_of`).
pub fn full_screen_pending() -> bool {
    FULL_SCREEN_LATER.load(Ordering::SeqCst)
}

/// Once: whether the window should go full screen now that it shows.
pub fn take_full_screen_later() -> bool {
    FULL_SCREEN_LATER.swap(false, Ordering::SeqCst)
}

/// Whether nothing of it may show on any screen now.
pub fn background() -> bool {
    BACKGROUND.load(Ordering::SeqCst)
}

/// Whether the scripts may ask it to quit.
pub fn managed() -> bool {
    MANAGED.load(Ordering::SeqCst)
}

/// A quit from the scripts is under way.
pub fn quit_asked() {
    QUIT.store(ASKED, Ordering::SeqCst);
}

/// The scripts' quit did not happen, and why (in the log).
pub fn quit_refused(why: &str) {
    QUIT.store(REFUSED, Ordering::SeqCst);
    eprintln!("collaudo: the scripts' quit was refused: {why}; the app stays open as it is");
}

/// The answer to `status`: `manual` (the person's), `managed`, `managed quitting`, `managed busy`.
pub fn status() -> &'static str {
    if !managed() {
        return "manual";
    }
    match QUIT.load(Ordering::SeqCst) {
        ASKED => "managed quitting",
        REFUSED => "managed busy",
        _ => "managed",
    }
}

/// How `own` opens a file of the installation.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Open {
    /// To read; it must be there.
    Read,
    /// To read and write; made, empty, when it is not there.
    CreateIfAbsent,
    /// Made new: whatever had the name before is taken away first (by its name, in its folder).
    Replace,
}

/// A file of the installation as `own` opened it: its descriptor, the folder it is in (held), its
/// name there and its identity.
pub struct Own {
    pub file: File,
    folder: File,
    name: CString,
    dev: u64,
    ino: u64,
}

/// A plain name of a folder or a file: no separator, no `.` or `..`, nothing empty.
fn plain(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains('/') && !name.contains('\0')
}

/// The one way the Collaudo's own code opens a file of its installation (see the module's head):
/// `relative` under `root`, down by descriptors from `root` itself (opened without following a link),
/// each folder opened with O_NOFOLLOW and O_DIRECTORY, the file with O_NOFOLLOW; then it must be a
/// regular file of this user's with one name only.
pub fn own(root: &Path, relative: &str, how: Open) -> std::io::Result<Own> {
    let invalid = |why: &str| std::io::Error::new(std::io::ErrorKind::InvalidInput, format!("{relative}: {why}"));
    let names: Vec<&str> = relative.split('/').collect();
    if names.iter().any(|name| !plain(name)) {
        return Err(invalid("not a path of plain names"));
    }
    let (file_name, folders) = names.split_last().ok_or_else(|| invalid("empty"))?;
    let mut folder = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC).open(root)?;
    for name in folders {
        folder = crate::computer_hold::openat(&folder, name, libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC, 0)?;
    }
    let name = CString::new(*file_name).map_err(|_| invalid("a name with a NUL"))?;
    let base = libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK;
    let flags = match how {
        Open::Read => base | libc::O_RDONLY,
        Open::CreateIfAbsent => base | libc::O_RDWR | libc::O_CREAT,
        Open::Replace => {
            // SAFETY: unlinkat takes the held folder's descriptor and a NUL-ended name; it removes
            // only that entry, never following a link (a link's own entry goes, not its target).
            if unsafe { libc::unlinkat(folder.as_raw_fd(), name.as_ptr(), 0) } != 0 {
                let error = std::io::Error::last_os_error();
                if error.kind() != std::io::ErrorKind::NotFound {
                    return Err(error);
                }
            }
            base | libc::O_RDWR | libc::O_CREAT | libc::O_EXCL
        }
    };
    let file = crate::computer_hold::openat(&folder, file_name, flags, 0o600)?;
    let info = file.metadata()?;
    let own = Own { file, folder, name, dev: info.dev(), ino: info.ino() };
    own.check()?;
    Ok(own)
}

impl Own {
    /// The folder it is in, held (a second descriptor of it).
    pub fn folder(&self) -> std::io::Result<File> {
        self.folder.try_clone()
    }

    /// Right before it is written, or its content trusted: still a regular file of this user's with
    /// one name only, and still the one its name in its folder leads to.
    pub fn check(&self) -> std::io::Result<()> {
        let info = self.file.metadata()?;
        // SAFETY: geteuid only reads.
        if !info.is_file() || info.uid() != unsafe { libc::geteuid() } || info.nlink() != 1 || (info.dev(), info.ino()) != (self.dev, self.ino) {
            return Err(std::io::Error::other(format!("{:?} is not a file of the Collaudo's own, with one name", self.name)));
        }
        // SAFETY: fstatat fills `named` for the entry in the held folder, without following a link.
        let mut named: libc::stat = unsafe { std::mem::zeroed() };
        if unsafe { libc::fstatat(self.folder.as_raw_fd(), self.name.as_ptr(), &mut named, libc::AT_SYMLINK_NOFOLLOW) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        if (named.st_dev as u64, named.st_ino as u64) != (self.dev, self.ino) {
            return Err(std::io::Error::other(format!("{:?} no longer names the file that was opened", self.name)));
        }
        Ok(())
    }
}

/// Where the Collaudo's own core is, for its scripts (scripts/collaudo/demo.mjs): `data/collaudo-core`,
/// 0600, made new (`own`, `Replace`) when its core is up. Written by a Collaudo's own window only
/// (the caller, shell.rs: never a window on another Computer). A core that has gone leaves a record
/// that no longer answers; the next start replaces it.
pub fn core_file(url: &str, token: &str) {
    let Some(root) = ROOT.get() else { return };
    let written = own(root, "data/collaudo-core", Open::Replace).and_then(|mut own| {
        own.check()?;
        own.file.write_all(format!("{url}\n{token}\n").as_bytes())
    });
    if let Err(error) = written {
        eprintln!("collaudo: its core's record could not be written ({error})");
    }
}

/// The request a control line names, as the instance's socket reads it.
pub fn request(line: &str) -> Option<&'static str> {
    match line {
        "collaudo status" => Some("status"),
        "collaudo quit" => Some("quit"),
        _ => None,
    }
}

/// `--collaudo-control status|quit`: what the running Collaudo of this installation says, or
/// `stopped`. Only its own shell is asked: the socket its lock names, in this user's temporary
/// folder, answered by a process whose executable is a version of this installation's bundle.
pub fn control(data: &Path, root: &Path, words: &[String]) -> std::io::Result<String> {
    let [request] = words else { return Err(std::io::Error::other("expected status or quit")) };
    if !matches!(request.as_str(), "status" | "quit") {
        return Err(std::io::Error::other("expected status or quit"));
    }
    let _ = data;
    let mut lock = match own(root, "data/shell.lock", Open::Read) {
        Ok(lock) => lock.file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok("stopped".into()),
        Err(error) => return Err(error),
    };
    // Free: no shell holds the folder (let go at once: a shell starting meanwhile waits for it,
    // instance.rs `claim_or_follow`).
    match lock.try_lock() {
        Ok(()) => return Ok("stopped".into()),
        Err(std::fs::TryLockError::Error(error)) => return Err(error),
        Err(std::fs::TryLockError::WouldBlock) => {}
    }
    let mut address = String::new();
    lock.read_to_string(&mut address)?;
    let socket = Path::new(address.trim_end());
    let temporary = crate::installation::private::temporary().ok_or_else(|| std::io::Error::other("no temporary folder of this user"))?;
    let folder = socket.parent().unwrap_or(Path::new(""));
    let named = |path: &Path, test: &dyn Fn(&str) -> bool| path.file_name().and_then(|name| name.to_str()).is_some_and(test);
    if folder.parent() != Some(temporary.as_path())
        || !named(folder, &|name| name.starts_with(crate::installation::RUN_PREFIX))
        || !named(socket, &|name| name.starts_with("app-") && name.ends_with(".sock"))
        || std::fs::canonicalize(folder).ok().as_deref() != Some(folder)
    {
        return Err(std::io::Error::other("the lock names no socket of a Collaudo shell"));
    }
    let info = std::fs::symlink_metadata(socket)?;
    // SAFETY: geteuid only reads.
    if !info.file_type().is_socket() || info.uid() != unsafe { libc::geteuid() } {
        return Err(std::io::Error::other("the lock names no socket of this user's"));
    }
    let mut stream = UnixStream::connect(socket)?;
    let pid = crate::helper::peer_pid(&stream).ok_or_else(|| std::io::Error::other("the shell's process cannot be known"))?;
    if !is_version_shell(pid, root) {
        return Err(std::io::Error::other("the shell answering is not a version of this Collaudo"));
    }
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    writeln!(stream, "collaudo {request}")?;
    let mut answer = String::new();
    BufReader::new(stream).read_line(&mut answer)?;
    let answer = answer.trim();
    match (request.as_str(), answer) {
        ("status", "manual" | "managed" | "managed quitting" | "managed busy") | ("quit", "asked") => Ok(answer.into()),
        ("quit", "manual") => Err(std::io::Error::other("opened by the person: it is closed in the app, by them")),
        _ => Err(std::io::Error::other(format!("the shell did not take the request ({answer:?})"))),
    }
}

/// Whether process `pid` runs a version of this installation's bundle:
/// `<root>/versions/<version>/Cadrega Collaudo.app/Contents/MacOS/Cadrega Collaudo`.
fn is_version_shell(pid: u32, root: &Path) -> bool {
    let mut image = [0u8; 4096];
    // SAFETY: proc_pidpath writes at most image.len() bytes into the buffer.
    let length = unsafe { libc::proc_pidpath(pid as i32, image.as_mut_ptr().cast(), image.len() as u32) };
    if length <= 0 {
        return false;
    }
    let path = Path::new(std::ffi::OsStr::from_bytes(&image[..length as usize]));
    let app = crate::installation::collaudo::APP;
    let Ok(version) = path.strip_prefix(root.join("versions")) else { return false };
    let parts: Vec<_> = version.components().collect();
    let executable = app.trim_end_matches(".app");
    parts.len() == 5
        && parts[1].as_os_str() == app
        && parts[2].as_os_str() == "Contents"
        && parts[3].as_os_str() == "MacOS"
        && parts[4].as_os_str() == executable
}

#[cfg(test)]
mod tests {
    use super::*;

    fn installation(tag: &str) -> PathBuf {
        let root = std::fs::canonicalize(std::env::temp_dir()).unwrap().join(format!("cadrega-collaudo-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("data")).unwrap();
        root
    }

    #[test]
    fn cursor_preference_belongs_to_one_installation() {
        let root = installation("cursor");
        let file = root.join("data/focus-after-choice");
        assert_eq!(focus_preference(&root), None);
        for (value, expected) in [("0\n", Some("0")), ("1", Some("1")), ("", None), ("0\nmore", None)] {
            std::fs::write(&file, value).unwrap();
            assert_eq!(focus_preference(&root), expected);
        }
        std::fs::rename(&file, root.join("elsewhere")).unwrap();
        std::fs::write(root.join("elsewhere"), "0\n").unwrap();
        std::os::unix::fs::symlink(root.join("elsewhere"), &file).unwrap();
        assert_eq!(focus_preference(&root), None);
        std::fs::remove_dir_all(root).unwrap();
    }

    /// One test, as the state is one per process: what the socket answers and when; the person's
    /// take-over, which holds after a restart (its claim in the data).
    #[test]
    fn the_scripts_ask_on_the_socket_and_the_person_owns_what_they_took_over() {
        use futures::StreamExt;
        let root = installation("control");
        started(&root, true).unwrap();
        assert!(background() && managed());
        let Ok(crate::instance::Claim::First(held, mut asked)) = crate::instance::claim_collaudo(&root) else { panic!("the folder is taken") };
        let socket = std::fs::read_to_string(root.join("data/shell.lock")).unwrap();
        let ask = |line: &str| {
            let mut stream = UnixStream::connect(&socket).unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            writeln!(stream, "{line}").unwrap();
            let mut answer = String::new();
            let _ = BufReader::new(stream).read_line(&mut answer);
            answer.trim().to_owned()
        };
        assert_eq!(ask("collaudo status"), "managed");
        assert_eq!(ask("collaudo quit"), "asked");
        assert_eq!(futures::executor::block_on(asked.next()), Some(crate::instance::Request::Quit));
        assert_eq!(ask("collaudo status"), "managed quitting");
        quit_refused("fixture");
        assert_eq!(ask("collaudo status"), "managed busy");
        // Taken over by the person: shown as an app, never closed by the scripts again, and so after
        // a restart: its claim is in the data, and a background start is refused.
        assert!(take_over(), "it was in the background: the caller shows it");
        assert!(!background() && !managed());
        assert!(!take_over(), "once");
        assert_eq!(ask("collaudo quit"), "manual");
        assert_eq!(ask("collaudo status"), "manual");
        assert!(std::fs::read_to_string(root.join(CLAIM)).unwrap().starts_with("taken over by the person"));
        drop(held);
        assert!(started(&root, true).unwrap_err().contains("taken it over"), "a restart in the background is refused");
        // Anything else is not answered; a second launch still asks to be shown.
        let Ok(crate::instance::Claim::First(_held, mut asked)) = crate::instance::claim_collaudo(&root) else { panic!("the folder is free") };
        let socket = std::fs::read_to_string(root.join("data/shell.lock")).unwrap();
        let ask = |line: &str| {
            let mut stream = UnixStream::connect(&socket).unwrap();
            writeln!(stream, "{line}").unwrap();
        };
        ask("collaudo stop");
        ask("show");
        assert_eq!(futures::executor::block_on(asked.next()), Some(crate::instance::Request::Show));
        QUIT.store(NONE, Ordering::SeqCst);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Points 1–3 of Sol's reading: what the Collaudo writes, or reads a secret from, is a file of
    /// its own with one name, reached without a link, and still that file when it is written.
    #[test]
    fn own_opens_only_a_file_of_the_installation_with_one_name() {
        let root = installation("own");
        let outside = root.with_extension("outside");
        let _ = std::fs::remove_dir_all(&outside);
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("external"), "someone else's").unwrap();
        // A hard link to a file elsewhere: refused, and the file elsewhere left whole.
        std::fs::hard_link(outside.join("external"), root.join("data/shell.lock")).unwrap();
        assert!(own(&root, "data/shell.lock", Open::CreateIfAbsent).is_err());
        assert_eq!(std::fs::read_to_string(outside.join("external")).unwrap(), "someone else's");
        // A link at the file, or at a folder on the way: refused.
        std::fs::remove_file(root.join("data/shell.lock")).unwrap();
        std::os::unix::fs::symlink(outside.join("external"), root.join("data/shell.lock")).unwrap();
        assert!(own(&root, "data/shell.lock", Open::CreateIfAbsent).is_err());
        std::fs::create_dir_all(outside.join("connect")).unwrap();
        std::os::unix::fs::symlink(outside.join("connect"), root.join("data/connect")).unwrap();
        assert!(own(&root, "data/connect/settings.json", Open::CreateIfAbsent).is_err());
        assert!(!outside.join("connect/settings.json").exists());
        // Replace takes the link's own entry away, never what it leads to, and makes a file of its own.
        let made = own(&root, "data/shell.lock", Open::Replace).unwrap();
        assert!(made.check().is_ok());
        assert_eq!(std::fs::read_to_string(outside.join("external")).unwrap(), "someone else's");
        // Given a second name after it was opened, or replaced under its name: no longer written.
        std::fs::hard_link(root.join("data/shell.lock"), outside.join("second")).unwrap();
        assert!(made.check().is_err());
        std::fs::remove_file(outside.join("second")).unwrap();
        assert!(made.check().is_ok());
        std::fs::rename(root.join("data/shell.lock"), root.join("data/moved")).unwrap();
        std::fs::write(root.join("data/shell.lock"), "").unwrap();
        assert!(made.check().is_err());
        // Plain names only.
        for path in ["../x", "data/../data/x", "/data/x", "data//x", "", "data/."] {
            assert!(own(&root, path, Open::Read).is_err(), "{path}");
        }
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    /// A new opening of a Collaudo file that does not go through `own` fails this test: the Collaudo's
    /// own code (this file, the instance's claim, the admission) opens nothing for writing otherwise.
    #[test]
    fn every_opening_of_the_collaudo_goes_through_own() {
        let body = |source: &str, from: &str, to: &str| {
            let start = source.find(from).unwrap_or_else(|| panic!("{from}"));
            let end = start + source[start..].find(to).unwrap_or_else(|| panic!("{to}"));
            source[start..end].to_owned()
        };
        let raw = ["OpenOptions::new", "File::open", "File::create", "fs::write", "fs::read(", "fs::read_to_string", "openat(", "unlinkat(", "set_len(", "fs::rename", "fs::remove_file", "fs::copy"];
        let this = include_str!("collaudo.rs");
        let this = &this[..this.find("#[cfg(test)]").unwrap()];
        let without_own = this.replace(&body(this, "pub fn own(", "\nimpl Own {"), "");
        let instance = body(include_str!("instance.rs"), "pub fn claim_collaudo(", "\n}\n");
        for (name, code) in [("collaudo.rs (outside `own`)", without_own.as_str()), ("instance.rs claim_collaudo", instance.as_str())] {
            for call in raw {
                assert!(!code.contains(call), "{name} opens a file with {call}, not through collaudo::own");
            }
        }
        assert!(instance.contains("crate::collaudo::own("));
        // The admission reads its markers and walks the tree; it writes nothing.
        let admission = body(include_str!("installation.rs"), "pub mod collaudo {", "\n/// A Collaudo's layout:");
        for call in ["OpenOptions::new", "File::create", "fs::write", "set_len(", "write_all(", "fs::rename", "remove_file"] {
            assert!(!admission.contains(call), "the admission writes with {call}");
        }
    }

    /// Point 5 of Sol's reading: a Collaudo in the background shows nothing on any screen and takes
    /// nothing of the Mac, decided in one place each side: the shell (out of the Dock, no window, no
    /// activation, no question) and the helper's own mode, which the shell gives it at every start.
    #[test]
    fn nothing_of_a_background_collaudo_shows() {
        let main = include_str!("main.rs");
        assert!(main.contains("show: !background && !splash_hides,"), "its window is made, never shown");
        // Nor shown once its splash is on it (splash.rs): that show is the person's window's alone.
        assert!(main.contains("if splash_hides && !background {"), "never shown after a splash");
        assert!(main.contains("if background { shield::application().in_background() }"), "GPUI leaves it out of the Dock");
        assert!(main.contains("focus: !background &&") && main.contains("if !background && takes_focus("), "never activated");
        assert!(include_str!("helper.rs").contains("if crate::collaudo::background() {\n                command.env(\"CADREGA_HELPER_BACKGROUND\", \"1\");"), "its helper told at every start");
        assert!(include_str!("windows.rs").contains("} else if crate::collaudo::background() {"), "the helper's window.show is not taken");
        let app = include_str!("app.rs");
        let stalled = &app[app.find("fn stalled(").unwrap()..];
        assert!(stalled[..400].contains("if crate::collaudo::background() {"), "no quit sheet");
        let exit = &app[app.find("fn report_core_exit_after_quit_turn(").unwrap()..];
        assert!(exit[..1400].contains("if crate::collaudo::background() {"), "no question when its core goes");
        let over = &app[app.find("pub fn person_took_over(").unwrap()..];
        assert!(over[..2200].contains("setActivationPolicy: 0isize") && over[..2200].contains("ToHelper::Foreground"), "taken over, an app again, its helper told");
        let show = &app[app.find("pub fn show(cx: &mut App) {").unwrap()..];
        assert!(show[..400].contains("if cx.global::<State>().quitting {") && show[..400].contains("person_took_over(cx);"));
        // A word to the helper lost during its start is said again at its every ready (review A7).
        let shell = include_str!("shell.rs");
        let ready = &shell[shell.find("FromHelper::Ready { url, token } => {").unwrap()..];
        assert!(ready[..1200].contains("if crate::installation::layout().collaudo.is_some() && !crate::collaudo::background() {\n                        self.helper.send(&ToHelper::Foreground);"));
        // GPUI's switch: only the launch's Regular is skipped.
        let gpui = include_str!("../../../vendor/gpui/src/platform/mac/platform.rs");
        assert!(gpui.contains("if activation_allowed() && !LAUNCH_IN_BACKGROUND.load(Ordering::Relaxed) {"));
    }

    /// Every call of the shell that can put something native on a screen or take the front (a
    /// question, a sheet, a panel, the About panel, full screen, an activation, a handoff to another
    /// app), file by file: how many, and what keeps each from doing so in the background. `gated`: a
    /// background check stands before it (`collaudo::background()`, or `background` in main.rs).
    /// `input`: only a press or a key in the window does it, and in the background the window is
    /// never shown and the app never in front, so no press or key reaches it. `repository`: checks,
    /// benches, the gallery, the script driver: never in a bundle. `shield`: the shield's own.
    /// A new call fails here until it is listed with its reason (review A2).
    /// A file without its test items: each `#[cfg(test)]` item, a module or a single one, up to the
    /// brace that closes it (or its `;`). Not the file up to its first `#[cfg(test)]`: a test module in
    /// the middle of a file would hide everything after it.
    fn production(text: &str) -> String {
        let (mut out, mut rest) = (String::new(), text);
        while let Some(at) = rest.find("#[cfg(test)]") {
            out.push_str(&rest[..at]);
            rest = &rest[at + "#[cfg(test)]".len()..];
            rest = &rest[item_end(rest)..];
        }
        out.push_str(rest);
        out
    }

    /// Where the item at the start of `text` ends: after the brace that closes its first `{`, or after
    /// a `;` met before any; strings, raw strings, characters and comments skipped.
    fn item_end(text: &str) -> usize {
        let bytes = text.as_bytes();
        let (mut depth, mut i) = (0usize, 0usize);
        while i < bytes.len() {
            match bytes[i] {
                b'/' if bytes.get(i + 1) == Some(&b'/') => {
                    while i < bytes.len() && bytes[i] != b'\n' {
                        i += 1;
                    }
                    continue;
                }
                b'/' if bytes.get(i + 1) == Some(&b'*') => {
                    i += 2;
                    while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                        i += 1;
                    }
                    i += 2;
                    continue;
                }
                b'r' if (i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_')) && matches!(bytes.get(i + 1), Some(b'"' | b'#')) => {
                    let mut j = i + 1;
                    while bytes.get(j) == Some(&b'#') {
                        j += 1;
                    }
                    if bytes.get(j) == Some(&b'"') {
                        let close: Vec<u8> = std::iter::once(b'"').chain(std::iter::repeat_n(b'#', j - i - 1)).collect();
                        j += 1;
                        while j < bytes.len() && !bytes[j..].starts_with(&close) {
                            j += 1;
                        }
                        i = j + close.len();
                        continue;
                    }
                }
                b'"' => {
                    i += 1;
                    while i < bytes.len() && bytes[i] != b'"' {
                        i += if bytes[i] == b'\\' { 2 } else { 1 };
                    }
                }
                b'\'' => {
                    if bytes.get(i + 1) == Some(&b'\\') {
                        i += 2;
                        while i < bytes.len() && bytes[i] != b'\'' {
                            i += 1;
                        }
                    } else if let Some(c) = text[i + 1..].chars().next()
                        && bytes.get(i + 1 + c.len_utf8()) == Some(&b'\'')
                    {
                        i += 1 + c.len_utf8();
                    }
                    // Else a lifetime.
                }
                b'{' => depth += 1,
                b'}' => {
                    depth = depth.saturating_sub(1);
                    if depth == 0 {
                        return i + 1;
                    }
                }
                b';' if depth == 0 => return i + 1,
                _ => {}
            }
            i += 1;
        }
        bytes.len()
    }

    #[test]
    fn test_items_are_cut_alone() {
        let text = concat!(
            "fn a() { x.prompt(1); }\n#[cfg(test)]\nmod early {\n    fn t() { let s = \"}\"; let c = '{'; let r = r#\"}\"#; y.prompt(2); }\n}\n",
            "fn b<'a>(v: &'a str) { z.prompt(3); }\n#[cfg(test)]\nuse std::fs;\nfn c() { w.prompt(4); }\n#[cfg(test)]\nmod tests {\n    fn u() { q.prompt(5); }\n}\n",
        );
        let kept = production(text);
        assert_eq!(kept.matches(".prompt(").count(), 3, "{kept}");
        for n in ["(1)", "(3)", "(4)"] {
            assert!(kept.contains(&format!("prompt{n}")), "{n}: {kept}");
        }
    }

    #[test]
    fn every_native_thing_the_shell_can_show_is_listed() {
        const CALLS: &[&str] = &[
            ".prompt(", "prompt_for_paths(", "prompt_for_new_path(", "open_url(", "reveal_path(", "open_with_system(",
            "toggle_fullscreen()", "cx.activate(", "activate_window()", "orderFrontRegardless", "makeKeyAndOrderFront",
            "orderFrontStandardAboutPanel", "activateIgnoringOtherApps", "setActivationPolicy", "beginSheet", "runModal",
            ".open_window(",
        ];
        // (file, calls, kind): kind is gated / input / repository / shield.
        const INVENTORY: &[(&str, usize, &str)] = &[
            ("app.rs", 9, "gated: the core's question and the quit sheet; the take-over's Regular, window, full screen and activation (the person's, never while quitting) | input: ⌘⌃F, the About panel and its activation (menu)"),
            ("main.rs", 4, "gated: the pages' question (AdmissionFailed), the first activation (!background), the window, made hidden (show: !background, and for the splash) and shown once the splash's first frame is on it (!background)"),
            ("popover.rs", 1, "gated: every popover, a window of its own above every app"),
            ("shell.rs", 2, "gated: the archive's questions"),
            ("windows.rs", 2, "gated: the helper's window.show"),
            ("composer/host/events.rs", 1, "input: files chosen with the native composer's attachment button"),
            ("sidebar/mod.rs", 1, "input: a folder chosen by a press"),
            ("sidebar/cards.rs", 1, "input: a link pressed"),
            ("panel/activity.rs", 1, "input: a link pressed in the Riepilogo's card (a pull request on GitHub, an app's row)"),
            ("overlay/mod.rs", 2, "input: the native image viewer's «Apri» and «Scarica», pressed in its window (none in the background, and each checks it)"),
            ("overlay/view.rs", 1, "input: a press on a native layer brings its app in front (its window is no window in the background, and the press checks it)"),
            ("sidebar/menu.rs", 1, "input: «Mostra nel Finder»"),
            ("shell/timeline.rs", 1, "input: a piece of evidence pressed"),
            ("script.rs", 2, "repository: the script driver of checks"),
            ("kit/gallery.rs", 2, "repository: the gallery"),
            ("timeline/check.rs", 2, "repository: a check"),
            ("timeline/corpus.rs", 1, "repository: a check"),
            ("timeline/access/check.rs", 1, "repository: a check"),
            ("timeline/listcheck.rs", 2, "repository: a check"),
            ("bench.rs", 1, "repository: a bench"),
            ("timeline/worklog/view.rs", 2, "repository: the worklog's own viewer for checks"),
            ("timeline/worklog/corpus.rs", 1, "repository: a check"),
        ];
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut found = std::collections::BTreeMap::new();
        let mut pending = vec![root.clone()];
        while let Some(folder) = pending.pop() {
            for entry in std::fs::read_dir(&folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    pending.push(path);
                    continue;
                }
                if path.extension().is_none_or(|e| e != "rs") || path.ends_with("collaudo.rs") || path.ends_with("shield.rs") {
                    continue;
                }
                let text = std::fs::read_to_string(&path).unwrap();
                let code = production(&text);
                let code: String = code.lines().filter(|line| !line.trim_start().starts_with("//")).collect::<Vec<_>>().join("\n");
                let count: usize = CALLS.iter().map(|call| code.matches(call).count()).sum();
                if count > 0 {
                    found.insert(path.strip_prefix(&root).unwrap().to_string_lossy().into_owned(), (count, code));
                }
            }
        }
        let listed: std::collections::BTreeMap<String, usize> = INVENTORY.iter().map(|(file, count, _)| (file.to_string(), *count)).collect();
        let seen: std::collections::BTreeMap<String, usize> = found.iter().map(|(file, (count, _))| (file.clone(), *count)).collect();
        assert_eq!(seen, listed, "a native call of the shell is not listed, or the list is out of date");
        // The gated ones: the background check stands before each of them in its file.
        for (file, call, gate) in [
            ("main.rs", concat!("window.", "prompt(gpui::PromptLevel::Critical, cadrega_i18n::t(\"shell.launcher.cadregaCantOpenPages\")"), "Event::AdmissionFailed if collaudo::background() =>"),
            ("shell.rs", concat!("window.", "prompt(gpui::PromptLevel::Critical, cadrega_i18n::t(\"shell.launcher.cadregaStorage\")"), "if changes.storage_error && crate::collaudo::background() {"),
            ("windows.rs", "cx.activate(true);", "} else if crate::collaudo::background() {"),
            ("app.rs", concat!("window.", "prompt(gpui::PromptLevel::Critical, cadrega_i18n::t(\"shell.quit.cadregaHasToQuit\")"), "if crate::collaudo::background() {\n                return quit_unasked(cx);"),
            ("app.rs", concat!("w.", "prompt(gpui::PromptLevel::Warning, cadrega_i18n::t(\"shell.quit.cadregaDidntQuit\")"), "if crate::collaudo::background() {\n        cx.global_mut::<State>().sheet = None;"),
            ("main.rs", "cx.activate(true);", "if !background && takes_focus("),
            ("main.rs", "makeKeyAndOrderFront", "if splash_hides && !background {"),
            ("popover.rs", ".open_window(options, |window, cx| {", "if crate::collaudo::background() {\n        return None;"),
        ] {
            let code = &found[file].1;
            let at = code.find(call).unwrap_or_else(|| panic!("{file}: {call}"));
            let before = code[..at].rfind(gate).unwrap_or_else(|| panic!("{file}: no background check before {call}"));
            assert!(at - before < 2500, "{file}: the background check is far from {call}");
        }
        // The take-over shows the window only when not quitting; full screen waits for it.
        let app = &found["app.rs"].1;
        let show = &app[app.find("pub fn show(cx: &mut App) {").unwrap()..];
        assert!(show[..200].contains("if cx.global::<State>().quitting {"));
        assert!(show.contains("if crate::collaudo::take_full_screen_later() {"));
        let main = &found["main.rs"].1;
        assert!(main.contains("WindowBounds::Fullscreen(frame) if background => {"), "never full screen in the background");
        let window = &main[main.find("cx.open_window(").unwrap()..];
        assert!(window[..1400].contains("show: !background && !splash_hides,"), "the window is made hidden in the background");
    }

    #[test]
    fn no_other_computer_s_helper_starts_in_the_background() {
        // P1a's second helper and its client (computer_helpers.rs): the background check stands first.
        let source = include_str!("computer_helpers.rs");
        let wanted = &source[source.find("pub(crate) fn computer_wanted(").expect("computer_wanted")..];
        let body = &wanted[..wanted.find("\n    }\n").expect("its end")];
        let gate = body.find("if crate::collaudo::background() {\n            return;\n        }").expect("the background check");
        assert!(gate < body.find("self.computers.clients.start(pin)").expect("the start"), "checked before anything starts");
    }

    #[test]
    fn only_the_two_requests_are_read() {
        assert_eq!(request("collaudo status"), Some("status"));
        assert_eq!(request("collaudo quit"), Some("quit"));
        for line in ["show", "collaudo", "collaudo stop", "collaudo quit now", " collaudo quit"] {
            assert_eq!(request(line), None, "{line}");
        }
    }

    #[test]
    fn a_shell_is_known_only_inside_the_installation() {
        // This test's own process runs elsewhere: never taken for a Collaudo.
        assert!(!is_version_shell(std::process::id(), Path::new("/Users/nobody/Library/Application Support/Cadrega Collaudo")));
    }
}
