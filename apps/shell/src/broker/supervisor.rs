//! The broker's process and the shell's control connection to it (`.test-data/connect/
//! guscio-centrale.md`, §1, §4), on threads of their own; what they hear goes to the window's thread
//! as `Said`, where the window's `Broker` applies it.
//!
//! - **Started like the Connect client** (`Launch`): Electron's binary as Node, the shell's own
//!   environment, an exact invocation, its stdin a pipe the shell holds (`--until-stdin-ends`):
//!   dropped, the broker ends, however the shell ends.
//! - **Its socket** is named once per start in the shell's own run folder (installation.rs
//!   `own_socket("broker")`), bound by the broker, which removes nothing first. Once that start has
//!   ended the shell removes the name, through the folder it holds and only if it is still a socket
//!   (`remove_own_socket`); the run folder goes at exit with whatever is left in it.
//! - **Its ready line** (`cadrega-broker-ready {…}`) is the shell's alone: read once for the token,
//!   never printed nor forwarded, nor any other line that starts like it. The token is told to the
//!   log's scrubber as well (installation.rs `log::secret`). Its other lines go on to the shell's
//!   output, as the core's do.
//! - **Demand** is read from the files at every reconcile (process.rs `paired`): the shell's start,
//!   each helper (re)connection, the window's activation, `computers.changed`, and the broker's exit.
//!   Nothing paired: its stdin is closed. An exit the shell asked for is followed by a reconcile (a
//!   pairing saved meanwhile starts it again); an exit with code 0 it did not ask for is not
//!   restarted until the next reconcile finds demand; any other exit is a reconcile at once. Every
//!   start counts against three a minute (`Limit`).
//! - **The control connection**: `hello` with the token, then `directory.watch`; JSON lines read on
//!   a thread, whole or nothing (protocol.rs). Each connection is an attachment, counted for the
//!   supervisor's whole life (never reset at a broker's start): the shell drops what an older one
//!   says. A connection that ends while its broker runs and is wanted is made again (the broker drops
//!   a shell that reads too slowly, §4), at most three times a minute; past that the broker is ended.
//!   What the shell sends is queued and written by a thread of its own, never by the window's.
//! - The lifecycle (`Attached`, `Detached`, `Stopped`) is said under the supervisor's lock, so the
//!   window hears it in the order it happened; frames come between their attachment's two.
use super::process::{Limit, Pairings, pairings};
use super::protocol::{self, FromBroker, FromShell, Secret};
use std::io::{BufRead, BufReader};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

/// How the broker is started, and where what it says goes: the real one (`Broker::for_window`) or a
/// test's.
pub(crate) struct Launch {
    /// The broker's command for its socket's path: everything but its standard streams.
    pub command: Box<dyn Fn(&Path) -> Command + Send + Sync>,
    /// The data folder whose pairings say whether it is wanted.
    pub data: PathBuf,
    /// Where its other output lines go (the shell's own output).
    pub forward: Box<dyn Fn(&[u8]) + Send + Sync>,
    /// The clock the limits count by.
    pub now: Box<dyn Fn() -> Instant + Send + Sync>,
}

/// What the supervisor hears, for the window's thread.
#[derive(Debug)]
pub(crate) enum Said {
    /// A control connection is up, its `hello` and `directory.watch` on their way.
    Attached { attachment: u64 },
    /// A message of the broker, whole, on that connection.
    Frame { attachment: u64, frame: FromBroker },
    /// That connection ended.
    Detached { attachment: u64 },
    /// No broker runs until the next reconcile. `paired: false` confirms the directory is empty.
    Stopped { paired: bool },
    /// A Computer's frames were dropped for its bound (mailbox.rs): the window asks the broker on
    /// that connection for the directory again.
    Resync { attachment: u64 },
}

/// How long a line to the broker may take to leave: past it the connection is ended.
const WRITE_DEADLINE: Duration = Duration::from_secs(4);
/// How often the broker's process is looked at.
const WATCH: Duration = Duration::from_millis(200);

/// One start of the broker.
struct Run {
    id: u64,
    child: Arc<Mutex<Option<Child>>>,
    /// Its life line: dropped, the broker ends.
    stdin: Option<ChildStdin>,
    socket: PathBuf,
    /// The shell ended it (nothing paired): its exit is followed by a reconcile.
    asked: bool,
    control: Option<Control>,
    /// Its control connections made again.
    attaches: Limit,
}

/// The control connection now.
struct Control {
    attachment: u64,
    /// The writer's queue.
    writer: mpsc::Sender<Vec<u8>>,
    /// Held to end it from here (`shutdown`).
    stream: UnixStream,
}

struct State {
    run: Option<Run>,
    starts: Limit,
    runs: u64,
    attachments: u64,
    /// The shell goes: nothing starts, nothing more is said.
    going: bool,
}

struct Inner {
    launch: Launch,
    post: super::mailbox::Post,
    state: Mutex<State>,
}

/// The broker's supervision: dropped, the broker ends.
pub(crate) struct Supervisor(Arc<Inner>);

impl Supervisor {
    pub fn new(launch: Launch, post: super::mailbox::Post) -> Supervisor {
        let state = State { run: None, starts: Limit::starts(), runs: 0, attachments: 0, going: false };
        Supervisor(Arc::new(Inner { launch, post, state: Mutex::new(state) }))
    }

    /// The pairings read again now: the broker started if one is there and none runs (within the
    /// limit), its stdin closed if none is there.
    pub(super) fn reconcile(&self) -> Pairings {
        let mut state = self.0.state.lock().unwrap();
        let files = pairings(&self.0.launch.data);
        self.0.reconcile(&mut state, files);
        files
    }

    /// A message on connection `attachment`, if it is still the one now: queued, never waited for.
    pub fn send(&self, attachment: u64, message: &FromShell) -> bool {
        let state = self.0.state.lock().unwrap();
        let control = state.run.as_ref().and_then(|run| run.control.as_ref()).filter(|control| control.attachment == attachment);
        control.is_some_and(|control| control.writer.send(message.line()).is_ok())
    }

    /// The socket of the broker running now.
    #[cfg(test)]
    pub fn socket(&self) -> Option<PathBuf> {
        self.0.state.lock().unwrap().run.as_ref().map(|run| run.socket.clone())
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.0.shut();
    }
}

impl Inner {
    /// Whether a broker runs once the pairings are read again (under the lock).
    fn reconcile(self: &Arc<Self>, state: &mut State, files: Pairings) -> bool {
        if state.going {
            return false;
        }
        let wanted = files == Pairings::Present;
        match state.run.as_mut() {
            Some(run) => {
                if !wanted && !run.asked {
                    run.asked = true;
                    run.stdin = None;
                }
                true
            }
            None if wanted => self.start(state),
            None => false,
        }
    }

    fn start(self: &Arc<Self>, state: &mut State) -> bool {
        if !state.starts.allow((self.launch.now)()) {
            eprintln!("broker: started three times within a minute; it starts again at a check after that");
            return false;
        }
        let socket = match crate::installation::own_socket("broker") {
            Ok(socket) => socket,
            Err(error) => {
                eprintln!("broker: no name for its socket ({error}); it does not start");
                return false;
            }
        };
        let mut command = (self.launch.command)(&socket);
        let mut child = match command.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn() {
            Ok(child) => child,
            Err(error) => {
                eprintln!("broker: could not start: {error}");
                return false;
            }
        };
        state.runs += 1;
        let id = state.runs;
        // Said once a start (avvio.log; the passo 1 scene reads that none was made with the switch off).
        eprintln!("broker: started (run {id})");
        let (stdin, stdout) = (child.stdin.take(), child.stdout.take());
        let child = Arc::new(Mutex::new(Some(child)));
        state.run = Some(Run { id, child: child.clone(), stdin, socket, asked: false, control: None, attaches: Limit::starts() });
        if let Some(stdout) = stdout {
            let inner = self.clone();
            std::thread::spawn(move || inner.output(id, stdout));
        }
        let inner = self.clone();
        std::thread::spawn(move || inner.watch(id, child));
        true
    }

    /// The broker's output: its ready line taken, never printed; the rest forwarded.
    fn output(self: Arc<Self>, id: u64, stdout: std::process::ChildStdout) {
        let mut reader = BufReader::new(stdout);
        let mut line = Vec::new();
        let mut ready = false;
        loop {
            line.clear();
            match reader.read_until(b'\n', &mut line) {
                Ok(0) | Err(_) => return,
                Ok(_) => {}
            }
            let text = line.strip_suffix(b"\n").unwrap_or(&line);
            if !protocol::is_ready_line(text) {
                (self.launch.forward)(text);
                continue;
            }
            // The shell's alone, valid or not, the first or another.
            if std::mem::replace(&mut ready, true) {
                continue;
            }
            match protocol::ready_token(text) {
                Some(token) => {
                    crate::installation::log::secret(token.expose());
                    let inner = self.clone();
                    std::thread::spawn(move || inner.control(id, token));
                }
                None => {
                    eprintln!("broker: its ready line is not one; it is ended");
                    self.end(id);
                }
            }
        }
    }

    /// The control connections of start `id`, one after the other while it runs and is wanted.
    fn control(self: Arc<Self>, id: u64, token: Secret) {
        loop {
            let Some(stream) = self.connect(id) else { return };
            let (Ok(reading), Ok(writing), Ok(held)) = (stream.try_clone(), stream.try_clone(), stream.try_clone()) else {
                self.end(id);
                return;
            };
            let (writer, queue) = mpsc::channel();
            let _ = writer.send(FromShell::Hello { token: token.clone() }.line());
            let _ = writer.send(FromShell::DirectoryWatch.line());
            let attachment = {
                let mut state = self.state.lock().unwrap();
                if state.going {
                    return;
                }
                let attachment = state.attachments + 1;
                let Some(run) = state.run.as_mut().filter(|run| run.id == id && !run.asked) else { return };
                run.control = Some(Control { attachment, writer, stream: held });
                state.attachments = attachment;
                self.post.life(Said::Attached { attachment });
                attachment
            };
            std::thread::spawn(move || write(writing, queue));
            drop(stream);
            self.frames(attachment, reading);
            {
                let mut state = self.state.lock().unwrap();
                if let Some(run) = state.run.as_mut().filter(|run| run.id == id) {
                    if run.control.as_ref().is_some_and(|control| control.attachment == attachment) {
                        run.control = None;
                    }
                }
                self.post.life(Said::Detached { attachment });
                if state.going {
                    return;
                }
                let now = (self.launch.now)();
                let Some(run) = state.run.as_mut().filter(|run| run.id == id && !run.asked) else { return };
                if !run.attaches.allow(now) {
                    eprintln!("broker: its control connection ended three times within a minute; it is ended");
                    run.stdin = None;
                    return;
                }
            }
            std::thread::sleep(WATCH);
        }
    }

    /// The socket of start `id`, while that start runs and is wanted.
    fn current(&self, id: u64) -> Option<PathBuf> {
        let mut state = self.state.lock().unwrap();
        if state.going {
            return None;
        }
        let run = state.run.as_mut().filter(|run| run.id == id && !run.asked)?;
        let alive = run.child.lock().unwrap().as_mut().is_some_and(|child| matches!(child.try_wait(), Ok(None)));
        alive.then(|| run.socket.clone())
    }

    /// Connected to start `id`'s socket, within a second, while it runs; ended if it never answers.
    fn connect(&self, id: u64) -> Option<UnixStream> {
        for _ in 0..20 {
            let socket = self.current(id)?;
            if let Ok(stream) = UnixStream::connect(&socket) {
                return Some(stream);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        if self.current(id).is_some() {
            eprintln!("broker: its control socket does not answer; it is ended");
            self.end(id);
        }
        None
    }

    /// The broker's lines on `attachment`, until the connection ends: each whole, or dropped.
    fn frames(&self, attachment: u64, stream: UnixStream) {
        let mut reader = BufReader::new(stream);
        let mut line = Vec::new();
        // No line past 8 MiB of UTF-16 units is read; no UTF-8 holds fewer than one unit in 3 bytes.
        while let Ok(Some(whole)) = read_line(&mut reader, 3 * protocol::LINE_MAX, &mut line) {
            let frame = whole.then(|| std::str::from_utf8(&line).ok().and_then(FromBroker::parse)).flatten();
            match frame {
                // Held for the window within its bounds (mailbox.rs); past those of no Computer, the
                // connection ends here and is made again.
                Some(frame) => {
                    if !self.post.post_frame(attachment, frame, line.len()) {
                        eprintln!("broker: more of its frames than the window may hold; its connection is made again");
                        let _ = reader.get_ref().shutdown(std::net::Shutdown::Both);
                        return;
                    }
                }
                // Never what it held: it may hold a token.
                None if crate::switches::shell_debug().is_some() => eprintln!("broker: dropped a line that is no message of the protocol"),
                None => {}
            }
        }
    }

    /// Start `id` ended by its life line, unless it is gone already: not asked for (no pairing went),
    /// so its exit restarts nothing until the next reconcile.
    fn end(&self, id: u64) {
        if let Some(run) = self.state.lock().unwrap().run.as_mut().filter(|run| run.id == id) {
            run.stdin = None;
        }
    }

    /// Start `id`'s process, until it ends; then what its end asks for.
    fn watch(self: Arc<Self>, id: u64, child: Arc<Mutex<Option<Child>>>) {
        let status: Option<ExitStatus> = loop {
            std::thread::sleep(WATCH);
            let mut held = child.lock().unwrap();
            let Some(process) = held.as_mut() else { return };
            match process.try_wait() {
                Ok(None) => continue,
                Ok(Some(status)) => {
                    held.take();
                    break Some(status);
                }
                Err(_) => {
                    held.take();
                    break None;
                }
            }
        };
        let mut state = self.state.lock().unwrap();
        let Some(run) = state.run.take_if(|run| run.id == id) else { return };
        if let Some(control) = &run.control {
            let _ = control.stream.shutdown(std::net::Shutdown::Both);
        }
        crate::installation::remove_own_socket(&run.socket);
        if state.going {
            return;
        }
        let clean = status.and_then(|status| status.code()) == Some(0);
        if !run.asked && !clean {
            eprintln!("broker: ended ({})", status.map_or_else(|| "its status unknown".to_owned(), |status| status.to_string()));
        }
        let files = pairings(&self.launch.data);
        let again = (run.asked || !clean) && self.reconcile(&mut state, files);
        if !again {
            self.post.life(Said::Stopped { paired: files != Pairings::Empty });
        }
    }

    /// The shell goes: the broker's stdin closed, waited for three seconds, then killed (a child of
    /// its own, held), its socket's name removed.
    fn shut(&self) {
        let run = {
            let mut state = self.state.lock().unwrap();
            state.going = true;
            state.run.take()
        };
        let Some(mut run) = run else { return };
        if let Some(control) = run.control.take() {
            let _ = control.stream.shutdown(std::net::Shutdown::Both);
        }
        run.stdin = None;
        for _ in 0..30 {
            if run.child.lock().unwrap().as_mut().is_none_or(|child| matches!(child.try_wait(), Ok(Some(_)))) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        if let Some(child) = run.child.lock().unwrap().as_mut()
            && matches!(child.try_wait(), Ok(None))
        {
            let _ = child.kill();
            let _ = child.wait();
        }
        crate::installation::remove_own_socket(&run.socket);
    }
}

/// The writer of one connection: each queued line whole, or the connection ended.
fn write(mut stream: UnixStream, queue: mpsc::Receiver<Vec<u8>>) {
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    for line in queue {
        if crate::helper::write_line(&mut stream, &line, WRITE_DEADLINE).is_err() {
            let _ = stream.shutdown(std::net::Shutdown::Both);
            return;
        }
    }
}

/// One line into `into`, without its newline: `Some(true)` whole, `Some(false)` past `most` bytes
/// (read to its end, kept nothing of it), `None` at the end of the stream (a last line without its
/// newline is no line: never a part of one).
fn read_line(reader: &mut impl BufRead, most: usize, into: &mut Vec<u8>) -> std::io::Result<Option<bool>> {
    into.clear();
    let mut long = false;
    loop {
        let available = match reader.fill_buf() {
            Ok(available) => available,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        if available.is_empty() {
            return Ok(None);
        }
        let end = available.iter().position(|&byte| byte == b'\n');
        let chunk = &available[..end.unwrap_or(available.len())];
        if !long && into.len() + chunk.len() > most {
            long = true;
            into.clear();
        }
        if !long {
            into.extend_from_slice(chunk);
        }
        let used = chunk.len() + usize::from(end.is_some());
        reader.consume(used);
        if end.is_some() {
            return Ok(Some(!long));
        }
    }
}

/// A broker for the tests: `/bin/sh` for its process (its output, its exit, its stdin), and a
/// server the test itself binds at each start's socket for its control connection.
#[cfg(test)]
pub(crate) mod fake {
    use super::*;
    use serde_json::Value;
    use std::io::Write;
    use std::os::unix::net::UnixListener;
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};

    pub const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    pub const KEY: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";

    /// What a server answers a line of connection `n` with, and whether it then ends that connection.
    pub type Reply = dyn Fn(usize, &Value) -> (Vec<Value>, bool) + Send + Sync;

    /// What the fake saw.
    #[derive(Clone, Default)]
    pub struct Seen {
        /// Each start's socket.
        pub sockets: Arc<Mutex<Vec<PathBuf>>>,
        /// The lines the shell forwarded.
        pub forwarded: Arc<Mutex<Vec<String>>>,
        /// Starts.
        pub spawned: Arc<AtomicUsize>,
        /// Seconds the clock is put forward.
        pub later: Arc<AtomicU64>,
        /// What each control connection said to the broker, by connection.
        pub heard: Arc<Mutex<Vec<(usize, Value)>>>,
    }

    impl Seen {
        pub fn spawned(&self) -> usize {
            self.spawned.load(Ordering::SeqCst)
        }
        pub fn heard(&self) -> Vec<(usize, Value)> {
            self.heard.lock().unwrap().clone()
        }
    }

    /// A pairing in `data`, as far as the shell reads one (its name).
    pub fn pair(data: &Path) {
        let computers = data.join("connect/computers");
        std::fs::create_dir_all(&computers).unwrap();
        std::fs::write(computers.join(format!("{KEY}.json")), "{}").unwrap();
    }

    pub fn unpair(data: &Path) {
        std::fs::remove_file(data.join("connect/computers").join(format!("{KEY}.json"))).unwrap();
    }

    /// The script of a broker that says a line, its ready line twice, another line, and lives until
    /// its stdin ends.
    pub fn ready_script() -> String {
        format!("printf '%s\\n' 'broker: up'; printf '%s\\n' 'cadrega-broker-ready {{\"control\":{{\"token\":\"{TOKEN}\"}}}}'; printf '%s\\n' 'cadrega-broker-ready {{\"control\":{{\"token\":\"{TOKEN}\"}}}}'; printf '%s\\n' 'broker: still'; exec cat >/dev/null")
    }

    pub fn launch(data: &Path, script: String, reply: Option<Arc<Reply>>) -> (Launch, Seen) {
        let seen = Seen::default();
        let base = Instant::now();
        let (sockets, spawned, heard, later, forwarded) = (seen.sockets.clone(), seen.spawned.clone(), seen.heard.clone(), seen.later.clone(), seen.forwarded.clone());
        let launch = Launch {
            command: Box::new(move |socket| {
                sockets.lock().unwrap().push(socket.to_path_buf());
                spawned.fetch_add(1, Ordering::SeqCst);
                if let Some(reply) = reply.clone() {
                    serve(UnixListener::bind(socket).unwrap(), heard.clone(), reply);
                }
                let mut command = Command::new("/bin/sh");
                command.arg("-c").arg(&script);
                command
            }),
            data: data.to_path_buf(),
            forward: Box::new(move |line| forwarded.lock().unwrap().push(String::from_utf8_lossy(line).into_owned())),
            now: Box::new(move || base + Duration::from_secs(later.load(Ordering::SeqCst))),
        };
        (launch, seen)
    }

    /// The control socket served from the test, one thread per connection.
    fn serve(listener: UnixListener, heard: Arc<Mutex<Vec<(usize, Value)>>>, reply: Arc<Reply>) {
        std::thread::spawn(move || {
            for (n, stream) in listener.incoming().enumerate() {
                let Ok(mut stream) = stream else { return };
                let (heard, reply) = (heard.clone(), reply.clone());
                std::thread::spawn(move || {
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut line = String::new();
                    while reader.read_line(&mut line).is_ok_and(|read| read > 0) {
                        let value: Value = serde_json::from_str(&line).unwrap();
                        line.clear();
                        heard.lock().unwrap().push((n, value.clone()));
                        let (lines, close) = reply(n, &value);
                        for out in lines {
                            let _ = stream.write_all(format!("{out}\n").as_bytes());
                        }
                        if close {
                            let _ = stream.shutdown(std::net::Shutdown::Both);
                            return;
                        }
                    }
                });
            }
        });
    }

    /// The next thing said, within `within`.
    pub fn next(rx: &mut super::super::mailbox::Mail, within: Duration) -> Option<Said> {
        let until = Instant::now() + within;
        loop {
            match rx.pop() {
                Some((said, _)) => return Some(said),
                None if Instant::now() >= until => return None,
                None => std::thread::sleep(Duration::from_millis(10)),
            }
        }
    }

    /// Everything said until `done` holds of what was said, within five seconds.
    pub fn until(rx: &mut super::super::mailbox::Mail, done: impl Fn(&[Said]) -> bool) -> Vec<Said> {
        let until = Instant::now() + Duration::from_secs(5);
        let mut said = Vec::new();
        while !done(&said) {
            let left = until.saturating_duration_since(Instant::now());
            match next(rx, left) {
                Some(one) => said.push(one),
                None => panic!("not said within five seconds; said: {said:?}"),
            }
        }
        said
    }

    pub fn generation(n: u64) -> Value {
        serde_json::json!({ "start": "00112233aabbccdd", "n": n })
    }

    pub fn computers() -> Value {
        serde_json::json!({ "type": "computers", "list": [{
            "computer": KEY, "name": "Mac-mini", "incarnation": "1:2:3",
            "status": { "reach": { "state": "reachable" }, "access": { "state": "ok" }, "version": { "state": "same", "here": "1" } },
        }] })
    }

    pub fn catalog(n: u64, ids: &[&str]) -> Value {
        let rows: Vec<Value> = ids.iter().map(|id| serde_json::json!({ "id": id, "title": id, "cwd": "/w", "provider": "codex", "state": "idle", "updatedAt": 1, "waiting": false })).collect();
        serde_json::json!({ "type": "catalog", "computer": KEY, "incarnation": "1:2:3", "generation": generation(n), "live": true, "total": rows.len(), "rows": rows })
    }
}

#[cfg(test)]
mod tests {
    use super::fake::*;
    use super::*;
    use crate::broker::process::Scratch;
    use serde_json::{Value, json};

    fn said_stopped(said: &[Said]) -> bool {
        said.iter().any(|s| matches!(s, Said::Stopped { .. }))
    }

    // The process path, with a fake broker: started for a pairing, attached with its token, its
    // ready line never forwarded, attached again when its connection ends, ended when nothing is
    // paired, and a fresh socket at each start, whose name goes once the start has ended.
    #[test]
    fn a_broker_is_started_for_a_pairing_and_attached_by_its_token() {
        let data = Scratch::new("attach");
        pair(&data.0);
        let reply: Arc<Reply> = Arc::new(|n, line| match (n, line["type"].as_str()) {
            (0, Some("directory.watch")) => (vec![json!({ "type": "welcome" }), computers(), catalog(0, &["c1"])], true),
            (_, Some("directory.watch")) => (vec![json!({ "type": "welcome" })], false),
            _ => (vec![], false),
        });
        let (launch, seen) = launch(&data.0, ready_script(), Some(reply));
        let (tx, mut rx) = super::super::mailbox::mailbox();
        let supervisor = Supervisor::new(launch, tx);
        supervisor.reconcile();
        let said = until(&mut rx, |said| said.iter().any(|s| matches!(s, Said::Frame { attachment: 2, .. })));
        let kinds: Vec<String> = said
            .iter()
            .map(|s| match s {
                Said::Attached { attachment } => format!("attached {attachment}"),
                Said::Frame { attachment, frame } => format!("frame {attachment} {}", match frame {
                    FromBroker::Welcome { .. } => "welcome",
                    FromBroker::Computers { .. } => "computers",
                    FromBroker::Catalog(_) => "catalog",
                    _ => "other",
                }),
                Said::Detached { attachment } => format!("detached {attachment}"),
                Said::Stopped { paired } => format!("stopped {paired}"),
                Said::Resync { attachment } => format!("resync {attachment}"),
            })
            .collect();
        assert_eq!(kinds, ["attached 1", "frame 1 welcome", "frame 1 computers", "frame 1 catalog", "detached 1", "attached 2", "frame 2 welcome"]);
        // Each connection: the token first, then the watch.
        let heard = seen.heard();
        for n in [0, 1] {
            let lines: Vec<&Value> = heard.iter().filter(|(c, _)| *c == n).map(|(_, v)| v).collect();
            assert_eq!(lines, [&json!({ "type": "hello", "token": TOKEN }), &json!({ "type": "directory.watch" })]);
        }
        // Its ready lines are the shell's alone.
        assert_eq!(*seen.forwarded.lock().unwrap(), ["broker: up", "broker: still"]);
        let first = supervisor.socket().unwrap();
        assert_eq!(first.parent(), crate::installation::run_folder().ok());
        // Nothing paired: its stdin closed, it ends, and nothing starts.
        unpair(&data.0);
        supervisor.reconcile();
        let said = until(&mut rx, said_stopped);
        assert!(matches!(said.last(), Some(Said::Stopped { paired: false })), "{said:?}");
        assert!(supervisor.socket().is_none());
        assert!(!first.exists(), "its socket's name went with it");
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(seen.spawned(), 1);
        // Paired again: a new start, on a new socket.
        pair(&data.0);
        supervisor.reconcile();
        until(&mut rx, |said| said.iter().any(|s| matches!(s, Said::Frame { .. })));
        let second = supervisor.socket().unwrap();
        assert_ne!(first, second);
        assert_eq!(second.parent(), first.parent());
        assert_eq!(*seen.sockets.lock().unwrap(), [first, second.clone()]);
        // The shell goes: the broker with it, and its socket's name.
        drop(supervisor);
        assert!(!second.exists());
    }

    #[test]
    fn a_broker_that_keeps_failing_starts_three_times_a_minute() {
        let data = Scratch::new("failing");
        pair(&data.0);
        let (launch, seen) = launch(&data.0, "exit 3".into(), None);
        let (tx, mut rx) = super::super::mailbox::mailbox();
        let supervisor = Supervisor::new(launch, tx);
        supervisor.reconcile();
        let said = until(&mut rx, said_stopped);
        assert!(matches!(said.as_slice(), [Said::Stopped { paired: true }]), "{said:?}");
        assert_eq!(seen.spawned(), 3);
        std::thread::sleep(Duration::from_millis(500));
        supervisor.reconcile();
        assert_eq!(seen.spawned(), 3, "not again within the minute, even when asked");
        // A minute on: three more.
        seen.later.store(61, std::sync::atomic::Ordering::SeqCst);
        supervisor.reconcile();
        until(&mut rx, said_stopped);
        assert_eq!(seen.spawned(), 6);
    }

    #[test]
    fn a_clean_exit_waits_for_the_next_reconcile() {
        let data = Scratch::new("clean");
        pair(&data.0);
        let (launch, seen) = launch(&data.0, "exit 0".into(), None);
        let (tx, mut rx) = super::super::mailbox::mailbox();
        let supervisor = Supervisor::new(launch, tx);
        supervisor.reconcile();
        let said = until(&mut rx, said_stopped);
        assert!(matches!(said.as_slice(), [Said::Stopped { paired: true }]), "{said:?}");
        std::thread::sleep(Duration::from_millis(500));
        assert_eq!(seen.spawned(), 1);
        supervisor.reconcile();
        until(&mut rx, said_stopped);
        assert_eq!(seen.spawned(), 2);
    }

    #[test]
    fn a_broker_whose_socket_or_ready_line_fails_is_ended() {
        for script in [
            // A ready line, and nobody at the socket.
            ready_script(),
            // A ready line that is not one: never forwarded either.
            "printf '%s\\n' 'cadrega-broker-ready {\"control\":{}}'; exec cat >/dev/null".to_owned(),
        ] {
            let data = Scratch::new("unanswered");
            pair(&data.0);
            let (launch, seen) = launch(&data.0, script, None);
            let (tx, mut rx) = super::super::mailbox::mailbox();
            let supervisor = Supervisor::new(launch, tx);
            supervisor.reconcile();
            let said = until(&mut rx, said_stopped);
            assert!(matches!(said.as_slice(), [Said::Stopped { paired: true }]), "{said:?}");
            assert!(seen.forwarded.lock().unwrap().iter().all(|line| !line.contains("cadrega-broker-ready")));
            assert_eq!(seen.spawned(), 1);
        }
    }

    #[test]
    fn lines_are_whole_or_nothing() {
        let mut line = Vec::new();
        let mut reader = BufReader::new("one\ntoo long here\nthree\npartial".as_bytes());
        assert_eq!(read_line(&mut reader, 8, &mut line).unwrap(), Some(true));
        assert_eq!(line, b"one");
        assert_eq!(read_line(&mut reader, 8, &mut line).unwrap(), Some(false));
        assert!(line.is_empty());
        assert_eq!(read_line(&mut reader, 8, &mut line).unwrap(), Some(true));
        assert_eq!(line, b"three");
        assert_eq!(read_line(&mut reader, 8, &mut line).unwrap(), None, "a last line without its newline is none");
        // Past the bound in small reads too.
        let mut reader = BufReader::with_capacity(2, "abcdefghij\nok\n".as_bytes());
        assert_eq!(read_line(&mut reader, 4, &mut line).unwrap(), Some(false));
        assert_eq!(read_line(&mut reader, 4, &mut line).unwrap(), Some(true));
        assert_eq!(line, b"ok");
    }
}
