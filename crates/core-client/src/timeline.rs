//! A conversation's timeline as the core sends it: its records (`Item`), the turns they belong
//! to (`Turn`), the pages `timeline.page` answers (`Page`) and the live events that change them,
//! mirrored from packages/contracts/src/index.ts and activity.ts.
//!
//! These are TypeScript interfaces that nothing checks on the core's side, so as in types.rs
//! every field is lenient: what the TypeScript marks optional is optional here, enums that grow
//! keep a value they do not know, and a record keeps the fields this crate does not model in
//! `rest`, so it is written back whole. A field the core sends as `null` reads as absent (the
//! web client treats both alike everywhere the timeline looks).
use crate::types::Provider;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemKind {
    User,
    Assistant,
    Reasoning,
    Tool,
    Notice,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemStatus {
    Running,
    Completed,
    Failed,
    Interrupted,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalCompleted {
    pub elapsed_seconds: u64,
}

/// One record of a conversation: a message, a thought, a tool, a notice. `order` places it in
/// the journal and never changes; `seq` is the last event that changed it. `length` counts the
/// whole text in code points while `text` holds only its last 32,768 UTF-16 units.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    #[serde(default, deserialize_with = "crate::types::lenient_each", skip_serializing_if = "Vec::is_empty")]
    pub modes: Vec<crate::composer::TurnMode>,
    #[serde(default, deserialize_with = "crate::types::lenient", skip_serializing_if = "Option::is_none")]
    pub goal_completed: Option<GoalCompleted>,
    #[serde(default)]
    pub conversation_id: String,
    #[serde(default)]
    pub run_id: String,
    pub kind: ItemKind,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub text: String,
    pub status: ItemStatus,
    #[serde(default = "unknown_provider")]
    pub provider: Provider,
    /// Absent on `item.start`: the client sets it from the event's seq.
    #[serde(default)]
    pub order: u64,
    #[serde(default)]
    pub seq: u64,
    #[serde(default)]
    pub length: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native: Option<NativeReferences>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parts: Option<Vec<ItemPart>>,
    /// "commentary" or "final", when the provider says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub response_phase: Option<String>,
    /// When the record began, from its journal event (milliseconds).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<f64>,
    /// Said aloud in a realtime voice session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<bool>,
    /// When a spoken sentence ended.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub said_at: Option<f64>,
    /// A question to the person (`state`: "pending", "answered", …): kept whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub questionnaire: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activity: Option<Activity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<AgentLane>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_item_id: Option<String>,
    /// A message the person sent during a run (queue id, delivery…): kept whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user_input: Option<Value>,
    /// Voce & Chiamate 3.5: the card a call left in its chat (`VoiceCallCard`), drawn as the
    /// Call Summary Pill. Read leniently: a card that does not read costs the card alone.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "crate::calls::lenient_card")]
    pub call: Option<crate::calls::CallCardMeta>,
    /// Smart Continuity: what the session bridge gave this turn's native session, on the turn's
    /// «Modello» notice or a «Continuità» one (`BridgeReceipt`). It comes with the record's page
    /// and, live, as an `item.update` whose patch is `{ bridge }`. Read leniently: a receipt
    /// that does not read costs the receipt alone.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "lenient_receipt")]
    pub bridge: Option<BridgeReceipt>,
    /// Everything else the core sent (reactions, botMessage, failure, visual, chats…).
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

fn unknown_provider() -> Provider {
    Provider::Unknown
}

/// How the session bridge told a native session the turns it had not seen.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BridgeMode {
    /// The missed turns, in brief.
    ShortBridge,
    /// Their index: the model reads them from the history when it needs them.
    LongIndex,
    /// History is off: the model does not see them.
    HistoryOff,
    #[default]
    #[serde(other)]
    Unknown,
}

/// `BridgeReceipt` (packages/contracts/src/index.ts): counts and positions only, never the
/// bridge's text. Every field is lenient, and one a later core adds is kept in `rest`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeReceipt {
    #[serde(default)]
    pub mode: BridgeMode,
    /// Turns the native session had not seen.
    #[serde(default)]
    pub missed: u64,
    #[serde(default)]
    pub from_ordinal: u64,
    #[serde(default)]
    pub to_ordinal: u64,
    /// What the native session had seen (0 for a fresh or lost one).
    #[serde(default)]
    pub after_seq: u64,
    /// The last missed turn's `endSeq`.
    #[serde(default)]
    pub through_seq: u64,
    /// The providers of the missed turns, the most frequent first.
    #[serde(default)]
    pub providers: Vec<Provider>,
    /// Code points given to the model.
    #[serde(default)]
    pub chars: u64,
    #[serde(default)]
    pub truncated: bool,
    /// Replacements made by the secrets mask.
    #[serde(default)]
    pub masked: u64,
    /// The native session could not be resumed, and why: "frame_too_large", "not_found".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lost: Option<String>,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

/// A receipt read leniently: one that does not read is no receipt, and its record reads all the same.
fn lenient_receipt<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<BridgeReceipt>, D::Error> {
    let value = Option::<Value>::deserialize(d)?;
    Ok(value.and_then(|v| BridgeReceipt::deserialize(v).ok()))
}

impl Item {
    /// `questionnaire.state`, when there is a questionnaire.
    pub fn questionnaire_state(&self) -> Option<&str> {
        self.questionnaire.as_ref().and_then(|q| q.get("state")).and_then(Value::as_str)
    }

    pub fn activity_kind(&self) -> Option<&str> {
        self.activity.as_ref().map(|a| a.kind.as_str())
    }
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeReferences {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assistant_message_id: Option<String>,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

/// The lane of an agent's record: which agent, and which of its activations.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLane {
    #[serde(default)]
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub activation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_agent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_thread_id: Option<String>,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

/// What a tool record did, as the timeline words it. `kind` is a string ("command",
/// "file.read", "agent"…) so a kind newer than this crate reads, and words, as any tool.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    #[serde(default)]
    pub kind: String,
    /// "turn": a provider's diff of the whole turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_actionable: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub goal_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<Vec<FileRef>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queries: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<f64>,
    /// "running", "waiting", "completed", "failed", "stopped", "unobserved".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requested_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collaboration: Option<Collaboration>,
    /// "pending", "allowed", "denied", "interrupted".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<String>,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct FileRef {
    #[serde(default)]
    pub path: String,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

/// An operation between agents, as the provider named it.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Collaboration {
    #[serde(default)]
    pub operation: String,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

/// A part of a record's text (a tool's input and output, a thought's summary…). `length` is
/// the whole part's, in code points; `text` its tail within the record's budget.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemPart {
    pub id: String,
    /// "text", "reasoning", "input", "output", "progress", "diff", "plan", "error", "summary", "metadata".
    #[serde(default)]
    pub kind: String,
    /// "text", "json", "diff".
    #[serde(default)]
    pub format: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub length: u64,
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub order: u64,
    #[serde(default)]
    pub seq: u64,
}

/// What an `item.part` event names of its part.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PartDescriptor {
    pub id: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub format: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TurnStatus {
    Running,
    Completed,
    Failed,
    Interrupted,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnPhase {
    Working,
    WaitingForAgents,
}

/// One turn of a run: its clock and its state. `start_seq` and `end_seq` order what is known
/// of it (a page and an event about the same turn: the later one wins).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub id: String,
    #[serde(default)]
    pub conversation_id: String,
    #[serde(default)]
    pub run_id: String,
    pub status: TurnStatus,
    /// Milliseconds; not a number when the journal has none (a JSON null reads as NaN).
    #[serde(default = "nan", deserialize_with = "number_or_nan")]
    pub started_at: f64,
    #[serde(default)]
    pub ended_at: Option<f64>,
    #[serde(default)]
    pub start_seq: u64,
    #[serde(default)]
    pub end_seq: Option<u64>,
    #[serde(default)]
    pub legacy: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<TurnPhase>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase_seq: Option<u64>,
    #[serde(default)]
    pub native: NativeReferences,
    #[serde(default)]
    pub checkpoint: Option<Value>,
    /// selection, effectiveModel, workspace, sessionBindingId, failure… kept whole.
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

fn nan() -> f64 {
    f64::NAN
}

fn number_or_nan<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<f64, D::Error> {
    Ok(Option::<f64>::deserialize(deserializer)?.unwrap_or(f64::NAN))
}

/// What `timeline.page` answers: records in order, the turns of exactly their runs, and where
/// the window may go on (`before`, `after`: orders), and a run read only in part (`cut`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    #[serde(default)]
    pub items: Vec<Item>,
    #[serde(default)]
    pub before: Option<u64>,
    /// Only on a page read forward: newer records exist past this order.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub after: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub turns: Option<Vec<Turn>>,
    /// WorkspaceDiff, kept whole (`runId`, `revision`, …).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diffs: Option<Vec<Value>>,
    /// ContextView, kept whole.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cut: Option<String>,
    /// Wire 4: the chat's committed pair as of this page's own read (`ReadPair`): every end it
    /// counts is in the page or before it. On the chat's newest page only (no cursor, the whole
    /// chat or its root lane); None on any other page, for a chat not yet committed, and from a
    /// core before wire 4.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<crate::types::ReadPair>,
}

/// Who an event is about, as the core stamped it. `scope` is the lane: an execution's id, or
/// "root" (also when absent).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventContext {
    #[serde(default)]
    pub turn_id: String,
    #[serde(default)]
    pub run_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
    #[serde(flatten)]
    pub rest: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemStart {
    pub item: Item,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemDelta {
    pub conversation_id: String,
    pub item_id: String,
    #[serde(default)]
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PartOperation {
    Append,
    Replace,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartEvent {
    pub conversation_id: String,
    pub item_id: String,
    pub part: PartDescriptor,
    pub operation: PartOperation,
    #[serde(default)]
    pub base_revision: u64,
    pub revision: u64,
    #[serde(default)]
    pub text: String,
}

/// Fields of a record changed: any of the record's own (`title`, `activity`, `agent`,
/// `native`, `media`…), as JSON, since the web client spreads whatever comes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemUpdate {
    pub conversation_id: String,
    pub item_id: String,
    #[serde(default)]
    pub patch: Map<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemComplete {
    pub conversation_id: String,
    pub item_id: String,
    pub status: ItemStatus,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnStarted {
    pub conversation_id: String,
    pub turn: Turn,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnPhaseChange {
    pub conversation_id: String,
    pub turn_id: String,
    pub phase: TurnPhase,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnCompleted {
    pub conversation_id: String,
    pub turn_id: String,
    pub status: TurnStatus,
    pub ended_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnNative {
    pub conversation_id: String,
    pub turn_id: String,
    #[serde(default)]
    pub native: NativeReferences,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDiffEvent {
    pub conversation_id: String,
    /// WorkspaceDiff, kept whole (`runId`, `revision`, …).
    pub diff: Value,
}

/// A number of code units of `text` as JavaScript counts them (`string.length`).
pub fn utf16_len(text: &str) -> usize {
    text.chars().map(char::len_utf16).sum()
}

#[cfg(test)]
mod bridge_tests {
    use super::*;
    use serde_json::json;

    fn receipt(mode: &str, missed: u64) -> Value {
        json!({ "mode": mode, "missed": missed, "fromOrdinal": 3, "toOrdinal": 2 + missed, "afterSeq": 40, "throughSeq": 96, "providers": ["codex", "claude"], "chars": 1200, "truncated": false, "masked": 1 })
    }

    fn notice(bridge: Value) -> Item {
        serde_json::from_value(json!({ "id": "n", "conversationId": "c", "runId": "r", "kind": "notice", "status": "completed", "title": "Modello", "text": "Claude · Fable 5.2", "provider": "claude", "bridge": bridge })).unwrap()
    }

    /// As `timeline.page` gives it: the receipt on its notice, each mode read as its own.
    #[test]
    fn a_notice_reads_its_bridge_receipt_in_every_mode() {
        for (word, mode) in [("short_bridge", BridgeMode::ShortBridge), ("long_index", BridgeMode::LongIndex), ("history_off", BridgeMode::HistoryOff)] {
            let item = notice(receipt(word, 4));
            let bridge = item.bridge.as_ref().expect(word);
            assert_eq!((bridge.mode, bridge.missed, bridge.from_ordinal, bridge.to_ordinal), (mode, 4, 3, 6));
            assert_eq!((bridge.after_seq, bridge.through_seq, bridge.chars, bridge.truncated, bridge.masked), (40, 96, 1200, false, 1));
            assert_eq!((bridge.providers.as_slice(), bridge.lost.as_deref()), (&[Provider::Codex, Provider::Claude][..], None));
            assert!(!item.rest.contains_key("bridge"), "typed, not left among the rest");
            // Written back as it came.
            assert_eq!(serde_json::to_value(&item).unwrap()["bridge"], receipt(word, 4));
        }
        let lost = notice(json!({ "mode": "short_bridge", "missed": 1, "lost": "not_found" }));
        assert_eq!(lost.bridge.unwrap().lost.as_deref(), Some("not_found"));
    }

    /// A later core's receipt: a mode this crate does not know, a field it does not model.
    #[test]
    fn a_receipt_from_a_later_core_still_reads() {
        let mut later = receipt("folded_index", 9);
        later["digest"] = json!({ "pages": 2 });
        let item = notice(later);
        let bridge = item.bridge.as_ref().unwrap();
        assert_eq!((bridge.mode, bridge.missed), (BridgeMode::Unknown, 9));
        assert_eq!(bridge.rest.get("digest"), Some(&json!({ "pages": 2 })));
        assert_eq!(serde_json::to_value(&item).unwrap()["bridge"]["digest"], json!({ "pages": 2 }));
        // Only what it must say: the rest is absent, not refused.
        let bare = notice(json!({ "mode": "history_off", "missed": 2 })).bridge.unwrap();
        assert_eq!((bare.mode, bare.missed, bare.chars, bare.providers.len()), (BridgeMode::HistoryOff, 2, 0, 0));
    }

    #[test]
    fn a_receipt_that_does_not_read_costs_the_receipt_alone() {
        for broken in [json!("not a receipt"), json!(7), json!([1]), json!({ "mode": "short_bridge", "missed": "many" }), json!({ "mode": 3, "missed": 1 })] {
            let item = notice(broken.clone());
            assert!(item.bridge.is_none() && item.id == "n" && item.title == "Modello", "{broken}");
        }
        // Absent and null are one, and neither is written back.
        let none = notice(Value::Null);
        assert!(none.bridge.is_none() && serde_json::to_value(&none).unwrap().get("bridge").is_none());
        let absent: Item = serde_json::from_value(json!({ "id": "n", "kind": "notice", "status": "completed" })).unwrap();
        assert!(absent.bridge.is_none() && serde_json::to_value(&absent).unwrap().get("bridge").is_none());
    }

    /// `sayBridge` (packages/core/src/engine.ts): the receipt comes live as an `item.update`
    /// whose patch is `{ bridge }`, the notice's text untouched.
    #[test]
    fn an_item_update_carries_the_receipt_in_its_patch() {
        let push = crate::Push::from_value(json!({ "type": "events", "events": [
            { "type": "item.update", "conversationId": "c", "itemId": "n", "patch": { "bridge": receipt("long_index", 12) }, "seq": 9 },
        ] }));
        let crate::Push::Events(events) = push else { panic!("not read") };
        let crate::Event::ItemUpdate(update) = &events[0].event else { panic!("not an item.update") };
        assert_eq!((update.item_id.as_str(), update.patch.len(), update.patch.contains_key("text")), ("n", 1, false));
        let bridge: BridgeReceipt = serde_json::from_value(update.patch["bridge"].clone()).unwrap();
        assert_eq!((bridge.mode, bridge.missed), (BridgeMode::LongIndex, 12));
    }
}
