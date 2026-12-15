//! What the core pushes on /events (`Push` in packages/contracts/src/index.ts), read by its
//! `type`. The pushes the shell acts on are typed; the others (canvas, spazio, wallet, apps,
//! imagine…) and any type newer than this crate arrive as `Other`, whole. A push of a known
//! type that does not read as its type is `Unreadable`, never dropped: its contents may be
//! what the window's state is missing, and `State` asks for a bootstrap on it.
use crate::appearance::Appearance;
use crate::style::StyleAuthor;
use crate::timeline::{
    EventContext, ItemComplete, ItemDelta, ItemStart, ItemUpdate, PartEvent, TurnCompleted, TurnNative, TurnPhaseChange, TurnStarted,
    WorkspaceDiffEvent, utf16_len,
};
use crate::types::{Approval, BotPulse, Conversation};
use crate::workspace::{SidebarState, WorkspaceState};
use serde::de::{DeserializeOwned, Error as _};
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::borrow::Cow;
use std::collections::BTreeMap;

// Its variants are as large as what the core pushes; boxing them would change the public type.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Clone, PartialEq)]
pub enum Push {
    Projects(crate::Projects),
    /// Saved events: `conversation` for every chat to every window, item and turn events for
    /// the conversation the stream reads.
    Events(Vec<SavedEvent>),
    /// Every approval waiting, whenever one comes or goes.
    Approvals(Vec<Approval>),
    /// Agents and background work of the conversation the stream reads.
    Executions(Executions),
    /// What a Bot is doing; `pulse` is None when it rests.
    BotPulse(BotPulseChange),
    /// Limits and tokens of every provider account (UsageSnapshot).
    Usage(Value),
    /// The chats whose pull requests changed; an empty list takes a chat out.
    PullRequests(BTreeMap<String, Vec<Value>>),
    /// Files changed in a folder this window watches (`workspace.watch`).
    WorkspaceChanged(FolderChange),
    /// A style changed, or another came into use.
    Style(StyleChange),
    /// The workspace after a `workspace.apply`, from this window or another.
    Workspace(WorkspaceChange),
    /// The sidebar after a `sidebar.apply`.
    Sidebar(SidebarChange),
    Appearance(Appearance),
    /// The provider accounts changed: one added, renamed, turned on or off, signed in or out.
    /// `needs`: what every account needs now, as the core told it with the change
    /// (`Engine.accountsChanged`): the only word of it a window gets, since the core
    /// does not tell it again (`toldNeeds`). None when the push did not carry it.
    Accounts { needs: Option<Value> },
    /// Made by this side, never sent by the core: the stream came back after a break, and
    /// what was pushed meanwhile is lost.
    Reset,
    /// The core cannot serve its storage. This is the diagnosis for the person.
    StorageFailure(String),
    /// A push the shell does not act on yet, or of a type newer than this crate.
    Other { kind: String, value: Value },
    /// A push of a known type that does not read as that type: the contracts moved.
    Unreadable { kind: String, error: String, value: Value },
}

/// What the core wrote, with every half of a surrogate pair that has lost its other read as
/// U+FFFD. The core cuts titles and previews by UTF-16 units (JavaScript's `slice`), so one
/// may end in half an emoji, which `JSON.stringify` writes as a lone `\ud83d`: JavaScript
/// reads that back, and serde_json refuses the whole text for it (every push and every answer
/// that carries the chat). A text with no such escape is returned as it is, unread.
pub(crate) fn mend_surrogates(text: &str) -> Cow<'_, str> {
    if !text.contains("\\ud") && !text.contains("\\uD") {
        return Cow::Borrowed(text);
    }
    let bytes = text.as_bytes();
    // The UTF-16 unit the escape at `at` writes, if a `\uXXXX` is there.
    let unit = |at: usize| -> Option<u16> {
        let escape = bytes.get(at..at + 6)?;
        let digits = std::str::from_utf8(&escape[2..]).ok()?;
        (escape.starts_with(b"\\u") && digits.bytes().all(|b| b.is_ascii_hexdigit())).then(|| u16::from_str_radix(digits, 16).ok())?
    };
    let mut mended = String::new();
    let (mut at, mut copied) = (0, 0);
    while at < bytes.len() {
        if bytes[at] != b'\\' {
            at += 1;
            continue;
        }
        match unit(at) {
            // A pair: both halves, as they are.
            Some(0xD800..=0xDBFF) if matches!(unit(at + 6), Some(0xDC00..=0xDFFF)) => at += 12,
            Some(0xD800..=0xDFFF) => {
                mended.push_str(&text[copied..at]);
                mended.push_str("\\ufffd");
                at += 6;
                copied = at;
            }
            Some(_) => at += 6,
            // Any other escape goes with the character it escapes: an escaped backslash
            // before `ud83d` is a backslash and five letters, not a surrogate.
            None => at += 2,
        }
    }
    if copied == 0 {
        return Cow::Borrowed(text);
    }
    mended.push_str(&text[copied..]);
    Cow::Owned(mended)
}

impl Push {
    pub fn from_json(text: &str) -> Push {
        match serde_json::from_str(&mend_surrogates(text)) {
            Ok(value) => Push::from_value(value),
            Err(error) => Push::Unreadable { kind: String::new(), error: error.to_string(), value: Value::String(text.to_owned()) },
        }
    }

    pub fn from_value(value: Value) -> Push {
        let kind = value.get("type").and_then(Value::as_str).unwrap_or_default().to_owned();
        let push = match kind.as_str() {
            "events" => field(&value, "events").map(Push::Events),
            "approvals" => field(&value, "approvals").map(Push::Approvals),
            "executions" => whole(&value).map(Push::Executions),
            "bot.pulse" => whole(&value).map(Push::BotPulse),
            "usage" => field(&value, "snapshot").map(Push::Usage),
            "pullRequests" => field(&value, "conversations").map(Push::PullRequests),
            "workspace.changed" => whole(&value).map(Push::WorkspaceChanged),
            "style" => whole(&value).map(Push::Style),
            "workspace" => whole(&value).map(Push::Workspace),
            "projects" => field(&value, "projects").map(Push::Projects),
            "sidebar" => whole(&value).map(Push::Sidebar),
            "appearance" => field(&value, "appearance").map(Push::Appearance),
            // What the accounts need, alone (docs/notch.md): the web pages read it; the accounts
            // themselves did not change, so nothing here reads the catalog again for it.
            "accounts" if value.get("only").and_then(Value::as_str) == Some("needs") => return Push::Other { kind, value },
            "accounts" => Ok(Push::Accounts { needs: value.get("needs").filter(|needs| !needs.is_null()).cloned() }),
            "reset" => match value.get("error") {
                Some(_) => field(&value, "error").map(Push::StorageFailure),
                None => Ok(Push::Reset),
            },
            _ => return Push::Other { kind, value },
        };
        push.unwrap_or_else(|error| Push::Unreadable { kind, error: error.to_string(), value })
    }

    /// The push's `type`, as the core names it.
    pub fn kind(&self) -> &str {
        match self {
            Push::Events(_) => "events",
            Push::Approvals(_) => "approvals",
            Push::Executions(_) => "executions",
            Push::BotPulse(_) => "bot.pulse",
            Push::Usage(_) => "usage",
            Push::PullRequests(_) => "pullRequests",
            Push::WorkspaceChanged(_) => "workspace.changed",
            Push::Style(_) => "style",
            Push::Workspace(_) => "workspace",
            Push::Sidebar(_) => "sidebar",
            Push::Projects(_) => "projects",
            Push::Appearance(_) => "appearance",
            Push::Accounts { .. } => "accounts",
            Push::Reset | Push::StorageFailure(_) => "reset",
            Push::Other { kind, .. } | Push::Unreadable { kind, .. } => kind,
        }
    }

    /// Voce & Chiamate 3.5: a call's push (`voice.call.state`, `voice.call.ring`,
    /// `voice.call.transcript`), read as its type; none for any other push. They travel as
    /// `Other`, so a window that does not read them loses nothing else.
    pub fn voice_call(&self) -> Option<crate::calls::VoiceCallPush> {
        match self {
            Push::Other { kind, value } => crate::calls::VoiceCallPush::read(kind, value),
            _ => None,
        }
    }
}

impl<'de> Deserialize<'de> for Push {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Value::deserialize(deserializer).map(Push::from_value)
    }
}

fn field<T: DeserializeOwned>(value: &Value, name: &str) -> Result<T, serde_json::Error> {
    T::deserialize(value.get(name).unwrap_or(&Value::Null))
}

fn whole<T: DeserializeOwned>(value: &Value) -> Result<T, serde_json::Error> {
    T::deserialize(value)
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Executions {
    pub conversation_id: String,
    /// ExecutionSummary: state and counts, never a transcript.
    pub executions: Vec<Value>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotPulseChange {
    pub conversation_id: String,
    pub pulse: Option<BotPulse>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct FolderChange {
    pub cwd: String,
    /// Relative to `cwd`; None when too many to list.
    #[serde(default)]
    pub paths: Option<Vec<String>>,
    #[serde(default)]
    pub head: bool,
    #[serde(default)]
    pub index: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct StyleChange {
    /// "created", "updated", "deleted", "activated" or "botLight".
    pub kind: String,
    pub id: String,
    #[serde(default)]
    pub revision: Option<u64>,
    pub by: StyleAuthor,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChange {
    pub workspace: WorkspaceState,
    pub revision: u64,
    /// The window whose operations made it: a window skips its own echo.
    #[serde(default)]
    pub client_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarChange {
    pub sidebar: SidebarState,
    pub revision: u64,
    #[serde(default)]
    pub client_id: Option<String>,
}

/// One event of a conversation's journal, as saved.
#[derive(Debug, Clone, PartialEq)]
pub struct SavedEvent {
    pub seq: u64,
    /// Who the event is about; `scope` names an agent's lane.
    pub context: Option<EventContext>,
    /// Its length as JSON in UTF-16 code units, as `JSON.stringify(event).length` counts it in
    /// the web client, which bounds what a timeline holds back while a page loads.
    pub json_len: usize,
    pub event: Event,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    /// A chat as it now is: made, renamed, started, ended, read.
    Conversation(Box<Conversation>),
    /// A record began (the whole record, without `order`, `seq` and `length`).
    ItemStart(Box<ItemStart>),
    /// Text appended to a record.
    ItemDelta(ItemDelta),
    /// A part of a record appended to or replaced, at a revision.
    ItemPart(Box<PartEvent>),
    /// Fields of a record changed.
    ItemUpdate(Box<ItemUpdate>),
    ItemComplete(ItemComplete),
    TurnStarted(Box<TurnStarted>),
    TurnPhase(TurnPhaseChange),
    TurnCompleted(Box<TurnCompleted>),
    TurnNative(Box<TurnNative>),
    WorkspaceDiff(Box<WorkspaceDiffEvent>),
    /// Any other event (`outbox.updated`, `context.updated`, `session.bound`…), whole.
    Other { kind: String, value: Value },
    /// A timeline event that does not read as its type: the contracts moved. Kept whole, so the
    /// batch around it still arrives; a timeline reads its page again.
    Unreadable { kind: String, error: String, value: Value },
}

impl SavedEvent {
    /// The event's `type`.
    pub fn kind(&self) -> &str {
        match &self.event {
            Event::Conversation(_) => "conversation",
            Event::ItemStart(_) => "item.start",
            Event::ItemDelta(_) => "item.delta",
            Event::ItemPart(_) => "item.part",
            Event::ItemUpdate(_) => "item.update",
            Event::ItemComplete(_) => "item.complete",
            Event::TurnStarted(_) => "turn.started",
            Event::TurnPhase(_) => "turn.phase",
            Event::TurnCompleted(_) => "turn.completed",
            Event::TurnNative(_) => "turn.native",
            Event::WorkspaceDiff(_) => "workspace.diff",
            Event::Other { kind, .. } | Event::Unreadable { kind, .. } => kind,
        }
    }

    /// The conversation the event is about.
    pub fn conversation_id(&self) -> Option<&str> {
        match &self.event {
            Event::Conversation(conversation) => Some(&conversation.id),
            Event::ItemStart(e) => Some(&e.item.conversation_id),
            Event::ItemDelta(e) => Some(&e.conversation_id),
            Event::ItemPart(e) => Some(&e.conversation_id),
            Event::ItemUpdate(e) => Some(&e.conversation_id),
            Event::ItemComplete(e) => Some(&e.conversation_id),
            Event::TurnStarted(e) => Some(&e.conversation_id),
            Event::TurnPhase(e) => Some(&e.conversation_id),
            Event::TurnCompleted(e) => Some(&e.conversation_id),
            Event::TurnNative(e) => Some(&e.conversation_id),
            Event::WorkspaceDiff(e) => Some(&e.conversation_id),
            Event::Other { value, .. } | Event::Unreadable { value, .. } => value
                .get("conversationId")
                .or_else(|| value.get("item").and_then(|item| item.get("conversationId")))
                .and_then(Value::as_str),
        }
    }

    /// The lane the event belongs to, as the core stamped it; unstamped events are the root's.
    pub fn scope(&self) -> &str {
        self.context.as_ref().and_then(|c| c.scope.as_deref()).unwrap_or("root")
    }

    /// The record an item event is about.
    pub fn item_id(&self) -> Option<&str> {
        match &self.event {
            Event::ItemStart(e) => Some(&e.item.id),
            Event::ItemDelta(e) => Some(&e.item_id),
            Event::ItemPart(e) => Some(&e.item_id),
            Event::ItemUpdate(e) => Some(&e.item_id),
            Event::ItemComplete(e) => Some(&e.item_id),
            _ => None,
        }
    }

    /// An event for a JSON object as the core sends it.
    pub fn from_value(value: Value) -> Result<SavedEvent, String> {
        let seq = value.get("seq").and_then(Value::as_u64).ok_or("missing field `seq`")?;
        let kind = value.get("type").and_then(Value::as_str).unwrap_or_default().to_owned();
        let json_len = serde_json::to_string(&value).map(|json| utf16_len(&json)).unwrap_or(0);
        let context = value.get("context").and_then(|c| EventContext::deserialize(c).ok());
        fn typed<T: DeserializeOwned>(value: &Value) -> Result<T, serde_json::Error> {
            T::deserialize(value)
        }
        let read = match kind.as_str() {
            "conversation" => {
                let conversation = field(&value, "conversation").map_err(|error| format!("conversation event: {error}"))?;
                return Ok(SavedEvent { seq, context, json_len, event: Event::Conversation(Box::new(conversation)) });
            }
            "item.start" => typed(&value).map(|e| Event::ItemStart(Box::new(e))),
            "item.delta" => typed(&value).map(Event::ItemDelta),
            "item.part" => typed(&value).map(|e| Event::ItemPart(Box::new(e))),
            "item.update" => typed(&value).map(|e| Event::ItemUpdate(Box::new(e))),
            "item.complete" => typed(&value).map(Event::ItemComplete),
            "turn.started" => typed(&value).map(|e| Event::TurnStarted(Box::new(e))),
            "turn.phase" => typed(&value).map(Event::TurnPhase),
            "turn.completed" => typed(&value).map(|e| Event::TurnCompleted(Box::new(e))),
            "turn.native" => typed(&value).map(|e| Event::TurnNative(Box::new(e))),
            "workspace.diff" => typed(&value).map(|e| Event::WorkspaceDiff(Box::new(e))),
            _ => return Ok(SavedEvent { seq, context, json_len, event: Event::Other { kind, value } }),
        };
        let event = read.unwrap_or_else(|error| Event::Unreadable { kind, error: error.to_string(), value });
        Ok(SavedEvent { seq, context, json_len, event })
    }
}

impl<'de> Deserialize<'de> for SavedEvent {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        SavedEvent::from_value(Value::deserialize(deserializer)?).map_err(D::Error::custom)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn conversation(id: &str) -> Value {
        json!({ "id": id, "title": "t", "cwd": "/", "provider": "demo", "model": "", "state": "idle", "runId": null, "updatedAt": 1 })
    }

    /// Voce & Chiamate 3.5: the calls' pushes come as `Other` and read as their type; a card on
    /// an item reads, and the linked voice chat on a chat, without costing anything else.
    #[test]
    fn the_calls_pushes_and_cards_read() {
        let ring = Push::from_json(r#"{"type":"voice.call.ring","callId":"k","conversationId":"b","botName":"Ada","at":1}"#);
        assert_eq!(ring.kind(), "voice.call.ring");
        assert!(matches!(ring.voice_call(), Some(crate::calls::VoiceCallPush::Ring(r)) if r.conversation_id == "b"));
        let state = Push::from_json(r#"{"type":"voice.call.state","call":{"id":"k","conversationId":"b","status":"ended"}}"#);
        assert!(matches!(state.voice_call(), Some(crate::calls::VoiceCallPush::State(s)) if !s.is_open()));
        assert!(Push::from_json(r#"{"type":"usage","snapshot":{}}"#).voice_call().is_none());
        let mut chat = conversation("a");
        chat["linkedVoiceChatId"] = json!("l");
        chat["voiceLinkOf"] = json!(7);
        let chat: Conversation = serde_json::from_value(chat).unwrap();
        assert_eq!((chat.linked_voice_chat_id.as_deref(), chat.voice_link_of), (Some("l"), None));
        let item = |call: Value| serde_json::from_value::<crate::Item>(json!({ "id": "i", "kind": "notice", "status": "completed", "call": call })).unwrap();
        assert_eq!(item(json!({ "callId": "k", "durationMs": 1000 })).call.unwrap().call_id, "k");
        let broken = item(json!("not a card"));
        assert!(broken.call.is_none() && broken.id == "i", "a card that does not read costs the card alone");
        assert!(serde_json::to_value(item(json!(null))).unwrap().get("call").is_none());
    }

    #[test]
    fn half_a_surrogate_pair_reads_as_the_replacement_character() {
        let read = |text: &str| serde_json::from_str::<Value>(&mend_surrogates(text)).unwrap();
        // A title cut after the first half of an emoji, as `JSON.stringify` writes it.
        let high = r#"{"title":"Plan \ud83d"}"#;
        assert!(serde_json::from_str::<Value>(high).is_err(), "serde_json refuses it as it is");
        assert_eq!(read(high)["title"], "Plan \u{fffd}");
        // The second half alone (a preview that starts in the middle), in either case of the digits.
        assert_eq!(read(r#"{"title":"\uDE00 plan"}"#)["title"], "\u{fffd} plan");
        assert_eq!(read(r#"{"a":"x\ud83dy","b":"\ud83d\ud83d\ude00\ude00"}"#), json!({ "a": "x\u{fffd}y", "b": "\u{fffd}😀\u{fffd}" }));
        // A whole pair is not touched, nor is a text with no such escape copied.
        let pair = r#"{"title":"\ud83d\ude00 and \u00e9"}"#;
        assert!(matches!(mend_surrogates(pair), Cow::Borrowed(_)));
        assert_eq!(read(pair)["title"], "😀 and é");
        assert!(matches!(mend_surrogates(r#"{"title":"plain"}"#), Cow::Borrowed(_)));
        // An escaped backslash before the letters: a backslash and `ud83d`, as written.
        let escaped = r#"{"path":"C:\\ud83d\\","more":"\\\ud83d"}"#;
        assert_eq!(read(escaped), json!({ "path": "C:\\ud83d\\", "more": "\\\u{fffd}" }));
        // The push that carries such a title is read, not dropped.
        let mut chat = conversation("c1");
        chat["title"] = json!("PLACEHOLDER");
        let text = json!({ "type": "events", "events": [{ "type": "conversation", "conversation": chat, "seq": 1 }] }).to_string().replace("PLACEHOLDER", "Plan \\ud83d");
        let Push::Events(events) = Push::from_json(&text) else { panic!("not read: {text}") };
        assert!(matches!(&events[0].event, Event::Conversation(c) if c.title == "Plan \u{fffd}"));
    }

    #[test]
    fn events_type_conversations_and_keep_the_rest_whole() {
        let push = Push::from_value(json!({ "type": "events", "events": [
            { "type": "conversation", "conversation": conversation("c1"), "seq": 7, "eventId": "e" },
            { "type": "item.delta", "conversationId": "c1", "itemId": "i", "text": "hi", "seq": 8 },
            { "type": "item.start", "item": { "conversationId": "c2" }, "seq": 9 },
        ] }));
        let Push::Events(events) = push else { panic!("{push:?}") };
        assert!(matches!(&events[0].event, Event::Conversation(c) if c.id == "c1"));
        assert_eq!((events[1].seq, events[1].kind(), events[1].conversation_id()), (8, "item.delta", Some("c1")));
        assert!(matches!(&events[1].event, Event::ItemDelta(d) if d.text == "hi" && d.item_id == "i"));
        // An item.start without its record's fields is kept whole, and says so.
        assert!(matches!(&events[2].event, Event::Unreadable { kind, .. } if kind == "item.start"));
        assert_eq!(events[2].conversation_id(), Some("c2"));
    }

    #[test]
    fn timeline_events_read_typed_with_their_lane_and_length() {
        let text = r#"{"type":"item.delta","conversationId":"c","itemId":"i","text":"é😀","seq":3,"context":{"turnId":"t","runId":"r","scope":"agent-1"}}"#;
        let event: SavedEvent = serde_json::from_str(text).unwrap();
        assert_eq!(event.scope(), "agent-1");
        assert_eq!(event.item_id(), Some("i"));
        // JSON.stringify(event).length: é is one unit, 😀 two.
        assert_eq!(event.json_len, text.chars().map(char::len_utf16).sum::<usize>());
        let start: SavedEvent = serde_json::from_value(json!({ "type": "item.start", "seq": 4, "item": {
            "id": "i", "conversationId": "c", "runId": "r", "kind": "tool", "title": "Read", "text": "", "status": "running",
            "provider": "codex", "activity": { "kind": "file.read", "files": [{ "path": "a.ts" }], "future": 1 }, "reactions": []
        } }))
        .unwrap();
        let Event::ItemStart(start) = &start.event else { panic!("{start:?}") };
        assert_eq!(start.item.activity.as_ref().unwrap().rest.get("future"), Some(&json!(1)));
        assert_eq!(start.item.rest.get("reactions"), Some(&json!([])));
        assert_eq!(serde_json::from_value::<SavedEvent>(json!({ "type": "turn.phase", "conversationId": "c", "turnId": "t", "phase": "waiting_for_agents", "seq": 5 })).unwrap().scope(), "root");
    }

    #[test]
    fn unknown_types_pass_through_and_broken_ones_say_so() {
        let canvas = json!({ "type": "canvas", "kind": "open", "artifactId": "a" });
        assert_eq!(Push::from_value(canvas.clone()), Push::Other { kind: "canvas".into(), value: canvas });
        let broken = Push::from_value(json!({ "type": "events", "events": [{ "type": "conversation", "conversation": { "id": 3 }, "seq": 1 }] }));
        assert!(matches!(&broken, Push::Unreadable { kind, .. } if kind == "events"), "{broken:?}");
        assert_eq!(broken.kind(), "events");
    }

    #[test]
    fn global_pushes_read_as_their_types() {
        let pulse = Push::from_value(json!({ "type": "bot.pulse", "conversationId": "b", "pulse": null }));
        assert_eq!(pulse, Push::BotPulse(BotPulseChange { conversation_id: "b".into(), pulse: None }));
        let style = Push::from_value(json!({ "type": "style", "kind": "activated", "id": "fume", "by": { "kind": "person" } }));
        assert!(matches!(style, Push::Style(StyleChange { ref id, by: StyleAuthor::Person, .. }) if id == "fume"));
        let workspace = Push::from_value(json!({ "type": "workspace", "workspace": {}, "revision": 4, "clientId": "w" }));
        assert!(matches!(workspace, Push::Workspace(WorkspaceChange { revision: 4, ref client_id, .. }) if client_id.as_deref() == Some("w")));
        let appearance = Push::from_value(json!({ "type": "appearance", "appearance": { "theme": "light" } }));
        assert!(matches!(appearance, Push::Appearance(ref a) if !a.is_dark(true)));
        assert_eq!(Push::from_json(r#"{"type":"reset"}"#), Push::Reset);
    }

    #[test]
    fn a_full_accounts_push_keeps_what_the_accounts_need() {
        // The accounts changed (one turned off, removed): the needs come with the change, and
        // only then (the core does not tell them again), so they are kept.
        let full = Push::from_value(json!({ "type": "accounts", "needs": {} }));
        assert_eq!(full, Push::Accounts { needs: Some(json!({})) });
        assert_eq!(full.kind(), "accounts");
        let one = Push::from_value(json!({ "type": "accounts", "needs": { "claude:work": "signin" } }));
        assert_eq!(one, Push::Accounts { needs: Some(json!({ "claude:work": "signin" })) });
        // An older core's push, with no needs: none, not an empty list that would clear them.
        assert_eq!(Push::from_value(json!({ "type": "accounts" })), Push::Accounts { needs: None });
        assert_eq!(Push::from_value(json!({ "type": "accounts", "needs": null })), Push::Accounts { needs: None });
        // The needs alone: passed whole, the accounts themselves did not change.
        let only = json!({ "type": "accounts", "needs": {}, "only": "needs" });
        assert_eq!(Push::from_value(only.clone()), Push::Other { kind: "accounts".into(), value: only });
    }
}
