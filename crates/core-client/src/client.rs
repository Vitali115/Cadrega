//! The core's commands: `POST /rpc` with `{ method, ...params }`, answered `{ result }` or
//! `{ error }` (packages/core/src/server.ts). Each call runs on a thread of its own with a
//! blocking HTTP client, so the caller never waits: it gets a future, or a callback, and a
//! GPUI app awaits the future in a task. A slow command (models.list asks every provider)
//! holds no other.
use crate::appearance::Appearance;
use crate::error::Error;
use crate::events::EventStream;
use crate::style::{StyleDoc, StyleList};
use crate::types::{Bootstrap, Conversation, FlagOp, ModelCatalog, NewConversation, ReadMarker, StopAnswer, StopTarget};
use crate::workspace::{SidebarSnapshot, WorkspaceSnapshot};
use futures::channel::oneshot;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

/// What /rpc reads at most, in JavaScript's characters (UTF-16 units).
const RPC_LIMIT: usize = 256_000;
/// As the web transport: a minute, and half an hour for a fork or an update
/// download (the core allows 29 minutes for the latter).
const TIMEOUT: Duration = Duration::from_secs(60);
const LONG_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// A bootstrap of thousands of chats is a few megabytes; nothing the core sends comes close.
const ANSWER_LIMIT: u64 = 1 << 30;

/// How many commands a client runs at once, how many wait for a place, and how many bytes one
/// answer may hold (Astra's review of S1, 3). A command past those waiting is refused at once
/// (`Error::Busy`), before any thread is made; at most `at_once` threads run a client's commands.
/// This Mac's own core keeps its client unbounded (`Client::new`): a paired Computer's reader is
/// bounded (`READER`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CallLimits {
    pub at_once: usize,
    pub waiting: usize,
    pub answer_bytes: u64,
    /// What its event streams hold for their reader at most (inbox.rs).
    pub stream: crate::inbox::StreamBound,
}

impl CallLimits {
    /// A paired Computer's native reader. It asks, for the chat in front, a page (100 records with
    /// their whole runs), its executions, its chapters and a few turns' summaries: 4 at once and 16
    /// waiting hold every burst it makes (a selection is a page, executions and chapters; a window
    /// slid, one more page). An answer may hold 32 MiB, the door's bound for `timeline.page` (8 MiB
    /// for the others): never lower than the door's for any method, so an answer the door passes is
    /// never refused here. Whatever ends a command (an answer, a 502 or 504 of the door, a transport
    /// error) frees its place; nothing is asked again by the gate.
    pub const READER: CallLimits = CallLimits { at_once: 4, waiting: 16, answer_bytes: 32 << 20, stream: crate::inbox::StreamBound::READER };
}

/// The commands of a bounded client: those running, and those waiting for a place, run in order
/// by the threads already running (`CallLimits`).
struct Gate {
    limits: CallLimits,
    state: std::sync::Mutex<GateState>,
}

#[derive(Default)]
struct GateState {
    running: usize,
    waiting: std::collections::VecDeque<Box<dyn FnOnce() + Send>>,
}

impl Gate {
    /// `job` run now on a thread of the gate's (one more, under `at_once`), queued for one already
    /// running, or refused (`busy`, called on this thread).
    fn admit(self: &Arc<Self>, job: Box<dyn FnOnce() + Send>, busy: impl FnOnce()) {
        self.admit_with(job, busy, |work| std::thread::Builder::new().name("core-call".into()).spawn(work).map(drop));
    }

    /// `admit`, with the thread made by `spawn`. The state stays locked until `spawn` has answered:
    /// a command queued meanwhile would otherwise wait for a worker that was never made. The worker
    /// takes the lock only once its first command has run, so holding it here blocks nobody.
    fn admit_with(
        self: &Arc<Self>,
        job: Box<dyn FnOnce() + Send>,
        busy: impl FnOnce(),
        spawn: impl FnOnce(Box<dyn FnOnce() + Send>) -> std::io::Result<()>,
    ) {
        let mut state = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if state.running < self.limits.at_once {
            state.running += 1;
            let gate = self.clone();
            let spawned = spawn(Box::new(move || {
                let mut next = Some(job);
                while let Some(job) = next.take() {
                    job();
                    let mut state = gate.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                    next = state.waiting.pop_front();
                    if next.is_none() {
                        state.running -= 1;
                    }
                }
            }));
            if spawned.is_err() {
                // No thread: the place it took is given back, before anyone sees it, and the
                // command refused, as a full gate's.
                state.running -= 1;
                drop(state);
                busy();
            }
        } else if state.waiting.len() < self.limits.waiting {
            state.waiting.push_back(job);
        } else {
            drop(state);
            busy();
        }
    }
}

/// Where the core listens and the key it was started with. It listens on 127.0.0.1 only and
/// checks that the Host is exactly `127.0.0.1:<port>`; the token is new at every start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Endpoint {
    port: u16,
    token: String,
}

impl Endpoint {
    /// The `url` and `token` the helper reports (`{ type: "ready", url, token }`).
    pub fn new(url: &str, token: &str) -> Result<Endpoint, Error> {
        let rest = url.trim().strip_prefix("http://127.0.0.1:").ok_or_else(|| not_core(url))?;
        let port = rest.trim_end_matches('/').parse::<u16>().map_err(|_| not_core(url))?;
        if token.is_empty() || token.contains(char::is_whitespace) {
            return Err(Error::Connection("the core's token is empty or malformed".into()));
        }
        Ok(Endpoint { port, token: token.to_owned() })
    }

    /// `http://127.0.0.1:<port>/#<token>`, or the whole line the core prints when it runs on
    /// its own: `Cadrega 3: http://127.0.0.1:<port>/#<token>`.
    pub fn parse(address: &str) -> Result<Endpoint, Error> {
        let address = address.trim();
        let address = address.strip_prefix("Cadrega 3:").map(str::trim).unwrap_or(address);
        let (url, token) = address.split_once('#').ok_or_else(|| not_core(address))?;
        Endpoint::new(url, token)
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    /// `http://127.0.0.1:<port>`, the only origin the core accepts in an Origin header.
    pub fn origin(&self) -> String {
        format!("http://{}", self.host())
    }

    /// The Host header the core expects.
    pub fn host(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }
}

fn not_core(address: &str) -> Error {
    Error::Connection(format!("«{address}» is not the core's address (http://127.0.0.1:<port>)"))
}

/// The core, for one window. Cheap to clone: clones share the connections and the client id.
#[derive(Clone)]
pub struct Client {
    inner: Arc<Inner>,
}

struct Inner {
    endpoint: Endpoint,
    agent: ureq::Agent,
    client_id: String,
    /// Bounded clients' commands (`CallLimits`); none: a thread per command, as this Mac's core's.
    gate: Option<Arc<Gate>>,
    /// The most bytes one answer may hold.
    answer_limit: u64,
    /// What its event streams hold for their reader at most (inbox.rs); none, everything.
    stream_bound: Option<crate::inbox::StreamBound>,
    /// Numbers this client's batches of ops: one sent again after a timeout is answered with
    /// the revision it made, not applied twice.
    seq: std::sync::atomic::AtomicU64,
    /// The batches of ops, one after the other on one thread: the core takes a batch numbered
    /// below the last it applied as already applied, so two in flight at once could lose one.
    applies: std::sync::Mutex<Option<std::sync::mpsc::Sender<Apply>>>,
}

/// A batch of ops waiting its turn: the method, the ops, where its answer goes.
type Apply = (&'static str, Vec<Value>, oneshot::Sender<Result<Applied, Error>>);

/// What applying a batch of ops made.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
pub struct Applied {
    pub revision: u64,
}

/// The answer to a call, once it comes. Dropping it does not stop the call: the core does
/// what it was asked, and the answer is thrown away.
#[must_use = "the call is made anyway; await this for its answer"]
pub struct Call<T>(oneshot::Receiver<Result<T, Error>>);

impl<T> Future for Call<T> {
    type Output = Result<T, Error>;
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        Pin::new(&mut self.0).poll(cx).map(|answer| answer.unwrap_or(Err(Error::Closed)))
    }
}

impl Client {
    pub fn new(endpoint: Endpoint) -> Client {
        // Identifies this window's live connection: folder watches and agent lanes are held per client.
        Client::with_id(endpoint, uuid::Uuid::new_v4().to_string())
    }

    /// A client whose id is given: a broker's door admits only the id it gave with the lease
    /// (`.test-data/connect/guscio-centrale.md`, §3), on every `/events` and `events.scopes`.
    pub fn with_id(endpoint: Endpoint, client_id: String) -> Client {
        Client::build(endpoint, client_id, None)
    }

    /// A client whose id is given, its commands bounded (`CallLimits`): a paired Computer's reader.
    pub fn limited(endpoint: Endpoint, client_id: String, limits: CallLimits) -> Client {
        Client::build(endpoint, client_id, Some(limits))
    }

    fn build(endpoint: Endpoint, client_id: String, limits: Option<CallLimits>) -> Client {
        let agent = ureq::Agent::config_builder()
            // The core's 4xx carry its reason in the body: they are answers, not failures.
            .http_status_as_error(false)
            // Node closes an idle connection after 5 s: one kept longer may be closed as it is used.
            .max_idle_age(Duration::from_secs(4))
            .timeout_connect(Some(Duration::from_secs(5)))
            .user_agent("cadrega-core-client")
            .build()
            .into();
        let gate = limits.map(|limits| Arc::new(Gate { limits, state: Default::default() }));
        let answer_limit = limits.map_or(ANSWER_LIMIT, |l| l.answer_bytes);
        let stream_bound = limits.map(|l| l.stream);
        Client { inner: Arc::new(Inner { endpoint, agent, client_id, gate, answer_limit, stream_bound, seq: std::sync::atomic::AtomicU64::new(0), applies: Default::default() }) }
    }

    pub fn endpoint(&self) -> &Endpoint {
        &self.inner.endpoint
    }

    /// The id the event stream connects with, and that `workspace.watch`, `events.scopes` and
    /// the `*.apply` commands name: what the core holds for this window is held under it.
    pub fn client_id(&self) -> &str {
        &self.inner.client_id
    }

    /// Runs a command on this thread. `params` is an object (or null) without `method`.
    pub fn call_blocking(&self, method: &str, params: Value) -> Result<Value, Error> {
        let body = command(method, params)?;
        // A saved file has its own route, without /rpc's limit (as the web transport).
        let path = if method == "files.write" { "/files" } else { "/rpc" };
        if path == "/rpc" && body.len() > RPC_LIMIT && body.encode_utf16().count() > RPC_LIMIT {
            return Err(Error::TooLarge(format!("{method}: a command is limited to {RPC_LIMIT} characters")));
        }
        let timeout = if matches!(method, "fork.create" | "app.update.download") { LONG_TIMEOUT } else { TIMEOUT };
        let endpoint = &self.inner.endpoint;
        let mut response = self
            .inner
            .agent
            .post(format!("{}{path}", endpoint.origin()))
            .config()
            .timeout_global(Some(timeout))
            .build()
            .header("Authorization", format!("Bearer {}", endpoint.token))
            .content_type("application/json")
            .send(body.as_bytes())
            .map_err(transport)?;
        let status = response.status().as_u16();
        let text = response.body_mut().with_config().limit(self.inner.answer_limit).read_to_string().map_err(transport)?;
        answer(status, &text)
    }

    /// Runs a command on a thread and hands its answer, read as `T`, to `done` on that thread.
    pub fn call_with<T, F>(&self, method: &str, params: Value, done: F)
    where
        T: DeserializeOwned,
        F: FnOnce(Result<T, Error>) + Send + 'static,
    {
        let client = self.clone();
        let method = method.to_owned();
        // Shared by the job and its refusal: whichever runs takes it.
        let done = Arc::new(std::sync::Mutex::new(Some(done)));
        let refuse = (done.clone(), method.clone());
        let job: Box<dyn FnOnce() + Send> = Box::new(move || {
            // Read off the caller's thread too: a bootstrap is the largest thing it reads.
            let answer = client.call_blocking(&method, params).and_then(|value| {
                serde_json::from_value(value).map_err(|error| Error::Decode(format!("{method}: {error}")))
            });
            if let Some(done) = take_once(&done) {
                done(answer)
            }
        });
        match &self.inner.gate {
            Some(gate) => gate.admit(job, move || {
                let (done, method) = refuse;
                if let Some(done) = take_once(&done) {
                    done(Err(Error::Busy(format!("{method}: as many commands run and wait as this client may"))))
                }
            }),
            None => {
                if let Err(error) = std::thread::Builder::new().name("core-call".into()).spawn(job) {
                    // The job went with the thread that never started: its answer is the refusal.
                    let (done, method) = refuse;
                    if let Some(done) = take_once(&done) {
                        done(Err(Error::Connection(format!("{method}: no thread for the core's call: {error}"))))
                    }
                }
            }
        }
    }

    /// Runs a command on a thread; the future gives its answer read as `T`.
    pub fn call_as<T: DeserializeOwned + Send + 'static>(&self, method: &str, params: Value) -> Call<T> {
        let (sender, receiver) = oneshot::channel();
        self.call_with(method, params, move |answer| {
            let _ = sender.send(answer);
        });
        Call(receiver)
    }

    /// An attachment's bytes (`/attachments/<id>`, as the web transport's `attachmentURL`), read
    /// on a thread of its own: the native timeline's pictures. At most `limit` bytes.
    pub fn attachment(&self, id: &str, limit: u64) -> Call<Vec<u8>> {
        let (sender, receiver) = oneshot::channel();
        let client = self.clone();
        let id = id.to_owned();
        let spawned = std::thread::Builder::new()
            .name("core-attachment".into())
            .spawn(move || {
                let endpoint = &client.inner.endpoint;
                let url = format!("{}/attachments/{}?token={}", endpoint.origin(), crate::events::encode(&id), crate::events::encode(&endpoint.token));
                let answer = client.inner.agent.get(url).config().timeout_global(Some(TIMEOUT)).build().call().map_err(transport).and_then(|mut r| {
                    if r.status().as_u16() != 200 {
                        return Err(Error::Rejected(format!("attachment {id}: HTTP {}", r.status().as_u16())));
                    }
                    r.body_mut().with_config().limit(limit).read_to_vec().map_err(transport)
                });
                let _ = sender.send(answer);
            });
        if let Err(error) = spawned {
            return failed(Error::Connection(format!("no thread for the core's attachment: {error}")));
        }
        Call(receiver)
    }

    /// A read capability for one resource, signed with this client's token (capability.rs): what a
    /// window on another Computer reads a board's or widget's still with, as its page does.
    pub fn read_capability(&self, element: &crate::capability::ReadElement, route: &str, params: &[(&str, &str)], selectors: &[(&str, &str)]) -> String {
        crate::capability::read_capability(&self.inner.endpoint.token, element, route, params, selectors)
    }

    /// The bytes at a path of the core's (`/widgets/posters/<file>?key=…`, as the web transport
    /// builds it with the canvas's key), read on a thread of its own. At most `limit` bytes.
    pub fn fetch(&self, path: &str, limit: u64) -> Call<Vec<u8>> {
        let (sender, receiver) = oneshot::channel();
        let client = self.clone();
        let path = path.to_owned();
        let spawned = std::thread::Builder::new()
            .name("core-fetch".into())
            .spawn(move || {
                let url = format!("{}{}", client.inner.endpoint.origin(), path);
                let answer = client.inner.agent.get(url).config().timeout_global(Some(TIMEOUT)).build().call().map_err(transport).and_then(|mut r| {
                    if r.status().as_u16() != 200 {
                        return Err(Error::Rejected(format!("{path}: HTTP {}", r.status().as_u16())));
                    }
                    r.body_mut().with_config().limit(limit).read_to_vec().map_err(transport)
                });
                let _ = sender.send(answer);
            });
        if let Err(error) = spawned {
            return failed(Error::Connection(format!("no thread for the core's fetch: {error}")));
        }
        Call(receiver)
    }

    /// Runs a command on a thread; the future gives its answer as JSON.
    pub fn call(&self, method: &str, params: Value) -> Call<Value> {
        self.call_as(method, params)
    }

    /// The live events, from the conversation `conversation_id` ("" for none: only what
    /// every window receives). See `EventStream`.
    pub fn events(&self, conversation_id: &str) -> (EventStream, crate::inbox::Events) {
        EventStream::open(self.inner.endpoint.clone(), self.inner.client_id.clone(), conversation_id, self.inner.stream_bound)
    }

    /// Artefatti v3: an attached artifact's picture and shape (`artifacts.thumb`). This Mac's core
    /// alone answers it: another Computer's refuses it from here.
    /// `appearance` ("dark", "light"): the window's look, which a widget's still is made for.
    pub fn artifact_thumb(&self, reference: &crate::ArtifactRef, appearance: &str) -> Call<crate::artifacts::ArtifactThumb> {
        self.call_as("artifacts.thumb", json!({ "ref": reference, "appearance": appearance }))
    }

    /// Every chat (newest first), approvals, providers and what the Bots are doing.
    pub fn bootstrap(&self) -> Call<Bootstrap> {
        self.call_as("bootstrap", Value::Null)
    }

    /// Marks a chat read, or, `unread`, its last message new again. Only what was said since
    /// the last read moves the marker.
    pub fn conversation_read(&self, conversation_id: &str, unread: bool) -> Call<ReadMarker> {
        let mut params = json!({ "conversationId": conversation_id });
        if unread {
            params["unread"] = Value::Bool(true);
        }
        self.call_as("conversation.read", params)
    }

    /// Wire 4: the chat was shown up to its outcome `through` (a visit, «Segna come letta»); the
    /// core applies `seen = max(seen, min(through, outcome))` and answers the pair once written.
    pub fn conversation_read_through(&self, conversation_id: &str, through: u64) -> Call<ReadMarker> {
        self.call_as("conversation.read", read_through(conversation_id, through))
    }

    /// Wire 4: «Segna come non letta», `seen = max(0, outcome - 1)`.
    pub fn conversation_mark_unread(&self, conversation_id: &str) -> Call<ReadMarker> {
        self.call_as("conversation.read", mark_unread(conversation_id))
    }

    /// Wire 4: the Stop of the object shown, never of the chat as a whole.
    pub fn run_cancel(&self, conversation_id: &str, target: &StopTarget) -> Call<StopAnswer> {
        self.call_as("run.cancel", run_cancel(conversation_id, target))
    }

    /// Wire 4: one pin or one archive, alone and unnumbered: the form a window may send to another
    /// Computer's core (its row's menu). A refusal is a 409 with its reason (`Error::refusal`).
    pub fn sidebar_flag(&self, op: &FlagOp) -> Call<Applied> {
        self.call_as("sidebar.apply", sidebar_flag(op))
    }

    /// A chat's new title (a Bot is renamed from its settings, and the core refuses it here).
    pub fn conversation_rename(&self, conversation_id: &str, title: &str) -> Call<Conversation> {
        self.call_as("conversation.rename", json!({ "conversationId": conversation_id, "title": title }))
    }

    /// «Rigenera titolo»: the core writes the chat's title again with a one-shot model call beside
    /// the chat (core titles.ts), over any title it has. Answers the updated chat, or a refusal
    /// whose reason the menu can say (no model available, the time ran out).
    pub fn conversation_retitle(&self, conversation_id: &str) -> Call<Conversation> {
        self.call_as("conversation.retitle", json!({ "conversationId": conversation_id }))
    }

    pub fn conversation_create(&self, new: &NewConversation) -> Call<Conversation> {
        match serde_json::to_value(new) {
            Ok(params) => self.call_as("conversation.create", params),
            Err(error) => failed(Error::Decode(error.to_string())),
        }
    }

    /// Tabs, panel layouts per chat and the panel's size; null before the first save.
    pub fn workspace_get(&self) -> Call<WorkspaceSnapshot> {
        self.call_as("workspace.get", Value::Null)
    }

    /// Pins, project order, folds, the sidebar's view, width and whether it is put away.
    pub fn sidebar_get(&self) -> Call<SidebarSnapshot> {
        self.call_as("sidebar.get", Value::Null)
    }

    /// Theme, glass, font and the chrome's colours; null before the first save, which means
    /// `Appearance::default()`.
    pub fn appearance_get(&self) -> Call<Option<Appearance>> {
        self.call_as("appearance.get", Value::Null)
    }

    /// The styles, which one is in use and whether the Bots' light is on.
    pub fn style_list(&self) -> Call<StyleList> {
        self.call_as("style.list", Value::Null)
    }

    pub fn style_get(&self, id: &str) -> Call<Option<StyleDoc>> {
        self.call_as("style.get", json!({ "id": id }))
    }

    /// The models of every provider account; `refresh` asks the providers again.
    pub fn models_list(&self, refresh: bool) -> Call<ModelCatalog> {
        self.call_as("models.list", if refresh { json!({ "refresh": true }) } else { Value::Null })
    }

    /// Changes to the workspace as operations, answered by a `workspace` push to every window
    /// (being added beside this crate: the operations stay JSON until their shape settles).
    pub fn workspace_apply(&self, ops: Vec<Value>) -> Call<Applied> {
        self.apply("workspace.apply", ops)
    }

    /// As `workspace_apply`, for the sidebar.
    pub fn sidebar_apply(&self, ops: Vec<Value>) -> Call<Applied> {
        self.apply("sidebar.apply", ops)
    }

    /// A batch of ops, sent after those asked before it have been answered, and numbered
    /// when it goes: in the order they were asked, whatever the threads do.
    fn apply(&self, method: &'static str, ops: Vec<Value>) -> Call<Applied> {
        let (sender, receiver) = oneshot::channel();
        let mut lane = self.inner.applies.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let lane = lane.get_or_insert_with(|| {
            let (lane, batches) = std::sync::mpsc::channel::<Apply>();
            // The thread holds the client for as long as the client is used: one per app.
            let client = self.clone();
            std::thread::Builder::new()
                .name("core-apply".into())
                .spawn(move || {
                    for (method, ops, done) in batches {
                        let seq = client.next_seq();
                        let answer = client.call_blocking(method, json!({ "ops": ops, "clientId": client.client_id(), "seq": seq })).and_then(|value| {
                            serde_json::from_value(value).map_err(|error| Error::Decode(format!("{method}: {error}")))
                        });
                        let _ = done.send(answer);
                    }
                })
                .expect("a thread for the core's batches");
            lane
        });
        if let Err(std::sync::mpsc::SendError((_, _, done))) = lane.send((method, ops, sender)) {
            let _ = done.send(Err(Error::Closed));
        }
        Call(receiver)
    }

    fn next_seq(&self) -> u64 {
        self.inner.seq.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1
    }
}

/// A call's answer, taken once by whichever of the job and its refusal runs, with the lock let go
/// before the caller hands it on: a callback that panics or calls back in never holds (or
/// poisons) the slot, and one poisoned anyway still gives what it holds.
fn take_once<F>(slot: &std::sync::Mutex<Option<F>>) -> Option<F> {
    slot.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take()
}

fn failed<T>(error: Error) -> Call<T> {
    let (sender, receiver) = oneshot::channel();
    let _ = sender.send(Err(error));
    Call(receiver)
}

/// Wire 4's request forms, the parameters as they go (the fixtures' tests read these).
pub(crate) fn read_through(conversation_id: &str, through: u64) -> Value {
    json!({ "conversationId": conversation_id, "through": through })
}

pub(crate) fn mark_unread(conversation_id: &str) -> Value {
    json!({ "conversationId": conversation_id, "unread": true })
}

pub(crate) fn run_cancel(conversation_id: &str, target: &StopTarget) -> Value {
    json!({ "conversationId": conversation_id, "target": target })
}

pub(crate) fn sidebar_flag(op: &FlagOp) -> Value {
    json!({ "ops": [op] })
}

/// The body /rpc reads: the parameters with the method among them.
fn command(method: &str, params: Value) -> Result<String, Error> {
    let mut map = match params {
        Value::Object(map) => map,
        Value::Null => Map::new(),
        other => return Err(Error::Rejected(format!("{method}: parameters are an object, not {other}"))),
    };
    map.insert("method".into(), Value::String(method.into()));
    serde_json::to_string(&map).map_err(|error| Error::Decode(error.to_string()))
}

/// `{ result }` (absent when the result was undefined), or the error the status says.
fn answer(status: u16, text: &str) -> Result<Value, Error> {
    if status != 200 {
        return Err(Error::from_status(status, text));
    }
    let mut data: Value = serde_json::from_str(&crate::push::mend_surrogates(text)).map_err(|error| Error::Decode(error.to_string()))?;
    if let Some(error) = data.get("error").and_then(Value::as_str) {
        return Err(Error::Rejected(error.to_owned()));
    }
    Ok(data.get_mut("result").map(Value::take).unwrap_or(Value::Null))
}

fn transport(error: ureq::Error) -> Error {
    match error {
        ureq::Error::Io(error) => Error::Connection(error.to_string()),
        other => Error::Connection(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batches_go_one_after_the_other_in_the_order_asked() {
        use std::io::{BufRead, BufReader, Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        // A core that answers each batch slowly, one connection at a time, noting the order.
        let seen = Arc::new(std::sync::Mutex::new(Vec::<(String, u64)>::new()));
        let noted = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming().take(4) {
                let mut stream = stream.unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut length = 0;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" {
                        break;
                    }
                    if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        length = n.trim().parse().unwrap();
                    }
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                let body: Value = serde_json::from_slice(&body).unwrap();
                noted.lock().unwrap().push((body["ops"][0]["n"].to_string(), body["seq"].as_u64().unwrap()));
                std::thread::sleep(std::time::Duration::from_millis(30));
                let answer = r#"{"result":{"revision":1}}"#;
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}", answer.len());
            }
        });
        let client = Client::new(Endpoint::new(&format!("http://127.0.0.1:{port}"), "t").unwrap());
        let calls: Vec<_> = (1..=4).map(|n| if n % 2 == 1 { client.workspace_apply(vec![json!({ "n": n })]) } else { client.sidebar_apply(vec![json!({ "n": n })]) }).collect();
        for call in calls {
            assert_eq!(futures::executor::block_on(call), Ok(Applied { revision: 1 }));
        }
        assert_eq!(*seen.lock().unwrap(), vec![("1".into(), 1), ("2".into(), 2), ("3".into(), 3), ("4".into(), 4)]);
    }

    #[test]
    fn a_thread_that_cannot_be_made_leaves_no_command_waiting() {
        let limits = CallLimits { at_once: 1, waiting: 1, ..CallLimits::READER };
        let gate = Arc::new(Gate { limits, state: Default::default() });
        let (ran, done) = std::sync::mpsc::channel();
        let refused = std::sync::atomic::AtomicBool::new(false);
        let mut other = None;
        gate.admit_with(
            Box::new(|| panic!("a command whose thread was never made ran")),
            || refused.store(true, std::sync::atomic::Ordering::SeqCst),
            |_| {
                // A second command asks for a place while the first thread is being made.
                let gate = gate.clone();
                let ran = ran.clone();
                other = Some(std::thread::spawn(move || gate.admit(Box::new(move || ran.send(()).unwrap()), || panic!("refused"))));
                std::thread::sleep(Duration::from_millis(50));
                Err(std::io::Error::other("no threads left"))
            },
        );
        assert!(refused.load(std::sync::atomic::Ordering::SeqCst));
        other.unwrap().join().unwrap();
        done.recv_timeout(Duration::from_secs(5)).expect("the second command ran on a thread of its own");
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let state = gate.state.lock().unwrap();
            if state.running == 0 {
                assert!(state.waiting.is_empty());
                break;
            }
            drop(state);
            assert!(std::time::Instant::now() < deadline, "the gate's place was never given back");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn endpoint_reads_the_line_the_core_prints() {
        let endpoint = Endpoint::parse("Cadrega 3: http://127.0.0.1:51234/#ab12").unwrap();
        assert_eq!(endpoint.port(), 51234);
        assert_eq!(endpoint.token(), "ab12");
        assert_eq!(endpoint.host(), "127.0.0.1:51234");
        assert_eq!(endpoint.origin(), "http://127.0.0.1:51234");
        assert_eq!(Endpoint::new("http://127.0.0.1:51234", "ab12").unwrap(), endpoint);
        assert!(Endpoint::parse("http://localhost:51234/#ab12").is_err());
        assert!(Endpoint::parse("http://127.0.0.1:51234/").is_err());
        assert!(Endpoint::new("http://127.0.0.1:51234", "").is_err());
    }

    #[test]
    fn command_puts_the_method_among_the_parameters() {
        let body: Value = serde_json::from_str(&command("conversation.read", json!({ "conversationId": "c" })).unwrap()).unwrap();
        assert_eq!(body, json!({ "method": "conversation.read", "conversationId": "c" }));
        assert_eq!(command("bootstrap", Value::Null).unwrap(), r#"{"method":"bootstrap"}"#);
        assert!(command("bootstrap", json!([1])).is_err());
    }

    #[test]
    fn answers_read_as_the_core_writes_them() {
        assert_eq!(answer(200, r#"{"result":{"saved":true}}"#), Ok(json!({ "saved": true })));
        // An undefined result is written as {}.
        assert_eq!(answer(200, "{}"), Ok(Value::Null));
        assert_eq!(answer(400, r#"{"error":"Bot not found"}"#), Err(Error::Rejected("Bot not found".into())));
        assert_eq!(answer(401, r#"{"error":"Unauthorized"}"#), Err(Error::Unauthorized));
        assert_eq!(answer(403, r#"{"error":"Invalid host"}"#), Err(Error::Forbidden("Invalid host".into())));
        assert_eq!(answer(413, r#"{"error":"Request too large"}"#), Err(Error::TooLarge("Request too large".into())));
        assert_eq!(
            answer(409, r#"{"error":"changed","conflict":{"code":"conflict","current":null}}"#),
            Err(Error::Conflict { message: "changed".into(), conflict: json!({ "code": "conflict", "current": null }) })
        );
        assert_eq!(answer(405, r#"{"error":"POST required"}"#), Err(Error::Http { status: 405, message: "POST required".into() }));
        assert!(matches!(answer(200, "not json"), Err(Error::Decode(_))));
        // A title the core cut in the middle of an emoji: read, with the half replaced.
        assert_eq!(answer(200, r#"{"result":{"title":"Plan \ud83d"}}"#), Ok(json!({ "title": "Plan \u{fffd}" })));
    }

    #[test]
    fn a_command_past_the_limit_is_not_sent() {
        // Port 9 (discard) is never the core: the check must come before any connection.
        let client = Client::new(Endpoint::new("http://127.0.0.1:9", "t").unwrap());
        let text = "x".repeat(RPC_LIMIT);
        assert!(matches!(client.call_blocking("run.start", json!({ "text": text })), Err(Error::TooLarge(_))));
        // Three bytes in UTF-8, one character in JavaScript: under the limit, so it is sent (and fails to connect).
        let text = "€".repeat(RPC_LIMIT / 2);
        assert!(matches!(client.call_blocking("run.start", json!({ "text": text })), Err(Error::Connection(_))));
    }

    /// A core that answers each command after `hold`, counting how many it holds at once, with an
    /// answer of `size` bytes.
    fn slow_core(hold: Duration, size: usize) -> (Endpoint, Arc<std::sync::atomic::AtomicUsize>, Arc<std::sync::atomic::AtomicUsize>) {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::sync::atomic::{AtomicUsize, Ordering};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (now, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let (n, m) = (now.clone(), most.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let (n, m) = (n.clone(), m.clone());
                std::thread::spawn(move || {
                    let held = n.fetch_add(1, Ordering::SeqCst) + 1;
                    m.fetch_max(held, Ordering::SeqCst);
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let mut length = 0;
                    loop {
                        let mut line = String::new();
                        if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                            break;
                        }
                        if let Some(v) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                            length = v.trim().parse().unwrap();
                        }
                    }
                    let mut body = vec![0; length];
                    let _ = reader.read_exact(&mut body);
                    std::thread::sleep(hold);
                    let answer = format!("{{\"result\":\"{}\"}}", "a".repeat(size));
                    n.fetch_sub(1, Ordering::SeqCst);
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}", answer.len());
                });
            }
        });
        (Endpoint::new(&format!("http://127.0.0.1:{port}"), "t").unwrap(), now, most)
    }

    /// Astra's review of S1, 3: a bounded client runs at most `at_once` commands, queues at most
    /// `waiting`, and refuses the rest at once, before a thread is made; its answers are bounded.
    #[test]
    fn a_bounded_client_runs_few_commands_at_once_and_refuses_past_its_queue() {
        let (endpoint, _, most) = slow_core(Duration::from_millis(150), 4);
        let limits = CallLimits { at_once: 2, waiting: 3, answer_bytes: 1 << 20, stream: crate::inbox::StreamBound::READER };
        let client = Client::limited(endpoint, "lease-x".into(), limits);
        let calls: Vec<_> = (0..9).map(|n| client.call("timeline.page", json!({ "n": n }))).collect();
        let answers: Vec<_> = calls.into_iter().map(futures::executor::block_on).collect();
        let busy = answers.iter().filter(|a| matches!(a, Err(Error::Busy(_)))).count();
        assert_eq!(busy, 4, "2 running and 3 waiting of 9: {answers:?}");
        assert_eq!(answers.iter().filter(|a| a.is_ok()).count(), 5);
        assert!(most.load(std::sync::atomic::Ordering::SeqCst) <= 2, "at most two at the core at once");
        // A place freed is taken again.
        assert!(futures::executor::block_on(client.call("timeline.page", json!({}))).is_ok());
        // An answer the door refuses (its 502 or 504) or a transport error ends the command: its
        // place is free for the next.
        let refused = Client::limited(Endpoint::new("http://127.0.0.1:9", "t").unwrap(), "lease-z".into(), CallLimits { at_once: 1, waiting: 0, answer_bytes: 1 << 20, stream: crate::inbox::StreamBound::READER });
        for _ in 0..3 {
            assert!(matches!(futures::executor::block_on(refused.call("timeline.page", json!({}))), Err(Error::Connection(_))));
        }
        // An answer past its bound is no answer.
        let (endpoint, _, _) = slow_core(Duration::ZERO, 2 << 20);
        let small = Client::limited(endpoint, "lease-y".into(), limits);
        assert!(futures::executor::block_on(small.call("timeline.page", json!({}))).is_err());
    }

    #[test]
    fn a_callback_runs_with_its_slot_let_go() {
        // The callback reaches back into its own slot: were the lock still held, this would
        // deadlock (std's Mutex is not reentrant).
        type Callback = Box<dyn FnOnce() + Send>;
        let slot: Arc<std::sync::Mutex<Option<Callback>>> = Arc::new(std::sync::Mutex::new(None));
        let inner = slot.clone();
        *slot.lock().unwrap() = Some(Box::new(move || assert!(take_once(&inner).is_none())));
        take_once(&slot).expect("the callback")();
        // A callback that panics leaves the slot unpoisoned, and a poisoned slot still gives its value.
        let panicking = std::sync::Mutex::new(Some(|| panic!("the callback's own panic")));
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| take_once(&panicking).unwrap()()));
        assert!(result.is_err());
        assert!(!panicking.is_poisoned());
        let poisoned = Arc::new(std::sync::Mutex::new(Some(7)));
        let holder = poisoned.clone();
        let _ = std::thread::spawn(move || {
            let _guard = holder.lock().unwrap();
            panic!("poisons the slot");
        })
        .join();
        assert!(poisoned.is_poisoned());
        assert_eq!(take_once(&poisoned), Some(7));
        assert_eq!(take_once(&poisoned), None);
    }
}


#[path = "attachments.rs"]
mod attachments;
pub use attachments::UploadCancel;
