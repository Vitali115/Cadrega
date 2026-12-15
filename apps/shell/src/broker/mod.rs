//! This installation's Connect broker (`.test-data/connect/guscio-centrale.md`, §1, §4, §5, §19.10):
//! the process that keeps a session to each paired Computer, the shell's one control connection to
//! it, and what the window knows of the Computers through it.
//!
//! - supervisor.rs runs the process and the connection on threads of their own;
//! - `Broker`, on the window's thread, applies what they say (`hear`) to the Computers' model
//!   (model.rs) and to the leases it asked for, and gives the window `Event`s;
//! - the window asks through it: a reader's lease (`open_lease`, `close_lease`), a look at the
//!   sessions (`wake`, `try_computer`), and the pairings read again (`reconcile`).
//!
//! Only the main window has one (`for_window`): never a window on another Computer, and only in the
//! native timeline's mode, the only one that shows anything of a Computer (§0).
//!
//! The fence on this side (Astra's second reading, 9 and 10): each event names the attachment it
//! came on; on a connection's end every lease and request goes at once (`Detached`); a grant is
//! taken only for the request it answers, naming the very identity asked for, and only while that
//! identity is still the Computer's current one, checked when it arrives; a lease whose identity
//! stops being current is closed by the shell itself, whoever would end it first.
// The readers (the conductor's) call the parts the window does not call yet.
#![allow(dead_code)]

pub(crate) mod mailbox;
pub(crate) mod model;
pub(crate) mod process;
pub(crate) mod protocol;
pub(crate) mod supervisor;
use crate::platform::BrokerWatch;

use crate::env::Environment;
use crate::helper::Pieces;
use crate::shell::Shell;
use cadrega_core_client::Pin;
use futures::StreamExt;
use gpui::{Context, Window};
pub use model::{Change, Computers, Identity};

/// A control connection's number, counted for the supervisor's whole life: with a Computer's
/// identity, what a reader's lease is asked for (reattached to the same broker, the shell asks
/// again for the same generation: the broker revoked the leases of the connection before).
pub type Attachment = u64;
use protocol::{FromBroker, FromShell, Grant};
pub use protocol::{Ending, Generation, Refusal, Secret, Why};
use crate::installation::NodeRuntime;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;
pub(crate) use supervisor::Said;
use supervisor::{Launch, Supervisor};

/// What the broker's words change, for the window.
#[derive(Debug)]
pub enum Event {
    LocalIdentityChanged,
    /// The Computers' model changed (`Broker::computers`).
    Changed(Change),
    WriteNotice(crate::front::ChatKey, Option<String>),
    /// A reader's lease, for the request `id`, on the identity asked for: the door (`url`, no
    /// credential in it), its token, the client id its reader must use.
    Granted { attachment: u64, id: String, lease: String, computer: Pin, incarnation: String, generation: Generation, url: String, token: Secret, client: String },
    /// The request `id` was not granted (`Stale`: the grant named another identity than the one
    /// asked for, or one no longer current; the shell closed it).
    Refused { attachment: u64, id: String, why: Refusal },
    /// A granted lease is over: its reader goes.
    Ended { attachment: u64, lease: String, why: Ending },
    /// The control connection `attachment` ended: every reader goes at once, every request with it.
    Detached { attachment: u64 },
    /// No broker runs, and none starts until the pairings are read again.
    Stopped,
}

/// The window's side of the broker: one per main window, on its thread.
pub struct Broker {
    watch: Option<BrokerWatch>,
    computers: Computers,
    supervisor: Supervisor,
    /// The control connection now, as the window has heard it.
    attached: Option<u64>,
    /// A directory on this attachment, or a confirmed empty pairing directory while disconnected.
    directory_confirmed: bool,
    /// Only the authenticated welcome of this attachment can identify this Mac. A conflicting
    /// second welcome leaves it unidentified until the next connection.
    welcome: Option<Option<Pin>>,
    /// Requests waiting for their answer: their connection and the identity asked for.
    pending: HashMap<String, (u64, Identity)>,
    /// Leases granted: their connection and identity.
    granted: HashMap<String, (u64, Identity)>,
    requests: u64,
    writes: HashMap<String, (Identity, crate::front::ChatKey, bool)>,
}

/// Only the installation's main native window may open the catalog or start its broker.
pub(crate) struct WindowBroker(PathBuf);

impl WindowBroker {
    /// The switch (docs/connect.md): an empty regular file `connect/single-window.enabled` of the
    /// data folder's own, never through a link, as every Connect file the shell reads; one with
    /// anything written in it is no switch.
    pub(crate) fn for_window(data: PathBuf, main: bool, native: bool) -> Option<Self> {
        let own = |path: &Path, folder: bool| std::fs::symlink_metadata(path).is_ok_and(|m| if folder { m.is_dir() } else { m.is_file() && m.len() == 0 });
        let connect = data.join("connect");
        (main && native && own(&connect, true) && own(&connect.join("single-window.enabled"), false)).then_some(Self(data))
    }

    pub(crate) fn data(&self) -> &Path {
        &self.0
    }
}

impl Broker {
    pub(crate) fn new(launch: Launch) -> (Broker, mailbox::Mail) {
        let (tx, rx) = mailbox::mailbox();
        let broker = Broker { watch: None, computers: Computers::default(), supervisor: Supervisor::new(launch, tx), attached: None, directory_confirmed: false, welcome: None, pending: HashMap::new(), granted: HashMap::new(), requests: 0, writes: HashMap::new() };
        (broker, rx)
    }

    /// The paired Computers, as the broker said them.
    /// The control connection now, if one is up.
    pub fn attachment(&self) -> Option<Attachment> {
        self.attached
    }

    pub fn computers(&self) -> &Computers {
        &self.computers
    }

    pub fn directory_confirmed(&self) -> bool {
        self.directory_confirmed
    }

    pub fn self_pin(&self) -> Option<&Pin> {
        self.welcome.as_ref()?.as_ref()
    }

    /// The pairings read again: the broker started or ended as they say.
    pub fn reconcile(&mut self) {
        let files = self.supervisor.reconcile();
        if self.attached.is_none() {
            self.directory_confirmed = files == process::Pairings::Empty;
        }
    }

    /// The sessions looked at now (§2.4), if a connection is up.
    pub fn wake(&self, why: Why) -> bool {
        self.attached.is_some_and(|attachment| self.supervisor.send(attachment, &FromShell::Wake { why }))
    }

    /// A visit or an explicit gesture against the catalog which supplied the row.
    /// There is no outbox. A reply can release an in-flight read but cannot change a row.
    pub(crate) fn write(&mut self, attachment: u64, owner: Identity, chat: &str, op: protocol::Operation, explicit: bool) -> bool {
        if self.attached != Some(attachment) || !self.computers.get(&owner.computer).is_some_and(|entry|
            entry.attachment() == attachment && crate::paired::readable(entry).as_ref() == Some(&owner)
                && entry.rows.iter().any(|c| c.id == chat)) {
            return false;
        }
        let Some(key) = crate::front::ChatKey::new(crate::front::Computer::Paired(owner.computer.clone()), chat) else { return false };
        self.requests += 1;
        let request = format!("w{}", self.requests);
        let to = protocol::Destination { computer: owner.computer.clone(), incarnation: owner.incarnation.clone(), generation: owner.generation.clone(), chat: chat.into() };
        let message = match op {
            protocol::Operation::Read(mark) => FromShell::Read { id: request.clone(), to, mark },
            protocol::Operation::Flag(flag, value) => FromShell::Flag { id: request.clone(), to, flag, value },
        };
        if !self.supervisor.send(attachment, &message) { return false; }
        self.writes.insert(request, (owner, key, explicit));
        true
    }

    pub(crate) fn pending_writes(&self) -> usize { self.writes.len() }

    /// A Computer looked at now (a click on a group that is unreachable or incompatible).
    pub fn try_computer(&self, computer: &Pin) -> bool {
        self.attached.is_some_and(|attachment| self.supervisor.send(attachment, &FromShell::Try { computer: computer.clone() }))
    }

    /// A reader's lease asked for, for the identity the window shows now: the request's id, which the
    /// answer names (`Granted`, `Refused`), or none when no connection is up or that identity is not
    /// the Computer's current one.
    pub fn open_lease(&mut self, computer: &Pin, incarnation: &str, generation: &Generation) -> Option<String> {
        let attachment = self.attached?;
        let identity = Identity { computer: computer.clone(), incarnation: incarnation.to_owned(), generation: generation.clone() };
        if !self.computers.is_current(&identity) {
            return None;
        }
        self.requests += 1;
        let id = format!("r{}", self.requests);
        let message = FromShell::lease_open(&id, computer, incarnation, generation)?;
        if !self.supervisor.send(attachment, &message) {
            return None;
        }
        self.pending.insert(id.clone(), (attachment, identity));
        Some(id)
    }

    /// A granted lease ended by the window; false if it is not one it holds.
    pub fn close_lease(&mut self, lease: &str) -> bool {
        let Some((attachment, _)) = self.granted.remove(lease) else { return false };
        self.close(attachment, lease);
        true
    }

    fn close(&self, attachment: u64, lease: &str) {
        if let Some(message) = FromShell::lease_close(lease) {
            self.supervisor.send(attachment, &message);
        }
    }

    /// What the supervisor said, applied now, on the window's thread.
    pub(crate) fn hear(&mut self, said: Said) -> Vec<Event> {
        match said {
            Said::Attached { attachment } => {
                // A connection that ended without a word yet ends here, before the new one is heard.
                let events = self.attached.take().map(|old| self.detach(old)).unwrap_or_default();
                self.attached = Some(attachment);
                self.directory_confirmed = false;
                events
            }
            Said::Frame { attachment, frame } if self.attached == Some(attachment) => self.frame(attachment, frame),
            Said::Frame { .. } => Vec::new(),
            Said::Detached { attachment } if self.attached == Some(attachment) => {
                self.attached = None;
                self.detach(attachment)
            }
            Said::Detached { .. } => Vec::new(),
            // A Computer's frames dropped for its bound: the directory asked again on that
            // connection, a fresh catalog of every Computer its baseline.
            Said::Resync { attachment } => {
                if self.attached == Some(attachment) {
                    crate::motion::frame_log(|| format!("mailbox resync attachment {attachment}"));
                    self.supervisor.send(attachment, &FromShell::DirectoryWatch);
                }
                Vec::new()
            }
            Said::Stopped { paired } => {
                let mut events = self.attached.take().map(|old| self.detach(old)).unwrap_or_default();
                self.directory_confirmed = !paired;
                // Nothing paired: nothing of any Computer outlives its pairing.
                if !paired {
                    let change = self.computers.clear();
                    events.extend(self.changed(change));
                }
                events.push(Event::Stopped);
                events
            }
        }
    }

    fn detach(&mut self, attachment: u64) -> Vec<Event> {
        self.directory_confirmed = false;
        self.welcome = None;
        self.pending.clear();
        self.granted.clear();
        let change = self.computers.detach(attachment);
        let mut events = vec![Event::Detached { attachment }];
        events.extend(self.writes.drain().filter(|(_, (_, _, explicit))| *explicit)
            .map(|(_, (_, key, _))| Event::WriteNotice(key, Some(cadrega_i18n::t("shell.launcher.checkThisChangeOnThe").into()))));
        if !change.is_empty() {
            events.push(Event::Changed(change));
        }
        events
    }

    fn frame(&mut self, attachment: u64, frame: FromBroker) -> Vec<Event> {
        match frame {
            FromBroker::Welcome { self_pin } => {
                let accepted = match &self.welcome {
                    None => self_pin,
                    Some(previous) if previous == &self_pin => return Vec::new(),
                    Some(_) => None,
                };
                let changed = self.self_pin() != accepted.as_ref();
                self.welcome = Some(accepted);
                if changed { vec![Event::LocalIdentityChanged] } else { Vec::new() }
            }
            FromBroker::Written { id, computer, incarnation, generation, outcome, reason, .. } => {
                let named = Identity {computer, incarnation, generation};
                if !self.writes.get(&id).is_some_and(|(owner, ..)| *owner == named) { return vec![]; }
                let Some((owner, key, explicit)) = self.writes.remove(&id) else { return vec![] };
                if !explicit || !self.computers.is_current(&owner) { return vec![]; }
                match outcome {
                    protocol::WriteOutcome::Refused => vec![Event::WriteNotice(key, Some(crate::sidebar::refusal_word(reason.as_deref().unwrap_or("rejected")).into()))],
                    protocol::WriteOutcome::Unknown => vec![Event::WriteNotice(key, Some(cadrega_i18n::t("shell.launcher.checkThisChangeOnThe").into()))],
                    protocol::WriteOutcome::Done => vec![Event::WriteNotice(key, None)],
                }
            }
            FromBroker::Lease(grant) => self.granted(attachment, grant),
            FromBroker::LeaseRefused { id, why } => match self.pending.remove(&id) {
                Some((asked, _)) if asked == attachment => vec![Event::Refused { attachment, id, why }],
                _ => Vec::new(),
            },
            FromBroker::LeaseEnded { lease, why } => match self.granted.remove(&lease) {
                Some(_) => vec![Event::Ended { attachment, lease, why }],
                None => Vec::new(),
            },
            frame => {
                if matches!(frame, FromBroker::Computers { .. }) { self.directory_confirmed = true; }
                let change = self.computers.apply(attachment, frame);
                self.changed(change)
            }
        }
    }

    /// A change said, and every lease bound to an identity it ended closed by the shell and said
    /// ended.
    fn changed(&mut self, change: Change) -> Vec<Event> {
        if change.is_empty() {
            return Vec::new();
        }
        let stale: Vec<(String, u64, Identity)> = self
            .granted
            .iter()
            .filter(|(_, (_, identity))| change.ended.contains(identity))
            .map(|(lease, (attachment, identity))| (lease.clone(), *attachment, identity.clone()))
            .collect();
        let mut events = Vec::new();
        self.writes.retain(|_, (owner, key, explicit)| {
            if self.computers.is_current(owner) { return true; }
            if *explicit { events.push(Event::WriteNotice(key.clone(), Some(cadrega_i18n::t("shell.launcher.checkThisChangeOnThe").into()))); }
            false
        });
        for (lease, attachment, identity) in stale {
            self.granted.remove(&lease);
            self.close(attachment, &lease);
            let retired = change.retired.iter().any(|(pin, incarnation)| *pin == identity.computer && *incarnation == identity.incarnation);
            events.push(Event::Ended { attachment, lease, why: if retired { Ending::Retired } else { Ending::Generation } });
        }
        events.insert(0, Event::Changed(change));
        events
    }

    /// A grant, taken only for the request it answers, naming the identity asked for, still current.
    fn granted(&mut self, attachment: u64, grant: Grant) -> Vec<Event> {
        let Some((asked_on, asked)) = self.pending.remove(&grant.id) else {
            // Nobody here asked for it: it is closed at once.
            self.close(attachment, &grant.lease);
            return Vec::new();
        };
        let named = Identity { computer: grant.computer.clone(), incarnation: grant.incarnation.clone(), generation: grant.generation.clone() };
        if asked_on != attachment || named != asked || !self.computers.is_current(&named) {
            self.close(attachment, &grant.lease);
            return vec![Event::Refused { attachment, id: grant.id, why: Refusal::Stale }];
        }
        crate::installation::log::secret(grant.token.expose());
        self.granted.insert(grant.lease.clone(), (attachment, named));
        let Grant { id, lease, computer, incarnation, url, token, client, generation } = grant;
        vec![Event::Granted { attachment, id, lease, computer, incarnation, generation, url, token, client }]
    }
}

/// The window's hold of its broker (shell.rs `Shell::broker`): made beside the helper once the
/// environment is read, its pairings read again at each point of §1 (the start, each helper's
/// `ready`, the window's activation, `computers.changed`; the broker's exit is the supervisor's).
impl Shell {
    /// This window's broker, with its startup permission (`WindowBroker::for_window`): what it says applied on
    /// the window's thread, the window's activation heard, and the pairings read a first time.
    pub(crate) fn broker_begin(&mut self, window_broker: WindowBroker, pieces: &Pieces, switches: &[String], environment: &Environment, window: &mut Window, cx: &mut Context<Self>) {
        let (broker, mut said) = Broker::new(launch(window_broker, pieces, environment));
        let (watch, mut changes) = BrokerWatch::start();
        self.broker = Some(Broker { watch: Some(watch), ..broker });
        cx.spawn_in(window, async move |this, cx| {
            while let Some(why) = changes.next().await {
                if this.update_in(cx, |shell: &mut Shell, window, cx| shell.broker_refresh(why, window, cx)).is_err() { break; }
            }
        }).detach();
        // With the switch on, the paired Computers' helpers start from what this window's own did (P1a).
        self.computers.starter = Some(crate::computer_helpers::Starter {
            pieces: Pieces { electron: pieces.electron.clone(), app: pieces.app.clone(), packaged: pieces.packaged },
            // Never a DevTools port, not even in a check's scene where this window's helper has one:
            // a bundle has none, and a scene drives another Computer's page as a person would, through
            // this window (the conductor's decision of 2026-11-21, after the shield stopped that
            // helper while a scene attached to its port).
            switches: switches.iter().filter(|s| !s.starts_with("--remote-debugging-port")).cloned().collect(),
            environment: environment.clone(),
        });
        cx.spawn_in(window, async move |this, cx| {
            // A turn at a time (mailbox.rs `TURN`): then the window's other work, this Mac's chats
            // included, comes before the broker's next frames.
            while let Some((first, bytes)) = said.next().await {
                // An individually large frame gets its own turn.
                let mut turn = (1, bytes);
                let mut next = Some(first);
                while let Some(one) = next.take() {
                    if this.update_in(cx, |shell: &mut Shell, window, cx| shell.broker_heard(one, window, cx)).is_err() {
                        return;
                    }
                    if turn.0 >= mailbox::TURN.frames || turn.1 >= mailbox::TURN.bytes {
                        break;
                    }
                    if let Some((one, bytes)) = said.pop_within(mailbox::TURN.bytes - turn.1) {
                        turn = (turn.0 + 1, turn.1 + bytes);
                        next = Some(one);
                    }
                }
                cx.background_executor().timer(std::time::Duration::ZERO).await;
            }
        })
        .detach();
        cx.observe_window_activation(window, |shell, window, _| {
            if window.is_window_active() {
                shell.broker_activated();
            }
        })
        .detach();
        self.broker_reconcile();
    }

    /// The pairings read again, if this window has a broker.
    pub(crate) fn broker_reconcile(&mut self) {
        if let Some(broker) = &mut self.broker {
            broker.reconcile();
        }
    }

    pub(crate) fn broker_refresh(&mut self, why: Why, window: &mut Window, cx: &mut Context<Self>) {
        let Some(broker) = self.broker.as_mut() else { return };
        let Some(attachment) = broker.attachment() else { return };
        if !broker.wake(why) { return; }
        let change = broker.computers.awaiting_base(attachment);
        let events = broker.changed(change);
        self.broker_events(events, window, cx);
    }

    /// The window comes in front: the pairings read again, and the sessions looked at (§2.4).
    fn broker_activated(&mut self) {
        if let Some(broker) = &mut self.broker {
            broker.reconcile();
            broker.wake(Why::Activation);
        }
    }

    fn broker_heard(&mut self, said: Said, window: &mut Window, cx: &mut Context<Self>) {
        let Some(broker) = self.broker.as_mut() else { return };
        let listed = broker.computers().listed;
        let events = broker.hear(said);
        if !events.is_empty() {
            self.broker_events(events, window, cx);
        } else if !listed && broker.computers().listed {
            // An empty first directory is still an answer for a draft saved on a former Computer.
            self.restore_launch(cx);
        }
    }

    /// The broker's events, in the order they came. The model is drawn from at the next frame; the
    /// readers of the Computers' chats take the rest (paired.rs).
    fn broker_events(&mut self, events: Vec<Event>, window: &mut Window, cx: &mut Context<Self>) {
        self.paired_heard(events, window, cx);
    }
}

/// Start this installation’s broker with the same runtime and environment as its Connect client.
fn launch(window_broker: WindowBroker, pieces: &Pieces, environment: &Environment) -> Launch {
    let (runtime, app, environment) = (crate::installation::layout().runtime.clone(), pieces.app.clone(), environment.clone());
    let data = window_broker.0;
    let given = data.clone();
    let shielded = crate::shield::enabled();
    Launch {
        command: Box::new(move |socket| broker_command(&runtime, &app, &environment, &given, socket, shielded)),
        data,
        forward: Box::new(|line| println!("{}", String::from_utf8_lossy(line))),
        now: Box::new(Instant::now),
    }
}

/// The broker's exact invocation: `connect.mjs broker --data <data> --socket <socket>
/// --until-stdin-ends`, the selected Node runtime, the shell's environment. Under a repository's
/// check (`shielded`) behind the core's check bootstrap, as the core and the Connect client
/// (core.rs `start`): it starts no program, and its data folder is the check's, proven.
fn broker_command(runtime: &NodeRuntime, app: &Path, environment: &Environment, data: &Path, socket: &Path, shielded: bool) -> Command {
    let mut command = runtime.command();
    environment.apply(&mut command);
    if shielded {
        command.env("CADREGA_CHECK_CORE", "1").arg("--require").arg(app.join("dist/core/check-core.cjs"));
    }
    command.arg(app.join("dist/connect/connect.mjs")).arg("broker").arg("--data").arg(data).arg("--socket").arg(socket).arg("--until-stdin-ends");
    command
}

#[cfg(test)]
mod tests {
    use super::supervisor::fake::{self, KEY, Reply};
    use super::*;
    use crate::broker::process::Scratch;
    use serde_json::{Value, json};
    use std::sync::Arc;
    use std::time::Duration;

    #[test]
    fn a_pairing_and_saved_catalog_do_not_start_a_broker_without_opt_in() {
        let data = Scratch::new("opt-in");
        for folder in ["computers", "catalogs"] {
            let dir = data.0.join("connect").join(folder);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join(format!("{KEY}.json")), "{}").unwrap();
        }
        assert_eq!(process::pairings(&data.0), process::Pairings::Present);
        let window = |main, native| WindowBroker::for_window(data.0.clone(), main, native);
        // This very option owns the startup callback and the saved presentation in main.
        assert!(window(true, true).is_none());
        std::fs::write(data.0.join("connect/single-window.enabled"), "").unwrap();
        assert!(window(true, true).is_some());
        assert!(window(false, true).is_none());
        assert!(window(true, false).is_none());
    }

    /// Under a repository's check the broker runs behind the core's own check bootstrap
    /// (check-core.cjs: no program it does not list, the check's data proven), as the core and the
    /// Connect client do (core.rs); the person's broker has no bootstrap of anyone's.
    #[test]
    fn a_shielded_broker_starts_behind_the_check_bootstrap() {
        let (electron, app, data, socket) = (Path::new("/e/Electron"), Path::new("/app"), Path::new("/d"), Path::new("/s.sock"));
        let args = |command: &Command| command.get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>();
        let env = |command: &Command, key: &str| command.get_envs().find(|(k, _)| *k == key).and_then(|(_, v)| v).map(|v| v.to_string_lossy().into_owned());
        let tail = ["/app/dist/connect/connect.mjs", "broker", "--data", "/d", "--socket", "/s.sock", "--until-stdin-ends"];
        let runtime = NodeRuntime::Electron(electron.to_owned());
        let checked = broker_command(&runtime, app, &Environment::default(), data, socket, true);
        assert_eq!(args(&checked), [&["--max-semi-space-size=8", "--require", "/app/dist/core/check-core.cjs"][..], &tail[..]].concat());
        assert_eq!(env(&checked, "CADREGA_CHECK_CORE").as_deref(), Some("1"));
        assert_eq!(env(&checked, "ELECTRON_RUN_AS_NODE").as_deref(), Some("1"));
        let owner = broker_command(&runtime, app, &Environment::default(), data, socket, false);
        assert_eq!(args(&owner), [&["--max-semi-space-size=8"][..], &tail[..]].concat());
        let node = Path::new("/tools/node");
        let pure = broker_command(&NodeRuntime::Node(node.to_owned()), app, &Environment::default(), data, socket, false);
        assert_eq!(pure.get_program(), node);
        assert_eq!(args(&pure), [&["--max-semi-space-size=8"][..], &tail[..]].concat());
        // An explicit removal also covers a repository shell started with this variable set.
        assert_eq!(pure.get_envs().find(|(k, _)| *k == "ELECTRON_RUN_AS_NODE").map(|(_, v)| v), Some(None));
        assert_eq!(env(&owner, "CADREGA_CHECK_CORE"), None);
    }

    /// The switch is a regular file of the data folder's own `connect`, as every Connect file the
    /// shell looks at (process.rs `paired`: a link is a link, never what it names).
    #[test]
    fn a_link_or_a_folder_named_as_the_switch_is_no_opt_in() {
        let data = Scratch::new("opt-in-link");
        let connect = data.0.join("connect");
        std::fs::create_dir_all(&connect).unwrap();
        let switch = connect.join("single-window.enabled");
        std::fs::create_dir(&switch).unwrap();
        assert!(WindowBroker::for_window(data.0.clone(), true, true).is_none(), "a folder");
        std::fs::remove_dir(&switch).unwrap();
        std::fs::write(data.0.join("elsewhere"), "").unwrap();
        std::os::unix::fs::symlink(data.0.join("elsewhere"), &switch).unwrap();
        assert!(WindowBroker::for_window(data.0.clone(), true, true).is_none(), "a link to a file");
        std::fs::remove_file(&switch).unwrap();
        // The folder itself a link to one that holds the file.
        let other = data.0.join("other-connect");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("single-window.enabled"), "").unwrap();
        std::fs::remove_dir(&connect).unwrap();
        std::os::unix::fs::symlink(&other, &connect).unwrap();
        assert!(WindowBroker::for_window(data.0.clone(), true, true).is_none(), "connect a link");
        std::fs::remove_file(&connect).unwrap();
        std::fs::create_dir_all(&connect).unwrap();
        std::fs::write(&switch, "").unwrap();
        assert!(WindowBroker::for_window(data.0.clone(), true, true).is_some(), "the file itself");
        // The contract says an EMPTY file (Astra's third reading, guscio-third-native.py switch).
        std::fs::write(&switch, "disabled").unwrap();
        assert!(WindowBroker::for_window(data.0.clone(), true, true).is_none(), "a file with words in it");
    }

    fn frame(attachment: u64, value: Value) -> Said {
        Said::Frame { attachment, frame: FromBroker::parse(&value.to_string()).unwrap() }
    }

    fn pin() -> Pin {
        Pin::new(KEY).unwrap()
    }

    fn names(events: &[Event]) -> Vec<String> {
        events
            .iter()
            .map(|event| match event {
                Event::LocalIdentityChanged => "identità locale".to_owned(),
                Event::Changed(_) => "changed".to_owned(),
                Event::Granted { id, lease, .. } => format!("granted {id} {lease}"),
                Event::Refused { id, why, .. } => format!("refused {id} {why:?}"),
                Event::Ended { lease, why, .. } => format!("ended {lease} {why:?}"),
                Event::Detached { attachment } => format!("detached {attachment}"),
                Event::Stopped => "stopped".to_owned(),
                Event::WriteNotice(_, word) => word.clone().unwrap_or_default(),
            })
            .collect()
    }

    /// A window's broker that never starts one (nothing paired in its folder): what it hears is
    /// handed to it by the test.
    fn idle() -> (Broker, Scratch) {
        let data = Scratch::new("idle");
        let (launch, _) = fake::launch(&data.0, "exit 9".into(), None);
        (Broker::new(launch).0, data)
    }

    #[test]
    fn the_local_pin_is_only_the_current_connections_authenticated_welcome() {
        let (mut broker, _data) = idle();
        let welcome = |attachment, pin: &str| frame(attachment, json!({"type":"welcome","selfPin":pin}));
        broker.hear(Said::Attached { attachment: 1 });
        broker.hear(welcome(1, KEY));
        assert_eq!(broker.self_pin(), Some(&pin()));
        broker.hear(welcome(1, &"J".repeat(43)));
        assert!(broker.self_pin().is_none());
        broker.hear(welcome(1, KEY));
        assert!(broker.self_pin().is_none());
        broker.hear(Said::Attached { attachment: 2 });
        broker.hear(welcome(1, KEY));
        assert!(broker.self_pin().is_none());
        broker.hear(frame(2, json!({"type":"welcome"})));
        assert!(broker.self_pin().is_none());
        broker.hear(Said::Attached { attachment: 3 });
        broker.hear(welcome(3, KEY));
        broker.hear(Said::Detached { attachment: 3 });
        assert!(broker.self_pin().is_none());
    }

    // The window's order of things: a connection's frames only while it is the one now; one that
    // ends without a word ends when the next is heard; a stop ends it too, and nothing paired
    // clears every Computer.
    #[test]
    fn what_an_older_connection_says_is_never_heard() {
        let (mut broker, _data) = idle();
        assert!(broker.hear(frame(1, fake::computers())).is_empty(), "before any connection");
        assert!(broker.hear(Said::Attached { attachment: 1 }).is_empty());
        assert_eq!(names(&broker.hear(frame(1, fake::computers()))), ["changed"]);
        assert_eq!(names(&broker.hear(frame(1, fake::catalog(0, &["c1"])))), ["changed"]);
        assert!(broker.computers().get(&pin()).unwrap().live);
        // Connection 2 heard before 1's end: 1 ends here, its rows still and not live.
        assert_eq!(names(&broker.hear(Said::Attached { attachment: 2 })), ["detached 1", "changed"]);
        let entry = broker.computers().get(&pin()).unwrap();
        assert!(!entry.live && entry.rows.len() == 1);
        assert!(broker.hear(Said::Detached { attachment: 1 }).is_empty(), "said late: already over");
        assert!(broker.hear(frame(1, fake::catalog(5, &["late"]))).is_empty());
        assert_eq!(broker.computers().get(&pin()).unwrap().rows[0].id, "c1");
        // A stop with a pairing left: the connection ends, the rows stay.
        assert_eq!(names(&broker.hear(Said::Stopped { paired: true })), ["detached 2", "stopped"]);
        assert_eq!(broker.computers().entries().len(), 1);
        // Nothing paired: nothing of the Computer is left.
        assert_eq!(names(&broker.hear(Said::Stopped { paired: false })), ["changed", "stopped"]);
        assert!(broker.computers().entries().is_empty());
        assert!(!broker.wake(Why::Activation), "no connection: nothing sent");
    }

    #[test]
    fn a_reference_can_distinguish_an_empty_pairing_directory_from_a_lost_connection() {
        let (mut broker, data) = idle();
        assert!(!broker.directory_confirmed());
        broker.reconcile();
        assert!(broker.directory_confirmed(), "an empty directory needs no running broker");
        assert!(broker.attachment().is_none());

        let connect = data.0.join("connect");
        std::fs::create_dir_all(&connect).unwrap();
        std::fs::write(connect.join("computers"), "not a directory").unwrap();
        broker.reconcile();
        assert!(!broker.directory_confirmed(), "an unreadable directory proves no removal");

        broker.hear(Said::Attached { attachment: 1 });
        broker.hear(frame(1, fake::computers()));
        assert!(broker.directory_confirmed());
        broker.hear(Said::Detached { attachment: 1 });
        assert!(!broker.directory_confirmed(), "a transport loss leaves the pairing undecided");
        broker.hear(Said::Stopped { paired: true });
        assert!(!broker.directory_confirmed());
    }

    // The first reading of P5's shell: with K's chat in front when the broker detached, the window
    // started K's suspended helper again at once, on what the broker had said before (its rows and
    // status stay, still, after a detach, and the detach itself says «changed»). What the window
    // reads, `reachable_on(attachment())` (column.rs `computer_reachable_now`, the one place behind
    // `computer_page_coming`, `computer_wanted` and a change's start), says reachable only by a list
    // of the connection up now.
    #[test]
    fn what_a_detached_broker_said_is_not_reachable_now() {
        let (mut broker, _data) = idle();
        let now = |broker: &Broker| broker.computers().get(&pin()).is_some_and(|entry| entry.reachable_on(broker.attachment()));
        broker.hear(Said::Attached { attachment: 1 });
        broker.hear(frame(1, fake::computers()));
        assert!(now(&broker), "said reachable on the connection up");
        // Detached: the change it makes keeps the status «reachable»; not reachable now.
        assert_eq!(names(&broker.hear(Said::Detached { attachment: 1 })), ["detached 1"]);
        let entry = broker.computers().get(&pin()).unwrap();
        assert_eq!(entry.status.reach.state, protocol::ReachState::Reachable, "the status kept");
        assert!(!now(&broker), "nothing is reachable with no connection up");
        // A new connection: still not, until its own list says so.
        broker.hear(Said::Attached { attachment: 2 });
        assert!(!now(&broker), "what connection 1 said is not said on connection 2");
        broker.hear(frame(2, fake::computers()));
        assert!(now(&broker), "said again on connection 2");
        // A new connection heard before the old one's end: the same.
        assert_eq!(names(&broker.hear(Said::Attached { attachment: 3 }))[0], "detached 2");
        assert!(!now(&broker));
    }

    // The peer withholds automatic read answers while the front changes.
    #[test]
    fn a_visit_and_menu_cross_only_the_observed_catalog_once() {
        use protocol::{Flag, Operation, ReadTo};
        let data = Scratch::new("continuity");
        fake::pair(&data.0);
        let base = |n| {
            let mut base = fake::catalog(n, &["a", "b"]);
            base["rows"][0]["waiting"] = json!(n == 1);
            base["rows"][0]["outcome"] = json!(if n == 1 { 4 } else { 5 });
            base["rows"][0]["seen"] = json!(if n == 1 { 3 } else { 5 });
            base
        };
        let reply: Arc<Reply> = Arc::new(move |_, line| match line["type"].as_str() {
            Some("directory.watch") => (vec![fake::computers(), base(1)], false),
            Some("flag") => (vec![json!({"type":"written","id":line["id"],"computer":KEY,"incarnation":"1:2:3","generation":fake::generation(1),"outcome":"refused","reason":"pin_archived"})], false),
            Some("read") if line["unread"] == true => {
                let written = |n| json!({"type":"written","id":line["id"],"computer":KEY,"incarnation":"1:2:3",
                    "generation":fake::generation(n),"outcome":"unknown"});
                (vec![written(2), written(1)], false)
            }
            Some("wake") => (vec![base(1), base(2)], false),
            _ => (vec![], false), // Hold automatic reads in flight.
        });
        let (launch, seen) = fake::launch(&data.0, fake::ready_script(), Some(reply));
        let (mut broker, mut rx) = Broker::new(launch);
        broker.reconcile();
        let hear = |broker: &mut Broker, rx: &mut mailbox::Mail| broker.hear(fake::next(rx, Duration::from_secs(5)).expect("broker frame"));
        while broker.computers.get(&pin()).is_none_or(|e| !e.live) { hear(&mut broker, &mut rx); }
        let entry = broker.computers.get(&pin()).unwrap();
        let old = entry.identity().unwrap();
        let on = entry.attachment();
        let read = |through| Operation::Read(ReadTo::Through { through });
        let mut history = crate::front::ReadHistory::default();
        for (id, n) in [("a", 4), ("b", 1), ("a", 4)] {
            let key = crate::front::ChatKey::new(crate::front::Computer::Paired(pin()), id).unwrap();
            let front = crate::front::Front::Chat(key.clone());
            history.arrived(&front, false);
            let row = broker.computers.get(&pin()).unwrap().rows.iter().find(|c| c.id == id);
            if let crate::front::Reading::Read(_, through) = history.reading(&front, row, Some(n))
                && broker.write(on, old.clone(), id, read(through), false) {
                history.remember(key, through);
            }
        }
        assert!(broker.write(on, old.clone(), "b", Operation::Flag(Flag::Pin, true), true));
        while !hear(&mut broker, &mut rx).iter().any(|e| matches!(e, Event::WriteNotice(_, Some(text)) if text.contains("Ripristina"))) {}
        assert!(broker.write(on, old.clone(), "b", Operation::Read(ReadTo::Unread { unread: true }), true));
        assert!(hear(&mut broker, &mut rx).is_empty(), "a reply from a different generation is inert");
        assert_eq!(broker.pending_writes(), 4);
        let events = hear(&mut broker, &mut rx);
        assert!(matches!(events.as_slice(), [Event::WriteNotice(_, Some(text))] if text.contains("da verificare")));
        assert_eq!(broker.pending_writes(), 3);
        let unknown = frame(on, json!({"type":"written","id":"w1","computer":KEY,"incarnation":"1:2:3",
            "generation":fake::generation(1),"outcome":"unknown"}));
        assert!(broker.hear(unknown).is_empty(), "a lost automatic answer has no menu notice");
        assert_eq!(broker.pending_writes(), 2);
        let key = crate::front::ChatKey::new(crate::front::Computer::Paired(pin()), "a").unwrap();
        let refused = frame(on, json!({"type":"written","id":"w3","computer":KEY,"incarnation":"1:2:3",
            "generation":fake::generation(1),"outcome":"refused","reason":"limit"}));
        assert!(broker.hear(refused).is_empty());
        let front = crate::front::Front::Chat(key.clone());
        let stale_row = broker.computers.get(&pin()).unwrap().rows.iter().find(|r| r.id == "a");
        assert_eq!(history.reading(&front, stale_row, Some(4)), crate::front::Reading::Nothing,
            "no send after unknown, even before the authoritative seen arrives");
        history.arrived(&front, false);
        assert_eq!(history.reading(&front, stale_row, Some(4)), crate::front::Reading::Read(key.clone(), 4));
        assert!(broker.write(on, old.clone(), key.id(), read(4), false), "ordinary revisit makes a new request");
        history.remember(key, 4);
        // The Mac still answers PING. The shell requests a baseline and stops trusting the
        // old one immediately. Both stale gestures and frames already in transit stay inert.
        assert!(broker.wake(Why::Wake));
        let change = broker.computers.awaiting_base(on);
        broker.changed(change);
        assert!(!broker.write(on, old.clone(), "a", read(4), true));
        assert!(!broker.computers.get(&pin()).unwrap().live);
        hear(&mut broker, &mut rx);
        assert!(!broker.computers.get(&pin()).unwrap().live);
        hear(&mut broker, &mut rx);
        let fresh = broker.computers.get(&pin()).unwrap();
        assert!(fresh.live && fresh.waiting.is_empty());
        assert!(fresh.rows.iter().any(|row| row.id == "a" && row.seen == 5 && !row.unseen()));
        assert!(!broker.write(on, old, "b", Operation::Flag(Flag::Archive, true), true));
        let lines: Vec<_> = seen.heard().into_iter().map(|(_, v)| v)
            .filter(|v| matches!(v["type"].as_str(), Some("flag" | "read" | "wake"))).collect();
        assert_eq!(lines.len(), 7, "one read per visit, no replay on wake");
        assert_eq!(lines[0], json!({"type":"read","id":"w1","computer":KEY,"incarnation":"1:2:3",
            "generation":fake::generation(1),"conversationId":"a","through":4}));
        assert_eq!(lines[3], json!({"type":"flag","id":"w4","computer":KEY,"incarnation":"1:2:3",
            "generation":fake::generation(1),"conversationId":"b","flag":"pin","value":true}));
        assert_eq!(lines[4], json!({"type":"read","id":"w5","computer":KEY,"incarnation":"1:2:3",
            "generation":fake::generation(1),"conversationId":"b","unread":true}));
        for (index, id) in [(2, "w3"), (5, "w6")] {
            let mut revisit = lines[0].clone();
            revisit["id"] = json!(id);
            assert_eq!(lines[index], revisit);
        }
        assert_eq!(lines[6], json!({"type":"wake","why":"wake"}));
    }

    #[test]
    fn a_lease_is_taken_only_as_it_was_asked_for() {
        let data = Scratch::new("leases");
        fake::pair(&data.0);
        let grant = |id: &str, lease: &str, n: u64| json!({ "type": "lease", "id": id, "lease": lease, "computer": KEY, "incarnation": "1:2:3", "url": "http://127.0.0.1:4100", "token": "ab".repeat(32), "client": format!("lease-{}", "c".repeat(32)), "generation": fake::generation(n) });
        let reply: Arc<Reply> = Arc::new(move |_, line| {
            let id = line["id"].as_str().unwrap_or_default().to_owned();
            match (line["type"].as_str(), id.as_str()) {
                (Some("directory.watch"), _) => (vec![json!({ "type": "welcome" }), fake::computers(), fake::catalog(1, &["c1"])], false),
                // As asked.
                (Some("lease.open"), "r1") => (vec![grant("r1", "l1", 1)], false),
                // Another generation than the one asked for.
                (Some("lease.open"), "r2") => (vec![grant("r2", "l2", 0)], false),
                // Refused; and l1 ended by the broker.
                (Some("lease.open"), "r3") => (vec![json!({ "type": "lease.refused", "id": "r3", "why": "unreachable" }), json!({ "type": "lease.ended", "lease": "l1", "why": "closed" })], false),
                // Granted, then the Computer's next generation.
                (Some("lease.open"), "r4") => (vec![grant("r4", "l4", 1), fake::catalog(2, &["c1", "c2"])], false),
                (Some("lease.open"), "r5") => (vec![grant("r5", "l5", 2)], false),
                // A grant nobody asked for.
                (Some("wake"), _) => (vec![grant("r99", "l99", 2)], false),
                (Some("try"), _) => (vec![], true),
                _ => (vec![], false),
            }
        });
        let (launch, seen) = fake::launch(&data.0, fake::ready_script(), Some(reply));
        let (mut broker, mut rx) = Broker::new(launch);
        broker.reconcile();
        /// The window's events, until `done` holds of them, within five seconds.
        fn hear(broker: &mut Broker, rx: &mut mailbox::Mail, done: &dyn Fn(&[String]) -> bool) -> Vec<Event> {
            let until = Instant::now() + Duration::from_secs(5);
            let mut events = Vec::new();
            while !done(&names(&events)) {
                let said = fake::next(rx, until.saturating_duration_since(Instant::now())).unwrap_or_else(|| panic!("not heard: {:?}", names(&events)));
                events.extend(broker.hear(said));
            }
            events
        }
        hear(&mut broker, &mut rx, &|names| names.iter().filter(|n| *n == "changed").count() == 2);
        let identity = broker.computers().get(&pin()).unwrap().identity().unwrap();
        assert_eq!(identity.generation.n, 1);
        // An identity that is not the current one is never asked for.
        assert!(broker.open_lease(&pin(), "1:2:3", &Generation::new("00112233aabbccdd", 0).unwrap()).is_none());
        assert!(broker.open_lease(&pin(), "9:9:9", &identity.generation).is_none());
        let open = |broker: &mut Broker| broker.open_lease(&identity.computer, &identity.incarnation, &identity.generation).unwrap();
        assert_eq!(open(&mut broker), "r1");
        let got = hear(&mut broker, &mut rx, &|names| !names.is_empty());
        assert_eq!(names(&got), ["granted r1 l1"]);
        let Event::Granted { token, url, client, attachment, .. } = &got[0] else { panic!() };
        assert_eq!((token.expose(), url.as_str(), client.len(), *attachment), ("ab".repeat(32).as_str(), "http://127.0.0.1:4100", 38, 1));
        assert!(!format!("{got:?}").contains(&"ab".repeat(32)), "a grant never prints its token");
        assert_eq!(open(&mut broker), "r2");
        assert_eq!(names(&hear(&mut broker, &mut rx, &|names| !names.is_empty())), ["refused r2 Stale"]);
        assert_eq!(open(&mut broker), "r3");
        assert_eq!(names(&hear(&mut broker, &mut rx, &|names| names.len() == 2)), ["refused r3 Unreachable", "ended l1 Closed"]);
        assert!(!broker.close_lease("l1"), "ended already");
        assert_eq!(open(&mut broker), "r4");
        assert_eq!(names(&hear(&mut broker, &mut rx, &|names| names.len() == 3)), ["granted r4 l4", "changed", "ended l4 Generation"]);
        // The new generation's lease, then a grant nobody asked for, closed at once.
        let identity = broker.computers().get(&pin()).unwrap().identity().unwrap();
        assert_eq!(broker.open_lease(&identity.computer, &identity.incarnation, &identity.generation).as_deref(), Some("r5"));
        assert_eq!(names(&hear(&mut broker, &mut rx, &|names| !names.is_empty())), ["granted r5 l5"]);
        assert!(broker.wake(Why::Activation));
        // Heard, and closed at once: told before anything else goes on.
        let until = Instant::now() + Duration::from_secs(5);
        while !seen.heard().iter().any(|(_, v)| v["type"] == "lease.close" && v["lease"] == "l99") {
            assert!(Instant::now() < until, "l99 was not closed");
            if let Some(said) = fake::next(&mut rx, Duration::from_millis(50)) {
                assert!(broker.hear(said).is_empty(), "a grant nobody asked for is no event");
            }
        }
        // The connection ends (the fake closes it on `try`): every lease with it.
        assert!(broker.try_computer(&pin()));
        assert_eq!(names(&hear(&mut broker, &mut rx, &|names| names.iter().any(|n| n.starts_with("detached")))), ["detached 1", "changed"]);
        assert!(!broker.close_lease("l5"), "gone with its connection");
        // What the broker was told to close: the stale grant, the one ended with its generation, the one nobody asked for.
        std::thread::sleep(Duration::from_millis(200));
        let closed: Vec<String> = seen.heard().iter().filter(|(_, v)| v["type"] == "lease.close").map(|(_, v)| v["lease"].as_str().unwrap().to_owned()).collect();
        assert_eq!(closed, ["l2", "l4", "l99"]);
        let asked: Vec<Value> = seen.heard().iter().filter(|(_, v)| v["type"] == "lease.open").map(|(_, v)| v.clone()).collect();
        assert_eq!(asked[0], json!({ "type": "lease.open", "id": "r1", "computer": KEY, "incarnation": "1:2:3", "generation": fake::generation(1), "scope": "reader" }));
    }
}
