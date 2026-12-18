//! Chats, approvals and what bootstrap answers, as packages/contracts/src/index.ts writes them.
//! These are TypeScript interfaces, not zod schemas: nothing on the core's side checks them,
//! so every field the TypeScript marks optional is optional here, unknown fields are ignored,
//! and enums that grow with the product (providers, run states) keep a value they do not know
//! as `Unknown` instead of failing the whole answer.
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Codex,
    Claude,
    Grok,
    Meta,
    Antigravity,
    Opencode,
    /// Mistral Vibe (`vibe-acp`), contracts' "mistral".
    Mistral,
    Demo,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RunState {
    Idle,
    Running,
    /// Waiting for the person's answer to an approval or a question.
    Approval,
    Cancelling,
    Completed,
    Interrupted,
    Failed,
    #[serde(other)]
    Unknown,
}

impl RunState {
    /// A turn is under way: the sidebar's spinner.
    pub fn is_working(self) -> bool {
        matches!(self, RunState::Running | RunState::Approval | RunState::Cancelling)
    }
}

/// Whether the decoration of this run moves. Only the core decides when a run goes silent.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum RunActivity {
    #[default]
    Active,
    Silent,
    WaitingForInput,
}

impl RunActivity {
    pub fn rests(self) -> bool { self != Self::Active }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConversationGoalStatus {
    Active,
    Paused,
    Blocked,
    UsageLimited,
    BudgetLimited,
    Complete,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationGoal {
    pub objective: String,
    pub status: ConversationGoalStatus,
    pub created_at: u64,
    pub updated_at: u64,
    pub time_used_seconds: u64,
    pub tokens_used: Option<u64>,
    pub token_budget: Option<u64>,
    pub native: Option<bool>,
}

/// A chat, as the sidebar and the window need it. Times are JavaScript's: milliseconds since
/// the epoch, as numbers. Read with its «letta» pair as wire 4 says it (`with_read_pair`): a
/// record without one (written before wire 4, a catalog kept from then) reads as the one-time
/// migration does, never as read.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", remote = "Self")]
pub struct Conversation {
    pub id: String,
    #[serde(default, deserialize_with = "lenient")]
    pub goal: Option<ConversationGoal>,
    pub title: String,
    pub cwd: String,
    #[serde(default, rename = "projectCwd")]
    pub project_cwd: Option<String>,
    pub provider: Provider,
    #[serde(default)]
    pub provider_instance_id: Option<String>,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub fast: Option<bool>,
    pub state: RunState,
    /// The turn running, if any.
    #[serde(default)]
    pub run_id: Option<String>,
    /// Present on a running turn after its core has observed a period without run events.
    #[serde(default)]
    pub silent: bool,
    pub updated_at: f64,
    #[serde(default)]
    pub created_at: Option<f64>,
    /// A chat without a project (Recents): `cwd` is a folder the core made for it.
    #[serde(default)]
    pub projectless: bool,
    /// When the person last read it; a `turn_ended_at` or a Bot's `preview.at` past it is unread.
    #[serde(default)]
    pub read_at: Option<f64>,
    #[serde(default)]
    pub turn_ended_at: Option<f64>,
    /// When the chat's last turn began (`Conversation.turnStartedAt`): the open one while `run_id`
    /// is set, the last that ended otherwise. Derived by its core when the record is published, never
    /// stored; a wait for the person inside the turn does not move it. What the sidebar's In corso
    /// counts from. None for a chat without a turn and from a core before it. Read leniently.
    #[serde(default, deserialize_with = "lenient")]
    pub turn_started_at: Option<f64>,
    /// Wire 4, «letta» (packages/contracts/src/continuity.ts, `ReadState`): the chat's readable
    /// outcomes, counted by its core as each one is made durable, and the outcome the person was
    /// last shown. Unread is `outcome > seen` (`unseen`). 0 when absent.
    #[serde(default)]
    pub outcome: u64,
    #[serde(default)]
    pub seen: u64,
    /// The turn whose residual work (agents still running in its session) a Stop may name, while
    /// that work is provably that turn's alone: `StopTarget::Background`. None: no such Stop.
    #[serde(default)]
    pub background_turn_id: Option<String>,
    #[serde(default)]
    pub last_turn_id: Option<String>,
    /// Set on a Bot: a projectless agent with its own folder.
    #[serde(default)]
    pub bot: Option<BotProfile>,
    /// A Bot deleted softly: kept, and shown nowhere.
    #[serde(default)]
    pub bot_deleted_at: Option<f64>,
    /// A group chat between Bots.
    #[serde(default)]
    pub group: Option<BotGroup>,
    /// A Bot's last message, for its row.
    #[serde(default)]
    pub preview: Option<BotPreview>,
    /// Bot messages waiting for the running turn to end.
    #[serde(default)]
    pub inbox: Vec<BotInboxEntry>,
    /// On a Bot: the chats that wrote to it.
    #[serde(default)]
    pub contacts: Vec<String>,
    /// A realtime voice session: "starting", "active" or "stopping".
    #[serde(default)]
    pub voice: Option<String>,
    /// Voce & Chiamate 3.5: the voice chat linked to this one (its calls are written there).
    #[serde(default, deserialize_with = "lenient")]
    pub linked_voice_chat_id: Option<String>,
    /// On a linked voice chat: the chat it speaks for.
    #[serde(default, deserialize_with = "lenient")]
    pub voice_link_of: Option<String>,
    /// Where an imported chat came from (`ImportedFrom`), kept as it comes: `state` is
    /// "importing" while its history is still being written, and it takes no turn yet.
    #[serde(default)]
    pub imported: Option<Value>,
    /// The last turn failed or was interrupted and can continue.
    #[serde(default)]
    pub resume: Option<Resume>,
    #[serde(default)]
    pub can_steer: Option<bool>,
    #[serde(default)]
    pub can_interrupt_and_send: Option<bool>,
    #[serde(default)]
    pub running_provider: Option<Provider>,
    #[serde(default)]
    pub running_provider_instance_id: Option<String>,
    #[serde(default)]
    pub running_permission_mode: Option<String>,
    /// Per provider: "ask", "auto", "acceptEdits", "fullAccess".
    #[serde(default)]
    pub permissions: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub fork_operation_id: Option<String>,
    /// A fork, showing its source's rows through `cutoff` (docs/forks.md).
    #[serde(default)]
    pub base: Option<ForkBase>,
    /// A fork: the chat it was made from (which `base` may skip), and its family's first
    /// chat, the one that is no fork. The sidebar's projects show a family under it.
    #[serde(default)]
    pub fork_of: Option<String>,
    #[serde(default)]
    pub fork_root: Option<String>,
    /// A chat another chat's agent started (docs/orchestra.md): who started it, and where it
    /// stands. Read leniently: a field this crate does not know, or one written otherwise,
    /// never costs the chat.
    #[serde(default, deserialize_with = "lenient")]
    pub orchestra: Option<OrchestraLink>,
    /// The scores its agent wrote (docs/orchestra.md, "Lo spartito"): tasks, what each needs,
    /// how far each has got. Read leniently, as `orchestra`.
    #[serde(default, deserialize_with = "lenient_list")]
    pub scores: Vec<OrchestraScore>,
    /// Started by another chat's agent once, the person's own chat now: kept as it comes.
    #[serde(default)]
    pub orchestra_was: Option<Value>,
    /// On the first chat of a tree: chats the person allowed it past the setting
    /// (`orchestra.more`).
    #[serde(default, deserialize_with = "lenient")]
    pub orchestra_more: Option<f64>,
    /// On the first chat of a tree: a start was refused because the tree is full, and nothing
    /// was allowed since. Kept as it comes, for whether it is there.
    #[serde(default)]
    pub orchestra_full: Option<Value>,
    /// On the first chat of a tree: its own budget in dollars, in place of the setting's.
    #[serde(default, deserialize_with = "lenient")]
    pub orchestra_budget: Option<f64>,
    /// On the first chat of a tree: dollars the person allowed it past its budget.
    #[serde(default, deserialize_with = "lenient")]
    pub orchestra_budget_more: Option<f64>,
    /// On the first chat of a tree: its started chats have used their budget, and nothing was
    /// allowed since. Kept as it comes, for whether it is there.
    #[serde(default)]
    pub orchestra_over: Option<Value>,
    /// A fork of a chat whose tree had started chats: whether copies came along, or they
    /// stayed with the original.
    #[serde(default, deserialize_with = "lenient")]
    pub orchestra_forked: Option<OrchestraForked>,
    /// On the first chat of a tree: the chats of it that ask the person something now, the
    /// oldest first. The one place the shell learns that a started chat waits for the person
    /// (docs/orchestra.md, "Dove la persona vede gli avvisi"). Read one ask at a time.
    #[serde(default, deserialize_with = "lenient_each")]
    pub orchestra_asks: Vec<OrchestraAsk>,
    /// The person stopped this chat: answers of its started chats wait until resumed or delivered.
    #[serde(default)]
    pub orchestra_paused: bool,
    /// Unread answers from started chats currently held back from auto-delivery (derived live).
    #[serde(default, deserialize_with = "lenient")]
    pub orchestra_held: Option<OrchestraHeld>,
    /// Another model than asked answered a turn (`Conversation.modelSwap`), a fork's one outcome
    /// (`forkOutcome`) and the tree's derived work (`orchestraWork`), kept as they come: the
    /// window's island of notices reads them (apps/shell notch/derive.rs).
    #[serde(default)]
    pub model_swap: Option<Value>,
    #[serde(default)]
    pub fork_outcome: Option<Value>,
    #[serde(default)]
    pub orchestra_work: Option<Value>,
    /// The steps its agent keeps in the chat's run (`Conversation.plan`, turn-plan.ts `TurnPlan`),
    /// kept as they come: the Riepilogo's «Piano» reads them (apps/shell panel/activity).
    #[serde(default)]
    pub plan: Option<Value>,
    /// Its routines (docs/routine.md), kept as they come: the Riepilogo's «Routine» reads them.
    #[serde(default)]
    pub routines: Option<Value>,
    /// Durable multi-turn objectives (`set_goals` on `cadrega_turn`), leniently deserialized.
    #[serde(default, deserialize_with = "lenient")]
    pub work: Option<ConversationWork>,
    /// Non-blocking, still answerable after the turn that asked.
    #[serde(default, deserialize_with = "lenient_each")]
    pub deferred_questions: Vec<DeferredQuestion>,
    /// Immutable on a job chat. Older cores and malformed marks leave the chat readable.
    #[serde(skip)]
    pub job_origin: Option<crate::JobOrigin>,
    /// Catalog presentation only. The executing Computer keeps its own chat accessible.
    #[serde(skip)]
    pub job_in_orchestra: bool,
    /// Not the core's: set by `State` on a chat whose started chats are still at work while
    /// its own turn has ended. The sidebar shows it working.
    #[serde(skip)]
    pub chats_at_work: bool,
    /// Whether a started chat below this one supplies motion to its Orchestra mark.
    #[serde(skip)]
    pub chats_animating: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeferredQuestion {
    pub id: String,
    pub run_id: String,
    pub title: String,
    #[serde(default)]
    pub options: Vec<String>,
}

impl<'de> Deserialize<'de> for Conversation {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let mut value = Value::deserialize(deserializer)?;
        with_read_pair(&mut value);
        let origin = value.get("jobOrigin").and_then(crate::JobOrigin::from_record);
        let mut chat = Conversation::deserialize(value).map_err(serde::de::Error::custom)?;
        chat.job_origin = origin;
        Ok(chat)
    }
}

/// A chat record with its «letta» pair as packages/contracts/src/continuity.ts `readStateOf` reads
/// it: a pair it holds, its `seen` never past its `outcome`; none, the one-time migration of wire
/// 4 (no ending yet 0/0; an ending, or a Bot's words for a Bot, 1/0 when past `readAt` or with no
/// `readAt`, else 1/1). Dates read only when they are finite numbers.
pub fn with_read_pair(value: &mut Value) {
    let Some(o) = value.as_object_mut() else { return };
    let count = |v: Option<&Value>| v.and_then(Value::as_u64).filter(|n| *n < (1 << 53));
    let date = |v: Option<&Value>| v.and_then(Value::as_f64).filter(|n| n.is_finite());
    let (outcome, seen) = if let Some(outcome) = count(o.get("outcome")) {
        (outcome, count(o.get("seen")).unwrap_or(0).min(outcome))
    } else {
        let said = date(o.get("preview").and_then(|p| p.get("at")));
        let read = date(o.get("readAt"));
        let bot = o.get("bot").is_some_and(|b| !b.is_null() && *b != Value::Bool(false));
        let last = if bot { said.unwrap_or(0.) } else { date(o.get("turnEndedAt")).unwrap_or(0.).max(said.unwrap_or(0.)) };
        if last > 0. { (1, if read.is_none_or(|r| last > r) { 0 } else { 1 }) } else { (0, 0) }
    };
    o.insert("outcome".into(), outcome.into());
    o.insert("seen".into(), seen.into());
}

impl Conversation {
    /// The project shown in the sidebar. File and Git operations still use cwd.
    pub fn project_folder(&self) -> &str {
        self.project_cwd.as_deref().filter(|s| !s.is_empty()).unwrap_or(&self.cwd)
    }

    pub fn run_activity(&self) -> RunActivity {
        if self.run_id.is_some() && self.state == RunState::Approval {
            RunActivity::WaitingForInput
        } else if self.run_id.is_some() && self.silent {
            RunActivity::Silent
        } else {
            RunActivity::Active
        }
    }

    /// A chat an agent started that lives under its starter only, not a row of the sidebar
    /// (`orchestra.shown` makes it one): no list, count, walk or Panoramica has it.
    pub fn is_hidden_started(&self) -> bool {
        self.job_in_orchestra || self.orchestra.as_ref().is_some_and(|o| !o.shown)
    }

    /// A started chat that is not done: waiting for a place, in a turn, or waiting for chats
    /// of its own.
    pub fn is_started_at_work(&self) -> bool {
        self.orchestra.as_ref().is_some_and(OrchestraLink::at_work)
    }

    /// A held chat represents the work below it. When those children are listed, their
    /// own runs decide whether the tree beats. Queued work and older partial catalogues
    /// retain their existing mark.
    pub fn started_mark_moves(&self, has_working_child: bool) -> bool {
        self.is_started_at_work() && !self.run_activity().rests()
            && !(has_working_child && self.run_id.is_none() && self.orchestra.as_ref().is_some_and(|o| o.held.is_some()))
    }

    /// Wire 4: an outcome the person was not shown yet (`outcome > seen`), as the chat's core
    /// counts them; the same on every window of every Mac.
    pub fn unseen(&self) -> bool {
        self.outcome > self.seen
    }

    /// What a Stop of this chat's row may name: the run shown, else a turn's residual work
    /// published as provably that turn's. None: the Stop is not armed.
    pub fn stop_target(&self) -> Option<StopTarget> {
        if let Some(run_id) = self.run_id.as_ref().filter(|run| !run.is_empty()) {
            return Some(StopTarget::Run { run_id: run_id.clone() });
        }
        self.background_turn_id.as_ref().map(|turn_id| StopTarget::Background { turn_id: turn_id.clone() })
    }

    /// A turn ended, or a Bot spoke, since the person last read it.
    pub fn unread(&self) -> bool {
        let last = self.turn_ended_at.unwrap_or(0.).max(self.preview.as_ref().map_or(0., |p| p.at));
        last > 0. && self.read_at.is_none_or(|read| last > read)
    }
}

/// `OrchestraLink`: what ties a started chat to the chat whose agent started it. Only what
/// the window reads is typed; `pending`, `live` and `held` are kept as they come, for whether
/// they are there.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestraLink {
    /// The chat whose agent started this one.
    pub parent: String,
    /// The first chat of the tree, the one a person started.
    #[serde(default)]
    pub root: String,
    #[serde(default)]
    pub depth: f64,
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub role: Option<String>,
    /// A row of the sidebar too, not only under its starter.
    #[serde(default)]
    pub shown: bool,
    /// No place was free yet: it starts when one is.
    #[serde(default)]
    pub pending: Option<Value>,
    /// The turn it is in.
    #[serde(default)]
    pub live: Option<Value>,
    /// Its turn ended while chats it started still work.
    #[serde(default)]
    pub held: Option<Value>,
    /// How its last turn ended, kept until its starter has read it (and then marked read).
    #[serde(default, deserialize_with = "lenient")]
    pub report: Option<OrchestraReport>,
    /// The score that started it and its task there.
    #[serde(default, deserialize_with = "lenient")]
    pub score: Option<ScoreRef>,
    /// Its turn among the queued chats of its branch: 1 before the others, -1 after.
    #[serde(default, deserialize_with = "lenient")]
    pub priority: Option<f64>,
    /// Dollars its starter set for its branch.
    #[serde(default, deserialize_with = "lenient")]
    pub budget: Option<f64>,
    /// Its starter was told its branch is past its budget: when, and what it had spent then.
    #[serde(default, deserialize_with = "lenient")]
    pub over_budget: Option<OverBudget>,
    /// The copy a fork of its starter brought along of that chat (its id).
    #[serde(default, deserialize_with = "lenient")]
    pub copy_of: Option<String>,
    /// The notes it sent its starter while at work; `read` once its starter's agent has them.
    #[serde(default, deserialize_with = "lenient_each")]
    pub notes: Vec<LinkNote>,
    /// Its starter was told it shows no step: when, and for the turn that began then.
    #[serde(default, deserialize_with = "lenient")]
    pub stalled: Option<LinkStalled>,
}

/// `OrchestraLink.stalled`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkStalled {
    #[serde(default)]
    pub at: f64,
    #[serde(default)]
    pub turn_id: String,
}

/// A note of `OrchestraLink.notes`, as far as the shell reads it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct LinkNote {
    #[serde(default)]
    pub at: f64,
    #[serde(default)]
    pub urgent: bool,
    #[serde(default)]
    pub read: bool,
}

impl OrchestraLink {
    /// Notes its starter's agent has not read yet.
    pub fn unread_notes(&self) -> usize {
        self.notes.iter().filter(|n| !n.read).count()
    }
}

/// `OrchestraForked`: what a fork did with the chats its source had started by the cut.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct OrchestraForked {
    /// "copy" or "leave".
    pub mode: ForkChats,
    #[serde(default, deserialize_with = "lenient_each")]
    pub chats: Vec<ForkedChat>,
    #[serde(default)]
    pub told: bool,
}

/// A chat of `OrchestraForked.chats`: the original's id, key and title, its copy when one came
/// along, and the state it had at the cut.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct ForkedChat {
    pub id: String,
    #[serde(default)]
    pub key: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub copy: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    /// Its copy could not be made, and why.
    #[serde(default)]
    pub error: Option<String>,
}

/// `OrchestraLink.overBudget`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct OverBudget {
    pub at: f64,
    #[serde(default)]
    pub spent: f64,
}

/// `OrchestraReport`: how a started chat's turn ended.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestraReport {
    /// "completed", "failed" or "interrupted".
    pub status: String,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub at: Option<f64>,
    /// The turn it tells (`OrchestraReport.turnId`): one notice for each.
    #[serde(default)]
    pub turn_id: Option<String>,
    /// Why a failed turn failed: its class and, for a limit, when it resets.
    #[serde(default, deserialize_with = "lenient")]
    pub failure: Option<TurnFailure>,
    /// Stopped while it still waited for a place: it never worked.
    #[serde(default)]
    pub unstarted: bool,
    /// The starter's agent has it: from a wait, a read, or the message that woke it.
    #[serde(default)]
    pub read: bool,
}

impl OrchestraReport {
    /// A copy a fork brought along (reason "fork"): it was at work at the cut and stopped at
    /// its last ended turn («interrotta dal fork»), or it had ended none («mai partita»).
    pub fn fork_words(&self) -> Option<&'static str> {
        (self.reason.as_deref() == Some("fork")).then_some(if self.unstarted { "mai partita" } else { "interrotta dal fork" })
    }
}

/// `OrchestraAsk`: a chat of a tree that asks the person something, kept on the tree's first
/// chat (`Conversation::orchestra_asks`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestraAsk {
    /// The chat that asks.
    pub chat: String,
    #[serde(default)]
    pub at: f64,
    /// "question" or "permission".
    #[serde(default)]
    pub kind: String,
    /// The approval that carries it (`Approval.id`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approval: Option<String>,
    /// Its first question in a line; for a permission, what it asks leave for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<String>,
    /// Its starter's agent was asked first and may still answer (`answers: "starter"`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub offered: bool,
}

impl OrchestraAsk {
    pub fn is_permission(&self) -> bool {
        self.kind == "permission"
    }
}

/// `OrchestraHeld`: unread answers from started chats currently held back from automatic delivery.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestraHeld {
    #[serde(default)]
    pub count: u32,
    #[serde(default)]
    pub since: f64,
    #[serde(default)]
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_at: Option<f64>,
}

/// `OrchestraSpent`: what chats have used, from the app's usage records. `cost` in dollars,
/// for the tokens of models whose price is known; `unpriced` the tokens of the others.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct OrchestraSpent {
    #[serde(default)]
    pub tokens: f64,
    #[serde(default)]
    pub cost: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unpriced: Option<f64>,
}

/// `OrchestraTreeState`, as `orchestra.chats` answers it (`tree`): where a tree stands against
/// the person's limits. Only what the shell shows is typed.
#[derive(Debug, Clone, PartialEq, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestraTreeState {
    #[serde(default, deserialize_with = "lenient")]
    pub chats: Option<TreeChats>,
    #[serde(default)]
    pub full: Option<Value>,
    #[serde(default, deserialize_with = "lenient")]
    pub spent: Option<OrchestraSpent>,
    #[serde(default, deserialize_with = "lenient")]
    pub budget: Option<TreeBudget>,
    #[serde(default, deserialize_with = "lenient_each")]
    pub asks: Vec<OrchestraAsk>,
    /// The work as a whole: when it began, its chats, how many have not settled, when the last
    /// one did (absent while any is at work).
    #[serde(default, deserialize_with = "lenient")]
    pub work: Option<TreeWork>,
}

/// `OrchestraTreeState.work`.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeWork {
    pub started_at: f64,
    #[serde(default)]
    pub chats: f64,
    #[serde(default)]
    pub at_work: f64,
    #[serde(default)]
    pub ended_at: Option<f64>,
}

/// Optional link from a durable milestone (`Conversation.work`) to an Orchestra chat or score.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum WorkLink {
    #[serde(rename_all = "camelCase")]
    Chat {
        key: String,
        #[serde(default)]
        conversation_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Score {
        score: String,
        #[serde(default)]
        task: Option<String>,
    },
}

/// One milestone inside `Conversation.work`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkMilestone {
    pub id: String,
    pub title: String,
    pub status: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default, deserialize_with = "lenient")]
    pub link: Option<WorkLink>,
}

/// Durable multi-turn objectives for a chat (`Conversation.work`, `set_goals`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationWork {
    pub goal: String,
    #[serde(default)]
    pub milestones: Vec<WorkMilestone>,
    #[serde(default)]
    pub decisions: Vec<String>,
    #[serde(default)]
    pub rev: u64,
    #[serde(default)]
    pub updated_at: f64,
}

/// `OrchestraTreeState.chats`.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct TreeChats {
    pub used: f64,
    pub limit: f64,
    #[serde(default)]
    pub more: f64,
}

/// `OrchestraTreeState.budget`: the dollars the tree's started chats may use, what the person
/// allowed past the budget among them, and whether they have been used.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TreeBudget {
    /// What may be used in all, what the person allowed included (as `chats.limit`).
    pub limit: f64,
    #[serde(default)]
    pub more: f64,
    /// The tree has a budget of its own, not the setting's.
    #[serde(default)]
    pub own: bool,
    #[serde(default)]
    pub reached: Option<Value>,
}

impl TreeBudget {
    /// The budget's own size, without what the person allowed past it.
    pub fn size(&self) -> f64 {
        (self.limit - self.more).max(0.)
    }
}

/// `OrchestraSettings` (`orchestra.settings.get`): what the shell reads of them; the rest is
/// kept as it comes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestraSettings {
    /// Dollars the chats started in one tree may use before the person is asked; 0 none.
    #[serde(default)]
    pub budget: f64,
    /// What a fork does with the chats the forked chat started.
    #[serde(default)]
    pub fork_chats: ForkChats,
    /// When finished started-chat answers are delivered to a root chat (`"auto"` or `"person"`).
    #[serde(default)]
    pub deliver: OrchestraDeliver,
    #[serde(flatten)]
    pub rest: serde_json::Map<String, Value>,
}

impl Default for OrchestraSettings {
    fn default() -> Self {
        OrchestraSettings { budget: 0., fork_chats: ForkChats::Copy, deliver: OrchestraDeliver::Auto, rest: serde_json::Map::new() }
    }
}

/// `deliver`: whether finished started-chat answers wake the root chat automatically (`auto`) or wait for the person (`person`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OrchestraDeliver {
    #[default]
    Auto,
    Person,
}

/// `forkChats`, and `fork.create`'s `orchestra`: copies of the started chats come along under
/// the fork, or they stay with the original.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ForkChats {
    #[default]
    Copy,
    Leave,
}

/// A started chat's score and task.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct ScoreRef {
    pub id: String,
    pub task: String,
}

/// `OrchestraScore`: work an agent declared whole, as tasks and what each needs first.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrchestraScore {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub tasks: Vec<ScoreTask>,
    #[serde(default)]
    pub ended_at: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct ScoreTask {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub needs: Vec<String>,
    /// "blocked", "started" or "skipped".
    #[serde(default)]
    pub state: String,
    /// The chat that carries it out, once started.
    #[serde(default)]
    pub chat: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    /// Skipped only because this task it needs did not complete: it starts if that one does.
    #[serde(default, rename = "skippedFor")]
    pub skipped_for: Option<String>,
}

impl OrchestraLink {
    pub fn at_work(&self) -> bool {
        [&self.pending, &self.live, &self.held].iter().any(|v| v.as_ref().is_some_and(|v| !v.is_null()))
    }
}

/// A list read as empty when it does not read as a list of `T`, rather than fail its record.
fn lenient_list<'de, D: Deserializer<'de>, T: DeserializeOwned>(deserializer: D) -> Result<Vec<T>, D::Error> {
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value.and_then(|v| Vec::<T>::deserialize(v).ok()).unwrap_or_default())
}

/// A list read one element at a time: one that does not read as `T` is left out (an ask the
/// core writes otherwise one day costs that ask, not the chat).
pub(crate) fn lenient_each<'de, D: Deserializer<'de>, T: DeserializeOwned>(deserializer: D) -> Result<Vec<T>, D::Error> {
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(match value {
        Some(Value::Array(list)) => list.into_iter().filter_map(|v| T::deserialize(v).ok()).collect(),
        _ => Vec::new(),
    })
}

/// An optional field read as None when it does not read as `T`, rather than fail its record.
pub(crate) fn lenient<'de, D: Deserializer<'de>, T: DeserializeOwned>(deserializer: D) -> Result<Option<T>, D::Error> {
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value.and_then(|v| T::deserialize(v).ok()))
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotProfile {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub shape: String,
    #[serde(default)]
    pub color: String,
    /// An attachment id of a 256 × 256 picture, or "".
    #[serde(default)]
    pub photo: String,
    /// "final", "messages" or "full".
    #[serde(default)]
    pub display: String,
    #[serde(default)]
    pub reads_chats: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotGroup {
    pub members: Vec<String>,
    pub created_by: String,
    pub budget: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotPreview {
    pub text: String,
    pub at: f64,
    #[serde(default)]
    pub author: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotInboxEntry {
    pub id: String,
    pub from: String,
    pub text: String,
    #[serde(default)]
    pub hop: f64,
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub reply_to: Option<Value>,
    pub at: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resume {
    pub turn_id: String,
    pub provider: Provider,
    #[serde(default)]
    pub failure: Option<TurnFailure>,
}

/// Why a provider turn failed, as the provider said (docs/limits.md).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnFailure {
    /// "usage_limit", "rate_limit", "context_limit", "auth", "transport" or "provider".
    pub class: String,
    #[serde(default)]
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub windows: Vec<String>,
    #[serde(default)]
    pub evidence: String,
    #[serde(default)]
    pub retryable: bool,
    /// With "auth": what the account needs from the person ("signin", "key", "billing"), as
    /// the core's classifier read it; None when it was not said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub need: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForkBase {
    pub conversation_id: String,
    pub cutoff: f64,
}

/// A request waiting for the person: a permission, or questions. Only what a list of them
/// shows is typed; the rest is the core's JSON, for the surface that answers it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    /// Local presentation only. The footer projects the first deferred question into
    /// a question card. No approval sent by a provider can set this flag.
    #[serde(skip)]
    pub deferred_count: usize,
    pub id: String,
    pub conversation_id: String,
    pub run_id: String,
    pub title: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub provider: Option<Provider>,
    #[serde(default)]
    pub resource: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub recovery: Option<String>,
    #[serde(default)]
    pub questions: Option<Value>,
    #[serde(default)]
    pub options: Option<Value>,
    #[serde(default)]
    pub native: Option<Value>,
    /// When its core opened it: since when the chat waits for the person. None from a core before
    /// it and on a question checkpointed before it. Read leniently.
    #[serde(default, deserialize_with = "lenient")]
    pub created_at: Option<f64>,
}

/// What a Bot is doing, for its avatar.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotPulse {
    /// "idle", "reasoning", "writing", "tool", "agents" or "approval".
    pub doing: String,
    #[serde(default)]
    pub tool: Option<String>,
    #[serde(default)]
    pub event: Option<PulseMoment>,
    pub at: f64,
}

/// A moment to react to once: a turn began, a message left or arrived, the turn ended.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct PulseMoment {
    #[serde(rename = "type")]
    pub kind: String,
    pub at: f64,
    #[serde(default)]
    pub status: Option<String>,
}

/// A list read one record at a time: one that does not read as `T` is left out, and said
/// once for the list, rather than fail the answer it is in. One chat written as this crate
/// does not expect would otherwise take every chat away (the sidebar stayed empty).
fn readable<'de, D: Deserializer<'de>, T: DeserializeOwned>(deserializer: D) -> Result<Vec<T>, D::Error> {
    let records = Vec::<Value>::deserialize(deserializer)?;
    let total = records.len();
    let mut first = None;
    let list: Vec<T> = records
        .into_iter()
        .filter_map(|record| {
            let id = record.get("id").and_then(Value::as_str).unwrap_or("?").to_owned();
            T::deserialize(record).map_err(|error| first.get_or_insert((id, error)).1.to_string()).ok()
        })
        .collect();
    if let Some((id, error)) = first {
        eprintln!("core-client: {} of {total} records left out of the list, unreadable; the first, {id}: {error}", total - list.len());
    }
    Ok(list)
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    #[serde(default)]
    pub projects: Option<crate::Projects>,
    /// Newest first (`updated_at`).
    #[serde(deserialize_with = "readable")]
    pub conversations: Vec<Conversation>,
    pub approvals: Vec<Approval>,
    pub default_cwd: String,
    pub providers: Vec<ProviderInfo>,
    /// None: no cap on simultaneous turns.
    #[serde(default)]
    pub max_runs: Option<u32>,
    /// Messages queued behind running turns (QueuedMessage).
    #[serde(default, deserialize_with = "readable")]
    pub outbox: Vec<QueuedMessage>,
    /// The Bots at work, by conversation.
    #[serde(default)]
    pub pulses: HashMap<String, BotPulse>,
    /// Limits and tokens per provider account (UsageSnapshot).
    #[serde(default)]
    pub usage: Option<Value>,
    /// Each chat's pull requests (PullRequestMap).
    #[serde(default)]
    pub pull_requests: Option<BTreeMap<String, Vec<Value>>>,
    /// The kind of Mac this core runs on, when it could tell (`MACHINE_KINDS`: laptop, desktop,
    /// server): this Mac's drawing beside its name. A word this crate does not know reads as none.
    #[serde(default, deserialize_with = "machine")]
    pub machine: Option<String>,
}

/// `machine`: one of the kinds, else none (a newer core's kind never costs the bootstrap).
fn machine<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<String>, D::Error> {
    let said: Option<Value> = Option::deserialize(deserializer)?;
    Ok(said.and_then(|v| v.as_str().map(str::to_owned)).filter(|k| matches!(k.as_str(), "laptop" | "desktop" | "server")))
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct ProviderInfo {
    pub id: Provider,
    pub label: String,
    pub available: bool,
}

/// What `conversation.read` answers: on wire 4 the pair as it now stands, once written
/// (`outcome`, `seen`); before it, the marker (`read_at`).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadMarker {
    #[serde(default)]
    pub read_at: Option<f64>,
    #[serde(default)]
    pub outcome: u64,
    #[serde(default)]
    pub seen: u64,
}

/// Wire 4, «letta»: a chat's pair, `outcome` its readable outcomes and `seen` the one the person was
/// last shown (packages/contracts/src/continuity.ts `ReadState`); a timeline page's `state`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ReadPair {
    pub outcome: u64,
    pub seen: u64,
}

/// Wire 4: what a Stop names (`run.cancel`'s `target`, packages/contracts/src/continuity.ts).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StopTarget {
    /// The run shown.
    Run {
        #[serde(rename = "runId")]
        run_id: String,
    },
    /// One Outbox row's admission, at the revision of its «sending» transition.
    Admission {
        #[serde(rename = "queueId")]
        queue_id: String,
        #[serde(rename = "sendingRevision")]
        sending_revision: u64,
    },
    /// The work a turn left running in its session.
    Background {
        #[serde(rename = "turnId")]
        turn_id: String,
    },
}

/// Wire 4: how a Stop went: «arresto richiesto», «già in arresto», «quel lavoro non è più in
/// corso», «l'arresto mirato non è disponibile».
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StopOutcome {
    Requested,
    Already,
    Gone,
    Unavailable,
    #[serde(other)]
    Unknown,
}

/// What `run.cancel` answers on wire 4.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub struct StopAnswer {
    pub cancelled: bool,
    pub stop: StopOutcome,
}

/// Wire 4: the one op a window may change of another Computer's arrangement, its row's menu: a
/// pin or an archive, as an absolute value (`Client::sidebar_flag`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type")]
pub enum FlagOp {
    #[serde(rename = "chat.pin")]
    Pin { id: String, pinned: bool },
    #[serde(rename = "chat.archive")]
    Archive { id: String, archived: bool },
}

/// Wire 4: a row of the Outbox (`QueuedMessage`), the fields a window reads of it.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedMessage {
    #[serde(default)]
    pub modes: Vec<crate::composer::TurnMode>,
    #[serde(default)]
    pub attachments: Vec<crate::composer::Attachment>,
    #[serde(default)]
    pub chats: Vec<crate::composer::ChatReference>,
    /// Artefatti v3: the artifacts it carries, read leniently (`read_artifacts`).
    #[serde(default, deserialize_with = "crate::artifacts::read_artifacts")]
    pub artifacts: Vec<crate::ArtifactRef>,
    #[serde(default)]
    pub selection: Option<LaunchSelection>,
    #[serde(default)]
    pub reply_to: Option<String>,
    pub id: String,
    pub conversation_id: String,
    #[serde(default)]
    pub text: String,
    /// "queued", "sending", "uncertain", "sent", "removed".
    pub state: String,
    pub revision: u64,
    /// The revision of its last transition to «sending»: what a Stop of that admission names.
    #[serde(default)]
    pub sending_revision: Option<u64>,
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

/// Wire 4: the model a recoverable creation was launched with (`NewConversation::selection`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchSelection {
    pub provider: Provider,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_instance_id: Option<String>,
    pub model: String,
    pub effort: String,
    pub fast: bool,
}

/// A managed checkout from a local branch, or HEAD by default.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
}

/// `conversation.create`'s parameters.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewConversation {
    pub provider: Provider,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider_instance_id: Option<String>,
    /// The project folder: absolute, and existing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub projectless: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree: Option<WorktreeRequest>,
    /// Words the projectless folder or worktree branch is named after.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name_hint: Option<String>,
    /// "New chat" when none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub permissions: Option<BTreeMap<String, String>>,
    /// Wire 4: the attempt's id, for a creation a second Invio can recover.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub launch_id: Option<String>,
    /// Wire 4: the model shown, applied by the first create of `launch_id` alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selection: Option<LaunchSelection>,
}

impl NewConversation {
    /// A chat in a project folder.
    pub fn in_folder(provider: Provider, cwd: impl Into<String>) -> NewConversation {
        NewConversation { cwd: Some(cwd.into()), projectless: false, ..NewConversation::projectless(provider) }
    }

    /// A chat in Recents: the core makes its folder under the chats' root.
    pub fn projectless(provider: Provider) -> NewConversation {
        NewConversation {
            provider,
            provider_instance_id: None,
            cwd: None,
            projectless: true,
            worktree: None,
            name_hint: None,
            title: None,
            permissions: None,
            launch_id: None,
            selection: None,
        }
    }
}

/// `models.list`: every provider account's models, and what went wrong asking for them.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCatalog {
    pub models: Vec<ModelDescriptor>,
    /// By provider.
    #[serde(default)]
    pub errors: BTreeMap<String, String>,
    #[serde(default, deserialize_with = "readable")]
    pub accounts: Vec<crate::composer::ProviderAccount>,
    #[serde(default)]
    pub account_errors: BTreeMap<String, String>,
    #[serde(default)]
    pub permission_modes: Option<BTreeMap<String, Vec<crate::composer::PermissionMode>>>,
    #[serde(default)]
    pub voice: Option<bool>,
    /// By Codex account: whether its login has ChatGPT's voice (dictation, the realtime voice).
    /// Absent from a core that says it for the default account only (`voice`).
    #[serde(default, deserialize_with = "lenient_map")]
    pub voice_accounts: BTreeMap<String, bool>,
}

/// A map read one value at a time: an entry that is not what it should be is left out, and a
/// field that is no map is an empty one. Never costs the record it is in.
fn lenient_map<'de, D: Deserializer<'de>, T: serde::de::DeserializeOwned>(deserializer: D) -> Result<BTreeMap<String, T>, D::Error> {
    let value = Value::deserialize(deserializer)?;
    Ok(value.as_object().map(|o| o.iter().filter_map(|(k, v)| Some((k.clone(), serde_json::from_value(v.clone()).ok()?))).collect()).unwrap_or_default())
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDescriptor {
    pub provider: Provider,
    #[serde(default)]
    pub provider_instance_id: Option<String>,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: String,
    #[serde(default)]
    pub fast: bool,
    pub label: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub efforts: Vec<String>,
    #[serde(default)]
    pub fast_tier: Option<String>,
    #[serde(default)]
    pub is_default: bool,
    /// Listed under "other models".
    #[serde(default)]
    pub secondary: bool,
    #[serde(default)]
    pub account_name: Option<String>,
    #[serde(default)]
    pub resolved_model: Option<String>,
    #[serde(default)]
    pub aliases: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_conversation_reads_with_only_its_required_fields() {
        let c: Conversation = serde_json::from_value(json!({
            "id": "c1", "title": "New chat", "cwd": "/tmp", "provider": "claude", "model": "",
            "state": "idle", "runId": null, "updatedAt": 1730000000000u64, "createdAt": 1730000000000u64,
            "somethingNew": { "nested": true }
        }))
        .unwrap();
        assert_eq!(c.provider, Provider::Claude);
        assert_eq!(c.state, RunState::Idle);
        assert_eq!(c.updated_at, 1730000000000.);
        assert!(!c.unread());
    }

    #[test]
    fn a_chat_that_does_not_read_leaves_the_others_in_the_bootstrap() {
        let chat = |id: &str| json!({ "id": id, "title": "t", "cwd": "/", "provider": "claude", "state": "idle", "runId": null, "updatedAt": 1 });
        let mut broken = chat("broken");
        broken["updatedAt"] = json!("yesterday");
        let bootstrap: Bootstrap = serde_json::from_value(json!({
            "conversations": [chat("a"), broken, { "title": "no id" }, chat("b")],
            "approvals": [], "defaultCwd": "/", "providers": []
        }))
        .unwrap();
        assert_eq!(bootstrap.conversations.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        // What is not a list of chats at all still fails: the answer is not a bootstrap.
        assert!(serde_json::from_value::<Bootstrap>(json!({ "conversations": {}, "approvals": [], "defaultCwd": "/", "providers": [] })).is_err());
    }

    #[test]
    fn values_this_crate_does_not_know_do_not_fail_a_chat() {
        let c: Conversation = serde_json::from_value(json!({
            "id": "c1", "title": "t", "cwd": "/", "provider": "newcomer", "state": "dreaming",
            "runId": "r", "updatedAt": 2, "turnEndedAt": 5, "readAt": 3
        }))
        .unwrap();
        assert_eq!((c.provider, c.state), (Provider::Unknown, RunState::Unknown));
        assert!(c.unread());
        assert_eq!(c.turn_started_at, None);
    }

    #[test]
    fn a_record_without_its_pair_reads_as_wire_4s_migration() {
        let read = |extra: Value| {
            let mut v = json!({ "id": "c", "title": "t", "cwd": "/", "provider": "codex", "state": "completed", "updatedAt": 1 });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            let c: Conversation = serde_json::from_value(v).unwrap();
            (c.outcome, c.seen)
        };
        assert_eq!(read(json!({})), (0, 0));
        assert_eq!(read(json!({ "turnEndedAt": 50, "readAt": 10 })), (1, 0));
        assert_eq!(read(json!({ "turnEndedAt": 50 })), (1, 0));
        assert_eq!(read(json!({ "turnEndedAt": 50, "readAt": 90 })), (1, 1));
        // A Bot: its words alone, as its tile read them.
        assert_eq!(read(json!({ "bot": { "name": "B" }, "turnEndedAt": 50, "readAt": 10 })), (0, 0));
        assert_eq!(read(json!({ "bot": { "name": "B" }, "preview": { "text": "", "at": 50 }, "readAt": 10 })), (1, 0));
        // A pair it holds wins over the dates; seen never past outcome; a broken seen is none.
        assert_eq!(read(json!({ "turnEndedAt": 50, "readAt": 90, "outcome": 2, "seen": 1 })), (2, 1));
        assert_eq!(read(json!({ "outcome": 2, "seen": 7 })), (2, 2));
        assert_eq!(read(json!({ "outcome": 2, "seen": "x" })), (2, 0));
    }

    #[test]
    fn a_turns_start_and_an_approvals_opening_are_read_and_a_broken_one_costs_nothing() {
        let base = json!({ "id": "c1", "title": "t", "cwd": "/", "provider": "codex", "state": "running", "runId": "r", "updatedAt": 2 });
        let with = |key: &str, value: Value| {
            let mut v = base.clone();
            v[key] = value;
            serde_json::from_value::<Conversation>(v).unwrap()
        };
        assert_eq!(with("turnStartedAt", json!(1_000)).turn_started_at, Some(1_000.));
        assert_eq!(with("turnStartedAt", json!("soon")).turn_started_at, None);
        let approval = json!({ "id": "a", "conversationId": "c1", "runId": "r", "title": "Bash" });
        assert_eq!(serde_json::from_value::<Approval>(approval.clone()).unwrap().created_at, None);
        let mut opened = approval.clone();
        opened["createdAt"] = json!(1_500);
        assert_eq!(serde_json::from_value::<Approval>(opened).unwrap().created_at, Some(1_500.));
        let mut broken = approval;
        broken["createdAt"] = json!(null);
        assert_eq!(serde_json::from_value::<Approval>(broken).unwrap().created_at, None);
    }

    #[test]
    fn a_started_chat_reads_its_link_and_a_broken_link_costs_nothing() {
        let base = json!({ "id": "c1", "title": "t", "cwd": "/", "provider": "codex", "state": "idle", "runId": null, "updatedAt": 1 });
        let plain: Conversation = serde_json::from_value(base.clone()).unwrap();
        assert!(plain.orchestra.is_none() && !plain.is_hidden_started() && !plain.is_started_at_work());
        let mut started = base.clone();
        started["orchestra"] = json!({ "parent": "p", "root": "p", "depth": 1, "key": "review", "role": "review", "context": "prompt", "live": { "runId": "r", "turnId": "t", "startedAt": 1, "by": "starter" }, "somethingNew": 1 });
        let c: Conversation = serde_json::from_value(started).unwrap();
        let link = c.orchestra.as_ref().unwrap();
        assert_eq!((link.parent.as_str(), link.role.as_deref(), link.shown), ("p", Some("review"), false));
        assert!(c.is_hidden_started() && c.is_started_at_work());
        let mut shown = base.clone();
        shown["orchestra"] = json!({ "parent": "p", "shown": true, "report": { "status": "completed" } });
        let c: Conversation = serde_json::from_value(shown).unwrap();
        assert!(!c.is_hidden_started() && !c.is_started_at_work());
        let mut broken = base.clone();
        broken["orchestra"] = json!({ "parent": 5 });
        let c: Conversation = serde_json::from_value(broken).unwrap();
        assert!(c.orchestra.is_none());
        let mut scored = base.clone();
        scored["orchestra"] = json!({ "parent": "p", "report": { "status": "failed", "reason": "person", "turnId": "t" }, "score": { "id": "s", "task": "a" } });
        scored["scores"] = json!([{ "id": "s", "title": "Piano", "tasks": [{ "id": "a", "title": "A", "prompt": "x", "needs": [], "state": "started", "chat": "c1" }, { "id": "b", "title": "B", "needs": ["a"], "state": "blocked" }], "onFailure": "continue" }]);
        scored["orchestraWas"] = json!({ "parent": "p", "key": "k", "at": 1 });
        let c: Conversation = serde_json::from_value(scored).unwrap();
        let link = c.orchestra.as_ref().unwrap();
        assert_eq!((link.report.as_ref().map(|r| r.status.as_str()), link.score.as_ref().map(|s| s.task.as_str())), (Some("failed"), Some("a")));
        assert_eq!((c.scores.len(), c.scores[0].tasks[1].needs.as_slice()), (1, &["a".to_string()][..]));
        assert!(c.orchestra_was.is_some());
        let mut odd = base;
        odd["scores"] = json!({ "not": "a list" });
        assert!(serde_json::from_value::<Conversation>(odd).unwrap().scores.is_empty());
    }

    #[test]
    fn a_started_chat_stopped_at_its_time_limit_with_notes_reads_as_any_other() {
        // 14 November 2026: the link gained notes, a time limit, a stall, and the reason "time".
        let mut c = json!({ "id": "c1", "title": "t", "cwd": "/", "provider": "claude", "state": "idle", "runId": null, "updatedAt": 1 });
        c["orchestra"] = json!({
            "parent": "p", "root": "p", "depth": 1, "key": "a", "context": "prompt", "minutes": 30,
            "notes": [{ "id": "n1", "at": 1, "text": "un blocco", "urgent": true }, { "id": "n2", "at": 2, "text": "fatto metà", "read": true }],
            "stalled": { "at": 3, "turnId": "t" },
            "report": { "turnId": "t", "runId": "r", "status": "interrupted", "reason": "time", "startedAt": 1, "at": 4 }
        });
        let c: Conversation = serde_json::from_value(c).unwrap();
        let report = c.orchestra.as_ref().and_then(|link| link.report.as_ref()).unwrap();
        assert_eq!((report.status.as_str(), report.reason.as_deref()), ("interrupted", Some("time")));
        assert_eq!(c.orchestra.as_ref().map(OrchestraLink::unread_notes), Some(1));
        assert!(!c.is_started_at_work());
    }

    #[test]
    fn new_conversations_say_only_what_they_set() {
        let new = NewConversation { title: Some("Plan".into()), ..NewConversation::in_folder(Provider::Demo, "/work") };
        assert_eq!(serde_json::to_value(&new).unwrap(), json!({ "provider": "demo", "cwd": "/work", "title": "Plan" }));
        assert_eq!(serde_json::to_value(NewConversation::projectless(Provider::Codex)).unwrap(), json!({ "provider": "codex", "projectless": true }));
    }

    #[test]
    fn worktree_request_selects_head_or_a_local_branch() {
        let mut new = NewConversation::in_folder(Provider::Demo, "/work");
        new.worktree = Some(WorktreeRequest::default());
        assert_eq!(serde_json::to_value(&new).unwrap()["worktree"], json!({}));
        new.worktree = Some(WorktreeRequest { base_branch: Some("main".into()) });
        assert_eq!(serde_json::to_value(&new).unwrap()["worktree"], json!({"baseBranch": "main"}));
    }

    #[test]
    fn opencode_is_a_provider_of_its_own_and_unknown_ones_stay_unknown() {
        assert_eq!(serde_json::from_value::<Provider>(json!("opencode")).unwrap(), Provider::Opencode);
        assert_eq!(serde_json::to_value(Provider::Opencode).unwrap(), json!("opencode"));
        assert_eq!(serde_json::from_value::<Provider>(json!("tomorrow")).unwrap(), Provider::Unknown);
    }

    #[test]
    fn mistral_is_a_provider_of_its_own_and_vibe_is_no_provider() {
        assert_eq!(serde_json::from_value::<Provider>(json!("mistral")).unwrap(), Provider::Mistral);
        assert_eq!(serde_json::to_value(Provider::Mistral).unwrap(), json!("mistral"));
        assert_eq!(serde_json::from_value::<Provider>(json!("vibe")).unwrap(), Provider::Unknown);
    }

    #[test]
    fn work_held_and_interrupt_and_send_read_leniently() {
        let mut doc = json!({
            "id": "c1", "title": "Dir", "cwd": "/", "provider": "antigravity",
            "state": "idle", "runId": null, "updatedAt": 1,
            "canInterruptAndSend": true,
            "orchestraHeld": { "count": 2, "reason": "quota", "retryAt": 1700000000000_i64 },
            "work": {
                "rev": 2,
                "updatedAt": 1700000000000_i64,
                "goal": "Ship durable objectives",
                "milestones": [
                    { "id": "m1", "title": "Core", "status": "completed", "link": { "kind": "chat", "key": "worker", "conversationId": "c2" } },
                    { "id": "m2", "title": "Score", "status": "in_progress", "note": "Active", "link": { "kind": "score", "score": "s1", "task": "t1" } }
                ],
                "decisions": ["Keep Wire 4 additive"]
            }
        });
        let c: Conversation = serde_json::from_value(doc.clone()).unwrap();
        assert_eq!(c.can_interrupt_and_send, Some(true));
        let held = c.orchestra_held.as_ref().unwrap();
        assert_eq!((held.count, held.reason.as_str(), held.retry_at), (2, "quota", Some(1700000000000.0)));
        let work = c.work.as_ref().unwrap();
        assert_eq!((work.rev, work.goal.as_str(), work.milestones.len()), (2, "Ship durable objectives", 2));
        assert_eq!(work.decisions.as_slice(), &["Keep Wire 4 additive".to_string()][..]);

        // Malformed work payload must drop cleanly without failing Conversation deserialization.
        doc["work"] = json!({ "rev": "bad" });
        let fallback: Conversation = serde_json::from_value(doc).unwrap();
        assert!(fallback.work.is_none());
    }
}

#[cfg(test)]
mod machine_tests {
    use super::*;

    #[test]
    fn a_bootstrap_says_its_macs_kind_or_none() {
        let boot = |machine: Value| {
            let mut doc = serde_json::json!({ "conversations": [], "approvals": [], "defaultCwd": "/", "providers": [], "maxRuns": null });
            if !machine.is_null() {
                doc["machine"] = machine;
            }
            serde_json::from_value::<Bootstrap>(doc).unwrap().machine
        };
        assert_eq!(boot(Value::from("desktop")).as_deref(), Some("desktop"));
        assert_eq!(boot(Value::Null), None);
        // A kind this crate does not know never costs the bootstrap.
        assert_eq!(boot(Value::from("toaster")), None);
    }
}
