//! Per-computer single writer. All disk and Keychain work happens on its
//! mailbox thread. A core connection owns a document, independently of Electron.
use crate::platform::keychain::{Key, Road};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    sync::{
        Arc,
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
mod disk;
pub(crate) use disk::Location;
use disk::{Disk, Records};

const LIMIT: usize = 200;
const ENTRY_BYTES: usize = 256 * 1024;
type Notify = Arc<dyn Fn(Value) + Send + Sync>;
type Migrate = Box<dyn Fn() -> Result<Value, String> + Send>;

fn valid_key(k: &str) -> bool {
    (1..=64).contains(&k.len())
        && k.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn late_snapshot() -> Value {
    json!({"n":u64::MAX,"state":"unavailable","reason":"writeLate","incarnation":1,"attempts":{}})
}
fn refused(op: &str, why: &str, incarnation: u64) -> Value {
    match op {
        "save" => {
            let mut answer = json!({"failed":true});
            if matches!(why, "reading" | "stale" | "notHolder") {
                answer[why] = json!(true);
            }
            answer
        }
        "load" | "read" => {
            json!({"state":"unavailable","reason":why,"incarnation":incarnation,"attempts":{}})
        }
        _ => json!({"refused":why}),
    }
}
enum Message {
    Request {
        doc: u64,
        command: Value,
        notify: Notify,
        reply: mpsc::Sender<Value>,
        deadline: Option<Instant>,
    },
    Gone(u64),
    Flush(mpsc::Sender<bool>),
    Shutdown,
}
#[derive(Clone)]
pub(crate) struct Arbiter {
    tx: mpsc::Sender<Message>,
    reading: Arc<AtomicBool>,
    late: Arc<AtomicBool>,
    within: Duration,
    /// The sealed file written so far (each write is a whole file and two `fsync`).
    writes: Arc<AtomicU64>,
}
impl Arbiter {
    pub fn new(location: Location, pin: &str, migrate: Migrate) -> Self {
        Self::start(location, pin, migrate, Duration::from_secs(10))
    }
    fn start(location: Location, pin: &str, migrate: Migrate, within: Duration) -> Self {
        let (tx, rx) = mpsc::channel();
        let reading = Arc::new(AtomicBool::new(true));
        let late = Arc::new(AtomicBool::new(false));
        let disk = Disk::new(location, pin);
        let writes = disk.writes.clone();
        let store = Self {
            tx,
            reading: reading.clone(),
            late: late.clone(),
            within,
            writes,
        };
        std::thread::spawn(move || {
            let mut state = State::new(disk);
            for message in rx {
                match message {
                    Message::Shutdown => break,
                    Message::Flush(reply) => {
                        let _ = reply.send(!late.load(Ordering::Acquire) && state.reason != Some("writeFailed"));
                    }
                    Message::Gone(doc) => state.gone(doc),
                    Message::Request {
                        doc,
                        command,
                        notify,
                        reply,
                        deadline,
                    } => {
                        let op = command["op"].as_str().unwrap_or("");
                        let expired = || deadline.is_some_and(|end| Instant::now() >= end);
                        if expired() {
                            late.store(true, Ordering::Release);
                        }
                        if late.load(Ordering::Acquire) {
                            notify(late_snapshot());
                            let _ = reply.send(refused(op, "writeLate", 1));
                            continue;
                        }
                        let n = state.n;
                        if reading.load(Ordering::Acquire) {
                            match state.disk.load(&migrate) {
                                Ok(mut records) => {
                                    // Carry the coherent migration snapshot into this incarnation.
                                    // New clear fences, like grants, belong only to the live arbiter.
                                    state.clears = std::mem::take(&mut records.clears);
                                    state.records = records;
                                }
                                Err(reason) => state.fail(reason),
                            }
                            state.n += 1;
                            reading.store(false, Ordering::Release);
                        }
                        let answer = match state.apply(doc, &command, notify) {
                            Ok(value) => value,
                            Err(reason) => {
                                state.fail(reason);
                                refused(op, reason, state.incarnation)
                            }
                        };
                        if expired() {
                            late.store(true, Ordering::Release);
                        }
                        if late.load(Ordering::Acquire) {
                            state.publish(late_snapshot());
                            let _ = reply.send(refused(op, "writeLate", 1));
                            continue;
                        }
                        if state.n != n {
                            state.publish(state.snapshot(None));
                        }
                        let _ = reply.send(answer);
                    }
                }
            }
        });
        store
    }

    pub fn flush(&self, within: Duration) -> bool {
        let (reply, result) = mpsc::channel();
        self.tx.send(Message::Flush(reply)).is_ok() && result.recv_timeout(within) == Ok(true)
    }

    pub fn shutdown(&self) {
        if !self.flush(Duration::from_secs(2)) { eprintln!("drafts: final persistence not confirmed"); }
        let _ = self.tx.send(Message::Shutdown);
    }

    pub fn gone(&self, doc: u64) {
        let _ = self.tx.send(Message::Gone(doc));
    }

    /// How many times the sealed file was written since this archive opened.
    pub fn writes(&self) -> u64 {
        self.writes.load(Ordering::Acquire)
    }

    pub fn request(&self, doc: u64, command: Value, notify: Notify) -> Result<Value, String> {
        let op = command["op"].as_str().unwrap_or("").to_owned();
        if self.late.load(Ordering::Acquire) {
            return Ok(refused(&op, "writeLate", 1));
        }
        let initial = self.reading.load(Ordering::Acquire);
        if initial && !matches!(op.as_str(), "load" | "read") {
            return Ok(refused(&op, "reading", 0));
        }
        let deadline = (!initial).then(|| Instant::now() + self.within);
        let (reply, result) = mpsc::channel();
        self.tx
            .send(Message::Request {
                doc,
                command,
                notify: notify.clone(),
                deadline,
                reply,
            })
            .map_err(|_| cadrega_i18n::t("shell.composer.storageClosed"))?;
        let Some(deadline) = deadline else {
            if op == "read" {
                return Ok(json!({"n":0,"state":"reading","attempts":{}}));
            }
            return result.recv().map_err(|_| cadrega_i18n::t("shell.composer.storageClosed").into());
        };
        match result.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(answer) => Ok(answer),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(cadrega_i18n::t("shell.composer.storageClosed").into()),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.late.store(true, Ordering::Release);
                notify(late_snapshot());
                Ok(refused(&op, "writeLate", 1))
            }
        }
    }
}

struct State {
    disk: Disk,
    records: Records,
    reason: Option<&'static str>,
    incarnation: u64,
    n: u64,
    holder: Option<u64>,
    clears: BTreeMap<String, u64>,
    listeners: BTreeMap<u64, Notify>,
    gone: HashSet<u64>,
    order: BTreeMap<(u64, String), u64>,
    spent: HashSet<String>,
    senders: BTreeMap<String, String>,
}

impl State {
    fn new(disk: Disk) -> Self {
        Self {
            disk,
            records: Default::default(),
            reason: None,
            incarnation: 0,
            n: 0,
            holder: None,
            clears: Default::default(),
            listeners: Default::default(),
            gone: Default::default(),
            order: Default::default(),
            spent: Default::default(),
            senders: Default::default(),
        }
    }
    fn fail(&mut self, reason: &'static str) {
        self.reason = Some(reason);
        self.incarnation += 1;
        self.n += 1;
        self.senders.clear();
    }
    fn gone(&mut self, doc: u64) {
        self.gone.insert(doc);
        self.listeners.remove(&doc);
        self.order.retain(|(owner, _), _| *owner != doc);
        if self.holder == Some(doc) {
            self.senders.clear();
            self.n += 1;
            self.publish(self.snapshot(None));
            self.holder = None;
        }
    }
    fn publish(&self, snapshot: Value) {
        for listener in self.listeners.values() {
            listener(snapshot.clone());
        }
    }
    fn snapshot(&self, only: Option<&str>) -> Value {
        if let Some(reason) = self.reason {
            return json!({"state":"unavailable","reason":reason,"resettable":matches!(reason,"unreadable"|"unopenable"),"incarnation":self.incarnation,"n":self.n,"attempts":{}});
        }
        let mut attempts = serde_json::Map::new();
        for (k, v) in &self.records.attempts {
            if only.is_some_and(|key| key != k) {
                continue;
            }
            let mut shown = json!({"attempt":v,"sending":false});
            if let Some(sender) = self.senders.get(k) {
                shown["sender"] = json!(sender);
                shown["sending"] = json!(true);
            }
            attempts.insert(k.clone(), shown);
        }
        json!({"state":"open","n":self.n,"attempts":attempts})
    }

    fn apply(&mut self, doc: u64, c: &Value, listener: Notify) -> Result<Value, &'static str> {
        let op = c["op"].as_str().unwrap_or("");
        let key = c["key"].as_str().unwrap_or("");
        if self.gone.contains(&doc) {
            return Ok(refused(op, "notHolder", 0));
        }
        self.listeners.entry(doc).or_insert(listener);
        if op == "load" {
            if self.holder.replace(doc).is_some_and(|old| old != doc) && !self.senders.is_empty() {
                self.senders.clear();
                self.n += 1;
            }

            let mut loaded = self.snapshot(c["key"].as_str());
            if self.reason.is_none() {
                let mut drafts = serde_json::Map::new();
                let mut clears = serde_json::Map::new();
                if let Some(key) = c["key"].as_str() {
                    if let Some(d) = self.records.drafts.get(key) {
                        drafts.insert(key.into(), d.clone());
                    }
                    clears.insert(key.into(), json!(self.clear(key)));
                } else {
                    drafts.extend(self.records.drafts.clone());
                    clears.extend(self.clears.iter().map(|(k, n)| (k.clone(), json!(n))));
                }
                loaded["drafts"] = Value::Object(drafts);
                loaded["clears"] = Value::Object(clears);
                loaded["setAside"] = json!(0);
            }
            return Ok(loaded);
        }
        if op == "read" {
            return Ok(self.snapshot(None));
        }
        let grant = c["grant"].as_str().unwrap_or("");
        if matches!(op, "claim" | "begin")
            && (uuid::Uuid::parse_str(grant).is_err() || !self.spent.insert(grant.into()))
        {
            return Ok(json!({"refused":"spent"}));
        }
        if self.holder != Some(doc) {
            return Ok(refused(
                op,
                if op == "finish" {
                    "notSender"
                } else {
                    "notHolder"
                },
                0,
            ));
        }
        if op == "reset" {
            match self.reason {
                None => return Ok(json!({"refused":"notUnavailable"})),
                Some("unreadable" | "unopenable") => (),
                Some(reason) => return Ok(json!({"refused":reason})),
            }
            if c["seen"]["reason"] != json!(self.reason)
                || c["seen"]["incarnation"] != self.incarnation
            {
                return Ok(json!({"refused":"changed"}));
            }
            self.disk.reset()?;
            self.records = Records::default();
            self.reason = None;
            self.incarnation += 1;
            self.n += 1;
            return Ok(json!({"ok":true}));
        }
        if let Some(reason) = self.reason {
            return Ok(refused(op, reason, self.incarnation));
        }
        if op != "finish" && !valid_key(key) {
            return Ok(refused(op, "key", 0));
        }
        match op {
            "save" => self.save(doc, key, c),
            "begin" => self.begin(key, grant, c),
            "claim" | "forget" => {
                let Some(attempt) = self
                    .records
                    .attempts
                    .get(key)
                    .filter(|a| a["attemptId"] == c["attemptId"])
                else {
                    return Ok(json!({"refused":"gone"}));
                };
                if op == "claim" {
                    let yours = !self.senders.contains_key(key);
                    if yours {
                        self.senders.insert(key.into(), grant.into());
                        self.n += 1;
                    }
                    return Ok(json!({"attempt":attempt,"yours":yours,"n":self.n}));
                }
                if self.senders.contains_key(key) {
                    return Ok(json!({"refused":"sending"}));
                }
                let mut answer = json!({});
                if c["to"] == "draft" {
                    if self.records.drafts.contains_key(key) {
                        return Ok(json!({"refused":"draftNotEmpty"}));
                    }
                    let content = &attempt["content"];
                    let mut d = json!({"text": content["text"].as_str().unwrap_or(""), "files":content["attachments"].as_array().cloned().unwrap_or_default()});
                    for field in ["selection", "permissions", "chats", "artifacts", "modes"] {
                        if !content[field].is_null()
                            && (!matches!(field, "chats" | "artifacts" | "modes")
                                || content[field].as_array().is_some_and(|a| !a.is_empty()))
                        {
                            d[field] = content[field].clone();
                        }
                    }
                    self.records.drafts.insert(key.into(), d.clone());
                    self.records.saved.insert(key.into(), now());
                    answer["draft"] = d;
                    answer["clears"] = json!(self.raise(key));
                } else if c["to"] != "nothing" {
                    return Ok(json!({"refused":"command"}));
                }
                self.records.attempts.remove(key);
                self.persist()?;
                self.n += 1;
                answer["n"] = json!(self.n);
                Ok(answer)
            }
            "finish" => {
                let Some(key) = self
                    .senders
                    .iter()
                    .find(|(_, g)| *g == grant)
                    .map(|(k, _)| k.clone())
                else {
                    return Ok(json!({"refused":"notSender"}));
                };
                if c["outcome"]["kind"] == "done" {
                    self.records.attempts.remove(&key);
                } else if c["outcome"]["kind"].is_string() {
                    self.records.attempts.get_mut(&key).unwrap()["state"] = c["outcome"].clone();
                } else {
                    return Ok(json!({"refused":"command"}));
                }
                self.persist()?;
                self.senders.remove(&key);
                self.n += 1;
                Ok(json!({"ok":true}))
            }
            _ => Ok(json!({"refused":"command"})),
        }
    }

    fn persist(&self) -> Result<(), &'static str> {
        self.disk.persist(&self.records, false)
    }
    fn clear(&self, key: &str) -> u64 {
        self.clears.get(key).copied().unwrap_or(0)
    }
    fn raise(&mut self, key: &str) -> u64 {
        let n = self.clears.entry(key.into()).or_default();
        *n += 1;
        *n
    }

    fn save(&mut self, doc: u64, key: &str, c: &Value) -> Result<Value, &'static str> {
        let seq = c["seq"].as_u64().unwrap_or(0);
        let last = self.order.entry((doc, key.into())).or_default();
        if seq <= *last {
            // A newer save of this document's key already came: this one is not written, and its
            // answer says why. The newer save's own answer speaks for the content shown.
            return Ok(json!({"failed":true,"superseded":true}));
        }
        *last = seq;
        if c["clears"] != self.clear(key) {
            return Ok(refused("save", "stale", 0));
        }
        let draft = &c["draft"];
        if draft["text"].as_str().unwrap_or("").is_empty()
            && ["files", "chats", "artifacts", "modes"]
                .iter()
                .all(|k| draft[k].as_array().is_none_or(Vec::is_empty))
        {
            if self.records.drafts.remove(key).is_some() {
                self.records.saved.remove(key);
                self.persist()?;
            }
            return Ok(json!({}));
        }
        if serde_json::to_vec(draft).map_err(|_| "writeFailed")?.len() > ENTRY_BYTES {
            return Ok(json!({"tooLong":true}));
        }
        let mut answer = json!({});
        if self.records.drafts.len() >= LIMIT && !self.records.drafts.contains_key(key) {
            let oldest = self
                .records
                .saved
                .iter()
                .filter(|(k, _)| !self.records.attempts.contains_key(*k))
                .min_by_key(|(_, at)| *at)
                .map(|(k, _)| k.clone());
            if let Some(k) = oldest {
                let lost = self.records.drafts.remove(&k);
                self.records.saved.remove(&k);
                self.records
                    .aside
                    .push(json!({"chat":k,"draft":lost,"at":now()}));
                if self.records.aside.len() > LIMIT {
                    self.records.aside.remove(0);
                }
                answer["setAside"] = json!(1);
            }
        }
        self.records.drafts.insert(key.into(), draft.clone());
        self.records.saved.insert(key.into(), now());
        self.persist()?;
        Ok(answer)
    }

    fn begin(&mut self, key: &str, grant: &str, c: &Value) -> Result<Value, &'static str> {
        if c["clears"] != self.clear(key) {
            return Ok(json!({"refused":"stale"}));
        }
        if let Some(a) = self.records.attempts.get(key) {
            return Ok(json!({"attempt":a,"yours":false,"n":self.n}));
        }
        let content = &c["content"];
        if !content.is_object() {
            return Ok(json!({"refused":"command"}));
        }
        if serde_json::to_vec(content)
            .map_err(|_| "writeFailed")?
            .len()
            > ENTRY_BYTES
        {
            return Ok(json!({"refused":"tooLong"}));
        }
        if self.records.attempts.len() >= LIMIT {
            return Ok(json!({"refused":"full"}));
        }
        let mut ids = json!({"queueId":id()});
        if content["conversationId"].as_str().is_none_or(str::is_empty) {
            ids["launchId"] = json!(id());
        }
        let a = json!({"attemptId":id(),"ids":ids,"at":now(),"content":content});
        self.records.attempts.insert(key.into(), a.clone());
        self.records.drafts.remove(key);
        self.records.saved.remove(key);
        let clears = self.raise(key);
        self.persist()?;
        self.n += 1;
        self.senders.insert(key.into(), grant.into());
        Ok(json!({"attempt":a,"yours":true,"clears":clears,"n":self.n}))
    }
}

use super::{
    ComposerComputer,
    drafts::{DraftStore, DraftUpdates},
};
use std::sync::Mutex;

pub(crate) struct Document {
    computer: ComposerComputer,
    token: u64,
    store: Arbiter,
    updates: Arc<Mutex<DraftUpdates>>,
    notify: Notify,
}
impl Document {
    pub fn new(computer: ComposerComputer, token: u64, store: Arbiter, publish: Notify) -> Self {
        let updates = Arc::new(Mutex::new(DraftUpdates::default()));
        let changes = updates.clone();
        let notify = Arc::new(move |snapshot: Value| {
            let mut observed = changes.lock().unwrap();
            let before = observed.n;
            observed.take(&snapshot);
            if before != observed.n {
                drop(observed);
                publish(snapshot);
            }
        });
        Self {
            computer,
            token,
            store,
            updates,
            notify,
        }
    }
}
impl DraftStore for Document {
    fn computer(&self) -> &ComposerComputer {
        &self.computer
    }
    fn snapshot(&self) -> DraftUpdates {
        if self.store.late.load(Ordering::Acquire) {
            return DraftUpdates {
                n: Some(u64::MAX),
                ..Default::default()
            };
        }
        self.updates.lock().unwrap().clone()
    }
    fn command(&self, command: Value) -> Result<Value, String> {
        self.store.request(self.token, command, self.notify.clone())
    }
    fn close_document(&self) {
        let mut updates = self.updates.lock().unwrap();
        updates.n = Some(u64::MAX);
        updates.senders.clear();
        self.store.gone(self.token);
    }
    fn writes(&self) -> Option<u64> {
        Some(self.store.writes())
    }
}

#[cfg(test)]
mod tests;
