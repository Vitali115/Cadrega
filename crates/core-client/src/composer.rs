//! Composer commands shared by a local core and a Computer's Wire 4 door.
use crate::{Call, Client, Conversation, LaunchSelection, Page, Provider, QueuedMessage};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub type ModelSelection = LaunchSelection;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TurnMode {
    Plan,
    Goal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SlashCommandKind {
    Mode,
    Native,
    Skill,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct SlashCommand {
    pub id: String,
    pub command: String,
    pub title: String,
    pub description: String,
    pub kind: SlashCommandKind,
    pub mode: Option<TurnMode>,
    pub provider: Option<String>,
    pub source: Option<String>,
    pub native: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ComposerCommands {
    pub provider: String,
    pub commands: Vec<SlashCommand>,
}

#[test]
fn reads_composer_commands_from_contracts() {
    let fixtures: Value = serde_json::from_str(include_str!("../fixtures/contracts.json")).unwrap();
    let answer: ComposerCommands = serde_json::from_value(fixtures["composer"].clone()).unwrap();
    assert_eq!(answer.provider, "claude");
    assert_eq!(answer.commands[0].mode, Some(TurnMode::Plan));
    assert_eq!(answer.commands[1].mode, Some(TurnMode::Goal));
    assert_eq!(answer.commands[2].kind, SlashCommandKind::Native);
    assert_eq!(answer.commands[3].kind, SlashCommandKind::Skill);
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PermissionMode {
    Ask,
    Auto,
    AcceptEdits,
    FullAccess,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct ProviderAccount {
    pub id: String,
    pub name: Option<String>,
    pub provider: Option<Provider>,
    pub state: Option<String>,
    pub enabled: Option<bool>,
    pub managed: Option<bool>,
    #[serde(flatten)]
    pub details: BTreeMap<String, Value>,
}
// The work-log palette predates the typed catalog and reads these two labels.
pub struct AccountLabel<'a>(&'a str);
impl<'a> AccountLabel<'a> {
    pub fn as_str(self) -> Option<&'a str> {
        Some(self.0)
    }
}
impl ProviderAccount {
    pub fn get(&self, key: &str) -> Option<AccountLabel<'_>> {
        match key {
            "id" => Some(AccountLabel(&self.id)),
            "provider" => self.provider.map(|p| {
                AccountLabel(match p {
                    Provider::Codex => "codex",
                    Provider::Claude => "claude",
                    Provider::Grok => "grok",
                    Provider::Meta => "meta",
                    Provider::Antigravity => "antigravity",
                    Provider::Opencode => "opencode",
                    Provider::Mistral => "mistral",
                    Provider::Demo => "demo",
                    Provider::Unknown => "unknown",
                })
            }),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Attachment {
    pub id: String,
    pub name: String,
    pub size: u64,
    #[serde(rename = "type")]
    pub mime: String,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatComputer {
    pub pin: String,
    pub name: String,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatReference {
    pub id: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub computer: Option<ChatComputer>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub modes: Vec<TurnMode>,
    pub text: String,
    pub attachments: Vec<String>,
    pub chats: Vec<AttachedChat>,
    /// The artifacts attached as pointers (Artefatti v3), absent when none: an older core's
    /// commands take no such field.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<crate::ArtifactRef>,
    pub selection: ModelSelection,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum AttachedChat {
    Local(String),
    Remote(ChatReference),
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum SendMode {
    NextTurn,
    Steer,
    InterruptAndSend,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Started {
    pub run_id: Option<String>,
    pub turn_id: Option<String>,
}
#[derive(Debug, Deserialize)]
pub struct PermissionAnswer {
    pub applied: Application,
}
#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Application {
    Live,
    NextTurn,
}
#[derive(Debug, Deserialize)]
pub struct Stopped {
    pub stopped: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Loadout {
    pub slots: [Option<ModelSelection>; 5],
    pub default_slot: u8,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StashEntry {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub modes: Vec<TurnMode>,
    pub id: String,
    pub text: String,
    pub attachments: Vec<Attachment>,
    #[serde(default)]
    pub chats: Vec<ChatReference>,
    /// Artefatti v3: what the web composer parked with the prompt, kept as it came when the
    /// native one writes the Stash back (absent when none).
    #[serde(default, deserialize_with = "crate::artifacts::read_artifacts", skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<crate::ArtifactRef>,
    pub saved_at: u64,
    pub conversation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub archived_at: Option<u64>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Stash {
    pub version: u32,
    #[serde(default)]
    pub revision: u64,
    pub entries: Vec<StashEntry>,
    pub archived: Vec<StashEntry>,
}
#[derive(Debug, Deserialize)]
pub struct Saved {
    pub saved: bool,
    pub revision: Option<u64>,
}
#[derive(Debug, Deserialize)]
pub struct Resolved {
    pub resolved: bool,
}
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalResolution {
    pub conversation_id: String,
    pub run_id: String,
    pub id: String,
    pub allow: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub option_id: Option<String>,
    pub skipped: Vec<String>,
    pub details: String,
    pub attachments: Vec<String>,
    pub answers: BTreeMap<String, Answer>,
}
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Answer {
    Text(String),
    Choices(Vec<String>),
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionSummary {
    pub id: String,
    pub conversation_id: String,
    pub run_id: String,
    pub name: String,
    pub status: String,
    pub kind: String,
    pub last_seq: u64,
    #[serde(flatten)]
    pub details: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GoalAction {
    Active,
    Paused,
    Complete,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GoalAnswer {
    pub goal: Option<crate::ConversationGoal>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GoalCleared {
    pub ok: bool,
}

fn goal_params(chat: &str, objective: Option<&str>, status: Option<GoalAction>) -> Value {
    let mut params = json!({ "conversationId": chat });
    if let Some(value) = objective { params["objective"] = json!(value); }
    if let Some(value) = status { params["status"] = json!(value); }
    params
}

#[test]
fn goal_controls_and_timeline_match_the_contracts() {
    let fixtures: Value = serde_json::from_str(include_str!("../fixtures/contracts.json")).unwrap();
    let fixture = &fixtures["goal"];
    let mut set = fixture["set"].clone();
    assert_eq!(set.as_object_mut().unwrap().remove("method"), Some(json!("goal.set")));
    let chat = set["conversationId"].as_str().unwrap();
    assert_eq!(goal_params(chat, Some("Ship"), Some(GoalAction::Paused)), set);
    assert_eq!(fixture["clear"], json!({ "method": "goal.clear", "conversationId": chat }));
    let answer: GoalAnswer = serde_json::from_value(fixture["answer"].clone()).unwrap();
    let goal = answer.goal.unwrap();
    assert_eq!(goal.status, crate::ConversationGoalStatus::UsageLimited);
    assert_eq!((goal.time_used_seconds, goal.tokens_used, goal.native), (4, Some(200), Some(true)));
    let chat: Conversation = serde_json::from_value(json!({
        "id": chat, "title": "Ship", "cwd": "/work", "state": "running", "provider": "codex",
        "updatedAt": 5000, "goal": fixture["answer"]["goal"]
    })).unwrap();
    assert_eq!(chat.goal, Some(goal));
    let user: crate::Item = serde_json::from_value(fixture["user"].clone()).unwrap();
    let assistant: crate::Item = serde_json::from_value(fixture["assistant"].clone()).unwrap();
    assert_eq!(user.modes, [TurnMode::Goal]);
    assert_eq!(assistant.goal_completed.unwrap().elapsed_seconds, 4);
    let future: crate::Item = serde_json::from_value(json!({
        "id": "future", "kind": "user", "status": "completed", "modes": ["future", "plan"],
    })).unwrap();
    assert_eq!(future.modes, [TurnMode::Plan]);
}

impl Client {
    pub fn goal_set(&self, chat: &str, objective: Option<&str>, status: Option<GoalAction>) -> Call<GoalAnswer> {
        self.call_as("goal.set", goal_params(chat, objective, status))
    }
    pub fn goal_clear(&self, chat: &str) -> Call<GoalCleared> {
        self.call_as("goal.clear", json!({ "conversationId": chat }))
    }
    pub fn composer_commands(&self, provider: Option<Provider>, cwd: Option<&str>, conversation_id: Option<&str>) -> Call<ComposerCommands> {
        let mut params = json!({});
        if let Some(value) = provider { params["provider"] = json!(value); }
        if let Some(value) = cwd { params["cwd"] = json!(value); }
        if let Some(value) = conversation_id { params["conversationId"] = json!(value); }
        self.call_as("composer.commands", params)
    }
    pub fn run_start(&self, chat: &str, message: &Message) -> Call<Started> {
        let mut p = json!(message);
        p["conversationId"] = json!(chat);
        self.call_as("run.start", p)
    }
    pub fn run_resume(&self, chat: &str, turn: &str) -> Call<Started> {
        self.call_as("run.resume", json!({"conversationId":chat,"turnId":turn}))
    }
    pub fn conversation_configure(&self, chat: &str, s: &ModelSelection) -> Call<Conversation> {
        let mut p = json!(s);
        p["conversationId"] = json!(chat);
        self.call_as("conversation.configure", p)
    }
    pub fn permissions_configure(
        &self,
        chat: &str,
        provider: Provider,
        mode: PermissionMode,
    ) -> Call<PermissionAnswer> {
        self.call_as(
            "permissions.configure",
            json!({"conversationId":chat,"provider":provider,"mode":mode}),
        )
    }
    pub fn approval_resolve(&self, a: &ApprovalResolution) -> Call<Resolved> {
        self.call_as("approval.resolve", json!(a))
    }
    pub fn orchestra_stop_started(&self, chat: &str, turn: &str) -> Call<Stopped> {
        self.call_as(
            "orchestra.stopStarted",
            json!({"conversationId":chat,"turnId":turn}),
        )
    }
    pub fn queue_add(&self, chat: &str, id: &str, message: &Message) -> Call<QueuedMessage> {
        let mut p = json!(message);
        p["conversationId"] = json!(chat);
        p["id"] = json!(id);
        self.call_as("queue.add", p)
    }
    pub fn queue_edit(
        &self,
        chat: &str,
        id: &str,
        revision: u64,
        message: &Message,
    ) -> Call<QueuedMessage> {
        let mut p = json!(message);
        p.as_object_mut().unwrap().remove("replyTo");
        p["conversationId"] = json!(chat);
        p["id"] = json!(id);
        p["revision"] = json!(revision);
        self.call_as("queue.edit", p)
    }
    pub fn queue_remove(&self, chat: &str, id: &str, revision: u64) -> Call<QueuedMessage> {
        self.call_as(
            "queue.remove",
            json!({"conversationId":chat,"id":id,"revision":revision}),
        )
    }
    pub fn queue_send(
        &self,
        chat: &str,
        id: &str,
        revision: u64,
        mode: SendMode,
    ) -> Call<QueuedMessage> {
        self.call_as(
            "queue.send",
            json!({"conversationId":chat,"id":id,"revision":revision,"mode":mode}),
        )
    }
    pub fn stash_get(&self) -> Call<Option<Stash>> {
        self.call_as("stash.get", json!({}))
    }
    pub fn stash_save(&self, s: &Stash) -> Call<Saved> {
        self.call_as(
            "stash.save",
            json!({"stash":s,"expectedRevision":s.revision}),
        )
    }
    pub fn loadout_get(&self) -> Call<Option<Loadout>> {
        self.call_as("loadout.get", json!({}))
    }
    pub fn loadout_save(&self, l: &Loadout) -> Call<Saved> {
        self.call_as("loadout.save", json!({"loadout":l}))
    }
    pub fn usage_refresh(&self, account: Option<&str>, force: bool) -> Call<Option<UsageSnapshot>> {
        let mut p = json!({"force":force});
        if let Some(id) = account {
            p["instanceId"] = json!(id)
        }
        self.call_as("usage.refresh", p)
    }
    pub fn footer_page(&self, chat: &str) -> Call<Page> {
        self.call_as(
            "timeline.page",
            json!({"conversationId":chat,"limit":1,"scope":"root"}),
        )
    }
    pub fn executions_list(&self, chat: &str) -> Call<Vec<ExecutionSummary>> {
        self.call_as("executions.list", json!({"conversationId":chat}))
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSnapshot {
    pub accounts: Vec<UsageAccount>,
    pub scanned_at: Option<u64>,
    pub scanning: bool,
    pub time_zone: String,
}
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageAccount {
    pub instance_id: String,
    pub provider: Provider,
    pub limits: Option<Value>,
    pub tokens: Option<BTreeMap<String, u64>>,
    #[serde(default)]
    pub shared_with: Vec<String>,
}
