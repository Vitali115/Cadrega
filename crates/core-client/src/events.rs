//! The core's live events: `GET /events`, a stream of `data: <Push>` frames with no names or
//! ids, and `: connected` and `: heartbeat` comments (every 15 s). A connection reads one
//! conversation's item and turn events, and what every window gets (chats, approvals, the
//! Bots' pulses…); conversation "" is none. Reading another conversation means opening
//! another connection.
//!
//! The core keeps no backlog: what it pushes while nobody is connected is gone. So, as the
//! web transport does, a stream that comes back after a break says `Reset` right after it
//! opens, and whoever keeps state reads it again (bootstrap). A switch to another
//! conversation is not a break.
//!
//! The connection is a socket of our own rather than the HTTP client's: switching or stopping
//! closes it from the caller's thread at once, instead of waiting up to a heartbeat for the
//! reading thread to notice.
use crate::client::Endpoint;
use crate::error::Error;
use crate::push::Push;
use crate::inbox::{Events, Sender, StreamBound};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Shutdown, SocketAddr, TcpStream};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

/// Waits between attempts: short at first, as a core restarting is back in a moment.
const FIRST_RETRY: Duration = Duration::from_millis(250);
const LAST_RETRY: Duration = Duration::from_secs(5);
/// Three missed heartbeats: the core is gone, or the connection is dead without saying so.
const SILENCE: Duration = Duration::from_secs(45);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

// `Push` is large and travels by value as it always has: boxing it would change the public type.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone)]
pub enum StreamEvent {
    /// The stream is open on this conversation ("" for none): what the core pushes from now
    /// on arrives. The moment to read a conversation's page after `watch`.
    Opened { conversation_id: String },
    /// A push of the core, or `Push::Reset` right after an `Opened` that follows a break.
    Push(Push),
    /// The connection could not open, or broke. It opens again by itself, soon at first,
    /// then every few seconds; `Error::Unauthorized` means the core has another token now.
    Lost(Error),
}

/// One live connection to the core, kept open by a thread of its own. Dropping it closes it.
pub struct EventStream {
    shared: Arc<Shared>,
}

struct Shared {
    endpoint: Endpoint,
    client_id: String,
    wanted: Mutex<Wanted>,
    wake: Condvar,
}

struct Wanted {
    conversation_id: String,
    /// Moves at every switch: a connection of an older one is no longer wanted.
    generation: u64,
    /// The socket being read, to close it from another thread.
    socket: Option<TcpStream>,
    stopped: bool,
}

impl EventStream {
    /// `bound`: what it holds for its reader at most (inbox.rs); none, everything.
    pub(crate) fn open(endpoint: Endpoint, client_id: String, conversation_id: &str, bound: Option<StreamBound>) -> (EventStream, Events) {
        let (sender, receiver) = crate::inbox::channel(bound);
        let shared = Arc::new(Shared {
            endpoint,
            client_id,
            wanted: Mutex::new(Wanted { conversation_id: conversation_id.to_owned(), generation: 0, socket: None, stopped: false }),
            wake: Condvar::new(),
        });
        let reader = shared.clone();
        std::thread::Builder::new()
            .name("core-events".into())
            .spawn(move || run(&reader, &sender))
            .expect("a thread for the core's events");
        (EventStream { shared }, receiver)
    }

    /// Reads another conversation ("" for none): the connection is closed and opened again
    /// for it, and `Opened` says when its events flow. The same conversation changes nothing.
    pub fn watch(&self, conversation_id: &str) {
        let mut wanted = self.shared.lock();
        if wanted.stopped || wanted.conversation_id == conversation_id {
            return;
        }
        wanted.conversation_id = conversation_id.to_owned();
        wanted.generation += 1;
        if let Some(socket) = wanted.socket.take() {
            let _ = socket.shutdown(Shutdown::Both);
        }
        self.shared.wake.notify_all();
    }

    /// The conversation the stream reads, or is opening for.
    pub fn conversation_id(&self) -> String {
        self.shared.lock().conversation_id.clone()
    }

    /// Closes the connection for good; the channel ends.
    pub fn stop(&self) {
        self.shared.stop();
    }
}

impl Drop for EventStream {
    fn drop(&mut self) {
        self.stop();
    }
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, Wanted> {
        self.wanted.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn stop(&self) {
        let mut wanted = self.lock();
        wanted.stopped = true;
        if let Some(socket) = wanted.socket.take() {
            let _ = socket.shutdown(Shutdown::Both);
        }
        self.wake.notify_all();
    }

    /// Keeps the socket where `watch` and `stop` can close it, unless it is no longer wanted.
    fn hold(&self, generation: u64, socket: TcpStream) -> bool {
        let mut wanted = self.lock();
        if wanted.stopped || wanted.generation != generation {
            return false;
        }
        wanted.socket = Some(socket);
        true
    }

    fn forget(&self, generation: u64) {
        let mut wanted = self.lock();
        if wanted.generation == generation {
            wanted.socket = None;
        }
    }

    /// A switch or a stop came after this connection was asked for.
    fn superseded(&self, generation: u64) -> bool {
        let wanted = self.lock();
        wanted.stopped || wanted.generation != generation
    }

    /// Waits before the next attempt, unless the stream is switched or stopped meanwhile.
    fn pause(&self, generation: u64, delay: Duration) {
        let wanted = self.lock();
        let _ = self.wake.wait_timeout_while(wanted, delay, |w| !w.stopped && w.generation == generation);
    }
}

/// How a connection ended.
enum End {
    /// It broke, or never opened.
    Lost(Error),
    /// Nobody reads the channel any more.
    Gone,
}

fn run(shared: &Shared, sender: &Sender) {
    let deliver = |event: StreamEvent| sender.deliver(event, 0);
    let mut retry = FIRST_RETRY;
    // An open connection broke: what was pushed meanwhile is lost, and the next open says so.
    let mut missed = false;
    loop {
        let (conversation_id, generation) = {
            let wanted = shared.lock();
            if wanted.stopped {
                return;
            }
            (wanted.conversation_id.clone(), wanted.generation)
        };
        let mut opened = false;
        let end = match connect(shared, &conversation_id, generation) {
            Err(error) => End::Lost(error),
            Ok(stream) => {
                opened = true;
                retry = FIRST_RETRY;
                let reset = std::mem::take(&mut missed);
                if !deliver(StreamEvent::Opened { conversation_id }) || (reset && !deliver(StreamEvent::Push(Push::Reset))) {
                    End::Gone
                } else {
                    frames(stream, sender.frame_bound(), |push, bytes| sender.deliver(StreamEvent::Push(push), bytes), || sender.overflowed(), || shared.superseded(generation))
                }
            }
        };
        shared.forget(generation);
        match end {
            End::Gone => return shared.stop(),
            // Closed on purpose, by a switch or a stop: nothing was lost.
            End::Lost(_) if shared.superseded(generation) => continue,
            End::Lost(error) => {
                missed |= opened;
                if !deliver(StreamEvent::Lost(error)) {
                    return shared.stop();
                }
            }
        }
        shared.pause(generation, retry);
        retry = (retry * 2).min(LAST_RETRY);
    }
}

/// Opens `/events` and reads up to the body: the stream is open when the core has answered 200.
fn connect(shared: &Shared, conversation_id: &str, generation: u64) -> Result<BufReader<Body>, Error> {
    let endpoint = &shared.endpoint;
    let socket = TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], endpoint.port())), CONNECT_TIMEOUT)?;
    if !shared.hold(generation, socket.try_clone()?) {
        return Err(Error::Closed);
    }
    socket.set_read_timeout(Some(SILENCE))?;
    socket.set_nodelay(true)?;
    let request = format!(
        "GET /events?conversationId={}&client={} HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {}\r\nAccept: text/event-stream\r\nCache-Control: no-store\r\n\r\n",
        encode(conversation_id),
        encode(&shared.client_id),
        endpoint.host(),
        endpoint.token(),
    );
    (&socket).write_all(request.as_bytes())?;
    let (status, mut body) = response_body(socket)?;
    if status != 200 {
        let mut text = String::new();
        let _ = (&mut body).take(64 * 1024).read_to_string(&mut text);
        return Err(Error::from_status(status, &text));
    }
    // On Windows, shutdown() on a duplicated handle does not wake a blocked recv(); poll briefly on the reading socket itself so watch()/stop() react promptly.
    #[cfg(windows)]
    let _ = body.reader.get_ref().set_read_timeout(Some(Duration::from_millis(200)));
    Ok(BufReader::new(body))
}

/// Decode the Core's length-delimited or chunked HTTP response.
pub(crate) fn response_body(socket: TcpStream) -> io::Result<(u16, Body)> {
    let mut reader = BufReader::new(socket);
    let (status, framing) = head(&mut reader)?;
    Ok((status, Body::new(reader, framing)))
}

/// How the body's end is known.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Framing {
    Chunked,
    Length(u64),
    Close,
}

/// The status line and the headers that say how the body is framed.
fn head(reader: &mut impl BufRead) -> io::Result<(u16, Framing)> {
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let status = line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| io::Error::other(format!("not an HTTP answer: «{}»", line.trim())))?;
    let mut framing = Framing::Close;
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the answer ended in its headers"));
        }
        let header = line.trim_end();
        if header.is_empty() {
            return Ok((status, framing));
        }
        let Some((name, value)) = header.split_once(':') else { continue };
        let value = value.trim();
        if name.eq_ignore_ascii_case("transfer-encoding") && value.to_ascii_lowercase().contains("chunked") {
            framing = Framing::Chunked;
        } else if name.eq_ignore_ascii_case("content-length") && framing != Framing::Chunked {
            framing = value.parse().map(Framing::Length).unwrap_or(Framing::Close);
        }
    }
}

/// The body of an HTTP/1.1 answer, whatever its framing. Node sends a stream chunked.
pub(crate) struct Body {
    reader: BufReader<TcpStream>,
    framing: Framing,
    /// What is left of the current chunk, or of the whole body for `Length`.
    left: u64,
    done: bool,
}

impl Body {
    fn new(reader: BufReader<TcpStream>, framing: Framing) -> Body {
        let left = if let Framing::Length(length) = framing { length } else { 0 };
        Body { reader, framing, left, done: framing == Framing::Length(0) }
    }
}

impl Read for Body {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self.framing {
            Framing::Close => self.reader.read(buf),
            Framing::Length(_) if self.done => Ok(0),
            Framing::Length(_) => {
                let n = read_part(&mut self.reader, buf, &mut self.left)?;
                self.done = self.left == 0;
                Ok(n)
            }
            Framing::Chunked => read_chunked(&mut self.reader, buf, &mut self.left, &mut self.done),
        }
    }
}

/// Up to `left` bytes of what the reader holds.
fn read_part(reader: &mut impl BufRead, buf: &mut [u8], left: &mut u64) -> io::Result<usize> {
    let most = buf.len().min(usize::try_from(*left).unwrap_or(usize::MAX));
    let n = reader.read(&mut buf[..most])?;
    if n == 0 && most > 0 {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    *left -= n as u64;
    Ok(n)
}

/// `<size in hex>\r\n<data>\r\n`, until a chunk of size 0 and its trailers.
fn read_chunked(reader: &mut impl BufRead, buf: &mut [u8], left: &mut u64, done: &mut bool) -> io::Result<usize> {
    if *done || buf.is_empty() {
        return Ok(0);
    }
    if *left == 0 {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        let size = line.trim().split(';').next().unwrap_or_default().trim();
        *left = u64::from_str_radix(size, 16).map_err(|_| io::Error::new(io::ErrorKind::InvalidData, format!("bad chunk size «{size}»")))?;
        if *left == 0 {
            *done = true;
            loop {
                line.clear();
                if reader.read_line(&mut line)? == 0 || line.trim().is_empty() {
                    return Ok(0);
                }
            }
        }
    }
    let n = read_part(reader, buf, left)?;
    if *left == 0 {
        let mut end = [0u8; 2];
        reader.read_exact(&mut end)?;
    }
    Ok(n)
}

/// Reads frames until the connection ends, handing each push over; `deliver` says whether
/// anyone still listens.
/// The pushes of one connection, each with its frame's size; a frame past `most` bytes is not read
/// into memory: `overflowed` says it (a `Reset` stands for it, inbox.rs).
fn frames(mut reader: impl BufRead, most: Option<usize>, mut deliver: impl FnMut(Push, usize) -> bool, mut overflowed: impl FnMut() -> bool, superseded: impl Fn() -> bool) -> End {
    let mut line = Vec::new();
    let mut data = String::new();
    let mut too_large = false;
    let mut last_activity = std::time::Instant::now();
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) => return End::Lost(Error::Connection("the core closed the stream".into())),
            Ok(_) => {
                last_activity = std::time::Instant::now();
            }
            Err(error) if matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut) => {
                if superseded() {
                    return End::Lost(Error::Closed);
                }
                if cfg!(windows) && last_activity.elapsed() < SILENCE {
                    continue;
                }
                return End::Lost(Error::Connection(format!("no word from the core for {} s", SILENCE.as_secs())));
            }
            Err(error) => return End::Lost(error.into()),
        }
        let text = line.strip_suffix(b"\n").unwrap_or(&line);
        let text = text.strip_suffix(b"\r").unwrap_or(text);
        if text.is_empty() {
            // The end of a frame.
            if std::mem::take(&mut too_large) {
                data.clear();
                if !overflowed() {
                    return End::Gone;
                }
                continue;
            }
            let bytes = data.len();
            if !data.is_empty() && !deliver(Push::from_json(&std::mem::take(&mut data)), bytes) {
                return End::Gone;
            }
            continue;
        }
        // `: connected`, `: heartbeat`.
        if text.starts_with(b":") {
            continue;
        }
        let text = String::from_utf8_lossy(text);
        let (field, value) = text.split_once(':').unwrap_or((&text, ""));
        if field == "data" && !too_large {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(value.strip_prefix(' ').unwrap_or(value));
            if most.is_some_and(|most| data.len() > most) {
                too_large = true;
                data = String::new();
            }
        }
    }
}

/// A query value, percent-encoded.
pub(crate) fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::StreamExt;
    use futures::executor::block_on;
    use std::io::Cursor;
    use std::net::TcpListener;
    use std::sync::mpsc;
    use std::time::Instant;

    fn chunked(parts: &[&str]) -> Vec<u8> {
        let mut out = Vec::new();
        for part in parts {
            out.extend(format!("{:x}\r\n{part}\r\n", part.len()).bytes());
        }
        out.extend(b"0\r\n\r\n");
        out
    }

    #[test]
    fn chunks_join_into_the_stream_they_cut() {
        let bytes = chunked(&[": connected\n\nda", "ta: {\"type\":\"reset\"}\n", "\n"]);
        let mut reader = Cursor::new(bytes);
        let (mut left, mut done, mut out) = (0, false, Vec::new());
        let mut buf = [0u8; 7];
        loop {
            let n = read_chunked(&mut reader, &mut buf, &mut left, &mut done).unwrap();
            if n == 0 {
                break;
            }
            out.extend_from_slice(&buf[..n]);
        }
        assert_eq!(String::from_utf8(out).unwrap(), ": connected\n\ndata: {\"type\":\"reset\"}\n\n");
    }

    #[test]
    fn frames_skip_comments_and_join_data_lines() {
        let stream = ": connected\n\ndata: {\"type\":\"approvals\",\"approvals\":[]}\r\n\r\n: heartbeat\n\ndata: {\"type\":\n\ndata:  {\"type\":\"reset\"}\n\n";
        let mut pushes = Vec::new();
        let end = frames(Cursor::new(stream), None, |push, _| {
            pushes.push(push);
            true
        }, || true, || false);
        assert!(matches!(end, End::Lost(Error::Connection(_))));
        assert!(matches!(&pushes[0], Push::Approvals(list) if list.is_empty()));
        // A frame that is not JSON is kept, not dropped in silence.
        assert!(matches!(&pushes[1], Push::Unreadable { .. }));
        assert!(matches!(&pushes[2], Push::Reset));
        assert_eq!(pushes.len(), 3);
    }

    #[test]
    fn query_values_are_encoded() {
        assert_eq!(encode("a b/ü"), "a%20b%2F%C3%BC");
        assert_eq!(encode("3f0c-9a_~."), "3f0c-9a_~.");
    }

    /// A core that answers each connection with `frames`, then holds it open or closes it,
    /// and reports the request lines it read.
    fn fake_core(token: &'static str, script: Vec<(Vec<String>, bool)>) -> (Endpoint, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (requests, seen) = mpsc::channel();
        std::thread::spawn(move || {
            let mut held = Vec::new();
            for (frames, hold) in script {
                let (mut socket, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let mut request = String::new();
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line.trim().is_empty() {
                        break;
                    }
                    request.push_str(&line);
                }
                let _ = requests.send(request);
                let mut answer = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n".to_vec();
                for frame in frames {
                    answer.extend(format!("{:x}\r\n{frame}\r\n", frame.len()).bytes());
                }
                socket.write_all(&answer).unwrap();
                if hold {
                    held.push(socket);
                }
            }
            std::thread::sleep(Duration::from_secs(5));
            drop(held);
        });
        (Endpoint::new(&format!("http://127.0.0.1:{port}"), token).unwrap(), seen)
    }

    fn next(receiver: &mut Events) -> StreamEvent {
        block_on(receiver.next()).expect("an event")
    }

    #[test]
    fn a_stream_back_after_a_break_says_reset() {
        let connected = || ": connected\n\n".to_string();
        let approvals = "data: {\"type\":\"approvals\",\"approvals\":[]}\n\n".to_string();
        let (endpoint, seen) = fake_core("secret", vec![(vec![connected(), approvals], false), (vec![connected()], true)]);
        let (stream, mut events) = EventStream::open(endpoint.clone(), "client-1".into(), "", None);
        assert!(matches!(next(&mut events), StreamEvent::Opened { conversation_id } if conversation_id.is_empty()));
        assert!(matches!(next(&mut events), StreamEvent::Push(Push::Approvals(_))));
        assert!(matches!(next(&mut events), StreamEvent::Lost(Error::Connection(_))));
        assert!(matches!(next(&mut events), StreamEvent::Opened { .. }));
        assert!(matches!(next(&mut events), StreamEvent::Push(Push::Reset)));
        let request = seen.recv().unwrap();
        assert!(request.starts_with("GET /events?conversationId=&client=client-1 HTTP/1.1\r\n"), "{request}");
        assert!(request.contains(&format!("Host: 127.0.0.1:{}\r\n", endpoint.port())));
        assert!(request.contains("Authorization: Bearer secret\r\n"));
        drop(stream);
        assert!(block_on(events.next()).is_none());
    }

    #[test]
    fn a_client_with_a_given_id_watches_under_that_id() {
        // A broker's door admits only the id it gave with the lease (Client::with_id).
        let (endpoint, seen) = fake_core("t", vec![(vec![": connected\n\n".to_string()], true)]);
        let client = crate::Client::with_id(endpoint, "lease-abababababababababababababababab".into());
        assert_eq!(client.client_id(), "lease-abababababababababababababababab");
        let (stream, mut events) = client.events("");
        assert!(matches!(next(&mut events), StreamEvent::Opened { .. }));
        assert!(seen.recv().unwrap().starts_with("GET /events?conversationId=&client=lease-abababababababababababababababab "));
        stream.stop();
    }

    /// Astra's review of S1, 2: a bounded stream whose reader is slow keeps what says the
    /// connection, and one `Reset` for the pushes it could not hold; a frame past the byte bound is
    /// never read into memory and a `Reset` stands for it.
    #[test]
    fn a_slow_reader_of_a_bounded_stream_gets_one_reset_for_what_was_dropped() {
        let approvals = || "data: {\"type\":\"approvals\",\"approvals\":[]}\n\n".to_string();
        let mut frames = vec![": connected\n\n".to_string()];
        frames.extend((0..50).map(|_| approvals()));
        let (endpoint, _seen) = fake_core("t", vec![(frames, true)]);
        let bound = crate::inbox::StreamBound { pushes: 5, bytes: 1 << 20 };
        let (stream, mut events) = EventStream::open(endpoint, "lease-x".into(), "", Some(bound));
        // Nobody reads while the core pushes.
        std::thread::sleep(Duration::from_millis(400));
        assert!(matches!(next(&mut events), StreamEvent::Opened { .. }));
        let mut resets = 0;
        let mut held = 0;
        while let Ok(Some(event)) = events.try_next_now() {
            match event {
                StreamEvent::Push(Push::Reset) => resets += 1,
                StreamEvent::Push(_) => held += 1,
                _ => {}
            }
        }
        assert_eq!(resets, 1, "one reset for all that was dropped");
        assert!(held <= 5, "{held} pushes held");
        assert!(events.overflows() >= 1);
        stream.stop();
        // A frame larger than the byte bound: never read whole; a reset stands for it.
        let big = format!("data: {{\"type\":\"approvals\",\"approvals\":[],\"pad\":\"{}\"}}\n\n", "x".repeat(4096));
        let (endpoint, _seen) = fake_core("t", vec![(vec![": connected\n\n".to_string(), big, approvals()], true)]);
        let (stream, mut events) = EventStream::open(endpoint, "lease-y".into(), "", Some(crate::inbox::StreamBound { pushes: 100, bytes: 1024 }));
        assert!(matches!(next(&mut events), StreamEvent::Opened { .. }));
        assert!(matches!(next(&mut events), StreamEvent::Push(Push::Reset)));
        assert!(matches!(next(&mut events), StreamEvent::Push(Push::Approvals(_))));
        stream.stop();
    }

    #[test]
    fn a_switch_reopens_at_once_without_reset() {
        let connected = || vec![": connected\n\n".to_string()];
        let (endpoint, seen) = fake_core("t", vec![(connected(), true), (connected(), true)]);
        let (stream, mut events) = EventStream::open(endpoint, "c".into(), "", None);
        assert!(matches!(next(&mut events), StreamEvent::Opened { .. }));
        let started = Instant::now();
        stream.watch("3f0c-chat");
        assert!(matches!(next(&mut events), StreamEvent::Opened { conversation_id } if conversation_id == "3f0c-chat"));
        // Closed from here, not left to the next heartbeat.
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(stream.conversation_id(), "3f0c-chat");
        seen.recv().unwrap();
        assert!(seen.recv().unwrap().starts_with("GET /events?conversationId=3f0c-chat&client=c "));
        stream.stop();
        assert!(block_on(events.next()).is_none());
    }
}
