//! Electron beside the shell, in helper mode (docs/shell.md): it holds the web content the
//! shell shows, and the bridges of the core, which the shell starts itself (core.rs). The
//! shell listens on a Unix socket, starts Electron with the socket's path in
//! `CADREGA_SHELL_SOCKET`, and the two speak JSON lines (protocol.rs); the first line every
//! helper gets says where the core is (`core.ready`).
//!
//! A helper that ends without being asked is started again, at once if it had run a while,
//! after a pause that grows if it keeps failing; the core and the agents' turns go on
//! meanwhile (docs/shell.md, "Resilience"). The local window waits for a page or desktop
//! service before launching its first helper. It keeps global state across generations
//! and queues wired frames until ready. Checked and paired starts keep their admission policy.
//!
//! Each start of a helper is a generation of its own (`Line::start`). The window's own helper
//! keeps its measured startup policy (`Stall`): it has not connected to the shell and its process
//! has used next to no CPU for a long while. Such a start is stopped, by the `Child` the watch
//! holds, and started once more. Two stalls at cold startup are terminal. After a successful
//! session the local supervisor instead retries after a cooldown. Seen 2026-11-18: a helper started seconds after its shell
//! was killed waited behind the old helper, which never ended, took Electron's lock from it, and
//! never reached `whenReady`; the window stayed empty for minutes.
//! A paired Computer's helper waits for the previous user of its profile to exit. Its startup
//! deadline runs through the protocol's `ready`, including a socket admitted before AppKit is ready.
//!
//! Surface ids carry their generation on the wire, `chat:<id>#<n>`: every opening is a new
//! one, and those of a helper that went name nothing, so a line late for a surface reaches
//! no surface opened since. The rest of the shell names surfaces without it.
use crate::core::Core;
use crate::env::Environment;
use crate::protocol::{FromHelper, ToHelper};
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// What the processes beside the shell say.
#[derive(Debug)]
pub enum Event {
    /// A message, with the pages it named and the generations it named them under (`Wired`).
    Message(FromHelper, Wired),
    /// The helper ended without being asked, and its surfaces with it; another is starting,
    /// unless the shell stopped trying (`Helper::failed`, which the window then shows).
    Lost,
    AdmissionFailed,
    /// Native readers can attach before the first desktop page is requested.
    CoreReady { url: String, token: String },
    /// The core ended without being asked.
    CoreStopped(Option<i32>),
}

/// The pages a message from the helper named (`id`, `from`), with the generations it named them
/// under. Checked on the read thread as the line is read (`Line::unwire`), and checked AGAIN on the
/// window's thread at the moment the message is applied (`Event::current`): a page may be made again
/// while its message waits in the queue, and a word of the page before must not land on the new one
/// (review F1). A message that names no page (the pill, the deck, `ready`) names nothing here.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Wired(pub Vec<(String, u64)>);

impl Wired {
    /// Whether every page it names is still held under the generation it named.
    pub fn holds(&self, helper: &Helper) -> bool {
        self.0.iter().all(|(id, generation)| helper.generation(id) == Some(*generation))
    }
}

impl Event {
    /// The event as it may be applied now, on the window's thread: a message of a page that has
    /// been made again since (or is no longer held) is dropped. Every message of a page that goes
    /// through the queue passes here: its readiness and layers, what it drew, its gestures dropped,
    /// its going, and every request it makes (its menus' report, the notch's outline, scrollers,
    /// obstacles, sizes, footers…), so none of them can write the state of the page that replaced it.
    pub fn current(self, helper: &Helper) -> Option<Self> {
        match &self {
            Event::Message(_, wired) if !wired.holds(helper) => {
                if crate::switches::shell_debug().is_some() {
                    eprintln!("helper: dropped a message of a page made again since: {wired:?}");
                }
                None
            }
            _ => Some(self),
        }
    }
}

/// How long a line may take to leave. The socket holds a few kilobytes; a helper that reads
/// none of them for this long is hung, and whoever writes (the window's own thread, mostly)
/// must not wait on it any longer. Long enough for a helper that is only busy (opening a
/// workspace's pages as it starts): ended and started again, every page loads anew.
const WRITE_DEADLINE: Duration = Duration::from_secs(4);

/// The sign watched on the window's own helper: it has not connected to the shell's socket,
/// and since its process began running it has gone `still` with less than `cpu` of CPU time
/// and fewer than `faults` page faults. A slow but working start computes, or faults as it reads its pages in
/// (from disk, or from swap), and is left alone however long it takes; one that connected waits
/// for the core or its pages, which is not its own stall. A start stuck before `whenReady` sits
/// in the run loop, or in Electron's wait for the profile's lock, and does neither.
///
/// Measured on this Mac, 2026-11-18 (docs/shell.md, "A helper that never says `ready`"): a stuck
/// start used 1 ms of CPU and 1 fault in its 20 s wait for the lock, two bursts after it (taking
/// the lock: 63 ms, 2,725 faults; 35 s later: 44 ms, 336 faults), then for 150 s about 1 ms every
/// 15 s and 0–4 faults every 5 s. Starts that came (warm, from a cold copy of Electron, in the
/// background band against 18 busy processes) faulted by 100 or more in every quarter of a
/// second from when they began running to when they connected (+1.7–2.9 s). A process not yet
/// running (held at its launch by the system's checks, 1–1.5 s for a copy of Electron never
/// launched) has no faults at all, and its clock has not started.
#[derive(Clone, Copy, Debug)]
struct Stall {
    still: Duration,
    cpu: Duration,
    faults: u64,
}

/// `still` is longer than Electron's own wait for an older helper that holds the profile and does
/// not answer (20 s, after which it ends that one and goes on; measured, and the same in a bare
/// Electron): a start waiting there is not ended, or the one started after it would only wait
/// behind the same old helper.
const STALL: Stall = Stall { still: Duration::from_secs(30), cpu: Duration::from_millis(100), faults: 100 };

/// Starts in a row stopped for the sign before the shell stops trying: the first, and the one
/// it starts again.
const MISSES: u32 = 2;
/// A paired Computer's client has 30 s to connect (packages/connect/src/client.ts). Once the
/// client offers its core, its Electron has 12 s to say ready. Both bounds start anew on spawn.
const CLIENT_CONNECT: Duration = Duration::from_secs(30);
const COMPUTER_READY: Duration = Duration::from_secs(12);
const ADMISSION_REFUSED: i32 = 78;
/// A helper that found its profile still held by another process (the one before it, still ending)
/// ended with this (apps/desktop/main.ts `PROFILE_HELD`): started again after the pause, as any end
/// is, and said.
const PROFILE_HELD: i32 = 77;
/// Starts in a row that end with `PROFILE_HELD` before the shell stops trying, as many as it takes
/// for the pauses between them to outlast the helper before it: a Computer's helper let go
/// (`computer_close`, its `Drop`, no quit deadline of its own: `quit::Deadline::new`) has until
/// 15 s − 4 s (the core's reserve) = 11 s, then is killed; with 1 s for the kill, 12 s. The pauses
/// before starts 2 to 7 (250 ms, doubled each time, at most 8 s: `Watch::run`) add up to
/// 0.25 + 0.5 + 1 + 2 + 4 + 8 = 15.75 s > 12 s. In this window, successive helpers for the
/// same pin already wait for their predecessor to exit. This also bounds retries for a profile
/// held by a process outside this shell.
const PROFILE_HELD_TRIES: u32 = 7;

enum Awaiting { Socket, Ready }

/// What a process has done so far: its CPU time, user and system, all threads; its page faults.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Done {
    cpu: Duration,
    faults: u64,
}

/// What a child of the shell has done so far; `None` when it cannot be read (it has ended). By the
/// pid of a `Child` not yet reaped: it can name no other process.
fn done(pid: u32) -> Option<Done> {
    let mut info: libc::proc_taskinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_taskinfo>() as libc::c_int;
    let read = unsafe { libc::proc_pidinfo(pid as libc::c_int, libc::PROC_PIDTASKINFO, 0, (&raw mut info).cast(), size) };
    if read != size {
        return None;
    }
    // In Mach absolute time units: nanoseconds on Intel, ticks of the timebase on Apple silicon.
    static TIMEBASE: std::sync::OnceLock<(u64, u64)> = std::sync::OnceLock::new();
    // libc's Mach items are marked for the `mach2` crate, which the shell does not take for one call.
    #[allow(deprecated)]
    let (numer, denom) = *TIMEBASE.get_or_init(|| {
        let mut timebase = libc::mach_timebase_info { numer: 0, denom: 0 };
        let read = unsafe { libc::mach_timebase_info(&mut timebase) };
        if read == 0 && timebase.denom != 0 { (u64::from(timebase.numer), u64::from(timebase.denom)) } else { (1, 1) }
    });
    let ticks = u128::from(info.pti_total_user) + u128::from(info.pti_total_system);
    let cpu = Duration::from_nanos((ticks * u128::from(numer) / u128::from(denom)) as u64);
    Some(Done { cpu, faults: u64::try_from(info.pti_faults).unwrap_or(0) })
}

/// Writes a whole line, or fails once `deadline` has passed: the stream's own timeout bounds
/// each write, this bounds them all (a write that timed out with a part gone says so by its
/// count, not by an error).
pub(crate) fn write_line(stream: &mut UnixStream, mut bytes: &[u8], deadline: Duration) -> std::io::Result<()> {
    let until = Instant::now() + deadline;
    while !bytes.is_empty() {
        match stream.write(bytes) {
            Ok(0) => return Err(std::io::ErrorKind::WriteZero.into()),
            Ok(written) => bytes = &bytes[written..],
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
        if !bytes.is_empty() && Instant::now() >= until {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
    }
    Ok(())
}

/// A short startup budget shared by the FIFO. Tighten the socket timeout after each
/// partial write so a nearly complete batch cannot restart the wait for its last byte.
fn write_startup_frame(stream: &mut UnixStream, mut bytes: &[u8], until: Instant) -> std::io::Result<()> {
    while !bytes.is_empty() {
        let remaining = until.saturating_duration_since(Instant::now());
        if remaining.is_zero() { return Err(std::io::ErrorKind::TimedOut.into()); }
        stream.set_write_timeout(Some(remaining))?;
        match stream.write(bytes) {
            Ok(0) => return Err(std::io::ErrorKind::WriteZero.into()),
            Ok(n) => bytes = &bytes[n..],
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// Ends the helper's process: the watch starts another.
fn end(child: &Mutex<Option<Child>>) {
    if let Some(child) = child.lock().unwrap().as_mut() {
        let _ = child.kill();
    }
}

/// The leader remains owned and unreaped under this lock, pinning its process group ID.
fn end_retired(child: &Mutex<Option<Child>>, hard: bool) {
    if let Some(child) = child.lock().unwrap().as_ref() {
        let signal = if hard { libc::SIGKILL } else { libc::SIGTERM };
        unsafe { libc::kill(-(child.id() as libc::pid_t), signal) };
    }
}

/// Retirement and the listener claim the same start without taking the socket writer's lock.
#[derive(Default)]
struct Admission(AtomicU8);

impl Admission {
    const WAITING: u8 = 0;
    const CONNECTED: u8 = 1;
    const RETIRED: u8 = 2;

    fn wait_for_socket(&self) {
        // A new start or a failed first handshake can wait again. Retirement is final.
        let _ = self.0.compare_exchange(Self::CONNECTED, Self::WAITING, Ordering::SeqCst, Ordering::SeqCst);
    }

    /// Some(true) for the first socket, Some(false) for a replacement, None after retirement.
    fn take_socket(&self) -> Option<bool> {
        match self.0.compare_exchange(Self::WAITING, Self::CONNECTED, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => Some(true),
            Err(Self::CONNECTED) => Some(false),
            Err(_) => None,
        }
    }

    fn retire_waiting(&self) -> bool {
        self.0.compare_exchange(Self::WAITING, Self::RETIRED, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }
}

struct Generation {
    number: u64,
    /// The widget's own document may be the only copy of what the person typed.
    island_received_text: bool,
}

/// The socket's writing end, and what the shell knows of the helper behind it.
#[derive(Default)]
struct Line {
    lazy: Option<Lazy>,
    openers_pending: bool,
    bundle_admission: bool,
    composer: Option<Arc<crate::composer::host::Connection>>,
    draft_requests: HashMap<String, std::sync::mpsc::Sender<Value>>,
    admission: Arc<Admission>,
    reports: crate::quit::Reports,
    last_quit: u64,
    question: Option<u64>,
    released_through: u64,
    quit_request: Option<(u64, crate::quit::Mode, crate::quit::Deadline)>,
    quit_reply: Option<crate::quit::Reporter>,
    stream: Option<UnixStream>,
    /// The helper's connection now: lines of an earlier one are not read.
    connection: u64,
    /// It said `ready`: what it is told now, it can act on.
    up: bool,
    /// The helper's start now (the watch's, one per process it starts): a connection belongs
    /// to the start that was current when it came (`accept`).
    start: u64,
    /// The last start that connected. A repository helper takes its socket before Electron's ready.
    connected: u64,
    /// The last start that said its `ready`.
    said: u64,
    /// The start which acknowledged the native AppKit shield on its authenticated socket.
    shield_armed: u64,
    /// The last start stopped for the sign that it will not come (`Stall`): a connection of it
    /// is refused, so whatever it says as it goes changes nothing.
    stopped: u64,
    /// The watch stopped starting helpers: the window says so.
    failed: bool,
    /// `core.ready`, once the core is up.
    core: Option<String>,
    core_at: Option<Instant>,
    /// The generation of each surface the helper holds, and the last one given.
    generations: HashMap<String, Generation>,
    generation: u64,
    /// The epoch of each surface: the state the shell last gave it, rising with each context
    /// (surfaces.rs `context`). Every message for a surface carries it, so the helper knows which
    /// state a message was made under (docs/shell.md, "Surfaces that must show").
    epochs: HashMap<String, u64>,
    /// The chat the keyboard types into, for a surface that serves several (the composer's
    /// page): the keyboard's and the input method's messages carry it (`chat`), and the page
    /// takes them only while that chat is its own in front (column.rs `tell_composer`).
    chats: HashMap<String, String>,
    /// The active band of a paired composer document, including its pointer input.
    bands: HashMap<String, u64>,
    /// Only input actually routed to Settings extends the grace after dismissal.
    settings_input: Option<Instant>,
    browser_inputs: HashMap<String, crate::remote_tab::browser::Input>,
    notices: Option<UnboundedSender<Event>>,
}

/// All lifecycle decisions and the FIFO share the socket writer's lock. Only the watch
/// owns process creation, including a demand received while its predecessor is exiting.
///
/// Idle retirement (`Line::retire_if_idle`, CADREGA_HELPER_IDLE_MS). A surface-only peer that
/// never speaks of its background work keeps the old rule (its last surface closed, nothing of the
/// shell's held). The full desktop owns work the shell cannot see (browser pages, downloads,
/// renders, wallet and core requests, its windows): it says `helper.quiescence` (protocol.rs
/// `Quiescence`), and only that word starts the grace. Even then the word is a hint: the helper is
/// asked (`ToHelper::Retire`) and decides after every line sent before the question; lines sent
/// after it wait in `pending` until it answers, for it if it stays, for the next one if it goes.
struct Lazy {
    wake: std::sync::mpsc::Sender<()>,
    wanted: bool,
    state: Vec<Value>,
    pending: VecDeque<(Value, usize)>,
    pending_bytes: usize,
    grace: Option<Duration>,
    idle_since: Option<Instant>,
    surface_only: bool,
    independent_work: bool,
    supervisor_offline: bool,
    supervisor_epoch: u64,
    /// Something asked for the desktop (`demand`) since the last retirement was asked: if the
    /// helper goes, the next one starts at once with what waited.
    demanded: bool,
    /// The connection that has spoken of its background work (`helper.quiescence`), and its last
    /// word without a number. Fail-closed: a new connection, a demand or any line sent clears it.
    speaks: Option<u64>,
    quiescent: bool,
    /// The retirement asked now (`ToHelper::Retire`), not yet answered: lines wait meanwhile.
    asked: Option<Asked>,
    seq: u64,
    /// The start whose retirement the reader accepted, for the watch to take (`retire_if_idle`).
    retired: Option<u64>,
}

/// A retirement asked of the helper: its number and when.
#[derive(Clone, Copy, Debug)]
struct Asked {
    seq: u64,
    at: Instant,
}

const STARTUP_FRAMES: usize = 512;
const STARTUP_BYTES: usize = 8 << 20;
const SNAPSHOT_BYTES: usize = 512 << 10;
const FLUSH_BUDGET: Duration = Duration::from_millis(250);
/// An unanswered retirement is cancelled and held work returns to the current desktop.
const RETIRE_ANSWER: Duration = WRITE_DEADLINE;
/// A retired helper that has not ended this long after its socket closed is asked to (SIGTERM),
/// then ended (SIGKILL) with the processes it started, at `RETIRE_KILL`.
const RETIRE_TERM: Duration = Duration::from_secs(8);
const RETIRE_KILL: Duration = Duration::from_secs(12);

/// CADREGA_HELPER_IDLE_MS as a grace period: a positive whole number of milliseconds. Unset,
/// empty, `0` or anything else: no idle retirement (the helper stays once started).
fn idle_grace(value: Option<&str>) -> Option<Duration> {
    value.and_then(|ms| ms.trim().parse::<u64>().ok()).filter(|ms| *ms > 0).map(Duration::from_millis)
}

impl Lazy {
    fn new(wake: std::sync::mpsc::Sender<()>, grace: Option<Duration>) -> Self {
        Self { wake, wanted: false, state: Vec::new(), pending: VecDeque::new(), pending_bytes: 0, grace,
            idle_since: None, supervisor_epoch: 0, supervisor_offline: false, surface_only: false, independent_work: false, demanded: false,
            speaks: None, quiescent: false, asked: None, seq: 0, retired: None }
    }

    fn demand(&mut self) {
        self.idle_since = None;
        // A «quiescent» already in the pipe was said before this demand reached the helper.
        self.quiescent = false;
        self.demanded = true;
        if !self.wanted {
            self.wanted = true;
            self.restore_state();
            let _ = self.wake.send(());
        }
    }

    fn desktop_service(&mut self) {
        // A service observed outside surface IPC has no shell-side completion receipt.
        self.independent_work = true;
        self.demand();
    }

    fn snapshot(kind: &str) -> bool {
        matches!(kind, "shell.window" | "shell.sight" | "shell.front" | "shell.accessibility" | "browser.theme"
            | "window.computers" | "computers.hidden" | "pip.context" | "app.foreground"
            | "delegation.observe" | "browser.observe")
    }

    fn restore_state(&mut self) {
        // Only a fixed set of bounded global snapshots survives a generation.
        for value in self.state.clone() {
            assert!(self.enqueue(value));
        }
    }

    fn enqueue(&mut self, value: Value) -> bool {
        let kind = value["type"].as_str().unwrap_or_default();
        let global = Self::snapshot(kind);
        let geometry = |v: &Value| matches!(v["type"].as_str(), Some("surface.size" | "surface.context"));
        let previous = self.pending.iter().enumerate().rev()
            .take_while(|(_, (v, _))| (global && Self::snapshot(v["type"].as_str().unwrap_or_default()))
                || (geometry(&value) && geometry(v)))
            .find(|(_, (v, _))| v["type"] == kind && (global || v["id"] == value["id"]))
            .map(|(i, _)| i);
        let size = serde_json::to_vec(&value).expect("JSON value").len() + 1;
        let old = previous.map_or(0, |i| self.pending[i].1);
        if (previous.is_none() && self.pending.len() >= STARTUP_FRAMES)
            || self.pending_bytes - old + size > STARTUP_BYTES { return false; }
        if let Some(i) = previous { self.pending.remove(i); }
        self.pending.push_back((value, size));
        self.pending_bytes = self.pending_bytes - old + size;
        true
    }

    fn remember(&mut self, value: &Value) -> bool {
        if serde_json::to_vec(value).expect("JSON value").len() > SNAPSHOT_BYTES { return false; }
        self.state.retain(|old| old["type"] != value["type"]);
        self.state.push(value.clone());
        true
    }
}

impl Line {
    fn write_value(&mut self, value: &Value) -> bool {
        let mut bytes = serde_json::to_vec(value).expect("JSON value");
        bytes.push(b'\n');
        self.write(&bytes)
    }

    fn flush_startup(&mut self, surface_only: bool) -> bool {
        let Some(lazy) = &mut self.lazy else { return true };
        lazy.surface_only = surface_only;
        let until = Instant::now() + FLUSH_BUDGET;
        let startup = std::mem::take(&mut lazy.pending);
        lazy.pending_bytes = 0;
        // Keep configuration and actions ordered with direct writers. Bound the entire lock
        // hold on a stalled socket, including partial writes, rather than a timeout per frame.
        for (frame, _) in startup {
            let mut bytes = serde_json::to_vec(&frame).expect("JSON value");
            bytes.push(b'\n');
            let Some(stream) = &mut self.stream else { return false };
            if write_startup_frame(stream, &bytes, until).is_err() {
                self.fail_startup("startup pipe did not drain");
                return false;
            }
        }
        if let Some(stream) = &self.stream { let _ = stream.set_write_timeout(Some(WRITE_DEADLINE)); }
        true
    }

    fn fail_startup(&mut self, reason: &str) {
        // The helper may already have observed an action. Abandon this generation and tell
        // the window it lost its pages; never replay an uncertain user action.
        eprintln!("helper: {reason}; startup abandoned");
        self.failed = true;
        if let Some(stream) = &self.stream { let _ = stream.shutdown(std::net::Shutdown::Both); }
        self.disconnect();
        self.generations.clear();
        if let Some(lazy) = &mut self.lazy {
            lazy.pending.clear();
            lazy.pending_bytes = 0;
            let _ = lazy.wake.send(());
        }
        if let Some(tx) = &self.notices { let _ = tx.unbounded_send(Event::Lost); }
    }

    /// Whether the helper retires now (the watch then waits for its process to end). Called by the
    /// watch every tick. The desktop with the pill, draft arbiter, Connect and core bridges cannot
    /// prove itself idle by counting surface layers: it must say so itself (`helper.quiescence`),
    /// and confirm it when asked (`ToHelper::Retire`). A surface-only peer that never speaks of its
    /// work (no independently-owned work) keeps the old grace on the shell's own count. Either way
    /// nothing the shell holds of it may be pending: a surface, the openers, the native composer,
    /// a draft request, a quit or its question.
    fn retire_if_idle(&mut self, now: Instant) -> bool {
        let start = self.start;
        let Some(lazy) = self.lazy.as_mut() else { return false };
        // Accepted by the reader since the last tick.
        if let Some(retired) = lazy.retired.take() { return retired == start; }
        let Some(grace) = lazy.grace else { return false };
        if let Some(asked) = lazy.asked {
            if now.duration_since(asked.at) < RETIRE_ANSWER { return false; }
            self.cancel_retirement(asked.seq);
            return false;
        }
        if lazy.supervisor_offline { lazy.idle_since = None; return false; }
        let speaks = lazy.speaks.is_some_and(|connection| connection == self.connection);
        let quiet = if speaks { lazy.quiescent } else { lazy.surface_only && !lazy.independent_work };
        if !quiet || !self.up || self.openers_pending || !self.generations.is_empty() || self.composer.is_some()
            || !self.draft_requests.is_empty() || self.quit_request.is_some() || self.question.is_some()
        {
            lazy.idle_since = None;
            return false;
        }
        let since = *lazy.idle_since.get_or_insert(now);
        if now.duration_since(since) < grace { return false; }
        lazy.idle_since = None;
        if !speaks {
            lazy.wanted = false;
            self.stopped = self.start;
            if let Some(stream) = &self.stream { let _ = stream.shutdown(std::net::Shutdown::Both); }
            self.disconnect();
            return true;
        }
        // The helper decides, after every line sent before this one; what is sent from here waits.
        lazy.seq += 1;
        let seq = lazy.seq;
        lazy.asked = Some(Asked { seq, at: now });
        lazy.demanded = false;
        eprintln!("helper: start {start} quiescent for {} ms; asking it to retire ({seq})", grace.as_millis());
        let mut bytes = serde_json::to_vec(&ToHelper::Retire { seq }).expect("JSON value");
        bytes.push(b'\n');
        self.write(&bytes);
        false
    }

    /// The helper's word on its background work (`helper.quiescence`), on connection `connection`.
    /// A hint starts or stops the grace; an answer to the retirement asked ends the hold: accepted,
    /// the helper goes (`retire_now`) and the watch takes it at its next tick; refused, it stays and
    /// gets what waited, in order.
    fn heard_quiescence(&mut self, connection: u64, word: crate::protocol::Quiescence) {
        let start = self.start;
        if !self.current_socket(connection) { return; }
        let Some(lazy) = self.lazy.as_mut() else { return };
        lazy.speaks = Some(connection);
        if crate::switches::shell_debug().is_some() {
            eprintln!("helper: start {start} says quiescent={}{}{}", word.quiescent,
                word.seq.map(|seq| format!(" (retirement {seq})")).unwrap_or_default(),
                word.reason.as_deref().map(|why| format!(": {why}")).unwrap_or_default());
        }
        let Some(seq) = word.seq else {
            lazy.quiescent = word.quiescent;
            if !word.quiescent { lazy.idle_since = None; }
            return;
        };
        if lazy.asked.is_none_or(|asked| asked.seq != seq) { return; }
        lazy.quiescent = false;
        lazy.idle_since = None;
        if word.quiescent && lazy.supervisor_offline {
            self.cancel_retirement(seq);
            return;
        }
        if word.quiescent {
            eprintln!("helper: start {start} retires ({seq}); a page or service asked for later starts another");
            self.retire_now();
            if let Some(lazy) = self.lazy.as_mut() { lazy.retired = Some(start); }
            return;
        }
        eprintln!("helper: start {start} stays ({seq}): {}", word.reason.as_deref().unwrap_or("busy"));
        self.release_waiting();
    }

    fn cancel_retirement(&mut self, seq: u64) {
        self.write_value(&serde_json::to_value(ToHelper::RetireCancel {seq}).unwrap());
        self.release_waiting();
    }

    fn release_waiting(&mut self) {
        let Some(lazy) = self.lazy.as_mut() else { return };
        lazy.asked = None;
        lazy.quiescent = false;
        lazy.idle_since = None;
        let waiting = std::mem::take(&mut lazy.pending);
        lazy.pending_bytes = 0;
        for (frame, _) in waiting {
            // A line that does not leave lets the stream go (`write`): the helper ends, and is
            // started again as one that went.
            if !self.write_value(&frame) { break; }
        }
    }

    /// The helper accepted its retirement: its socket
    /// closed, every receipt of it void. What waited for its answer is kept for the next helper,
    /// which starts as soon as this one has ended if anything asked for the desktop meanwhile (a
    /// page, a service, the core's link, a quit to answer); otherwise none starts until one does.
    fn retire_now(&mut self) {
        let quit = self.quit_request.is_some() || self.question.is_some();
        let Some(lazy) = self.lazy.as_mut() else { return };
        lazy.asked = None;
        lazy.idle_since = None;
        if lazy.demanded || quit {
            // As a new helper gets it: the global state first, then what waited, in order.
            let waiting = std::mem::take(&mut lazy.pending);
            lazy.pending_bytes = 0;
            lazy.restore_state();
            if !waiting.into_iter().all(|(frame, _)| lazy.enqueue(frame)) {
                self.fail_startup("startup queue limit exceeded");
                return;
            }
        } else {
            lazy.wanted = false;
            lazy.pending.clear();
            lazy.pending_bytes = 0;
        }
        self.stopped = self.start;
        if let Some(stream) = &self.stream { let _ = stream.shutdown(std::net::Shutdown::Both); }
        // `disconnect`, keeping what was opened while the retirement was asked: the pages of the
        // lines that waited, for the next helper (none was held when it was asked).
        self.up = false;
        self.disconnect();
    }

    fn retire_composer(&mut self) {
        if let Some(binding) = self.composer.take() { binding.retire(); }
        self.draft_requests.clear();
    }

    fn disconnect(&mut self) {
        if let Some(lazy) = &mut self.lazy {
            // A new connection has said nothing yet of its work (fail-closed).
            lazy.speaks = None;
            lazy.quiescent = false;
            lazy.idle_since = None;
            lazy.asked = None;
        }
        if self.up && let Some(lazy) = &mut self.lazy {
            self.generations.clear();
            self.browser_inputs.clear();
            // Lines that waited for a retirement's answer and name a page of this helper name
            // nothing now: its pages went with it.
            lazy.pending.retain(|(frame, _)| {
                let kind = frame["type"].as_str().unwrap_or_default();
                !((kind.starts_with("surface.") || kind.starts_with("check.")) && frame.get("id").is_some())
            });
            lazy.pending_bytes = lazy.pending.iter().map(|(_, size)| size).sum();
            if lazy.wanted && !self.failed { lazy.restore_state(); }
        }
        self.openers_pending = self.lazy.as_ref().is_some_and(|l| l.pending.iter().any(|(v, _)| v["type"] == "openers"));
        self.retire_composer();
        self.reports.disconnect(self.connection);
        self.stream = None;
        self.up = false;
        if self.lazy.is_none() { self.browser_inputs.clear(); }
    }

    fn current_socket(&self, connection:u64) -> bool {
        self.connection == connection && self.stream.is_some()
    }

    /// One line to the helper, if one is connected. False when it did not leave whole (the
    /// helper went, or reads nothing): what is left of it cannot be continued, so the stream
    /// is let go, and the helper is to be ended (`end`), once the line is no longer held.
    fn write(&mut self, bytes: &[u8]) -> bool {
        let Some(stream) = self.stream.as_mut() else { return true };
        let written = write_line(stream, bytes, WRITE_DEADLINE).is_ok();
        if !written {
            let _ = stream.shutdown(std::net::Shutdown::Both);
            self.disconnect();
        }
        written
    }

    fn write_quit(&mut self, id: u64, mode: crate::quit::Mode, deadline: crate::quit::Deadline, release: Option<bool>) -> bool {
        if release.is_some() { self.released_through = self.released_through.max(id); }
        self.question = None;
        self.quit_request = release.is_none().then_some((id, mode, deadline));
        let check_paths = if release.is_none() { self.reports.check_departures(id,self.connection,deadline.decision()) } else { vec![] };
        // Reconnects replay this ticket, even if a digest request already reached the core.
        static SESSION:std::sync::OnceLock<uuid::Uuid> = std::sync::OnceLock::new();
        let check_key = format!("{}:{id}",SESSION.get_or_init(uuid::Uuid::new_v4));
        let now = Instant::now();
        let decision_ms = deadline.decision().saturating_duration_since(now).as_millis() as u64;
        let duration_ms = deadline.end.saturating_duration_since(now).as_nanos().div_ceil(1_000_000) as u64;
        let mut bytes = serde_json::to_vec(&ToHelper::Quit { attempt_id: id, mode, check_paths, check_key, decision_ms, duration_ms, release }).unwrap();
        bytes.push(b'\n');
        self.write(&bytes)
    }

    fn write_question(&mut self, id:u64) {
        self.quit_request = None;
        self.question = Some(id);
        let mut bytes = serde_json::to_vec(&ToHelper::QuitQuestion {attempt_id:id}).unwrap();
        bytes.push(b'\n');
        self.write(&bytes);
    }

    /// A new start of the helper: what connects from here is this one's.
    fn begin(&mut self) -> u64 {
        self.admission.wait_for_socket();
        self.start += 1;
        self.start
    }

    /// Claim this start under the same lock as its admission and ready. A late socket or a
    /// message from the disconnected socket cannot become the next start's.
    fn stop(&mut self, start: u64, awaiting: Awaiting) -> bool {
        let reached = match awaiting { Awaiting::Socket => self.connected, Awaiting::Ready => self.said };
        if self.start != start || reached == start || self.stopped == start {
            return false;
        }
        self.stopped = start;
        self.disconnect();
        self.connection += 1;
        true
    }

    /// A surface's id as the helper knows it: an opening gives it a new generation; a
    /// message for a surface the helper does not hold is not sent.
    fn wire(&mut self, value: &mut Value) -> bool {
        // Only what is said to a surface (and the checks' questions about one) names it by
        // `id`: the `id` of `open.with` is an application's, and goes as it is.
        let kind = value.get("type").and_then(Value::as_str).unwrap_or_default();
        if !kind.starts_with("surface.") && !kind.starts_with("check.") {
            return true;
        }
        let Some(id) = value.get("id").and_then(Value::as_str).map(String::from) else { return true };
        let generation = match value.get("type").and_then(Value::as_str) {
            Some("surface.open" | "surface.browser") => {
                self.generation += 1;
                self.generations.insert(id.clone(), Generation { number: self.generation, island_received_text: false });
                self.bands.remove(&id);
                if id == crate::keyboard::SETTINGS { self.settings_input = None; }
                if crate::remote_tab::is_browser(&id) { self.browser_inputs.insert(id.clone(), Default::default()); }
                self.generation
            }
            _ => match self.generations.get_mut(&id) {
                Some(generation) => {
                    if id.starts_with("island:") && (typed(value) ||
                        kind == "surface.drag" && value["phase"] == "drop") {
                        generation.island_received_text = true;
                    }
                    generation.number
                }
                None => return false,
            },
        };
        if id == crate::keyboard::SETTINGS && (typed(value) || matches!(kind, "surface.input" | "surface.scroll" | "surface.pinch" | "surface.drag" | "surface.dragEnd")) {
            self.settings_input = Some(Instant::now());
        }
        let band_input = self.bands.contains_key(&id) && (typed(value) || kind == "surface.input");
        if kind == "surface.close" {
            // Revoke the gesture binding immediately. A kept viewer of the same generation
            // must bind a fresh exposure before it can send input again.
            if let Some(input) = self.browser_inputs.get_mut(&id) { *input = Default::default(); }
        }
        else if let Some(input) = self.browser_inputs.get_mut(&id) && let Err(gesture) = input.stamp(value) {
            if typed(value) && !matches!(value.pointer("/event/type").and_then(Value::as_str), Some("keyUp" | "char"))
                && let Some(tx) = &self.notices
            {
                let wired = Wired(vec![(id.clone(), generation)]);
                let message = FromHelper::Dropped { id, gesture: gesture.into(), band: Default::default() };
                let _ = tx.unbounded_send(Event::Message(message, wired));
            }
            return false;
        }
        value["epoch"] = Value::from(self.epochs.get(&id).copied().unwrap_or(0));
        if band_input {
            value["bandGeneration"] = self.bands[&id].into();
        }
        if let Some(chat) = self.chats.get(&id).filter(|_| band_input || typed(value)) {
            value["chat"] = Value::String(chat.clone());
        }
        value["id"] = Value::String(format!("{id}#{generation}"));
        true
    }

    /// The ids a line from the helper names, as the shell knows them; false if it names a
    /// surface of another generation. Requests from the pill or the deck carry none.
    #[cfg(test)]
    fn unwire(&self, value: &mut Value) -> bool {
        self.unwire_named(value).is_some()
    }

    /// `unwire`, keeping what it checked: the pages named and their generations, for the window's
    /// thread to check again when it applies the message (`Event::current`).
    fn unwire_named(&self, value: &mut Value) -> Option<Wired> {
        // A dropped gesture is a notice for the person. Its id only positions the notice,
        // which still belongs on screen if the composer was replaced before either queue drained.
        let notice = value["type"] == "surface.dropped";
        let mut named = Vec::new();
        for key in ["id", "from"] {
            let Some((id, generation)) = value.get(key).and_then(Value::as_str).and_then(|w| w.rsplit_once('#')) else { continue };
            let generation = generation.parse::<u64>().ok();
            if notice && key == "id" && id == "composer:side" && generation.is_some() {
                value[key] = Value::String(id.to_string());
                continue;
            }
            if generation != self.generations.get(id).map(|g| g.number) {
                return None;
            }
            if let Some(generation) = generation {
                named.push((id.to_string(), generation));
            }
            value[key] = Value::String(id.to_string());
        }
        Some(Wired(named))
    }
}

/// Where Electron and the app it runs are (docs/shell.md, "The app bundle").
pub struct Pieces {
    /// Electron's executable.
    pub electron: PathBuf,
    /// The app Electron runs: its `package.json`, `dist` and `node_modules`.
    pub app: PathBuf,
    /// In the packaged app the helper is a packaged Electron, which runs its own app; from the
    /// repository Electron is told which folder to run.
    pub packaged: bool,
}

impl Pieces {
    /// What installation.rs decided: from a bundle, its helper and its app whatever the
    /// environment says; else `CADREGA_ROOT` (or the repository two folders up from where the
    /// shell runs) and `CADREGA_ELECTRON`.
    pub fn find() -> Self {
        let installation = crate::installation::layout();
        Self { electron: installation.electron.clone(), app: installation.app.clone(), packaged: installation.packaged() }
    }

    /// A shielded window requires the repository build of the helper before AppKit starts.
    pub fn require_shield(&self) {
        let desktop = self.app.join("dist/desktop");
        let main = std::fs::read(desktop.join("main.cjs")).unwrap_or_default();
        let marker = b"cadrega-helper-shield-v5";
        if self.packaged || !main.windows(marker.len()).any(|bytes| bytes == marker)
            || !desktop.join("check-shield.node").is_file()
            || !desktop.join("check-shield-preload.cjs").is_file()
            || !self.app.join("dist/core/check-core.cjs").is_file()
        {
            crate::shield::fail("repository helper shield unavailable; rebuild the desktop");
        }
    }

}

#[derive(Default)]
struct DraftWrites {
    sequence: std::sync::atomic::AtomicU64,
    latest: Mutex<HashMap<crate::composer::ComposerTarget, (u64, bool)>>,
    changed: std::sync::Condvar,
}

pub(crate) struct EditReceipt {
    target: crate::composer::ComposerTarget,
    seq: u64,
    edits: Arc<DraftWrites>,
}

impl EditReceipt {
    pub fn report(&self, saved: bool) {
        use std::collections::hash_map::Entry;
        let mut latest = self.edits.latest.lock().unwrap();
        if let Entry::Occupied(mut entry) = latest.entry(self.target.clone())
            && entry.get().0 == self.seq
        {
            if saved { entry.remove(); } else { entry.get_mut().1 = true; }
            self.edits.changed.notify_all();
        }
    }
}

pub struct Helper {
    edits: Arc<DraftWrites>,
    native_drafts: Arc<Mutex<crate::composer::host::NativeBindings>>,
    /// Set when supervision starts. It stays set across process and socket loss.
    started: bool,
    wake: Option<std::sync::mpsc::Sender<()>>,
    supervisor: Arc<Mutex<Option<UnixStream>>>,
    listener_stop: Option<UnixStream>,
    // The active attempt owns the deadline through the final core close.
    quit_deadline: Mutex<Option<crate::quit::Deadline>>,
    quit_reports: crate::quit::Reports,
    admission: Arc<Admission>,
    line: Arc<Mutex<Line>>,
    child: Arc<Mutex<Option<Child>>>,
    quitting: Arc<AtomicBool>,
    socket: PathBuf,
    /// Dropped after the helper has gone: it writes its last edits through the core.
    owned_core: Option<Core>,
    /// The helpers of other Computers this window holds (P1a, computer_helpers.rs), by the page
    /// each serves: what is said to one of those pages goes to its helper, never to this one.
    others: Mutex<HashMap<String, Arc<Helper>>>,
}

/// Where a message goes when the window holds other Computers' helpers.
enum Route {
    Ours,
    Unregistered,
    /// The helper of the page named.
    Theirs(Arc<Helper>),
    /// The window's own state (its frame, its sight, its theme, its accessibility token): every helper.
    All,
}

// Line::wire adds the generation of the open surface. The caller names only its base id.
fn bot_check_target(page: &str, label: &str) -> bool {
    if label.is_empty() || label.len() > 80 || !label.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')) {
        return false;
    }
    if page == crate::shell::OVERLAY { return true; }
    if let Some((pin, visit)) = page.strip_prefix("bot-create@").and_then(|name| name.split_once('/')) {
        return crate::front::Pin::new(pin).is_some() && !visit.starts_with('0')
            && visit.bytes().all(|c| c.is_ascii_digit())
            && visit.parse::<u64>().is_ok_and(|n| (1..=9_007_199_254_740_991).contains(&n));
    }
    matches!(crate::remote_tab::parse(page), Some((tab, None)) if tab.kind == crate::remote_tab::Kind::Bot)
}

fn work_check_target(page: &str, label: &str) -> bool {
    if label.is_empty() || label.len() > 80 || !label.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')) {
        return false;
    }
    matches!(page, crate::column::COMPOSER | crate::side::SIDE_COMPOSER | crate::panel::activity::ACTIVITY)
        || page.strip_prefix("composer@").and_then(crate::front::Pin::new).is_some()
        || crate::remote_tab::activity_owner(page).is_some()
        || page.strip_prefix("chat:").is_some_and(cadrega_core_client::is_chat_id)
}

fn lazy_window(requires_admission: bool, eager: Option<&str>) -> bool {
    !requires_admission && eager != Some("1")
}

impl Helper {
    /// Starts the core and supervises Electron (from the repository, or from the bundle: `pieces`),
    /// with `switches` on Electron's command line (Chromium's, as `--use-mock-keychain` for a
    /// test instance), both in `environment` (env.rs), and returns with what they will say.
    pub fn start(pieces: &Pieces, switches: &[String], environment: &Environment) -> (Self, UnboundedReceiver<Event>) {
        Self::start_for(pieces, switches, environment, crate::core::shared_window(), None)
    }

    /// The same start for the Computer named (P1a): `None`, this process's own core and helper;
    /// `Some`, that Computer's Connect client (`client`: the single window's helper's, its door
    /// the helper's table) and an Electron told it is a window on that Computer, a profile of its
    /// own inside that Computer's window folder as userData (never the mirror window's), started
    /// beside this window's own helper (`CADREGA_SECOND_HELPER`: no pill, no deck).
    pub fn start_for(pieces: &Pieces, switches: &[String], environment: &Environment, computer: Option<std::sync::Arc<crate::computer_hold::Window>>, client: Option<crate::computer_helpers::ClientStart>) -> (Self, UnboundedReceiver<Event>) {
        // In this shell's own temporary folder, a name nothing else wrote (installation.rs
        // `own_socket`): bound without removing anything first.
        let socket = crate::installation::own_socket("shell").expect("the shell's own folder");
        let listener = UnixListener::bind(&socket).expect("the shell's socket");
        let quit_reports = crate::quit::Reports::default();
        let admission = Arc::default();
        let (tx, rx) = unbounded();
        let lazy = lazy_window(computer.is_some() || client.is_some() || crate::shield::enabled()
            || crate::installation::layout().collaudo.is_some(), crate::switches::eager_helper());
        let (wake, requests) = std::sync::mpsc::channel();
        let grace = idle_grace(crate::switches::helper_idle_ms());
        let keychain = crate::platform::keychain::Road::policy(switches);
        let native_drafts = Arc::new(Mutex::new(crate::composer::host::NativeBindings {
            location: Some(crate::composer::drafts_arbiter::Location {
                folder: computer.as_ref().map_or_else(crate::core::app_data_dir, |w| w.folder.clone()),
                window: computer.clone(),
                mirror: computer.is_some() && client.is_none(),
                road: keychain,
            }),
            ..Default::default()
        }));
        let composer_core = native_drafts.clone();
        let stopped_composer = native_drafts.clone();
        let line = Arc::new(Mutex::new(Line {
            lazy: lazy.then(|| Lazy { supervisor_offline: true, ..Lazy::new(wake.clone(), grace) }),
            bundle_admission: pieces.packaged && crate::composer::host::enabled(),
            admission: Arc::clone(&admission), reports: quit_reports.clone(),
            notices: Some(tx.clone()), ..Line::default()
        }));
        let electron = pieces.electron.clone();
        if !pieces.app.join("dist/desktop/main.cjs").is_file() {
            eprintln!("helper: no app built in {} (pnpm build)", pieces.app.display());
        }

        let child = Arc::new(Mutex::new(None));
        // The key another Computer's page keeps its drafts under, for its helper (never its client).
        let drafts = client.as_ref().map(|c| c.drafts.clone());
        let in_window = client.as_ref().map(|c| InWindowHelper { profile: c.profile.clone(), ready_within: COMPUTER_READY });
        // The core first; every helper is told where it is, the one connected now as soon
        // as the core is up.
        let (told, hung) = (line.clone(), child.clone());
        let stopped = tx.clone();
        let native = tx.clone();
        let quitting = Arc::new(AtomicBool::new(false));
        let supervisor = Arc::new(Mutex::new(None));
        let (stopped_line, stopped_control) = (line.clone(), supervisor.clone());
        let (control, closing) = (supervisor.clone(), quitting.clone());
        let core = Core::start_for(
            computer.clone(),
            client,
            &pieces.app,
            &crate::installation::layout().runtime,
            environment,
            keychain,
            move |ready| {
                let message = ToHelper::CoreReady { url: ready.url.clone(), token: ready.token.clone(), link: ready.link.clone() };
                let Ok(text) = serde_json::to_string(&message) else { return };
                composer_core.lock().unwrap().ready(&ready.url, &ready.token);
                let mut line = told.lock().unwrap();
                if line.core.as_ref() != Some(&text) { line.retire_composer(); }
                line.core_at = Some(Instant::now());
                let written = line.write(format!("{text}\n").as_bytes());
                line.core = Some(text);
                drop(line);
                if !written {
                    end(&hung);
                }
                if lazy {
                    supervise_desktop(&ready.link, &told, &control, &closing);
                    let _ = native.unbounded_send(Event::CoreReady { url: ready.url, token: ready.token });
                }
            },
            move |code| {
                {
                    let mut line = stopped_line.lock().unwrap();
                    if let Some(lazy) = line.lazy.as_mut() {
                        lazy.supervisor_epoch += 1;
                        lazy.supervisor_offline = true;
                    }
                    if let Some(stream) = stopped_control.lock().unwrap().take() {
                        let _ = stream.shutdown(std::net::Shutdown::Both);
                    }
                }
                stopped_composer.lock().unwrap().disconnected();
                if crate::shield::enabled() && code == Some(crate::shield::VIOLATION) {
                    crate::shield::fail("the core reported a shield violation");
                }
                let _ = stopped.unbounded_send(Event::CoreStopped(code));
            },
        );
        // One that could not start is not running either: the window says so, rather than
        // wait for it.
        if core.is_none() {
            let _ = tx.unbounded_send(Event::CoreStopped(None));
        }

        let (accepted, heard, started) = (line.clone(), tx.clone(), child.clone());
        let (listener_stop, stop) = UnixStream::pair().expect("helper listener cancellation");
        std::thread::spawn(move || listen_until(listener, accepted, heard, started, Some(stop)));

        // The checks' control endpoint acts on this process's own helper and core (one receipt,
        // one socket), never on another Computer's held beside them.
        if in_window.is_none() {
            crate::shield_control::listen(child.clone(), core.as_ref().and_then(Core::check_child));
        }
        let watch = Watch {
            computer,
            in_window,
            drafts,
            electron,
            app: pieces.app.clone(),
            packaged: pieces.packaged,
            switches: switches.to_vec(),
            environment: environment.clone(),
            socket: socket.clone(),
            line: line.clone(),
            child: child.clone(),
            quitting: quitting.clone(),
            tx,
            stall: STALL,
        };
        std::thread::spawn(move || watch.supervise(lazy.then_some(requests)));
        (Self { edits: Default::default(), native_drafts, started:true, wake: lazy.then_some(wake), supervisor, listener_stop:Some(listener_stop), quit_deadline: Mutex::default(), quit_reports, admission, line, child, quitting, socket, owned_core: core, others: Mutex::default() }, rx)
    }

    /// Another Computer's helper serves `page` from now: what is said to that page goes to it.
    pub fn hold_page(&self, page: &str, helper: Arc<Helper>) {
        self.others.lock().unwrap().insert(page.to_string(), helper);
    }

    /// That page is no other helper's any more (its helper gone or ended).
    pub fn release_page(&self, page: &str) {
        self.others.lock().unwrap().remove(page);
    }

    /// The other Computer's helper that serves a page, if one does.
    pub fn other_for(&self, page: &str) -> Option<Arc<Helper>> {
        self.others.lock().unwrap().get(page).cloned()
    }

    /// Whether the helper a page belongs to is up.
    pub fn is_up_for(&self, page: &str) -> bool {
        match self.other_for(page) {
            Some(other) => other.is_up(),
            None => !crate::remote_tab::routed(page) && !page.starts_with("bot-create@") && self.is_up(),
        }
    }

    /// Where a message goes: one that names a page, to the helper that serves it; the window's own
    /// state, to every helper; everything else, to this Mac's.
    fn route(&self, message: &ToHelper, value: &Value) -> Route {
        match message {
            ToHelper::Window { .. } | ToHelper::Sight { .. } | ToHelper::BrowserTheme { .. } | ToHelper::Accessibility { .. } => Route::All,
            // What is said to a page, and the checks' questions about one, name it as `id`, as
            // the wire reads them (`Line::wire`): so no message for one of those pages is left out
            // by a list kept by hand. Any other `id` (an application's for `open.with`) is not a page.
            _ => {
                let kind = value["type"].as_str().unwrap_or_default();
                if kind.starts_with("surface.") || kind.starts_with("check.") {
                    if let Some(page) = value["id"].as_str() {
                        let work_check = kind == "check.t4-work-page";
                        let paired_page = crate::remote_tab::routed(page) || page.starts_with("bot-create@")
                            || (work_check && page.starts_with("composer@"));
                        let bot_check = kind == "check.t4-bot-page";
                        if bot_check && !(crate::script::t4_bot_pages_enabled()
                            && value["label"].as_str().is_some_and(|label| bot_check_target(page, label))) {
                            return Route::Unregistered;
                        }
                        if work_check && !(crate::script::t4_work_pages_enabled()
                            && value["label"].as_str().is_some_and(|label| work_check_target(page, label))) {
                            return Route::Unregistered;
                        }
                        if paired_page && kind.starts_with("check.") {
                            let allowed = kind == "check.p4-media"
                                || (kind == "check.t1-page" && crate::script::t1_enabled())
                                || (kind == "check.t3-page" && crate::script::t3_pages_enabled())
                                || bot_check || work_check;
                            if !allowed || !crate::shield::enabled() {return Route::Unregistered;}
                        }
                        if let Some(helper) = self.other_for(page) { return Route::Theirs(helper); }
                        if paired_page { return Route::Unregistered; }
                    }
                }
                Route::Ours
            }
        }
    }

    /// Called on the registered page's helper, also when a rendered frame loses its authority.
    pub fn bind_browser(&self, page: &str, target: Option<crate::remote_tab::browser::Envelope>) -> bool {
        self.line.lock().unwrap().browser_inputs.get_mut(page).is_some_and(|s| s.bind(target))
    }

    pub fn was_started(&self) -> bool {
        self.started && (self.wake.is_none() || self.line.lock().unwrap().lazy.as_ref().is_some_and(|l| l.wanted))
    }

    /// Only call at a real desktop dependency, including a service without a surface.
    pub(crate) fn demand(&self) {
        if let Some(lazy) = &mut self.line.lock().unwrap().lazy { lazy.demand(); }
    }

    pub(crate) fn opened_after_loss(&self, page: &str) -> bool {
        let line = self.line.lock().unwrap();
        line.lazy.is_some() && !line.failed && line.generations.contains_key(page)
    }

    pub(crate) fn accepts_open(&self, page: &str) -> bool {
        if let Some(other) = self.other_for(page) { return other.is_up(); }
        if crate::remote_tab::routed(page) || page.starts_with("bot-create@") { return false; }
        let line = self.line.lock().unwrap();
        line.up || (line.lazy.is_some() && !line.failed && !self.quitting.load(Ordering::Acquire))
    }
    /// No shell window is opened before the started helper acknowledges the native shield.
    pub fn wait_for_shield(&self, mut stopped: impl FnMut() -> bool) -> bool {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            if stopped() { return false; }
            {
                let line = self.line.lock().unwrap();
                if line.shield_armed != 0 && line.shield_armed == line.start && line.stream.is_some() {
                    return true;
                }
            }
            if Instant::now() >= deadline {
                crate::shield::fail("the helper did not acknowledge its native shield");
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Whether the helper is ready: surfaces can be opened.
    pub fn is_up(&self) -> bool {
        self.line.lock().unwrap().up
    }

    pub(crate) fn native_composer_connection(self: &Arc<Self>, computer: &crate::composer::ComposerComputer, identity: Option<crate::broker::model::Identity>) -> Option<Arc<crate::composer::host::Connection>> {
        use crate::composer::{ComposerComputer, drafts_arbiter::Arbiter, host::Connection};
        let mut native = self.native_drafts.lock().unwrap();
        if self.quitting.load(Ordering::Acquire) { return None; }
        let pin = match (computer, identity.as_ref()) {
            (ComposerComputer::Local, None) => crate::core::window().map_or("local", |w| w.key.as_str()),
            (ComposerComputer::Paired(pin), Some(id)) if pin == &id.computer => pin.as_str(),
            _ => return None,
        };
        if let Some(bound) = &native.writer && bound.identity == identity && bound.active() { return Some(bound.clone()); }
        let endpoint = native.endpoint.clone()?;
        if let Some(old) = native.writer.take() { old.retire(); }
        if native.arbiter.is_none() {
            let location = native.location.take()?;
            let weak = Arc::downgrade(self);
            let dest = computer.clone();
            let peer = identity.clone();
            let migrate = move || weak.upgrade().ok_or("Helper chiuso")?.load_legacy_drafts(&dest, peer.clone());
            native.arbiter = Some(Arbiter::new(location,pin,Box::new(migrate)));
        }
        let bound = Connection::native(computer.clone(),endpoint,identity,native.arbiter.as_ref()?.clone());
        native.writer = Some(bound.clone());
        Some(bound)
    }

    // Called exclusively by the archive worker after inspecting a non-empty legacy file.
    fn load_legacy_drafts(&self, computer: &crate::composer::ComposerComputer, identity: Option<crate::broker::model::Identity>) -> Result<Value, String> {
        let deadline = Instant::now() + Duration::from_secs(30);
        let legacy = loop {
            if let Some(binding) = self.composer_connection(computer, identity.clone()) { break binding; }
            if Instant::now() >= deadline || self.quitting.load(Ordering::Acquire) {
                return Err("Archivio precedente non disponibile".into());
            }
            std::thread::sleep(Duration::from_millis(50));
        };
        // A load without a key only reads. It cannot consume a renderer localStorage draft.
        let result = legacy.drafts.command(serde_json::json!({"op":"load"}));
        let mut line = self.line.lock().unwrap();
        if line.composer.as_ref().is_some_and(|c| Arc::ptr_eq(c, &legacy)) { line.retire_composer(); }
        result
    }

    pub(crate) fn composer_connection(&self, computer: &crate::composer::ComposerComputer, identity: Option<crate::broker::model::Identity>) -> Option<Arc<crate::composer::host::Connection>> {
        let mut line = self.line.lock().unwrap();
        if self.quitting.load(Ordering::Acquire) { return None }
        match (computer, identity.as_ref()) {
            (crate::composer::ComposerComputer::Local, None) => {}
            (crate::composer::ComposerComputer::Paired(pin), Some(id)) if pin == &id.computer => {}
            _ => return None,
        }
        // A helper asked to retire binds nothing new: if it goes, the demand starts the next one.
        if !line.up || line.lazy.as_ref().is_some_and(|lazy| lazy.asked.is_some()) {
            if line.core.is_some() && let Some(lazy) = &mut line.lazy { lazy.demand(); }
            return None;
        }
        if let Some(bound) = &line.composer && bound.identity == identity && bound.active() { return Some(bound.clone()) }
        line.retire_composer();
        let ready: Value = serde_json::from_str(line.core.as_deref()?).ok()?;
        let endpoint = cadrega_core_client::Endpoint::new(ready["url"].as_str()?, ready["token"].as_str()?).ok()?;
        let socket = Arc::downgrade(&self.line);
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let generation = NEXT.fetch_add(1,Ordering::Relaxed);
        let connection = line.connection;
        let exchange = move |frame: Value| {
            let socket = socket.upgrade().ok_or("Helper chiuso")?;
            let id = frame["requestId"].as_str().ok_or("Richiesta senza ID")?.to_owned();
            let (send, receive) = std::sync::mpsc::channel();
            {
                let mut line = socket.lock().unwrap();
                if !line.up || !line.current_socket(connection) || line.composer.as_ref().is_none_or(|b|b.generation!=generation || !b.active())
                    || line.lazy.as_ref().is_some_and(|lazy| lazy.asked.is_some()) {
                    return Err(cadrega_i18n::t("shell.composer.connectionChanged").into());
                }
                line.draft_requests.insert(id.clone(), send);
                let mut bytes = serde_json::to_vec(&frame).map_err(|e| e.to_string())?;
                bytes.push(b'\n');
                if !line.write(&bytes) { return Err("Helper disconnesso".into()); }
            }
            let reply = receive.recv_timeout(Duration::from_secs(30));
            socket.lock().unwrap().draft_requests.remove(&id);
            reply.map_err(|e| e.to_string())
        };
        let bound = crate::composer::host::Connection::new(generation,computer.clone(), endpoint, identity, Box::new(exchange));
        line.composer = Some(bound.clone());
        Some(bound)
    }

    /// The loopback origin its core said it is at (its ready line), once it said it.
    pub fn core_origin(&self) -> Option<String> {
        let line = self.line.lock().unwrap();
        let said: serde_json::Value = serde_json::from_str(line.core.as_deref()?).ok()?;
        said.get("url").and_then(|u| u.as_str()).map(String::from)
    }

    /// Whether the shell stopped starting helpers: two starts in a row showed the sign that their
    /// `ready` would not come (`Stall`), and the window has nothing to show until Cadrega is opened
    /// again.
    pub fn failed(&self) -> bool {
        self.line.lock().unwrap().failed
    }

    /// The helper's process now, for checks that end it.
    pub fn pid(&self) -> Option<u32> {
        self.child.lock().unwrap().as_ref().map(Child::id)
    }

    /// Register on the UI thread before scheduling the disk worker. The latest revision
    /// for each composer (including paired ones) must have a durable receipt at quit.
    pub(crate) fn pending_edit(&self, target: crate::composer::ComposerTarget) -> EditReceipt {
        let edits = self.edits.clone();
        let seq = edits.sequence.fetch_add(1, Ordering::Relaxed);
        edits.latest.lock().unwrap().insert(target.clone(), (seq, false));
        EditReceipt { target, seq, edits }
    }

    pub(crate) fn edit_revisions(&self) -> Vec<(crate::composer::ComposerTarget, u64)> {
        self.edits.latest.lock().unwrap().iter().map(|(target, (seq, _))| (target.clone(), *seq)).collect()
    }

    pub(crate) fn discard_revisions(&self, shown: &[(crate::composer::ComposerTarget, u64)]) {
        let mut edits = self.edits.latest.lock().unwrap();
        for (target, seq) in shown {
            if edits.get(target).is_some_and(|(current, _)| current == seq) { edits.remove(target); }
        }
    }

    pub(crate) fn flush_edits(&self) -> bool {
        let edits = self.edits.latest.lock().unwrap();
        let (latest, _) = self.edits.changed.wait_timeout_while(edits, Duration::from_secs(3),
            |pending| !pending.is_empty() && !pending.values().any(|(_, failed)| *failed)).unwrap();
        latest.is_empty()
    }

    pub(crate) fn cancel_launches(&self) {
        self.quitting.store(true, Ordering::SeqCst);
        self.native_drafts.lock().unwrap().shutdown();
        if let Some(wake) = &self.wake { let _ = wake.send(()); }
    }

    /// A retired Computer cannot open pages. Finish an unconnected start now, while
    /// we still own its process. A connected helper has a socket for normal teardown.
    pub(crate) fn retire_computer(&self) {
        self.cancel_launches();
        if !self.admission.retire_waiting() { return; }
        let mut slot = self.child.lock().unwrap();
        if let Some(child) = slot.as_mut() {
            let _ = child.kill();
            if let Ok(status) = child.wait() {
                check_shield_status(child.id(), status);
                slot.take();
            }
        }
    }

    /// The chat a surface's keyboard types into from now (the composer's page): its keyboard's and
    /// input method's messages from here carry it.
    pub fn set_chat(&self, id: &str, chat: &str) {
        if let Some(other) = self.other_for(id) {
            return other.set_chat(id, chat);
        }
        let mut line = self.line.lock().unwrap();
        line.bands.remove(id);
        line.chats.insert(id.to_string(), chat.to_string());
    }

    pub fn set_band(&self, id:&str, chat:Option<&str>, generation:u64) {
        if let Some(other) = self.other_for(id) { return other.set_band(id,chat,generation); }
        let mut line = self.line.lock().unwrap();
        line.bands.insert(id.into(),generation);
        match chat {
            Some(chat) => { line.chats.insert(id.into(),chat.into()); }
            None => { line.chats.remove(id); }
        }
    }

    /// The state a surface is in now, as the shell gave it: the messages for it from here carry it.
    pub fn set_epoch(&self, id: &str, epoch: u64) {
        if let Some(other) = self.other_for(id) {
            return other.set_epoch(id, epoch);
        }
        self.line.lock().unwrap().epochs.insert(id.to_string(), epoch);
    }

    /// An acknowledged close can no longer receive messages. A later generation of the
    /// same name (an already-replaced browser view or visual island) keeps all its state.
    pub fn forget_closed(&self, wire: &str) {
        let Some((id, generation)) = wire.rsplit_once('#') else { return };
        let mut line = self.line.lock().unwrap();
        if line.generations.get(id).map(|g| g.number).is_none_or(|g| generation.parse::<u64>() != Ok(g)) { return; }
        line.generations.remove(id);
        line.epochs.remove(id);
        line.bands.remove(id);
        line.chats.remove(id);
        line.browser_inputs.remove(id);
    }

    /// True only for the document the helper still holds under this name. A new
    /// generation starts clean, including after a helper restart or a pool eviction.
    pub fn island_received_text(&self, id: &str) -> bool {
        self.line.lock().unwrap().generations.get(id).is_some_and(|g| g.island_received_text)
    }

    pub fn settings_input(&self) -> Option<Instant> {
        self.line.lock().unwrap().settings_input
    }

    /// The generation the helper holds a surface under: for checks, and for a close to be
    /// matched to the helper's word that it is done (`surface.closed`).
    pub fn generation(&self, id: &str) -> Option<u64> {
        if let Some(other) = self.other_for(id) {
            return other.generation(id);
        }
        self.line.lock().unwrap().generations.get(id).map(|g| g.number)
    }

    /// No helper: the window drawn from a fixture. What is sent waits forever, and nothing
    /// is ever said.
    /// A helper on one end of a socket pair, its line up: what the shell sends it can be read,
    /// as the helper would get it, on the other end (the tests').
    #[cfg(test)]
    pub fn piped() -> (Self, UnixStream) {
        let (ours, theirs) = UnixStream::pair().unwrap();
        let quit_reports = crate::quit::Reports::default();
        quit_reports.peer_connected(0);
        let line = Line { reports:quit_reports.clone(), stream: Some(ours), up: true, ..Default::default() };
        line.admission.take_socket().unwrap();
        (Self { edits: Default::default(), native_drafts:Default::default(), started:true, wake:None, supervisor:Default::default(), listener_stop:None, quit_deadline: Mutex::default(), quit_reports, admission: line.admission.clone(), line: Arc::new(Mutex::new(line)), child: Arc::default(), quitting: Arc::new(AtomicBool::new(true)), socket: PathBuf::new(), owned_core: None, others: Mutex::default() }, theirs)
    }

    #[cfg(test)]
    pub(crate) fn enable_composer_for_test(&self) {
        self.native_drafts.lock().unwrap().ready("http://127.0.0.1:9", "test");
        self.native_drafts.lock().unwrap().location = Some(crate::composer::drafts_arbiter::Location {
            folder: PathBuf::new(), window: None, mirror: false, road: crate::platform::keychain::Road::None,
        });
        self.line.lock().unwrap().core = Some(serde_json::json!({"url":"http://127.0.0.1:9","token":"test"}).to_string());
        self.quitting.store(false, Ordering::Release);
    }

    #[cfg(test)]
    pub(crate) fn sleeping_composer_for_test(folder: PathBuf) -> (Self, std::sync::mpsc::Receiver<()>) {
        let (mut helper, _) = Self::none();
        let (wake, requests) = std::sync::mpsc::channel();
        helper.enable_composer_for_test();
        helper.native_drafts.lock().unwrap().location = Some(crate::composer::drafts_arbiter::Location {
            folder, window: None, mirror: false, road: crate::platform::keychain::Road::Mock,
        });
        helper.line.lock().unwrap().lazy = Some(Lazy::new(wake.clone(), None));
        helper.wake = Some(wake);
        helper.started = true;
        (helper, requests)
    }

    #[cfg(test)]
    pub(crate) fn ready_for_test() -> Self {
        let (helper, _) = Self::none();
        helper.line.lock().unwrap().up = true;
        helper
    }

    pub fn none() -> (Self, UnboundedReceiver<Event>) {
        let (_tx, rx) = unbounded();
        let reports = crate::quit::Reports::default();
        let line = Line { reports:reports.clone(), ..Default::default() };
        (Self { edits: Default::default(), native_drafts:Default::default(), started:false, wake:None, supervisor:Default::default(), listener_stop:None, quit_deadline: Mutex::default(), quit_reports:reports, admission: line.admission.clone(), line:Arc::new(Mutex::new(line)), child: Arc::default(), quitting: Arc::new(AtomicBool::new(true)), socket: PathBuf::new(), owned_core: None, others: Mutex::default() }, rx)
    }

    pub fn preflight(&self, mode: crate::quit::Mode) -> (u64, futures::channel::oneshot::Receiver<crate::quit::Outcome>) {
        let line = self.line.clone();
        let deadline = *self.quit_deadline.lock().unwrap().get_or_insert_with(crate::quit::Deadline::new);
        crate::quit::begin(mode, deadline, &self.quit_reports, move |id, deadline, reply| {
            let mut line = line.lock().unwrap();
            if id <= line.last_quit { return; }
            if line.last_quit != 0 {
                let old = line.last_quit;
                line.write_quit(old, crate::quit::Mode::Ordinary, deadline, Some(true));
            }
            line.last_quit = id;
            line.quit_reply = Some(reply);
            line.write_quit(id, mode, deadline, None);
        })
    }

    /// Without AppKit this is the last decision before Drop. A waiter may
    /// finish on a socket that was replaced before this task was polled again.
    pub async fn flush_before_exit(&self) {
        let mode = crate::quit::Mode::FlushOnly;
        loop {
            let (id, done) = self.preflight(mode);
            let deadline = self.quit_deadline().expect("preflight installed its deadline");
            let _ = done.await;
            self.quit_reports.log_current();
            if Instant::now() >= deadline.end || self.quit_reports.can_reply(id, mode, deadline) {
                return;
            }
            self.release_seals(id);
        }
    }

    pub fn quit_reports(&self) -> &crate::quit::Reports { &self.quit_reports }
    pub fn quit_deadline(&self) -> Option<crate::quit::Deadline> { *self.quit_deadline.lock().unwrap() }
    pub fn force_deadline(&self, deadline: Option<crate::quit::Deadline>) { *self.quit_deadline.lock().unwrap() = deadline; }
    pub fn log_late_quit(&self) {
        if let Some(deadline) = *self.quit_deadline.lock().unwrap() { self.quit_reports.log_late_dispatch(deadline); }
    }

    /// Release the ordinary editing ticket while AppKit keeps its question.
    pub fn await_question(&self, id:u64) {
        self.quit_reports.release(id);
        self.quit_deadline.lock().unwrap().take();
        let line = self.line.clone();
        std::thread::spawn(move || {
            let mut line = line.lock().unwrap();
            if line.last_quit <= id && line.released_through < id {
                line.last_quit = id;
                line.write_question(id);
            }
        });
    }

    pub fn keep_open(&self, id: u64) {
        self.quit_reports.release(id);
        self.quit_deadline.lock().unwrap().take();
        self.release_seals(id);
    }

    /// An ordinary post-wake decision starts a new window. A forced or
    /// signal-driven collection keeps its original budget and consent log.
    pub fn restart_quit(&self, id: u64, mode: crate::quit::Mode) {
        if mode == crate::quit::Mode::Ordinary { self.keep_open(id); }
        else { self.release_seals(id); }
    }

    pub fn release_seals(&self, id: u64) {
        self.quit_reports.expire_receipts(id);
        // Keep the last names until this owner certifies them or the person discards them.
        let line = self.line.clone();
        std::thread::spawn(move || {
            let mut line = line.lock().unwrap();
            if line.last_quit > id { return; }
            line.last_quit = id;
            line.write_quit(id, crate::quit::Mode::Ordinary, crate::quit::Deadline { end: Instant::now() }, Some(true));
        });
    }

    pub fn send(&self, message: &ToHelper) {
        // A picture's destination, by THE rule (installation.rs `destination`), checked again where
        // every message leaves: never a relative path, never outside a folder this process holds.
        if let ToHelper::Capture { path, folder, .. } | ToHelper::CapturePointer { path, folder, .. } = message
            && crate::installation::destination(std::path::Path::new(path)).is_none_or(|allowed| allowed.folder != *folder)
        {
            eprintln!("helper: no picture is asked for {path}: not in a folder this shell made and holds");
            return;
        }
        let Ok(value) = serde_json::to_value(message) else { return };
        match self.route(message, &value) {
            Route::Unregistered => return,
            Route::Theirs(other) => return other.send_line(value),
            Route::All => {
                let mut seen = std::collections::HashSet::new();
                let others: Vec<_> = self.others.lock().unwrap().values()
                    .filter(|other| seen.insert(Arc::as_ptr(other))).cloned().collect();
                for other in others {
                    other.send_line(value.clone());
                }
            }
            Route::Ours => {}
        }
        self.send_line(value);
    }

    fn send_line(&self, mut value: Value) {
        let mut line = self.line.lock().unwrap();
        let up = line.up;
        if line.failed || (line.lazy.is_some() && self.quitting.load(Ordering::Acquire)) { return; }
        if value["type"] == "openers" && (up || line.lazy.is_some()) {
            if line.openers_pending { return; }
            line.openers_pending = true;
        }
        if let Some(lazy) = &mut line.lazy {
            let kind = value["type"].as_str().unwrap_or_default();
            match kind {
                kind if Lazy::snapshot(kind) => {
                    if !lazy.remember(&value) {
                        line.fail_startup("global state exceeds startup byte limit");
                        return;
                    }
                }
                "openers" => lazy.demand(),
                "surface.open" => lazy.demand(),
                "surface.browser" | "open.with" | "browser.action" | "browser.control"
                | "browser.suggest" | "browser.forget" | "browser.clearHistory" => lazy.desktop_service(),
                _ => {}
            }
            if !lazy.wanted { return; }
        } else if !up { return; }
        if !line.wire(&mut value) {
            return;
        }
        // Whatever it is told from here, the helper has not yet said it is quiescent after it. Only
        // a line that leaves (or waits to) clears the hint: every line the helper takes counts as
        // work while it takes it (shell-host.ts `receive`), so it says quiet again after it.
        if let Some(lazy) = &mut line.lazy {
            lazy.quiescent = false;
            lazy.idle_since = None;
        }
        // While a retirement waits for its answer, lines wait too (`Lazy`): for this helper if it
        // stays, for the next one if it goes. None reaches a helper that already let its core go.
        let holding = line.lazy.as_ref().is_some_and(|lazy| lazy.asked.is_some());
        if !up || holding {
            if !line.lazy.as_mut().unwrap().enqueue(value) {
                line.fail_startup("startup queue limit exceeded");
            }
            return;
        }
        let written = line.write_value(&value);
        drop(line);
        // A helper that does not take what it is told is hung (or gone): ended, the watch
        // starts another, and the window opens its pages again on that one.
        if !written {
            end(&self.child);
        }
    }
}

/// Listen for requests held by the core's authenticated desktop link. An older core
/// closes an unknown handshake: start its desktop so those requests still work.
fn supervise_desktop(link: &crate::core::Link, line: &Arc<Mutex<Line>>,
    control: &Arc<Mutex<Option<UnixStream>>>, closing: &Arc<AtomicBool>) {
    let (line, control, closing) = (line.clone(), control.clone(), closing.clone());
    let link = link.clone();
    let epoch = {
        let mut state = line.lock().unwrap();
        let Some(lazy) = state.lazy.as_mut() else { return };
        lazy.supervisor_epoch += 1;
        lazy.supervisor_offline = true;
        if let Some(old) = control.lock().unwrap().take() { let _ = old.shutdown(std::net::Shutdown::Both); }
        lazy.supervisor_epoch
    };
    std::thread::spawn(move || {
        let mut delay = Duration::from_millis(100);
        loop {
            let mut listen = || -> std::io::Result<()> {
                let mut socket = UnixStream::connect(&link.path)?;
                socket.set_write_timeout(Some(WRITE_DEADLINE))?;
                socket.set_read_timeout(Some(WRITE_DEADLINE))?;
                {
                    let state = line.lock().unwrap();
                    if closing.load(Ordering::Acquire) || state.lazy.as_ref().is_none_or(|l| l.supervisor_epoch != epoch) { return Ok(()); }
                    *control.lock().unwrap() = Some(socket.try_clone()?);
                }
                writeln!(socket, "{}", serde_json::json!({"type":"link.supervise","token":link.token,"ack":true}))?;
                let mut reader = BufReader::new(socket);
                while let Some(text) = bounded_line(&mut reader, 1024) {
                    let Ok(value) = serde_json::from_str::<Value>(&text) else { break };
                    let mut state = line.lock().unwrap();
                    let Some(lazy) = state.lazy.as_mut().filter(|l| l.supervisor_epoch == epoch) else { break };
                    match value["type"].as_str() {
                        Some("link.supervised") => {
                            lazy.supervisor_offline = false;
                            reader.get_ref().set_read_timeout(None)?;
                            delay = Duration::from_millis(100);
                        }
                        Some("link.demand") => lazy.desktop_service(),
                        _ => break,
                    }
                }
                Ok(())
            };
            let _ = listen();
            {
                let mut state = line.lock().unwrap();
                let Some(lazy) = state.lazy.as_mut().filter(|l| l.supervisor_epoch == epoch) else { return };
                control.lock().unwrap().take();
                if closing.load(Ordering::Acquire) { return; }
                lazy.supervisor_offline = true;
                // Waking the fallback sends no work to an already connected desktop.
                let was_quiet = lazy.quiescent;
                lazy.desktop_service();
                lazy.quiescent = was_quiet;
            }
            std::thread::sleep(delay);
            delay = (delay * 2).min(Duration::from_secs(2));
            if closing.load(Ordering::Acquire) { return; }
        }
    });
}

/// Whether a message is the keyboard's or the input method's for a page: text, marked text, an
/// Edit menu command, a chord, or a key event (not the pointer's).
fn typed(value: &Value) -> bool {
    match value.get("type").and_then(Value::as_str) {
        Some("surface.commit" | "surface.compose" | "surface.edit" | "surface.key") => true,
        Some("surface.input") => value.pointer("/event/type").and_then(Value::as_str).is_some_and(|t| matches!(t, "rawKeyDown" | "keyDown" | "keyUp" | "char")),
        _ => false,
    }
}

/// The helpers' connections, as they come, for as long as the shell runs: only the helper this
/// shell started (`child`) is taken, known by the process at the other end (`from_own_child`);
/// another process of the same user that finds the socket is refused, and said.
#[cfg(test)]
fn listen(listener: UnixListener, line: Arc<Mutex<Line>>, tx: UnboundedSender<Event>, child: Arc<Mutex<Option<Child>>>) {
    listen_until(listener, line, tx, child, None)
}

fn listen_until(listener: UnixListener, line: Arc<Mutex<Line>>, tx: UnboundedSender<Event>,
    child: Arc<Mutex<Option<Child>>>, stop: Option<UnixStream>) {
    use std::os::fd::AsRawFd;
    loop {
        if let Some(stop) = &stop {
            let mut fds = [stop.as_raw_fd(), listener.as_raw_fd()]
                .map(|fd| libc::pollfd { fd, events: libc::POLLIN, revents: 0 });
            // Both descriptors are owned here until the poll completes.
            if unsafe { libc::poll(fds.as_mut_ptr(), 2, -1) } < 0 {
                if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted { continue; }
                return;
            }
            if fds[0].revents != 0 { return; }
        }
        let stream = listener.accept().map(|(stream, _)| stream);
        // An accept that fails (no descriptor free, this moment) is not the listener's end:
        // the helper started next must still find it.
        let Ok(stream) = stream else {
            std::thread::sleep(Duration::from_millis(100));
            continue;
        };
        // Decided on a thread of its own: a stranger's wait never holds the helper's connection.
        let (line, tx, child) = (line.clone(), tx.clone(), child.clone());
        std::thread::spawn(move || {
            if from_own_child(&stream, &child, OWN_CHILD_WITHIN) {
                accept(stream, &line, &tx);
            } else {
                eprintln!("helper: a connection from another process (pid {}) is refused: only this shell's helper connects", peer_pid(&stream).map_or_else(|| "unknown".into(), |pid| pid.to_string()));
            }
        });
    }
}

/// How long a connection waits for the helper it comes from to be the one held: the shell holds a
/// start's process just after spawning it, well before it can connect.
const OWN_CHILD_WITHIN: Duration = Duration::from_secs(2);

/// The process at the other end of a local socket, as the system says it (`LOCAL_PEERPID`).
pub(crate) fn peer_pid(stream: &UnixStream) -> Option<u32> {
    use std::os::fd::AsRawFd;
    let mut pid: libc::pid_t = 0;
    let mut length = std::mem::size_of::<libc::pid_t>() as libc::socklen_t;
    // SAFETY: getsockopt writes at most `length` bytes into `pid`, a descriptor this stream holds.
    let read = unsafe { libc::getsockopt(stream.as_raw_fd(), libc::SOL_LOCAL, libc::LOCAL_PEERPID, (&mut pid as *mut libc::pid_t).cast(), &mut length) };
    (read == 0 && pid > 0).then_some(pid as u32)
}

/// Whether `stream` comes from the helper this shell started and holds now (`child`), within `wait`.
fn from_own_child(stream: &UnixStream, child: &Mutex<Option<Child>>, wait: Duration) -> bool {
    let Some(peer) = peer_pid(stream) else { return false };
    let until = Instant::now() + wait;
    loop {
        if child.lock().unwrap().as_ref().is_some_and(|child| child.id() == peer) {
            return true;
        }
        if Instant::now() >= until {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// A helper's connection, which takes the place of the one before and belongs to the start
/// now: read on a thread of its own. Refused (dropped) when that start was stopped for the sign
/// that it would not come (`Stall`): it is the stopped one, connecting as it goes. The connection's number, if taken.
fn accept(stream: UnixStream, line: &Arc<Mutex<Line>>, tx: &UnboundedSender<Event>) -> Option<u64> {
    let mut writer = stream.try_clone().ok()?;
    // A helper that reads nothing must not hold whoever writes to it (`Line::write`).
    let _ = writer.set_write_timeout(Some(WRITE_DEADLINE));
    let (connection, start) = {
        let mut line = line.lock().unwrap();
        if line.failed || (line.stopped == line.start && line.start != 0) {
            return None;
        }
        // Claim the authenticated socket before sending its first byte. Line::connected
        // below still records completion of socket setup for the startup watchdog.
        let first_socket = line.admission.take_socket()?;
        let admission = if line.bundle_admission { Some("bundle") } else if crate::shield::enabled() { Some("check") }
            else if crate::shield::installed() { Some("installed") } else { None };
        if let Some(lane) = admission && writeln!(writer, "cadrega-shell:{lane}").is_err() {
            if first_socket { line.admission.wait_for_socket(); }
            return None;
        }
        if let Some(core) = line.core.as_ref() {
            let _ = writeln!(writer, "{core}");
        }
        // Invalidate receipts from the displaced socket at accept, even when
        // its reader has not observed EOF and the new peer has sent no roster.
        line.disconnect();
        line.connection += 1;
        line.reports.peer_connected(line.connection);
        line.stream = Some(writer);
        if let Some((id, mode, deadline)) = line.quit_request {
            if Instant::now() < deadline.end { line.write_quit(id, mode, deadline, None); }
            else { line.write_question(id); }
        } else if let Some(id) = line.question { line.write_question(id); }
        line.up = false;
        line.connected = line.start;
        (line.connection, line.start)
    };
    eprintln!("helper: start {start} connected");
    let (line, tx) = (line.clone(), tx.clone());
    std::thread::spawn(move || read(stream, connection, start, line, tx));
    Some(connection)
}

fn bounded_line(reader: &mut impl BufRead, limit: u64) -> Option<String> {
    let mut bytes = Vec::new();
    let mut frame = std::io::Read::take(reader, limit + 1);
    frame.read_until(b'\n', &mut bytes).ok()?;
    if bytes.pop()? != b'\n' { return None; }
    String::from_utf8(bytes).ok()
}

#[test]
fn native_reader_bounds_a_frame_before_decoding() {
    let mut data = &b"1234\n12345"[..];
    assert_eq!(bounded_line(&mut data, 4).as_deref(), Some("1234"));
    assert_eq!(bounded_line(&mut data, 4), None);
}

/// What a helper connection says, until it closes or another takes its place: one of start
/// `start`, whose first `ready` it marks.
fn read(stream: UnixStream, connection: u64, start: u64, line: Arc<Mutex<Line>>, tx: UnboundedSender<Event>) {
    let peer = peer_pid(&stream);
    let mut reader = BufReader::new(stream);
    // A legacy migration loads up to 200 drafts AND 200 attempts of 256 KiB
    // plus metadata in one answer. Keep even a partial line bounded.
    let lines: Box<dyn Iterator<Item = String>> = if crate::composer::host::enabled() {
        Box::new(std::iter::from_fn(|| bounded_line(&mut reader, 128 * 1024 * 1024)))
    } else {
        Box::new(reader.lines().map_while(Result::ok))
    };
    for text in lines {
        let Ok(mut value) = serde_json::from_str::<Value>(&text) else {
            eprintln!("helper: malformed JSON");
            continue;
        };
        let wired = {
            let mut line = line.lock().unwrap();
            if !line.current_socket(connection) {
                return;
            }
            if crate::shield::enabled() {
                if value.get("type").and_then(Value::as_str) == Some("shield.armed") {
                    if line.shield_armed == start { crate::shield::fail("duplicate helper shield acknowledgement"); }
                    let Some(pid) = peer else { crate::shield::fail("shield acknowledgement had no peer PID") };
                    eprintln!("shield pid {}: shield.armed helper pid {pid}", std::process::id());
                    line.shield_armed = start;
                    continue;
                }
                if line.shield_armed != start {
                    crate::shield::fail("unarmed helper sent a message");
                }
            }
            match value["type"].as_str() {
                Some("composer.drafts.answer") if crate::composer::host::enabled() => {
                    if let Some(tx) = value["requestId"].as_str().and_then(|id| line.draft_requests.remove(id)) { let _ = tx.send(value); }
                    continue;
                }
                Some("composer.drafts.changed") if crate::composer::host::enabled() => {
                    if let Some(binding) = &line.composer { binding.changed(&value); }
                    continue;
                }
                // The helper's word on its own work: the lifecycle's, never the window's.
                Some(crate::protocol::Quiescence::TYPE) => {
                    match serde_json::from_value::<crate::protocol::Quiescence>(value) {
                        Ok(word) => line.heard_quiescence(connection, word),
                        Err(error) => eprintln!("helper: invalid quiescence: {error}"),
                    }
                    continue;
                }
                _ => {}
            }
            let Some(named) = line.unwire_named(&mut value) else { continue };
            named
        };
        let surface_only = value.get("surfaceOnly").and_then(Value::as_bool) == Some(true);
        match serde_json::from_value::<FromHelper>(value) {
            Ok(FromHelper::QuitState { attempt_id, state, entries, confirmed, stalled, pages }) => {
                let mut line = line.lock().unwrap();
                if !line.current_socket(connection) || line.last_quit != attempt_id { continue; }
                if let Some(reply) = &line.quit_reply {
                    if reply.ordinary() && matches!(state, crate::quit::State::Allow) {
                        if reply.propose(connection, entries, pages) {
                            let mut bytes = serde_json::to_vec(&ToHelper::QuitCommit { attempt_id }).unwrap();
                            bytes.push(b'\n');
                            line.write(&bytes);
                        }
                    } else { reply.receive_roster(connection, if stalled {crate::quit::State::Stalled} else {state}, entries, confirmed, pages); }
                }
            }
            Ok(FromHelper::QuitSealed {attempt_id, page, entries}) => {
                let line = line.lock().unwrap();
                if line.current_socket(connection) && line.last_quit == attempt_id && let Some(reply) = &line.quit_reply {
                    reply.sealed_page(connection, page, entries);
                }
            }
            Ok(FromHelper::QuitCommitted { attempt_id, accepted, entries }) => {
                let line = line.lock().unwrap();
                if line.current_socket(connection) && line.last_quit == attempt_id &&
                    let Some(reply) = &line.quit_reply { reply.acknowledge(connection, accepted, entries); }
            }
            Ok(FromHelper::QuitInventory { entries, evidence, pages }) => {
                let line = line.lock().unwrap();
                if line.current_socket(connection) {
                    line.reports.inventory_with_pages(connection, entries, evidence, pages);
                }
            }
            Ok(message) => {
                if matches!(message, FromHelper::Openers { .. }) {
                    let mut line = line.lock().unwrap();
                    if !line.current_socket(connection) { return; }
                    line.openers_pending = false;
                }
                if matches!(message, FromHelper::Ready { .. }) {
                    let mut line = line.lock().unwrap();
                    if line.start != start || !line.current_socket(connection) { return; }
                    if !line.flush_startup(surface_only) { return; }
                    line.up = true;
                    line.said = start;
                }
                if tx.unbounded_send(Event::Message(message, wired)).is_err() {
                    return;
                }
            }
            Err(error) => eprintln!("helper: invalid message: {error}"),
        }
    }
    let mut line = line.lock().unwrap();
    if line.current_socket(connection) {
        // The ticket and its waiter survive until release, replacement, or deadline.
        line.disconnect();
    }
}

struct InWindowHelper {
    profile: Arc<Mutex<()>>,
    ready_within: Duration,
}

impl InWindowHelper {
    fn ready_by(&self, spawned: Instant, core_at: Option<Instant>) -> Instant {
        let client_deadline = spawned + CLIENT_CONNECT;
        core_at.unwrap_or(client_deadline).clamp(spawned, client_deadline) + self.ready_within
    }

    fn enter(&self, quitting: &AtomicBool) -> Option<std::sync::MutexGuard<'_, ()>> {
        let mut announced = false;
        while !quitting.load(Ordering::SeqCst) {
            match self.profile.try_lock() {
                Ok(owner) => return Some(owner),
                Err(std::sync::TryLockError::WouldBlock) => {
                    if !announced {
                        eprintln!("computer helper: waiting for its previous Electron to exit");
                        announced = true;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(std::sync::TryLockError::Poisoned(_)) => {
                    eprintln!("computer helper: could not confirm the previous Electron exited");
                    return None;
                }
            }
        }
        None
    }
}

/// Keeps a helper running: starts it, and again when it ends without being asked.
struct Watch {
    /// The Computer this helper is a window on, if not this process's own (P1a).
    computer: Option<std::sync::Arc<crate::computer_hold::Window>>,
    /// Started beside this window's own helper, for another Computer's pages.
    in_window: Option<InWindowHelper>,
    /// The key that Computer's page keeps its drafts under (computer_helpers.rs `Kept::drafts`):
    /// the same at every start for the app's life, while the door's secret is new each time.
    drafts: Option<String>,
    electron: PathBuf,
    app: PathBuf,
    packaged: bool,
    switches: Vec<String>,
    environment: Environment,
    socket: PathBuf,
    line: Arc<Mutex<Line>>,
    child: Arc<Mutex<Option<Child>>>,
    quitting: Arc<AtomicBool>,
    tx: UnboundedSender<Event>,
    /// The sign that a start will not come (`STALL`; the tests' is short).
    stall: Stall,
}

impl Watch {
    #[cfg(test)]
    fn run(self) { self.supervise(None); }

    fn supervise(self, requests: Option<std::sync::mpsc::Receiver<()>>) {
        // Only the worker waits. It keeps the pin's profile until its last Child is reaped,
        // including a kill at the end of Drop's graceful shutdown.
        let _profile = if let Some(helper) = &self.in_window {
            let Some(owner) = helper.enter(&self.quitting) else {
                if !self.quitting.load(Ordering::SeqCst) {
                    self.line.lock().unwrap().failed = true;
                    let _ = self.tx.unbounded_send(Event::Lost);
                }
                return;
            };
            Some(owner)
        } else { None };
        let mut pause = Duration::from_millis(250);
        // Starts in a row stopped for the sign that they would not come; one that said its
        // `ready` starts the count again.
        let mut missed = 0;
        // Starts in a row that ended finding their profile held (`PROFILE_HELD_TRIES`).
        let mut held_in_a_row = 0;
        loop {
            if let Some(requests) = &requests {
                while !self.line.lock().unwrap().lazy.as_ref().unwrap().wanted {
                    if self.quitting.load(Ordering::Acquire) || self.line.lock().unwrap().failed || requests.recv().is_err() { return; }
                }
            }
            if self.line.lock().unwrap().failed { return; }
            let started = Instant::now();
            let (start, recovering) = {
                let mut line = self.line.lock().unwrap();
                (line.begin(), self.in_window.is_none() && line.said != 0)
            };
            let mut command = Command::new(&self.electron);
            // One of Cadrega's own: the shell's environment, in the home folder, without anyone's
            // bootstrap options (installation.rs); the person's environment is never its.
            self.environment.apply(&mut command);
            crate::installation::own_child(&mut command);
            if !self.packaged {
                command.arg(&self.app);
            }
            // Spawned rather than opened: macOS holds the shell responsible for the helper and
            // all it starts, so the privacy prompts and their answers are Cadrega's.
            // Which Computer this window is on, if it is one: told by this shell, from its own door
            // (core.rs `open_door`), never passed on from outside.
            // With the window's folder as its door holds it (device:inode): Electron takes its
            // userData by path, and the helper checks that path still names this very folder
            // (apps/desktop/main.ts `holdThisComputer`, computer_hold.rs).
            let window = self.computer.as_deref();
            // Beside this window's own helper, another Computer's: a profile of its own inside that
            // Computer's window folder (computer_hold.rs `in_window_profile`), never the folder
            // itself, which is the mirror window's («Apri») userData: the two live together.
            let profile = match (window, self.in_window.is_some()) {
                (Some(window), true) => match window.in_window_profile() {
                    Ok(profile) => Some(profile),
                    Err(why) => {
                        eprintln!("helper: the profile of this Computer's helper in the window cannot be made ({why}); the helper does not start");
                        return;
                    }
                },
                _ => None,
            };
            let data = match &profile {
                Some((path, _)) => Some(path.clone()),
                None => crate::core::data_dir(),
            };
            let Some(data) = data.filter(|_| window.is_none_or(|window| window.pairing_unchanged())) else {
                eprintln!("helper: this window's folder or pairing changed since it opened; the helper does not start");
                return;
            };
            match window {
                Some(window) => command.env("CADREGA_COMPUTER", &window.pairing).env("CADREGA_WINDOW_FOLDER_ID", format!("{}:{}", window.identity.0, window.identity.1)),
                None => command.env_remove("CADREGA_COMPUTER").env_remove("CADREGA_WINDOW_FOLDER_ID"),
            };
            match &profile {
                Some((_, identity)) => command.env("CADREGA_PROFILE_FOLDER_ID", format!("{}:{}", identity.0, identity.1)),
                None => command.env_remove("CADREGA_PROFILE_FOLDER_ID"),
            };
            match self.drafts.as_deref().filter(|_| self.in_window.is_some()) {
                Some(drafts) => command.env("CADREGA_DRAFTS_KEY", drafts),
                None => command.env_remove("CADREGA_DRAFTS_KEY"),
            };
            // Beside this window's own helper, for another Computer's pages: it makes neither the
            // pill nor the deck, which are this Mac's and have one owner (apps/desktop/main.ts).
            if self.in_window.is_some() {
                command.env("CADREGA_SECOND_HELPER", "1");
            } else {
                command.env_remove("CADREGA_SECOND_HELPER");
            }
            command.env_remove("CADREGA_SHELL_HELPER_SHIELD").env_remove("CADREGA_HELPER_BACKGROUND");
            // A Collaudo still in the background (collaudo.rs): its helpers, this window's own and a
            // second one for another Computer's pages, show nothing and take nothing of the Mac
            // (apps/desktop/background.ts). Said at every start, as it is now.
            if crate::collaudo::background() {
                command.env("CADREGA_HELPER_BACKGROUND", "1");
            }
            if !self.packaged && crate::shield::enabled() {
                command.env("CADREGA_SHELL_HELPER_SHIELD", "1").arg("--use-mock-keychain");
            }
            // The check, spawn and registration share the lock with retirement. A closing
            // helper either owns this child or prevents the spawn altogether.
            let mut held = self.child.lock().unwrap();
            if self.quitting.load(Ordering::SeqCst) { return; }
            use std::os::unix::process::CommandExt;
            let spawned = command.process_group(0)
                .args(&self.switches)
                .env("CADREGA_SHELL_SOCKET", &self.socket)
                .env("CADREGA_DATA_DIR", data)
                // The shell's own executable: «Apri» opens a Computer in a window of its own with it.
                .env("CADREGA_SHELL_EXE", std::env::current_exe().and_then(std::fs::canonicalize).unwrap_or_default())
                .env_remove("ELECTRON_RUN_AS_NODE")
                .stdin(Stdio::null())
                .spawn();
            // The pid of the `Child` held below, unreaped until the loop below takes its status:
            // what it names is this start's process and no other.
            let pid = match spawned {
                Ok(child) => {
                    eprintln!("helper: started (pid {}, start {start})", child.id());
                    let pid = child.id();
                    *held = Some(child);
                    Some(pid)
                }
                // Not there this moment (the app replaced under the shell, say): tried again
                // after the pause, as a helper that ended at once is.
                Err(error) => {
                    eprintln!("helper: could not start Electron: {error}");
                    None
                }
            };
            drop(held);
            let spawned_at = Instant::now();
            // Watched until it connects, for the sign that it will not (`Stall`): the last time it
            // made progress (its CPU time grew by `cpu`, or its faults by `faults`), and what it
            // had done then. The clock starts once it runs (its first fault).
            let mut progress: Option<(Instant, Done)> = None;
            let mut waiting_ready = self.in_window.as_ref().filter(|_| pid.is_some());
            let mut replacement_pending = recovering && pid.is_some();
            let (mut watching, mut stalled) = (pid.is_some() && self.in_window.is_none(), false);
            let mut retiring = None;
            let mut termed = false;
            let status = loop {
                std::thread::sleep(Duration::from_millis(100));
                if self.quitting.load(Ordering::SeqCst) {
                    if self.in_window.is_none() { return; }
                    waiting_ready = None;
                }
                if self.line.lock().unwrap().failed { end(&self.child); }
                if requests.is_some() && retiring.is_none() && self.line.lock().unwrap().retire_if_idle(Instant::now()) {
                    retiring = Some(Instant::now());
                }
                // Its socket closed, a retired helper quits by itself (main.ts `connect`'s `gone`):
                // one still there is asked, then ended with the processes it started.
                if let Some(at) = retiring {
                    if !termed && at.elapsed() >= RETIRE_TERM {
                        termed = true;
                        end_retired(&self.child, false);
                    }
                    if at.elapsed() >= RETIRE_KILL { end_retired(&self.child, true); }
                }
                if let Some(helper) = waiting_ready {
                    let mut line = self.line.lock().unwrap();
                    if line.said == start {
                        waiting_ready = None;
                    } else if Instant::now() >= helper.ready_by(spawned_at, line.core_at) && line.stop(start, Awaiting::Ready) {
                        drop(line);
                        waiting_ready = None;
                        stalled = true;
                        if let Some(child) = self.child.lock().unwrap().as_mut().filter(|child| Some(child.id()) == pid) {
                            eprintln!("computer helper: pid {}, start {start} did not say ready in {:.1} s (attempt {} of {MISSES}); stopping it",
                                child.id(), spawned_at.elapsed().as_secs_f32(), missed + 1);
                            let _ = child.kill();
                        }
                    }
                }
                if watching && self.line.lock().unwrap().connected == start {
                    watching = false;
                }
                // A replacement may connect but never acknowledge the existing core.
                // Claim the generation under the same lock as its ready message.
                if replacement_pending && !stalled && retiring.is_none() && spawned_at.elapsed() >= self.stall.still * 2 {
                    let mut line = self.line.lock().unwrap();
                    replacement_pending = line.core.is_none() && line.said != start;
                    if line.core.is_some() && line.stop(start, Awaiting::Ready) {
                        drop(line);
                        (watching, stalled) = (false, true);
                        eprintln!("helper: replacement {start} did not become ready");
                        end(&self.child);
                    }
                }
                // Unread (it has ended, and is reaped below), or not running yet: nothing is decided.
                if let Some(now) = pid.filter(|_| watching).and_then(done).filter(|now| now.faults > 0) {
                    let (since, then) = *progress.get_or_insert((Instant::now(), now));
                    let (cpu, faults) = (now.cpu.saturating_sub(then.cpu), now.faults.saturating_sub(then.faults));
                    if cpu >= self.stall.cpu || faults >= self.stall.faults {
                        progress = Some((Instant::now(), now));
                    } else if since.elapsed() >= self.stall.still && self.line.lock().unwrap().stop(start, Awaiting::Socket) {
                        (watching, stalled) = (false, true);
                        eprintln!(
                            "helper: start {start} has not connected, and in {:.0} s used {} ms of CPU and {faults} faults; stopping it",
                            since.elapsed().as_secs_f32(),
                            cpu.as_millis()
                        );
                        // By the handle of this start's own process, never by a pid read
                        // elsewhere; it is reaped below as one that ended.
                        end(&self.child);
                    }
                }
                let mut held = self.child.lock().unwrap();
                if retiring.is_some() && let Some(child) = held.as_ref() {
                    // A leader can exit on TERM while a descendant ignores it. Observe
                    // exit without reaping, then clear the still-pinned group before wait.
                    let pid = child.id();
                    unsafe {
                        let mut info: libc::siginfo_t = std::mem::zeroed();
                        if libc::waitid(libc::P_PID, pid, &mut info, libc::WEXITED | libc::WNOHANG | libc::WNOWAIT) == 0
                            && info.si_pid() == pid as i32 {
                            libc::kill(-(pid as i32), libc::SIGKILL);
                        } else {
                            drop(held);
                            continue;
                        }
                    }
                }
                match held.as_mut().map(Child::try_wait) {
                    Some(Ok(Some(status))) => {
                        check_shield_status(held.as_ref().unwrap().id(), status);
                        held.take();
                        break Some(status);
                    }
                    // None was started.
                    None => break None,
                    _ => {}
                }
            };
            if self.quitting.load(Ordering::SeqCst) {
                return;
            }
            // Its surfaces went with it: their ids name nothing now, and nothing it said
            // late is read.
            if retiring.is_some() { continue; }
            let said = {
                let mut line = self.line.lock().unwrap();
                line.disconnect();
                line.connection += 1;
                let said = line.said == start;
                if requests.is_none() { line.generations.clear(); }
                said
            };
            if status.is_some_and(|status| status.code() == Some(ADMISSION_REFUSED)) {
                self.line.lock().unwrap().failed = true;
                let _ = self.tx.unbounded_send(Event::AdmissionFailed);
                return;
            }
            // A successful handshake resets the consecutive startup failures.
            let held = status.is_some_and(|status| status.code() == Some(PROFILE_HELD));
            if said {
                missed = 0;
            } else if stalled {
                missed += 1;
            }
            held_in_a_row = if held { held_in_a_row + 1 } else { 0 };
            // After a working local session, transient memory pressure can outlast both
            // startup attempts. Keep the queue and supervisor alive, with a cooldown.
            // Admission, profile ownership and paired-client failures remain terminal.
            let cooldown = recovering && missed >= MISSES;
            if cooldown { missed = 0; }
            if missed >= MISSES || held_in_a_row >= PROFILE_HELD_TRIES {
                self.line.lock().unwrap().failed = true;
                let why = if held { "found its profile held too" } else { "stalled too" };
                eprintln!("helper: start {start} {why}; no other is started, the window says so");
                let _ = self.tx.unbounded_send(Event::Lost);
                return;
            }
            // One that ran a while starts again at once; one that keeps failing, less often.
            if started.elapsed() > Duration::from_secs(30) {
                pause = Duration::from_millis(250);
            }
            if cooldown { pause = self.stall.still * 2; }
            match status {
                Some(status) if status.code() == Some(PROFILE_HELD) => eprintln!("helper: its profile was still held by another process; starting it again in {} ms", pause.as_millis()),
                Some(status) => eprintln!("helper: ended ({status}), starting it again in {} ms", pause.as_millis()),
                None => eprintln!("helper: trying again in {} ms", pause.as_millis()),
            }
            // One that never started took nothing with it.
            if status.is_some() && (said || requests.is_none()) && self.tx.unbounded_send(Event::Lost).is_err() {
                return;
            }
            let until = Instant::now() + pause;
            while Instant::now() < until {
                if self.quitting.load(Ordering::SeqCst) {
                    return;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            pause = (pause * 2).min(Duration::from_secs(8));
        }
    }
}

fn check_shield_status(pid: u32, status: std::process::ExitStatus) {
    if crate::shield::enabled() && status.code() == Some(crate::shield::VIOLATION) {
        crate::shield::fail(&format!("Electron helper PID {pid} exited with reserved shield status {}", crate::shield::VIOLATION));
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        self.cancel_launches();
        self.listener_stop.take();
        if let Some(stream) = self.supervisor.lock().unwrap().take() {
            let _ = stream.shutdown(std::net::Shutdown::Both);
        }
        // The socket closing is the helper's final teardown instruction. Its pages were
        // settled while the native window and core still existed.
        if let Ok(line) = self.line.try_lock() {
            if let Some(stream) = &line.stream { let _ = stream.shutdown(std::net::Shutdown::Write); }
        }
        let deadline = self.quit_deadline.get_mut().unwrap().unwrap_or_else(crate::quit::Deadline::new);
        if let Some(core) = self.owned_core.as_mut() { core.quit_deadline = Some(deadline); }
        if let Some(mut child) = self.child.lock().unwrap().take() {
            // Save acknowledgement happens before Drop. Bound final process cleanup as well.
            let until = deadline.helper_exit();
            loop {
                if let Ok(Some(status)) = child.try_wait() {
                    check_shield_status(child.id(), status);
                    break;
                }
                if Instant::now() >= until { break; }
                std::thread::sleep(Duration::from_millis(25).min(until.saturating_duration_since(Instant::now())));
            }
            if child.kill().is_ok() { let _ = child.wait(); }
        }
        self.quit_reports.log_teardown();
        crate::installation::remove_own_socket(&self.socket);
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn native_composer_retires_each_remote_writer_on_the_same_socket_and_on_disconnect() {
        use crate::{broker::{model::Identity, protocol::Generation}, composer::ComposerComputer, front::Pin};
        use std::io::Read;
        let (helper, mut remote) = Helper::piped();
        helper.enable_composer_for_test();
        let pin = Pin::new(&"K".repeat(43)).unwrap();
        let computer = ComposerComputer::Paired(pin.clone());
        let bind = |start, n, incarnation: &str| helper.composer_connection(&computer, Some(Identity {
            computer: pin.clone(), incarnation: incarnation.into(), generation: Generation::new(start, n).unwrap(),
        })).unwrap();
        let mut writer = bind("1234567890abcdef", 1, "first");
        assert!(Arc::ptr_eq(&writer, &bind("1234567890abcdef", 1, "first")));
        for (start, n, incarnation) in [("1234567890abcdef", 2, "first"), ("1234567890abcdef", 2, "second"), ("abcdef0123456789", 1, "second")] {
            let replacement = bind(start, n, incarnation);
            assert!(!writer.active());
            assert!(writer.test_draft_load().is_err());
            writer = replacement;
        }
        writer.retire();
        assert!(writer.test_draft_load().is_err());
        let last = bind("abcdef0123456789", 1, "second");
        helper.line.lock().unwrap().disconnect();
        assert!(!last.active());
        assert!(last.test_draft_load().is_err());
        remote.set_nonblocking(true).unwrap();
        let mut bytes = String::new();
        if let Err(error) = remote.read_to_string(&mut bytes) {
            assert_eq!(error.kind(), std::io::ErrorKind::WouldBlock);
        }
        assert!(bytes.is_empty(), "a retired writer sent a request");
        helper.quitting.store(true, Ordering::Release);
    }

    #[test]
    fn native_migration_fetches_one_readonly_snapshot_over_the_legacy_socket() {
        use crate::composer::{ComposerComputer, drafts_arbiter::Location};
        use crate::platform::keychain::Road;
        use std::io::{BufRead, BufReader};
        if !crate::composer::host::enabled() {
            let test = std::thread::current().name().unwrap().to_string();
            let output = Command::new(std::env::current_exe().unwrap()).args(["--exact", &test])
                .env("CADREGA_WEB_COMPOSER", "0").env("CADREGA_NATIVE_COMPOSER", "1").output().unwrap();
            assert!(output.status.success() && String::from_utf8_lossy(&output.stdout).contains("1 passed"));
            return;
        }
        let dir = tempfile::tempdir().unwrap();
        let original = br#"{"version":1,"drafts":{"one":{"sealed":"test"}}}"#;
        std::fs::write(dir.path().join("bozze.json"), original).unwrap();
        let (helper, mut peer) = Helper::piped();
        let helper = Arc::new(helper);
        helper.enable_composer_for_test();
        helper.native_drafts.lock().unwrap().location = Some(Location {
            window: None, folder: dir.path().into(), mirror:false, road:Road::Mock,
        });
        let (tx, _rx) = unbounded();
        let line = helper.line.clone();
        let socket = line.lock().unwrap().stream.as_ref().unwrap().try_clone().unwrap();
        let reader = std::thread::spawn(move || read(socket, 0, 0, line, tx));
        let binding = helper.native_composer_connection(&ComposerComputer::Local, None).unwrap();
        peer.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        std::thread::scope(|scope| {
            let load = scope.spawn(|| binding.drafts.load("one").unwrap());
            let mut line = String::new();
            BufReader::new(&peer).read_line(&mut line).unwrap();
            let frame: Value = serde_json::from_str(&line).unwrap();
            assert_eq!(frame["command"],json!({"op":"load"}));
            writeln!(peer, "{}", json!({"type":"composer.drafts.answer","requestId":frame["requestId"],"pin":"local",
                "answer":{"state":"open","drafts":{"one":{"text":"imported"}},"clears":{},"attempts":{},"n":1}
            })).unwrap();
            assert_eq!(load.join().unwrap()["drafts"]["one"]["text"],"imported");
        });
        assert!(helper.line.lock().unwrap().composer.is_none());
        assert_eq!(std::fs::read(dir.path().join("bozze.json")).unwrap(),original);
        drop(peer);
        reader.join().unwrap();
        assert_eq!(binding.drafts.load("one").unwrap()["drafts"]["one"]["text"],"imported");
    }

    #[test]
    fn sleeping_helper_flushes_the_last_edit_and_reports_failed_persistence() {
        use crate::composer::{ComposerComputer, ComposerPlace, ComposerTarget};
        let dir = tempfile::tempdir().unwrap();
        let (helper, _wake) = Helper::sleeping_composer_for_test(dir.path().into());
        let helper = Arc::new(helper);
        let target = ComposerTarget {computer: ComposerComputer::Local, place: ComposerPlace::Chat("one".into())};
        let binding = helper.native_composer_connection(&target.computer, None).unwrap();
        assert_eq!(binding.drafts.load("one").unwrap()["state"], "open");
        // A typed edit can exist in the view before the store has loaded. Once
        // the UI submits its save, an earlier discard consent cannot cover it.
        let buffered = helper.pending_edit(target.clone());
        buffered.report(false);
        assert!(!helper.flush_edits());
        let shown = helper.edit_revisions();
        let done = helper.pending_edit(target.clone());
        helper.discard_revisions(&shown);
        assert!(!helper.edit_revisions().is_empty());
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(20));
                done.report(binding.drafts.save("one", serde_json::json!({"text":"last edit"}), 0, 1).unwrap() == serde_json::json!({}));
            });
            assert!(helper.flush_edits());
        });
        let file = dir.path().join("bozze-native-v1.enc");
        let mut bytes = std::fs::read(&file).unwrap();
        let key = crate::platform::keychain::Road::Mock.key().unwrap();
        let saved: Value = serde_json::from_slice(key.open(b"bozze-native-v1.enc/local", &mut bytes).unwrap()).unwrap();
        assert_eq!(saved["drafts"]["one"]["text"], "last edit");
        std::fs::remove_file(&file).unwrap();
        std::fs::create_dir(&file).unwrap();
        let failed = helper.pending_edit(target);
        let answer = binding.drafts.save("one", serde_json::json!({"text":"second"}), 0, 2).unwrap();
        failed.report(answer["failed"] != true);
        assert!(!helper.flush_edits());
        assert!(!helper.was_started());
    }

    /// P1a: a message that names a page another Computer's helper serves goes to that helper
    /// alone; the window's own state to every helper; the rest to this window's.
    #[test]
    fn what_names_another_computers_page_goes_to_its_helper_and_the_windows_state_to_every_helper() {
        use std::io::{BufRead, BufReader};
        let (ours, our_end) = Helper::piped();
        let (theirs, their_end) = Helper::piped();
        let theirs = Arc::new(theirs);
        ours.hold_page("composer@KKKKKKKKKKKK", theirs.clone());
        assert!(ours.other_for("composer@KKKKKKKKKKKK").is_some() && ours.other_for("composer").is_none());
        let open = |id: &str| ToHelper::Open { id: id.into(), query: crate::protocol::SurfaceQuery::Composer, width: 1., height: 1. };
        ours.send(&open("composer@KKKKKKKKKKKK"));
        ours.send(&open("composer"));
        ours.send(&ToHelper::Sight { shown: true });
        ours.release_page("composer@KKKKKKKKKKKK");
        ours.send(&open("composer@KKKKKKKKKKKK"));
        drop(ours);
        drop(theirs);
        let read = |end: UnixStream| -> Vec<String> {
            BufReader::new(end).lines().map_while(Result::ok).filter_map(|l| serde_json::from_str::<serde_json::Value>(&l).ok()).filter(|v| v["type"] != "quit").map(|v| format!("{} {}", v["type"].as_str().unwrap_or(""), v["id"].as_str().unwrap_or(""))).collect()
        };
        assert_eq!(read(their_end), ["surface.open composer@KKKKKKKKKKKK#1", "shell.sight "]);
        assert_eq!(read(our_end), ["surface.open composer#1", "shell.sight ", "surface.open composer@KKKKKKKKKKKK#2"]);
    }
    use super::*;
    use serde_json::json;

    #[test]
    fn ordinary_allow_on_the_socket_waits_for_the_commit_receipt() {
        let (helper, mut peer) = Helper::piped();
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        let mut words = BufReader::new(peer.try_clone().unwrap()).lines();
        let socket = helper.line.lock().unwrap().stream.as_ref().unwrap().try_clone().unwrap();
        let line = helper.line.clone();
        let (tx, mut events) = unbounded();
        let reader = std::thread::spawn(move || read(socket, 0, 0, line, tx));
        let (id, mut result) = helper.preflight(crate::quit::Mode::Ordinary);
        let mut next = || serde_json::from_str::<Value>(&words.next().unwrap().unwrap()).unwrap();
        assert_eq!(next()["attemptId"], id);
        // Even with no registered document, the connected helper can have a
        // permission dialog, chooser or write of its own to report first.
        let path = "/fixture/export.txt";
        let pending = json!({"owner":"export", "generation":"chooser", "revision":1, "path":path, "status":"dirty"});
        writeln!(peer, "{}", json!({"type":"quit.state", "attemptId":id, "state":"pending", "entries":[pending]})).unwrap();
        writeln!(peer, "{}", json!({"type":"ready","url":"fixture","token":"fixture"})).unwrap();
        assert!(futures::executor::block_on(futures::StreamExt::next(&mut events)).is_some());
        assert_eq!(crate::quit::descriptions(&helper.quit_reports.decision_snapshot()), path);
        assert!(result.try_recv().unwrap().is_none());
        assert!(!helper.quit_reports.may_allow());
        writeln!(peer, "{}", json!({"type":"quit.state", "attemptId":id, "state":"allow", "entries":[]})).unwrap();
        assert_eq!(next(), json!({"type":"quit.commit","attemptId":id}));
        assert!(result.try_recv().unwrap().is_none());
        assert!(!helper.quit_reports.may_allow());
        writeln!(peer, "{}", json!({"type":"quit.committed","attemptId":id,"accepted":true,"entries":[]})).unwrap();
        assert_eq!(futures::executor::block_on(result).unwrap(), crate::quit::Outcome::Allow);
        assert!(helper.quit_reports.may_allow());
        peer.shutdown(std::net::Shutdown::Write).unwrap();
        reader.join().unwrap();
    }

    #[test]
    fn replacing_the_socket_invalidates_proposed_and_acknowledged_quits_before_new_inventory() {
        use crate::quit::{Mode, Outcome};
        for acknowledged in [false, true] {
            let (helper, mut old) = Helper::piped();
            old.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut outbound = BufReader::new(old.try_clone().unwrap()).lines();
            let old_socket = helper.line.lock().unwrap().stream.as_ref().unwrap().try_clone().unwrap();
            let line = helper.line.clone();
            let (events, mut received) = unbounded();
            let sender = events.clone();
            let reader = std::thread::spawn(move || read(old_socket, 0, 0, line, sender));
            let (id, done) = helper.preflight(Mode::Ordinary);
            assert_eq!(serde_json::from_str::<Value>(&outbound.next().unwrap().unwrap()).unwrap()["attemptId"], id);
            writeln!(old, "{}", json!({"type":"quit.state","attemptId":id,"state":"allow","entries":[]})).unwrap();
            assert_eq!(serde_json::from_str::<Value>(&outbound.next().unwrap().unwrap()).unwrap(),
                json!({"type":"quit.commit","attemptId":id}));
            if acknowledged {
                writeln!(old, "{}", json!({"type":"quit.committed","attemptId":id,"accepted":true,"entries":[]})).unwrap();
                assert_eq!(futures::executor::block_on(done).unwrap(), Outcome::Allow);
            }
            let (socket, fresh) = UnixStream::pair().unwrap();
            assert_eq!(accept(socket, &helper.line, &events), Some(1));
            assert!(!helper.quit_reports.can_reply(id, Mode::Ordinary, helper.quit_deadline().unwrap()));
            writeln!(old, "{}", json!({"type":"quit.committed","attemptId":id,"accepted":true,"entries":[]})).unwrap();
            old.shutdown(std::net::Shutdown::Write).unwrap();
            reader.join().unwrap();
            assert!(!helper.quit_reports.may_allow());
            drop(fresh);
            drop(events);
            while futures::executor::block_on(futures::StreamExt::next(&mut received)).is_some() {}
        }
    }

    #[test]
    fn replacement_inherits_the_open_question_even_after_the_editing_deadline() {
        use crate::quit::{Deadline, Mode};
        for first_sheet in [true,false] {
            let (helper, original) = Helper::piped();
            let id = 12;
            let deadline = Deadline {end:Instant::now()};
            {
                let mut line = helper.line.lock().unwrap();
                line.last_quit = id;
                line.write_quit(id,Mode::ForceSeal,deadline,None);
            }
            original.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut old = BufReader::new(&original).lines();
            assert_eq!(serde_json::from_str::<Value>(&old.next().unwrap().unwrap()).unwrap()["type"], "quit");
            let notice = json!({"type":"quit.question","attemptId":id});
            if first_sheet {
                helper.await_question(id);
                assert_eq!(serde_json::from_str::<Value>(&old.next().unwrap().unwrap()).unwrap(), notice);
            }
            let (events, mut ended) = unbounded();
            let (socket, replacement) = UnixStream::pair().unwrap();
            replacement.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            accept(socket, &helper.line, &events).unwrap();
            let mut inbound = BufReader::new(&replacement).lines();
            assert_eq!(serde_json::from_str::<Value>(&inbound.next().unwrap().unwrap()).unwrap(), notice);
            helper.keep_open(id);
            let release:Value = serde_json::from_str(&inbound.next().unwrap().unwrap()).unwrap();
            assert_eq!(release["attemptId"], id);
            assert_eq!(release["release"], true);
            assert!(helper.line.lock().unwrap().question.is_none());
            drop(replacement);
            drop(events);
            while futures::executor::block_on(futures::StreamExt::next(&mut ended)).is_some() {}
        }
    }

    #[test]
    fn a_failed_write_voids_the_receipt_before_the_reader_observes_eof() {
        let (helper, peer) = Helper::piped();
        let mode = crate::quit::Mode::FlushOnly;
        let (id, done) = helper.preflight(mode);
        let deadline = helper.quit_deadline().unwrap();
        let _:Value = serde_json::from_str(&BufReader::new(&peer).lines().next().unwrap().unwrap()).unwrap();
        let mut line = helper.line.lock().unwrap();
        line.quit_reply.as_ref().unwrap().receive_roster(0,crate::quit::State::Allow,vec![],true,vec![]);
        assert_eq!(futures::executor::block_on(done).unwrap(),crate::quit::Outcome::Allow);
        assert!(helper.quit_reports.can_reply(id,mode,deadline));
        line.stream.as_ref().unwrap().shutdown(std::net::Shutdown::Write).unwrap();
        assert!(!line.write(b"test\n"));
        assert!(!line.current_socket(0));
        assert!(!helper.quit_reports.can_reply(id,mode,deadline));
    }

    #[test]
    fn windowless_flush_gives_a_replacement_time_to_save_before_teardown() {
        use std::future::Future;
        use std::task::Context;
        let (helper, old) = Helper::piped();
        let mut flushing = Box::pin(helper.flush_before_exit());
        let mut cx = Context::from_waker(futures::task::noop_waker_ref());
        assert!(flushing.as_mut().poll(&mut cx).is_pending());
        let first:Value = serde_json::from_str(&BufReader::new(&old).lines().next().unwrap().unwrap()).unwrap();
        let id = first["attemptId"].as_u64().unwrap();
        {
            let mut line = helper.line.lock().unwrap();
            line.quit_reply.as_ref().unwrap().receive_roster(0,crate::quit::State::Allow,vec![],true,vec![]);
            line.disconnect();
        }
        let (socket, mut replacement) = UnixStream::pair().unwrap();
        let (events, mut ended) = unbounded();
        accept(socket,&helper.line,&events).unwrap();
        let page = json!({"owner":"page","generation":"new","revision":1,"pageLabel":"Scheda File #8",
            "path":"Scheda File senza conferma","status":"unconfirmed"});
        let mut draft = page.clone();
        draft["owner"] = json!("document");
        draft["path"] = json!("/fixture/last-flush.txt");
        draft["status"] = json!("dirty");
        helper.quit_reports.inventory_with_pages(1,vec![serde_json::from_value(draft).unwrap()],
            None,vec![serde_json::from_value(page.clone()).unwrap()]);
        let worker = std::thread::spawn(move || {
            replacement.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
            let mut reader = BufReader::new(replacement.try_clone().unwrap()).lines();
            let next = loop {
                let request:Value = serde_json::from_str(&reader.next().unwrap().unwrap()).unwrap();
                let ticket = request["attemptId"].as_u64().unwrap();
                if ticket != id { break ticket; }
            };
            writeln!(replacement, "{}", json!({"type":"quit.state","attemptId":next,"state":"allow",
                "confirmed":true,"pages":[page],"entries":[]})).unwrap();
            replacement // keep the certifying socket alive until the final check
        });
        futures::executor::block_on(flushing);
        let replacement = worker.join().unwrap();
        assert!(helper.quit_reports.decision_snapshot().is_empty());
        drop(replacement);
        drop(events);
        while futures::executor::block_on(futures::StreamExt::next(&mut ended)).is_some() {}
    }

    #[test]
    fn a_restarted_helper_receives_the_inflight_quit_and_its_reply_finishes_the_waiter() {
        use crate::quit::{Mode, Outcome};
        for mode in [Mode::Ordinary, Mode::ForceSeal, Mode::FlushOnly] {
            let (helper, mut old) = Helper::piped();
            let (events, mut ended) = unbounded();
            let socket = helper.line.lock().unwrap().stream.as_ref().unwrap().try_clone().unwrap();
            let line = helper.line.clone();
            let sender = events.clone();
            let reader = std::thread::spawn(move || read(socket, 0, 0, line, sender));
            let (id,done) = helper.preflight(mode);
            let next = |peer:&UnixStream| -> Value {
                peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                serde_json::from_str(&BufReader::new(peer).lines().next().unwrap().unwrap()).unwrap()
            };
            let initial = next(&old);
            writeln!(old, "{}", json!({"type":"quit.state","state":"pending","attemptId":id,"entries":[]})).unwrap();
            old.shutdown(std::net::Shutdown::Write).unwrap();
            reader.join().unwrap(); // EOF comes before accept, as with a crashed helper.
            let (socket, mut replacement) = UnixStream::pair().unwrap();
            assert_eq!(accept(socket, &helper.line, &events), Some(1));
            let replay = next(&replacement);
            assert_eq!(replay["attemptId"],id);
            assert_eq!(replay["mode"],initial["mode"]);
            assert!(replay["durationMs"].as_u64().unwrap() <= initial["durationMs"].as_u64().unwrap());
            writeln!(replacement, "{}", json!({"type":"quit.state","state":"allow","attemptId":id,
                "confirmed":true,"entries":[]})).unwrap();
            if mode == Mode::Ordinary {
                assert_eq!(next(&replacement),json!({"type":"quit.commit","attemptId":id}));
                writeln!(replacement,"{}",json!({"type":"quit.committed","accepted":true,"attemptId":id,"entries":[]})).unwrap();
            }
            assert_eq!(futures::executor::block_on(done).unwrap(),Outcome::Allow);
            if mode == Mode::ForceSeal { helper.quit_reports.finish_collection(id,&[]).unwrap(); }
            assert!(helper.quit_reports.can_reply(id,mode,helper.quit_deadline().unwrap()));
            drop(replacement);
            drop(events);
            while futures::executor::block_on(futures::StreamExt::next(&mut ended)).is_some() {}
        }
    }

    #[test]
    fn retiring_a_computer_reaps_its_unconnected_start_and_leaves_a_connected_one_to_close_normally() {
        for connected in [false, true] {
            let (helper, _) = Helper::none();
            let (tx, mut events) = unbounded();
            // An earlier process of this Computer did connect.
            helper.line.lock().unwrap().begin();
            let (old, old_peer) = UnixStream::pair().unwrap();
            assert!(accept(old, &helper.line, &tx).is_some());
            drop(old_peer);
            helper.line.lock().unwrap().begin();
            let sleeper = Command::new("/bin/sleep").arg("15").spawn().unwrap();
            let pid = sleeper.id();
            *helper.child.lock().unwrap() = Some(sleeper);
            let (socket, peer) = UnixStream::pair().unwrap();
            if connected {
                assert!(accept(socket, &helper.line, &tx).is_some());
            }
            std::thread::scope(|scope| {
                let writer = helper.line.lock().unwrap();
                let (done, closed) = std::sync::mpsc::channel();
                let owner = &helper;
                let retirement = scope.spawn(move || { owner.retire_computer(); done.send(()).unwrap(); });
                let returned = closed.recv_timeout(Duration::from_secs(1));
                drop(writer);
                retirement.join().unwrap();
                assert!(returned.is_ok(), "retirement waited for the socket writer");
            });
            assert!(helper.quitting.load(Ordering::SeqCst));
            if connected {
                let mut sleeper = helper.child.lock().unwrap().take().unwrap();
                assert_eq!(sleeper.try_wait().unwrap(), None);
                sleeper.kill().unwrap();
                sleeper.wait().unwrap();
            } else {
                assert!(helper.child.lock().unwrap().is_none());
                let (late, _peer) = UnixStream::pair().unwrap();
                assert!(accept(late, &helper.line, &tx).is_none());
                // Our child's status has already been collected.
                assert_eq!(unsafe { libc::waitpid(pid as i32, std::ptr::null_mut(), libc::WNOHANG) }, -1);
                assert_eq!(std::io::Error::last_os_error().raw_os_error(), Some(libc::ECHILD));
            }
            drop(peer);
            drop(tx);
            while futures::executor::block_on(futures::StreamExt::next(&mut events)).is_some() {}
        }
    }

    #[test]
    fn dropping_helper_and_nonresident_core_cannot_restart_an_expired_quit_budget() {
        let sleeper = Command::new("/bin/sleep").arg("12").stdin(Stdio::piped()).spawn().unwrap();
        let child = Arc::new(Mutex::new(Some(sleeper)));
        let (mut helper, _) = Helper::none();
        helper.owned_core = Some(Core::for_quit_check(child.clone()));
        let start = Instant::now();
        *helper.quit_deadline.get_mut().unwrap() = Some(crate::quit::Deadline { end: start });
        drop(helper);
        let elapsed = start.elapsed();
        let status = child.lock().unwrap().as_mut().unwrap().wait().unwrap();
        assert!(!status.success());
        assert!(elapsed < Duration::from_secs(1), "extra wait after deadline: {elapsed:?}");
    }

    #[test]
    fn helper_teardown_logs_a_draft_received_after_final_force_consent() {
        const LATE: &str = "/fixture/force-after-consent.txt";
        const MARK: &str = "CADREGA_TEST_LATE_FORCE_INVENTORY";
        if std::env::var_os(MARK).is_none() {
            let run = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "helper::tests::helper_teardown_logs_a_draft_received_after_final_force_consent", "--nocapture"])
                .env(MARK, "1").output().unwrap();
            assert!(run.status.success());
            assert!(String::from_utf8_lossy(&run.stderr).contains(&format!("abandoned after consent: {LATE} (owner late,")));
            return;
        }
        let (mut helper, _) = Helper::none();
        let first = crate::quit::Entry {closed:false, owner:"first".into(), generation:"page".into(), revision:1,
            path:"/fixture/shown.txt".into(), status:crate::quit::Status::Dirty, digest:None, tab_id:None, page_label:None, connection:1};
        helper.quit_reports.inventory(1,vec![first.clone()],None);
        let consent = helper.quit_reports.sealed_snapshot();
        assert!(helper.quit_reports.commit_sealed(0, &consent));
        let late = crate::quit::Entry {owner:"late".into(), path:LATE.into(), ..first.clone()};
        helper.quit_reports.inventory(1, vec![first,late],None);
        assert!(helper.quit_reports.commit_sealed(0, &consent));
        helper.quit_reports.inventory(1, vec![], None);
        *helper.quit_deadline.get_mut().unwrap() = Some(crate::quit::Deadline {end:Instant::now()});
        drop(helper);
    }

    /// The shell's socket (Sol's sixth reading): a new name in this process's own folder, and a
    /// bind there removes nothing; only the helper this shell started is taken on it, known by the
    /// process at the other end; another process of the same user is refused.
    #[test]
    fn the_shells_socket_is_its_own_and_takes_only_its_own_helper() {
        let (one, two) = (crate::installation::own_socket("shell").unwrap(), crate::installation::own_socket("shell").unwrap());
        assert!(one != two && one.parent() == crate::installation::run_folder().ok() && two.parent() == one.parent());
        // Something already at a name: the bind fails and it stays as it was.
        std::fs::write(&two, "someone's").unwrap();
        assert!(UnixListener::bind(&two).is_err());
        assert_eq!(std::fs::read(&two).unwrap(), b"someone's");
        let _ = std::fs::remove_file(&two);

        let (ours, _theirs) = UnixStream::pair().unwrap();
        assert_eq!(peer_pid(&ours), Some(std::process::id()));
        // The helper held is another process: a connection from this one is not its.
        let child = Arc::new(Mutex::new(Some(Command::new("/bin/sleep").arg("30").spawn().unwrap())));
        assert!(!from_own_child(&ours, &child, Duration::from_millis(100)));

        // On the real listener: a stranger (this process) is refused, the helper itself is taken.
        let listener = UnixListener::bind(&one).unwrap();
        let line = Arc::new(Mutex::new(Line::default()));
        let (tx, _events) = unbounded();
        let (accepted, heard, held) = (line.clone(), tx.clone(), child.clone());
        std::thread::spawn(move || listen(listener, accepted, heard, held));
        let _stranger = UnixStream::connect(&one).unwrap();
        std::thread::sleep(OWN_CHILD_WITHIN + Duration::from_millis(500));
        assert!(line.lock().unwrap().stream.is_none(), "a stranger's connection was taken");
        // The helper this shell holds now connects (a program of the system's, started as the helper is).
        let mut sleeping = child.lock().unwrap().take().unwrap();
        let _ = sleeping.kill();
        let _ = sleeping.wait();
        let helper = Command::new("/usr/bin/nc").arg("-U").arg(&one).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        *child.lock().unwrap() = Some(helper);
        let taken = (0..100).any(|_| {
            std::thread::sleep(Duration::from_millis(30));
            line.lock().unwrap().stream.is_some()
        });
        assert!(taken, "the shell's own helper was refused");
        if let Some(mut helper) = child.lock().unwrap().take() {
            let _ = helper.kill();
            let _ = helper.wait();
        }
        crate::installation::remove_own_socket(&one);
        assert!(std::fs::symlink_metadata(&one).is_err());
    }

    /// Astra's fourth review, `late_report_after_decode_must_not_modify_a_replacement_page`
    /// (review-tests/fourth-inflight.rs), on the real code: the read thread's own loop (`read`,
    /// which checks and strips the generation, then queues), the wire's generations as the window
    /// opens pages (`Surfaces::open` through this helper), the window thread's gate
    /// (`Event::current`), and the call the `occluded` request makes (`Surfaces::say`).
    #[test]
    fn late_report_after_decode_must_not_modify_a_replacement_page() {
        use crate::protocol::{Request, SurfaceQuery};
        use crate::surfaces::{Said, Surfaces};
        use std::io::Write;
        let (helper, _theirs) = Helper::piped();
        let mut surfaces = Surfaces::new();
        surfaces.test_open(&helper, "composer", SurfaceQuery::Composer);
        let first = helper.generation("composer").expect("held");
        // The page's report, read and decoded on the read thread, then waiting in the queue.
        let (mut page, ours) = UnixStream::pair().unwrap();
        writeln!(page, "{}", json!({ "type": "shell.request", "from": format!("composer#{first}"), "request": { "action": "occluded", "occluded": true } })).unwrap();
        drop(page);
        let (tx, mut rx) = unbounded();
        read(ours, 0, 0, helper.line.clone(), tx);
        // The test's stream ended, which marks the line down as a real end would: back up, so that
        // the window can open the page again on the same helper (its generations kept).
        helper.line.lock().unwrap().up = true;
        let queued = rx.try_next().unwrap().expect("queued");
        // Before the window's thread applies it, the page is made again (a crash).
        surfaces.gone("composer");
        surfaces.test_open(&helper, "composer", SurfaceQuery::Composer);
        assert_ne!(helper.generation("composer"), Some(first));
        // A message still on the wire would be refused by the read thread itself.
        let mut still_wire = json!({ "from": format!("composer#{first}") });
        assert!(!helper.line.lock().unwrap().unwire(&mut still_wire));
        // The decoded one is refused where it would be applied: nothing reaches the new page.
        if let Some(Event::Message(FromHelper::Request { from, request: Request::Occluded { occluded } }, _)) = queued.current(&helper) {
            surfaces.say(&from, |said| said.occluded = occluded);
        }
        assert_eq!(surfaces.said("composer"), Said::default(), "decoded old report applied to new layer");
    }

    #[test]
    fn queued_field_answers_belong_to_the_opening_of_each_composer() {
        use crate::protocol::{Request, SurfaceQuery};
        use crate::surfaces::Surfaces;
        use std::io::Write;
        for id in ["composer", "composer@AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"] {
            let (helper, _other_end) = Helper::piped();
            let mut surfaces = Surfaces::new();
            surfaces.test_open(&helper, id, SurfaceQuery::Composer);
            let generation = helper.generation(id).unwrap();
            let (mut page, ours) = UnixStream::pair().unwrap();
            for focused in [true, false, true, false] {
                writeln!(page, "{}", json!({"type":"shell.request","from":format!("{id}#{generation}"),
                    "request":{"action":"composer.chosen","chat":"same","seq":8,"focused":focused}})).unwrap();
            }
            drop(page);
            let (tx, mut rx) = unbounded();
            read(ours, 0, 0, helper.line.clone(), tx);
            for expected in [true, false] {
                let event = rx.try_next().unwrap().unwrap().current(&helper);
                assert!(matches!(event, Some(Event::Message(FromHelper::Request {
                    request: Request::FieldChosen { seq: 8, focused: Some(actual), .. }, ..
                }, _)) if actual == expected));
            }
            helper.line.lock().unwrap().up = true;
            surfaces.gone(id);
            surfaces.test_open(&helper, id, SurfaceQuery::Composer);
            assert_ne!(helper.generation(id), Some(generation));
            for _ in 0..2 {
                assert!(rx.try_next().unwrap().unwrap().current(&helper).is_none());
            }
        }
    }

    #[test]
    fn typing_into_an_interrupted_browser_picture_is_reported_for_its_own_surface() {
        let (notices, mut heard) = unbounded();
        let mut line = Line { notices: Some(notices), ..Default::default() };
        let id = format!("tab@{}/owner/browser/04000000-0000-4000-8000-000000000001", "K".repeat(43));
        assert!(line.wire(&mut json!({"type":"surface.open", "id":id})));
        assert!(!line.wire(&mut json!({"type":"surface.edit", "id":id, "action":"paste"})));
        assert!(matches!(heard.try_recv(), Ok(Event::Message(FromHelper::Dropped { id: lost, .. }, Wired(pages)))
            if lost == id && pages == [(id.clone(), 1)]));
        assert!(!line.wire(&mut json!({"type":"surface.input", "id":id, "event":{"type":"mouseMove"}})));
        assert!(heard.try_recv().is_err());
    }

    #[test]
    fn a_page_still_held_has_its_queued_words_applied_and_the_pill_names_none() {
        use crate::protocol::SurfaceQuery;
        use crate::surfaces::Surfaces;
        use std::io::Write;
        let (helper, _theirs) = Helper::piped();
        let mut surfaces = Surfaces::new();
        surfaces.test_open(&helper, "composer", SurfaceQuery::Composer);
        let g = helper.generation("composer").unwrap();
        let (mut page, ours) = UnixStream::pair().unwrap();
        writeln!(page, "{}", json!({ "type": "shell.request", "from": format!("composer#{g}"), "request": { "action": "occluded", "occluded": true } })).unwrap();
        writeln!(page, "{}", json!({ "type": "shell.request", "from": "pill", "request": { "action": "settings.close" } })).unwrap();
        drop(page);
        let (tx, mut rx) = unbounded();
        read(ours, 0, 0, helper.line.clone(), tx);
        let report = rx.try_next().unwrap().expect("report");
        assert!(matches!(&report, Event::Message(_, w) if w.0 == vec![("composer".to_string(), g)]));
        assert!(report.current(&helper).is_some());
        let pill = rx.try_next().unwrap().expect("pill");
        assert!(matches!(&pill, Event::Message(_, w) if w.0.is_empty()));
        assert!(pill.current(&helper).is_some());
    }

    #[test]
    fn lettura_p2_text_dropped_into_a_widget_marks_it_as_the_persons() {
        use std::io::{BufRead, BufReader};
        let (helper, wire) = Helper::piped();
        let mut lines = BufReader::new(wire).lines();
        let id = "island:form";
        let mut send = |message: &ToHelper| { helper.send(message); lines.next().unwrap().unwrap() };
        send(&ToHelper::Open { id:id.into(), query:crate::protocol::SurfaceQuery::Island {
            kind:"visual".into(), conversation:"chat".into(), item:"form".into() }, width:100., height:100. });
        send(&ToHelper::Input { id:id.into(), event:json!({"type":"mouseDown"}) });
        send(&ToHelper::Input { id:id.into(), event:json!({"type":"mouseUp"}) });
        let data = crate::protocol::DragData { items: vec![crate::protocol::DragItem { mime_type: "text/plain".into(),
            data: "un paragrafo scritto dalla persona".into(), title: None, base_url: None }], files: vec![], drag_operations_mask: 1 };
        send(&ToHelper::Drag { id:id.into(), phase:"enter", x:10., y:10., data:Some(data), modifiers:0 });
        send(&ToHelper::Drag { id:id.into(), phase:"drop", x:10., y:10., data:None, modifiers:0 });
        assert!(helper.island_received_text(id), "dropped text is the person's text too");
    }

    #[test]
    fn every_text_route_protects_only_the_widget_generation_that_received_it() {
        use std::io::{BufRead, BufReader};
        let (helper, wire) = Helper::piped();
        let mut lines = BufReader::new(wire).lines();
        let id = "island:form";
        let open = ToHelper::Open { id:id.into(), query:crate::protocol::SurfaceQuery::Island {
            kind:"visual".into(), conversation:"chat".into(), item:"form".into()
        }, width:100., height:100. };
        let mut send = |message: &ToHelper| {
            helper.send(message);
            let sent: Value = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
            sent["id"].as_str().unwrap().to_owned()
        };
        let mut edits = vec![
            ToHelper::Key { id:id.into(), key:"v".into(), code:"KeyV".into(), key_code:86, modifiers:4, commands:vec!["paste:"] },
            ToHelper::Edit { id:id.into(), action:"paste" },
            ToHelper::Compose { id:id.into(), text:"に".into(), start:1, end:1, replace:None, field:None, was:None, seq:1 },
            ToHelper::Commit { id:id.into(), text:"dettatura".into(), replace:None, field:None, was:None, seq:2 },
        ];
        edits.extend(["rawKeyDown", "keyDown", "char", "keyUp"].map(|key| ToHelper::Input {
            id:id.into(), event:json!({"type":key, "keyCode":"Enter"})
        }));
        let mut previous: Option<String> = None;
        for edit in edits {
            let wire = send(&open);
            assert_ne!(previous.as_deref(), Some(wire.as_str()));
            assert!(!helper.island_received_text(id), "a reopened widget starts clean");
            assert_eq!(send(&ToHelper::Input { id:id.into(), event:json!({"type":"mouseDown"}) }), wire);
            assert!(!helper.island_received_text(id));
            assert_eq!(send(&edit), wire);
            assert!(helper.island_received_text(id));
            if let Some(old) = previous { helper.forget_closed(&old); }
            assert!(helper.island_received_text(id), "a stale ACK cannot clear this page's mark");
            assert_eq!(send(&ToHelper::Close { id:id.into() }), wire);
            assert!(helper.island_received_text(id), "the generation can still be kept");
            helper.forget_closed(&wire);
            assert!(!helper.island_received_text(id));
            previous = Some(wire);
        }
    }

    #[test]
    fn every_opening_is_a_new_id_and_a_late_line_names_nothing() {
        let mut line = Line::default();
        let mut open = json!({ "type": "surface.open", "id": "chat:a", "query": { "surface": "chat", "conversation": "a" } });
        assert!(line.wire(&mut open));
        assert_eq!(open["id"], "chat:a#1");
        let mut size = json!({ "type": "surface.size", "id": "chat:a", "width": 1, "height": 1 });
        assert!(line.wire(&mut size));
        assert_eq!(size["id"], "chat:a#1");
        // Opened again: the helper's lines about the first one are late.
        let mut again = json!({ "type": "surface.open", "id": "chat:a" });
        assert!(line.wire(&mut again));
        assert_eq!(again["id"], "chat:a#2");
        let mut late = json!({ "type": "surface.layers", "id": "chat:a#1", "contextId": 7 });
        assert!(!line.unwire(&mut late));
        let mut now = json!({ "type": "surface.layers", "id": "chat:a#2", "contextId": 8 });
        assert!(line.unwire(&mut now));
        assert_eq!(now["id"], "chat:a");
        let mut request = json!({ "type": "shell.request", "from": "chat:a#2", "request": { "action": "settings.close" } });
        assert!(line.unwire(&mut request));
        assert_eq!(request["from"], "chat:a");
        let mut pill = json!({ "type": "shell.request", "from": "pill", "request": { "action": "settings.close" } });
        assert!(line.unwire(&mut pill));
        assert_eq!(pill["from"], "pill");
    }

    #[test]
    fn a_helper_that_went_holds_nothing() {
        let mut line = Line::default();
        let mut open = json!({ "type": "surface.browser", "id": "tab:t", "tabId": "t" });
        assert!(line.wire(&mut open));
        // What the watch does when the helper ends.
        line.generations.clear();
        let mut late = json!({ "type": "surface.ready", "id": "tab:t#1" });
        assert!(!line.unwire(&mut late));
        let mut size = json!({ "type": "surface.size", "id": "tab:t", "width": 1, "height": 1 });
        assert!(!line.wire(&mut size), "a message for a surface the new helper does not hold is not sent");
        let mut reopened = json!({ "type": "surface.browser", "id": "tab:t", "tabId": "t" });
        assert!(line.wire(&mut reopened));
        assert_eq!(reopened["id"], "tab:t#2", "generations only grow: the new helper's are fresh");
        let mut ready = json!({ "type": "ready", "url": "u", "token": "t" });
        assert!(line.unwire(&mut ready));
        let mut window = json!({ "type": "shell.window", "x": 0 });
        assert!(line.wire(&mut window));
    }

    #[test]
    fn startup_queue_bounds_frames_and_bytes_and_preserves_input_order() {
        let (wake, _) = std::sync::mpsc::channel();
        let mut lazy = Lazy::new(wake, None);
        let size = |id, width| json!({"type":"surface.size","id":id,"width":width});
        let context = |epoch| json!({"type":"surface.context","id":"a#1","epoch":epoch});
        for n in 0..1000 {
            assert!(lazy.enqueue(size("a#1", n)));
            assert!(lazy.enqueue(context(n)));
        }
        assert!(lazy.enqueue(size("a#2", 1)));
        assert!(lazy.enqueue(json!({"type":"surface.input","id":"a#1"})));
        assert!(lazy.enqueue(size("a#1", 1001)));
        assert_eq!(lazy.pending.len(), 5);
        assert_eq!(lazy.pending[0].0, size("a#1", 999));
        assert_eq!(lazy.pending[1].0, context(999));
        let before = lazy.pending_bytes;
        assert!(!lazy.enqueue(json!({"type":"surface.input","text":"x".repeat(STARTUP_BYTES)})));
        assert_eq!(before, lazy.pending_bytes);
        while lazy.pending.len() < STARTUP_FRAMES { assert!(lazy.enqueue(json!({"type":"surface.input"}))); }
        assert!(!lazy.enqueue(json!({"type":"surface.input"})));
    }

    #[test]
    fn stalled_startup_flush_invalidates_the_partial_generation_within_one_deadline() {
        let (wake, _) = std::sync::mpsc::channel();
        let (writer, _unread) = UnixStream::pair().unwrap();
        let mut lazy = Lazy::new(wake, None);
        assert!(lazy.enqueue(json!({"type":"surface.context","data":"x".repeat(1 << 20)})));
        let mut line = Line { stream: Some(writer), lazy: Some(lazy), ..Default::default() };
        let start = Instant::now();
        assert!(!line.flush_startup(true));
        assert!(start.elapsed() < Duration::from_secs(1));
        assert!(line.failed && !line.up && line.stream.is_none());
        assert_eq!(line.lazy.unwrap().pending_bytes, 0);
    }

    #[test]
    fn openers_wake_once_and_receipt_releases_idle_retirement() {
        let (helper, _) = Helper::none();
        let (wake, requests) = std::sync::mpsc::channel();
        helper.line.lock().unwrap().lazy = Some(Lazy::new(wake, Some(Duration::ZERO)));
        helper.quitting.store(false, Ordering::Release);
        for _ in 0..2 { helper.send(&ToHelper::Openers); }
        requests.try_recv().unwrap();
        assert!(requests.try_recv().is_err());
        {
            let line = helper.line.lock().unwrap();
            assert!(line.openers_pending && !line.lazy.as_ref().unwrap().independent_work);
            assert_eq!(line.lazy.as_ref().unwrap().pending.len(), 1);
        }
        let (socket, mut peer) = UnixStream::pair().unwrap();
        let (tx, mut events) = unbounded();
        accept(socket, &helper.line, &tx).unwrap();
        writeln!(peer, "{}", json!({"type":"ready","url":"u","token":"t","surfaceOnly":true})).unwrap();
        let mut reader = BufReader::new(peer.try_clone().unwrap());
        let mut sent = String::new();
        reader.read_line(&mut sent).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&sent).unwrap()["type"], "openers");
        assert!(!helper.line.lock().unwrap().retire_if_idle(Instant::now()));
        writeln!(peer, "{}", json!({"type":"openers","openers":[]})).unwrap();
        use futures::StreamExt;
        futures::executor::block_on(async {
            while let Some(event) = events.next().await {
                if matches!(event, Event::Message(FromHelper::Openers { .. }, _)) { break; }
            }
        });
        let mut line = helper.line.lock().unwrap();
        assert!(!line.openers_pending);
        assert!(line.retire_if_idle(Instant::now()));
    }

    #[test]
    fn the_idle_grace_is_a_positive_number_of_milliseconds_or_nothing() {
        for off in [None, Some(""), Some("0"), Some("-5"), Some("soon"), Some("1.5")] {
            assert_eq!(idle_grace(off), None, "{off:?}");
        }
        assert_eq!(idle_grace(Some("250")), Some(Duration::from_millis(250)));
        assert_eq!(idle_grace(Some(" 30000 ")), Some(Duration::from_secs(30)));
    }

    /// A retired helper ended by force takes with it the processes it started (Chromium's renderers,
    /// GPU and utility processes, here a shell and its sleeping grandchild).
    #[test]
    fn a_retired_helper_ended_by_force_takes_the_processes_it_started() {
        use std::os::unix::process::CommandExt;
        let mut child = Command::new("/bin/sh").process_group(0)
            .args(["-c", "sh -c 'sleep 30 & echo $!; wait' & echo $!; wait"])
            .stdout(Stdio::piped()).spawn().unwrap();
        let started: Vec<i32> = BufReader::new(child.stdout.take().unwrap()).lines().take(2)
            .map(|pid| pid.unwrap().parse().unwrap()).collect();
        assert_eq!(started.len(), 2);
        let slot = Mutex::new(Some(child));
        let gone = |pid: libc::pid_t| unsafe { libc::kill(pid, 0) } != 0;
        assert!(!started.iter().any(|pid| gone(*pid)));
        end_retired(&slot, true);
        slot.lock().unwrap().as_mut().unwrap().wait().unwrap();
        assert!((0..200).any(|_| {
            if started.iter().all(|pid| gone(*pid)) { return true; }
            std::thread::sleep(Duration::from_millis(10));
            false
        }), "no process of the helper outlives it");
        end_retired(&Mutex::new(None), true);
    }

    /// A piped helper with a lazy line (grace 50 ms) and its reader, as the watch has it.
    fn lazy_piped() -> (Helper, UnixStream, std::thread::JoinHandle<()>, UnboundedReceiver<Event>) {
        let (helper, peer) = Helper::piped();
        let (wake, _requests) = std::sync::mpsc::channel();
        {
            let mut line = helper.line.lock().unwrap();
            let mut lazy = Lazy::new(wake, Some(Duration::from_millis(50)));
            lazy.wanted = true;
            line.lazy = Some(lazy);
        }
        helper.quitting.store(false, Ordering::Release);
        let socket = helper.line.lock().unwrap().stream.as_ref().unwrap().try_clone().unwrap();
        let line = helper.line.clone();
        let (tx, events) = unbounded();
        let reader = std::thread::spawn(move || read(socket, 0, 0, line, tx));
        peer.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        (helper, peer, reader, events)
    }

    fn settled(helper: &Helper, done: impl Fn(&Line) -> bool) -> bool {
        (0..200).any(|_| {
            if done(&helper.line.lock().unwrap()) { return true; }
            std::thread::sleep(Duration::from_millis(5));
            false
        })
    }

    /// A «quiescent» the helper said before a line reached it can at most start the grace: the
    /// line clears it, the shell's own hold (the page) stops it, and the retirement it may still
    /// lead to is asked AFTER that line in the socket's order, so the helper decides knowing it;
    /// what the shell says meanwhile waits for the answer, and goes once it is no.
    #[test]
    fn a_stale_quiescent_never_retires_a_helper_told_something_since() {
        let (helper, mut peer, reader, _events) = lazy_piped();
        let mut words = BufReader::new(peer.try_clone().unwrap()).lines();
        let mut next = || serde_json::from_str::<Value>(&words.next().unwrap().unwrap()).unwrap();
        writeln!(peer, "{}", json!({"type":"helper.quiescence","quiescent":true})).unwrap();
        assert!(settled(&helper, |line| line.lazy.as_ref().unwrap().quiescent && line.lazy.as_ref().unwrap().speaks == Some(0)));
        helper.send(&ToHelper::Open { id: "page".into(), query: crate::protocol::SurfaceQuery::Overlay, width: 1., height: 1. });
        {
            let line = helper.line.lock().unwrap();
            let lazy = line.lazy.as_ref().unwrap();
            assert!(!lazy.quiescent && lazy.idle_since.is_none(), "a line sent clears the hint at once");
        }
        assert_eq!(next()["type"], "surface.open");
        // Said before the open reached it, read after.
        writeln!(peer, "{}", json!({"type":"helper.quiescence","quiescent":true})).unwrap();
        assert!(settled(&helper, |line| line.lazy.as_ref().unwrap().quiescent));
        let now = Instant::now();
        {
            let mut line = helper.line.lock().unwrap();
            assert!(!line.retire_if_idle(now) && !line.retire_if_idle(now + Duration::from_secs(5)), "the page is the shell's hold");
            assert!(line.lazy.as_ref().unwrap().asked.is_none());
        }
        helper.forget_closed(&format!("page#{}", helper.generation("page").unwrap()));
        {
            let mut line = helper.line.lock().unwrap();
            assert!(!line.retire_if_idle(now));
            assert!(!line.retire_if_idle(now + Duration::from_millis(60)), "asked, not yet retired");
            assert!(line.lazy.as_ref().unwrap().asked.is_some() && line.up);
        }
        let asked = next();
        assert_eq!(asked["type"], "helper.retire", "asked after the open, in the socket's order");
        // Meanwhile the shell opens another page: it waits.
        helper.send(&ToHelper::Open { id: "next".into(), query: crate::protocol::SurfaceQuery::Overlay, width: 1., height: 1. });
        assert!(helper.line.lock().unwrap().lazy.as_ref().unwrap().pending.len() == 1);
        // The helper, which still holds the first page, says no.
        writeln!(peer, "{}", json!({"type":"helper.quiescence","quiescent":false,"seq":asked["seq"],"reason":"shell: 1 surface(s)"})).unwrap();
        let held = next();
        assert_eq!((held["type"].as_str(), held["id"].as_str()), (Some("surface.open"), Some(format!("next#{}", helper.generation("next").unwrap()).as_str())));
        {
            let line = helper.line.lock().unwrap();
            let lazy = line.lazy.as_ref().unwrap();
            assert!(line.up && lazy.asked.is_none() && lazy.pending.is_empty() && !lazy.quiescent);
        }
        // An answer to a question not asked (a late or a foreign number) changes nothing.
        writeln!(peer, "{}", json!({"type":"helper.quiescence","quiescent":true,"seq":99})).unwrap();
        writeln!(peer, "{}", json!({"type":"helper.quiescence","quiescent":false})).unwrap();
        assert!(settled(&helper, |line| line.lazy.as_ref().unwrap().speaks == Some(0) && !line.lazy.as_ref().unwrap().quiescent));
        assert!(helper.is_up());
        peer.shutdown(std::net::Shutdown::Both).unwrap();
        reader.join().unwrap();
    }

    /// Only a line that leaves clears the hint: one for a page the helper does not hold is never
    /// written, so the helper would never say quiet again after it (a retirement stalled for good).
    #[test]
    fn a_line_that_never_leaves_keeps_the_helpers_word() {
        let (helper, peer, reader, _events) = lazy_piped();
        writeln!(&peer, "{}", json!({"type":"helper.quiescence","quiescent":true})).unwrap();
        assert!(settled(&helper, |line| line.lazy.as_ref().unwrap().quiescent));
        helper.send(&ToHelper::Frame { id: "absent".into(), x: 0., y: 0., width: 1., height: 1. });
        helper.send(&ToHelper::Zoom { id: "absent".into(), factor: 2. });
        assert!(helper.line.lock().unwrap().lazy.as_ref().unwrap().quiescent, "nothing left, nothing to answer");
        helper.send(&ToHelper::Sight { shown: false });
        assert!(!helper.line.lock().unwrap().lazy.as_ref().unwrap().quiescent, "a line that left waits for the helper's word after it");
        drop(peer);
        reader.join().unwrap();
    }

    /// Silence cancels retirement and the held page goes to the same helper.
    #[test]
    fn unanswered_retirement_keeps_helper_and_delivers_waiting_lines() {
        for demanded in [false, true] {
            let (helper, peer, reader, _events) = lazy_piped();
            helper.send(&ToHelper::BrowserTheme { theme: json!("dark") });
            writeln!(&peer, "{}", json!({"type":"helper.quiescence","quiescent":true})).unwrap();
            assert!(settled(&helper, |line| line.lazy.as_ref().unwrap().quiescent));
            let now = Instant::now();
            {
                let mut line = helper.line.lock().unwrap();
                assert!(!line.retire_if_idle(now) && !line.retire_if_idle(now + Duration::from_millis(60)));
                assert!(line.lazy.as_ref().unwrap().asked.is_some());
            }
            if demanded {
                helper.send(&ToHelper::Open { id: "page".into(), query: crate::protocol::SurfaceQuery::Overlay, width: 1., height: 1. });
            }
            let mut line = helper.line.lock().unwrap();
            assert!(!line.retire_if_idle(now + Duration::from_millis(60) + RETIRE_ANSWER / 2), "it still has time");
            assert!(!line.retire_if_idle(now + Duration::from_millis(61) + RETIRE_ANSWER));
            assert!(line.up && line.stream.is_some());
            let lazy = line.lazy.as_ref().unwrap();
            assert!(lazy.asked.is_none() && !lazy.quiescent && lazy.pending.is_empty());
            drop(line);
            if demanded {
                let mut lines = BufReader::new(&peer).lines();
                assert!(lines.any(|l| l.unwrap().contains("surface.open")));
            }
            peer.shutdown(std::net::Shutdown::Both).unwrap();
            drop(peer);
            reader.join().unwrap();
        }
    }

    #[test]
    fn a_line_nobody_reads_fails_in_time_and_lets_the_stream_go() {
        use std::io::Read;
        let (ours, mut theirs) = UnixStream::pair().unwrap();
        ours.set_write_timeout(Some(Duration::from_millis(20))).unwrap();
        let mut line = Line { stream: Some(ours), up: true, ..Default::default() };
        assert!(line.write(b"{\"type\":\"quit\"}\n"));
        let mut read = [0; 16];
        theirs.read_exact(&mut read).unwrap();
        assert_eq!(&read, b"{\"type\":\"quit\"}\n");
        // More than the socket holds, to a helper that reads none of it.
        let started = Instant::now();
        assert!(!line.write(&vec![b'x'; 1 << 20]));
        assert!(started.elapsed() < Duration::from_secs(1), "the stream's timeout bounds each write");
        assert!(line.stream.is_none() && !line.up, "what is left of the line cannot be continued");
        assert!(line.write(b"\n"), "no helper connected: nothing to end");
        // One that reads slowly is given the deadline, not more.
        let (mut ours, _theirs) = UnixStream::pair().unwrap();
        ours.set_write_timeout(Some(Duration::from_millis(20))).unwrap();
        let error = write_line(&mut ours, &vec![b'x'; 1 << 20], Duration::ZERO).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
    }

    #[test]
    fn every_message_for_a_surface_carries_the_state_it_was_made_in() {
        let mut line = Line::default();
        let mut open = json!({ "type": "surface.open", "id": "overlay", "query": { "surface": "overlay" } });
        assert!(line.wire(&mut open));
        assert_eq!(open["epoch"], 0);
        line.epochs.insert("overlay".into(), 4);
        let mut key = json!({ "type": "surface.key", "id": "overlay", "key": "Escape" });
        assert!(line.wire(&mut key));
        assert_eq!((key["id"].as_str(), key["epoch"].as_u64()), (Some("overlay#1"), Some(4)));
    }

    /// Sol's review of d7d4495f, on the path that replaced the timed hold: the keyboard's messages
    /// name the chat in front when they were made (column.rs `tell_composer` sets it at the
    /// switch, before any key that follows), and leave on the one stream in the order made.
    #[test]
    fn the_keyboard_names_the_chat_it_typed_for_in_the_order_it_typed() {
        use std::io::{BufRead, BufReader};
        let (ours, theirs) = UnixStream::pair().unwrap();
        let mut line = Line { stream: Some(ours), up: true, ..Default::default() };
        let send = |line: &mut Line, mut value: Value| {
            assert!(line.wire(&mut value));
            let mut bytes = serde_json::to_vec(&value).unwrap();
            bytes.push(b'\n');
            assert!(line.write(&bytes));
        };
        send(&mut line, json!({ "type": "surface.open", "id": "composer", "query": { "surface": "composer" } }));
        line.chats.insert("composer".into(), "A".into());
        // A composition under way in A, committed there as B comes; then B told, then typed for.
        send(&mut line, json!({ "type": "surface.commit", "id": "composer", "text": "old" }));
        line.chats.insert("composer".into(), "B".into());
        send(&mut line, json!({ "type": "surface.context", "id": "composer", "context": { "composer": { "front": "B" } } }));
        send(&mut line, json!({ "type": "surface.compose", "id": "composer", "text": "かな", "start": 2, "end": 2 }));
        send(&mut line, json!({ "type": "surface.commit", "id": "composer", "text": "for B" }));
        send(&mut line, json!({ "type": "surface.edit", "id": "composer", "action": "undo" }));
        // A second switch a moment later: B's text stays B's.
        line.chats.insert("composer".into(), "C".into());
        send(&mut line, json!({ "type": "surface.key", "id": "composer", "key": "Escape" }));
        send(&mut line, json!({ "type": "surface.input", "id": "composer", "event": { "type": "rawKeyDown", "keyCode": 13 } }));
        send(&mut line, json!({ "type": "surface.input", "id": "composer", "event": { "type": "mouseDown", "x": 1, "y": 1 } }));
        send(&mut line, json!({ "type": "surface.size", "id": "composer", "width": 1, "height": 1 }));
        // Another page is not the composer's: its keys go as they are, at once, naming no chat.
        send(&mut line, json!({ "type": "surface.open", "id": "overlay", "query": { "surface": "overlay" } }));
        send(&mut line, json!({ "type": "surface.key", "id": "overlay", "key": "Escape" }));
        line.stream = None;
        let said: Vec<(String, Option<String>)> = BufReader::new(theirs)
            .lines()
            .map(|l| serde_json::from_str::<Value>(&l.unwrap()).unwrap())
            .map(|v| {
                let what = v["type"].as_str().unwrap().to_string();
                let what = match v.pointer("/event/type").and_then(Value::as_str) {
                    Some(event) => format!("{what} {event}"),
                    None => what,
                };
                (what, v.get("chat").and_then(Value::as_str).map(String::from))
            })
            .collect();
        let chat = |c: &str| Some(c.to_string());
        assert_eq!(
            said,
            vec![
                ("surface.open".into(), None),
                ("surface.commit".into(), chat("A")),
                ("surface.context".into(), None),
                ("surface.compose".into(), chat("B")),
                ("surface.commit".into(), chat("B")),
                ("surface.edit".into(), chat("B")),
                ("surface.key".into(), chat("C")),
                ("surface.input rawKeyDown".into(), chat("C")),
                ("surface.input mouseDown".into(), None),
                ("surface.size".into(), None),
                ("surface.open".into(), None),
                ("surface.key".into(), None),
            ]
        );
    }

    #[test]
    fn composer_drop_notice_survives_replacement_before_or_after_decode() {
        let mut line = Line::default();
        let id = "composer:side";
        let mut open = json!({"type":"surface.open", "id":id});
        assert!(line.wire(&mut open));
        let notice = json!({"type":"surface.dropped", "id":open["id"], "gesture":"key"});
        let mut before = notice.clone();
        assert_eq!(line.unwire_named(&mut before), Some(Wired::default()));
        line.wire(&mut json!({"type":"surface.open", "id":id}));
        let mut after = notice.clone();
        assert_eq!(line.unwire_named(&mut after), Some(Wired::default()));
        assert_eq!(before["id"], id);
        assert_eq!(after, before);
        let mut stale = json!({"type":"surface.ready", "id":open["id"]});
        assert!(!line.unwire(&mut stale));
    }

    // Sol's review of 42b70ee8 (review-tests-sol/wire-redo.generated.rs), on the real `Line`.
    #[test]
    fn named_stream_order_and_new_epoch() {
        let mut l = Line::default();
        let mut open = json!({"type":"surface.open","id":"composer"});
        assert!(l.wire(&mut open));
        l.chats.insert("composer".into(), "A".into());
        let mut old = json!({"type":"surface.commit","id":"composer","text":"old"});
        l.wire(&mut old);
        assert_eq!(old["chat"], "A");
        l.chats.insert("composer".into(), "B".into());
        l.epochs.insert("composer".into(), 4);
        let mut new = json!({"type":"surface.input","id":"composer","event":{"type":"rawKeyDown","keyCode":"Enter"}});
        l.wire(&mut new);
        assert_eq!(new["chat"], "B");
        assert_eq!(new["epoch"], 4);
    }

    #[test]
    fn all_keyboard_kinds_are_named_but_pointer_is_not() {
        let mut l = Line::default();
        l.wire(&mut json!({"type":"surface.open","id":"composer"}));
        l.chats.insert("composer".into(), "A".into());
        for kind in ["surface.commit", "surface.compose", "surface.edit", "surface.key"] {
            let mut m = json!({"type":kind,"id":"composer"});
            l.wire(&mut m);
            assert_eq!(m["chat"], "A");
        }
        for kind in ["rawKeyDown", "keyDown", "keyUp", "char"] {
            let mut m = json!({"type":"surface.input","id":"composer","event":{"type":kind}});
            l.wire(&mut m);
            assert_eq!(m["chat"], "A");
        }
        let mut m = json!({"type":"surface.input","id":"composer","event":{"type":"mouseDown"}});
        l.wire(&mut m);
        assert!(m.get("chat").is_none());
    }

    /// No chat set for the composer yet: its key goes unnamed, and the helper drops it
    /// (shell-host.ts: a composer key named for no chat is not delivered).
    #[test]
    fn missing_set_chat_produces_unnamed_composer_message() {
        let mut l = Line::default();
        l.wire(&mut json!({"type":"surface.open","id":"composer"}));
        let mut m = json!({"type":"surface.key","id":"composer"});
        l.wire(&mut m);
        assert!(m.get("chat").is_none());
    }

    #[test]
    fn an_id_that_is_not_a_surfaces_goes_as_it_is() {
        let mut line = Line::default();
        let mut open = serde_json::to_value(ToHelper::OpenWith { id: "finder".into(), path: "/tmp".into() }).unwrap();
        assert!(line.wire(&mut open), "\"Apri con\" names an application, not a surface");
        assert_eq!(open["id"], "finder");
        let mut describe = json!({ "type": "check.describe", "ref": 1, "id": "chat:a", "depth": 2 });
        assert!(!line.wire(&mut describe), "a check names a surface: none is held");
        let mut surface = json!({ "type": "surface.open", "id": "chat:a" });
        assert!(line.wire(&mut surface));
        let mut eval = json!({ "type": "check.eval", "ref": 2, "id": "chat:a", "script": "1" });
        assert!(line.wire(&mut eval));
        assert_eq!(eval["id"], "chat:a#1");
    }

    #[test]
    fn the_bot_page_check_is_typed_scoped_and_numbered_only_by_its_open_helper() {
        let pin = "K".repeat(43);
        let form = format!("bot-create@{pin}/8");
        let panel = format!("tab@{pin}/chat1/bot");
        let helper = Helper::ready_for_test();
        for page in [crate::shell::OVERLAY, &form, &panel] {
            let label = "t4-visita_1";
            let request = ToHelper::CheckBotPage { id: page.into(), label: label.into() };
            let mut value = serde_json::to_value(&request).unwrap();
            assert_eq!(value, json!({"type":"check.t4-bot-page","id":page,"label":label}));
            assert!(bot_check_target(page, label));
            assert!(matches!(helper.route(&request, &value), Route::Unregistered), "outside the shield");
            let mut line = Line::default();
            assert!(!line.wire(&mut value));
            line.wire(&mut json!({"type":"surface.open","id":page}));
            assert!(line.wire(&mut value));
            assert_eq!(value["id"], format!("{page}#1"));
        }
        for page in ["composer", "overlay#1", "bot-create@here/3", &format!("bot-create@{pin}/0"),
            &format!("bot-create@{pin}/07"), &format!("bot-create@{pin}/9007199254740992"),
            &format!("{form}#1"), &format!("{panel}#2"), &format!("tab@{pin}/chat1/media")] {
            assert!(!bot_check_target(page, "ok"), "{page}");
        }
        for label in ["", "two words", "a/b", &"x".repeat(81)] {
            assert!(!bot_check_target(crate::shell::OVERLAY, label));
        }
    }

    #[test]
    fn the_work_page_check_is_scoped_and_uses_the_generation_held_by_its_helper() {
        let pin = "K".repeat(43);
        let composer = format!("composer@{pin}");
        let activity = format!("activity@{pin}/same");
        let helper = Helper::ready_for_test();
        for page in ["composer", "composer:side", &composer, "activity", &activity, "chat:same"] {
            let label = "t4-lavoro_1";
            let request = ToHelper::CheckWorkPage { id: page.into(), label: label.into() };
            let value = serde_json::to_value(&request).unwrap();
            assert_eq!(value, json!({"type":"check.t4-work-page","id":page,"label":label}));
            assert!(work_check_target(page, label));
            assert!(matches!(helper.route(&request, &value), Route::Unregistered), "outside the shield");
            let mut line = Line::default();
            assert!(!line.wire(&mut value.clone()));
            for wire in 1..=2 {
                assert!(line.wire(&mut json!({"type":"surface.open","id":page})));
                let mut numbered = value.clone();
                assert!(line.wire(&mut numbered));
                assert_eq!(numbered["id"], format!("{page}#{wire}"));
            }
        }
        for page in ["overlay", "chat", "chat:", "chat:two/rows", "composer:side#3", "composer@here",
            &format!("{composer}#1"), &format!("{activity}#2"), &format!("activity@{pin}/"),
            &format!("chat@{pin}/same"), &format!("tab@{pin}/same/bot"), &format!("tab@{pin}/same/media"),
            &format!("tab@{pin}/same/browser"), &format!("tab@{pin}/same/agents"), &format!("bot-create@{pin}/3")] {
            assert!(!work_check_target(page, "ok"), "{page}");
        }
        for label in ["", "two words", "a/b", &"x".repeat(81)] {
            assert!(!work_check_target("composer", label));
        }
    }

    // From the fourth review of widget-vivi (GPT-6 Astra, 2026-11-17, review-tests/
    // owner-fourth.review.rs), as written there: the window's owner of pages (islands.rs `Pages`)
    // and this module's `Line::wire`/`unwire`, which the review extracted into its harness, with
    // the helper's windows, the layers and shell.rs' `surface.closed` arm modelled. Ported here,
    // next to `Line`; only the imports are this module's.
    mod owner_fourth {
        use super::*;
        use crate::timeline::islands::{Candidate, Islands, Ledger, Pages, Slot};
        use crate::timeline::layout::Rect;
        use std::collections::HashSet;
        #[derive(Default)]
        struct Deferred {
            wire: Line,
            layers: HashMap<String, String>,
            windows: HashSet<String>,
            closing: HashSet<String>,
            acks: Vec<String>,
            peak: usize,
        }
        impl Ledger for Deferred {
            fn has(&self, id: &str) -> bool {
                self.layers.contains_key(id)
            }
            fn open(&mut self, slot: &Slot) -> bool {
                let mut message = json!({"type":"surface.open","id":slot.id});
                assert!(self.wire.wire(&mut message));
                let id = message["id"].as_str().unwrap().to_string();
                self.layers.insert(slot.id.clone(), id.clone());
                self.windows.insert(id);
                self.peak = self.peak.max(self.windows.len());
                assert!(self.windows.len() <= 8);
                true
            }
            fn close(&mut self, id: &str) {
                let wire = self.layers.remove(id).unwrap();
                self.closing.insert(wire.clone());
                self.windows.remove(&wire);
                self.acks.push(wire);
            }
            fn closing(&self) -> usize {
                self.closing.len()
            }
        }
        impl Deferred {
            fn ack(&mut self, wire: &str) -> bool {
                let mut message = json!({"type":"surface.closed","surface":wire});
                assert!(self.wire.unwire(&mut message));
                // Exact shell.rs Closed arm: remove by full wire generation, not normalized logical id.
                self.closing.remove(message["surface"].as_str().unwrap())
            }
            fn restart(&mut self) {
                self.layers.clear();
                self.windows.clear();
                self.closing.clear();
                self.wire.generations.clear();
            }
        }
        fn blocks(prefix: &str, n: usize) -> Vec<Candidate> {
            (0..n)
                .map(|i| {
                    let r = Rect { x: 0., y: i as f32 * 28., w: 100., h: 24. };
                    Candidate { item: format!("{prefix}{i}"), conversation: "fixture".into(), frame: r, clip: r, still: false }
                })
                .collect()
        }
        fn frame(p: &mut Pages, l: &mut Deferred, t: &mut Islands, bs: &[Candidate], now: f64) {
            t.frame(bs, true, now);
            p.test_frame(&mut [t], now, l);
        }
        #[test]
        fn control_delayed_and_duplicate_ack_free_exactly_the_confirmed_places() {
            let (mut p, mut l, mut t) = (Pages::default(), Deferred::default(), Islands::default());
            frame(&mut p, &mut l, &mut t, &blocks("old", 8), 0.);
            frame(&mut p, &mut l, &mut t, &blocks("new", 8), 200.);
            assert_eq!(l.closing.len(), 8);
            assert!(t.slots.is_empty());
            assert!(l.windows.is_empty());
            for at in [1000., 60_000.] {
                frame(&mut p, &mut l, &mut t, &blocks("new", 8), at);
                assert!(t.slots.is_empty());
                assert!(!t.waiting());
            }
            let ack = l.acks[0].clone();
            assert!(l.ack(&ack));
            assert!(!l.ack(&ack));
            frame(&mut p, &mut l, &mut t, &blocks("new", 8), 60_001.);
            assert_eq!(t.slots.len(), 1);
            assert_eq!(l.closing.len(), 7);
            for ack in l.acks.clone() {
                l.ack(&ack);
            }
            frame(&mut p, &mut l, &mut t, &blocks("new", 8), 60_002.);
            assert_eq!(t.slots.len(), 8);
            assert_eq!(l.peak, 8);
        }
        #[test]
        fn control_old_generation_ack_survives_unwire_and_never_frees_new_generation() {
            let (mut p, mut l, mut t) = (Pages::default(), Deferred::default(), Islands::default());
            frame(&mut p, &mut l, &mut t, &blocks("same", 1), 0.);
            p.test_frame(&mut [], 1., &mut l);
            let old = l.acks[0].clone();
            frame(&mut p, &mut l, &mut t, &blocks("same", 1), 2.);
            let new = l.layers["island:same0"].clone();
            assert_ne!(old, new);
            p.test_frame(&mut [], 3., &mut l);
            assert_eq!(l.closing.len(), 2);
            // Ordinary late gone messages ARE discarded by generation; acknowledgements are not.
            assert!(!l.wire.unwire(&mut json!({"type":"surface.gone","id":old,"reason":"crashed"})));
            assert!(l.ack(&old));
            assert!(!l.ack(&old));
            assert!(l.closing.contains(&new));
            assert!(l.ack(&new));
        }
        #[test]
        fn control_helper_restart_clears_closing_and_repopulates_under_new_generations() {
            let (mut p, mut l, mut t) = (Pages::default(), Deferred::default(), Islands::default());
            frame(&mut p, &mut l, &mut t, &blocks("old", 8), 0.);
            frame(&mut p, &mut l, &mut t, &blocks("new", 8), 200.);
            let old = l.acks.clone();
            l.restart();
            frame(&mut p, &mut l, &mut t, &blocks("new", 8), 201.);
            assert_eq!(t.slots.len(), 8);
            assert!(l.closing.is_empty());
            for ack in old {
                assert!(!l.ack(&ack));
            }
            assert_eq!(l.windows.len(), 8);
        }
        #[test]
        fn observation_lost_ack_keeps_capacity_reserved_until_restart() {
            let (mut p, mut l, mut t) = (Pages::default(), Deferred::default(), Islands::default());
            frame(&mut p, &mut l, &mut t, &blocks("old", 8), 0.);
            frame(&mut p, &mut l, &mut t, &blocks("new", 8), 200.);
            l.acks.clear(); // Fault injection: no delivery despite helper still alive.
            frame(&mut p, &mut l, &mut t, &blocks("new", 8), 86_400_000.);
            assert_eq!(l.closing.len(), 8);
            assert!(t.slots.is_empty());
            assert!(l.windows.is_empty());
            assert!(!t.waiting());
        }
    }

    /// The sign that a start will not say `ready` (`Watch`, `Stall`), on the real watch, listener
    /// and read threads, with processes that stand in for Electron: this test binary started
    /// again, running only `fake_helper`.
    mod watch {
        use super::*;
        use std::io::{BufRead, BufReader, Read, Write};

        /// What the watch's helper is started with besides the test's name: a filter of the test
        /// binary's that names no test (`--exact`), which `fake_helper` takes as its cue. Without
        /// it (`cargo test`), `fake_helper` does nothing.
        const CUE: &str = "cadrega-fake-helper";

        /// The core's line, as the shell gives it to every helper once the core is up.
        const CORE: &str = r#"{"type":"core.ready","url":"http://127.0.0.1:9/","token":"t","link":{"path":"/nowhere","token":"t"}}"#;

        /// The tests' sign: not connected, and under 40 ms of CPU and 100 faults in 0.8 s.
        const STALL: Stall = Stall { still: Duration::from_millis(800), cpu: Duration::from_millis(40), faults: 100 };

        /// The helper the watch starts in these tests. Each start adds its pid to `starts`, in
        /// the socket's folder, and acts as `plan`'s line at its place says:
        /// - `silent`: Electron stuck before `whenReady`, idle; it never connects;
        /// - `ready`: connects, waits for the core's line as main.ts does, says `ready`, and goes
        ///   when the shell's end closes;
        /// - `crash`: says `ready`, then ends with an error a moment later;
        /// - `busy <ms>`: a start slowed down that keeps working: it computes that long without
        ///   connecting, then is `ready`;
        /// - `pages <ms>`: a start slowed down that reads its pages in (from swap, say), computing
        ///   next to nothing: one new page every 2 ms that long without connecting, then `ready`;
        /// - `waits <ms>`: connects at once, then waits idle that long (for the core, say) before
        ///   its `ready`;
        /// - `held`: connects (main.ts is admitted before it asks for its profile's lock), finds its
        ///   profile held by another process and ends at once with `PROFILE_HELD`;
        /// - `quiet <ms>`: the full desktop as helper-quiescence.ts makes it speak: `ready` (not
        ///   surface-only), then `helper.quiescence` at each change of what it holds (its open
        ///   surfaces, and background work an `open.with` of id `begin`|`end` stands for: a desktop
        ///   service the shell cannot see the end of),
        ///   and to `helper.retire` an answer `<ms>` later: yes when it holds nothing, then it goes
        ///   a moment after the shell closes its end, as Electron does;
        /// - `refuse <ms>`: the same, but it answers every retirement no.
        #[test]
        fn fake_helper() {
            if !std::env::args().any(|a| a == CUE) {
                return;
            }
            let socket = PathBuf::from(std::env::var_os("CADREGA_SHELL_SOCKET").expect("the shell's socket"));
            let folder = socket.parent().unwrap().to_path_buf();
            let place = std::fs::read_to_string(folder.join("starts")).unwrap_or_default().lines().count();
            let mut starts = std::fs::OpenOptions::new().create(true).append(true).open(folder.join("starts")).unwrap();
            writeln!(starts, "{}", std::process::id()).unwrap();
            drop(starts);
            let plan = std::fs::read_to_string(folder.join("plan")).unwrap();
            let line = plan.lines().nth(place).unwrap_or("silent").to_string();
            let (how, ms) = line.split_once(' ').map_or((line.as_str(), 0), |(how, ms)| (how, ms.parse().unwrap()));
            let long = Duration::from_millis(ms);
            match how {
                "silent" => loop {
                    std::thread::sleep(Duration::from_secs(60));
                },
                "busy" => {
                    let (until, mut sum) = (Instant::now() + long, 0u64);
                    while Instant::now() < until {
                        sum = std::hint::black_box(sum.wrapping_mul(31).wrapping_add(7));
                    }
                }
                "pages" => {
                    // Zeroed and untouched: each first write to a page is a fault.
                    let mut region = vec![0u8; 256 << 20];
                    let until = Instant::now() + long;
                    let mut page = 0;
                    while Instant::now() < until && page * 16384 < region.len() {
                        std::hint::black_box(&mut region)[page * 16384] = 1;
                        page += 1;
                        std::thread::sleep(Duration::from_millis(2));
                    }
                }
                _ => {}
            }
            let stream = UnixStream::connect(&socket).unwrap();
            if how == "held" {
                std::process::exit(PROFILE_HELD);
            }
            if how == "invalid" {
                writeln!(&stream, "{}", json!({ "type": "ready" })).unwrap();
                for _ in BufReader::new(stream).lines() {}
                return;
            }
            if matches!(how, "waits" | "surface-only") {
                std::thread::sleep(long);
            }
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut core = String::new();
            reader.read_line(&mut core).unwrap();
            assert!(core.contains("core.ready"), "the core's line first: {core}");
            writeln!(&stream, "{}", json!({ "type": "ready", "url": "http://127.0.0.1:9/", "token": "t", "surfaceOnly": how == "surface-only" })).unwrap();
            if matches!(how, "quiet" | "refuse") {
                let say = |quiescent: bool, seq: Option<u64>| {
                    let mut word = json!({ "type": "helper.quiescence", "quiescent": quiescent });
                    if let Some(seq) = seq { word["seq"] = seq.into(); }
                    if !quiescent { word["reason"] = "fake: busy".into(); }
                    writeln!(&stream, "{word}").unwrap();
                };
                let mut received = std::fs::File::create(folder.join(format!("received-{place}"))).unwrap();
                let (mut surfaces, mut work) = (std::collections::HashSet::new(), 0i64);
                say(true, None);
                let mut retiring = false;
                for frame in reader.lines().map_while(Result::ok) {
                    writeln!(received, "{frame}").unwrap();
                    let value: Value = serde_json::from_str(&frame).unwrap_or_default();
                    let before = surfaces.is_empty() && work == 0;
                    let id = value["id"].as_str().unwrap_or_default().to_string();
                    match value["type"].as_str().unwrap_or_default() {
                        "surface.open" | "surface.browser" => { surfaces.insert(id); }
                        "surface.close" => { surfaces.remove(&id); }
                        "open.with" => match value["id"].as_str() {
                            Some("begin") => work += 1,
                            Some("end") => work -= 1,
                            _ => {}
                        },
                        "helper.retire" => {
                            std::thread::sleep(long);
                            let idle = surfaces.is_empty() && work == 0;
                            retiring = how == "quiet" && idle;
                            say(retiring, value["seq"].as_u64());
                            continue;
                        }
                        _ => {}
                    }
                    let now = surfaces.is_empty() && work == 0;
                    if now != before && !retiring { say(now, None); }
                }
                std::thread::sleep(Duration::from_millis(450));
                std::process::exit(0);
            }
            if how == "crash" {
                std::thread::sleep(Duration::from_millis(300));
                std::process::exit(3);
            }
            let mut received = std::fs::File::create(folder.join(format!("received-{place}"))).unwrap();
            for frame in reader.lines().map_while(Result::ok) {
                writeln!(received, "{frame}").unwrap();
            }
            if how == "surface-only" { std::thread::sleep(Duration::from_millis(450)); }
            std::process::exit(0);
        }

        /// A watch of fake helpers in a folder of its own, the core up: its processes are ended
        /// and reaped, and the folder removed, when it goes.
        struct Run {
            folder: PathBuf,
            line: Arc<Mutex<Line>>,
            child: Arc<Mutex<Option<Child>>>,
            quitting: Arc<AtomicBool>,
            events: UnboundedReceiver<Event>,
            heard: Vec<Event>,
            thread: Option<std::thread::JoinHandle<()>>,
            listener_stop: UnixStream,
        }

        impl Run {
            fn new(name: &str, plan: &[&str]) -> Self {
                Self::with_profile(name, plan, None)
            }

            fn with_profile(name: &str, plan: &[&str], profile: Option<Arc<Mutex<()>>>) -> Self {
                Self::configured(name, plan, profile, None)
            }

            fn configured(name: &str, plan: &[&str], profile: Option<Arc<Mutex<()>>>, grace: Option<Duration>) -> Self {
                let folder = std::env::temp_dir().join(format!("cadrega-watch-{name}-{}", std::process::id()));
                let _ = std::fs::remove_dir_all(&folder);
                std::fs::create_dir_all(&folder).unwrap();
                std::fs::write(folder.join("plan"), plan.join("\n")).unwrap();
                let socket = folder.join("s.sock");
                let listener = UnixListener::bind(&socket).unwrap();
                let (wake, requests) = std::sync::mpsc::channel();
                let lazy = grace.map(|duration| Lazy::new(wake, Some(duration)));
                let line = Arc::new(Mutex::new(Line { lazy, core: Some(CORE.into()), core_at: Some(Instant::now()), ..Default::default() }));
                let (tx, events) = unbounded();
                let (child, quitting) = (Arc::new(Mutex::new(None)), Arc::new(AtomicBool::new(false)));
                let (accepted, heard, started) = (line.clone(), tx.clone(), child.clone());
                let (listener_stop, stop) = UnixStream::pair().unwrap();
                std::thread::spawn(move || listen_until(listener, accepted, heard, started, Some(stop)));
                let watch = Watch {
                    computer: None,
                    in_window: profile.map(|profile| InWindowHelper { profile, ready_within: Duration::from_secs(2) }),
                    drafts: None,
                    electron: std::env::current_exe().unwrap(),
                    app: PathBuf::new(),
                    packaged: true,
                    switches: ["helper::tests::watch::fake_helper", "--exact", "--nocapture", "--quiet", CUE].map(String::from).to_vec(),
                    environment: Environment::default(),
                    socket,
                    line: line.clone(),
                    child: child.clone(),
                    quitting: quitting.clone(),
                    tx,
                    stall: STALL,
                };
                let thread = Some(std::thread::spawn(move || watch.supervise(grace.map(|_| requests))));
                Self { folder, line, child, quitting, events, heard: Vec::new(), thread, listener_stop }
            }

            /// The pids of the starts so far, in order.
            fn starts(&self) -> Vec<i32> {
                let text = std::fs::read_to_string(self.folder.join("starts")).unwrap_or_default();
                text.lines().map(|l| l.parse().unwrap()).collect()
            }

            /// Waits for `done`, at most `limit`.
            fn until(&mut self, limit: Duration, done: impl Fn(&mut Self) -> bool) -> bool {
                let until = Instant::now() + limit;
                while Instant::now() < until {
                    if done(self) {
                        return true;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                done(self)
            }

            /// What the watch and the read threads said so far, one word each: `ready`, `lost`.
            fn said(&mut self) -> Vec<&'static str> {
                while let Ok(event) = self.events.try_recv() {
                    self.heard.push(event);
                }
                self.heard
                    .iter()
                    .map(|event| match event {
                        Event::Message(FromHelper::Ready { .. }, _) => "ready",
                        Event::Message(..) => "message",
                        Event::Lost => "lost",
                        Event::AdmissionFailed => "admission failed",
                        Event::CoreStopped(_) => "core stopped",
                        Event::CoreReady { .. } => "core ready",
                    })
                    .collect()
            }

            /// Whether start `start` said its `ready`.
            fn ready(&self, start: u64) -> bool {
                self.line.lock().unwrap().said == start
            }
        }

        impl Drop for Run {
            fn drop(&mut self) {
                self.quitting.store(true, Ordering::SeqCst);
                let _ = self.listener_stop.shutdown(std::net::Shutdown::Both);
                if let Some(lazy) = &self.line.lock().unwrap().lazy { let _ = lazy.wake.send(()); }
                if let Some(mut child) = self.child.lock().unwrap().take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                if let Some(thread) = self.thread.take() {
                    let _ = thread.join();
                }
                let _ = std::fs::remove_dir_all(&self.folder);
            }
        }

        fn facade(run: &Run) -> Helper {
            let (mut helper, _) = Helper::none();
            helper.line = run.line.clone();
            helper.quitting.store(false, Ordering::Release);
            helper
        }

        #[test]
        fn lazy_helper_dormant_state_then_concurrent_demand_retries_and_flushes_in_order() {
            let mut run = Run::configured("lazy-queue", &["held", "waits 200"], None, Some(Duration::from_millis(100)));
            let helper = facade(&run);
            for theme in ["light", "dark"] {
                helper.send(&ToHelper::BrowserTheme { theme: json!(theme) });
            }
            helper.send(&ToHelper::Zoom { id: "absent".into(), factor: 2. });
            helper.send(&ToHelper::Close { id: "absent".into() });
            helper.send(&ToHelper::Focus { id: "absent".into(), focused:false });
            std::thread::sleep(Duration::from_millis(220));
            assert!(run.starts().is_empty());
            assert!(!run.line.lock().unwrap().lazy.as_ref().unwrap().wanted);
            std::thread::scope(|scope| {
                for n in 0..8 {
                    let helper = &helper;
                    scope.spawn(move || {
                        let id = format!("page{n}");
                        helper.send(&ToHelper::Open { id:id.clone(), query:crate::protocol::SurfaceQuery::Overlay, width:1., height:1. });
                        helper.send(&ToHelper::Frame { id, x:1., y:2., width:3., height:4. });
                    });
                }
            });
            let file = run.folder.join("received-1");
            assert!(run.until(Duration::from_secs(8), |_| std::fs::read_to_string(&file).is_ok_and(|s| s.lines().count() == 17)));
            let rows: Vec<Value> = std::fs::read_to_string(file).unwrap().lines().map(|s| serde_json::from_str(s).unwrap()).collect();
            assert_eq!(rows[0], json!({"type":"browser.theme","theme":"dark"}));
            for n in 0..8 {
                let wire = format!("page{n}#{}", helper.generation(&format!("page{n}")).unwrap());
                let kinds: Vec<_> = rows.iter().filter(|v| v["id"] == wire).map(|v| &v["type"]).collect();
                assert_eq!(kinds, ["surface.open","surface.frame"]);
            }
            assert_eq!(run.starts().len(), 2, "one failed launch and exactly one successor");
            assert!(run.ready(2));
        }

        #[test]
        fn lazy_helper_reaps_idle_process_before_serving_queued_restart() {
            let grace = Duration::from_millis(350);
            let mut run = Run::configured("lazy-idle", &["surface-only 0","ready"], None, Some(grace));
            let helper = facade(&run);
            let open = || helper.send(&ToHelper::Open { id:"page".into(), query:crate::protocol::SurfaceQuery::Overlay, width:1., height:1. });
            helper.send(&ToHelper::Sight { shown:true });
            let mut surfaces = crate::surfaces::Surfaces::new();
            surfaces.open(&helper, "page", crate::protocol::SurfaceQuery::Overlay, (1., 1.));
            assert!(surfaces.has("page"));
            assert!(run.until(Duration::from_secs(5), |r| r.ready(1)));
            std::thread::sleep(grace * 2);
            assert!(helper.is_up(), "held surface prevents idle shutdown");
            helper.forget_closed(&format!("page#{}", helper.generation("page").unwrap()));
            assert!(run.until(Duration::from_secs(2), |r| r.line.lock().unwrap().lazy.as_ref().unwrap().idle_since.is_some()));
            open();
            std::thread::sleep(grace * 2);
            assert!(helper.is_up(), "new demand cancelled retirement");
            helper.forget_closed(&format!("page#{}", helper.generation("page").unwrap()));
            assert!(run.until(Duration::from_secs(2), |r| !r.line.lock().unwrap().up));
            let predecessor = run.starts()[0];
            assert!(alive(predecessor), "predecessor still finishing");
            open();
            assert_eq!(run.starts().len(), 1);
            let file = run.folder.join("received-1");
            assert!(run.until(Duration::from_secs(5), |_| std::fs::read_to_string(&file).is_ok_and(|s| s.lines().count() == 2)));
            assert!(!alive(predecessor));
            assert_eq!(run.starts().len(), 2);
            let text = std::fs::read_to_string(file).unwrap();
            assert!(text.lines().next().unwrap().contains("shell.sight"));
            assert!(text.lines().last().unwrap().contains("surface.open"));
        }

        #[test]
        fn lazy_helper_core_bridge_request_boots_and_crash_gets_a_fresh_generation() {
            let mut run = Run::configured("lazy-bridge", &["crash", "ready"], None, Some(Duration::from_millis(100)));
            let helper = facade(&run);
            let listener = UnixListener::bind(run.folder.join("core.sock")).unwrap();
            let link = crate::core::Link { path: run.folder.join("core.sock").to_str().unwrap().into(), token:"test-link".into() };
            let closing = Arc::new(AtomicBool::new(false));
            let control = Default::default();
            supervise_desktop(&link, &run.line, &control, &closing);
            let (mut socket, _) = listener.accept().unwrap();
            let hello = bounded_line(&mut BufReader::new(&socket), 1024).unwrap();
            assert_eq!(serde_json::from_str::<Value>(&hello).unwrap(), json!({"type":"link.supervise","token":"test-link","ack":true}));
            assert!(run.starts().is_empty(), "registration is passive");
            writeln!(socket, "{}", json!({"type":"link.demand"})).unwrap();
            assert!(run.until(Duration::from_secs(5), |r| r.ready(1)));
            let open = || helper.send(&ToHelper::Open { id:"page".into(), query:crate::protocol::SurfaceQuery::Overlay, width:1., height:1. });
            open();
            let original = helper.generation("page").unwrap();
            assert!(run.until(Duration::from_secs(5), |r| r.said().contains(&"lost")));
            assert!(helper.generation("page").is_none());
            open();
            assert!(helper.generation("page").unwrap() > original);
            assert!(run.until(Duration::from_secs(5), |r| r.ready(2)));
            assert_eq!(run.said(), ["ready","lost","ready"]);
            closing.store(true, Ordering::Release);
            drop(socket);
            assert!(run.until(Duration::from_secs(2), |_| control.lock().unwrap().is_none()));
        }

        #[test]
        fn lazy_helper_respects_eager_guard_and_pins_independent_bridges() {
            assert!(lazy_window(false, None) && lazy_window(false, Some("0")));
            assert!(!lazy_window(false, Some("1")) && !lazy_window(true, None));
            let (wake, _requests) = std::sync::mpsc::channel();
            let mut line = Line { up:true, lazy:Some(Lazy::new(wake, Some(Duration::from_secs(2)))), ..Default::default() };
            let now = Instant::now();
            assert!(!line.retire_if_idle(now) && !line.retire_if_idle(now + Duration::from_secs(10)), "desktop with independent services");
            line.lazy.as_mut().unwrap().surface_only = true;
            let (response, _reply) = std::sync::mpsc::channel();
            line.draft_requests.insert("read".into(), response);
            assert!(!line.retire_if_idle(now) && !line.retire_if_idle(now + Duration::from_secs(10)));
            line.draft_requests.clear();
            assert!(!line.retire_if_idle(now));
            assert!(line.retire_if_idle(now + Duration::from_secs(2)));
        }

        /// The lines a fake helper received so far (`received-<place>`), parsed.
        fn received(run: &Run, place: usize) -> Vec<Value> {
            std::fs::read_to_string(run.folder.join(format!("received-{place}"))).unwrap_or_default()
                .lines().filter_map(|line| serde_json::from_str(line).ok()).collect()
        }

        fn kinds(rows: &[Value]) -> Vec<String> {
            rows.iter().map(|row| row["type"].as_str().unwrap_or_default().to_string()).collect()
        }

        /// Background work the shell cannot see the end of (`fake_helper`'s `open.with`).
        fn work(helper: &Helper, step: &str) {
            helper.send(&ToHelper::OpenWith { id: step.into(), path: "/fixture".into() });
        }

        /// The Zero Electron lifecycle, end to end with the watch and a helper that speaks as the
        /// desktop does (`quiet`): native traffic starts nothing; a web surface starts exactly one
        /// helper, kept while the surface is open and while background work goes on after it closed;
        /// once it says it holds nothing, the grace passes, it is asked, accepts, and its process
        /// ends and is reaped (no helper process left, no loss said); the next web surface starts a
        /// second helper that gets the remembered state first and then the opening, whole.
        #[test]
        fn zero_electron_lifecycle_native_traffic_then_one_helper_idle_exit_and_lossless_restart() {
            let grace = Duration::from_millis(300);
            let mut run = Run::configured("zero-electron", &["quiet", "quiet"], None, Some(grace));
            let helper = facade(&run);
            let open = |id: &str| helper.send(&ToHelper::Open { id: id.into(), query: crate::protocol::SurfaceQuery::Overlay, width: 1., height: 1. });

            // 1. Boot and native traffic: state, theme, zoom, the window's frame. No helper.
            helper.send(&ToHelper::BrowserTheme { theme: json!("light") });
            helper.send(&ToHelper::Window { x: 10., y: 20., width: 800., height: 600., scale: 2., active: true, moving: false });
            helper.send(&ToHelper::Sight { shown: true });
            helper.send(&ToHelper::Zoom { id: "composer".into(), factor: 1.25 });
            helper.send(&ToHelper::Frame { id: "composer".into(), x: 0., y: 0., width: 10., height: 10. });
            helper.send(&ToHelper::BrowserTheme { theme: json!("dark") });
            std::thread::sleep(grace * 2);
            assert!(run.starts().is_empty(), "native traffic started a helper");
            assert!(!run.line.lock().unwrap().lazy.as_ref().unwrap().wanted);

            // 2. A web surface: one helper, which stays well past the grace while it is open.
            open("page");
            assert!(run.until(Duration::from_secs(8), |r| r.ready(1)));
            std::thread::sleep(grace * 3);
            assert!(helper.is_up(), "an open surface keeps its helper");
            assert_eq!(run.starts().len(), 1);
            let first = run.starts()[0];

            // 3. Background work outlives the surface: the helper says so, and is not retired.
            work(&helper, "begin");
            helper.send(&ToHelper::Close { id: "page".into() });
            helper.forget_closed(&format!("page#{}", helper.generation("page").unwrap()));
            std::thread::sleep(grace * 3);
            assert!(helper.is_up() && alive(first), "independent work keeps the helper");
            assert!(!kinds(&received(&run, 0)).contains(&"helper.retire".into()), "no retirement asked while it works");

            // 4. The work ends: quiescent, the grace, asked, accepted, ended and reaped.
            work(&helper, "end");
            assert!(run.until(Duration::from_secs(5), |r| !r.line.lock().unwrap().up), "retired after the grace");
            assert!(run.until(Duration::from_secs(5), |r| !alive(first) && r.child.lock().unwrap().is_none()), "no helper process left");
            assert_eq!(kinds(&received(&run, 0)).last().map(String::as_str), Some("helper.retire"));
            assert_eq!(run.starts().len(), 1);
            assert!(!run.said().contains(&"lost"), "a retirement is no loss: {:?}", run.said());
            std::thread::sleep(grace * 2);
            assert_eq!(run.starts().len(), 1, "nothing starts a helper by itself");

            // 6. The next web surface: a second helper, the remembered state first, then the opening.
            open("page");
            assert!(run.until(Duration::from_secs(8), |r| r.ready(2)));
            let wire = format!("page#{}", helper.generation("page").unwrap());
            assert!(run.until(Duration::from_secs(5), |r| received(r, 1).iter().any(|row| row["id"] == wire.as_str())));
            let rows = received(&run, 1);
            let opening = rows.iter().position(|row| row["type"] == "surface.open").unwrap();
            assert_eq!(rows[opening]["id"], wire.as_str());
            let before = &rows[..opening];
            assert!(before.contains(&json!({"type":"browser.theme","theme":"dark"})), "the last theme comes back: {before:?}");
            assert!(before.iter().any(|row| row["type"] == "shell.window" && row["scale"] == 2.0), "the window's frame comes back");
            assert!(before.contains(&json!({"type":"shell.sight","shown":true})));
            assert!(!before.iter().any(|row| row["type"] == "browser.theme" && row["theme"] == "light"), "only the last theme");
            assert_eq!(run.starts().len(), 2);
        }

        /// A page asked for while the retirement waits for its answer is never lost: it waits in the
        /// shell, the helper (which already let its core go) never sees it, and once it has ended
        /// the next one starts at once and gets it after the remembered state.
        #[test]
        fn a_demand_while_the_retirement_waits_for_its_answer_is_held_and_served_by_the_next_helper() {
            let grace = Duration::from_millis(200);
            let mut run = Run::configured("retire-race", &["quiet 500", "quiet"], None, Some(grace));
            let helper = facade(&run);
            let open = |id: &str| helper.send(&ToHelper::Open { id: id.into(), query: crate::protocol::SurfaceQuery::Overlay, width: 1., height: 1. });
            helper.send(&ToHelper::Sight { shown: true });
            open("page");
            assert!(run.until(Duration::from_secs(8), |r| r.ready(1)));
            let first = run.starts()[0];
            helper.send(&ToHelper::Close { id: "page".into() });
            helper.forget_closed(&format!("page#{}", helper.generation("page").unwrap()));
            assert!(run.until(Duration::from_secs(5), |r| r.line.lock().unwrap().lazy.as_ref().unwrap().asked.is_some()), "a retirement is asked");
            open("page");
            assert!(helper.is_up(), "still connected while it decides");
            assert!(run.line.lock().unwrap().lazy.as_ref().unwrap().pending.iter().any(|(row, _)| row["type"] == "surface.open"), "the opening waits");
            assert!(run.until(Duration::from_secs(8), |r| r.ready(2)), "the next helper starts at once");
            assert!(!alive(first), "after the first one ended");
            let wire = format!("page#{}", helper.generation("page").unwrap());
            assert!(run.until(Duration::from_secs(5), |r| received(r, 1).iter().any(|row| row["id"] == wire.as_str())));
            let old = received(&run, 0);
            assert_eq!(old.iter().filter(|row| row["type"] == "surface.open").count(), 1, "the held opening never reached the retiring helper");
            let rows = received(&run, 1);
            assert_eq!(kinds(&rows), ["shell.sight", "surface.open"]);
            assert_eq!(run.starts().len(), 2);
            assert!(!run.said().contains(&"lost"));
        }

        /// A retirement refused (the helper found something to keep): what waited goes to it, in order.
        #[test]
        fn a_refused_retirement_gets_the_held_lines_in_order_and_the_helper_stays() {
            let grace = Duration::from_millis(200);
            let mut run = Run::configured("retire-refused", &["refuse 400"], None, Some(grace));
            let helper = facade(&run);
            helper.send(&ToHelper::Open { id: "page".into(), query: crate::protocol::SurfaceQuery::Overlay, width: 1., height: 1. });
            assert!(run.until(Duration::from_secs(8), |r| r.ready(1)));
            helper.send(&ToHelper::Close { id: "page".into() });
            helper.forget_closed(&format!("page#{}", helper.generation("page").unwrap()));
            assert!(run.until(Duration::from_secs(5), |r| r.line.lock().unwrap().lazy.as_ref().unwrap().asked.is_some()));
            helper.send(&ToHelper::Open { id: "other".into(), query: crate::protocol::SurfaceQuery::Overlay, width: 1., height: 1. });
            helper.send(&ToHelper::Frame { id: "other".into(), x: 1., y: 2., width: 3., height: 4. });
            let wire = format!("other#{}", helper.generation("other").unwrap());
            assert!(run.until(Duration::from_secs(5), |r| received(r, 0).iter().filter(|row| row["id"] == wire.as_str()).count() == 2));
            let rows = received(&run, 0);
            let retire = rows.iter().position(|row| row["type"] == "helper.retire").unwrap();
            assert_eq!(kinds(&rows[retire + 1..]), ["surface.open", "surface.frame"], "after the question, in order");
            assert!(helper.is_up() && run.line.lock().unwrap().lazy.as_ref().unwrap().asked.is_none());
            assert_eq!(run.starts().len(), 1);
        }

        /// The core's link asks for the desktop while the retired helper is still ending: the next
        /// one starts once it has ended, with nothing the core asked for lost to the shell.
        #[test]
        fn a_core_link_demand_during_retirement_starts_the_next_desktop_after_the_old_one_ended() {
            let grace = Duration::from_millis(200);
            let mut run = Run::configured("retire-link", &["quiet", "quiet"], None, Some(grace));
            let listener = UnixListener::bind(run.folder.join("core.sock")).unwrap();
            let link = crate::core::Link { path: run.folder.join("core.sock").to_str().unwrap().into(), token: "test-link".into() };
            let closing = Arc::new(AtomicBool::new(false));
            let control = Default::default();
            supervise_desktop(&link, &run.line, &control, &closing);
            let (mut socket, _) = listener.accept().unwrap();
            let _hello = bounded_line(&mut BufReader::new(&socket), 1024).unwrap();
            writeln!(socket, "{}", json!({"type":"link.supervised"})).unwrap();
            assert!(run.until(Duration::from_secs(2), |r| !r.line.lock().unwrap().lazy.as_ref().unwrap().supervisor_offline));
            writeln!(socket, "{}", json!({"type":"link.demand"})).unwrap();
            assert!(run.until(Duration::from_secs(8), |r| r.ready(1)));
            let first = run.starts()[0];
            drop(socket);
            let (mut socket, _) = listener.accept().unwrap();
            let _hello = bounded_line(&mut BufReader::new(&socket), 1024).unwrap();
            std::thread::sleep(grace * 3);
            assert!(run.line.lock().unwrap().up, "fallback stays while registration is pending");
            writeln!(socket, "{}", json!({"type":"link.supervised"})).unwrap();
            // A service with no surface: once quiet, it retires as any desktop does.
            assert!(run.until(Duration::from_secs(5), |r| !r.line.lock().unwrap().up), "retired");
            assert!(alive(first), "still ending");
            writeln!(socket, "{}", json!({"type":"link.demand"})).unwrap();
            assert!(run.until(Duration::from_secs(8), |r| r.ready(2)));
            assert!(!alive(first));
            assert_eq!(run.starts().len(), 2);
            closing.store(true, Ordering::Release);
            drop(socket);
            assert!(run.until(Duration::from_secs(2), |_| control.lock().unwrap().is_none()));
        }

        fn alive(pid: i32) -> bool {
            // Every start is reaped by the watch, so a pid that went names no zombie.
            unsafe { libc::kill(pid, 0) == 0 }
        }

        #[test]
        fn computer_start_uses_the_later_of_spawn_and_the_client_offer_with_a_hard_bound() {
            let helper = InWindowHelper { profile: Arc::default(), ready_within: COMPUTER_READY };
            let spawn = Instant::now();
            let later = spawn + Duration::from_secs(4);
            assert_eq!(helper.ready_by(later, Some(spawn)), later + COMPUTER_READY);
            assert_eq!(helper.ready_by(spawn, Some(later)), later + COMPUTER_READY);
            let last = spawn + CLIENT_CONNECT + COMPUTER_READY;
            assert_eq!(helper.ready_by(spawn, None), last);
            assert_eq!(helper.ready_by(spawn, Some(last)), last);
        }

        #[test]
        fn computer_start_connected_without_ready_is_reaped_and_replaced_once() {
            let mut run = Run::with_profile("remote-cold", &["waits 30000", "ready"], Some(Arc::default()));
            assert!(run.until(Duration::from_secs(10), |r| r.line.lock().unwrap().connected == 1));
            let first = run.starts()[0];
            assert!(run.until(Duration::from_secs(10), |r| r.ready(2)));
            assert_eq!(run.starts().len(), 2);
            assert!(!alive(first));
            assert!(alive(run.starts()[1]));
            assert!(run.until(Duration::from_secs(3), |r| r.said() == ["lost", "ready"]));
            let line = run.line.lock().unwrap();
            assert!(line.up && !line.failed && line.stopped == 1);
        }

        #[test]
        fn computer_start_ready_resets_the_allowance_and_two_deadlines_end_it() {
            let mut run = Run::with_profile("remote-retries",
                &["waits 30000", "crash", "invalid", "waits 30000", "ready"], Some(Arc::default()));
            assert!(run.until(Duration::from_secs(25), |r| r.line.lock().unwrap().failed));
            let starts = run.starts();
            assert_eq!(starts.len(), 4);
            assert!(starts.into_iter().all(|pid| !alive(pid)));
            assert!(run.until(Duration::from_secs(3), |r| r.said() == ["lost", "ready", "lost", "lost", "lost"]));
        }

        #[test]
        fn computer_start_waits_for_its_predecessors_exit_and_only_on_its_own_pin() {
            let profile = Arc::new(Mutex::new(()));
            let mut old = Run::with_profile("remote-old", &["ready"], Some(profile.clone()));
            assert!(old.until(Duration::from_secs(10), |r| r.ready(1)));
            let pid = old.starts()[0];
            let (mut retiring, _) = Helper::none();
            retiring.line = old.line.clone();
            retiring.admission = old.line.lock().unwrap().admission.clone();
            retiring.child = old.child.clone();
            retiring.quitting = old.quitting.clone();
            retiring.retire_computer();
            let cancelled = Run::with_profile("remote-forgotten", &["ready"], Some(profile.clone()));
            let mut next = Run::with_profile("remote-next", &["ready"], Some(profile));
            let mut other = Run::with_profile("remote-other", &["ready"], Some(Arc::default()));
            assert!(other.until(Duration::from_secs(10), |r| r.ready(1)));
            assert!(alive(pid) && cancelled.starts().is_empty() && next.starts().is_empty());
            drop(cancelled);
            // The connected helper takes the ordinary closing path even if the writer is busy.
            // Its expired deadline sends SIGKILL. The watch must still wait for the exit status.
            *retiring.quit_deadline.get_mut().unwrap() = Some(crate::quit::Deadline { end: Instant::now() });
            let busy = old.line.lock().unwrap();
            drop(retiring);
            drop(busy);
            assert!(next.until(Duration::from_secs(10), |r| r.ready(1)));
            assert!(!alive(pid), "the predecessor was reaped before the replacement ran");
            assert_eq!(next.starts().len(), 1);
            assert!(alive(other.starts()[0]));
        }

        #[test]
        fn computer_start_deadline_revokes_the_connected_socket_and_cannot_stop_a_later_ready_child() {
            let mut line = Line::default();
            let first = line.begin();
            let (_peer, socket) = UnixStream::pair().unwrap();
            line.stream = Some(socket);
            line.connected = first;
            let socket_id = line.connection;
            assert!(line.stop(first, Awaiting::Ready));
            assert!(!line.current_socket(socket_id));
            let next = line.begin();
            assert!(!line.stop(first, Awaiting::Ready));
            line.said = next;
            assert!(!line.stop(next, Awaiting::Ready));
            assert_eq!(line.stopped, first);
        }

        /// The defect's case: a helper stuck before `whenReady`, idle. It shows the sign and is
        /// stopped, only it, and started once more; the second shows it too, and no third is
        /// started: the window says so.
        #[test]
        fn a_helper_stuck_before_when_ready_is_stopped_started_once_more_then_the_window_says_so() {
            // Another process beside the shell's own (the helper of a shell that was killed,
            // still holding the profile): the watch never touches it.
            let mut bystander = Command::new("/bin/sleep").arg("60").spawn().unwrap();
            let mut run = Run::new("stuck", &["silent", "silent", "silent"]);
            assert!(run.until(Duration::from_secs(30), |run| run.line.lock().unwrap().failed), "two starts showed the sign");
            let starts = run.starts();
            assert_eq!(starts.len(), 2, "one start more, not two");
            assert!(starts.iter().all(|pid| !alive(*pid)), "each start that showed it was stopped");
            assert!(run.child.lock().unwrap().is_none(), "and reaped");
            assert_eq!(bystander.try_wait().unwrap(), None, "only its own child is stopped");
            assert!(run.until(Duration::from_secs(5), |run| run.said() == ["lost", "lost"]), "the window hears the helper went, then reads `failed`: {:?}", run.said());
            {
                let line = run.line.lock().unwrap();
                assert_eq!((line.start, line.connected, line.said, line.stopped, line.up), (2, 0, 0, 2, false));
            }
            // And none is started after it.
            std::thread::sleep(STALL.still + Duration::from_millis(600));
            assert_eq!(run.starts().len(), 2);
            let _ = bystander.kill();
            let _ = bystander.wait();
        }

        /// A start slowed down that keeps working, not connected for many times `still`, is left
        /// to start however long it takes.
        #[test]
        fn a_slow_start_that_keeps_working_is_not_stopped() {
            let busy = format!("busy {}", (STALL.still * 4).as_millis());
            let mut run = Run::new("busy", &[&busy]);
            assert!(run.until(Duration::from_secs(30), |run| run.ready(1)), "it said ready, in its own time");
            assert_eq!(run.starts().len(), 1);
            assert!(alive(run.starts()[0]));
            assert!(run.until(Duration::from_secs(5), |run| run.said() == ["ready"]), "{:?}", run.said());
            let line = run.line.lock().unwrap();
            assert!(line.up && line.stopped == 0 && !line.failed);
        }

        /// A start slowed down that reads its pages in, computing next to nothing, is working too:
        /// its faults are its progress.
        #[test]
        fn a_slow_start_that_reads_its_pages_in_is_not_stopped() {
            let pages = format!("pages {}", (STALL.still * 4).as_millis());
            let mut run = Run::new("pages", &[&pages]);
            assert!(run.until(Duration::from_secs(30), |run| run.ready(1)), "it said ready, in its own time");
            assert_eq!(run.starts().len(), 1);
            assert!(run.until(Duration::from_secs(5), |run| run.said() == ["ready"]), "{:?}", run.said());
            let line = run.line.lock().unwrap();
            assert!(line.up && line.stopped == 0 && !line.failed);
        }

        /// A start that connected, then waits idle (for the core, its pages) many times `still`,
        /// is not stopped either: it reached `whenReady`.
        #[test]
        fn a_start_that_connected_and_waits_idle_is_not_stopped() {
            let waits = format!("waits {}", (STALL.still * 4).as_millis());
            let mut run = Run::new("waits", &[&waits]);
            assert!(run.until(Duration::from_secs(30), |run| run.ready(1)), "it said ready, in its own time");
            assert_eq!(run.starts().len(), 1);
            assert!(run.until(Duration::from_secs(5), |run| run.said() == ["ready"]), "{:?}", run.said());
            let line = run.line.lock().unwrap();
            assert!(line.up && line.stopped == 0 && !line.failed);
        }

        /// The one start more is the cure when it says `ready`: it stays, past `still` too.
        #[test]
        fn a_stopped_start_is_started_once_more_and_one_that_says_ready_stays() {
            let mut run = Run::new("then-ready", &["silent", "ready"]);
            assert!(run.until(Duration::from_secs(30), |run| run.ready(2)), "the second start said ready");
            let starts = run.starts();
            assert_eq!(starts.len(), 2);
            assert!(!alive(starts[0]) && alive(starts[1]));
            assert!(run.until(Duration::from_secs(5), |run| run.said() == ["lost", "ready"]), "{:?}", run.said());
            // Idle now, past `still`: a start that connected is not stopped.
            std::thread::sleep(STALL.still * 2);
            assert!(alive(starts[1]));
            assert_eq!(run.starts().len(), 2);
            let line = run.line.lock().unwrap();
            assert!(line.up && !line.failed && line.stopped == 1);
        }

        #[test]
        fn a_running_local_session_recovers_after_two_stalled_replacements() {
            let mut run = Run::new("recover-oom", &["crash", "silent", "waits 30000", "ready"]);
            assert!(run.until(Duration::from_secs(25), |r| r.ready(4)));
            let starts = run.starts();
            assert_eq!(starts.len(), 4);
            assert!(starts[..3].iter().all(|pid| !alive(*pid)));
            let line = run.line.lock().unwrap();
            assert!(line.up && !line.failed && line.stopped == 3);
        }

        /// A helper that said `ready` and ends later is started again as before: with its pause,
        /// and with no start stopped.
        #[test]
        fn a_helper_that_was_ready_and_crashes_is_started_again_as_before() {
            let mut run = Run::new("crash", &["crash", "ready"]);
            assert!(run.until(Duration::from_secs(30), |run| run.ready(2)), "the start after the crash said ready");
            assert!(run.until(Duration::from_secs(5), |run| run.said() == ["ready", "lost", "ready"]), "{:?}", run.said());
            let starts = run.starts();
            assert!(!alive(starts[0]) && alive(starts[1]));
            let line = run.line.lock().unwrap();
            assert!(line.up && !line.failed && line.stopped == 0, "no start was stopped");
        }

        /// `p1a-restart`: a helper whose profile is still held by the one before it ends at once with
        /// `PROFILE_HELD` (main.ts), never left alive and never ready: the watch sees the end and
        /// starts it again, and the next start is ready; nothing stopped, nothing failed.
        #[test]
        fn a_helper_whose_profile_is_held_ends_and_is_started_again() {
            let mut run = Run::new("held", &["held", "ready"]);
            assert!(run.until(Duration::from_secs(30), |run| run.ready(2)), "the start after the held one said ready");
            assert!(run.until(Duration::from_secs(5), |run| run.said() == ["lost", "ready"]), "{:?}", run.said());
            let starts = run.starts();
            assert!(!alive(starts[0]) && alive(starts[1]));
            let line = run.line.lock().unwrap();
            assert!(line.up && !line.failed && line.stopped == 0, "no start was stopped");
        }

        /// `PROFILE_HELD_TRIES` starts in a row that end finding their profile held: the last one is
        /// the last, `failed` is set and said once, and nothing starts after it; one start fewer
        /// would have been started again (the count as written beside the constant).
        #[test]
        fn starts_in_a_row_finding_their_profile_held_stop_at_the_count() {
            let plan: Vec<&str> = std::iter::repeat("held").take(PROFILE_HELD_TRIES as usize).chain(["ready"]).collect();
            let mut run = Run::new("held-count", &plan);
            assert!(run.until(Duration::from_secs(40), |run| run.line.lock().unwrap().failed), "failed after the last");
            std::thread::sleep(Duration::from_secs(2));
            assert_eq!(run.starts().len(), PROFILE_HELD_TRIES as usize, "nothing started after the last");
            let lost = run.said();
            assert_eq!(lost.len(), PROFILE_HELD_TRIES as usize, "each held start lost once: {lost:?}");
            assert!(lost.iter().all(|kind| *kind == "lost"));
        }

        /// The count's arithmetic: the pauses before starts 2 to `PROFILE_HELD_TRIES` (250 ms, doubled,
        /// at most 8 s, as `Watch::run` waits them) outlast a let-go helper's exit deadline
        /// (`quit::Deadline::new`'s `helper_exit`) and 1 s for its kill; one try fewer would not.
        #[test]
        fn the_held_profile_count_outlasts_the_helper_before() {
            let before = crate::quit::Deadline::new().helper_exit().saturating_duration_since(Instant::now()) + Duration::from_secs(1);
            let pauses = |tries: u32| (0..tries.saturating_sub(1)).fold((Duration::ZERO, Duration::from_millis(250)), |(sum, pause), _| (sum + pause, (pause * 2).min(Duration::from_secs(8)))).0;
            assert!(pauses(PROFILE_HELD_TRIES) > before, "{:?} ≤ {before:?}", pauses(PROFILE_HELD_TRIES));
            assert!(pauses(PROFILE_HELD_TRIES - 1) <= before, "one try fewer would do: {:?}", pauses(PROFILE_HELD_TRIES - 1));
        }

        /// The reviewer's case on ec2f1f47 (guscio-focus-watch.rs): the helper closed before its
        /// watch's thread has a first turn. The watch starts nothing: it reads `quitting` before any
        /// process.
        #[test]
        fn a_watch_whose_first_turn_comes_after_the_close_starts_nothing() {
            let (helper, _socket) = Helper::piped();
            helper.quitting.store(false, Ordering::SeqCst);
            let child = helper.child.clone();
            let (tx, mut events) = unbounded();
            let watch = Watch {
                computer: None,
                in_window: None,
                drafts: None,
                electron: PathBuf::from("/usr/bin/true"),
                app: PathBuf::new(),
                packaged: true,
                switches: Vec::new(),
                environment: Environment::default(),
                socket: std::env::temp_dir().join(format!("cadrega-never-{}.sock", std::process::id())),
                line: helper.line.clone(),
                child: child.clone(),
                quitting: helper.quitting.clone(),
                tx,
                stall: STALL,
            };
            drop(helper);
            let begun = Instant::now();
            watch.run();
            assert!(begun.elapsed() < Duration::from_secs(2), "it ended at once");
            assert!(child.lock().unwrap().take().is_none(), "a process started after the close");
            assert!(!matches!(events.try_next(), Ok(Some(_))), "nothing said: no process was started or lost");
        }

        /// The native deck's pictures share this socket (pip/, `pip.card` with a base64 JPEG): a line
        /// of some 200 KB is read whole by the real `read`, with the lines on either side of it, in
        /// order, nothing cut and nothing lost; the bounded reader of the native composer's switch
        /// takes it whole too.
        #[test]
        fn a_line_of_200_kb_reaches_the_window_whole_with_its_neighbours() {
            use base64::Engine;
            let line = Arc::new(Mutex::new(Line { core: Some(CORE.into()), ..Default::default() }));
            let (tx, mut events) = unbounded();
            let start = line.lock().unwrap().begin();
            let (mut its, ours) = UnixStream::pair().unwrap();
            accept(ours, &line, &tx).expect("its connection is taken");
            let mut core = String::new();
            BufReader::new(its.try_clone().unwrap()).read_line(&mut core).unwrap();
            let image = base64::engine::general_purpose::STANDARD.encode((0..150_000u32).map(|i| (i * 7919 % 251) as u8).collect::<Vec<u8>>());
            assert!(image.len() >= 200_000, "{}", image.len());
            let card = json!({ "id": "p1", "conversationId": "c", "title": "T", "url": "https://a.test/", "width": 800, "height": 500, "at": 1, "active": 1, "rev": 3 });
            let said = [
                json!({ "type": "ready", "url": "http://127.0.0.1:9/", "token": "t" }),
                json!({ "type": "pip.drop", "id": "before" }),
                json!({ "type": "pip.card", "card": card, "image": image }),
                json!({ "type": "pip.size", "size": 300 }),
                json!({ "type": "pip.drop", "id": "after" }),
            ];
            let text: String = said.iter().map(|m| format!("{m}\n")).collect();
            // Written from another thread, in pieces, as a socket delivers it; `accept` reads on its own.
            let writer = std::thread::spawn(move || {
                for chunk in text.as_bytes().chunks(8191) {
                    its.write_all(chunk).unwrap();
                }
            });
            let mut heard = Vec::new();
            let until = Instant::now() + Duration::from_secs(10);
            while heard.len() < said.len() && Instant::now() < until {
                match events.try_recv() {
                    Ok(Event::Message(message, _)) => heard.push(message),
                    Ok(_) => {}
                    Err(_) => std::thread::sleep(Duration::from_millis(5)),
                }
            }
            writer.join().unwrap();
            assert_eq!(heard.len(), said.len(), "{heard:?}");
            assert!(matches!(&heard[1], FromHelper::PipDrop { id } if id == "before"));
            let FromHelper::PipCard { card, image: Some(got) } = &heard[2] else { panic!("{:?}", heard[2]) };
            assert_eq!((card.rev, got.len()), (3, image_len(&said[2])));
            assert_eq!(got.as_str(), said[2]["image"].as_str().unwrap());
            assert!(matches!(&heard[3], FromHelper::PipSize { size } if *size == 300.));
            assert!(matches!(&heard[4], FromHelper::PipDrop { id } if id == "after"));
            assert_eq!(line.lock().unwrap().said, start, "its ready marked, the lines after it read");
            // The bounded reader (the native composer's switch) takes such a line whole as well.
            let big = format!("{}\n{}\n", said[2], said[3]);
            let mut data = big.as_bytes();
            assert_eq!(bounded_line(&mut data, 128 * 1024 * 1024).as_deref(), Some(said[2].to_string().as_str()));
            assert_eq!(bounded_line(&mut data, 128 * 1024 * 1024).as_deref(), Some(said[3].to_string().as_str()));
        }

        fn image_len(card: &serde_json::Value) -> usize {
            card["image"].as_str().unwrap().len()
        }

        /// The race at the sign, step by step on the real `accept`, `read` and `Line::stop`: a
        /// start that connected is never stopped; one stopped is refused when it connects as it
        /// goes, and what it would say changes nothing; the next start is heard.
        #[test]
        fn a_stopped_start_that_connects_late_changes_nothing() {
            let line = Arc::new(Mutex::new(Line { core: Some(CORE.into()), ..Default::default() }));
            let (tx, mut events) = unbounded();
            // Connected a moment before the watch decides: not stopped.
            let first = line.lock().unwrap().begin();
            let (_its, ours) = UnixStream::pair().unwrap();
            let connection = accept(ours, &line, &tx).expect("its connection is taken");
            assert!(!line.lock().unwrap().stop(first, Awaiting::Socket), "a start that connected is not stopped for lack of a socket");
            // It ends without saying ready; its connection's late ready names an old connection.
            line.lock().unwrap().connection += 1;
            let (mut late, ours) = UnixStream::pair().unwrap();
            writeln!(late, "{}", json!({ "type": "ready", "url": "http://127.0.0.1:9/", "token": "t" })).unwrap();
            drop(late);
            read(ours, connection, first, line.clone(), tx.clone());
            assert!(events.try_recv().is_err() && line.lock().unwrap().said != first, "nothing reaches the window");
            // The next start shows the sign: stopped, and only it.
            let second = line.lock().unwrap().begin();
            assert!(!line.lock().unwrap().stop(first, Awaiting::Socket), "the sign is its own start's only");
            assert!(line.lock().unwrap().stop(second, Awaiting::Socket));
            // It connects as it goes: refused, told nothing, nothing read.
            let (mut again, ours) = UnixStream::pair().unwrap();
            let before = line.lock().unwrap().connection;
            assert_eq!(accept(ours, &line, &tx), None);
            let mut told = String::new();
            again.read_to_string(&mut told).unwrap();
            assert_eq!((told.as_str(), line.lock().unwrap().connection), ("", before));
            assert!(events.try_recv().is_err());
            {
                let line = line.lock().unwrap();
                assert!(!line.up && line.connected != second && line.said != second && line.stream.is_none());
            }
            // The next start is heard.
            let third = line.lock().unwrap().begin();
            let (mut its, ours) = UnixStream::pair().unwrap();
            assert!(accept(ours, &line, &tx).is_some());
            let mut core = String::new();
            BufReader::new(its.try_clone().unwrap()).read_line(&mut core).unwrap();
            assert_eq!(core.trim_end(), CORE);
            writeln!(its, "{}", json!({ "type": "ready", "url": "http://127.0.0.1:9/", "token": "t" })).unwrap();
            let until = Instant::now() + Duration::from_secs(5);
            let heard = loop {
                match events.try_recv() {
                    Ok(event) => break Some(event),
                    Err(_) if Instant::now() < until => std::thread::sleep(Duration::from_millis(10)),
                    Err(_) => break None,
                }
            };
            assert!(matches!(heard, Some(Event::Message(FromHelper::Ready { .. }, _))));
            let line = line.lock().unwrap();
            assert!(line.said == third && line.connected == third && line.up);
        }

        /// What the sign reads: CPU time in real units (a process's, as `getrusage` has it), and
        /// its page faults, which grow as new pages are touched.
        #[test]
        fn what_a_process_has_done_is_read_in_real_units() {
            let usage = || {
                let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
                unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) };
                let time = |t: libc::timeval| Duration::from_secs(t.tv_sec as u64) + Duration::from_micros(t.tv_usec as u64);
                time(usage.ru_utime) + time(usage.ru_stime)
            };
            let pid = std::process::id();
            let (before, theirs) = (done(pid).unwrap(), usage());
            let (until, mut sum) = (Instant::now() + Duration::from_millis(300), 0u64);
            while Instant::now() < until {
                sum = std::hint::black_box(sum.wrapping_mul(31).wrapping_add(7));
            }
            let (ours, theirs) = (done(pid).unwrap().cpu - before.cpu, usage() - theirs);
            // Other tests run in this process meanwhile: both see them, read a moment apart.
            assert!(ours >= Duration::from_millis(250), "{ours:?}");
            let ratio = ours.as_secs_f64() / theirs.as_secs_f64();
            assert!((0.7..1.4).contains(&ratio), "proc_pidinfo {ours:?}, getrusage {theirs:?}");
            // 500 pages touched for the first time: 500 faults at least. The pages are mapped
            // here and now: memory from the allocator may be memory another test of this process
            // has already touched and freed, and touching that again is no fault (the whole
            // binary failed on it, three runs of three, where the test alone passed).
            let (pages, page) = (500usize, 16384usize);
            let region = unsafe { libc::mmap(std::ptr::null_mut(), pages * page, libc::PROT_READ | libc::PROT_WRITE, libc::MAP_PRIVATE | libc::MAP_ANON, -1, 0) };
            assert_ne!(region, libc::MAP_FAILED);
            let before = done(pid).unwrap().faults;
            for n in 0..pages {
                unsafe { std::ptr::write_volatile((region as *mut u8).add(n * page), 1) };
            }
            let after = done(pid).unwrap().faults;
            unsafe { libc::munmap(region, pages * page) };
            assert!(after >= before + pages as u64, "{before} → {after}");
            assert_eq!(done(0x7fff_fff0), None, "no such process");
        }
    }
}
