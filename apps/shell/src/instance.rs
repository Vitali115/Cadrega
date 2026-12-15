//! One Cadrega per data folder (docs/shell.md, "The app"): a second launch brings the
//! running window to the front and goes, as the Electron app's single-instance lock did.
//!
//! The first shell takes `shell.lock` in the data folder (an advisory lock the system lets
//! go of when the process ends, however it ends) and writes there the socket it listens on.
//! A second one finds the lock taken, says `show` on that socket, and quits before starting
//! a core: two cores on one folder would write over each other. A test instance with a data
//! folder of its own runs beside the person's.
//!
//! The Finder and the Dock never start a second Cadrega.app: they ask the running one to
//! reopen (app.rs). This is for the other ways: the executable started again from a
//! terminal or a script, `open -n`.
//!
//! A record a process wrote is no provenance once it is gone (docs/shell.md, "What Cadrega removes"):
//! nothing the lock names is ever removed. A shell that quits (⌘Q, or a polite stop: signals.rs)
//! removes its run folder at exit; one killed leaves its socket a dead name in ITS run folder in the
//! temporary folder (no content; no name there is bound again) until the system empties it. What has
//! content of the person is in the data folder's `run/shell/<random>` (installation.rs
//! `take_content`), made new by the shell that takes this lock and removed at its exit; nothing
//! already in `run/` is touched.
use futures::channel::mpsc::{UnboundedReceiver, unbounded};
use std::fs::{File, OpenOptions, TryLockError};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const LOCK: &str = "shell.lock";

/// What a second launch asks of the first.
const SHOW: &str = "show";

/// The shell holding its data folder: the lock is held for as long as this lives.
pub struct Instance {
    _lock: File,
    socket: PathBuf,
}

/// What another process asks of the shell that has the folder.
#[derive(Debug, Default, PartialEq, Eq)]
pub enum Request {
    /// A second launch: the window in front.
    #[default]
    Show,
    /// A Collaudo's scripts (collaudo.rs): quit as ⌘Q, asking nothing.
    Quit,
}

/// The right to write in the data folder what only a holder of its lock writes (computers_view.rs):
/// made only by the shell that holds it (`Instance::holder`).
#[derive(Clone, Copy, Debug)]
pub struct Holder(());

impl Holder {
    /// A test's own folder, which nothing else writes.
    #[cfg(test)]
    pub fn for_tests() -> Holder {
        Holder(())
    }
}

impl Instance {
    /// This shell holds its data folder's lock, for as long as `self` lives.
    pub fn holder(&self) -> Holder {
        Holder(())
    }
}

pub enum Claim {
    /// This shell has the data folder; each request is a second launch, or a Collaudo's scripts.
    First(Instance, UnboundedReceiver<Request>),
    /// Another shell has it, listening on this socket.
    Running(PathBuf),
}

/// Takes the data folder for this shell, or finds the shell that has it.
pub fn claim(data: &Path) -> std::io::Result<Claim> {
    std::fs::create_dir_all(data)?;
    let folder = File::open(data)?;
    claim_lock(OpenOptions::new().read(true).write(true).create(true).truncate(false).open(data.join(LOCK))?, &folder, data, false, None)
}

/// A Collaudo's data folder (installation.rs `collaudo`): made by its installer and verified at its
/// start, so never made here; its lock opened by collaudo.rs `own` (down by descriptors, no link, one
/// name) and checked again right before it is written. Its socket also answers the Collaudo's scripts.
pub fn claim_collaudo(root: &Path) -> std::io::Result<Claim> {
    let data = root.join("data");
    let lock = crate::collaudo::own(root, &format!("data/{LOCK}"), crate::collaudo::Open::CreateIfAbsent)?;
    let folder = lock_folder(&lock)?;
    let file = lock.file.try_clone()?;
    claim_lock(file, &folder, &data, true, Some(Box::new(move || lock.check())))
}

/// The folder a lock `own` opened is in, held (its descriptor duplicated).
fn lock_folder(lock: &crate::collaudo::Own) -> std::io::Result<File> {
    lock.folder()
}

/// A repeat owner launch already has a live shell. Read and use its existing lock.
pub fn show_if_running(data: &Path, verify: impl FnOnce() -> std::io::Result<()>) -> std::io::Result<bool> {
    let mut lock = match File::open(data.join(LOCK)) {
        Ok(lock) => lock,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    let Some(socket) = claim_or_follow(&mut lock)? else { return Ok(false) };
    verify()?;
    show(&socket)?;
    Ok(true)
}

/// The same for a window on another Computer, through the folder its door holds open
/// (computer_hold.rs `open_window`): its lock opened in it by descriptor, never through a link.
pub fn claim_in(folder: &File, shown: &Path) -> std::io::Result<Claim> {
    claim_lock(crate::computer_hold::openat(folder, LOCK, libc::O_RDWR | libc::O_CREAT | libc::O_NOFOLLOW | libc::O_CLOEXEC, 0o600)?, folder, shown, false, None)
}

/// The lock taken, or who has it. `folder` is the folder the lock is in, held open (`shown` its path).
/// `before_write`: checked right before the lock is written (a Collaudo's: still its own, one name).
type BeforeWrite = Option<Box<dyn Fn() -> std::io::Result<()> + Send>>;

fn claim_lock(mut lock: File, folder: &File, shown: &Path, collaudo: bool, before_write: BeforeWrite) -> std::io::Result<Claim> {
    if let Some(socket) = claim_or_follow(&mut lock)? {
        return Ok(Claim::Running(socket));
    }
    // In this shell's own temporary folder (installation.rs `run_folder`), never in the data
    // folder: its path may be longer than a socket's may be (104 bytes), and the lock says where it
    // is. A name nothing else wrote there: bound without removing anything first.
    // What has content of the person goes in a folder of its own under this folder's `run/shell/`
    // (installation.rs `take_content`), made new; what is already there (a killed one's) is left as
    // it is. Without it the shell runs and keeps none of it.
    if let Err(error) = crate::installation::take_content(folder, shown) {
        eprintln!("instance: no folder for the pages' pictures in {} ({error}): none is kept", shown.display());
    }
    let socket = crate::installation::own_socket("app")?;
    let listener = UnixListener::bind(&socket)?;
    if let Some(check) = &before_write {
        check()?;
    }
    lock.set_len(0)?;
    // From the start: a wait for the lock read the file to its end (`claim_or_follow`), and a write
    // there would leave zeros before the socket's name.
    std::io::Seek::rewind(&mut lock)?;
    // What a second launch reads: the socket, and nothing that anyone removes.
    lock.write_all(socket.as_os_str().as_bytes())?;
    let (tx, rx) = unbounded();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            // An accept that fails (no descriptor free, this moment) is not the listener's
            // end: the next launch must still find it.
            let Ok(stream) = stream else {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            };
            let mut line = String::new();
            let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
            let _ = BufReader::new(&stream).read_line(&mut line);
            let line = line.trim();
            if line == SHOW {
                if tx.unbounded_send(Request::Show).is_err() {
                    return;
                }
                continue;
            }
            // A Collaudo's scripts: its state, or a quit while it is theirs (collaudo.rs).
            let answer = match crate::collaudo::request(line).filter(|_| collaudo) {
                Some("status") => crate::collaudo::status(),
                Some(_) if crate::collaudo::managed() => {
                    crate::collaudo::quit_asked();
                    if tx.unbounded_send(Request::Quit).is_err() {
                        return;
                    }
                    "asked"
                }
                Some(_) => "manual",
                None => continue,
            };
            let _ = writeln!(&stream, "{answer}");
        }
    });
    Ok(Claim::First(Instance { _lock: lock, socket }, rx))
}

/// How long a second launch waits for the shell holding the lock to answer.
const ANSWER_WITHIN: Duration = Duration::from_secs(3);

/// Take the lock, or find the socket that answers while another launch holds it.
fn claim_or_follow(lock: &mut File) -> std::io::Result<Option<PathBuf>> {
    let until = Instant::now() + ANSWER_WITHIN;
    loop {
        match lock.try_lock() {
            Ok(()) => return Ok(None),
            Err(TryLockError::Error(error)) => return Err(error),
            Err(TryLockError::WouldBlock) => {}
        }
        // A shell starting up can still name a predecessor's socket. A preflight
        // that found the folder free can also release the lock before any socket exists.
        let mut path = String::new();
        std::io::Seek::rewind(lock)?;
        lock.read_to_string(&mut path)?;
        if !path.is_empty() && UnixStream::connect(&path).is_ok() {
            return Ok(Some(PathBuf::from(path)));
        }
        if Instant::now() >= until {
            return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "the shell holding the folder did not answer"));
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// Whether a shell listens on `socket`: a connection that says nothing, which asks for nothing.
pub fn answers(socket: &Path) -> bool {
    UnixStream::connect(socket).is_ok()
}

/// Asks the shell listening on `socket` to bring its window to the front.
pub fn show(socket: &Path) -> std::io::Result<()> {
    let mut stream = UnixStream::connect(socket)?;
    writeln!(stream, "{SHOW}")
}

impl Drop for Instance {
    fn drop(&mut self) {
        crate::installation::remove_own_socket(&self.socket);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::StreamExt;

    /// A claim that waited for the lock (and so read the old record to its end) writes its socket's
    /// name from the start: no zeros before it (found by the Collaudo's socket test, 2026-11-21).
    #[test]
    fn a_claim_after_waiting_writes_its_socket_from_the_start() {
        let data = std::env::temp_dir().join(format!("cadrega-rewind-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join(LOCK), "/an/old/socket/".repeat(30)).unwrap();
        let holder = File::open(data.join(LOCK)).unwrap();
        holder.try_lock().unwrap();
        let letting_go = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            drop(holder);
        });
        let Ok(Claim::First(first, _)) = claim(&data) else { panic!("the folder is taken once let go") };
        letting_go.join().unwrap();
        let record = std::fs::read(data.join(LOCK)).unwrap();
        assert!(!record.contains(&0), "zeros before the socket's name");
        assert_eq!(record, first.socket.as_os_str().as_bytes());
        drop(first);
        let _ = std::fs::remove_dir_all(data);
    }

    #[test]
    fn a_second_claim_finds_the_first_and_asks_it_to_show() {
        let data = std::env::temp_dir().join(format!("cadrega-instance-{}", std::process::id()));
        let Ok(Claim::First(first, mut asked)) = claim(&data) else { panic!("the first claim takes the folder") };
        // A second process: the lock is per open file, so a second open here stands for it.
        assert!(show_if_running(&data, || Ok(())).unwrap());
        let Ok(Claim::Running(socket)) = claim(&data) else { panic!("the second claim finds it taken") };
        assert_eq!(socket, first.socket);
        show(&socket).unwrap();
        assert_eq!(futures::executor::block_on(asked.next()), Some(Request::Show));
        // Gone, it leaves the folder to the next. A child another test forks holds a copy of
        // the lock's file until it starts its program (close-on-exec): a moment, waited for.
        drop(first);
        let free = (0..40).any(|_| {
            let taken = matches!(claim(&data), Ok(Claim::First(..)));
            if !taken {
                std::thread::sleep(Duration::from_millis(25));
            }
            taken
        });
        assert!(free, "the folder is free once the first has gone");
        let _ = std::fs::remove_dir_all(data);
    }

    /// Nothing a lock names is removed (the starter's decision 1 after Sol's seventh reading): a
    /// record a gone process wrote is no provenance. A live socket and a run-shaped folder named by
    /// the lock stay as they are; the claim's own socket is a new name in its own folder.
    #[test]
    fn a_claim_removes_nothing_its_lock_names() {
        use std::os::unix::fs::FileTypeExt;
        let folder = std::env::temp_dir().join(format!("cadrega-named-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let data = folder.join("data");
        std::fs::create_dir_all(&data).unwrap();
        let live = folder.join("live.sock");
        let _listener = UnixListener::bind(&live).unwrap();
        let shaped = folder.join(format!("{}{:012x}00aa", crate::installation::RUN_PREFIX, std::process::id()));
        std::fs::create_dir(&shaped).unwrap();
        std::fs::write(shaped.join("unrelated"), "leave this alone").unwrap();
        std::fs::write(data.join(LOCK), format!("{}\n{}\n1:2\n", live.display(), shaped.display())).unwrap();
        let Ok(Claim::First(first, _)) = claim(&data) else { panic!("the claim takes the folder") };
        assert_eq!(first.socket.parent(), crate::installation::run_folder().ok());
        drop(first);
        assert!(std::fs::symlink_metadata(&live).is_ok_and(|m| m.file_type().is_socket()));
        assert_eq!(std::fs::read(shaped.join("unrelated")).unwrap(), b"leave this alone");
        let _ = std::fs::remove_dir_all(folder);
    }

    // GPT-6.2 Astra's eighth reading (review-tests/eighth-door.rs,
    // `eighth_second_launch_does_not_report_a_stale_socket_as_ready`), as she wrote it, in a folder of
    // its own: a shell that just took the lock still names the address of the one before it; the real
    // socket answers 50 ms later. The second launch's `claim_or_follow` then `show` reach it.
    #[test]
    fn a_second_launch_waits_for_the_starting_shell_to_answer() {
        let folder = std::env::temp_dir().join(format!("cadrega-starting-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("shell.lock");
        let old = folder.join("cadrega-app-999999.sock");
        std::fs::write(&path, old.as_os_str().as_encoded_bytes()).unwrap();
        let first = File::open(&path).unwrap();
        first.try_lock().unwrap();
        let mut second = File::open(&path).unwrap();
        assert!(second.try_lock().is_err());
        let new = folder.join("ready.sock");
        let written = path.clone();
        let writer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            let socket = UnixListener::bind(&new).unwrap();
            std::fs::write(&written, new.as_os_str().as_encoded_bytes()).unwrap();
            socket
        });
        let sent = claim_or_follow(&mut second).and_then(|address| show(&address.expect("live socket")));
        let _listener = writer.join().unwrap();
        assert!(sent.is_ok(), "the real show() missed the starting instance: {sent:?}");
        // A holder that stays locked without serving a socket must time out.
        std::fs::write(&path, old.as_os_str().as_encoded_bytes()).unwrap();
        let started = Instant::now();
        let silent = claim_or_follow(&mut second);
        assert!(silent.is_err() && started.elapsed() < ANSWER_WITHIN + Duration::from_secs(1));
        // A preflight that held the lock briefly releases it without publishing a socket.
        let release = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            drop(first);
        });
        assert_eq!(claim_or_follow(&mut second).unwrap(), None);
        release.join().unwrap();
        let _ = std::fs::remove_dir_all(folder);
    }
}
