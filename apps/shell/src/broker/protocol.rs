//! The broker's control protocol, mirrored (`.test-data/connect/guscio-centrale.md`, §4): what the
//! shell and this installation's broker say to each other, one JSON object per line on the broker's
//! Unix socket. The ONE source is `packages/connect/src/control-protocol.ts`; this is its copy, tied
//! to it by the shared messages in `packages/connect/fixtures/control-messages.json`, which both test
//! suites read (`the_verdicts_are_those_of_the_schemas` below). Change both, and the messages.
//!
//! What the broker says is read as zod reads it, by hand, field by field, over the parsed JSON: an
//! object of a known `type` whose named fields have their type and bounds, the fields zod does not
//! name ignored (zod strips them), nothing `null` where zod says optional, strings measured in
//! UTF-16 units as JavaScript measures them, integers safe ones (zod 4's `.int()`). A line that does
//! not validate whole is nothing (`None`), never a part of a message. Two kinds of line JavaScript
//! parses are refused here too, by serde_json: a lone surrogate escape (`"\ud800"`) and nesting deeper
//! than 128 levels; refusing more than the broker would send is the safe side.
//!
//! Each catalog row is read twice: by the fields `catalogRowSchema` names, and whole as the core
//! client's `Conversation`, which the sidebar and the reader take. A row that is not both makes its
//! frame nothing.
//!
//! Secrets (the control token, a lease's token) are held in `Secret`, which never prints itself.
use cadrega_core_client::{Conversation, Pin};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{Map, Value};

/// What starts the line in which the broker says it is up (`BROKER_READY_PREFIX`).
pub const READY_PREFIX: &str = "cadrega-broker-ready ";

/// The longest line read, in UTF-16 units, as `parseLine` measures it: 8 MiB.
pub const LINE_MAX: usize = 8 * 1024 * 1024;

/// The most rows a catalog or a `rows` frame holds, and the most ids it removes.
const ROWS_MAX: usize = 2000;
/// The most Computers a `computers` frame lists.
pub(crate) const COMPUTERS_MAX: usize = 64;
/// JavaScript's `Number.MAX_SAFE_INTEGER`: zod 4's `.int()` takes no integer past it.
const SAFE_INTEGER: f64 = 9_007_199_254_740_991.;

/// 32 random bytes as 64 lowercase hex digits: the control token, a lease's token. It never prints
/// itself (no `Display`; `Debug` says «…»), so no log line can carry it by accident; the wire takes
/// it whole (`Serialize`), and the reader that uses it asks for it by name (`expose`).
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    pub fn new(text: &str) -> Option<Secret> {
        is_secret(text).then(|| Secret(text.to_owned()))
    }
    /// The secret itself, for the one use it is for (a header, the hello line).
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(…)")
    }
}

impl Serialize for Secret {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

/// A Computer's generation in a broker's life (§5, «Generations»): the broker's start, 16 hex
/// digits, and the count of K's sessions and streams in it.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Generation {
    pub start: String,
    pub n: u64,
}

impl Generation {
    pub fn new(start: &str, n: u64) -> Option<Generation> {
        (is_hex(start, 16) && n as f64 <= SAFE_INTEGER).then(|| Generation { start: start.to_owned(), n })
    }
}

/// Why the shell asks the broker to look at its sessions again (§2.4).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Why {
    Wake,
    Network,
    Activation,
}

/// What a lease is for: in S1 only the shell's native reader of a Computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Reader,
}

fn pin_text<S: Serializer>(pin: &Pin, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(pin.as_str())
}

/// The two absolute forms of a read mark on the owning Computer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum ReadTo {
    Through { through: u64 },
    Unread { unread: bool },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Flag { Pin, Archive }

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Destination {
    #[serde(serialize_with = "pin_text")]
    pub computer: Pin,
    pub incarnation: String,
    pub generation: Generation,
    #[serde(rename = "conversationId")]
    pub chat: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Operation { Read(ReadTo), Flag(Flag, bool) }

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type")]
pub enum FromShell {
    #[serde(rename = "read")]
    Read { id: String, #[serde(flatten)] to: Destination, #[serde(flatten)] mark: ReadTo },
    #[serde(rename = "flag")]
    Flag { id: String, #[serde(flatten)] to: Destination, flag: Flag, value: bool },
    /// The first line: the token the broker printed on its stdout.
    #[serde(rename = "hello")]
    Hello { token: Secret },
    /// Answered with `computers`, then one `catalog` per Computer, then live frames.
    #[serde(rename = "directory.watch")]
    DirectoryWatch,
    #[serde(rename = "wake")]
    Wake { why: Why },
    /// A click on a group that is unreachable or incompatible: that Computer looked at now.
    #[serde(rename = "try")]
    Try {
        #[serde(serialize_with = "pin_text")]
        computer: Pin,
    },
    #[serde(rename = "lease.open")]
    LeaseOpen {
        id: String,
        #[serde(serialize_with = "pin_text")]
        computer: Pin,
        incarnation: String,
        generation: Generation,
        scope: Scope,
    },
    #[serde(rename = "lease.close")]
    LeaseClose { lease: String },
}

impl FromShell {
    /// A reader's lease for the incarnation and generation the shell has seen, if every part is one
    /// the broker reads.
    pub fn lease_open(id: &str, computer: &Pin, incarnation: &str, generation: &Generation) -> Option<FromShell> {
        (is_request_id(id) && is_incarnation(incarnation) && Generation::new(&generation.start, generation.n).is_some()).then(|| FromShell::LeaseOpen {
            id: id.to_owned(),
            computer: computer.clone(),
            incarnation: incarnation.to_owned(),
            generation: generation.clone(),
            scope: Scope::Reader,
        })
    }

    /// A lease ended by the shell, if its id is one.
    pub fn lease_close(lease: &str) -> Option<FromShell> {
        is_request_id(lease).then(|| FromShell::LeaseClose { lease: lease.to_owned() })
    }

    /// The message as one line of the socket, with its newline.
    pub fn line(&self) -> Vec<u8> {
        let mut bytes = serde_json::to_vec(self).unwrap_or_default();
        bytes.push(b'\n');
        bytes
    }

    /// What the broker reads of a line from the shell (`parseLine(fromShellSchema, …)`): the checks'
    /// oracle, so that what the shell makes is measured against the shared messages.
    #[cfg(test)]
    pub fn parse(line: &str) -> Option<FromShell> {
        let value = read(line)?;
        let o = value.as_object()?;
        match o.get("type")?.as_str()? {
            "hello" => Some(FromShell::Hello { token: required(o, "token", secret)? }),
            "directory.watch" => Some(FromShell::DirectoryWatch),
            "wake" => Some(FromShell::Wake { why: required(o, "why", |v| one_of(v, &[("wake", Why::Wake), ("network", Why::Network), ("activation", Why::Activation)]))? }),
            kind @ ("read" | "flag") => {
                let to = Destination {
                    computer: required(o,"computer",pin)?,
                    incarnation: required(o,"incarnation",incarnation)?,
                    generation: required(o,"generation",generation)?,
                    chat: required(o,"conversationId",|v| text(v,is_chat_id))?,
                };
                let id = required(o,"id",request_id)?;
                match kind {
                    "read" if o.len() == 7 => {
                        let mark = match (o.get("through"),o.get("unread")) {
                            (Some(n),None) => ReadTo::Through { through: whole(n)? },
                            (None,Some(Value::Bool(true))) => ReadTo::Unread { unread:true },
                            _ => return None,
                        };
                        Some(FromShell::Read { id, to, mark })
                    }
                    "flag" if o.len() == 8 => Some(FromShell::Flag { id, to,
                        flag: required(o,"flag",|v| one_of(v,&[("pin",Flag::Pin),("archive",Flag::Archive)]))?,
                        value: required(o,"value",Value::as_bool)? }),
                    _ => None,
                }
            }
            "try" => Some(FromShell::Try { computer: required(o, "computer", pin)? }),
            "lease.open" => Some(FromShell::LeaseOpen {
                id: required(o, "id", request_id)?,
                computer: required(o, "computer", pin)?,
                incarnation: required(o, "incarnation", incarnation)?,
                generation: required(o, "generation", generation)?,
                scope: required(o, "scope", |v| one_of(v, &[("reader", Scope::Reader)]))?,
            }),
            "lease.close" => Some(FromShell::LeaseClose { lease: required(o, "lease", request_id)? }),
            _ => None,
        }
    }
}

/// How a Computer is reached now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReachState {
    Unknown,
    Connecting,
    Reachable,
    Unreachable,
}

/// The road a Computer was reached by.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Road {
    Direct,
    Bridge,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Reach {
    pub state: ReachState,
    pub road: Option<Road>,
    pub since: Option<f64>,
    pub last_contact: Option<f64>,
    pub checked_at: Option<f64>,
    pub why: Option<String>,
}

/// Whether this Mac may enter a Computer, as far as it knows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AccessState {
    Ok,
    Unconfirmed,
    Removed,
    Unreadable,
    Unknown,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Access {
    pub state: AccessState,
    pub since: Option<f64>,
}

/// Whether a Computer speaks this Mac's wire.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VersionState {
    Same,
    Other,
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OlderSide {
    Here,
    There,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Version {
    pub state: VersionState,
    pub here: String,
    pub there: Option<String>,
    pub older: Option<OlderSide>,
}

/// A Computer's four facts as the broker says them (`ComputerStatus`, contracts/src/computers.ts).
#[derive(Clone, Debug, PartialEq)]
pub struct Status {
    pub reach: Reach,
    pub access: Access,
    pub version: Version,
}

/// The kind of Mac a Computer is, as its last hello said (`MACHINE_KINDS`): its drawing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Machine {
    Laptop,
    Desktop,
    Server,
}

/// One Computer of the `computers` list.
#[derive(Clone, Debug, PartialEq)]
pub struct Listed {
    pub computer: Pin,
    pub name: String,
    pub incarnation: String,
    pub status: Status,
    pub seen_at: Option<f64>,
    pub machine: Option<Machine>,
}

/// A chat as a Computer's catalog gives it: its record, and the facts the core adds to it.
#[derive(Clone, Debug, PartialEq)]
pub struct Row {
    pub chat: Conversation,
    /// The owner explicitly withheld the complete path of a truncated row.
    pub unknown_project: bool,
    /// The chat waits for the person (an approval, a question, an Orchestra ask).
    pub waiting: bool,
    /// The chat is archived in its Computer's own sidebar (`archived: true`; absent is false).
    pub archived: bool,
    /// Its project is hidden in its Computer's own sidebar (`hidden: true`; absent is false).
    pub hidden: bool,
    /// The chat is pinned in its Computer's own sidebar (`pinned: true`; absent is false).
    pub pinned: bool,
    /// Its own open approvals, said by the oldest (`asked`): since when it waits for the person,
    /// and whether for leave; none when the row says none.
    pub asked: Option<cadrega_sidebar::Asked>,
}

/// What a working Bot of a Computer is doing, for its avatar (`catalogPulseSchema`).
#[derive(Clone, Debug, PartialEq)]
pub struct Pulse {
    /// idle, reasoning, writing, tool, agents, approval.
    pub doing: String,
    pub tool: Option<String>,
    pub event: Option<PulseEvent>,
    pub at: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct PulseEvent {
    /// started, received, sent, ended.
    pub kind: String,
    pub at: f64,
    pub status: Option<String>,
}

/// A working Bot's pulse now (none: it rests).
#[derive(Clone, Debug, PartialEq)]
pub struct PulseFrame {
    pub computer: Pin,
    pub incarnation: String,
    pub generation: Generation,
    pub chat: String,
    pub pulse: Option<Pulse>,
}

/// A Computer's whole catalog.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
pub struct Activity { pub working: u64, pub waiting: u64 }

#[derive(Clone, Debug, PartialEq)]
pub struct Catalog {
    pub projects: Option<cadrega_core_client::Projects>,
    pub bots_total: Option<u64>,
    pub activity: Option<Activity>,
    pub computer: Pin,
    pub incarnation: String,
    pub generation: Generation,
    /// False: what was saved, shown still until the live baseline comes (§5).
    pub live: bool,
    pub seen_at: Option<f64>,
    pub total: u64,
    pub rows: Vec<Row>,
    /// What each working Bot of these rows is doing, when the catalog is live.
    pub pulses: Option<std::collections::HashMap<String, Pulse>>,
}

/// A Computer's changes after its catalog.
#[derive(Clone, Debug, PartialEq)]
pub struct Rows {
    pub projects: Option<cadrega_core_client::Projects>,
    pub bots_total: Option<u64>,
    pub activity: Option<Activity>,
    pub computer: Pin,
    pub incarnation: String,
    pub generation: Generation,
    pub upsert: Vec<Row>,
    pub remove: Vec<String>,
    /// How many chats the Computer has now.
    pub total: u64,
}

/// A lease granted: the door, its token and the client id its reader must use.
#[derive(Clone, Debug, PartialEq)]
pub struct Grant {
    pub id: String,
    pub lease: String,
    pub computer: Pin,
    pub incarnation: String,
    /// `http://127.0.0.1:<port>`: no credential in it.
    pub url: String,
    pub token: Secret,
    pub client: String,
    pub generation: Generation,
}

/// Why a lease was not granted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    NotPaired,
    Incompatible,
    Unreachable,
    Pin,
    Limit,
    /// The incarnation or the generation asked for is no longer the Computer's (the shell says it
    /// too, of a grant that names another than the one it asked for).
    Stale,
}

/// Why a lease ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ending {
    Closed,
    Retired,
    Incompatible,
    Generation,
    Broker,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WriteOutcome { Done, Refused, Unknown }

/// What the broker says (`fromBrokerSchema`).
#[derive(Clone, Debug, PartialEq)]
pub enum FromBroker {
    Welcome { self_pin: Option<Pin> },
    Computers { list: Vec<Listed> },
    Catalog(Catalog),
    Rows(Rows),
    Pulse(PulseFrame),
    Written { id: String, computer: Pin, incarnation: String, generation: Generation, outcome: WriteOutcome, reason: Option<String>, state: Option<(u64, u64)> },
    Lease(Grant),
    LeaseRefused { id: String, why: Refusal },
    LeaseEnded { lease: String, why: Ending },
}

impl FromBroker {
    /// One line read (`parseLine(fromBrokerSchema, …)`), or nothing: never a part of a message.
    pub fn parse(line: &str) -> Option<FromBroker> {
        let value = read(line)?;
        let o = value.as_object()?;
        match o.get("type")?.as_str()? {
            "written" => {
                let outcome = required(o, "outcome", |v| one_of(v, &[
                    ("done", WriteOutcome::Done), ("refused", WriteOutcome::Refused), ("unknown", WriteOutcome::Unknown),
                ]))?;
                let reason = optional(o, "reason", |v| text(v, |s| matches!(s, "conflict" | "wrong_chat" | "wrong_run" | "revision" | "state"
                    | "gone" | "option" | "pin_archived" | "pins_full" | "archived_full" | "stale" | "not-paired"
                    | "not-in-catalog" | "unreachable" | "rejected" | "limit")))?;
                let state = optional(o, "state", |v| {
                    let pair = v.as_object()?;
                    Some((whole(pair.get("outcome")?)?, whole(pair.get("seen")?)?))
                })?;
                Some(FromBroker::Written { id:required(o,"id",request_id)?, computer:required(o,"computer",pin)?,
                    incarnation:required(o,"incarnation",incarnation)?, generation:required(o,"generation",generation)?, outcome, reason, state })
            }
            "welcome" => Some(FromBroker::Welcome { self_pin: optional(o, "selfPin", pin)? }),
            "computers" => Some(FromBroker::Computers { list: required(o, "list", |v| array(v, COMPUTERS_MAX, listed))? }),
            "catalog" => Some(FromBroker::Catalog(Catalog {
                bots_total: optional(o, "bots", |v| whole(v.get("total")?))?,
                projects: o.get("projects").and_then(|v| cadrega_core_client::Projects::deserialize(v).ok()),
                activity: optional(o, "activity", |v| Activity::deserialize(v).ok())?,
                computer: required(o, "computer", pin)?,
                incarnation: required(o, "incarnation", incarnation)?,
                generation: required(o, "generation", generation)?,
                live: required(o, "live", Value::as_bool)?,
                seen_at: optional(o, "seenAt", number)?,
                total: required(o, "total", whole)?,
                rows: required(o, "rows", |v| array(v, ROWS_MAX, row))?,
                pulses: optional(o, "pulses", pulses)?,
            })),
            "rows" => Some(FromBroker::Rows(Rows {
                bots_total: optional(o, "bots", |v| whole(v.get("total")?))?,
                projects: o.get("projects").and_then(|v| cadrega_core_client::Projects::deserialize(v).ok()),
                activity: optional(o, "activity", |v| Activity::deserialize(v).ok())?,
                computer: required(o, "computer", pin)?,
                incarnation: required(o, "incarnation", incarnation)?,
                generation: required(o, "generation", generation)?,
                upsert: required(o, "upsert", |v| array(v, ROWS_MAX, row))?,
                remove: optional(o, "remove", |v| array(v, ROWS_MAX, |v| text(v, is_chat_id)))?.unwrap_or_default(),
                total: required(o, "total", whole)?,
            })),
            "pulse" => Some(FromBroker::Pulse(PulseFrame {
                computer: required(o, "computer", pin)?,
                incarnation: required(o, "incarnation", incarnation)?,
                generation: required(o, "generation", generation)?,
                chat: required(o, "chat", |v| text(v, is_chat_id))?,
                // `catalogPulseSchema.nullable()`: required, a pulse or null.
                pulse: required(o, "pulse", |v| if v.is_null() { Some(None) } else { pulse(v).map(Some) })?,
            })),
            "lease" => Some(FromBroker::Lease(Grant {
                id: required(o, "id", request_id)?,
                lease: required(o, "lease", request_id)?,
                computer: required(o, "computer", pin)?,
                incarnation: required(o, "incarnation", incarnation)?,
                url: required(o, "url", |v| text(v, is_door))?,
                token: required(o, "token", secret)?,
                client: required(o, "client", |v| text(v, is_client))?,
                generation: required(o, "generation", generation)?,
            })),
            "lease.refused" => Some(FromBroker::LeaseRefused {
                id: required(o, "id", request_id)?,
                why: required(o, "why", |v| {
                    one_of(
                        v,
                        &[
                            ("not-paired", Refusal::NotPaired),
                            ("incompatible", Refusal::Incompatible),
                            ("unreachable", Refusal::Unreachable),
                            ("pin", Refusal::Pin),
                            ("limit", Refusal::Limit),
                            ("stale", Refusal::Stale),
                        ],
                    )
                })?,
            }),
            "lease.ended" => Some(FromBroker::LeaseEnded {
                lease: required(o, "lease", request_id)?,
                why: required(o, "why", |v| {
                    one_of(
                        v,
                        &[
                            ("closed", Ending::Closed),
                            ("retired", Ending::Retired),
                            ("incompatible", Ending::Incompatible),
                            ("generation", Ending::Generation),
                            ("broker", Ending::Broker),
                        ],
                    )
                })?,
            }),
            _ => None,
        }
    }
}

/// Whether a line of the broker's stdout is (or pretends to be) its ready line: such a line is the
/// shell's alone, and is never printed nor forwarded, valid or not.
pub fn is_ready_line(line: &[u8]) -> bool {
    line.starts_with(READY_PREFIX.trim_end().as_bytes())
}

/// The control token of the broker's ready line (`brokerReadySchema`), if this is it.
pub fn ready_token(line: &[u8]) -> Option<Secret> {
    let rest = std::str::from_utf8(line.strip_prefix(READY_PREFIX.as_bytes())?).ok()?;
    let value: Value = serde_json::from_str(rest).ok()?;
    required(value.as_object()?.get("control")?.as_object()?, "token", secret)
}

/// The line as JSON, if it is short enough and JSON at all.
fn read(line: &str) -> Option<Value> {
    // UTF-16 units are never more than UTF-8 bytes: only a long line is counted.
    if line.len() > LINE_MAX && line.encode_utf16().count() > LINE_MAX {
        return None;
    }
    serde_json::from_str(line).ok().or_else(|| {
        let repaired = replace_unpaired_units(line)?;
        serde_json::from_slice(&repaired).ok()
    })
}

/// Repair only actual JSON string escapes. Keep valid pairs and escaped literal backslashes.
fn replace_unpaired_units(line: &str) -> Option<Vec<u8>> {
    let bytes = line.as_bytes();
    let unit = |at: usize| {
        let escape = bytes.get(at..at + 6)?.strip_prefix(br"\u")?;
        if !escape.iter().all(u8::is_ascii_hexdigit) { return None; }
        u16::from_str_radix(std::str::from_utf8(escape).ok()?, 16).ok()
    };
    let mut repaired = None;
    let mut in_string = false;
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'"' => in_string = !in_string,
            b'\\' if in_string => {
                match unit(at) {
                    Some(0xd800..=0xdbff) if matches!(unit(at + 6), Some(0xdc00..=0xdfff)) => at += 12,
                    Some(0xd800..=0xdfff) => {
                        repaired.get_or_insert_with(|| bytes.to_vec())[at + 2..at + 6].copy_from_slice(b"fffd");
                        at += 6;
                    }
                    _ => at += 2,
                }
                continue;
            }
            _ => {}
        }
        at += 1;
    }
    repaired
}

/// A field zod requires: there, and valid.
fn required<T>(o: &Map<String, Value>, key: &str, read: impl Fn(&Value) -> Option<T>) -> Option<T> {
    read(o.get(key)?)
}

/// A field zod says optional: absent is `Some(None)`; there, it must be valid (`null` is not absent).
fn optional<T>(o: &Map<String, Value>, key: &str, read: impl Fn(&Value) -> Option<T>) -> Option<Option<T>> {
    match o.get(key) {
        None => Some(None),
        Some(value) => read(value).map(Some),
    }
}

fn one_of<T: Copy>(value: &Value, table: &[(&str, T)]) -> Option<T> {
    let word = value.as_str()?;
    table.iter().find(|(name, _)| *name == word).map(|(_, value)| *value)
}

fn array<T>(value: &Value, most: usize, read: impl Fn(&Value) -> Option<T>) -> Option<Vec<T>> {
    let items = value.as_array()?;
    if items.len() > most {
        return None;
    }
    items.iter().map(read).collect()
}

/// A JSON number (always finite: serde_json reads none other, as zod 4 takes none other).
fn number(value: &Value) -> Option<f64> {
    value.as_f64()
}

/// `z.number().int().nonnegative()`: a safe integer, zero or more.
fn whole(value: &Value) -> Option<u64> {
    let n = number(value)?;
    (n >= 0. && n.fract() == 0. && n <= SAFE_INTEGER).then_some(n as u64)
}

fn text(value: &Value, rule: impl Fn(&str) -> bool) -> Option<String> {
    value.as_str().filter(|text| rule(text)).map(str::to_owned)
}

/// `z.string().max(n)`: n UTF-16 units at most, as JavaScript counts a string's length (never more
/// units than UTF-8 bytes: a short text is not counted).
fn bounded(value: &Value, most: usize) -> Option<String> {
    text(value, |text| text.len() <= most || text.encode_utf16().count() <= most)
}

fn base64url(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'
}

fn is_hex(text: &str, length: usize) -> bool {
    text.len() == length && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_secret(text: &str) -> bool {
    is_hex(text, 64)
}

/// `^[A-Za-z0-9_-]{1,64}$`: a request's id, a lease's.
pub fn is_request_id(text: &str) -> bool {
    (1..=64).contains(&text.len()) && text.bytes().all(base64url)
}

/// `^[0-9]{1,20}:[0-9]{1,20}:[0-9]{1,20}$`: a pairing file's (device, inode, birth).
pub fn is_incarnation(text: &str) -> bool {
    let parts: Vec<&str> = text.split(':').collect();
    parts.len() == 3 && parts.iter().all(|part| (1..=20).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit()))
}

/// `^http://127\.0\.0\.1:[0-9]{1,5}$`: a Computer's door.
fn is_door(text: &str) -> bool {
    text.strip_prefix("http://127.0.0.1:").is_some_and(|port| (1..=5).contains(&port.len()) && port.bytes().all(|b| b.is_ascii_digit()))
}

/// `^lease-[0-9a-f]{32}$`: the client id a lease's reader carries.
fn is_client(text: &str) -> bool {
    text.strip_prefix("lease-").is_some_and(|hex| is_hex(hex, 32))
}

/// `^[A-Za-z0-9_-]{1,128}$`: a chat's id.
fn is_chat_id(text: &str) -> bool {
    (1..=128).contains(&text.len()) && text.bytes().all(base64url)
}

fn secret(value: &Value) -> Option<Secret> {
    Secret::new(value.as_str()?)
}

fn pin(value: &Value) -> Option<Pin> {
    Pin::new(value.as_str()?)
}

fn request_id(value: &Value) -> Option<String> {
    text(value, is_request_id)
}

fn incarnation(value: &Value) -> Option<String> {
    text(value, is_incarnation)
}

fn generation(value: &Value) -> Option<Generation> {
    let o = value.as_object()?;
    Some(Generation { start: required(o, "start", |v| text(v, |t| is_hex(t, 16)))?, n: required(o, "n", whole)? })
}

fn status(value: &Value) -> Option<Status> {
    let o = value.as_object()?;
    let reach = required(o, "reach", |v| {
        let o = v.as_object()?;
        Some(Reach {
            state: required(o, "state", |v| {
                one_of(
                    v,
                    &[
                        ("unknown", ReachState::Unknown),
                        ("connecting", ReachState::Connecting),
                        ("reachable", ReachState::Reachable),
                        ("unreachable", ReachState::Unreachable),
                    ],
                )
            })?,
            road: optional(o, "road", |v| one_of(v, &[("direct", Road::Direct), ("bridge", Road::Bridge)]))?,
            since: optional(o, "since", number)?,
            last_contact: optional(o, "lastContact", number)?,
            checked_at: optional(o, "checkedAt", number)?,
            why: optional(o, "why", |v| bounded(v, 200))?,
        })
    })?;
    let access = required(o, "access", |v| {
        let o = v.as_object()?;
        Some(Access {
            state: required(o, "state", |v| {
                one_of(
                    v,
                    &[
                        ("ok", AccessState::Ok),
                        ("unconfirmed", AccessState::Unconfirmed),
                        ("removed", AccessState::Removed),
                        ("unreadable", AccessState::Unreadable),
                        ("unknown", AccessState::Unknown),
                    ],
                )
            })?,
            since: optional(o, "since", number)?,
        })
    })?;
    let version = required(o, "version", |v| {
        let o = v.as_object()?;
        Some(Version {
            state: required(o, "state", |v| one_of(v, &[("same", VersionState::Same), ("other", VersionState::Other), ("unknown", VersionState::Unknown)]))?,
            here: required(o, "here", |v| bounded(v, 120))?,
            there: optional(o, "there", |v| bounded(v, 120))?,
            older: optional(o, "older", |v| one_of(v, &[("here", OlderSide::Here), ("there", OlderSide::There)]))?,
        })
    })?;
    Some(Status { reach, access, version })
}

fn listed(value: &Value) -> Option<Listed> {
    let o = value.as_object()?;
    Some(Listed {
        computer: required(o, "computer", pin)?,
        name: required(o, "name", |v| bounded(v, 64))?,
        incarnation: required(o, "incarnation", incarnation)?,
        status: required(o, "status", status)?,
        seen_at: optional(o, "seenAt", number)?,
        machine: optional(o, "machine", |v| one_of(v, &[("laptop", Machine::Laptop), ("desktop", Machine::Desktop), ("server", Machine::Server)]))?,
    })
}

/// A catalog row, read by the contracts' one rule (`catalogRowSchema`,
/// packages/contracts/src/catalog.ts): every field it lists read by its bound, a nested object cut
/// to its own fields, every field it does not list stripped (never refused); then decoded as this
/// Mac's `Conversation` from what was kept. A field out of its bound refuses the row, and with it the
/// frame.
fn row(value: &Value) -> Option<Row> {
    let o = value.as_object()?;
    let mut kept = Map::new();
    let mut keep = |key: &str, read: &dyn Fn(&Value) -> Option<Value>, needed: bool| -> Option<()> {
        match o.get(key) {
            None if needed => None,
            None => Some(()),
            Some(v) => {
                kept.insert(key.to_owned(), read(v)?);
                Some(())
            }
        }
    };
    keep("id", &|v| text(v, is_chat_id).map(Value::String), true)?;
    keep("title", &|v| bounded(v, 200).map(Value::String), true)?;
    keep("cwd", &|v| bounded(v, 1024).map(Value::String), true)?;
    keep("provider", &word, true)?;
    keep("state", &word, true)?;
    keep("updatedAt", &time, true)?;
    keep("waiting", &|v| v.as_bool().map(Value::Bool), true)?;
    // Its own open approvals said by the oldest (`askedChats`): read by its bound, as every field
    // the schema lists; the chat itself has no such field.
    keep("asked", &|v| object(v, &[("since", &time, false), ("permission", &yes, false)]), false)?;
    keep("createdAt", &time, false)?;
    for field in ["outcome", "seen"] {
        keep(field, &|v| whole(v).map(Value::from), false)?;
    }
    keep("readAt", &time, false)?;
    keep("turnEndedAt", &time, false)?;
    keep("turnStartedAt", &time, false)?;
    keep("runId", &|v| text(v, |t| !t.is_empty() && (t.len() <= 128 || t.encode_utf16().count() <= 128)).map(Value::String), false)?;
    keep("silent", &yes, false)?;
    keep("runningProvider", &word, false)?;
    keep("projectless", &yes, false)?;
    keep("forkRoot", &|v| text(v, is_chat_id).map(Value::String), false)?;
    keep("bot", &|v| object(v, &[("name", &|v| bounded(v, 64).map(Value::String), true), ("label", &|v| bounded(v, 64).map(Value::String), true)]), false)?;
    keep(
        "group",
        &|v| {
            object(
                v,
                &[
                    ("members", &|v| array(v, 32, |v| text(v, is_chat_id).map(Value::String)).map(Value::Array), true),
                    ("createdBy", &|v| bounded(v, 128).map(Value::String), true),
                    ("budget", &|v| number(v).map(Value::from), true),
                ],
            )
        },
        false,
    )?;
    keep("preview", &|v| object(v, &[("text", &|v| bounded(v, 200).map(Value::String), true), ("at", &time, true), ("author", &|v| bounded(v, 128).map(Value::String), false)]), false)?;
    keep("orchestra", &orchestra, false)?;
    keep(
        "orchestraAsks",
        &|v| {
            let ask = |v: &Value| object(v, &[("chat", &|v| text(v, is_chat_id).map(Value::String), true), ("at", &time, true), ("kind", &|v| choice(v, &["question", "permission"]), true)]);
            array(v, 32, ask).map(Value::Array)
        },
        false,
    )?;
    keep("orchestraFull", &yes, false)?;
    keep("orchestraOver", &yes, false)?;
    keep("archived", &yes, false)?;
    keep("pinned", &yes, false)?;
    keep("hidden", &yes, false)?;
    // Facts of the Computer's own arrangement, for this Mac's filter: only `true` says so.
    let said = |key: &str| kept.get(key) == Some(&Value::Bool(true));
    let (waiting, archived, hidden, pinned) = (said("waiting"), said("archived"), said("hidden"), said("pinned"));
    let asked = kept.get("asked").map(|a| cadrega_sidebar::Asked { since: a.get("since").and_then(Value::as_f64), permission: a.get("permission") == Some(&Value::Bool(true)) });
    // Read as every chat record is (`with_read_pair`): a row without its «letta» pair migrates.
    let mut chat = serde_json::from_value::<Conversation>(Value::Object(kept)).ok()?;
    chat.job_origin = o.get("jobOrigin").and_then(cadrega_core_client::JobOrigin::from_catalog);
    chat.job_in_orchestra = chat.job_origin.is_some() && o.get("jobInOrchestra") == Some(&Value::Bool(true));
    if let Some(bot) = chat.bot.as_mut() && let Some(profile) = o.get("bot") {
        if let Some(display @ ("final" | "messages" | "full")) = profile["display"].as_str() { bot.display = display.into(); }
        if let Some(shape) = profile["shape"].as_str().filter(|s| crate::kit::faces::SHAPES.contains(s)) { bot.shape = shape.into(); }
        if let Some(color) = profile["color"].as_str().filter(|s| crate::kit::faces::COLORS.contains(s)) { bot.color = color.into(); }
    }
    let unknown_project = match o.get("projectCwd") {
        Some(Value::Null) => true,
        Some(path) => {
            let path = path.as_str().filter(|p| cadrega_core_client::project_path(p))?;
            chat.cwd = path.to_owned();
            false
        }
        None => false,
    };
    if unknown_project {
        // A cut prefix can also be the name of a real project. Keep its chats in a separate display group.
        chat.cwd = format!("Cartella non disponibile/{}…", chat.cwd.trim_start_matches('/'));
    }
    Some(Row { chat, unknown_project, waiting, archived, hidden, pinned, asked })
}

/// `{ … }` of zod: each field listed read by its rule (required or not), every other stripped.
type Field<'a> = (&'a str, &'a dyn Fn(&Value) -> Option<Value>, bool);

fn object(value: &Value, fields: &[Field]) -> Option<Value> {
    let o = value.as_object()?;
    let mut kept = Map::new();
    for (key, read, needed) in fields {
        match o.get(*key) {
            None if *needed => return None,
            None => {}
            Some(v) => {
                kept.insert((*key).to_owned(), read(v)?);
            }
        }
    }
    Some(Value::Object(kept))
}

/// `z.number().finite().nonnegative()`: a time, ms since the epoch. One past the last date a
/// clock says (JavaScript's, 8.64e15) is read as that date: a peer's absurd number is a row
/// still, never a wait or a sum that overflows.
fn time(value: &Value) -> Option<Value> {
    number(value).filter(|n| n.is_finite() && *n >= 0.).map(|n| Value::from(n.min(LAST_DATE)))
}

/// The last date JavaScript's `Date` says, in ms since the epoch.
const LAST_DATE: f64 = 8.64e15;

/// `z.string().max(32)`: a word (a provider, a state, a reason).
fn word(value: &Value) -> Option<Value> {
    bounded(value, 32).map(Value::String)
}

/// `z.literal(true)`: said by presence alone; `false` is not absent and refuses.
fn yes(value: &Value) -> Option<Value> {
    (value == &Value::Bool(true)).then_some(Value::Bool(true))
}

/// `z.enum([...])`.
fn choice(value: &Value, words: &[&str]) -> Option<Value> {
    value.as_str().filter(|w| words.contains(w)).map(|w| Value::String(w.to_owned()))
}

/// A row's place in its tree (`orchestra`), cut to what the sidebar reads.
fn orchestra(value: &Value) -> Option<Value> {
    let report = |v: &Value| {
        object(
            v,
            &[
                ("status", &|v| choice(v, &["completed", "failed", "interrupted"]), true),
                ("reason", &word, false),
                ("at", &time, false),
                ("unstarted", &yes, false),
                ("read", &yes, false),
                ("failure", &|v| object(v, &[("class", &word, true)]), false),
            ],
        )
    };
    object(
        value,
        &[
            ("parent", &|v| text(v, is_chat_id).map(Value::String), true),
            ("root", &|v| text(v, |t| t.is_empty() || is_chat_id(t)).map(Value::String), true),
            ("depth", &|v| number(v).filter(|n| n.fract() == 0. && (0. ..=1000.).contains(n)).map(Value::from), true),
            ("shown", &yes, false),
            ("pending", &yes, false),
            ("live", &yes, false),
            ("held", &yes, false),
            ("report", &report, false),
        ],
    )
}

/// What a working Bot is doing (`catalogPulseSchema`).
fn pulse(value: &Value) -> Option<Pulse> {
    let o = value.as_object()?;
    let event = optional(o, "event", |v| {
        let o = v.as_object()?;
        Some(PulseEvent {
            kind: required(o, "type", |v| choice(v, &["started", "received", "sent", "ended"]).and_then(|w| w.as_str().map(str::to_owned)))?,
            at: required(o, "at", |v| time(v).and_then(|t| t.as_f64()))?,
            status: optional(o, "status", |v| choice(v, &["completed", "failed", "interrupted"]).and_then(|w| w.as_str().map(str::to_owned)))?,
        })
    })?;
    Some(Pulse {
        doing: required(o, "doing", |v| choice(v, &["idle", "reasoning", "writing", "tool", "agents", "approval"]).and_then(|w| w.as_str().map(str::to_owned)))?,
        tool: optional(o, "tool", |v| bounded(v, 32))?,
        event,
        at: required(o, "at", |v| time(v).and_then(|t| t.as_f64()))?,
    })
}

/// `z.record(chat, catalogPulseSchema)`: each key a chat's id.
fn pulses(value: &Value) -> Option<std::collections::HashMap<String, Pulse>> {
    value.as_object()?.iter().map(|(chat, v)| is_chat_id(chat).then(|| Some((chat.clone(), pulse(v)?))).flatten()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../../../../packages/connect/fixtures/control-messages.json")).unwrap()
    }

    fn messages<'a>(doc: &'a Value, side: &str, verdict: &str) -> &'a Vec<Value> {
        doc[side][verdict].as_array().unwrap()
    }

    // The shared messages: every valid one read, every invalid one refused, by this mirror as by
    // control-protocol.ts (control-protocol.test.ts reads the same file).
    #[test]
    fn a_lone_utf16_unit_does_not_cost_a_healthy_sibling_row() {
        let cases: Value = serde_json::from_str(include_str!("../../../../packages/contracts/src/fixtures/catalog-deltas.json")).unwrap();
        for case in cases.as_array().unwrap().iter().filter(|c| c["name"].as_str().unwrap().contains("surrogate")) {
            let Some(FromBroker::Catalog(catalog)) = FromBroker::parse(case["frames"][0].as_str().unwrap()) else { panic!("{}", case["name"]) };
            assert_eq!(catalog.rows.len(), 2);
            assert_eq!(catalog.rows[0].chat.title, case["rows"][0]["title"].as_str().unwrap());
            assert_eq!(catalog.rows[1].chat.title, "b");
        }
        let mixed = r#"{"text":"\\uD800 \uD83D\uDE42 \uD800\uD800\uDC00 \uDC00"}"#;
        assert_eq!(read(mixed).unwrap()["text"], "\\uD800 🙂 �𐀀 �");
        assert!(read(r#"{"text":"\ud800\q"}"#).is_none());
    }

    #[test]
    fn the_verdicts_are_those_of_the_schemas() {
        let doc = fixture();
        for (side, parse) in [("fromShell", (|line: &str| FromShell::parse(line).is_some()) as fn(&str) -> bool), ("fromBroker", |line| FromBroker::parse(line).is_some())] {
            let (valid, invalid) = (messages(&doc, side, "valid"), messages(&doc, side, "invalid"));
            assert!(valid.len() >= 6 && invalid.len() >= 6, "{side}");
            for message in valid {
                assert!(parse(&message.to_string()), "{side}: refused a valid message: {message}");
            }
            for message in invalid {
                assert!(!parse(&message.to_string()), "{side}: read an invalid message: {message}");
            }
        }
    }

    // What the shell makes is exactly a valid shape of the shared messages: each valid message read
    // and written again is the same JSON, and the constructors make those very messages.
    #[test]
    fn what_the_shell_says_is_what_the_broker_reads() {
        let doc = fixture();
        for message in messages(&doc, "fromShell", "valid") {
            let parsed = FromShell::parse(&message.to_string()).unwrap();
            let line = parsed.line();
            assert_eq!(line.last(), Some(&b'\n'));
            let again: Value = serde_json::from_slice(&line).unwrap();
            assert_eq!(&again, message, "written again otherwise");
            assert_eq!(FromShell::parse(std::str::from_utf8(&line).unwrap().trim_end()), Some(parsed));
        }
        let pin = Pin::new("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ").unwrap();
        let generation = Generation::new("00112233aabbccdd", 3).unwrap();
        let made = [
            FromShell::Hello { token: Secret::new("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef").unwrap() },
            FromShell::DirectoryWatch,
            FromShell::Wake { why: Why::Wake },
            FromShell::Try { computer: pin.clone() },
            FromShell::lease_open("r1", &pin, "16777220:123456:1763550000", &generation).unwrap(),
            FromShell::lease_close("l1").unwrap(),
        ];
        for (made, message) in made.iter().zip(messages(&doc, "fromShell", "valid")) {
            assert_eq!(&serde_json::from_slice::<Value>(&made.line()).unwrap(), message);
        }
        for why in [Why::Network, Why::Activation] {
            assert!(FromShell::parse(std::str::from_utf8(&FromShell::Wake { why }.line()).unwrap().trim_end()).is_some());
        }
        // What the broker would refuse is never made.
        assert!(FromShell::lease_open("r 1", &pin, "16777220:123456:1763550000", &generation).is_none());
        assert!(FromShell::lease_open("r1", &pin, "1:2", &generation).is_none());
        assert!(FromShell::lease_open("r1", &pin, "1:2:3", &Generation { start: "XYZ".into(), n: 0 }).is_none());
        assert!(FromShell::lease_close(&"l".repeat(65)).is_none());
    }

    #[test]
    fn the_fixture_rows_are_conversations() {
        let doc = fixture();
        let mut rows = 0;
        for message in messages(&doc, "fromBroker", "valid") {
            match FromBroker::parse(&message.to_string()).unwrap() {
                FromBroker::Catalog(catalog) => {
                    for row in &catalog.rows {
                        assert_eq!(row.chat.id, "8f14e45f-ceea-467f-a0e6-0a2a1d5b7c11");
                        assert_eq!(row.chat.provider, cadrega_core_client::Provider::Codex);
                        assert_eq!(row.chat.created_at, Some(1763540000000.));
                        assert_eq!(row.chat.read_at, Some(1763549000000.));
                        assert!(!row.waiting && !row.archived && !row.hidden);
                    }
                    rows += catalog.rows.len();
                }
                FromBroker::Rows(changes) => {
                    assert!(changes.remove.iter().all(|id| is_chat_id(id)));
                    assert!(changes.total >= changes.upsert.len() as u64 || !changes.remove.is_empty());
                    rows += changes.upsert.len();
                }
                _ => {}
            }
        }
        assert!(rows >= 2, "{rows}");
    }

    fn catalog_with(row: Value) -> String {
        serde_json::json!({
            "type": "catalog",
            "computer": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ",
            "incarnation": "1:2:3",
            "generation": { "start": "00112233aabbccdd", "n": 0 },
            "live": true,
            "total": 1,
            "rows": [row],
        })
        .to_string()
    }

    fn a_row() -> Value {
        serde_json::json!({ "id": "c1", "title": "t", "cwd": "/w", "provider": "claude", "state": "idle", "updatedAt": 1, "waiting": false })
    }

    #[test]
    fn a_catalog_still_builds_mainline_conversations_without_local_account_or_model_fields() {
        let mut frame: Value = serde_json::from_str(&catalog_with(a_row())).unwrap();
        frame["rows"].as_array_mut().unwrap().push(serde_json::json!({
            "id": "gemini", "title": "Second chat", "cwd": "/fixture", "provider": "antigravity",
            "state": "approval", "updatedAt": 42, "waiting": true, "archived": true,
            "providerInstanceId": "antigravity:second", "model": "local-only", "effort": "high"
        }));
        frame["total"] = 2.into();
        let Some(FromBroker::Catalog(catalog)) = FromBroker::parse(&frame.to_string()) else {
            panic!("both the minimal row and the Gemini row must deserialize as Conversation");
        };
        assert_eq!(catalog.rows.len(), 2);
        assert_eq!(catalog.rows[0].chat.id, "c1");
        let row = &catalog.rows[1];
        assert_eq!(row.chat.id, "gemini");
        assert_eq!(row.chat.provider, cadrega_core_client::Provider::Antigravity);
        assert_eq!(row.chat.state, cadrega_core_client::RunState::Approval);
        assert!(row.waiting && row.archived);
        assert!(row.chat.model.is_empty() && row.chat.provider_instance_id.is_none() && row.chat.effort.is_none());
    }

    #[test]
    fn the_owning_core_and_its_live_catalog_give_the_same_job_header() {
        let fixture: Value = serde_json::from_str(include_str!("../../../../packages/contracts/src/fixtures/delegation.json")).unwrap();
        let mut local = a_row();
        local["jobOrigin"] = fixture["origin"]["mark"].clone();
        let read_local = |v| serde_json::from_value::<Conversation>(v).unwrap();
        let job = read_local(local.clone());
        assert_eq!(crate::header::origin_words(&job).as_deref(), Some("Affidato da MacBook · Una chat che affida"));
        let read_catalog = |origin: &Value| {
            let mut row = a_row();
            row["jobOrigin"] = origin.clone();
            row["jobInOrchestra"] = true.into();
            let Some(FromBroker::Catalog(catalog)) = FromBroker::parse(&catalog_with(row)) else { panic!("lost the chat") };
            catalog.rows.into_iter().next().unwrap().chat
        };
        let projected = &fixture["origin"]["catalog"];
        assert_eq!(read_catalog(projected).job_origin, job.job_origin);
        assert!(read_catalog(projected).is_hidden_started());
        assert!(!job.is_hidden_started());
        local["jobOrigin"] = projected.clone();
        assert!(read_local(local).job_origin.is_none(), "a local mark also needs its time");
        for bad in fixture["origin"]["invalid"].as_array().unwrap() {
            assert!(read_catalog(bad).job_origin.is_none());
        }
        let mut oversized = projected.clone();
        oversized["askingName"] = "🟣".repeat(33).into();
        assert!(read_catalog(&oversized).job_origin.is_none());
        assert!(read_catalog(&Value::Null).job_origin.is_none());
        assert!(!read_catalog(&Value::Null).is_hidden_started());
    }

    /// A Computer whose catalogue sends no «letta» pair: its rows read as every chat record does
    /// (`with_read_pair`, wire 4's migration), not as the derived reader, which made them 0/0.
    #[test]
    fn a_catalog_without_the_read_pair_reads_as_the_migration() {
        let read = |more: Value| {
            let mut row = a_row();
            row.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            let Some(FromBroker::Catalog(catalog)) = FromBroker::parse(&catalog_with(row)) else { panic!("refused") };
            catalog.rows[0].chat.clone()
        };
        let ended = read(serde_json::json!({ "state": "completed", "turnEndedAt": 50 }));
        assert_eq!((ended.outcome, ended.seen), (1, 0));
        assert!(ended.unseen());
        let seen = read(serde_json::json!({ "state": "completed", "turnEndedAt": 50, "readAt": 60 }));
        assert_eq!((seen.outcome, seen.seen), (1, 1));
        let never = read(serde_json::json!({}));
        assert_eq!((never.outcome, never.seen), (0, 0));
        // Said, the pair is the row's own.
        let said = read(serde_json::json!({ "turnEndedAt": 50, "outcome": 3, "seen": 2 }));
        assert_eq!((said.outcome, said.seen), (3, 2));
    }

    /// The reader's ninth finding: a peer's absurd time is read as the last date a clock says,
    /// a row still; a negative one refuses its row, as zod does.
    #[test]
    fn an_absurd_time_from_a_peer_is_the_last_date() {
        let mut row = a_row();
        row["updatedAt"] = serde_json::json!(1e30);
        row["turnStartedAt"] = serde_json::json!(1e300);
        let Some(FromBroker::Catalog(catalog)) = FromBroker::parse(&catalog_with(row)) else { panic!("refused") };
        assert_eq!(catalog.rows[0].chat.updated_at, LAST_DATE);
        assert_eq!(catalog.rows[0].chat.turn_started_at, Some(LAST_DATE));
        let mut row = a_row();
        row["updatedAt"] = serde_json::json!(-1);
        assert!(!matches!(FromBroker::parse(&catalog_with(row)), Some(FromBroker::Catalog(c)) if !c.rows.is_empty()));
    }

    // The rules the shared messages do not each show, as zod applies them.
    #[test]
    fn rows_are_read_as_zod_and_as_conversations() {
        assert!(FromBroker::parse(&catalog_with(a_row())).is_some());
        let with = |key: &str, value: Value| {
            let mut row = a_row();
            row[key] = value;
            FromBroker::parse(&catalog_with(row))
        };
        // Lengths in UTF-16 units: 200 of «😀» (two units each) is 400.
        assert!(with("title", Value::from("é".repeat(200))).is_some());
        assert!(with("title", Value::from("😀".repeat(100))).is_some());
        assert!(with("title", Value::from("😀".repeat(101))).is_none());
        assert!(with("cwd", Value::from("a".repeat(1025))).is_none());
        assert!(with("provider", Value::from("p".repeat(33))).is_none());
        assert!(with("state", Value::from("s".repeat(33))).is_none());
        assert!(with("id", Value::from("a/b")).is_none());
        assert!(with("id", Value::from("a".repeat(129))).is_none());
        assert!(with("updatedAt", Value::from("1")).is_none());
        assert!(with("waiting", Value::Null).is_none());
        // A field the schema lists, out of its rule, refuses the row (and the frame).
        assert!(with("createdAt", Value::from("yesterday")).is_none());
        assert!(with("createdAt", Value::from(-1)).is_none());
        assert!(with("silent", Value::Bool(false)).is_none());
        let FromBroker::Catalog(catalog) = with("silent", Value::Bool(true)).unwrap() else { panic!() };
        assert!(catalog.rows[0].chat.silent);
        // When its last turn began: on the chat; a time, or the row is refused.
        let FromBroker::Catalog(catalog) = with("turnStartedAt", Value::from(1_000)).unwrap() else { panic!() };
        assert_eq!(catalog.rows[0].chat.turn_started_at, Some(1_000.));
        assert!(with("turnStartedAt", Value::from(-1)).is_none());
        assert!(with("asked", serde_json::json!({ "since": 5, "permission": true })).is_some());
        assert!(with("asked", serde_json::json!({ "since": "3m" })).is_none());
        assert!(with("asked", serde_json::json!({ "permission": false })).is_none(), "said by presence alone");
        assert!(with("projectless", Value::Null).is_none());
        assert!(with("projectless", Value::Bool(false)).is_none());
        assert!(with("archived", Value::Bool(false)).is_none(), "said by presence alone");
        assert!(with("archived", Value::from("yes")).is_none());
        // A field it does not list is stripped, never read: not refused, and never reaching the chat.
        let FromBroker::Catalog(catalog) = with("model", Value::from("gpt-6.2-sol")).unwrap() else { panic!() };
        assert_eq!(catalog.rows[0].chat.model, "", "stripped, as zod strips it");
        assert!(with("somethingNew", serde_json::json!({ "a": [1] })).is_some());
        // `archived`, `hidden` and `pinned` are read for this Mac's filter and «Fissate».
        let FromBroker::Catalog(catalog) = with("archived", Value::Bool(true)).unwrap() else { panic!() };
        assert!(catalog.rows[0].archived && !catalog.rows[0].hidden && !catalog.rows[0].pinned);
        let FromBroker::Catalog(catalog) = with("hidden", Value::Bool(true)).unwrap() else { panic!() };
        assert!(catalog.rows[0].hidden && !catalog.rows[0].archived);
        let FromBroker::Catalog(catalog) = with("pinned", Value::Bool(true)).unwrap() else { panic!() };
        assert!(catalog.rows[0].pinned);
        // A provider or a state this crate does not know is still a chat.
        let FromBroker::Catalog(catalog) = with("provider", Value::from("nuovo")).unwrap() else { panic!() };
        assert_eq!(catalog.rows[0].chat.provider, cadrega_core_client::Provider::Unknown);
    }

    #[test]
    fn frames_are_whole_or_nothing() {
        let good = catalog_with(a_row());
        let mut value: Value = serde_json::from_str(&good).unwrap();
        // Optional is absent, never null.
        value["seenAt"] = Value::Null;
        assert!(FromBroker::parse(&value.to_string()).is_none());
        value["seenAt"] = Value::from(5);
        assert!(FromBroker::parse(&value.to_string()).is_some());
        // Integers are safe ones, zero or more; 3.0 is 3.
        for (n, ok) in [(Value::from(3.0), true), (Value::from(-1), false), (Value::from(1.5), false), (Value::from(9_007_199_254_740_991u64), true), (Value::from(9_007_199_254_740_992u64), false)] {
            value["generation"]["n"] = n.clone();
            assert_eq!(FromBroker::parse(&value.to_string()).is_some(), ok, "n = {n}");
        }
        value["generation"]["n"] = Value::from(0);
        // Unknown fields are ignored, as zod strips them.
        value["extra"] = Value::from("x");
        assert!(FromBroker::parse(&value.to_string()).is_some());
        // Too many rows: nothing.
        value["rows"] = Value::Array(vec![a_row(); 2001]);
        assert!(FromBroker::parse(&value.to_string()).is_none());
        value["rows"] = Value::Array((0..2000).map(|i| { let mut r = a_row(); r["id"] = Value::from(format!("c{i}")); r }).collect());
        assert!(FromBroker::parse(&value.to_string()).is_some());
        // One bad row among good ones: the whole frame is nothing.
        value["rows"][1999]["title"] = Value::from(7);
        assert!(FromBroker::parse(&value.to_string()).is_none());
        for line in ["", "{", "[]", "null", "{\"type\":7}", "{\"type\":\"welcome\"} x"] {
            assert!(FromBroker::parse(line).is_none(), "{line}");
        }
        // A line past 8 MiB (in UTF-16 units) is nothing, whatever it holds.
        let long = format!("{{\"type\":\"welcome\",\"pad\":\"{}\"}}", "a".repeat(LINE_MAX));
        assert!(FromBroker::parse(&long).is_none());
        // Bytes past the bound but units within it are read: three bytes, one unit.
        let wide = format!("{{\"type\":\"welcome\",\"pad\":\"{}\"}}", "€".repeat(LINE_MAX / 2));
        assert!(wide.len() > LINE_MAX && FromBroker::parse(&wide).is_some());
    }

    #[test]
    fn the_computers_list_and_the_leases_by_their_rules() {
        let doc = fixture();
        let list = messages(&doc, "fromBroker", "valid").iter().find(|m| m["type"] == "computers").unwrap().clone();
        let FromBroker::Computers { list: read } = FromBroker::parse(&list.to_string()).unwrap() else { panic!() };
        assert_eq!(read[0].name, "Mac-mini");
        assert_eq!(read[0].status.reach, Reach { state: ReachState::Reachable, road: Some(Road::Bridge), since: None, last_contact: Some(1763550000000.), checked_at: None, why: None });
        let item = list["list"][0].clone();
        let with = |change: &dyn Fn(&mut Value)| {
            let mut item = item.clone();
            change(&mut item);
            FromBroker::parse(&serde_json::json!({ "type": "computers", "list": [item] }).to_string())
        };
        assert!(with(&|i| i["name"] = Value::from("n".repeat(65))).is_none());
        assert!(with(&|i| i["status"]["reach"]["why"] = Value::from("w".repeat(201))).is_none());
        assert!(with(&|i| i["status"]["reach"]["road"] = Value::from("air")).is_none());
        assert!(with(&|i| i["status"]["access"]["state"] = Value::from("maybe")).is_none());
        assert!(with(&|i| i["status"]["version"]["there"] = Value::Null).is_none());
        assert!(with(&|i| i["incarnation"] = Value::from(format!("{}:1:1", "1".repeat(21)))).is_none());
        assert!(FromBroker::parse(&serde_json::json!({ "type": "computers", "list": vec![item.clone(); 65] }).to_string()).is_none());
        assert!(FromBroker::parse(&serde_json::json!({ "type": "computers", "list": vec![item.clone(); 64] }).to_string()).is_some());
        let grant = messages(&doc, "fromBroker", "valid").iter().find(|m| m["type"] == "lease").unwrap().clone();
        let FromBroker::Lease(read) = FromBroker::parse(&grant.to_string()).unwrap() else { panic!() };
        assert_eq!((read.url.as_str(), read.client.as_str()), ("http://127.0.0.1:53123", "lease-abababababababababababababababab"));
        let with = |key: &str, value: Value| {
            let mut grant = grant.clone();
            grant[key] = value;
            FromBroker::parse(&grant.to_string())
        };
        assert!(with("url", Value::from("http://127.0.0.1:123456")).is_none());
        assert!(with("url", Value::from("http://127.0.0.1:1/")).is_none());
        assert!(with("token", Value::from("0".repeat(63))).is_none());
        assert!(with("client", Value::from(format!("lease-{}", "A".repeat(32)))).is_none());
        assert!(with("lease", Value::from("")).is_none());
    }

    #[test]
    fn the_ready_line_and_secrets_never_print_themselves() {
        let token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let line = format!("{READY_PREFIX}{{\"control\":{{\"token\":\"{token}\"}}}}");
        let read = ready_token(line.as_bytes()).unwrap();
        assert_eq!(read.expose(), token);
        assert!(!format!("{read:?}").contains(token));
        let grant = FromBroker::Lease(Grant {
            id: "r1".into(),
            lease: "l1".into(),
            computer: Pin::new(&"A".repeat(43)).unwrap(),
            incarnation: "1:2:3".into(),
            url: "http://127.0.0.1:1".into(),
            token: read.clone(),
            client: format!("lease-{}", "a".repeat(32)),
            generation: Generation::new("00112233aabbccdd", 0).unwrap(),
        });
        assert!(!format!("{grant:?}").contains(token));
        assert!(!format!("{:?}", FromShell::Hello { token: read }).contains(token));
        assert!(is_ready_line(line.as_bytes()) && is_ready_line(b"cadrega-broker-ready") && is_ready_line(b"cadrega-broker-ready{}"));
        assert!(!is_ready_line(b"broker: up"));
        for bad in ["cadrega-broker-ready {}", "cadrega-broker-ready {\"control\":{\"token\":\"ABC\"}}", "cadrega-broker-ready{\"control\":{}}"] {
            assert!(ready_token(bad.as_bytes()).is_none(), "{bad}");
        }
    }

    /// The contracts' rows (`packages/contracts/src/fixtures/catalog-rows.json`): every row
    /// `catalogRow` makes is read, and decodes as a `Conversation` with its facts; every row the
    /// schema refuses is refused here too.
    #[test]
    fn the_contracts_rows_are_read_by_the_same_rule() {
        let doc: Value = serde_json::from_str(include_str!("../../../../packages/contracts/src/fixtures/catalog-rows.json")).unwrap();
        let mut read = 0;
        for case in doc["cases"].as_array().unwrap() {
            let name = case["name"].as_str().unwrap();
            if case["row"].is_null() {
                continue;
            }
            let FromBroker::Catalog(catalog) = FromBroker::parse(&catalog_with(case["row"].clone())).unwrap_or_else(|| panic!("{name}: refused")) else { panic!() };
            let row = &catalog.rows[0];
            let facts = &case["facts"];
            assert_eq!(row.chat.id, case["row"]["id"].as_str().unwrap(), "{name}");
            assert_eq!((row.waiting, row.archived, row.pinned, row.hidden), (facts["waiting"] == true, facts["archived"] == true, facts["pinned"] == true, facts["hidden"] == true), "{name}");
            read += 1;
        }
        assert!(read >= 10, "{read} rows");
        for invalid in doc["invalid"].as_array().unwrap() {
            let why = invalid["why"].as_str().unwrap();
            assert!(FromBroker::parse(&catalog_with(invalid["row"].clone())).is_none(), "{why}: read");
        }
    }

    #[test]
    fn pulses_and_the_kind_of_mac_are_read_by_their_rules() {
        let k = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ";
        let frame = |pulse: Value| serde_json::json!({ "type": "pulse", "computer": k, "incarnation": "1:2:3", "generation": { "start": "00112233aabbccdd", "n": 1 }, "chat": "bot-1", "pulse": pulse }).to_string();
        let Some(FromBroker::Pulse(p)) = FromBroker::parse(&frame(serde_json::json!({ "doing": "tool", "tool": "Bash", "event": { "type": "started", "at": 5 }, "at": 6 }))) else { panic!() };
        assert_eq!((p.chat.as_str(), p.pulse.as_ref().unwrap().doing.as_str()), ("bot-1", "tool"));
        assert!(matches!(FromBroker::parse(&frame(Value::Null)), Some(FromBroker::Pulse(PulseFrame { pulse: None, .. }))));
        assert!(FromBroker::parse(&frame(serde_json::json!({ "doing": "dancing", "at": 1 }))).is_none());
        let mut absent: Value = serde_json::from_str(&frame(Value::Null)).unwrap();
        absent.as_object_mut().unwrap().remove("pulse");
        assert!(FromBroker::parse(&absent.to_string()).is_none(), "required, null or a pulse");
        // The catalog's pulses: keyed by a chat's id.
        let mut catalog: Value = serde_json::from_str(&catalog_with(a_row())).unwrap();
        catalog["pulses"] = serde_json::json!({ "bot-1": { "doing": "idle", "at": 1 } });
        assert!(matches!(FromBroker::parse(&catalog.to_string()), Some(FromBroker::Catalog(Catalog { pulses: Some(_), .. }))));
        catalog["pulses"] = serde_json::json!({ "a/b": { "doing": "idle", "at": 1 } });
        assert!(FromBroker::parse(&catalog.to_string()).is_none());
        // A Computer's kind: one of three, or not said.
        let listed = |machine: Value| {
            let mut item = serde_json::json!({ "computer": k, "name": "Mac-mini", "incarnation": "1:2:3", "status": { "reach": { "state": "reachable" }, "access": { "state": "ok" }, "version": { "state": "same", "here": "1" } } });
            if !machine.is_null() {
                item["machine"] = machine;
            }
            FromBroker::parse(&serde_json::json!({ "type": "computers", "list": [item] }).to_string())
        };
        assert!(matches!(listed(Value::from("desktop")), Some(FromBroker::Computers { list }) if list[0].machine == Some(Machine::Desktop)));
        assert!(matches!(listed(Value::Null), Some(FromBroker::Computers { list }) if list[0].machine.is_none()));
        assert!(listed(Value::from("toaster")).is_none());
    }
}
