//! The core, started by the shell (docs/shell.md, "Resilience"): the installation's Node runtime
//! running `dist/core/core.mjs`, with the environment the app gives it, and a desktop link
//! (a Unix socket) the helper reaches its bridges by. It outlives a helper that crashes,
//! with the agents' turns it is running. It goes on SIGTERM, or when the shell's end of its
//! stdin closes: when the shell quits, or crashes.
//!
//! A resident core (`CADREGA_CORE_RESIDENT=1`, docs/connect.md) outlives the shell too: the
//! shell attaches to the one that holds the data folder, if it runs and answers, or starts
//! one in a session of its own that nothing of the shell's ends, and leaves it running when
//! it quits or crashes.
use crate::installation::NodeRuntime;
use cadrega_core_client::Endpoint;
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader};
use std::os::unix::fs::OpenOptionsExt;
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// What starts the line in which the core says it is up (CORE_READY_PREFIX in
/// packages/contracts/src/shell.ts).
const READY: &str = "cadrega-core-ready ";

/// The core's desktop link: its socket, and the token a helper connects with.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Link {
    pub path: String,
    pub token: String,
}

/// What the core says once it is up (coreReadySchema).
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Ready {
    pub url: String,
    pub token: String,
    pub link: Link,
}

impl Ready {
    /// The line the core prints, if this is it.
    pub fn parse(line: &str) -> Option<Ready> {
        serde_json::from_str(line.strip_prefix(READY)?).ok()
    }
}

pub struct Core {
    pub(crate) quit_deadline: Option<crate::quit::Deadline>,
    child: Arc<Mutex<Option<Child>>>,
    /// Held for as long as the shell wants the core: dropped, the core reads its end.
    stdin: Option<ChildStdin>,
    stopping: Arc<AtomicBool>,
    link: PathBuf,
    /// It outlives the shell: left running when the shell goes.
    resident: bool,
}

/// What a command line asks of Connect, decided in ONE place before anything else is read (main.rs,
/// first statement; the lead's D1 with GPT-6.2 Sol's reading of the bundle): a command line that
/// names `--computer` or `--window-log` before the helper delimiter (including the equals forms) is EXACTLY
/// one of the two shapes below, or it ends with status 2 and its reason: never this Mac's own app,
/// never a window with a piece missing.
///   - `--window-log <key>`: the logger of a window (window_log.rs), these two words and nothing else;
///   - `--computer <key> [<the shell's own arguments>]`: a window on that Computer, the option FIRST,
///     its key next, then only the shell's own arguments (`--headless`, `--chat <id>`, `--shot …`,
///     as for this Mac's app). The optional `--` and everything after it belong to the helper.
/// From a bundle, and beside a check, the same judge with two more refusals: `connect_request_from`.
#[derive(Debug, PartialEq)]
pub enum ConnectRequest {
    None,
    Window(String),
    Logger(String),
}
const NAMES: [&str; 2] = ["--computer", "--window-log"];
pub fn connect_request(args: &[String]) -> Result<ConnectRequest, String> {
    let shell = args.split(|word| word == "--").next().unwrap_or_default();
    let names = |word: &String| NAMES.iter().any(|name| word == name || word.strip_prefix(name).is_some_and(|rest| rest.starts_with('=')));
    let named: Vec<usize> = shell.iter().enumerate().filter(|(_, word)| names(word)).map(|(at, _)| at).collect();
    let key = || {
        let key = shell.get(1).map(String::as_str).unwrap_or("");
        if crate::computer_hold::is_key(key) {
            Ok(key.to_owned())
        } else {
            Err(format!("a Computer's key is 43 letters, digits, - or _, not «{}»", key.chars().take(60).collect::<String>()))
        }
    };
    match (named.as_slice(), shell.first().map(String::as_str)) {
        ([], _) => Ok(ConnectRequest::None),
        ([0], Some("--window-log")) if args.len() == 2 => key().map(ConnectRequest::Logger),
        ([0], Some("--window-log")) => Err("`--window-log <key>` is the whole command line: nothing more, nothing less".into()),
        ([0], Some("--computer")) => {
            let key = key()?;
            ShellArg::validate(&shell[2..])?;
            Ok(ConnectRequest::Window(key))
        }
        _ => Err("`--computer <key>` comes first, once, with its key next; `--window-log <key>` alone; never both, never as another option's value".into()),
    }
}

/// The gate as main asks it: Connect's judge (`connect_request`), and two refusals more, before
/// anything is opened. A line naming Connect anywhere (after the helper's `--` too) beside a check's
/// `--bundle-check` is refused: a check names no Computer. From a bundle (`packaged`) a line naming
/// Connect anywhere is exactly `--computer <key>` or `--window-log <key>`, nothing more: the shell's
/// own arguments and the helper's switches are a repository's.
pub fn connect_request_from(args: &[String], packaged: bool) -> Result<ConnectRequest, String> {
    let names = |word: &String| NAMES.iter().any(|name| word == name || word.strip_prefix(name).is_some_and(|rest| rest.starts_with('=')));
    let named = args.iter().any(names);
    if named && args.iter().any(|word| word == crate::installation::CHECK_ARGUMENT) {
        return Err("a check names no Computer: `--bundle-check` stands alone".into());
    }
    let request = connect_request(args)?;
    if packaged && named && (args.len() != 2 || request == ConnectRequest::None) {
        return Err("from the app, `--computer <key>` and `--window-log <key>` are the whole command line: nothing more, nothing less".into());
    }
    Ok(request)
}

/// Arguments for the shell's normal window and its checks. Standalone timeline programs have
/// their own entry modes. Their options do not compose with a Computer window.
#[derive(Clone, Copy)]
pub struct ShellArg(&'static str, Operands);

#[derive(Clone, Copy)]
enum Operands {
    None,
    Required(&'static str),
    Optional,
    Timed,
}

impl ShellArg {
    pub const HEADLESS: Self = Self("--headless", Operands::None);
    pub const CHAT: Self = Self("--chat", Operands::Required("id"));
    pub const SHOT: Self = Self("--shot", Operands::Timed);
    pub const INPUT: Self = Self("--input", Operands::Required("script"));
    pub const A11Y: Self = Self("--a11y", Operands::Timed);
    pub const OPEN: Self = Self("--open", Operands::Required("target"));
    pub const MENUS: Self = Self("--menus", Operands::None);
    pub const BENCH: Self = Self("--bench", Operands::Optional);
    pub const BENCH_WAIT: Self = Self("--bench-wait", Operands::None);
    pub const BENCH_OUT: Self = Self("--bench-out", Operands::Required("file"));
    pub const DROP: Self = Self("--drop", Operands::Required("file"));
    pub const KIT: Self = Self("--kit", Operands::Optional);
    pub const MEASURE: Self = Self("--measure", Operands::None);
    pub const FIXTURE: Self = Self("--fixture", Operands::Required("file"));

    const ALL: [Self; 14] = [
        Self::HEADLESS, Self::CHAT, Self::SHOT, Self::INPUT, Self::A11Y, Self::OPEN, Self::MENUS,
        Self::BENCH, Self::BENCH_WAIT, Self::BENCH_OUT, Self::DROP, Self::KIT, Self::MEASURE, Self::FIXTURE,
    ];

    pub fn position(self, args: &[String]) -> Option<usize> {
        args.iter().position(|word| word == self.0)
    }

    pub fn present(self, args: &[String]) -> bool {
        self.position(args).is_some()
    }

    pub fn value(self, args: &[String]) -> Option<&String> {
        let value = args.get(self.position(args)? + 1)?;
        match self.1 {
            Operands::Optional if value.starts_with("--") => None,
            _ => Some(value),
        }
    }

    pub fn timed(self, args: &[String], default: f32) -> Option<(String, f32)> {
        let at = self.position(args)?;
        let output = args.get(at + 1)?.clone();
        let seconds = args.get(at + 2).and_then(|value| value.parse().ok()).unwrap_or(default);
        Some((output, seconds))
    }

    fn validate(mut args: &[String]) -> Result<(), String> {
        while let Some((word, tail)) = args.split_first() {
            let Some(&Self(_, operands)) = Self::ALL.iter().find(|option| word == option.0) else {
                return Err(format!("unknown shell argument «{word}»"));
            };
            let value = |index: usize| tail.get(index).filter(|value| !value.starts_with("--"));
            let required = |name| value(0).ok_or_else(|| format!("{word} needs <{name}>"));
            let count = match operands {
                Operands::None => 0,
                Operands::Required(name) => {
                    required(name)?;
                    1
                }
                Operands::Optional => usize::from(value(0).is_some()),
                Operands::Timed => {
                    required("file")?;
                    if let Some(seconds) = value(1) {
                        seconds.parse::<f32>().map_err(|_| format!("{word} needs a number of seconds, not «{seconds}»"))?;
                        2
                    } else {
                        1
                    }
                }
            };
            args = &tail[count..];
        }
        Ok(())
    }
}

/// A window on another Computer, opened by its one door: the argument `--computer <key>`, the same
/// from a repository and from a bundle (docs/connect.md, «Aprire un Computer»). The key is the
/// pairing's file name without `.json`; both paths come from this shell's OWN data folder, the same
/// as this Mac's app's (`app_data_dir`): the pairing `<data>/connect/computers/<key>.json` and the
/// window's folder `<data>/computers/<key>/`, opened, checked and HELD by one function
/// (computer_hold.rs `open_window`: descriptors, no link at any level, the use lock). Nothing from
/// outside names them: `CADREGA_COMPUTER` is not read, and the window's folder never comes from
/// `CADREGA_DATA_DIR`. The shell tells its own helper which Computer it is (`CADREGA_COMPUTER`,
/// `CADREGA_DATA_DIR`, `CADREGA_WINDOW_FOLDER_ID`: helper.rs).
static WINDOW_ON: std::sync::OnceLock<Option<std::sync::Arc<crate::computer_hold::Window>>> = std::sync::OnceLock::new();

/// The door, opened once, first thing (main.rs), for the window on `key`: why it cannot open, if it
/// cannot. The shell then ends with the refusal's status (2 or 3): never as this Mac's own app.
pub fn open_door(key: &str) -> Result<(), crate::computer_hold::Refusal> {
    let window = window_for(key)?;
    let _ = WINDOW_ON.set(Some(std::sync::Arc::new(window)));
    Ok(())
}

/// The window on the Computer of `key`, by the door's rule, in this shell's own data folder (the
/// logger takes its key the same way).
pub fn window_for(key: &str) -> Result<crate::computer_hold::Window, crate::computer_hold::Refusal> {
    crate::computer_hold::open_window(&app_data_dir(), key)
}

/// The window this process is, as its door opened and holds it.
pub fn window() -> Option<&'static crate::computer_hold::Window> {
    WINDOW_ON.get().and_then(Option::as_deref)
}

/// The same window, shared with what starts on it (its helper, its core, its drafts).
pub fn shared_window() -> Option<std::sync::Arc<crate::computer_hold::Window>> {
    WINDOW_ON.get().and_then(Option::clone)
}

/// The key of the Computer this window shows, if it is one.
pub fn window_key() -> Option<String> {
    window().map(|window| window.key.clone())
}

/// Whether the core outlives the shell (docs/connect.md): `CADREGA_CORE_RESIDENT=1`, off by
/// default. «Raggiungibile» (Settings › Computer) does not make it so: a Mac is reachable while
/// Cadrega is open on it, its Connect host a child of this core (packages/core/src/connect-host.ts).
pub fn resident() -> bool {
    std::env::var("CADREGA_CORE_RESIDENT").as_deref() == Ok("1")
}

/// The name shown for the Computer this window shows, read once from the pairing its door holds
/// (computer_hold.rs `said_name`): where the window says «Cadrega», so that a window on another Mac is
/// never taken for this Mac's own. The pairing's name if it keeps the one rule; else what `shown_name`
/// makes of it (one line, cut at 64), else «un altro Computer»: a window on a Computer always says so.
/// None only for this Mac's own window.
pub fn computer_name() -> Option<&'static str> {
    static NAME: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    NAME.get_or_init(|| window().map(|window| name_of_computer(window.said_name.as_deref()))).as_deref()
}

/// A window's title: «Cadrega» for this Mac's own, «Cadrega — <name>» for a window on a Computer.
pub fn title(computer: Option<&str>) -> String {
    // The app's name: the bundle's (Cadrega 3), «Cadrega» from a repository.
    let app = crate::app::name();
    computer.map_or_else(|| app.to_owned(), |name| format!("{app} — {name}"))
}

/// What a window on a Computer is called when its pairing says no name that can be shown.
#[cfg(test)]
pub const OTHER_COMPUTER: &str = "un altro Computer";
pub fn other_computer() -> &'static str { cadrega_i18n::t("shell.header.anotherComputer") }

/// The name shown for a Computer whose pairing says `said`: never empty, never this Mac's «Cadrega».
pub fn name_of_computer(said: Option<&str>) -> String {
    shown_name(said.unwrap_or(""), other_computer())
}

// The ONE rule for a computer's name lives in packages/contracts/src/computers.ts (`NAME_MAX`,
// `FORMAT_CHARACTERS`, `computerName`, `shownName`); what follows is its copy, tied to it by the shared
// vectors in packages/contracts/src/fixtures/name-vectors.json (read here, `the_name_rule_is_the_one_of_
// the_contracts`, and by packages/contracts/src/name-vectors.test.ts). Change both, and the vectors.

/// The most code points a name has, once trimmed.
pub const NAME_MAX: usize = 64;

/// The format characters a name never has, copied verbatim from computers.ts `FORMAT_CHARACTERS`
/// (the bidirectional marks among them).
const FORMAT_CHARACTERS: [(u32, u32); 21] = [
    (0xad, 0xad),
    (0x600, 0x605),
    (0x61c, 0x61c),
    (0x6dd, 0x6dd),
    (0x70f, 0x70f),
    (0x890, 0x891),
    (0x8e2, 0x8e2),
    (0x180e, 0x180e),
    (0x200b, 0x200f),
    (0x202a, 0x202e),
    (0x2060, 0x2064),
    (0x2066, 0x206f),
    (0xfeff, 0xfeff),
    (0xfff9, 0xfffb),
    (0x110bd, 0x110bd),
    (0x110cd, 0x110cd),
    (0x13430, 0x1343f),
    (0x1bca0, 0x1bca3),
    (0x1d173, 0x1d17a),
    (0xe0001, 0xe0001),
    (0xe0020, 0xe007f),
];

/// A character a name never has: a control character (Cc), a format character of the list, the line
/// or paragraph separator. (A lone surrogate, refused too by computers.ts, is never in a Rust string.)
fn not_in_a_name(c: char) -> bool {
    c.is_control() || c == '\u{2028}' || c == '\u{2029}' || FORMAT_CHARACTERS.iter().any(|&(from, to)| (from..=to).contains(&(c as u32)))
}

/// What JavaScript's `trim` and `\s` take for a space (WhiteSpace and LineTerminator), which is not
/// Rust's `char::is_whitespace`: U+FEFF is one, U+0085 is not.
fn js_space(c: char) -> bool {
    matches!(c as u32, 0x09..=0x0d | 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}

/// computers.ts `computerName`: the name trimmed, if it has 1 to 64 code points and none a name never has.
pub fn computer_name_of(text: &str) -> Option<String> {
    let name = text.trim_matches(js_space);
    let length = name.chars().count();
    ((1..=NAME_MAX).contains(&length) && !name.chars().any(not_in_a_name)).then(|| name.to_owned())
}

/// computers.ts `shownName`: a name someone else said, on one line (each character a name never has
/// made a space, each run of spaces one), cut at 64 code points; `fallback` if nothing is left.
pub fn shown_name(text: &str, fallback: &str) -> String {
    let mut line = String::with_capacity(text.len());
    let mut space = false;
    for c in text.chars().map(|c| if not_in_a_name(c) { ' ' } else { c }) {
        if js_space(c) {
            space = true;
            continue;
        }
        if space && !line.is_empty() {
            line.push(' ');
        }
        space = false;
        line.push(c);
    }
    let cut: String = line.chars().take(NAME_MAX).collect();
    computer_name_of(&cut).unwrap_or_else(|| fallback.to_owned())
}

/// What a resident core writes in `core.json` once it is up (packages/core/src/resident.ts):
/// a hint of where it runs. Trusted only for the process the system says holds the folder's
/// lock, and once that core answers with its token.
#[derive(Clone, Debug, Deserialize)]
struct Record {
    pid: u32,
    /// The process holding the folder's lock for that core: its keeper (resident.ts).
    #[serde(rename = "lockHolder")]
    lock_holder: Option<u32>,
    #[serde(rename = "dataDir")]
    data_dir: Option<PathBuf>,
    url: String,
    token: String,
    link: Option<Link>,
    build: Option<String>,
}

impl Record {
    fn read(data: &Path) -> Option<Record> {
        serde_json::from_slice(&std::fs::read(data.join("core.json")).ok()?).ok()
    }

    /// It is the record of the core that holds this folder: the lock's holder, and this folder
    /// (a record copied with a folder names the folder it came from).
    fn holds(&self, data: &Path, holder: u32) -> bool {
        self.lock_holder.unwrap_or(self.pid) == holder && self.data_dir.as_deref().zip(std::fs::canonicalize(data).ok()).is_some_and(|(said, real)| said == real)
    }

    /// The process at `self.pid` is this folder's core, proven three ways that must agree: the pid
    /// is one a signal can name (2 to i32::MAX: never 0, -1 or a group), the system says it is the
    /// parent of the lock's holder (its keeper, which only the core starts), and the core at the
    /// record's address answers a fresh nonce with HMAC-SHA256(token, nonce, folder, pid) naming
    /// this folder and this pid (packages/core/src/connect-proof.ts). A pid only a file names is
    /// never signalled, nor trusted.
    fn is_core(&self, data: &Path, holder: u32) -> bool {
        signalable(self.pid).is_some() && parent_of(holder) == Some(self.pid) && self.proves(data)
    }

    /// The core proves it holds the token, for this folder and this pid, within five seconds.
    fn proves(&self, data: &Path) -> bool {
        use std::io::{Read, Write};
        let Ok(endpoint) = Endpoint::new(&self.url, &self.token) else { return false };
        let Ok(folder) = std::fs::canonicalize(data) else { return false };
        let folder = folder.to_string_lossy().to_string();
        let nonce = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
        let address = std::net::SocketAddr::from(([127, 0, 0, 1], endpoint.port()));
        let wait = Duration::from_secs(5);
        let Ok(mut stream) = std::net::TcpStream::connect_timeout(&address, wait) else { return false };
        let _ = stream.set_read_timeout(Some(wait));
        let _ = stream.set_write_timeout(Some(wait));
        let request = format!("GET /connect-proof?nonce={nonce} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", endpoint.port());
        let mut answer = Vec::new();
        if stream.write_all(request.as_bytes()).is_err() || stream.take(16 * 1024).read_to_end(&mut answer).is_err() {
            return false;
        }
        let text = String::from_utf8_lossy(&answer);
        let Some((head, body)) = text.split_once("\r\n\r\n") else { return false };
        if !head.starts_with("HTTP/1.1 200") {
            return false;
        }
        // Node answers in chunks unless it knows the length.
        let body = if head.to_ascii_lowercase().contains("transfer-encoding: chunked") { unchunk(body) } else { Some(body.to_string()) };
        let Some(body) = body else { return false };
        let Ok(said) = serde_json::from_str::<serde_json::Value>(body.trim()) else { return false };
        let expected = hmac_sha256(self.token.as_bytes(), format!("cadrega-connect-proof\n{nonce}\n{folder}\n{}", self.pid).as_bytes());
        let expected: String = expected.iter().map(|b| format!("{b:02x}")).collect();
        said["pid"].as_u64() == Some(u64::from(self.pid)) && said["dataDir"].as_str() == Some(folder.as_str()) && said["proof"].as_str() == Some(expected.as_str())
    }
}

/// A chunked HTTP body made whole (RFC 9112 §7.1), or none if it is not one.
fn unchunk(mut rest: &str) -> Option<String> {
    let mut whole = String::new();
    loop {
        let (line, after) = rest.split_once("\r\n")?;
        let size = usize::from_str_radix(line.split(';').next()?.trim(), 16).ok()?;
        if size == 0 {
            return Some(whole);
        }
        whole.push_str(after.get(..size)?);
        rest = after.get(size..)?.strip_prefix("\r\n")?;
    }
}

/// A pid a signal may name: 2 to i32::MAX. 0 is the group, -1 every process, 1 launchd.
fn signalable(pid: u32) -> Option<libc::pid_t> {
    libc::pid_t::try_from(pid).ok().filter(|&p| p >= 2)
}

/// The parent of a process, as the system says (ps: the same on macOS and Linux).
fn parent_of(pid: u32) -> Option<u32> {
    signalable(pid)?;
    let out = Command::new("ps").args(["-o", "ppid=", "-p", &pid.to_string()]).stderr(Stdio::null()).output().ok()?;
    String::from_utf8_lossy(&out.stdout).trim().parse().ok()
}

/// HMAC-SHA256 (RFC 2104), as the core's connect-proof makes it.
fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut block = [0u8; 64];
    if key.len() > 64 {
        block[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        block[..key.len()].copy_from_slice(key);
    }
    let mut inner = Sha256::new();
    inner.update(block.map(|b| b ^ 0x36));
    inner.update(message);
    let mut outer = Sha256::new();
    outer.update(block.map(|b| b ^ 0x5c));
    outer.update(inner.finalize());
    outer.finalize().into()
}

/// The build of the core this shell would start: the bundle's bytes, as the core says its own
/// (`buildOf` in resident.ts).
fn build_of(bundle: &Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(std::fs::read(bundle).ok()?);
    Some(digest.iter().take(8).map(|b| format!("{b:02x}")).collect())
}

/// The process holding the folder's core lock, as the system says (`fcntl(F_GETLK)`): the core
/// that is the folder's, whatever any file says.
fn lock_holder(data: &Path) -> Option<u32> {
    use std::os::fd::AsRawFd;
    let file = std::fs::OpenOptions::new().read(true).write(true).open(data.join(".locks").join("core.lock")).ok()?;
    let mut lock: libc::flock = unsafe { std::mem::zeroed() };
    lock.l_type = libc::F_WRLCK as libc::c_short;
    lock.l_whence = libc::SEEK_SET as libc::c_short;
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETLK, &mut lock as *mut libc::flock) } != 0 || lock.l_type == libc::F_UNLCK as libc::c_short {
        return None;
    }
    u32::try_from(lock.l_pid).ok().filter(|&pid| pid > 0)
}

/// A process with that id runs (one of another user's counts: it is there).
fn alive(pid: u32) -> bool {
    let Some(pid) = signalable(pid) else { return false };
    (unsafe { libc::kill(pid, 0) } == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM))
}

/// The resident core's output, in the data folder: no shell reads it, and a pipe to a shell
/// that went would fail its writes.
fn log(data: &Path) -> Stdio {
    let path = data.join("core.log");
    if std::fs::metadata(&path).is_ok_and(|m| m.len() > 8 << 20) {
        let _ = std::fs::rename(&path, data.join("core.log.1"));
    }
    // Its ready line holds the core's token: the owner's alone, as core.json is.
    match std::fs::OpenOptions::new().create(true).append(true).mode(0o600).open(&path) {
        Ok(file) => {
            // One made before, with other rights, is made the owner's alone too.
            let _ = file.set_permissions(<std::fs::Permissions as std::os::unix::fs::PermissionsExt>::from_mode(0o600));
            Stdio::from(file)
        }
        Err(_) => Stdio::null(),
    }
}

/// This Mac's app's data: what installation.rs decided (a bundle's own folder, a check's in its
/// private folder, or what a repository's run names: `CADREGA_DATA_DIR`, else `Application
/// Support/Cadrega 3`). One place decides; the door and everything else ask it.
pub fn app_data_dir() -> PathBuf {
    crate::installation::layout().data.clone()
}

/// The folders the shell names for the core: a bundle's Bots' and chats' (installation.rs);
/// from a repository none, and the core's defaults stand.
pub fn own_folders() -> Vec<(&'static str, PathBuf)> {
    crate::installation::layout().folders.clone()
}

/// Where the data is: for a window on another Computer, its window's folder (`<app data>/computers/
/// <key>`: its browser profile, its consents, its window state, its own single-instance lock), named
/// by the Computer's pinned key; else this Mac's app's data.
pub fn data_dir() -> Option<PathBuf> {
    match window() {
        Some(window) => window.folder_unchanged().then(|| window.folder.clone()),
        None => Some(app_data_dir()),
    }
}

/// The parent leaves all of its flags alone. Only in the forked child, mark every descriptor
/// above stdio close-on-exec except the pairing, including descriptors opened by other threads.
fn inherit_pairing(command: &mut Command, pairing: RawFd) -> std::io::Result<()> {
    use std::io::Error;

    let ceiling = descriptor_ceiling()?;
    unsafe {
        command.pre_exec(move || {
            for fd in 3..ceiling {
                if fd != pairing && libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) == -1 {
                    let error = Error::last_os_error();
                    if error.raw_os_error() != Some(libc::EBADF) {
                        return Err(error);
                    }
                }
            }
            if libc::fcntl(pairing, libc::F_SETFD, 0) == -1 {
                return Err(Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok(())
}

/// Every descriptor a process may hold, as the kernel counts them (`kern.maxfilesperproc`): a pass
/// that marks descriptors close-on-exec goes this far, never only to the soft limit, above which a
/// descriptor opened before the limit was lowered is still open.
fn descriptor_ceiling() -> std::io::Result<libc::c_int> {
    let mut ceiling: libc::c_int = 0;
    let mut size = std::mem::size_of_val(&ceiling);
    if unsafe { libc::sysctlbyname(c"kern.maxfilesperproc".as_ptr(), (&mut ceiling as *mut libc::c_int).cast(), &mut size, std::ptr::null_mut(), 0) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(ceiling)
}

impl Core {
    pub fn check_child(&self) -> Option<crate::shield_control::ChildHandle> {
        (!self.resident).then(|| self.child.clone())
    }

    /// Starts the core from the repository at `root` with the selected runtime, in the
    /// environment the shell starts its processes with (env.rs); `ready` hears it once it
    /// is up, `stopped` if it ends without the shell asking.
    pub fn start(
        root: &Path,
        runtime: &NodeRuntime,
        environment: &crate::env::Environment,
        ready: impl FnOnce(Ready) + Send + 'static,
        stopped: impl FnOnce(Option<i32>) + Send + 'static,
    ) -> Option<Core> {
        Self::start_for(shared_window(), None, root, runtime, environment, crate::platform::keychain::Road::policy(&[]), ready, stopped)
    }

    /// The same start for the Computer named, whatever this process itself is: this Mac's own
    /// core (`None`), or the Connect client of a Computer whose window folder is held (`Some`).
    /// With `client`, that Computer's client is the single window's helper's (P1a,
    /// computer_helpers.rs): its door admits only the helper's table (`--helper`), its secret is
    /// stdin's first line, never an argument, and it asks the port it had before.
    pub fn start_for(
        computer: Option<std::sync::Arc<crate::computer_hold::Window>>,
        client: Option<crate::computer_helpers::ClientStart>,
        root: &Path,
        runtime: &NodeRuntime,
        environment: &crate::env::Environment,
        keychain: crate::platform::keychain::Road,
        ready: impl FnOnce(Ready) + Send + 'static,
        stopped: impl FnOnce(Option<i32>) + Send + 'static,
    ) -> Option<Core> {
        if resident() && computer.is_none() {
            return Some(Core::resident(root, runtime, environment, keychain, ready, stopped));
        }
        let mut command = runtime.command();
        // Resident or not is the shell's to say (`resident()` above), whatever the login
        // environment holds.
        // One of Cadrega's own: the shell's environment, in the home folder, without anyone's
        // bootstrap options (installation.rs). It closes no descriptor: the client's pairing
        // (`inherit_pairing`) reaches it alone.
        environment.apply(&mut command);
        command.env_remove("CADREGA_CORE_RESIDENT");
        if crate::shield::enabled() {
            command.env("CADREGA_CHECK_CORE", "1")
                .arg("--require").arg(root.join("dist/core/check-core.cjs"));
        }
        let mut pairing = None;
        let link = match computer.as_deref() {
            // Its link is its own (a socket it makes and removes), and the core is elsewhere.
            Some(window) => {
                if !window.folder_unchanged() {
                    eprintln!("computer: this window's folder changed since it opened; its client does not start");
                    return None;
                }
                let file = window.verified_pairing().map_err(|error| {
                    eprintln!("computer: {} no longer leads to the pairing held ({error}); its client does not start", window.pairing.display());
                }).ok()?;
                let fd = file.as_raw_fd();
                inherit_pairing(&mut command, fd).map_err(|error| eprintln!("computer: could not pass the pairing to the client: {error}")).ok()?;
                match &client {
                    // stdin's end still ends it; its first line is the door's secret.
                    Some(client) => {
                        command.arg(root.join("dist/connect/connect.mjs")).args(crate::computer_helpers::client_args(&window.pairing, fd, client.port, &client.window));
                    }
                    None => {
                        command.arg(root.join("dist/connect/connect.mjs")).arg("client").arg("--computer").arg(&window.pairing)
                            .arg("--computer-fd").arg(fd.to_string()).arg("--until-stdin-ends");
                    }
                }
                pairing = Some(file);
                PathBuf::new()
            }
            None => {
                // In this shell's own temporary folder, a name nothing else wrote (installation.rs
                // `own_socket`); the core binds it and nothing removes a name first.
                let Ok(link) = crate::installation::own_socket("core").map_err(|error| eprintln!("core: could not start: {error}")) else { return None };
                command
                    .arg(root.join("dist/core/core.mjs"))
                    .arg("--native-wallet")
                    .env("CADREGA_DESKTOP_BROWSER", "1")
                    .env("CADREGA_DATA_DIR", app_data_dir())
                    .env("CADREGA_SYSTEM_LOCALES", cadrega_i18n::system_locales().join(","))
                    .envs(own_folders())
                    .env("CADREGA_DESKTOP_LINK", &link);
                // A check asks no provider anything (installation.rs), by its own rule.
                if crate::installation::layout().check {
                    command.env("CADREGA_USAGE", "0").env("CADREGA_PULL_REQUESTS", "0").env("CADREGA_PROVIDER_VERSIONS", "0");
                }
                link
            }
        };
        // The person's environment, as data for the person's processes, on a private descriptor
        // (env.rs, installation.rs `private_channel`): to this Mac's core alone, never a check's,
        // never a window's client.
        let channel = (computer.is_none() && !crate::shield::enabled() && !crate::installation::layout().check).then(|| channel_for(&mut command, environment)).flatten();
        let spawned = command.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn();
        let mut child = spawned.map_err(|error| eprintln!("core: could not start: {error}")).ok()?;
        send(channel);
        drop(pairing);
        let mut stdin = child.stdin.take();
        // The single window's helper's client: its door's secret, on its stdin first, the pipe
        // kept open after (its end is the client's).
        if let (Some(client), Some(pipe)) = (&client, stdin.as_mut()) {
            use std::io::Write;
            if pipe.write_all(client.secret_line.as_bytes()).and_then(|_| pipe.flush()).is_err() {
                eprintln!("computer helper: the client's secret could not be given; it ends");
            }
        }
        let stopping = Arc::new(AtomicBool::new(false));
        let wallet_stop = stopping.clone();
        let core_pid = child.id();
        let stdout = child.stdout.take();
        // What the core prints goes on to the shell's own output; the line that says it is
        // up is the shell's.
        // The single window's helper's client says its door's requests in flight (computer_helpers.rs).
        let door = client.as_ref().map(|client| client.door.clone());
        if let Some(stdout) = stdout {
            std::thread::spawn(move || {
                let mut ready = Some(ready);
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    if door.as_ref().is_some_and(|door| door.heard(&line)) {
                        continue;
                    }
                    match Ready::parse(&line) {
                        Some(said) if ready.is_some() => {
                            // Never in the person's log, whoever prints it.
                            crate::installation::log::secret(&said.token);
                            crate::installation::log::secret(&said.link.token);
                            if computer.is_none() {
                                crate::wallet_bridge::attach(said.link.clone(), core_pid, wallet_stop.clone(), keychain);
                            }
                            (ready.take().unwrap())(said)
                        }
                        _ => println!("{line}"),
                    }
                }
            });
        }
        let child = Arc::new(Mutex::new(Some(child)));
        let (watched, asked) = (child.clone(), stopping.clone());
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_millis(200));
                let mut held = watched.lock().unwrap();
                let Some(child) = held.as_mut() else { return };
                if let Ok(Some(status)) = child.try_wait() {
                    held.take();
                    drop(held);
                    if !asked.load(Ordering::SeqCst) {
                        stopped(status.code());
                    }
                    return;
                }
            }
        });
        Some(Core { quit_deadline: None, child, stdin, stopping, link, resident: false })
    }

    /// Attaches to the core that holds the data folder, or starts one that outlives the shell.
    /// The core's own lock decides which core holds the folder (resident.ts); here it is only
    /// found, or started and waited for.
    fn resident(
        root: &Path,
        runtime: &NodeRuntime,
        environment: &crate::env::Environment,
        keychain: crate::platform::keychain::Road,
        ready: impl FnOnce(Ready) + Send + 'static,
        stopped: impl FnOnce(Option<i32>) + Send + 'static,
    ) -> Core {
        let child: Arc<Mutex<Option<Child>>> = Arc::default();
        let stopping = Arc::new(AtomicBool::new(false));
        let (spawned, asked) = (child.clone(), stopping.clone());
        let (root, runtime, environment) = (root.to_path_buf(), runtime.clone(), environment.clone());
        std::thread::spawn(move || {
            let data = app_data_dir();
            let bundle = root.join("dist/core/core.mjs");
            let ours = build_of(&bundle);
            // Started at most three times: a core that goes at once, again and again, is not
            // waited for forever.
            let mut starts = 0;
            // Since when a holder that does not answer has been waited for.
            let mut silent: Option<Instant> = None;
            let record = loop {
                if asked.load(Ordering::SeqCst) {
                    return;
                }
                // Ours, started here and gone: said why, unless the folder was taken (73), which
                // is waited for as any holder.
                let exited = spawned.lock().unwrap().as_mut().and_then(|c| c.try_wait().ok().flatten());
                if let Some(status) = exited {
                    spawned.lock().unwrap().take();
                    if status.code() != Some(73) {
                        eprintln!("core: ended before it was up ({status})");
                        return stopped(status.code());
                    }
                }
                let running = spawned.lock().unwrap().is_some();
                match lock_holder(&data) {
                    Some(holder) => {
                        let found = Record::read(&data).filter(|r| r.holds(&data, holder) && r.is_core(&data, holder));
                        match found {
                            // Another build than this shell's (an update): it is stopped, and one
                            // of this build started once it has let go of the folder.
                            Some(record) if record.build.is_some() && record.build != ours => {
                                eprintln!("core: the one running (pid {}) is another build; stopping it", record.pid);
                                // is_core proved this pid is the folder's core and in range.
                                if let Some(pid) = signalable(record.pid) {
                                    unsafe { libc::kill(pid, libc::SIGTERM) };
                                }
                                silent = None;
                            }
                            Some(record) => {
                                // The holder is the core's keeper (resident.ts); the core is the record's pid.
                                let mine = spawned.lock().unwrap().as_ref().map(Child::id);
                                if mine == Some(record.pid) {
                                    eprintln!("core: started resident (pid {})", record.pid);
                                } else {
                                    eprintln!("core: attached to the one running (pid {})", record.pid);
                                    // One started here that found the folder taken goes by itself
                                    // (73); it is reaped apart, and is not the core watched below.
                                    if let Some(mut other) = spawned.lock().unwrap().take() {
                                        std::thread::spawn(move || {
                                            let _ = other.wait();
                                        });
                                    }
                                }
                                break record;
                            }
                            // Holding the folder and not answering: starting, closing, or hung.
                            // Ours is waited for as long as it lives; another a minute.
                            None if !running && silent.get_or_insert_with(Instant::now).elapsed() > Duration::from_secs(60) => {
                                eprintln!("core: pid {holder} holds {} and does not answer; stop it to go on", data.display());
                                return stopped(None);
                            }
                            None => {}
                        }
                    }
                    None if !running => {
                        if starts == 3 {
                            eprintln!("core: started three times, never up");
                            return stopped(None);
                        }
                        starts += 1;
                        silent = None;
                        match start_resident(&runtime, &bundle, &environment, &data) {
                            Ok(child) => *spawned.lock().unwrap() = Some(child),
                            Err(error) => {
                                eprintln!("core: could not start: {error}");
                                return stopped(None);
                            }
                        }
                    }
                    // Ours, not holding the folder yet.
                    None => {}
                }
                std::thread::sleep(Duration::from_millis(100));
            };
            let Some(link) = record.link.clone() else {
                eprintln!("core: the one running (pid {}) has no desktop link, which the helper needs", record.pid);
                return stopped(None);
            };
            crate::wallet_bridge::attach(link.clone(), record.pid, asked.clone(), keychain);
            ready(Ready { url: record.url.clone(), token: record.token.clone(), link });
            // Watched until it goes, or the shell does.
            loop {
                std::thread::sleep(Duration::from_millis(200));
                if asked.load(Ordering::SeqCst) {
                    return;
                }
                let gone = match spawned.lock().unwrap().as_mut() {
                    Some(child) => child.try_wait().ok().flatten().map(|status| status.code()),
                    None => (!alive(record.pid)).then_some(None),
                };
                if let Some(code) = gone {
                    if !asked.load(Ordering::SeqCst) {
                        stopped(code);
                    }
                    return;
                }
            }
        });
        Core { quit_deadline: None, child, stdin: None, stopping, link: PathBuf::new(), resident: true }
    }
}

/// A resident core, in a session of its own (`setsid`): no hangup or signal meant for the shell
/// reaches it, it inherits none of the shell's descriptors but its output, and it is told it is
/// resident here alone (the login environment may say anything).
fn start_resident(runtime: &NodeRuntime, bundle: &Path, environment: &crate::env::Environment, data: &Path) -> std::io::Result<Child> {
    // It outlives this shell, so its link is not in the shell's own folder: a random name in the
    // temporary folder, which no other process wrote (the core's bind fails on one that is there),
    // removed by the core when it closes.
    let link = std::env::temp_dir().join(format!("cadrega-core-{}.sock", crate::installation::private::random()?));
    let mut command = runtime.command();
    environment.apply(&mut command);
    command
        .arg(bundle)
        .arg("--native-wallet")
        .env("CADREGA_DESKTOP_BROWSER", "1")
        .env("CADREGA_DATA_DIR", data)
        .env("CADREGA_SYSTEM_LOCALES", cadrega_i18n::system_locales().join(","))
        .envs(own_folders())
        .env("CADREGA_DESKTOP_LINK", &link)
        .env("CADREGA_CORE_RESIDENT", "1")
        .env_remove("CADREGA_COMPUTER")
        .stdin(Stdio::null())
        .stdout(log(data))
        .stderr(log(data));
    // Read before the fork: only async-signal-safe calls after it. The kernel's ceiling, as for a
    // window's pairing (`descriptor_ceiling`): the soft limit may have been lowered with descriptors
    // above it still open.
    let descriptors = {
        descriptor_ceiling().unwrap_or(65_536)
    };
    unsafe {
        command.pre_exec(move || {
            libc::setsid();
            // What the shell had open (its sockets, the helper's pipes) would live as long as the
            // core: closed at exec. Rust's own pipe for exec errors is close-on-exec already; the
            // person's channel is opened again on purpose by its own hook, which runs after this one.
            for fd in 3..descriptors {
                libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC);
            }
            Ok(())
        });
    }
    // After the descriptors above are closed on exec: the person's channel stays open for it.
    let channel = channel_for(&mut command, environment);
    let spawned = command.spawn();
    send(channel);
    spawned
}

/// The person's environment readied for a core: its private descriptor (installation.rs
/// `private_channel`) and what goes on it.
type Channel = (std::io::PipeReader, std::io::PipeWriter, String);

fn channel_for(command: &mut Command, environment: &crate::env::Environment) -> Option<Channel> {
    match crate::installation::private_channel(command) {
        Ok((reader, writer)) => Some((reader, writer, environment.person_json())),
        Err(error) => {
            eprintln!("core: the person's environment cannot be handed over ({error}); the person's processes start with the core's own");
            None
        }
    }
}

/// The shell's end of the read side goes (the core holds its own), and the payload is written by
/// a thread of its own, then the write side closes: the core reads it to its end at its start.
fn send(channel: Option<Channel>) {
    let Some((reader, mut writer, payload)) = channel else { return };
    drop(reader);
    std::thread::spawn(move || {
        let _ = std::io::Write::write_all(&mut writer, payload.as_bytes());
    });
}

#[cfg(test)]
impl Core {
    pub(super) fn for_quit_check(child: Arc<Mutex<Option<Child>>>) -> Self {
        let stdin = child.lock().unwrap().as_mut().unwrap().stdin.take();
        Self { quit_deadline: None, child, stdin, stopping: Arc::default(), link: PathBuf::new(), resident: false }
    }
}

impl Drop for Core {
    fn drop(&mut self) {
        self.stopping.store(true, Ordering::SeqCst);
        // A resident core stays for the next window, with its link.
        if self.resident {
            return;
        }
        // The helper has acknowledged its saves or reported them. Give the core the
        // same endpoint, with time to print its outstanding work before a forced end.
        use std::io::Write;
        let deadline = self.quit_deadline.unwrap_or_else(crate::quit::Deadline::new);
        if let Some(mut input) = self.stdin.take() {
            let _ = writeln!(input, "close-in {}", deadline.core_notice().saturating_duration_since(Instant::now()).as_millis());
        }
        while Instant::now() < deadline.end {
            if self.child.lock().unwrap().as_mut().is_none_or(|c| matches!(c.try_wait(), Ok(Some(_)))) {
                break;
            }
            std::thread::sleep(Duration::from_millis(20).min(deadline.end.saturating_duration_since(Instant::now())));
        }
        if let Some(child) = self.child.lock().unwrap().as_mut()
            && !matches!(child.try_wait(), Ok(Some(_))) {
            eprintln!("quit: core did not confirm archive close before the shell deadline");
            let _ = child.kill();
        }
        if !self.link.as_os_str().is_empty() {
            crate::installation::remove_own_socket(&self.link);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_pairing_descriptor_is_inherited_beyond_stdio() {
        let file = std::fs::File::open("/dev/null").unwrap();
        let pairing = file.as_raw_fd();
        let extra = unsafe { libc::fcntl(pairing, libc::F_DUPFD_CLOEXEC, 100) };
        assert!(extra >= 100);
        use std::os::fd::{FromRawFd, OwnedFd};
        let extra = unsafe { OwnedFd::from_raw_fd(extra) };
        let other = extra.as_raw_fd();
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "test -c /dev/fd/$1 && test ! -e /dev/fd/$2", "check", &pairing.to_string(), &other.to_string()]);
        // Simulate a library with a non-CLOEXEC descriptor, only in the child used by this test.
        unsafe {
            command.pre_exec(move || {
                if libc::fcntl(other, libc::F_SETFD, 0) == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }
        inherit_pairing(&mut command, pairing).unwrap();
        assert!(command.status().unwrap().success());
        assert_eq!(unsafe { libc::fcntl(pairing, libc::F_GETFD) } & libc::FD_CLOEXEC, libc::FD_CLOEXEC);
    }

    // The ONE rule for names, tied to computers.ts by the vectors its own test reads too
    // (packages/contracts/src/name-vectors.test.ts): the same verdict, the same shown form.
    #[test]
    fn the_name_rule_is_the_one_of_the_contracts() {
        let doc: serde_json::Value = serde_json::from_str(include_str!("../../../packages/contracts/src/fixtures/name-vectors.json")).unwrap();
        let fallback = doc["fallback"].as_str().unwrap();
        assert_eq!(fallback, OTHER_COMPUTER);
        let vectors = doc["vectors"].as_array().unwrap();
        assert!(vectors.len() >= 30, "{}", vectors.len());
        for vector in vectors {
            let (why, name) = (vector["why"].as_str().unwrap(), vector["name"].as_str().unwrap());
            let valid = vector["valid"].as_str().map(str::to_owned);
            let shown = vector["shown"].as_str().unwrap();
            assert_eq!(computer_name_of(name), valid, "{why}");
            assert_eq!(shown_name(name, fallback), shown, "{why}");
            // The title uses the same display name as Settings.
            let title = title(Some(&name_of_computer(Some(name))));
            assert_eq!(title, format!("Cadrega — {shown}"), "{why}");
            assert_ne!(title, "Cadrega", "{why}");
        }
        // Her alias of 65 characters (eighth-door.rs:29): refused as a name, still its first 64 in the title.
        assert_eq!(title(Some(&name_of_computer(Some(&"A".repeat(65))))), format!("Cadrega — {}", "A".repeat(64)));
    }

    #[test]
    fn a_window_on_a_computer_always_says_it_is_another_computer() {
        for said in [None, Some(""), Some("   "), Some("\u{202e}"), Some("\u{2028}\n\t")] {
            assert_eq!(title(Some(&name_of_computer(said))), "Cadrega — un altro Computer", "{said:?}");
        }
        assert_eq!(title(Some(&name_of_computer(Some("  Mac mini ")))), "Cadrega — Mac mini");
        assert_eq!(title(Some(&name_of_computer(Some("Mac\u{202e}inim")))), "Cadrega — Mac inim");
        // This Mac's own window, and only it, is plain «Cadrega».
        assert_eq!(title(None), "Cadrega");
    }

    // From GPT-6 Astra's second review (S8, review-tests/second-signal.rs): a record with the right
    // keeper, folder and endpoint but a pid of u32::MAX (-1 for kill) was accepted for a signal on a
    // build change. Adapted to the proof the shell now asks: a range, the keeper's parent, an HMAC.
    fn proof_server(token: &'static str, folder: String, pid: u32) -> String {
        use std::io::{Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in server.incoming().take(4) {
                let Ok(mut socket) = stream else { continue };
                let mut bytes = [0u8; 4096];
                let n = socket.read(&mut bytes).unwrap_or(0);
                let text = String::from_utf8_lossy(&bytes[..n]).to_string();
                let nonce = text.split("nonce=").nth(1).and_then(|r| r.split(' ').next()).unwrap_or("").to_string();
                let proof: String = hmac_sha256(token.as_bytes(), format!("cadrega-connect-proof\n{nonce}\n{folder}\n{pid}").as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
                let body = serde_json::json!({ "proof": proof, "dataDir": folder, "pid": pid }).to_string();
                // Chunked, as Node answers it.
                let _ = socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n{body}\r\n0\r\n\r\n", body.len()).as_bytes());
            }
        });
        format!("http://127.0.0.1:{port}")
    }

    #[test]
    fn a_signal_goes_only_to_a_pid_proven_to_be_the_folders_core() {
        let dir = std::env::temp_dir().join(format!("cadrega-signal-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let folder = std::fs::canonicalize(&dir).unwrap().to_string_lossy().to_string();
        // The keeper: a child of this process, as a core's keeper is the core's.
        let mut keeper = std::process::Command::new("sleep").arg("10").spawn().unwrap();
        let holder = keeper.id();
        let me = std::process::id();
        let record = |pid: u32, url: String| Record { pid, lock_holder: Some(holder), data_dir: Some(PathBuf::from(&folder)), url, token: "the-token".into(), link: None, build: Some("b".into()) };
        // The real tie: this process is the keeper's parent and proves the token, folder and pid.
        assert!(record(me, proof_server("the-token", folder.clone(), me)).is_core(&dir, holder));
        // u32::MAX (kill's -1): never, whatever answers.
        assert!(!record(u32::MAX, proof_server("the-token", folder.clone(), u32::MAX)).is_core(&dir, holder));
        assert!(signalable(u32::MAX).is_none() && signalable(0).is_none() && signalable(1).is_none());
        // A pid that is not the keeper's parent (the keeper itself): never.
        assert!(!record(holder, proof_server("the-token", folder.clone(), holder)).is_core(&dir, holder));
        // A proof made with another token: never.
        assert!(!record(me, proof_server("another-token", folder.clone(), me)).is_core(&dir, holder));
        let _ = keeper.kill();
        let _ = keeper.wait();
        let _ = std::fs::remove_dir_all(&dir);
    }

    // The command line's gate (the lead's D1, GPT-6.2 Sol's reading of the bundle): a line that names
    // `--computer` or `--window-log` is exactly one of the two shapes, or a refusal (status 2).
    #[test]
    fn from_a_bundle_a_connect_line_is_exact_and_never_beside_a_check() {
        let key = "A".repeat(43);
        let line = |words: &[&str]| words.iter().map(|word| (*word).to_owned()).collect::<Vec<String>>();
        assert_eq!(connect_request_from(&line(&["--computer", &key]), true), Ok(ConnectRequest::Window(key.clone())));
        assert_eq!(connect_request_from(&line(&["--window-log", &key]), true), Ok(ConnectRequest::Logger(key.clone())));
        assert_eq!(connect_request_from(&line(&["--headless", "--", "--use-mock-keychain"]), true), Ok(ConnectRequest::None));
        for words in [
            vec!["--computer", &key, "--headless"],
            vec!["--computer", &key, "--", "--use-mock-keychain"],
            vec!["--computer", &key, "--chat", "c"],
            vec!["--window-log", &key, "--"],
            vec!["--headless", "--", "--computer", &key],
            vec!["--", &format!("--window-log={key}")],
        ] {
            assert!(connect_request_from(&line(&words), true).is_err(), "{words:?} was taken from a bundle");
        }
        for packaged in [true, false] {
            for words in [vec!["--computer", &key, "--bundle-check"], vec!["--bundle-check", "--computer", &key], vec!["--window-log", &key, "--bundle-check"], vec!["--bundle-check", "--", "--computer", &key]] {
                assert!(connect_request_from(&line(&words), packaged).is_err(), "{words:?} was taken");
            }
            // A check alone is no Connect request.
            assert_eq!(connect_request_from(&line(&["--bundle-check"]), packaged), Ok(ConnectRequest::None));
        }
        // From a repository, without a check, the gate is Connect's own.
        assert_eq!(connect_request_from(&line(&["--computer", &key, "--headless"]), false), connect_request(&line(&["--computer", &key, "--headless"])));
        assert_eq!(connect_request_from(&line(&["--headless", "--", "--computer", &key]), false), Ok(ConnectRequest::None));
    }

    #[test]
    fn a_command_line_that_names_connect_is_one_of_two_shapes_or_refused() {
        let key = "A".repeat(43);
        let line = |words: &[&str]| words.iter().map(|word| (*word).to_owned()).collect::<Vec<String>>();
        // Accepted.
        assert_eq!(connect_request(&line(&[])), Ok(ConnectRequest::None));
        assert_eq!(connect_request(&line(&["--headless", "--chat", "x"])), Ok(ConnectRequest::None));
        assert_eq!(connect_request(&line(&["--window-log", &key])), Ok(ConnectRequest::Logger(key.clone())));
        assert_eq!(connect_request(&line(&["--computer", &key])), Ok(ConnectRequest::Window(key.clone())));
        assert_eq!(connect_request(&line(&["--computer", &key, "--headless", "--", "--use-mock-keychain"])), Ok(ConnectRequest::Window(key.clone())));
        assert_eq!(connect_request(&line(&["--computer", &key, "--chat", "c", "--shot", "p.png", "20"])), Ok(ConnectRequest::Window(key.clone())));
        // Refused: every malformed shape.
        let other = "B".repeat(43);
        for words in [
            vec!["--computer"],
            vec!["--window-log"],
            vec!["--computer", ""],
            vec!["--window-log", ""],
            vec!["--computer", "short"],
            vec!["--window-log", "../../etc"],
            vec!["--computer", &key, "--computer", &other],
            vec!["--window-log", &key, "--window-log", &key],
            vec!["--computer", &key, "--window-log", &key],
            vec!["--window-log", &key, "--computer", &key],
            vec!["--window-log", &key, "more"],
            vec!["--window-log", &key, "--headless"],
            vec!["--headless", "--computer", &key],
            vec!["--headless", "--window-log", &key],
            vec!["--chat", "--computer", &key],
            vec!["--shot", "--window-log", &key],
            vec![&format!("--computer={key}")],
            vec![&format!("--window-log={key}")],
            vec!["--computer", &key, &format!("--window-log={key}")],
            vec!["--computer", "--window-log", &key],
        ] {
            assert!(connect_request(&line(&words)).is_err(), "{words:?} was taken");
        }
    }

    #[test]
    fn ninth_unknown_shell_argument_is_refused() {
        let key = "A".repeat(43);
        let args = ["--computer", &key, "--no-such-option"].map(str::to_owned);
        assert!(connect_request(&args).unwrap_err().contains("unknown shell argument"));
    }

    #[test]
    fn computer_accepts_each_shell_argument_shape_and_an_opaque_helper_tail() {
        let key = "A".repeat(43);
        let parse = |extra: &[&str]| {
            let args: Vec<_> = ["--computer", &key].into_iter().chain(extra.iter().copied()).map(str::to_owned).collect();
            connect_request(&args)
        };
        for words in [
            &["--headless"][..], &["--chat", "id"], &["--shot", "out.png"], &["--shot", "out.png", "20.5"],
            &["--input", "wait 100"], &["--a11y", "out.txt"], &["--a11y", "out.txt", "10"], &["--open", "settings"],
            &["--menus"], &["--bench"], &["--bench", "scenario"], &["--bench", "--bench-wait", "--bench-out", "out.json"],
            &["--bench-wait"], &["--bench-out", "out.json"], &["--drop", "file"], &["--kit"], &["--kit", "page", "--measure"],
            &["--measure"], &["--fixture", "scene.json"], &["--"], &["--", "--computer", "--window-log", "--computer=opaque", "anything"],
        ] {
            assert_eq!(parse(words), Ok(ConnectRequest::Window(key.clone())), "{words:?}");
        }
        for words in [
            &["--chat"][..], &["--chat", "--headless"], &["--shot"], &["--shot", "--", "file"], &["--shot", "file", "never"],
            &["--input"], &["--a11y"], &["--a11y", "file", "late"], &["--open"], &["--bench-out"], &["--drop"], &["--fixture"],
            &["--computer", &key], &["--window-log", &key], &["--computer=alias"], &["--headless=yes"], &["stray"],
            &["--timeline-proto", "file"], &["--timeline-list"], &["--timeline-a11y"],
        ] {
            assert!(parse(words).is_err(), "{words:?} was taken");
        }
    }

    #[test]
    fn the_computer_is_never_read_from_the_environment() {
        // The door is the argument alone: no reader of `CADREGA_COMPUTER` in the shell but the one
        // that tells its own helper (helper.rs sets it, never reads it).
        for (file, source) in [("core.rs", include_str!("core.rs")), ("main.rs", include_str!("main.rs")), ("helper.rs", include_str!("helper.rs"))] {
            let reads = source.matches("var_os(\"CADREGA_COMPUTER\")").count() + source.matches("var(\"CADREGA_COMPUTER\")").count();
            assert_eq!(reads, 0, "{file} reads CADREGA_COMPUTER");
        }
    }

    #[test]
    fn reads_the_line_the_core_says_it_is_up_with() {
        let line = r#"cadrega-core-ready {"url":"http://127.0.0.1:5173","token":"t","link":{"path":"/tmp/c.sock","token":"l"}}"#;
        let ready = Ready::parse(line).unwrap();
        assert_eq!(ready.url, "http://127.0.0.1:5173");
        assert_eq!(ready.link, Link { path: "/tmp/c.sock".into(), token: "l".into() });
        assert!(Ready::parse("Cadrega 3: http://127.0.0.1:5173/#t").is_none());
        assert!(Ready::parse("cadrega-core-ready {}").is_none());
    }
    #[test]
    fn legacy_pairing_names_can_open_and_follow_the_title_rule() {
        const KEY: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";
        let root = std::env::temp_dir().join(format!("cadrega-legacy-title-{}", std::process::id()));
        let records = root.join("connect/computers");
        std::fs::create_dir_all(&records).unwrap();
        let file = records.join(format!("{KEY}.json"));
        for (name, expected) in [(r#""\ud800abc""#, "Cadrega — abc"), ("42", "Cadrega — un altro Computer")] {
            std::fs::write(&file, format!(r#"{{"pin":"{KEY}","name":{name}}}"#)).unwrap();
            let window = crate::computer_hold::open_window(&root, KEY).unwrap();
            assert_eq!(title(Some(&name_of_computer(window.said_name.as_deref()))), expected);
        }
        std::fs::remove_dir_all(root).unwrap();
    }

}
