//! A window on another Computer keeps what it says (docs/connect.md, «Il diario della finestra»):
//! its shell, its helper and its Connect client, in `<its folder>/window.log`, the owner's alone
//! (0600), at most 1 MiB with one older copy (`window.log.1`), every line redacted. Before, the
//! window's output was thrown away, and nobody could tell whether it ended by itself, or what it
//! said. «Apri» (apps/desktop/powers.ts `openComputerWindow`) reads its stderr only until it is up,
//! to say why a window could not open; from then on it goes here.
//!
//! Where it is opened: in the window's own shell, once it holds its folder and has made it
//! (computer_hold.rs, then `instance::claim`), never before: the folder is made only under the hold.
//! The shell starts a logger, its own executable with `--window-log <key>` (both paths derived from
//! the key as the door derives them: core.rs `window_for`, never given), which takes
//! the same hold (a holder like the others: «Dimentica» waits for it), reads its stdin to the end and
//! appends each line, redacted, to the log; then the shell points at that stdin the outputs nobody
//! else keeps (`to_log`: stderr when it is a pipe or goes nowhere, stdout when it goes nowhere; a file
//! or a terminal a check or a person gave stays theirs). The helper and the client the shell starts
//! after inherit them: one log for the three. The
//! logger lives until the last of them has closed its end, so none of them ever writes into a pipe
//! nobody reads (an Electron helper would show a dialog for that). A refusal to open writes nothing
//! in the profile (its process does not hold it): it says why on its own stderr, to its caller.
//!
//! Redacted, stricter than the rest of the app (packages/shared/src/secrets.ts `scrubSecrets`, whose
//! shapes are kept: long runs and named values): any address with a scheme (`wss://…`, `http://…`:
//! a relay's address, a core's with its token), a host name of the internet, any run of letters and
//! digits of 24 or more (tokens, secrets, tickets, rooms, capabilities, keys and their fingerprints,
//! provider keys), the value after a name that holds one (token, secret, password, ticket, cap, key,
//! Bearer, Authorization), and a private key's block.
use std::fs::{File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::io::{AsRawFd, FromRawFd};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
#[cfg(test)]
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

pub const FILE: &str = "window.log";
const OLDER: &str = "window.log.1";
/// At most this much in the log, and one older copy as large.
const CAP: u64 = 1 << 20;
/// A line longer than this is cut: nothing it says is worth more.
const LINE: usize = 8 << 10;

/// The log of a window's folder, held open (computer_hold.rs `open_window`): written in it by
/// descriptor, never by its path, rotated past its cap. Never makes the folder.
pub struct Log {
    dir: File,
    cap: u64,
    /// At its cap with no older copy possible: nothing more is written.
    full: bool,
    redactor: Redactor,
}

impl Log {
    pub fn new(dir: File) -> Log {
        Log::with_cap(dir, CAP)
    }

    fn with_cap(dir: File, cap: u64) -> Log {
        Log { dir, cap, full: false, redactor: Redactor::default() }
    }

    /// Open and lock the current log, returning its size measured under the lock. A competing
    /// logger may have rotated the inode while this one was waiting. In that case start over.
    fn open(&self) -> Option<(File, u64)> {
        let flags = libc::O_WRONLY | libc::O_APPEND | libc::O_CREAT | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
        loop {
            let file = crate::computer_hold::openat(&self.dir, FILE, flags, 0o600).ok()?;
            let meta = file.metadata().ok()?;
            if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } || meta.nlink() != 1 {
                return None;
            }
            file.lock().ok()?;
            let meta = file.metadata().ok()?;
            if crate::computer_hold::stat_at(&self.dir, FILE).ok()? != Some((meta.dev(), meta.ino())) {
                continue;
            }
            if meta.mode() & 0o7777 != 0o600 {
                file.set_permissions(std::fs::Permissions::from_mode(0o600)).ok()?;
            }
            return Some((file, meta.len()));
        }
    }

    /// One line, redacted, with the time it was said (UTC). Each append and rotation holds the
    /// current inode's exclusive lock. Past the cap, rotate and compete for the new inode's lock.
    /// If rotation fails, this logger stops writing and leaves a mark if it still fits.
    pub fn line(&mut self, text: &str) {
        if self.full {
            return;
        }
        let text = self.redactor.line(text);
        let line = format!("{} {}\n", now(), text);
        let length = line.len() as u64;
        if length > self.cap {
            return;
        }
        while let Some((mut file, size)) = self.open() {
            if size <= self.cap - length {
                let _ = file.write_all(line.as_bytes());
                return;
            }
            if crate::computer_hold::renameat(&self.dir, FILE, OLDER).is_err() {
                self.full = true;
                let mark = format!("{} [log full: its older copy could not be made; nothing more is kept]\n", now());
                if size.saturating_add(mark.len() as u64) <= self.cap {
                    let _ = file.write_all(mark.as_bytes());
                }
                return;
            }
        }
    }
}

/// The logger (`--window-log <key>`): its window's folder and pairing derived from the key by the
/// door's rule, in its own data folder (core.rs `window_for`: never a path given, GPT-6.2 Astra's
/// eighth reading), the folder held as the window's shell holds it, then its stdin to the end, line by
/// line, into the log. A refusal exits before announcing readiness and before reading stdin.
pub fn serve(key: &str) {
    // A test's stand-in for a bundle that does not take `--window-log`: gone at once, no answer.
    if std::env::var("CADREGA_TEST_WINDOW_LOG").as_deref() == Ok("exit") {
        return;
    }
    // The window by the door's one function: its folder held open, its lock taken (kept to the end).
    let window = match crate::core::window_for(key) {
        Ok(window) => window,
        Err(refusal) => {
            eprintln!("window-log: {}", refusal.why);
            std::process::exit(refusal.code);
        }
    };
    let dir = window.dir().try_clone().unwrap_or_else(|error| {
        eprintln!("window-log: could not hold the window's folder: {error}");
        std::process::exit(1);
    });
    let mut log = Log::new(dir);
    // Its answer, once held and its file open: the window's shell points its outputs here only then.
    if log.open().is_none() {
        eprintln!("window-log: could not open the window's log");
        std::process::exit(1);
    }
    drain(&mut log, crate::shield::enabled());
    drop(window);
}

fn drain(log: &mut Log, checked: bool) {
    if checked {
        // SIGTERM reaches the logger and its writers at the same time. Keep the
        // read end until the last writer closes it, including during group cleanup.
        // The supervisor can still end the group with SIGKILL at its deadline.
        for signal in crate::signals::POLITE {
            // SAFETY: this dedicated logger runs no other work or child processes.
            if unsafe { libc::signal(signal, libc::SIG_IGN) } == libc::SIG_ERR {
                return;
            }
        }
    }
    let mut out = std::io::stdout().lock();
    if writeln!(out, "{HANDSHAKE}").and_then(|()| out.flush()).is_err() {
        return;
    }
    drop(out);
    copy(BufReader::new(std::io::stdin().lock()), |line| log.line(line));
}

/// Installed windows use the same logger through a private socket owned by their
/// parent shell. An installed command line has no public logger door.
pub fn installed_key() -> Option<String> {
    let fd = std::env::var_os("CADREGA_WINDOW_LOG_FD")?;
    if !crate::shield::installed() {
        crate::shield::fail("private logger requires an installed shell");
    }
    let Some(fd) = fd.to_str().and_then(|value| value.parse::<i32>().ok()).filter(|fd| *fd >= 3)
        .filter(|fd| unsafe { libc::fcntl(*fd, libc::F_GETFD) } >= 0)
    else { crate::shield::fail("invalid private logger descriptor"); };
    // SAFETY: this child has inherited and owns this descriptor, and checks its
    // Unix peer before reading any bytes.
    let mut channel = unsafe { UnixStream::from_raw_fd(fd) };
    if crate::helper::peer_pid(&channel) != Some(std::os::unix::process::parent_id()) {
        crate::shield::fail("private logger peer is not its shell parent");
    }
    let mut key = [0; 43];
    if channel.set_read_timeout(Some(ANSWER_WITHIN)).is_err() || channel.read_exact(&mut key).is_err()
        || !key.iter().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        crate::shield::fail("invalid private logger key");
    }
    String::from_utf8(key.to_vec()).ok()
}

/// Each line of `reader`, as text, at most `LINE` bytes: a longer one is cut, its tail read and
/// dropped in blocks (never gathered: GPT-6.2 Astra's eighth reading, D2), and ONE mark at its end
/// says how much was dropped.
fn copy(mut reader: impl BufRead, mut each: impl FnMut(&str)) {
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        let mut limited = std::io::Read::take(&mut reader, LINE as u64);
        match limited.read_until(b'\n', &mut buffer) {
            Ok(0) | Err(_) => return,
            Ok(_) => {
                // Ended, or the last words before the input's end: as they are.
                if buffer.ends_with(b"\n") || buffer.len() < LINE {
                    let text = String::from_utf8_lossy(&buffer);
                    each(text.trim_end_matches(['\n', '\r']));
                    continue;
                }
                // The rest of a line longer than LINE: dropped block by block, as the reader holds it.
                let mut dropped = 0usize;
                let mut ended = false;
                while !ended {
                    let (used, found) = match reader.fill_buf() {
                        Ok([]) => break,
                        Ok(block) => match block.iter().position(|byte| *byte == b'\n') {
                            Some(at) => (at + 1, true),
                            None => (block.len(), false),
                        },
                        Err(_) => return,
                    };
                    reader.consume(used);
                    dropped += used - usize::from(found);
                    ended = found;
                }
                let mark = format!(" [… {dropped} bytes dropped]");
                let text = String::from_utf8_lossy(&buffer);
                let mut keep = LINE.saturating_sub(mark.len()).min(text.len());
                while !text.is_char_boundary(keep) {
                    keep -= 1;
                }
                each(&format!("{}{mark}", &text[..keep]));
                if !ended {
                    return;
                }
            }
        }
    }
}

/// Whether this process's output `fd` goes to the log: stderr when it is a pipe (the helper that
/// opened the window reads it only until the window is up) or nowhere (`/dev/null`), stdout only
/// when it goes nowhere. A file or a terminal given by whoever started it (a check, a person) keeps it.
fn to_log(fd: i32) -> bool {
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(fd, &mut stat) } != 0 {
        return false;
    }
    let kind = stat.st_mode & libc::S_IFMT;
    let nowhere = kind == libc::S_IFCHR && std::fs::metadata("/dev/null").is_ok_and(|null| std::os::unix::fs::MetadataExt::rdev(&null) == stat.st_rdev as u64);
    // A pipe as Node makes one for a child's stdio («Apri») is a socket pair, not a FIFO.
    nowhere || (fd == 2 && (kind == libc::S_IFIFO || kind == libc::S_IFSOCK))
}

/// The logger's one line, on its stdout, once it holds the folder and has its file open.
const HANDSHAKE: &str = "cadrega window-log ready";
/// How long the shell waits for it.
const ANSWER_WITHIN: Duration = Duration::from_secs(3);

/// In the window's shell, once its folder is held and made: the logger started, and this process's
/// outputs that go to the log (`to_log`) pointed at it once it has answered (its children, started
/// after, inherit them). Without its answer (a bundle that does not take `--window-log`, a logger
/// that cannot hold the folder or open its file) they go nowhere (/dev/null): never at a pipe nobody
/// reads, so a later write can neither fail nor block. Said once, on its own stderr, before.
pub fn start(key: &str) {
    let fds: Vec<i32> = [1, 2].into_iter().filter(|fd| to_log(*fd)).collect();
    if fds.is_empty() {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        nowhere(&fds, "its executable is not known");
        return;
    };
    let mut command = Command::new(exe);
    if crate::shield::installed() {
        let Ok(proof) = crate::installed::logger_proof(&crate::installation::layout().data) else {
            nowhere(&fds, "its installed logger proof could not be issued");
            return;
        };
        command.env(crate::installed::LAUNCH_PROOF, proof);
        let Ok((mut writer, reader)) = UnixStream::pair() else {
            nowhere(&fds, "its private logger channel could not be opened");
            return;
        };
        if writer.write_all(key.as_bytes()).is_err() {
            nowhere(&fds, "its private logger could not be told its key");
            return;
        }
        let fd = reader.as_raw_fd();
        command.env("CADREGA_WINDOW_LOG_FD", fd.to_string());
        // SAFETY: this descriptor alone is kept across exec, which is all the closure does.
        unsafe {
            command.pre_exec(move || {
                if libc::fcntl(fd, libc::F_SETFD, 0) < 0 { return Err(std::io::Error::last_os_error()); }
                Ok(())
            });
        }
        hand_over(command, &fds, ANSWER_WITHIN);
    } else {
        command.arg("--window-log").arg(key);
        hand_over(command, &fds, ANSWER_WITHIN);
    }
}

/// Where the outputs went.
#[derive(Debug, PartialEq)]
enum Handed {
    ToLogger,
    Nowhere,
}

/// The logger `command` started; `fds` pointed at it if it answers within `within`, else at /dev/null.
fn hand_over(mut command: Command, fds: &[i32], within: Duration) -> Handed {
    let child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn();
    let Ok(mut child) = child else { return nowhere(fds, "its logger could not be started") };
    let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        let _ = child.kill();
        let _ = child.wait();
        return nowhere(fds, "its logger could not be reached");
    };
    let (tell, answered) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let said = BufReader::new(stdout).read_line(&mut line).is_ok() && line.trim_end() == HANDSHAKE;
        let _ = tell.send(said);
    });
    if answered.recv_timeout(within) != Ok(true) {
        // Not a logger of ours (or not one that can log): ended, and nothing given to it.
        let _ = child.kill();
        let _ = child.wait();
        drop(stdin);
        return nowhere(fds, "its logger did not answer");
    }
    let _ = std::io::stdout().flush();
    let _ = std::io::stderr().flush();
    for fd in fds {
        unsafe { libc::dup2(stdin.as_raw_fd(), *fd) };
    }
    // Its own end: the outputs hold the pipe now. The logger is not waited for: it ends after us.
    drop(stdin);
    drop(child);
    Handed::ToLogger
}

/// `fds` pointed at /dev/null, after saying why on this process's stderr (as it is still).
fn nowhere(fds: &[i32], why: &str) -> Handed {
    eprintln!("window-log: {why}; what this window says from now on goes nowhere");
    let _ = std::io::stderr().flush();
    if let Ok(null) = OpenOptions::new().write(true).open("/dev/null") {
        for fd in fds {
            unsafe { libc::dup2(null.as_raw_fd(), *fd) };
        }
    }
    Handed::Nowhere
}


/// Now, as `2026-11-19T03:04:05Z`.
fn now() -> String {
    let seconds = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs()) as i64;
    let (days, rest) = (seconds.div_euclid(86_400), seconds.rem_euclid(86_400));
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

/// The redaction (see the module's comment); a private key's block spans lines.
#[derive(Default)]
struct Redactor {
    in_key: bool,
}

const NAMES: [&str; 11] = ["token", "secret", "password", "passwd", "pwd", "ticket", "cap", "capability", "key", "bearer", "authorization"];
const HOSTS: [&str; 14] = ["com", "net", "org", "dev", "io", "app", "eu", "it", "cloud", "co", "me", "sh", "ai", "xyz"];

impl Redactor {
    fn line(&mut self, line: &str) -> String {
        if line.contains("PRIVATE KEY-----") {
            self.in_key = !line.contains("END") && !(line.contains("BEGIN") && line.matches("PRIVATE KEY-----").count() > 1);
            return "[REDACTED_PRIVATE_KEY]".into();
        }
        if self.in_key {
            return "[REDACTED_PRIVATE_KEY]".into();
        }
        redact(line)
    }
}

fn run_char(c: char) -> bool {
    // Not `=`: `token=…` is a name and a value.
    c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '+' | '.' | '~')
}

/// One line, its secrets replaced (see the module's comment).
pub fn redact(line: &str) -> String {
    let chars: Vec<char> = line.chars().collect();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    // After a name that holds a value: the value goes, whatever its length.
    let mut value_next = false;
    while i < chars.len() {
        let c = chars[i];
        // An address with a scheme: everything up to the next space or quote.
        if c.is_ascii_alphabetic() && (i == 0 || !run_char(chars[i - 1])) {
            let mut j = i;
            while j < chars.len() && (chars[j].is_ascii_alphanumeric() || matches!(chars[j], '+' | '.' | '-')) {
                j += 1;
            }
            if chars[j..].starts_with(&[':', '/', '/']) {
                let scheme: String = chars[i..j].iter().collect();
                let mut k = j + 3;
                while k < chars.len() && !chars[k].is_whitespace() && !matches!(chars[k], '"' | '\'' | '<' | '>' | '`') {
                    k += 1;
                }
                out.push_str(&scheme);
                out.push_str("://[REDACTED]");
                i = k;
                value_next = false;
                continue;
            }
        }
        if run_char(c) {
            let start = i;
            while i < chars.len() && run_char(chars[i]) {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            let lower = word.to_ascii_lowercase();
            let (letters, digits) = (word.chars().any(|c| c.is_ascii_alphabetic()), word.chars().any(|c| c.is_ascii_digit()));
            let last = lower.rsplit('.').next().unwrap_or("");
            let host = lower.contains('.') && lower.split('.').count() >= 2 && HOSTS.contains(&last) && lower.split('.').all(|part| !part.is_empty());
            if value_next || (word.len() >= 24 && letters && digits) {
                out.push_str("[REDACTED]");
                value_next = false;
            } else if host {
                out.push_str("[REDACTED_HOST]");
            } else {
                out.push_str(&word);
                // A name that holds a value: what follows its `=`, `:` or space is the value.
                let bare = lower.trim_start_matches(['-', '_']);
                if NAMES.iter().any(|name| bare == *name || bare.ends_with(&format!("_{name}")) || bare.ends_with(&format!("-{name}"))) {
                    let mut k = i;
                    while k < chars.len() && matches!(chars[k], ' ' | '"' | '\'') {
                        k += 1;
                    }
                    let separated = k < chars.len() && matches!(chars[k], '=' | ':');
                    let spaced = k > i && k < chars.len() && run_char(chars[k]) && matches!(bare, "bearer" | "authorization" | "key" | "token" | "ticket");
                    // An `Authorization` field: its whole value goes, whatever words it holds (D2).
                    if separated && bare.ends_with("authorization") {
                        out.extend(&chars[i..=k]);
                        out.push_str(" [REDACTED]");
                        return out;
                    }
                    if separated || spaced {
                        if separated {
                            k += 1;
                        }
                        while k < chars.len() && matches!(chars[k], ' ' | '"' | '\'') {
                            k += 1;
                        }
                        out.extend(&chars[i..k]);
                        i = k;
                        value_next = true;
                    }
                }
            }
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

/// The developer's launcher's log (avvia.sh: `exec >>"$TRIAL/avvio.log" 2>&1`): the shell's own
/// output and its children's, which nothing rotated (it reached 24 MB). This Mac's app, once it
/// holds its data folder (main.rs, never a second launch, whose file the first one may still be
/// writing), rotates it at its start when it is past `CAP`: renamed to `avvio.log.1` (the one
/// before replaced) and a new `avvio.log` made its output, so about twice `CAP` lies on disk
/// between starts. Only a regular file of that name, the very one written, is touched, never
/// through a link; a terminal, a pipe, the bundle's own log (installation.rs) or a check's file
/// stay as they are. Whatever fails leaves the output where it was, said, and the start goes on.
pub mod avvio {
    use std::fs::{File, OpenOptions};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    use std::os::unix::io::{AsRawFd, FromRawFd};
    use std::path::PathBuf;

    pub const NAME: &str = "avvio.log";
    pub const OLDER: &str = "avvio.log.1";
    /// Past this at a start, the log is rotated.
    pub const CAP: u64 = 2 << 20;

    /// What a start did with the launcher's log.
    #[derive(Debug, PartialEq)]
    pub enum Rotation {
        /// Not a launcher's log (a terminal, a pipe, another file), or within its cap.
        Kept,
        /// Rotated: the size of what went to `OLDER`.
        Rotated(u64),
        /// Not rotated, the output where it was: why.
        Failed(String),
    }

    /// At the start of this Mac's app: its error output and its output, if they are the launcher's log.
    pub fn rotate_at_start() {
        match rotate_outputs(&[2, 1], CAP) {
            Rotation::Rotated(size) => eprintln!("--- {NAME} ruotato all'avvio, pid {}: i {:.1} MB di prima sono in {OLDER}", std::process::id(), size as f64 / (1u64 << 20) as f64),
            Rotation::Failed(why) => eprintln!("avvio: {NAME} non ruotato ({why}); l'avvio prosegue"),
            Rotation::Kept => {}
        }
    }

    /// The file `fds[0]` writes to, if it is a launcher's log past `cap`, rotated; every one of
    /// `fds` that wrote to it writes to the new one from then.
    pub(super) fn rotate_outputs(fds: &[i32], cap: u64) -> Rotation {
        let Some(&first) = fds.first() else { return Rotation::Kept };
        let Some(written) = identity(first) else { return Rotation::Kept };
        if !written.0 || written.3 <= cap {
            return Rotation::Kept;
        }
        let Some(path) = path_of(first) else { return Rotation::Kept };
        if path.file_name().is_none_or(|name| name != NAME) {
            return Rotation::Kept;
        }
        // The name still the file written, never a link.
        match std::fs::symlink_metadata(&path) {
            Ok(m) if m.file_type().is_file() && (m.dev(), m.ino()) == (written.1, written.2) => {}
            _ => return Rotation::Kept,
        }
        let older = path.with_file_name(OLDER);
        if let Err(error) = std::fs::rename(&path, &older) {
            return Rotation::Failed(format!("{} → {}: {error}", path.display(), older.display()));
        }
        let fresh = match OpenOptions::new().create(true).append(true).mode(0o644).custom_flags(libc::O_NOFOLLOW).open(&path) {
            Ok(file) => file,
            Err(error) => {
                // The renamed file is still the one written: its name back.
                let _ = std::fs::rename(&older, &path);
                return Rotation::Failed(format!("a new {} cannot be opened: {error}", path.display()));
            }
        };
        for &fd in fds {
            if identity(fd).is_some_and(|i| (i.1, i.2) == (written.1, written.2)) {
                // SAFETY: points a descriptor of this process at the new file; `fresh` stays
                // open until then, and the descriptor keeps it after.
                unsafe { libc::dup2(fresh.as_raw_fd(), fd) };
            }
        }
        Rotation::Rotated(written.3)
    }

    /// Whether `fd` writes to a regular file, its device and inode, and its size.
    fn identity(fd: i32) -> Option<(bool, u64, u64, u64)> {
        // SAFETY: borrowed only to read its metadata: never closed here.
        let file = std::mem::ManuallyDrop::new(unsafe { File::from_raw_fd(fd) });
        let meta = file.metadata().ok()?;
        Some((meta.file_type().is_file(), meta.dev(), meta.ino(), meta.len()))
    }

    /// The path of the file `fd` writes to, as macOS knows it (`F_GETPATH`).
    fn path_of(fd: i32) -> Option<PathBuf> {
        // MAXPATHLEN: the most F_GETPATH writes, its NUL included.
        let mut buf = [0u8; 1024];
        // SAFETY: F_GETPATH writes at most MAXPATHLEN bytes into `buf`.
        if unsafe { libc::fcntl(fd, libc::F_GETPATH, buf.as_mut_ptr()) } == -1 {
            return None;
        }
        let end = buf.iter().position(|b| *b == 0)?;
        Some(PathBuf::from(std::ffi::OsStr::from_bytes(&buf[..end])))
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::io::Write;

        fn folder(tag: &str) -> PathBuf {
            let dir = std::env::temp_dir().join(format!("cadrega-avvio-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            dir.canonicalize().unwrap()
        }

        fn appending(path: &std::path::Path) -> File {
            OpenOptions::new().create(true).append(true).open(path).unwrap()
        }

        #[test]
        fn past_its_cap_the_launchers_log_is_rotated_and_both_outputs_follow() {
            let dir = folder("rotate");
            let log = dir.join(NAME);
            std::fs::write(&log, vec![b'x'; 300]).unwrap();
            std::fs::write(dir.join(OLDER), "the one before\n").unwrap();
            // As avvia.sh leaves them: the error output and the output, both appending to the log.
            let (mut err, mut out) = (appending(&log), appending(&log));
            let other = dir.join("other.txt");
            let mut elsewhere = appending(&other);
            let fds = [err.as_raw_fd(), out.as_raw_fd(), elsewhere.as_raw_fd()];
            assert_eq!(rotate_outputs(&fds, 200), Rotation::Rotated(300));
            assert_eq!(std::fs::read(dir.join(OLDER)).unwrap(), vec![b'x'; 300], "the one before replaced");
            writeln!(err, "after").unwrap();
            writeln!(out, "and out").unwrap();
            writeln!(elsewhere, "untouched").unwrap();
            assert_eq!(std::fs::read_to_string(&log).unwrap(), "after\nand out\n");
            assert_eq!(std::fs::read_to_string(&other).unwrap(), "untouched\n");
            // The next start finds it within its cap: kept.
            assert_eq!(rotate_outputs(&fds[..2], 200), Rotation::Kept);
            let _ = std::fs::remove_dir_all(dir);
        }

        #[test]
        fn within_its_cap_or_not_a_launchers_log_nothing_moves() {
            let dir = folder("kept");
            let log = dir.join(NAME);
            std::fs::write(&log, vec![b'x'; 100]).unwrap();
            let small = appending(&log);
            assert_eq!(rotate_outputs(&[small.as_raw_fd()], 200), Rotation::Kept);
            // Another file of any size (a check's, the bundle's own): never.
            let other = dir.join("cadrega.log");
            std::fs::write(&other, vec![b'x'; 300]).unwrap();
            assert_eq!(rotate_outputs(&[appending(&other).as_raw_fd()], 200), Rotation::Kept);
            // A pipe: never.
            let (reader, writer) = std::io::pipe().unwrap();
            assert_eq!(rotate_outputs(&[writer.as_raw_fd()], 0), Rotation::Kept);
            drop((reader, writer));
            // A name that is a link to the log now: never through it.
            std::fs::write(&log, vec![b'x'; 300]).unwrap();
            let held = appending(&log);
            let real = dir.join("real.log");
            std::fs::rename(&log, &real).unwrap();
            std::os::unix::fs::symlink(&real, &log).unwrap();
            assert_eq!(rotate_outputs(&[held.as_raw_fd()], 200), Rotation::Kept);
            assert!(!dir.join(OLDER).exists());
            let _ = std::fs::remove_dir_all(dir);
        }

        #[test]
        fn a_rotation_that_cannot_be_made_leaves_the_output_where_it_was() {
            let dir = folder("failed");
            let log = dir.join(NAME);
            std::fs::write(&log, vec![b'x'; 300]).unwrap();
            // An older copy that cannot be replaced: a folder with something in it.
            std::fs::create_dir(dir.join(OLDER)).unwrap();
            std::fs::write(dir.join(OLDER).join("inside"), "").unwrap();
            let mut err = appending(&log);
            assert!(matches!(rotate_outputs(&[err.as_raw_fd()], 200), Rotation::Failed(_)));
            writeln!(err, "still here").unwrap();
            let kept = std::fs::read(&log).unwrap();
            assert_eq!(kept.len(), 300 + "still here\n".len());
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a window's processes could say that must never reach the log, each with the line it is in.
    const SECRETS: [(&str, &str); 12] = [
        ("http://127.0.0.1:52811/#3f0c9a1b2c3d4e5f60718293a4b5c6d7", "core: ready at http://127.0.0.1:52811/#3f0c9a1b2c3d4e5f60718293a4b5c6d7"),
        ("wss://cadrega-relay.example.workers.dev", "connect: relay refused wss://cadrega-relay.example.workers.dev/v1/rooms/abc/connect (404)"),
        ("cadrega-relay.example.workers.dev", "connect: getaddrinfo ENOTFOUND cadrega-relay.example.workers.dev"),
        ("ab8f3e2c9d1a4b5c6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5", "connect: remote credential ab8f3e2c9d1a4b5c6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5"),
        ("1731990000000.AbCdEfGhIjKlMnOpQrStUv.Zz9", "connect: ticket 1731990000000.AbCdEfGhIjKlMnOpQrStUv.Zz9y8x7w6v5u4t3s2r1q0p"),
        ("K3yR00mIdAbCdEfGhIjKlMnOpQrStUvWxYz0123456", "connect: room K3yR00mIdAbCdEfGhIjKlMnOpQrStUvWxYz0123456 moved"),
        ("s3cr3t-value", "helper: link token=s3cr3t-value accepted"),
        ("cap0123", "connect: read cap: cap0123"),
        ("sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz012345", "provider said sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz012345"),
        ("hunter22", "password = \"hunter22\""),
        ("eyJhbGciOiJ", "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"),
        ("MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7", "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7"),
    ];

    #[test]
    fn nothing_secret_reaches_the_log_and_ordinary_words_do() {
        let mut redactor = Redactor::default();
        for (secret, line) in SECRETS {
            let said = redactor.line(line);
            assert!(!said.contains(secret), "{secret} stayed in «{said}»");
        }
        // A private key's block, every line of it, then the lines after it as they are.
        assert_eq!(redactor.line("-----BEGIN PRIVATE KEY-----"), "[REDACTED_PRIVATE_KEY]");
        assert_eq!(redactor.line("abc"), "[REDACTED_PRIVATE_KEY]");
        assert_eq!(redactor.line("-----END PRIVATE KEY-----"), "[REDACTED_PRIVATE_KEY]");
        assert_eq!(redactor.line("abc"), "abc");
        assert_eq!(redact("password = \"hunter22\""), "password = \"[REDACTED]\"");
        assert_eq!(redact("core: ready at http://127.0.0.1:1/#t"), "core: ready at http://[REDACTED]");
        for ordinary in [
            "helper: started (pid 4242, start 2)",
            "connect: Mac mini by the relay road",
            "computer: this Computer is being forgotten here («Dimentica»); this window does not open",
            "core: could not start: No such file or directory (os error 2)",
            "/Users/someone/Library/Application Support/Cadrega 3/computers is a folder",
            "connect: the session with Mac mini was lost (the relay closed the connection)",
        ] {
            assert_eq!(redactor.line(ordinary), ordinary);
        }
    }

    #[test]
    fn the_log_is_private_capped_with_one_older_copy_and_written_by_descriptor() {
        let folder = std::env::temp_dir().join(format!("cadrega-window-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        // The log is written in the folder it was given open, never by name: a folder moved away
        // after it was opened takes its log with it.
        let held = File::open(&folder).unwrap();
        std::fs::rename(&folder, folder.with_extension("moved")).unwrap();
        std::fs::create_dir_all(&folder).unwrap();
        Log::new(held).line("said in the folder held");
        assert!(!folder.join(FILE).exists());
        assert!(std::fs::read_to_string(folder.with_extension("moved").join(FILE)).unwrap().contains("said in the folder held"));
        let _ = std::fs::remove_dir_all(folder.with_extension("moved"));
        let mut log = Log::with_cap(File::open(&folder).unwrap(), 300);
        for n in 0..40 {
            log.line(&format!("line {n} with a token=abcdef0123456789"));
        }
        let (now, older) = (std::fs::read_to_string(folder.join(FILE)).unwrap(), std::fs::read_to_string(folder.join(OLDER)).unwrap());
        assert!(now.len() as u64 <= 300 && older.len() as u64 <= 300, "{} and {}", now.len(), older.len());
        assert!(now.contains("line 39 with a token=[REDACTED]") && !now.contains("abcdef"));
        assert_eq!(std::fs::metadata(folder.join(FILE)).unwrap().mode() & 0o777, 0o600);
        assert!(now.lines().all(|line| line.len() > 21 && line.as_bytes()[4] == b'-' && line.as_bytes()[19] == b'Z'));
        // A link in place of the log: nothing is written through it.
        std::fs::remove_file(folder.join(FILE)).unwrap();
        let target = folder.join("elsewhere");
        std::fs::write(&target, "").unwrap();
        std::os::unix::fs::symlink(&target, folder.join(FILE)).unwrap();
        Log::new(File::open(&folder).unwrap()).line("through a link");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "");
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn ninth_overlapping_logger_lifetimes_share_a_cap() {
        let root = std::env::temp_dir().join(format!("cadrega-two-loggers-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let mut first = Log::with_cap(File::open(&root).unwrap(), 256);
        let mut next = Log::with_cap(File::open(&root).unwrap(), 256);
        first.open().unwrap();
        next.open().unwrap();
        for _ in 0..4 {
            first.line("window status");
            next.line("window status");
        }
        let current = std::fs::read_to_string(root.join(FILE)).unwrap();
        let previous = std::fs::read_to_string(root.join(OLDER)).unwrap();
        assert!(current.len() <= 256 && previous.len() <= 256);
        assert_eq!(current.lines().count() + previous.lines().count(), 8);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_logger_waiting_on_a_rotated_inode_uses_the_current_log() {
        let root = std::env::temp_dir().join(format!("cadrega-waiting-logger-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let log = Log::with_cap(File::open(&root).unwrap(), 256);
        let (mut old, _) = log.open().unwrap();
        old.write_all(b"previous log\n").unwrap();
        let writer = std::thread::spawn(move || {
            let mut log = log;
            log.line("after rotation");
        });
        let dir = File::open(&root).unwrap();
        crate::computer_hold::renameat(&dir, FILE, OLDER).unwrap();
        drop(old);
        writer.join().unwrap();
        assert_eq!(std::fs::read_to_string(root.join(OLDER)).unwrap(), "previous log\n");
        assert!(std::fs::read_to_string(root.join(FILE)).unwrap().contains("after rotation"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn window_log_keeps_the_shield_key_window_status() {
        let observation = "shield pid 42: terminating, Prohibited, active false, key-window false, main false (1 windows, ignore pointer)";
        assert_eq!(redact(observation), observation);
        assert_eq!(redact("key fixture"), "key [REDACTED]");
    }

    #[test]
    fn a_checked_logger_drains_after_a_group_stop() {
        const SCENE: &str = "CADREGA_TEST_WINDOW_LOG_STOP";
        let case = "window_log::tests::a_checked_logger_drains_after_a_group_stop";
        if let Some(dir) = std::env::var_os(SCENE) {
            drain(&mut Log::new(File::open(dir).unwrap()), true);
            return;
        }
        let dir = std::env::temp_dir().join(format!("cadrega-log-stop-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", case, "--nocapture"]).env(SCENE, &dir)
            .stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        assert!(output.by_ref().lines().any(|line| line.is_ok_and(|line| line == HANDSHAKE)));
        let mut input = child.stdin.take().unwrap();
        // The acknowledged logger is this test's own unreaped child.
        assert_eq!(unsafe { libc::kill(child.id() as i32, libc::SIGTERM) }, 0);
        let reason = "helper shield violation pid 42: refused a fixture handoff";
        writeln!(input, "ordinary teardown").unwrap();
        writeln!(input, "{reason}").unwrap();
        drop(input);
        assert!(child.wait().unwrap().success());
        let text = std::fs::read_to_string(dir.join(FILE)).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        assert!(text.contains("ordinary teardown"));
        assert!(text.contains(reason));
    }

    #[test]
    fn the_logger_reads_to_the_end_cutting_long_lines() {
        let long = "x".repeat(LINE * 2);
        let input = format!("first\n{long}\nlast without its end");
        let mut seen = Vec::new();
        let mut marks = Vec::new();
        copy(std::io::Cursor::new(input), |line| {
            seen.push(line.len());
            marks.extend(line.split(" [… ").nth(1).map(str::to_owned));
        });
        assert_eq!(seen, vec![5, LINE, 20]);
        assert_eq!(marks, vec![format!("{LINE} bytes dropped]")], "one mark, on the line cut, saying how much");
    }

    // GPT-6.2 Astra's eighth reading (review-tests/eighth-log.rs, D2), as she wrote them; adapted: the
    // log takes its folder held open (`Log::with_cap(File, cap)`), and her folders are in a test
    // folder of their own.

    #[test]
    fn eighth_rotation_failure_does_not_break_the_log_size_limit() {
        let folder = std::env::temp_dir().join(format!("rotation-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir(&folder).unwrap();
        std::fs::create_dir(folder.join(OLDER)).unwrap();
        let mut log = Log::with_cap(File::open(&folder).unwrap(), 256);
        for _ in 0..15 {
            log.line("ordinary window status");
        }
        let total = std::fs::metadata(folder.join(FILE)).unwrap().len();
        assert!(total <= 256, "current log is {total} bytes for a 256 byte limit");
        let _ = std::fs::remove_dir_all(folder);
    }

    #[test]
    fn eighth_diagnostic_authorization_value_is_fully_hidden() {
        let line = redact("Authorization: Bearer ordinaryFixtureValue");
        assert!(!line.contains("ordinaryFixtureValue"));
    }

    #[test]
    fn eighth_discarding_a_line_does_not_copy_its_tail() {
        use std::io::{self, Cursor, Read};
        struct Input {
            bytes: Cursor<Vec<u8>>,
            copied: usize,
        }
        impl Read for Input {
            fn read(&mut self, dst: &mut [u8]) -> io::Result<usize> {
                self.bytes.read(dst)
            }
        }
        impl BufRead for Input {
            fn fill_buf(&mut self) -> io::Result<&[u8]> {
                self.bytes.fill_buf()
            }
            fn consume(&mut self, n: usize) {
                self.bytes.consume(n)
            }
            fn read_until(&mut self, byte: u8, dst: &mut Vec<u8>) -> io::Result<usize> {
                let n = self.bytes.read_until(byte, dst)?;
                self.copied = self.copied.max(dst.len());
                Ok(n)
            }
        }
        let mut input = Input { bytes: Cursor::new(vec![b'a'; 128 * 1024]), copied: 0 };
        copy(&mut input, |line| assert!(line.len() <= LINE));
        assert!(input.copied <= LINE, "{} bytes discarded via one growing Vec", input.copied);
    }

    /// A descriptor of its own on a file of its own, standing in for the window's stderr: what is
    /// pointed at it, and where what is written there ends.
    fn output(name: &str) -> (i32, PathBuf) {
        let file = std::env::temp_dir().join(format!("cadrega-hand-over-{name}-{}", std::process::id()));
        let opened = File::create(&file).unwrap();
        let fd = unsafe { libc::dup(opened.as_raw_fd()) };
        (fd, file)
    }
    fn write(fd: i32, text: &str) {
        assert_eq!(unsafe { libc::write(fd, text.as_ptr().cast(), text.len()) }, text.len() as isize);
    }
    fn is_null(fd: i32) -> bool {
        let mut stat: libc::stat = unsafe { std::mem::zeroed() };
        unsafe { libc::fstat(fd, &mut stat) };
        std::fs::metadata("/dev/null").is_ok_and(|null| std::os::unix::fs::MetadataExt::rdev(&null) == stat.st_rdev as u64) && stat.st_mode & libc::S_IFMT == libc::S_IFCHR
    }
    fn stand_in(script: &str, arg: &Path) -> Command {
        let mut command = Command::new("/bin/sh");
        command.arg("-c").arg(script).arg(arg);
        command
    }

    #[test]
    fn a_logger_that_answers_is_given_the_output() {
        let (fd, file) = output("answers");
        let copied = file.with_extension("copied");
        let logger = stand_in(&format!("echo '{HANDSHAKE}'; cat > \"$0\""), &copied);
        assert_eq!(hand_over(logger, &[fd], Duration::from_secs(5)), Handed::ToLogger);
        write(fd, "said after\n");
        unsafe { libc::close(fd) };
        let arrived = (0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(20));
            std::fs::read_to_string(&copied).is_ok_and(|text| text == "said after\n")
        });
        assert!(arrived, "what the window says reaches its logger");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "", "and no longer where it went");
        let _ = std::fs::remove_file(file);
        let _ = std::fs::remove_file(copied);
    }

    #[test]
    fn without_an_answer_the_output_goes_nowhere_never_to_the_logger() {
        // Gone at once, an explicit refusal, another line, or silence.
        for (name, script, within) in [
            ("gone", "exit 0", 5),
            ("refused", "echo 'window-log: missing pairing' >&2; exit 2", 5),
            ("other", "echo hello; exec cat > /dev/null", 5),
            ("silent", "exec sleep 30", 1),
        ] {
            let (fd, file) = output(name);
            let started = std::time::Instant::now();
            assert_eq!(hand_over(stand_in(script, Path::new("unused")), &[fd], Duration::from_secs(within)), Handed::Nowhere, "{name}");
            assert!(started.elapsed() < Duration::from_secs(within + 2), "{name}: not waited past its bound");
            assert!(is_null(fd), "{name}: pointed at /dev/null");
            // A later write neither fails nor blocks, and lands nowhere.
            write(fd, "said after\n");
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "", "{name}");
            unsafe { libc::close(fd) };
            let _ = std::fs::remove_file(file);
        }
    }
}
