//! `cadrega-history`: how an agent reads Cadrega's history (docs/cronologia.md).
//!
//! A pipe and nothing else. The command line goes to the core as it was typed; the core parses
//! it, checks what this session may read, reads, masks secrets and formats, and its text comes
//! back as it is: one place decides, whichever provider or platform asks. This side only knows
//! where the core is (`CADREGA_HISTORY_URL`, plain HTTP on this computer) and the session's
//! key (`CADREGA_HISTORY_TOKEN`), both set by the core for the session.
//!
//! Nothing but std, so it starts in a few milliseconds on Mac, Windows and Linux. The Node
//! script it replaces started Electron as Node at every call: about 90 ms and 79 MB.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::process::ExitCode;
use std::time::Duration;

/// The longest a call waits: a search by meaning falls back to words at 25 s in the core.
const TIMEOUT: Duration = Duration::from_secs(30);
/// Bigger than any answer: 50 rows of excerpts, or one page of a record.
const MAX_ANSWER: usize = 64 * 1024 * 1024;

fn main() -> ExitCode {
    // A command line that is not UTF-8 (rare, a path on Windows or Linux) still goes, its bad
    // bytes replaced: the core answers what it reads.
    let argv: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    let url = std::env::var("CADREGA_HISTORY_URL").unwrap_or_default();
    let token = std::env::var("CADREGA_HISTORY_TOKEN").unwrap_or_default();
    if url.is_empty() || token.is_empty() {
        eprintln!("Run cadrega-history from a Cadrega provider session");
        return ExitCode::FAILURE;
    }
    match ask(&url, &token, &argv) {
        Ok(Answer { ok: true, text }) => {
            print(&mut std::io::stdout(), &text);
            ExitCode::SUCCESS
        }
        Ok(Answer { ok: false, text }) => {
            print(&mut std::io::stderr(), &text);
            ExitCode::FAILURE
        }
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

/// The text and a line ending, as the Node script's `console.log` wrote it.
fn print(out: &mut impl Write, text: &str) {
    let _ = out.write_all(text.as_bytes());
    if !text.ends_with('\n') {
        let _ = out.write_all(b"\n");
    }
    let _ = out.flush();
}

#[derive(Debug, PartialEq)]
struct Answer {
    ok: bool,
    text: String,
}

fn ask(url: &str, token: &str, argv: &[String]) -> Result<Answer, String> {
    let (host, port, path) = parse_url(url)?;
    let body = request_body(argv);
    let address = (host.as_str(), port).to_socket_addrs().map_err(|e| format!("Cadrega is not reachable at {host}:{port}: {e}"))?.next().ok_or_else(|| format!("Cadrega is not reachable at {host}:{port}"))?;
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_secs(5)).map_err(|e| format!("Cadrega is not reachable ({e}). Is the app open?"))?;
    stream.set_read_timeout(Some(TIMEOUT)).ok();
    stream.set_write_timeout(Some(TIMEOUT)).ok();
    let head = format!(
        "POST {path} HTTP/1.1\r\nHost: {host}:{port}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).and_then(|_| stream.write_all(body.as_bytes())).map_err(|e| format!("Could not ask Cadrega: {e}"))?;
    let raw = read_answer(&mut stream).map_err(|e| if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut { "Cadrega took longer than 30 s to answer".to_string() } else { format!("Could not read Cadrega's answer: {e}") })?;
    parse_response(&raw)
}

/// The whole answer and no more: up to its Content-Length, or its last chunk, or the end of
/// the connection; never waiting on a connection kept open after it.
fn read_answer(stream: &mut impl Read) -> std::io::Result<Vec<u8>> {
    let mut raw = Vec::new();
    let mut buf = [0u8; 16 * 1024];
    loop {
        if let Some(whole) = complete(&raw) {
            raw.truncate(whole);
            return Ok(raw);
        }
        let n = stream.read(&mut buf)?;
        if n == 0 || raw.len() + n > MAX_ANSWER {
            raw.extend_from_slice(&buf[..n.min(MAX_ANSWER.saturating_sub(raw.len()))]);
            return Ok(raw);
        }
        raw.extend_from_slice(&buf[..n]);
    }
}

/// How long the answer is, once what has come says so.
fn complete(raw: &[u8]) -> Option<usize> {
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n")? + 4;
    let head = String::from_utf8_lossy(&raw[..split]).to_ascii_lowercase();
    for line in head.split("\r\n") {
        if let Some(value) = line.strip_prefix("content-length:") {
            let length: usize = value.trim().parse().ok()?;
            return (raw.len() >= split + length).then_some(split + length);
        }
        if line.starts_with("transfer-encoding:") && line.contains("chunked") {
            let end = raw[split..].windows(5).position(|w| w == b"0\r\n\r\n")?;
            // The last chunk: a size of zero at the start of a line.
            let at = split + end;
            return (at == split || raw[at - 2..at] == *b"\r\n").then_some(at + 5);
        }
    }
    None
}

/// `http://127.0.0.1:PORT/history` into its host, port and path. Only plain HTTP: the core
/// listens on this computer alone.
fn parse_url(url: &str) -> Result<(String, u16, String), String> {
    let rest = url.strip_prefix("http://").ok_or_else(|| format!("Unexpected history address {url}"))?;
    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, "/"),
    };
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !h.ends_with(']') || h.starts_with('[') => (h, p.parse::<u16>().map_err(|_| format!("Unexpected history address {url}"))?),
        _ => (authority, 80),
    };
    let host = host.trim_start_matches('[').trim_end_matches(']');
    if host.is_empty() {
        return Err(format!("Unexpected history address {url}"));
    }
    Ok((host.to_string(), port, path.to_string()))
}

/// `{"argv":[...]}`: the words as typed, JSON strings.
fn request_body(argv: &[String]) -> String {
    let mut out = String::from("{\"argv\":[");
    for (i, arg) in argv.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        json_string(&mut out, arg);
    }
    out.push_str("]}");
    out
}

fn json_string(out: &mut String, text: &str) {
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// The status and the body. The core answers this command in plain text; what it refuses
/// before reading it (a session's key that is gone) is `{"error": "..."}`.
fn parse_response(raw: &[u8]) -> Result<Answer, String> {
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n").ok_or("Cadrega's answer was cut short")?;
    let head = String::from_utf8_lossy(&raw[..split]);
    let mut body = raw[split + 4..].to_vec();
    let mut lines = head.split("\r\n");
    let status: u16 = lines.next().and_then(|line| line.split_whitespace().nth(1)).and_then(|code| code.parse().ok()).ok_or("Cadrega's answer was not HTTP")?;
    let mut json = false;
    for line in lines {
        let Some((name, value)) = line.split_once(':') else { continue };
        let (name, value) = (name.trim().to_ascii_lowercase(), value.trim().to_ascii_lowercase());
        if name == "transfer-encoding" && value.contains("chunked") {
            body = unchunk(&body)?;
        } else if name == "content-type" && value.starts_with("application/json") {
            json = true;
        }
    }
    let text = String::from_utf8_lossy(&body).into_owned();
    let text = if json { json_error(&text).unwrap_or(text) } else { text };
    Ok(Answer { ok: status == 200, text })
}

/// A chunked body joined.
fn unchunk(mut body: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(body.len());
    loop {
        let line_end = body.windows(2).position(|w| w == b"\r\n").ok_or("Cadrega's answer was cut short")?;
        let size_text = String::from_utf8_lossy(&body[..line_end]);
        let size = usize::from_str_radix(size_text.split(';').next().unwrap_or("").trim(), 16).map_err(|_| "Cadrega's answer was garbled")?;
        body = &body[line_end + 2..];
        if size == 0 {
            return Ok(out);
        }
        if body.len() < size {
            return Err("Cadrega's answer was cut short".into());
        }
        out.extend_from_slice(&body[..size]);
        body = body.get(size + 2..).unwrap_or(&[]);
    }
}

/// The message of `{"error":"..."}`, if that is what the body is.
fn json_error(body: &str) -> Option<String> {
    let start = body.find("\"error\"")? + "\"error\"".len();
    let rest = body[start..].trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
    let mut out = String::new();
    let mut chars = rest.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => return Some(out),
            '\\' => match chars.next()? {
                'n' => out.push('\n'),
                't' => out.push('\t'),
                'r' => out.push('\r'),
                'b' => out.push('\u{8}'),
                'f' => out.push('\u{c}'),
                'u' => {
                    let code: String = chars.by_ref().take(4).collect();
                    let unit = u32::from_str_radix(&code, 16).ok()?;
                    // A pair of surrogates is one character; one alone is not text.
                    if (0xD800..0xDC00).contains(&unit) {
                        let low: String = chars.by_ref().skip(2).take(4).collect();
                        let low = u32::from_str_radix(&low, 16).ok()?;
                        out.push(char::from_u32(0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00)).unwrap_or('\u{FFFD}'));
                    } else {
                        out.push(char::from_u32(unit).unwrap_or('\u{FFFD}'));
                    }
                }
                other => out.push(other),
            },
            c => out.push(c),
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_address_of_the_core() {
        assert_eq!(parse_url("http://127.0.0.1:51234/history").unwrap(), ("127.0.0.1".into(), 51234, "/history".into()));
        assert_eq!(parse_url("http://localhost/history").unwrap(), ("localhost".into(), 80, "/history".into()));
        assert_eq!(parse_url("http://[::1]:9/history").unwrap(), ("::1".into(), 9, "/history".into()));
        assert!(parse_url("https://example.com/history").is_err());
    }

    #[test]
    fn the_words_as_typed() {
        let argv: Vec<String> = ["search", "\"menu\" tagliato", "--kind", "user,assistant", "a\\b\n\u{1}é😀"].iter().map(|s| s.to_string()).collect();
        assert_eq!(request_body(&argv), r#"{"argv":["search","\"menu\" tagliato","--kind","user,assistant","a\\b\n\u0001é😀"]}"#);
        assert_eq!(request_body(&[]), r#"{"argv":[]}"#);
    }

    #[test]
    fn an_answer_in_text() {
        let raw = b"HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: 5\r\n\r\n[\n]\n";
        assert_eq!(parse_response(raw).unwrap(), Answer { ok: true, text: "[\n]\n".into() });
        let raw = b"HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\n\r\nUnknown action x. Run: help";
        assert_eq!(parse_response(raw).unwrap(), Answer { ok: false, text: "Unknown action x. Run: help".into() });
    }

    #[test]
    fn a_refusal_in_json() {
        let raw = b"HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\n\r\n{\"error\":\"Unauthorized \\\"key\\\" \\u00e8 \\ud83d\\ude00\"}";
        assert_eq!(parse_response(raw).unwrap(), Answer { ok: false, text: "Unauthorized \"key\" è 😀".into() });
    }

    #[test]
    fn a_chunked_answer() {
        let raw = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nciao\r\n6;x=1\r\n mondo\r\n0\r\n\r\n";
        assert_eq!(parse_response(raw).unwrap(), Answer { ok: true, text: "ciao mondo".into() });
        assert!(parse_response(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n9\r\nciao").is_err());
    }

    #[test]
    fn reads_no_further_than_the_answer() {
        // A server that keeps the connection open after answering: the read ends at its length.
        let answer = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}";
        let mut endless = std::io::Cursor::new(answer.to_vec()).chain(std::io::repeat(b'x'));
        assert_eq!(read_answer(&mut endless).unwrap(), answer.to_vec());
        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n";
        let mut endless = std::io::Cursor::new(chunked.to_vec()).chain(std::io::repeat(b'x'));
        assert_eq!(read_answer(&mut endless).unwrap(), chunked.to_vec());
    }

    #[test]
    fn a_whole_call_against_a_listening_core() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut seen = Vec::new();
            let mut buf = [0u8; 4096];
            while !String::from_utf8_lossy(&seen).contains("]}") {
                let n = socket.read(&mut buf).unwrap();
                seen.extend_from_slice(&buf[..n]);
            }
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 2\r\n\r\n{}").unwrap();
            String::from_utf8(seen).unwrap()
        });
        let answer = ask(&format!("http://127.0.0.1:{port}/history"), "k3y", &["stats".into()]).unwrap();
        assert_eq!(answer, Answer { ok: true, text: "{}".into() });
        let seen = server.join().unwrap();
        assert!(seen.starts_with("POST /history HTTP/1.1\r\n"));
        assert!(seen.contains("Authorization: Bearer k3y\r\n"));
        assert!(seen.ends_with("\r\n\r\n{\"argv\":[\"stats\"]}"));
    }
}
