pub mod footer;
use super::{
    attach::*,
    attempts::{AttemptContent, AttemptMode, WorktreeLaunch},
    models::*,
};
use cadrega_core_client::{
    Approval, ArtifactRef, MAX_ARTIFACT_ATTACHMENTS, Pin, QueuedMessage, StopTarget,
    artifacts::{artifacts_of, artifacts_over, dedupe_artifacts},
    composer::{Attachment, ChatReference, SendMode, Stash, StashEntry, TurnMode},
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

/// What the composer says when the text it shows did not reach this Computer's drafts store.
#[cfg(test)]
pub const SAVE_FAILED: &str = "Salvataggio della bozza non riuscito";
pub fn save_failed() -> &'static str { cadrega_i18n::t("shell.composer.couldntSaveDraft") }
/// Artefatti v3: a pointer to this Mac's artifacts means nothing to another Computer's chat;
/// refused in the chat drag's words, as the renderer does (chatReferences.ts `REMOTE_DROP_REFUSED`).
#[cfg(test)]
pub const ARTIFACTS_HERE_ONLY: &str = "Puoi allegare chat solo ai messaggi su questo Mac.";
pub fn artifacts_here_only() -> &'static str { cadrega_i18n::t("shell.composer.youCanOnlyAttachChats") }
/// The renderer's `MAX_ARTIFACTS_REACHED`.
#[cfg(test)]
pub const ARTIFACTS_FULL: &str = "Puoi allegare al massimo 12 artefatti a un messaggio.";
pub fn artifacts_full() -> &'static str { cadrega_i18n::t("shell.composer.maxArtifacts") }
/// Editing another Computer's queued row that carries artifacts: they stay as they are.
#[cfg(test)]
pub const EDIT_KEEPS_ARTIFACTS: &str = "Gli artefatti del messaggio restano come sono: si cambiano solo sul Computer della chat.";
pub fn edit_keeps_artifacts() -> &'static str { cadrega_i18n::t("shell.composer.messageArtifactsStayAttachedYou") }
/// …and with nothing written the edit goes nowhere: never an empty message, never the row gone.
#[cfg(test)]
pub const EDIT_KEEPS_EMPTY: &str = "Il messaggio resta con i suoi artefatti: scrivi un testo, o annulla con Esc.";
pub fn edit_keeps_empty() -> &'static str { cadrega_i18n::t("shell.composer.artifactsStayAttachedEnterSome") }

#[derive(Clone, Debug, Hash, PartialEq, Eq)]
pub enum ComposerComputer {
    Local,
    Paired(Pin),
}
#[derive(Clone, Debug, Hash, PartialEq, Eq)]
pub enum ComposerPlace {
    Chat(String),
    Launcher(String),
}
#[derive(Clone, Debug, Hash, PartialEq, Eq)]
pub struct ComposerTarget {
    pub computer: ComposerComputer,
    pub place: ComposerPlace,
}
impl ComposerTarget {
    pub fn key(&self) -> &str {
        match &self.place {
            ComposerPlace::Chat(s) | ComposerPlace::Launcher(s) => s,
        }
    }
    /// Reuse existing chat slots and the legacy "new" launcher. Other launchers,
    /// reserved words and long ids need a bounded key for bozze.json.
    pub fn draft_key(&self) -> std::borrow::Cow<'_, str> {
        use sha2::{Digest, Sha256};
        let id = self.key();
        let kind = match &self.place {
            ComposerPlace::Chat(_)
                if id != "new"
                    && !id.starts_with("native-")
                    && !id.is_empty()
                    && id.len() <= 64
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_') =>
            {
                return id.into();
            }
            ComposerPlace::Launcher(_) if id == "new" => return id.into(),
            ComposerPlace::Chat(_) => "chat",
            ComposerPlace::Launcher(_) => "launcher",
        };
        let digest = Sha256::digest(format!("{kind}/{id}").as_bytes());
        format!("native-{}", &format!("{digest:x}")[..56]).into()
    }
    pub fn paired(&self) -> bool {
        matches!(self.computer, ComposerComputer::Paired(_)) || crate::core::window().is_some()
    }
}
#[derive(Clone, Debug, Default)]
pub struct Draft {
    pub modes: Vec<TurnMode>,
    pub text: String,
    pub files: Vec<DraftAttachment>,
    pub chats: Vec<ChatReference>,
    /// The artifacts attached as pointers (Artefatti v3): each once by its key, at most
    /// `MAX_ARTIFACT_ATTACHMENTS`.
    pub artifacts: Vec<ArtifactRef>,
    pub selection: Option<ModelSelection>,
    pub permissions: BTreeMap<String, PermissionMode>,
}
impl Draft {
    fn toggle_mode(&mut self, mode: TurnMode) {
        if self.modes.contains(&mode) {
            self.modes.retain(|m| *m != mode);
        } else {
            self.modes.push(mode);
        }
    }

    pub fn attachments(&self) -> Vec<Attachment> {
        self.files
            .iter()
            .filter_map(|f| match &f.state {
                AttachmentState::Ready(a) => Some(a.clone()),
                _ => None,
            })
            .collect()
    }
    fn blocked(&self) -> bool {
        self.files.iter().any(|f| {
            matches!(
                f.state,
                AttachmentState::Uploading | AttachmentState::Error(_)
            )
        })
    }
    fn clear(&mut self) {
        self.modes.clear();
        self.text.clear();
        self.files.clear();
        self.chats.clear();
        self.artifacts.clear()
    }
    /// Whether it holds nothing to send: no words, no file, no chat, no artifact.
    pub fn holds_nothing(&self) -> bool {
        self.text.trim().is_empty() && self.attachments().is_empty() && self.chats.is_empty() && self.artifacts.is_empty()
    }
    fn saved(&self) -> Value {
        if self.modes.is_empty() && self.text.is_empty() && self.attachments().is_empty() && self.chats.is_empty() && self.artifacts.is_empty() {
            return Value::Null;
        }
        let mut saved = json!({"text":self.text,"files":self.attachments(),"chats":self.chats,"selection":self.selection,"permissions":self.permissions});
        // As the web composer keeps it (surfaces/memory.ts): absent when none.
        if !self.modes.is_empty() { saved["modes"] = json!(self.modes); }
        if !self.artifacts.is_empty() {
            saved["artifacts"] = json!(self.artifacts);
        }
        saved
    }
    /// An artifact attached, once by its key (`artifactReferenceKey`), within the limit: whether
    /// it was taken, and if not, why.
    pub fn attach_artifact(&mut self, artifact: ArtifactRef) -> Result<bool, &'static str> {
        if !artifact.valid() {
            return Ok(false);
        }
        let key = artifact.key();
        if self.artifacts.iter().any(|a| a.key() == key) {
            return Ok(false);
        }
        if self.artifacts.len() >= MAX_ARTIFACT_ATTACHMENTS {
            return Err(artifacts_full());
        }
        self.artifacts.push(artifact);
        Ok(true)
    }
}
#[derive(Clone, Debug, Default)]
pub struct FooterSnapshot {
    pub selection: Option<ModelSelection>,
    pub last_turn: Option<String>,
    pub stop: Option<StopTarget>,
    pub running: bool,
    pub in_chat_questions: bool,
    pub approvals: Vec<Approval>,
    /// Keep a partially written answer while a permission temporarily replaces its card.
    pub deferred_id: Option<String>,
    pub rows: Vec<QueuedMessage>,
    pub context: Option<ContextUsage>,
    pub resume_turn: Option<String>,
    pub active_permission: Option<PermissionMode>,
    pub next_permission: Option<PermissionMode>,
    pub executions: Vec<cadrega_core_client::composer::ExecutionSummary>,
    /// Capability of the running turn. Check the actual draft or queued row's account at send time.
    pub can_steer: bool,
    /// The running turn supports interrupt-and-send (Antigravity: cancels current turn and sends
    /// the queued message in the same session).
    pub can_interrupt_and_send: bool,
    pub running_provider: Option<cadrega_core_client::Provider>,
    pub running_provider_instance_id: Option<String>,
    /// The turn is being stopped (`state: cancelling`): its Stop says so and asks nothing more.
    pub cancelling: bool,
    /// The turn running, by its run.
    pub run: Option<String>,
    /// The running turn's changes, while there are some (LiveDiffPill.tsx).
    pub diff: Option<LiveDiff>,
}
impl FooterSnapshot {
    pub fn same_target(&self, selection: &ModelSelection) -> bool {
        let provider = self.running_provider.or_else(|| self.selection.as_ref().map(|s| s.provider));
        let Some(provider) = provider else { return false };
        let default = format!("{}:default", json!(provider).as_str().unwrap_or(""));
        provider == selection.provider
            && self.running_provider_instance_id.as_deref().filter(|s| !s.is_empty()).unwrap_or(&default)
                == selection.provider_instance_id.as_deref().filter(|s| !s.is_empty()).unwrap_or(&default)
    }

    fn submit_mode(&self, mode: AttemptMode, selection: &ModelSelection) -> AttemptMode {
        if !self.running || mode != AttemptMode::NextTurn {
            return mode;
        }
        if self.can_steer && !self.cancelling && self.run.is_some() && self.same_target(selection) {
            AttemptMode::Steer
        } else {
            AttemptMode::Queue
        }
    }
}
/// A running turn's changes as its pill counts them (`WorkspaceDiff`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LiveDiff {
    pub run: String,
    pub files: u64,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
}
impl LiveDiff {
    /// The pill's reading of a diff: this chat's, with files, and not `unavailable`.
    pub fn of(diff: &Value, chat: &str) -> Option<LiveDiff> {
        let files = diff["files"].as_u64().filter(|n| *n > 0)?;
        if diff["conversationId"].as_str() != Some(chat) || diff["state"] == "unavailable" {
            return None;
        }
        Some(LiveDiff { run: diff["runId"].as_str()?.to_owned(), files, additions: diff["additions"].as_u64(), deletions: diff["deletions"].as_u64() })
    }
    /// «3 file modificati», «1 file modificato».
    pub fn words(&self) -> String {
        format!("{} {}", self.files, if self.files == 1 { cadrega_i18n::t("shell.composer.fileChanged") } else { cadrega_i18n::t("shell.composer.filesChanged") })
    }
}
/// Where an answer to an approval stands (PermissionCard.tsx `busy`/`error`): sent and not yet
/// answered, answered (the card waits for the core to take it away), or refused with its words.
#[derive(Clone, Debug, PartialEq)]
pub enum ApprovalProgress {
    Resolving,
    Resolved,
    Failed(String),
}
#[derive(Clone, Debug, Default)]
pub struct ComposerSnapshot {
    pub catalog: Option<cadrega_core_client::ModelCatalog>,
    pub loadout: Option<cadrega_core_client::composer::Loadout>,
    pub usage: Option<cadrega_core_client::composer::UsageSnapshot>,
    catalog_seq: u64,
    models_reread: Option<bool>,
    reads: BTreeMap<&'static str, u64>,
    pub draft: Draft,
    pub revision: u64,
    pub generation: u64,
    pub visit: u64,
    pub clears: u64,
    pub store_ready: bool,
    unsaved: bool,
    pub footer: FooterSnapshot,
    pub footer_seq: Option<u64>,
    pub cwd: Option<String>,
    pub projectless: bool,
    /// The new chat is made in a worktree of its own (`Place`): asked of the core with the
    /// first message, never before.
    pub worktree: Option<WorktreeLaunch>,
    pub notice: Option<String>,
    pub arbiter_n: Option<u64>,
    pub confirm_full_access: bool,
    pub created_chat: Option<(u64, String)>,
    send_from_keyboard: bool,
    skip_question: Option<Value>,
    busy_op: Option<u64>,
    send_visit: u64,
    pub stash: Option<Stash>,
    pub held: Option<Value>,
    pub held_sending: bool,
    pub sending: bool,
    pub editing: Option<(String, u64, Draft)>,
    /// The artifacts the queued row being edited keeps that are not this Mac's to change: on
    /// another Computer's chat they stay with the row, whatever the edit sends (its core keeps
    /// them), and are not drawn as chips that could be taken off.
    pub editing_keeps: usize,
    pick: Option<u64>,
    /// The selection sent with `pick`, shown until the chat's configuration answers.
    picking: Option<ModelSelection>,
    next_pick: Option<ModelSelection>,
    /// Each approval answered from this composer, by its id.
    pub approval_progress: BTreeMap<String, ApprovalProgress>,
    waiting_submit: Option<(bool, AttemptMode, String)>,
    archive_unavailable: bool,
    permission_provider: Option<cadrega_core_client::Provider>,
    /// A save of the text shown answered `stale` while this composer's own send of that same text
    /// (a `Begin` at the same clear number) was still on its way: by revision and clear number.
    /// The send's receipt decides: taken, the text is the attempt's and kept with it; not taken
    /// (refused, failed, its connection gone), the save's failure is said then.
    stale_behind_send: Option<(u64, u64)>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Operation {
    pub target: ComposerTarget,
    pub op_id: u64,
    pub revision: u64,
    pub generation: u64,
}
#[derive(Clone, Debug)]
pub struct ComposerEffect {
    pub operation: Operation,
    pub action: Effect,
}
#[derive(Clone, Debug)]
pub enum Effect {
    TakeStash {
        draft: Value,
        clears: u64,
        stash: Stash,
    },
    Persist {
        draft: Value,
        clears: u64,
    },
    Upload(AttachSource),
    CancelUpload(u64),
    Rpc {
        method: &'static str,
        params: Value,
    },
    Begin {
        content: AttemptContent,
        clears: u64,
    },
    Claim(String),
    Forget {
        id: String,
        restore: bool,
    },
    DispatchHeld {
        grant: String,
        receipt: Value,
        permission_held: bool,
        skip_question: Option<Value>,
    },
    LoadDraft,
}
#[derive(Clone, Debug)]
pub enum ComposerIntent {
    ReadModels {
        refresh: bool,
    },
    ReadLoadout,
    SaveLoadout(cadrega_core_client::composer::Loadout),
    RefreshUsage {
        account: Option<String>,
    },
    Visit(u64),
    Connect(u64),
    Arbiter {
        generation: u64,
        snapshot: Value,
    },
    Text(String),
    ToggleMode(TurnMode),
    Pick(ModelSelection),
    Place {
        cwd: Option<String>,
        projectless: bool,
        /// «Nuovo worktree» armed on the tray, for a project's folder only.
        worktree: Option<WorktreeLaunch>,
    },
    AddFile(AttachSource),
    RemoveFile(u64),
    Reference(ChatReference),
    RemoveReference(usize),
    /// An artifact attached as a pointer (Artefatti v3: a drop on the composer).
    Artifact(ArtifactRef),
    RemoveArtifact(usize),
    Submit {
        from_keyboard: bool,
        mode: AttemptMode,
        computer_name: String,
    },
    Recover(String),
    Forget {
        id: String,
        restore: bool,
    },
    Footer {
        generation: u64,
        sequence: u64,
        snapshot: FooterSnapshot,
    },
    EditRow(String),
    CancelEdit,
    SendRow {
        id: String,
        revision: u64,
        mode: SendMode,
        expected_run_id: Option<String>,
    },
    RemoveRow {
        id: String,
        revision: u64,
    },
    Permission(PermissionMode),
    ConfirmFullAccess(bool),
    Stop(StopTarget),
    StopStarted(String),
    OrchestraDeliver {
        turn_id: Option<String>,
    },
    OrchestraResume,
    GoalClear,
    GoalPause(bool),
    GoalEdit(String),
    /// «Interrompi chat vocale»: the realtime voice on this chat ends, whoever holds its call.
    VoiceStop,
    Resume,
    Resolve(cadrega_core_client::composer::ApprovalResolution),
    Notice(Option<String>),
    ArchiveStash { id: String, now: u64 },
    ReadStash,
    Park {
        id: String,
        now: u64,
    },
    ReorderStash {
        from: usize,
        to: usize,
    },
    RestoreStash {
        id: String,
        missing: HashSet<String>,
    },
    Complete(Operation, Result<Value, String>),
}
#[derive(Clone, Debug, Default)]
struct SharedComputer {
    generation: u64,
    catalog_seq: u64,
    catalog: Option<cadrega_core_client::ModelCatalog>,
    loadout: Option<cadrega_core_client::composer::Loadout>,
    stash: Option<Stash>,
    revision: u64,
}

impl SharedComputer {
    fn seed_catalog(&self, snap: &mut ComposerSnapshot) {
        // Unconnected previews can use the current catalog. Retired documents cannot.
        if snap.generation != 0 && snap.generation != self.generation {
            snap.catalog = None;
            snap.catalog_seq = 0;
        } else if snap.catalog_seq < self.catalog_seq {
            snap.catalog = self.catalog.clone();
            snap.catalog_seq = self.catalog_seq;
        }
    }
}

#[derive(Default)]
pub struct ComposerStore {
    states: HashMap<ComposerTarget, ComposerSnapshot>,
    shared: HashMap<ComposerComputer, SharedComputer>,
    next: u64,
    pending: BTreeMap<u64, ComposerEffect>,
}
impl ComposerSnapshot {
    /// A steer uses the durable outbox, but neither intermediate receipt needs a card.
    /// Keep other queued messages visible, and expose this one on a refused/uncertain send.
    pub fn steering_id(&self) -> Option<&str> {
        let held = self.held.as_ref()?;
        if (self.held_sending || self.sending) && held["content"]["mode"] == "steer" {
            held["ids"]["queueId"].as_str()
        } else {
            None
        }
    }

    pub fn visible_queue(&self) -> impl Iterator<Item = &QueuedMessage> {
        let steering = self.steering_id();
        self.footer.rows.iter().filter(move |r| {
            !matches!(r.state.as_str(), "sent" | "removed") && Some(r.id.as_str()) != steering
        })
    }

    /// The model the footer shows: the one last picked while the chat's configuration is on its
    /// way (so ←/→ on the effort add up instead of snapping back to the old one at each
    /// snapshot), then the draft's, then the chat's.
    pub fn selection(&self) -> Option<ModelSelection> {
        self.next_pick.clone().or_else(|| self.picking.clone()).or_else(|| self.draft.selection.clone()).or_else(|| self.footer.selection.clone())
    }
    /// A pick is on its way to the chat's configuration.
    pub fn picking(&self) -> bool {
        self.pick.is_some()
    }
    /// An answer to this approval is under way or given: its buttons stay still.
    pub fn approval_locked(&self, id: &str) -> bool {
        matches!(self.approval_progress.get(id), Some(ApprovalProgress::Resolving | ApprovalProgress::Resolved))
    }
    pub fn approval_error(&self, id: &str) -> Option<&str> {
        match self.approval_progress.get(id) {
            Some(ApprovalProgress::Failed(e)) => Some(e),
            _ => None,
        }
    }
}
impl ComposerStore {
    /// A worker on a retired connection can finish after its view went away.
    /// Discard just its operation, without touching a newer binding's state.
    pub fn retired_completion(&mut self, op: &Operation) {
        if self.pending.get(&op.op_id).is_some_and(|e| &e.operation == op) {
            self.pending.remove(&op.op_id);
        }
    }

    /// `op` is a save of the draft still on its way, and no send waits on it (it is not the
    /// operation that holds `sending`): its answer can change only `unsaved` and the notice.
    pub fn persisting(&self, op: &Operation) -> bool {
        self.pending.get(&op.op_id).is_some_and(|e| &e.operation == op && matches!(e.action, Effect::Persist { .. }))
            && self.states.get(&op.target).is_none_or(|s| s.busy_op != Some(op.op_id))
    }

    /// What a save's answer could change that a composer shows: its notice, and a chat it created
    /// still to be opened.
    pub fn shown_marks(&self, target: &ComposerTarget) -> (Option<String>, bool) {
        self.states.get(target).map_or((None, false), |s| (s.notice.clone(), s.created_chat.is_some()))
    }

    /// The draft shown is newer than any read of the store on its way: a typed draft whose write
    /// waited on a connection now gone. That read's answer keeps it and writes it again
    /// (`LoadDraft` answered for an older revision).
    pub fn touch(&mut self, target: &ComposerTarget) {
        if let Some(s) = self.states.get_mut(target) {
            s.revision += 1;
            if s.editing.is_none() {
                s.unsaved = true;
            }
        }
    }

    pub fn evict(&mut self, target: &ComposerTarget) -> bool {
        if self.pending.values().any(|e| &e.operation.target == target) { return false; }
        if self.states.get(target).is_some_and(|s| s.editing.is_some() || s.unsaved) { return false; }
        self.states.remove(target);
        true
    }
    pub fn snapshot(&self, target: &ComposerTarget) -> ComposerSnapshot {
        self.states.get(target).cloned().unwrap_or_default()
    }

    pub(super) fn catalog_stamp(&self, computer: &ComposerComputer) -> (u64, u64) {
        self.shared.get(computer).map_or((0, 0), |c| (c.generation, c.catalog_seq))
    }

    pub fn shared_revision(&self, computer: &ComposerComputer) -> u64 {
        self.shared.get(computer).map_or(0, |s| s.revision)
    }

    pub fn draft_revision(&self, target: &ComposerTarget) -> u64 {
        self.states.get(target).map_or(0, |s| s.revision)
    }

    /// Snapshot for a target seeded with its Computer's already-fetched catalog/loadout/stash
    /// and (before a live footer stream has answered) the shell model's live Conversation row.
    /// Passive Panoramica miniatures set `ready_for_preview = true` so controls render live
    /// without opening extra RPCs or event streams.
    pub fn snapshot_seeded(
        &self,
        target: &ComposerTarget,
        conversation: Option<&cadrega_core_client::Conversation>,
        ready_for_preview: bool,
    ) -> ComposerSnapshot {
        let mut snap = self.snapshot(target);
        if let Some(shared) = self.shared.get(&target.computer) {
            shared.seed_catalog(&mut snap);
            if snap.loadout.is_none() {
                snap.loadout = shared.loadout.clone();
            }
            if snap.stash.is_none() {
                snap.stash = shared.stash.clone();
            }
        }
        if snap.footer_seq.is_none()
            && let Some(c) = conversation
        {
            footer::apply_conversation(&mut snap.footer, c);
        }
        if ready_for_preview {
            snap.store_ready = true;
        }
        snap
    }
    pub fn dispatch(
        &mut self,
        target: ComposerTarget,
        intent: ComposerIntent,
    ) -> Vec<ComposerEffect> {
        let mut s = self.states.remove(&target).unwrap_or_default();
        if let Some(shared) = self.shared.get(&target.computer) {
            shared.seed_catalog(&mut s);
        }
        let mut actions = Vec::new();
        let mut submit_after_pick = None;
        let mut dirty = false;
        let mut taken = false;
        let mut loadout_changed = false;
        let chat = target.key();
        let slot = target.draft_key();
        let rpc = |method, params| Effect::Rpc { method, params };
        let next_id = self.next + 1;
        match intent {
            ComposerIntent::Visit(v) => {
                s.visit = v;
                s.created_chat = None
            }
            ComposerIntent::Connect(g) if g == s.generation && !s.sending && (!s.store_ready || !s.unsaved) => {
                if !self.pending.values().any(|e| e.operation.target == target && matches!(e.action, Effect::LoadDraft)) {
                    actions.push(Effect::LoadDraft);
                }
            }
            ComposerIntent::Connect(g) if g > s.generation => {
                s.generation = g;
                s.catalog = None;
                s.catalog_seq = 0;
                s.models_reread = None;
                s.reads.clear();
                let shared = self.shared.entry(target.computer.clone()).or_default();
                if g > shared.generation {
                    shared.generation = g;
                    shared.catalog = None;
                    shared.catalog_seq = 0;
                    shared.revision += 1;
                    // Inactive chats (including previews with no connection yet) can outlive
                    // the identity. Drop their copies before any raw snapshot is read again.
                    for (peer, state) in &mut self.states {
                        if peer.computer == target.computer {
                            state.catalog = None;
                            state.catalog_seq = 0;
                        }
                    }
                }
                shared.seed_catalog(&mut s);
                s.held_sending = false;
                s.arbiter_n = None;
                s.footer_seq = None;
                s.store_ready = false;
                s.pick = None;
                s.picking = None;
                s.next_pick = None;
                s.approval_progress.retain(|_, p| matches!(p, ApprovalProgress::Resolved));
                s.waiting_submit = None;
                s.archive_unavailable = false;
                s.busy_op = None;
                s.sending = false;
                self.pending.retain(|_, e| e.operation.target != target);
                for f in &mut s.draft.files {
                    if f.state == AttachmentState::Uploading {
                        f.state = AttachmentState::Error(cadrega_i18n::t("shell.composer.connectionInterrupted").into())
                    }
                }
                actions.push(Effect::LoadDraft)
            }
            ComposerIntent::Arbiter {
                generation,
                snapshot,
            } if generation == s.generation
                && snapshot["n"]
                    .as_u64()
                    .is_some_and(|n| s.arbiter_n.is_none_or(|old| n > old)) =>
            {
                s.arbiter_n = snapshot["n"].as_u64();
                s.held_sending = snapshot["attempts"][slot.as_ref()]["sending"] == true;
                s.held = snapshot["attempts"][slot.as_ref()].get("attempt").cloned();
                s.archive_unavailable = snapshot["state"] == "unavailable";
                if snapshot["state"] != "open" {
                    s.store_ready = false;
                    s.notice = Some(cadrega_i18n::tf("shell.composer.draftStorageUnavailable", &[("value", &(snapshot["reason"]).to_string())]))
                }
            }
            ComposerIntent::ReadModels { refresh } => {
                if refresh && target.paired() {
                    s.notice = Some(cadrega_i18n::t("shell.composer.updateModels").into())
                } else if s.reads.get("models.list").is_some_and(|id| self.pending.contains_key(id)) {
                    // Coalesce invalidations, retaining any explicit request to re-probe.
                    *s.models_reread.get_or_insert(false) |= refresh;
                } else {
                    s.reads.insert("models.list", next_id);
                    actions.push(rpc("models.list", json!({"refresh":refresh})))
                }
            }
            ComposerIntent::ReadLoadout => {
                s.reads.insert("loadout", next_id);
                actions.push(rpc("loadout.get", json!({})))
            }
            ComposerIntent::SaveLoadout(l) if !target.paired() => {
                s.reads.insert("loadout", next_id);
                actions.push(rpc("loadout.save", json!({"loadout":l})))
            }
            ComposerIntent::RefreshUsage { account } if !target.paired() => {
                let mut p = json!({"force":true});
                if let Some(id) = account {
                    p["instanceId"] = json!(id)
                }
                s.reads.insert("usage.refresh", next_id);
                actions.push(rpc("usage.refresh", p))
            }
            ComposerIntent::ToggleMode(mode) if !s.sending && s.held.is_none() => {
                s.draft.toggle_mode(mode);
                dirty = true;
            }
            ComposerIntent::Text(text) if !s.sending => {
                if text != s.draft.text {
                    s.draft.text = text;
                    dirty = true
                }
            }
            ComposerIntent::Pick(selection) => {
                if matches!(target.place, ComposerPlace::Chat(_)) {
                    if s.pick.is_some() {
                        s.next_pick = Some(selection);
                    } else {
                        let mut params = json!(&selection);
                        params["conversationId"] = json!(chat);
                        s.pick = Some(next_id);
                        s.picking = Some(selection);
                        actions.push(rpc("conversation.configure", params))
                    }
                } else {
                    s.draft.selection = Some(selection);
                    dirty = true
                }
            }
            ComposerIntent::Place { cwd, projectless, worktree } => {
                // A worktree is a checkout of a project: none without one.
                s.worktree = worktree.filter(|_| !projectless && cwd.is_some());
                s.cwd = cwd;
                s.projectless = projectless;
            }
            ComposerIntent::Reference(c) => {
                if target.paired() {
                    s.notice = Some(cadrega_i18n::t("shell.composer.chatReferencesAreAvailableOn").into())
                } else if !(matches!(target.place, ComposerPlace::Chat(_))
                    && c.computer.is_none()
                    && c.id == chat)
                    && s.draft.chats.len() < 8
                    && !s.draft.chats.iter().any(|x| {
                        x.id == c.id
                            && x.computer.as_ref().map(|p| &p.pin)
                                == c.computer.as_ref().map(|p| &p.pin)
                    })
                {
                    s.draft.chats.push(c);
                    dirty = true
                }
            }
            ComposerIntent::RemoveReference(i) if i < s.draft.chats.len() => {
                s.draft.chats.remove(i);
                dirty = true
            }
            ComposerIntent::Artifact(a) => {
                if target.paired() {
                    s.notice = Some(artifacts_here_only().into())
                } else {
                    match s.draft.attach_artifact(a) {
                        Ok(taken) => dirty |= taken,
                        Err(why) => s.notice = Some(why.into()),
                    }
                }
            }
            ComposerIntent::RemoveArtifact(i) if i < s.draft.artifacts.len() => {
                s.draft.artifacts.remove(i);
                dirty = true
            }
            ComposerIntent::AddFile(src) => match admit(&s.draft.files, &src) {
                Ok(true) => {
                    s.draft.files.push(DraftAttachment {
                        token: next_id,
                        fingerprint: src.fingerprint.clone(),
                        name: src.name.clone(),
                        mime: src.mime.clone(),
                        size: src.size,
                        state: AttachmentState::Uploading,
                    });
                    actions.push(Effect::Upload(src));
                    dirty = true
                }
                Err(e) => s.notice = Some(e.into()),
                _ => {}
            },
            ComposerIntent::RemoveFile(token) => {
                if let Some(f) = s.draft.files.iter_mut().find(|f| f.token == token) {
                    if f.state == AttachmentState::Uploading {
                        actions.push(Effect::CancelUpload(token))
                    }
                    f.state = AttachmentState::Removed;
                    dirty = true
                }
            }
            ComposerIntent::Footer {
                generation,
                sequence,
                snapshot,
            } if generation == s.generation && s.footer_seq.is_none_or(|n| sequence > n) => {
                s.footer_seq = Some(sequence);
                // An approval the core took away needs no progress any more.
                s.approval_progress.retain(|id, _| snapshot.deferred_id.as_ref() == Some(id) || snapshot.approvals.iter().any(|a| &a.id == id));
                if s.pick.is_none() {
                    if let Some(selection) = &snapshot.selection {
                        s.draft.selection = Some(selection.clone())
                    }
                }
                s.footer = snapshot;
            }
            ComposerIntent::Stop(subject) => {
                if s.footer.stop.as_ref() == Some(&subject) {
                    actions.push(rpc(
                        "run.cancel",
                        json!({"conversationId":chat,"target":subject}),
                    ))
                } else {
                    s.notice = Some(cadrega_i18n::t("shell.composer.theTurnChanged").into())
                }
            }
            ComposerIntent::StopStarted(turn) => {
                if !s.footer.running && s.footer.last_turn.as_ref() == Some(&turn) {
                    actions.push(rpc(
                        "orchestra.stopStarted",
                        json!({"conversationId":chat,"turnId":turn}),
                    ))
                } else {
                    s.notice = Some(cadrega_i18n::t("shell.composer.theTurnChanged").into())
                }
            }
            ComposerIntent::OrchestraDeliver { turn_id } => {
                let mut params = json!({"conversationId": chat});
                if let Some(turn) = turn_id.or_else(|| s.footer.last_turn.clone()) {
                    params["turnId"] = json!(turn);
                }
                actions.push(rpc("orchestra.deliver", params));
            }
            ComposerIntent::GoalClear => actions.push(rpc("goal.clear", json!({"conversationId":chat}))),
            ComposerIntent::GoalPause(pause) => actions.push(rpc("goal.set", json!({
                "conversationId":chat, "status": if pause { "paused" } else { "active" }
            }))),
            ComposerIntent::GoalEdit(objective) => actions.push(rpc("goal.set", json!({"conversationId":chat, "objective":objective}))),
            ComposerIntent::OrchestraResume => actions.push(rpc(
                "orchestra.resume",
                json!({"conversationId": chat}),
            )),
            ComposerIntent::VoiceStop => actions.push(rpc("voice.stop", json!({"conversationId":chat}))),
            ComposerIntent::Resume => {
                if let Some(turn) = &s.footer.resume_turn {
                    actions.push(rpc(
                        "run.resume",
                        json!({"conversationId":chat,"turnId":turn}),
                    ))
                }
            }
            ComposerIntent::Resolve(a) => {
                // One answer per approval: a second click, a held key or a late echo of the first
                // finds it under way and sends nothing (PermissionCard.tsx `locked`).
                if !s.approval_locked(&a.id)
                    && a.conversation_id == chat
                    && let Some(card) = s.footer.approvals.iter().find(|v| v.id == a.id && v.run_id == a.run_id)
                {
                    s.approval_progress.insert(a.id.clone(), ApprovalProgress::Resolving);
                    if card.deferred_count > 0 {
                        let answer = if a.skipped.contains(&a.id) { Value::Null } else { json!(a.answers.get(&a.id)) };
                        actions.push(rpc("question.reply", json!({
                            "conversationId": chat, "runId": a.run_id, "id": a.id, "answer": answer
                        })));
                    } else {
                        actions.push(rpc("approval.resolve", json!(a)));
                    }
                }
            }
            ComposerIntent::Permission(mode) => {
                // The provider the footer shows (`selection`): the draft's, or the chat's own.
                if let Some(model) = s.selection() {
                    let provider = model.provider;
                    if target.paired() && matches!(target.place, ComposerPlace::Launcher(_)) {
                        s.notice = Some(cadrega_i18n::t("shell.composer.newChatsUseTheirComputers").into())
                    } else if mode == PermissionMode::FullAccess {
                        s.confirm_full_access = true;
                        s.permission_provider = Some(provider)
                    } else if mode != PermissionMode::Unknown {
                        apply_permission(&target, &mut s, provider, mode, &mut dirty, &mut actions)
                    }
                }
            }
            ComposerIntent::ConfirmFullAccess(yes) => {
                if s.confirm_full_access && yes {
                    if let Some(provider) = s
                        .permission_provider
                        .filter(|p| s.selection().is_some_and(|m| m.provider == *p))
                    {
                        apply_permission(
                            &target,
                            &mut s,
                            provider,
                            PermissionMode::FullAccess,
                            &mut dirty,
                            &mut actions,
                        )
                    }
                }
                s.confirm_full_access = false;
                s.permission_provider = None;
            }
            ComposerIntent::EditRow(id) if s.editing.is_none() => {
                if let Some(row) = s
                    .footer
                    .rows
                    .iter()
                    .find(|v| v.id == id && v.conversation_id == chat && v.state == "queued")
                {
                    s.editing = Some((id, row.revision, s.draft.clone()));
                    // Another Computer's row: its artifacts stay with it, not in the draft.
                    let theirs = target.paired();
                    s.editing_keeps = if theirs { row.artifacts.len() } else { 0 };
                    if s.editing_keeps > 0 {
                        s.notice = Some(edit_keeps_artifacts().into());
                    }
                    s.draft = Draft {
                        permissions: Default::default(),
                        text: row.text.clone(),
                        modes: row.modes.clone(),
                        files: restored_files(&row.attachments, &mut self.next),
                        chats: row.chats.clone(),
                        artifacts: if theirs { Vec::new() } else { row.artifacts.clone() },
                        selection: row.selection.clone().or(s.draft.selection.clone()),
                    };
                    s.revision += 1
                }
            }
            ComposerIntent::CancelEdit => {
                s.editing_keeps = 0;
                if let Some((_, _, prior)) = s.editing.take() {
                    s.draft = prior;
                    dirty = true
                }
            }
            ComposerIntent::RemoveRow { id, revision } => actions.push(rpc(
                "queue.remove",
                json!({"conversationId":chat,"id":id,"revision":revision}),
            )),
            ComposerIntent::SendRow {
                id,
                revision,
                mode,
                expected_run_id,
            } => {
                let mut params = json!({"conversationId":chat,"id":id,"revision":revision,"mode":mode});
                if let Some(run_id) = expected_run_id {
                    params["expectedRunId"] = json!(run_id);
                }
                actions.push(rpc("queue.send", params));
            }
            ComposerIntent::Submit {
                from_keyboard,
                mode,
                computer_name,
            } => {
                let ready = s.store_ready
                    && s.pick.is_none()
                    && !s.sending
                    && !s.draft.blocked()
                    && !s.draft.holds_nothing();
                let empty = !s.draft.blocked() && s.draft.holds_nothing();
                let held_id = s.held.as_ref().and_then(|v| v["attemptId"].as_str());
                if !s.sending {
                    s.send_from_keyboard = from_keyboard;
                    s.send_visit = s.visit
                }
                if target.paired() && from_keyboard && pending_permission(&s.footer) {
                    s.notice = Some(cadrega_i18n::t("shell.composer.permissionPendingClickToDecide").into())
                } else if empty
                    && s.store_ready
                    && !s.sending
                    && held_id.is_some()
                {
                    s.sending = true;
                    s.skip_question = None;
                    actions.push(Effect::Claim(held_id.unwrap().into()))
                } else if empty && !s.sending && s.editing.is_some() && s.editing_keeps > 0 {
                    // Another Computer's row keeps its artifacts: emptied here it is neither sent
                    // empty (the door and the core refuse it) nor removed (its × does that).
                    s.notice = Some(edit_keeps_empty().into())
                } else if empty && !s.sending && s.editing.is_some() {
                    let (id, revision, _) = s.editing.as_ref().unwrap();
                    s.sending = true;
                    actions.push(rpc(
                        "queue.remove",
                        json!({"conversationId":chat,"id":id,"revision":revision}),
                    ))
                } else if !target.paired()
                    && s.pick.is_some()
                    && s.store_ready
                    && !s.sending
                    && !empty
                    && !s.draft.blocked()
                {
                    s.waiting_submit = Some((from_keyboard, mode, computer_name))
                } else if !ready {
                    s.notice = Some(cadrega_i18n::t("shell.composer.sendPendingCheckTheDraft").into())
                } else if !target.paired()
                    && matches!(target.place, ComposerPlace::Launcher(_))
                    && s.catalog.as_ref().is_some_and(|c| !super::labels::has_real_models(c))
                {
                    s.notice = Some(
                        cadrega_i18n::t("shell.composer.noCLIProviderConfiguredOpen")
                            .into(),
                    )
                } else if let Some(selection) = s.draft.selection.clone() {
                    let skip=s.footer.in_chat_questions.then(||s.footer.approvals.iter().find_map(|a|{
                        let ids:Vec<_>=a.questions.as_ref()?.as_array()?.iter().filter_map(|q|q["id"].as_str()).collect();
                        (!ids.is_empty()).then(||json!({"conversationId":chat,"runId":a.run_id,"id":a.id,"allow":true,"answers":{},"skipped":ids}))
                    })).flatten();
                    s.skip_question = skip.clone();
                    let selection_provider = selection.provider;
                    let mode = if !s.draft.modes.is_empty() && s.footer.running {
                        AttemptMode::Queue
                    } else if skip.is_some() {
                        AttemptMode::Steer
                    } else {
                        s.footer.submit_mode(mode, &selection)
                    };
                    let content = AttemptContent {
                        modes: s.draft.modes.clone(),
                        text: s.draft.text.clone(),
                        attachments: s.draft.attachments(),
                        chats: s.draft.chats.clone(),
                        // Remote targets never get here with artifacts (`Artifact` refuses them).
                        artifacts: if target.paired() { Vec::new() } else { s.draft.artifacts.clone() },
                        selection,
                        mode,
                        expected_run_id: if mode == AttemptMode::Steer { s.footer.run.clone() } else { None },
                        computer: computer_name,
                        conversation_id: match &target.place {
                            ComposerPlace::Chat(id) => Some(id.clone()),
                            _ => None,
                        },
                        cwd: s.cwd.clone(),
                        projectless: s.projectless,
                        worktree: s
                            .worktree
                            .clone()
                            .filter(|_| matches!(target.place, ComposerPlace::Launcher(_)) && !s.projectless),
                        permissions: if !target.paired()
                            && matches!(target.place, ComposerPlace::Launcher(_))
                        {
                            launch_permissions(&s, selection_provider)
                        } else {
                            Default::default()
                        },
                        reply_to: None,
                    };
                    if let Some((id, revision, _)) = &s.editing {
                        let mut p = json!(content.message());
                        p["modes"] = json!(content.modes);
                        p["conversationId"] = json!(chat);
                        p["id"] = json!(id);
                        p["revision"] = json!(revision);
                        actions.push(rpc("queue.edit", p));
                        s.sending = true
                    } else if s.held.is_some() {
                        s.notice = Some(cadrega_i18n::t("shell.composer.checkThePendingMessage").into())
                    } else if content.conversation_id.is_some()
                        || content.projectless
                        || content.cwd.is_some()
                    {
                        s.sending = true;
                        actions.push(Effect::Begin { content, clears: s.clears })
                    }
                }
            }
            ComposerIntent::Recover(id) if s.store_ready && !s.sending => {
                s.skip_question = None;
                s.send_from_keyboard = false;
                s.send_visit = s.visit;
                s.sending = true;
                actions.push(Effect::Claim(id))
            }
            ComposerIntent::Forget { id, restore } if s.store_ready && !s.sending => {
                s.sending = true;
                actions.push(Effect::Forget { id, restore })
            }
            ComposerIntent::ReadStash
            | ComposerIntent::Park { .. }
            | ComposerIntent::RestoreStash { .. }
            | ComposerIntent::ReorderStash { .. }
                if target.paired() =>
            {
                s.notice = Some(cadrega_i18n::t("shell.composer.notesAreAvailableOnThe").into())
            }
            ComposerIntent::Notice(message) => s.notice = message,
            ComposerIntent::ArchiveStash { id, now } if !target.paired() => {
                if let Some(mut stash) = s.stash.clone() && let Some(i) = stash.entries.iter().position(|e| e.id == id) {
                    let mut entry = stash.entries.remove(i);
                    entry.archived_at = Some(now);
                    stash.archived.insert(0,entry);
                    actions.push(rpc("stash.save",json!({"expectedRevision":stash.revision,"stash":stash})));
                }
            }
            ComposerIntent::ReadStash => actions.push(rpc("stash.get", json!({}))),
            ComposerIntent::Park { id, now } if !s.sending && !s.draft.blocked() => {
                if let Some(mut stash) = s.stash.clone() {
                    stash.entries.insert(
                        0,
                        StashEntry {
                            modes: s.draft.modes.clone(),
                            id,
                            text: s.draft.text.clone(),
                            attachments: s.draft.attachments(),
                            chats: s.draft.chats.clone(),
                            artifacts: s.draft.artifacts.clone(),
                            saved_at: now,
                            conversation_id: matches!(target.place, ComposerPlace::Chat(_))
                                .then(|| chat.into()),
                            archived_at: None,
                        },
                    );
                    s.sending = true;
                    actions.push(rpc(
                        "stash.save",
                        json!({"expectedRevision":stash.revision,"stash":stash}),
                    ))
                }
            }
            ComposerIntent::ReorderStash { from, to } => {
                if let Some(mut stash) = s.stash.clone() {
                    if from < stash.entries.len() && to < stash.entries.len() {
                        let e = stash.entries.remove(from);
                        stash.entries.insert(to, e);
                        actions.push(rpc(
                            "stash.save",
                            json!({"expectedRevision":stash.revision,"stash":stash}),
                        ))
                    }
                }
            }
            ComposerIntent::RestoreStash { id, missing }
                if s.store_ready && !s.sending && s.editing.is_none() =>
            {
                if let Some(mut stash) = s.stash.clone() {
                    if let Some(i) = stash.entries.iter().position(|e| e.id == id) {
                        let entry = stash.entries.remove(i);
                        let kept: Vec<_> = entry
                            .attachments
                            .iter()
                            .filter(|a| {
                                !missing.contains(&a.id)
                                    && !s.draft.attachments().iter().any(|f| f.id == a.id)
                            })
                            .cloned()
                            .collect();
                        let live: Vec<_> = s
                            .draft
                            .files
                            .iter()
                            .filter(|f| f.state != AttachmentState::Removed)
                            .collect();
                        if live.len() + kept.len() > 100
                            || live
                                .iter()
                                .map(|f| f.size)
                                .chain(kept.iter().map(|f| f.size))
                                .fold(0u64, u64::saturating_add)
                                > 4 << 30
                        {
                            s.notice = Some(cadrega_i18n::t("shell.composer.tooManyAttachmentsToRestore").into());
                        } else if artifacts_over(&s.draft.artifacts, &entry.artifacts) > 0 {
                            // Checked before the take, as the web composer does: the prompt stays
                            // in the Stash, whole, and the limit is said.
                            s.notice = Some(artifacts_full().into());
                        } else {
                            if s.draft.text.trim().is_empty() {
                                s.draft.text = entry.text
                            } else if !entry.text.trim().is_empty() {
                                s.draft.text =
                                    format!("{}\n\n{}", s.draft.text.trim_end(), entry.text)
                            }
                            for mode in entry.modes {
                                if !s.draft.modes.contains(&mode) { s.draft.modes.push(mode); }
                            }
                            s.draft.files.extend(restored_files(&kept, &mut self.next));
                            for c in entry.chats {
                                if s.draft.chats.len() < 8
                                    && !s.draft.chats.iter().any(|v| {
                                        v.id == c.id
                                            && v.computer.as_ref().map(|a| &a.pin)
                                                == c.computer.as_ref().map(|a| &a.pin)
                                    })
                                {
                                    s.draft.chats.push(c)
                                }
                            }
                            // Each artifact once, within the limit, after those already attached.
                            s.draft.artifacts = dedupe_artifacts(s.draft.artifacts.drain(..).chain(entry.artifacts));
                            if !missing.is_empty() {
                                s.notice = Some(cadrega_i18n::t("shell.composer.someAttachmentsAreNoLonger").into())
                            }
                            s.revision += 1;
                            s.sending = true;
                            actions.push(Effect::TakeStash {
                                draft: s.draft.saved(),
                                clears: s.clears,
                                stash,
                            });
                        }
                    }
                }
            }
            ComposerIntent::Complete(op, result)
                if op.target == target
                    && s.generation == op.generation
                    && self
                        .pending
                        .get(&op.op_id)
                        .is_some_and(|e| e.operation == op) =>
            {
                let effect = self.pending.remove(&op.op_id).unwrap().action;
                let owned_busy = s.busy_op == Some(op.op_id);
                if owned_busy {
                    s.busy_op = None;
                    s.sending = false;
                }
                match (effect, result) {
                    (
                        Effect::Rpc {
                            method: "models.list",
                            ..
                        },
                        result,
                    ) if s.reads.get("models.list") == Some(&op.op_id) => {
                        s.reads.remove("models.list");
                        let shared = self.shared.entry(target.computer.clone()).or_default();
                        if shared.generation == op.generation {
                            // Operation ids order reads across chats, even if replies arrive backwards.
                            if op.op_id > shared.catalog_seq {
                                match result.and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string())) {
                                    Ok(c) => {
                                        shared.catalog = Some(c);
                                        shared.catalog_seq = op.op_id;
                                        shared.revision += 1;
                                        shared.seed_catalog(&mut s);
                                    }
                                    Err(e) => s.notice = Some(e),
                                }
                            }
                            if let Some(refresh) = s.models_reread.take() {
                                s.reads.insert("models.list", next_id);
                                actions.push(rpc("models.list", json!({"refresh":refresh})));
                            }
                        }
                    }
                    (
                        Effect::Rpc {
                            method: "loadout.get",
                            ..
                        },
                        Ok(v),
                    ) if s.reads.get("loadout") == Some(&op.op_id) => {
                        s.loadout = serde_json::from_value(v).ok();
                        loadout_changed = s.loadout.is_some();
                        if s.draft.selection.is_none() {
                            s.draft.selection = s
                                .loadout
                                .as_ref()
                                .and_then(|l| l.slots.get(l.default_slot as usize)?.clone())
                                .or_else(|| Some(ModelSelection { provider: cadrega_core_client::Provider::Codex, provider_instance_id: None, model: String::new(), effort: String::new(), fast: false }))
                        }
                    }
                    (
                        Effect::Rpc {
                            method: "loadout.save",
                            params,
                        },
                        Ok(_),
                    ) if s.reads.get("loadout") == Some(&op.op_id) => {
                        s.loadout = serde_json::from_value(params["loadout"].clone()).ok();
                        loadout_changed = s.loadout.is_some();
                    }
                    (
                        Effect::Rpc {
                            method: "usage.refresh",
                            ..
                        },
                        Ok(v),
                    ) if s.reads.get("usage.refresh") == Some(&op.op_id) => {
                        s.usage = serde_json::from_value(v).ok()
                    }
                    (Effect::Upload(_), answer) => {
                        if let Some(f) =
                            s.draft.files.iter_mut().find(|f| {
                                f.token == op.op_id && f.state == AttachmentState::Uploading
                            })
                        {
                            f.state = match answer
                                .and_then(|v| serde_json::from_value(v).map_err(|e| e.to_string()))
                            {
                                Ok(a) => AttachmentState::Ready(a),
                                Err(e) => AttachmentState::Error(e),
                            };
                            dirty = true
                        }
                    }
                    (
                        Effect::Rpc {
                            method: "conversation.configure",
                            params,
                        },
                        result,
                    ) if s.pick == Some(op.op_id) => {
                        s.pick = None;
                        s.picking = None;
                        if let Some(next) = s.next_pick.take() {
                            let mut p = json!(next);
                            p["conversationId"] = json!(chat);
                            actions.push(rpc("conversation.configure", p));
                            s.pick = Some(next_id);
                            s.picking = Some(next)
                        }
                        match result {
                            Ok(_) => {
                                if s.pick.is_none() {
                                    submit_after_pick = s.waiting_submit.take()
                                }
                                s.draft.selection = serde_json::from_value(params).ok();
                                dirty = true
                            }
                            Err(e) => {
                                s.waiting_submit = None;
                                s.notice = Some(e)
                            }
                        }
                    }
                    (
                        Effect::Rpc {
                            method: "run.cancel",
                            ..
                        },
                        Ok(v),
                    ) if v["stop"] == "gone" => s.notice = Some(cadrega_i18n::t("shell.composer.theTurnChanged").into()),
                    (
                        Effect::Rpc {
                            method: "approval.resolve" | "question.reply",
                            params,
                        },
                        result,
                    ) => {
                        if let Some(id) = params["id"].as_str() {
                            let progress = match result {
                                Ok(_) => ApprovalProgress::Resolved,
                                Err(e) => ApprovalProgress::Failed(e),
                            };
                            if s.footer.deferred_id.as_deref() == Some(id) || s.footer.approvals.iter().any(|a| a.id == id) {
                                s.approval_progress.insert(id.to_owned(), progress);
                            }
                        }
                    }
                    (Effect::Persist { .. }, _) if op.revision != s.revision => {}
                    // An older save of this key than one the store already took: the newer save's
                    // answer speaks for the text shown (drafts_arbiter.rs `save`).
                    (Effect::Persist { .. }, Ok(v)) if super::drafts::superseded(&v) => {}
                    // The clear number moved under this save because this composer's own send of
                    // the same text (emitted at this revision or later, at the same clear number)
                    // got to the store first: its receipt, still on its way, decides.
                    (Effect::Persist { clears, .. }, Ok(v))
                        if v["stale"] == true && self.pending.values().any(|e| {
                            e.operation.target == target && e.operation.revision >= op.revision && takes(&e.action, clears)
                        }) =>
                    {
                        s.stale_behind_send = Some((op.revision, clears))
                    }
                    (Effect::Begin { .. } | Effect::Claim(_) | Effect::Forget { .. } | Effect::DispatchHeld { .. }, Err(e)) => {
                        s.notice = Some(e);
                        s.store_ready = false;
                        actions.push(Effect::LoadDraft);
                    }
                    (_, Err(e)) => s.notice = Some(e),
                    (Effect::LoadDraft, Ok(v)) => {
                        if v["state"] == "open" && v["n"].as_u64() < s.arbiter_n {
                            if !s.archive_unavailable {
                                actions.push(Effect::LoadDraft)
                            }
                        } else if v["state"] == "open" {
                            s.store_ready = true;
                            s.clears = v["clears"][slot.as_ref()].as_u64().unwrap_or_default();
                            if v["n"].as_u64() >= s.arbiter_n {
                                s.held_sending = v["attempts"][slot.as_ref()]["sending"] == true;
                                s.held = v["attempts"][slot.as_ref()].get("attempt").cloned();
                                s.arbiter_n = v["n"].as_u64()
                            };
                            if op.revision == s.revision {
                                if v["drafts"].get(slot.as_ref()).is_none() && s.held.is_some() { s.draft.clear(); s.revision += 1; }
                                if let Some(d) = v["drafts"].get(slot.as_ref()) {
                                    adopt(&mut s, d, &mut self.next)
                                }
                            } else {
                                dirty = true
                            }
                        } else {
                            s.notice =
                                Some(cadrega_i18n::tf("shell.composer.draftStorageUnavailable", &[("value", &(v["reason"]).to_string())]))
                        }
                    }
                    (Effect::Begin { .. } | Effect::Claim(_), Ok(v)) => {
                        let receipt = &v["receipt"];
                        if receipt["attempt"].is_object() && receipt["n"].as_u64() >= s.arbiter_n {
                            s.held = Some(receipt["attempt"].clone())
                        }
                        if receipt["yours"] == true {
                            if let Some(n) = receipt["clears"].as_u64() {
                                s.clears = n;
                                s.draft.clear();
                                dirty = true;
                                // The text is the attempt's now, kept on disk with it: a save of it
                                // that did not go through has nothing left to say.
                                taken = true;
                                if s.notice.as_deref() == Some(save_failed()) {
                                    s.notice = None
                                }
                            }
                            if let Some(g) = v["grant"].as_str() {
                                actions.push(Effect::DispatchHeld {
                                    grant: g.into(),
                                    skip_question: s.skip_question.take(),
                                    receipt: receipt.clone(),
                                    permission_held: s.send_from_keyboard
                                        && pending_permission(&s.footer),
                                });
                                s.sending = true
                            }
                        } else if let Some(r) = receipt["refused"].as_str() {
                            s.notice = Some(r.into());
                            if matches!(r, "stale" | "notHolder") {
                                s.store_ready = false;
                                actions.push(Effect::LoadDraft)
                            }
                        }
                    }
                    (Effect::Forget { .. }, Ok(v)) => {
                        if let Some(reason) = v["refused"].as_str() {
                            s.notice = Some(reason.into());
                        } else {
                            s.held = None;
                            if let Some(n) = v["clears"].as_u64() {
                                s.clears = n;
                                adopt(&mut s, &v["draft"], &mut self.next);
                                dirty = true
                            }
                        }
                    }
                    (Effect::DispatchHeld { .. }, Ok(v)) => {
                        if v["kind"] == "done" {
                            mark_created(&mut s, &target, &v);
                            s.held = None
                        } else {
                            s.notice = Some(v.to_string());
                        }
                    }
                    (
                        Effect::Rpc {
                            method: "permissions.configure",
                            params,
                        },
                        Ok(v),
                    ) => {
                        let mode = serde_json::from_value(params["mode"].clone()).ok();
                        s.footer.next_permission = mode;
                        if v["applied"] == "live" {
                            s.footer.active_permission = mode
                        }
                    }
                    (
                        Effect::Rpc {
                            method: "queue.edit" | "queue.remove",
                            ..
                        },
                        Ok(_),
                    ) if owned_busy && op.revision == s.revision => {
                        s.editing_keeps = 0;
                        if let Some((_, _, draft)) = s.editing.take() {
                            s.draft = draft;
                            dirty = true
                        }
                    }
                    (Effect::TakeStash { mut stash, .. }, Ok(v)) => {
                        stash.revision = v["revision"].as_u64().unwrap_or(stash.revision);
                        s.stash = Some(stash)
                    }
                    (
                        Effect::Rpc {
                            method: "stash.get",
                            ..
                        },
                        Ok(v),
                    ) => {
                        if s.stash.as_ref().is_none_or(|old| {
                            old.revision <= v["revision"].as_u64().unwrap_or_default()
                        }) {
                            s.stash = if v.is_null() {
                                Some(Stash {
                                    version: 1,
                                    revision: 0,
                                    entries: vec![],
                                    archived: vec![],
                                })
                            } else {
                                serde_json::from_value(v).ok()
                            }
                        }
                    }
                    (
                        Effect::Rpc {
                            method: "stash.save",
                            params,
                        },
                        Ok(v),
                    ) => {
                        if let Ok(mut next) =
                            serde_json::from_value::<Stash>(params["stash"].clone())
                        {
                            let parked = s
                                .stash
                                .as_ref()
                                .is_some_and(|old| old.entries.len() < next.entries.len());
                            next.revision = v["revision"].as_u64().unwrap_or(next.revision);
                            s.stash = Some(next);
                            if parked && op.revision == s.revision {
                                s.draft.clear();
                                dirty = true
                            }
                        }
                    }
                    (Effect::Persist { .. }, Ok(v)) if super::drafts::save_refused(&v) => {
                        s.notice = Some(save_failed().into())
                    }
                    (Effect::Persist { .. }, Ok(_)) => s.unsaved = false,
                    _ => {}
                }
            }
            _ => {}
        }
        // A save that answered `stale` behind this composer's own send waits for that send's
        // receipt. Once no such send is on its way (answered, or dropped with its connection), a
        // send that did not take the text leaves the save's failure to say.
        if let Some((revision, clears)) = s.stale_behind_send
            && !self.pending.values().any(|e| {
                e.operation.target == target && e.operation.revision >= revision && takes(&e.action, clears)
            })
        {
            s.stale_behind_send = None;
            if !taken && s.notice.is_none() {
                s.notice = Some(save_failed().into())
            }
        }
        if dirty {
            s.revision += 1;
            if s.editing.is_none() { s.unsaved = true; }
            if s.store_ready && s.editing.is_none() {
                actions.push(Effect::Persist {
                    draft: s.draft.saved(),
                    clears: s.clears,
                })
            }
        }
        let mut effects = Vec::new();
        for action in actions {
            self.next += 1;
            if s.sending && s.busy_op.is_none() {
                s.busy_op = Some(self.next)
            }
            let effect = ComposerEffect {
                operation: Operation {
                    target: target.clone(),
                    op_id: self.next,
                    revision: s.revision,
                    generation: s.generation,
                },
                action,
            };
            self.pending.insert(self.next, effect.clone());
            effects.push(effect)
        }
        if s.loadout.is_some() || s.stash.is_some() {
            let shared = self.shared.entry(target.computer.clone()).or_default();
            let mut changed = false;
            if let Some(loadout) = &s.loadout
                && (loadout_changed || shared.loadout.is_none())
            {
                shared.loadout = Some(loadout.clone());
                changed = true;
            }
            if let Some(stash) = &s.stash
                && shared.stash.as_ref().is_none_or(|old| old.revision < stash.revision || (old.revision == stash.revision && old.entries.len() != stash.entries.len()))
            {
                shared.stash = Some(stash.clone());
                changed = true;
            }
            if changed {
                shared.revision += 1;
            }
        }
        self.states.insert(target.clone(), s);
        if let Some((from_keyboard, mode, computer_name)) = submit_after_pick {
            effects.extend(self.dispatch(
                target,
                ComposerIntent::Submit {
                    from_keyboard,
                    mode,
                    computer_name,
                },
            ));
        }
        effects
    }
}
fn restored_files(files: &[Attachment], counter: &mut u64) -> Vec<DraftAttachment> {
    files
        .iter()
        .map(|a| {
            *counter += 1;
            DraftAttachment {
                token: *counter,
                fingerprint: a.id.clone(),
                size: a.size,
                name: a.name.clone(),
                mime: a.mime.clone(),
                state: AttachmentState::Ready(a.clone()),
            }
        })
        .collect()
}
fn adopt(s: &mut ComposerSnapshot, d: &Value, counter: &mut u64) {
    if let Some(text) = d["text"].as_str() {
        // The modes the draft was saved with; one saved without any (before a mode was chosen, or
        // by a composer that keeps none) says nothing of them, and takes away none chosen here.
        // Each mode it names is the draft's now; a mode chosen here for a provider it does not
        // name stays (a mode is only ever changed for another, never taken away).
        if let Ok(saved) = serde_json::from_value::<BTreeMap<String, PermissionMode>>(d["permissions"].clone()) {
            s.draft.permissions.extend(saved);
        }
        s.draft.text = text.into();
        s.draft.files = restored_files(
            &serde_json::from_value::<Vec<Attachment>>(d["files"].clone()).unwrap_or_default(),
            counter,
        );
        s.draft.modes = serde_json::from_value(d["modes"].clone()).unwrap_or_default();
        s.draft.chats = serde_json::from_value(d["chats"].clone()).unwrap_or_default();
        s.draft.artifacts = artifacts_of(&d["artifacts"]);
        if let Ok(sel) = serde_json::from_value(d["selection"].clone()) {
            s.draft.selection = Some(sel)
        }
        s.revision += 1
    }
}

/// This composer's own send of the draft saved at `clears`: once its receipt is answered `yours`,
/// the store holds that text in the attempt (drafts_arbiter.rs `begin` raises the clear number).
fn takes(action: &Effect, clears: u64) -> bool {
    matches!(action, Effect::Begin { clears: c, .. } if *c == clears)
}

fn pending_permission(footer: &FooterSnapshot) -> bool {
    footer.approvals.iter().any(|a| {
        a.questions
            .as_ref()
            .and_then(Value::as_array)
            .is_none_or(|q| q.is_empty())
    })
}
fn mark_created(s: &mut ComposerSnapshot, target: &ComposerTarget, v: &Value) {
    if matches!(target.place, ComposerPlace::Launcher(_)) && s.visit == s.send_visit {
        s.created_chat = v["conversationId"].as_str().map(|id| (s.visit, id.into()))
    }
}

/// The modes a new chat is created with (`conversation.create`'s `permissions`): the draft's, one
/// per provider, and always the one the control shows for the provider the chat starts on, so
/// what is shown is what is sent.
fn launch_permissions(s: &ComposerSnapshot, provider: cadrega_core_client::Provider) -> BTreeMap<String, PermissionMode> {
    let mut permissions = s.draft.permissions.clone();
    let shown = super::picker::permission::mode_of(s, provider);
    if shown != PermissionMode::Unknown && provider != cadrega_core_client::Provider::Unknown {
        permissions.insert(super::labels::provider_id(provider).into(), shown);
    }
    permissions
}

fn apply_permission(
    t: &ComposerTarget,
    s: &mut ComposerSnapshot,
    provider: cadrega_core_client::Provider,
    mode: PermissionMode,
    dirty: &mut bool,
    effects: &mut Vec<Effect>,
) {
    if matches!(t.place, ComposerPlace::Launcher(_)) {
        // A new chat has no footer of its own: its modes are the draft's, one per provider
        // (PermissionPicker.tsx), the only thing both the control and `conversation.create` read.
        if !t.paired() {
            s.draft
                .permissions
                .insert(super::labels::provider_id(provider).into(), mode);
            *dirty = true;
        }
    } else {
        effects.push(Effect::Rpc {
            method: "permissions.configure",
            params: json!({"conversationId":t.key(),"provider":provider,"mode":mode}),
        })
    }
}

#[test]
fn goal_controls_route_only_to_their_own_conversation() {
    let mut store = ComposerStore::default();
    let target = ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Chat("test".into()) };
    for (intent, method, params) in [
        (ComposerIntent::GoalPause(true), "goal.set", json!({"conversationId":"test","status":"paused"})),
        (ComposerIntent::GoalPause(false), "goal.set", json!({"conversationId":"test","status":"active"})),
        (ComposerIntent::GoalEdit("Ship".into()), "goal.set", json!({"conversationId":"test","objective":"Ship"})),
        (ComposerIntent::GoalClear, "goal.clear", json!({"conversationId":"test"})),
    ] {
        let effects = store.dispatch(target.clone(), intent);
        assert!(matches!(&effects[0].action, Effect::Rpc { method: m, params: p } if *m == method && *p == params));
    }
}

#[test]
fn mode_pills_toggle_persist_and_serialize() {
    let mut draft = Draft::default();
    draft.toggle_mode(TurnMode::Goal);
    draft.toggle_mode(TurnMode::Plan);
    assert_eq!(draft.saved()["modes"], json!(["goal", "plan"]));
    draft.toggle_mode(TurnMode::Goal);
    assert_eq!(draft.saved()["modes"], json!(["plan"]));
    draft.clear();
    assert!(draft.saved().is_null());
}
