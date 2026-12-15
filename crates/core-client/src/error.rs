//! What can go wrong between the shell and the core, one case per answer the core gives
//! (packages/core/src/server.ts) plus the ones on this side of the socket.
use serde_json::Value;
use std::fmt;

#[derive(Debug, Clone, PartialEq)]
pub enum Error {
    /// The core could not be reached, or the connection broke before it answered.
    Connection(String),
    /// 400: the core refused the command, in its own words (a bad parameter, a chat that is
    /// not there, a Bot renamed as a chat…).
    Rejected(String),
    /// 409: a guarded save found other bytes on disk; `conflict` is what the core sends with
    /// it (`{ code: "conflict", current }` or `{ code: "stash_conflict" }`), to reload or overwrite.
    Conflict { message: String, conflict: Value },
    /// 401: the token is not this core's. A core that restarted has a new one.
    Unauthorized,
    /// 403: the Host or the Origin is not the core's own.
    Forbidden(String),
    /// 413, or caught before sending: /rpc takes at most 256,000 characters.
    TooLarge(String),
    /// Any other status (405 is the only one the core sends).
    Http { status: u16, message: String },
    /// The answer is not what this crate reads it as: the contracts moved.
    Decode(String),
    /// The worker answering the call went away without an answer.
    Closed,
    /// Not sent: the client runs as many commands as it may, and as many wait for a place
    /// (`CallLimits`). Nothing reached the core.
    Busy(String),
}

impl Error {
    /// The error for an answer of `status` with this body: the core's JSON when it is JSON.
    pub(crate) fn from_status(status: u16, body: &str) -> Error {
        let data: Value = serde_json::from_str(body).unwrap_or(Value::Null);
        let message = data.get("error").and_then(Value::as_str).map(str::to_owned).unwrap_or_else(|| {
            if body.trim().is_empty() { format!("HTTP {status}") } else { body.trim().chars().take(400).collect() }
        });
        match status {
            400 => Error::Rejected(message),
            401 => Error::Unauthorized,
            403 => Error::Forbidden(message),
            409 => Error::Conflict { message, conflict: data.get("conflict").cloned().unwrap_or(Value::Null) },
            413 => Error::TooLarge(message),
            _ => Error::Http { status, message },
        }
    }
}

impl Error {
    /// Wire 4: why the core refused a command that names its subject (a 409's `conflict.code`:
    /// "conflict", "wrong_chat", "wrong_run", "revision", "state", "gone", "option",
    /// "pin_archived", "pins_full", "archived_full", "later_archived", "later_full", "later_unsaveable";
    /// packages/contracts/src/continuity.ts).
    pub fn refusal(&self) -> Option<&str> {
        match self {
            Error::Conflict { conflict, .. } => conflict.get("code").and_then(Value::as_str),
            _ => None,
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Connection(message) => write!(f, "the core cannot be reached: {message}"),
            Error::Rejected(message) => write!(f, "{message}"),
            Error::Conflict { message, .. } => write!(f, "conflict: {message}"),
            Error::Unauthorized => write!(f, "the core refused the token"),
            Error::Forbidden(message) => write!(f, "forbidden: {message}"),
            Error::TooLarge(message) => write!(f, "too large: {message}"),
            Error::Http { status, message } => write!(f, "HTTP {status}: {message}"),
            Error::Decode(message) => write!(f, "unexpected answer from the core: {message}"),
            Error::Closed => write!(f, "the call ended without an answer"),
            Error::Busy(message) => write!(f, "not sent: {message}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Error::Connection(error.to_string())
    }
}
