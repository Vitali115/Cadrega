//! Voce & Chiamate 3.5: the calls of a chat as the core says them (packages/contracts/src/
//! voice-calls.ts). The card a call leaves in the timeline (`VoiceCallCard`, an `Item`'s
//! `call`), a call's state without its transcript (`VoiceCallState`), and the pushes that tell
//! a window of them (`voice.call.state`, `voice.call.ring`, `voice.call.transcript`).
//!
//! Read leniently, as types.rs reads a chat: an enum that grows keeps a value it does not know,
//! a field this crate does not model is kept in `extra`, and a card that does not read costs
//! the card, never its record.
use crate::{Call, Client};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value, json};

/// `RealtimeEngine`, and any engine newer than this crate as its name.
pub type RealtimeEngine = String;

/// The card a call leaves in its chat (`VoiceCallCard`): the Call Summary Pill.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallCardMeta {
    pub call_id: String,
    /// "chat", "linked", "bot" or "video".
    #[serde(default)]
    pub kind: String,
    /// "outgoing" or "incoming".
    #[serde(default)]
    pub direction: String,
    #[serde(default)]
    pub duration_ms: f64,
    /// "ended", "missed", "declined" or "failed".
    #[serde(default)]
    pub status: String,
    /// "none", "pending", "ready" or "unavailable".
    #[serde(default)]
    pub summary_status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// Wave 1 (`VoiceCallCard.title`, at most 120 characters): what the call was about, in a few
    /// words, written by the summarizer with the summary. The row says it before the length.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub engine: RealtimeEngine,
    #[serde(default)]
    pub voice: String,
    #[serde(default)]
    pub video_enabled: bool,
    #[serde(default)]
    pub entry_count: u64,
    #[serde(default)]
    pub started_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<f64>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// The words a call's row is named by when nothing better is known.
pub const CALL_FALLBACK_TITLE: &str = "Chat vocale";
/// How long a summary may be to name a row in its title's place.
const LABEL_CHARS: usize = 60;

impl CallCardMeta {
    /// What the call's row is named by (`item.call.title ?? "Chat vocale"`): its title; else,
    /// while there is none yet, the first line of a ready summary, cut short; else «Chat vocale».
    pub fn label(&self) -> String {
        if let Some(title) = self.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            return title.to_owned();
        }
        let summary = self.summary.as_deref().filter(|_| self.summary_status != "pending").and_then(|s| s.lines().map(str::trim).find(|l| !l.is_empty()));
        match summary {
            Some(line) if line.chars().count() > LABEL_CHARS => format!("{}…", line.chars().take(LABEL_CHARS - 1).collect::<String>().trim_end()),
            Some(line) => line.to_owned(),
            None => CALL_FALLBACK_TITLE.to_owned(),
        }
    }

    /// The compact row (`|||  Titolo · 00:34`): its label and its length; a call missed, refused
    /// or failed says only that.
    pub fn row_words(&self) -> String {
        if matches!(self.status.as_str(), "missed" | "declined" | "failed") {
            return self.status_words().to_owned();
        }
        format!("{} · {}", self.label(), self.duration_words())
    }

    /// A video call: its kind says so, or its video was on.
    pub fn is_video(&self) -> bool {
        self.kind == "video" || self.video_enabled
    }

    /// «12:04», «1:02:09»: the call's length as the pill says it.
    pub fn duration_words(&self) -> String {
        let total = (self.duration_ms.max(0.) / 1000.).round() as u64;
        let (h, m, s) = (total / 3600, (total / 60) % 60, total % 60);
        if h > 0 { format!("{h}:{m:02}:{s:02}") } else { format!("{m}:{s:02}") }
    }

    /// What the pill says of how the call ended.
    pub fn status_words(&self) -> &'static str {
        match self.status.as_str() {
            "missed" => "Chiamata persa",
            "declined" => "Chiamata rifiutata",
            "failed" => "Chiamata non riuscita",
            _ if self.is_video() => "Videochiamata terminata",
            _ => "Chiamata terminata",
        }
    }

    /// The summary line: the summary when ready, else what stands for it.
    pub fn summary_words(&self) -> String {
        match (self.summary_status.as_str(), self.summary.as_deref().map(str::trim).filter(|s| !s.is_empty())) {
            (_, Some(summary)) if self.summary_status != "pending" => summary.to_owned(),
            ("pending", _) => "Riepilogo in corso…".into(),
            ("unavailable", _) => "Non è disponibile un riepilogo per questa chiamata.".into(),
            (_, Some(summary)) => summary.to_owned(),
            _ => String::new(),
        }
    }
}

/// A card read leniently: one that does not read is no card, and its record reads all the same.
pub(crate) fn lenient_card<'de, D: Deserializer<'de>>(d: D) -> Result<Option<CallCardMeta>, D::Error> {
    let value = Option::<Value>::deserialize(d)?;
    Ok(value.and_then(|v| CallCardMeta::deserialize(v).ok()).filter(|c| !c.call_id.is_empty()))
}

/// A call as it stands (`VoiceCallState`: the record without its transcript).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceCallState {
    pub id: String,
    pub conversation_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_chat_id: Option<String>,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub direction: String,
    #[serde(default)]
    pub engine: RealtimeEngine,
    #[serde(default)]
    pub voice: String,
    #[serde(default)]
    pub video_enabled: bool,
    #[serde(default)]
    pub started_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<f64>,
    /// "ringing", "connecting", "live", "ending", "ended", "missed", "declined" or "failed".
    #[serde(default)]
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default)]
    pub summary_status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default)]
    pub entry_count: u64,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A line of a call's transcript (`VoiceTranscriptEntry`): who said it ("user", "assistant" or
/// "system") and what.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptEntry {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub at: f64,
    #[serde(default)]
    pub interrupted: bool,
    #[serde(default)]
    pub partial: bool,
}

impl TranscriptEntry {
    /// The person's line (drawn on the right).
    pub fn is_user(&self) -> bool {
        self.role == "user"
    }
}

/// `voice.call.get`'s answer (`VoiceCallRecord`), its transcript as a call's card shows it: the
/// person's and the voice's lines in their order, each read on its own, without what the system
/// noted, a partial line or an empty one.
pub fn read_call_entries(record: &Value) -> Vec<TranscriptEntry> {
    record
        .get("entries")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|v| TranscriptEntry::deserialize(v).ok())
        .filter(|e| matches!(e.role.as_str(), "user" | "assistant") && !e.partial && !e.text.trim().is_empty())
        .collect()
}

impl VoiceCallState {
    /// Still under way: ringing, connecting, live or ending.
    pub fn is_open(&self) -> bool {
        matches!(self.status.as_str(), "ringing" | "connecting" | "live" | "ending")
    }
}

/// A Bot calls the person (`voice.call.ring`).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceCallRing {
    pub call_id: String,
    pub conversation_id: String,
    #[serde(default)]
    pub bot_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bot_color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<bool>,
    #[serde(default)]
    pub at: f64,
}

/// What the core pushes of the calls (`VoiceCallPush`).
#[derive(Debug, Clone, PartialEq)]
pub enum VoiceCallPush {
    State(VoiceCallState),
    Ring(VoiceCallRing),
    /// A line of a call's transcript: the call's page reads it; the shell only knows it came.
    Transcript { call_id: String, conversation_id: String },
}

impl VoiceCallPush {
    /// The push a `type` and its body say, or none: not a call's, or not readable as one.
    pub fn read(kind: &str, value: &Value) -> Option<VoiceCallPush> {
        match kind {
            "voice.call.state" => VoiceCallState::deserialize(value.get("call")?).ok().map(VoiceCallPush::State),
            "voice.call.ring" => VoiceCallRing::deserialize(value).ok().map(VoiceCallPush::Ring),
            "voice.call.transcript" => Some(VoiceCallPush::Transcript {
                call_id: value.get("callId")?.as_str()?.to_owned(),
                conversation_id: value.get("conversationId")?.as_str()?.to_owned(),
            }),
            _ => None,
        }
    }

    /// The chat it is about.
    pub fn conversation_id(&self) -> &str {
        match self {
            VoiceCallPush::State(s) => &s.conversation_id,
            VoiceCallPush::Ring(r) => &r.conversation_id,
            VoiceCallPush::Transcript { conversation_id, .. } => conversation_id,
        }
    }
}

impl Client {
    /// `voice.call.list`: a chat's calls, the most recent first.
    pub fn voice_call_list(&self, conversation_id: &str, limit: u32) -> Call<Value> {
        self.call("voice.call.list", json!({ "conversationId": conversation_id, "limit": limit.clamp(1, 200) }))
    }

    /// `voice.call.get`: a call with its whole transcript (`VoiceCallRecord`).
    pub fn voice_call_get(&self, call_id: &str) -> Call<Value> {
        self.call("voice.call.get", json!({ "callId": call_id }))
    }

    /// `voice.call.end`.
    pub fn voice_call_end(&self, call_id: &str) -> Call<Value> {
        self.call("voice.call.end", json!({ "callId": call_id }))
    }

    /// `voice.call.decline`.
    pub fn voice_call_decline(&self, call_id: &str) -> Call<Value> {
        self.call("voice.call.decline", json!({ "callId": call_id }))
    }
}

/// `voice.call.list`'s answer read one call at a time.
pub fn read_call_list(value: &Value) -> Vec<VoiceCallState> {
    value.as_array().into_iter().flatten().filter_map(|v| VoiceCallState::deserialize(v).ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_card_reads_as_wave_one_writes_it_and_round_trips() {
        let raw = json!({ "callId": "c1", "kind": "video", "direction": "outgoing", "durationMs": 754_000, "status": "ended",
            "summaryStatus": "pending", "engine": "grok", "voice": "ara", "videoEnabled": true, "entryCount": 12, "startedAt": 1.0, "later": 1 });
        let card: CallCardMeta = serde_json::from_value(raw.clone()).unwrap();
        assert_eq!(card.duration_words(), "12:34");
        assert_eq!(card.status_words(), "Videochiamata terminata");
        assert_eq!(card.summary_words(), "Riepilogo in corso…");
        let back = serde_json::to_value(&card).unwrap();
        assert_eq!((back["later"].clone(), back["callId"].clone(), back["durationMs"].as_f64()), (json!(1), json!("c1"), Some(754_000.)), "unknown fields kept");
        let ready = CallCardMeta { summary_status: "ready".into(), summary: Some("Deciso il piano.".into()), duration_ms: 3_725_000., ..card };
        assert_eq!(ready.summary_words(), "Deciso il piano.");
        assert_eq!(ready.duration_words(), "1:02:05");
        let none = CallCardMeta { summary_status: "unavailable".into(), summary: None, status: "missed".into(), ..Default::default() };
        assert_eq!(none.status_words(), "Chiamata persa");
        assert!(none.summary_words().starts_with("Non è disponibile"));
    }

    /// Wave 1's `title` names the row; without one, a ready summary's first line, cut short;
    /// else «Chat vocale». A missed call says only that.
    #[test]
    fn a_calls_row_is_named_by_its_title_or_summary_and_says_its_length() {
        let card: CallCardMeta = serde_json::from_value(json!({ "callId": "k", "status": "ended", "durationMs": 34_000, "summaryStatus": "pending", "title": "  Korean it is  " })).unwrap();
        assert_eq!((card.label().as_str(), card.row_words().as_str()), ("Korean it is", "Korean it is · 0:34"));
        assert_eq!(serde_json::to_value(&card).unwrap()["title"], json!("  Korean it is  "));
        let untitled = CallCardMeta { title: None, summary_status: "ready".into(), summary: Some("\nCreated ciao.txt & conferma.txt on Desktop\nAltro".into()), duration_ms: 77_000., ..card.clone() };
        assert_eq!(untitled.row_words(), "Created ciao.txt & conferma.txt on Desktop · 1:17");
        let long = CallCardMeta { summary: Some("x".repeat(200)), ..untitled.clone() };
        assert!(long.label().ends_with('…') && long.label().chars().count() == 60);
        let pending = CallCardMeta { summary_status: "pending".into(), ..untitled.clone() };
        assert_eq!(pending.label(), CALL_FALLBACK_TITLE);
        let blank = CallCardMeta { title: Some(" ".into()), summary: None, ..card.clone() };
        assert_eq!(blank.row_words(), "Chat vocale · 0:34");
        assert_eq!(CallCardMeta { status: "missed".into(), ..card }.row_words(), "Chiamata persa");
        // No title at all (a card from before Wave 1): none, and nothing written for it.
        let old: CallCardMeta = serde_json::from_value(json!({ "callId": "k" })).unwrap();
        assert!(old.title.is_none() && serde_json::to_value(&old).unwrap().get("title").is_none());
    }

    /// `voice.call.get`'s transcript: the person's and the voice's lines in order, without the
    /// system's notes, partial or empty lines, nor entries that do not read.
    #[test]
    fn a_calls_transcript_reads_line_by_line() {
        let record = json!({ "id": "k", "conversationId": "a", "status": "ended", "title": "Demo", "entries": [
            { "id": "1", "role": "user", "text": "Adesso vai.", "at": 1 },
            { "id": "2", "role": "system", "text": "tool: end_call", "at": 2 },
            { "id": "3", "role": "assistant", "text": "Ok, parto.", "at": 3, "interrupted": true },
            { "id": "4", "role": "assistant", "text": "Ciao Vit", "at": 4, "partial": true },
            { "id": "5", "role": "user", "text": "   ", "at": 5 },
            "broken",
            { "id": "6", "role": "assistant", "text": "Ciao Vitali, a dopo.", "at": 6 },
        ] });
        let lines = read_call_entries(&record);
        assert_eq!(lines.iter().map(|e| (e.id.as_str(), e.is_user())).collect::<Vec<_>>(), [("1", true), ("3", false), ("6", false)]);
        assert!(lines[1].interrupted);
        assert!(read_call_entries(&json!({ "error": "x" })).is_empty());
        let state: VoiceCallState = serde_json::from_value(record).unwrap();
        assert_eq!(state.title.as_deref(), Some("Demo"));
    }

    #[test]
    fn the_calls_pushes_read_and_others_do_not() {
        let state = json!({ "type": "voice.call.state", "call": { "id": "c1", "conversationId": "a", "status": "live", "entryCount": 3 } });
        let Some(VoiceCallPush::State(s)) = VoiceCallPush::read("voice.call.state", &state) else { panic!() };
        assert!(s.is_open() && s.conversation_id == "a");
        let ring = json!({ "type": "voice.call.ring", "callId": "c2", "conversationId": "b", "botName": "Ada", "at": 5 });
        let Some(VoiceCallPush::Ring(r)) = VoiceCallPush::read("voice.call.ring", &ring) else { panic!() };
        assert_eq!((r.call_id.as_str(), r.bot_name.as_str()), ("c2", "Ada"));
        assert!(VoiceCallPush::read("voice.call.state", &json!({ "type": "voice.call.state" })).is_none());
        assert!(VoiceCallPush::read("usage", &json!({})).is_none());
        assert_eq!(read_call_list(&json!([{ "id": "x", "conversationId": "a" }, 3])).len(), 1);
    }
}
