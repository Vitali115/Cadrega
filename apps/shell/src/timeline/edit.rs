//! A person's message edited in place, drawn natively. The web build mounts the real Composer
//! in a page of its own (`EditIsland.tsx`, `/?surface=island&kind=edit`); the native timeline
//! draws its own editor where the bubble was instead (shell/native_islands.rs), on the
//! composer's own multiline field (composer/editor), and opens no page for it.
//!
//! What stays as the web has it: the editor opens with the message's text, keeps the files and
//! chats it carried, ↵ (or ⌘↵) sends the text as a new message of the chat (`run.start` while
//! the chat rests; `queue.add` while it works, after the turn under way, as Composer.tsx's edit
//! path does), ⇧↵ starts a new line, Esc and a press outside it close it as it was. The list
//! pins it where the bubble was (islands.rs `Edit`, `pinned`), its height told by generation
//! of its width as the page told it.
//!
//! This module is what can be said without a window: the draft a record opens, the request a
//! submit makes, and the card's geometry.
use cadrega_core_client::Item;
use serde_json::{Value, json};

/// The card's geometry (`.user-turn.is-editing` and `.chat-composer.message-editor`): the
/// turn's 12 px above it, its 18 px corners, the composer's field (18 px on 26), at most eight
/// lines before it scrolls (Composer.tsx `EDIT_MAX_HEIGHT`, 224 with the field's padding), and a
/// row for its two buttons and what it says.
pub const TOP: f32 = 12.;
pub const RADIUS: f32 = 18.;
pub const PAD_X: f32 = 16.;
pub const PAD_TOP: f32 = 12.;
pub const PAD_BOTTOM: f32 = 10.;
pub const FIELD_SIZE: f32 = 18.;
pub const LINE: f32 = 26.;
pub const MAX_LINES: usize = 8;
pub const GAP: f32 = 8.;
pub const BAR: f32 = 30.;

/// The field's most: eight lines.
pub fn field_max() -> f32 {
    LINE * MAX_LINES as f32
}

/// The height the list keeps for the editor (what its page told): the turn's 12 px above the
/// card, the card round a field `field` tall (one line at least, eight at most) and its row.
pub fn told_height(field: f32) -> f32 {
    TOP + card_height(field)
}

pub fn card_height(field: f32) -> f32 {
    PAD_TOP + field.clamp(LINE, field_max()) + GAP + BAR + PAD_BOTTOM
}

/// The field's width in a card `width` wide.
pub fn field_width(width: f32) -> f32 {
    (width - 2. * PAD_X).max(1.)
}

/// What the editor opens with: the message's text, and what it carried, kept as it was.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct EditDraft {
    pub text: String,
    /// The files' ids (the core's attachments, UUIDs) and names.
    pub attachments: Vec<(String, String)>,
    /// The chats attached, as a message sends them (`attachedChatOf`): a chat of this
    /// Computer by its id, one of another Computer whole.
    pub chats: Vec<Value>,
    /// The artifacts attached (Artefatti v3), sent again as they came (EditIsland.tsx).
    pub artifacts: Vec<cadrega_core_client::ArtifactRef>,
    /// The record keeps only its text's tail (`Item::text`, 32,768 UTF-16 units of `length`
    /// code points): what the editor opens with is not the whole message.
    pub cut: bool,
}

impl EditDraft {
    /// What it carries besides its text, said in the card's row (empty when nothing).
    pub fn carried(&self) -> String {
        let files = match self.attachments.len() {
            0 => None,
            1 => Some(cadrega_i18n::t("shell.timeline.1Attachment").to_string()),
            n => Some(cadrega_i18n::tf("shell.timeline.attachments", &[("n", &(n).to_string())])),
        };
        let chats = match self.chats.len() {
            0 => None,
            1 => Some(cadrega_i18n::t("shell.timeline.1Chat").to_string()),
            n => Some(cadrega_i18n::tf("shell.timeline.chats", &[("n", &(n).to_string())])),
        };
        let artifacts = match self.artifacts.len() {
            0 => None,
            1 => Some(cadrega_i18n::t("shell.timeline.1Artifact").to_string()),
            n => Some(cadrega_i18n::tf("shell.timeline.artifacts", &[("n", &(n).to_string())])),
        };
        [files, chats, artifacts].into_iter().flatten().collect::<Vec<_>>().join(" · ")
    }
}

/// A record's draft: its text, its files and chats.
pub fn draft_of(item: &Item) -> EditDraft {
    let attachments = item
        .attachments
        .iter()
        .flatten()
        .filter_map(|a| {
            let id = a.get("id")?.as_str()?.to_string();
            let name = a.get("name").and_then(Value::as_str).unwrap_or("").to_string();
            Some((id, name))
        })
        .collect();
    let chats = item.rest.get("chats").and_then(Value::as_array).map(|c| c.iter().filter_map(attached_chat).collect()).unwrap_or_default();
    let artifacts = cadrega_core_client::artifacts::artifacts_of(item.rest.get("artifacts").unwrap_or(&Value::Null));
    let units = item.text.encode_utf16().count() as u64;
    let points = item.text.chars().count() as u64;
    EditDraft { text: item.text.clone(), attachments, chats, artifacts, cut: item.length > points && units >= 32_768 }
}

/// A chat reference as a message sends it again (chat-references.ts `attachedChatOf`): a chat
/// of another Computer whole (its id, title and Computer), one of this Computer by its id.
pub fn attached_chat(reference: &Value) -> Option<Value> {
    if let Some(id) = reference.as_str() {
        return Some(json!(id));
    }
    let id = reference.get("id")?.as_str()?;
    match reference.get("computer").filter(|c| c.is_object()) {
        Some(computer) => Some(json!({
            "id": id,
            "title": reference.get("title").and_then(Value::as_str).unwrap_or(""),
            "computer": { "pin": computer.get("pin")?, "name": computer.get("name").and_then(Value::as_str).unwrap_or("") },
        })),
        None => Some(json!(id)),
    }
}

/// Why a submit makes no request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// Nothing to send: no text, no file, no chat (the round button disabled in the web).
    Empty,
    /// The chat works and its message waits in its queue, which takes a model: none is known.
    NoModel,
}

impl Refused {
    pub fn says(self) -> &'static str {
        match self {
            Refused::Empty => cadrega_i18n::t("shell.timeline.messageIsEmpty"),
            Refused::NoModel => cadrega_i18n::t("shell.timeline.noModelAvailableToQueue"),
        }
    }
}

/// The core call a submitted edit makes, as Composer.tsx sends an edit: while the chat rests,
/// `run.start` (an existing chat runs on its own model, so no selection); while it works,
/// `queue.add` with the composer's model and an id of its own, the message waiting for the
/// turn under way to end. The text goes as the person left it (the core trims it).
pub fn submit_request(chat: &str, draft: &EditDraft, text: &str, running: bool, selection: Option<Value>, id: &str) -> Result<(&'static str, Value), Refused> {
    if text.trim().is_empty() && draft.attachments.is_empty() && draft.chats.is_empty() && draft.artifacts.is_empty() {
        return Err(Refused::Empty);
    }
    let attachments: Vec<&str> = draft.attachments.iter().map(|(id, _)| id.as_str()).collect();
    let mut params = json!({ "conversationId": chat, "text": text, "attachments": attachments });
    if !draft.chats.is_empty() {
        params["chats"] = json!(draft.chats);
    }
    if !draft.artifacts.is_empty() {
        params["artifacts"] = json!(draft.artifacts);
    }
    if !running {
        return Ok(("run.start", params));
    }
    let selection = selection.ok_or(Refused::NoModel)?;
    params["id"] = json!(id);
    params["selection"] = selection;
    Ok(("queue.add", params))
}

/// The model a queued message is sent with when the composer has none to say: the chat's own,
/// as it runs (the provider of the turn under way first).
pub fn selection_of(conversation: &cadrega_core_client::Conversation) -> Value {
    let mut s = json!({
        "provider": conversation.running_provider.unwrap_or(conversation.provider),
        "model": conversation.model,
        "effort": conversation.effort.clone().unwrap_or_default(),
        "fast": conversation.fast.unwrap_or(false),
    });
    if let Some(instance) = conversation.running_provider_instance_id.as_ref().or(conversation.provider_instance_id.as_ref()) {
        s["providerInstanceId"] = json!(instance);
    }
    s
}

/// What the card's row says, its left: the error of a send that failed, else what is sending,
/// else what the message carries (kept), else the keys.
pub fn status_line(draft: &EditDraft, sending: bool, error: Option<&str>) -> (String, Status) {
    if let Some(e) = error {
        return (e.to_string(), Status::Error);
    }
    if sending {
        return (cadrega_i18n::t("shell.timeline.sending").into(), Status::Busy);
    }
    let carried = draft.carried();
    if !carried.is_empty() {
        return (cadrega_i18n::tf("shell.timeline.stayWithTheMessage", &[("carried", &(carried).to_string())]), Status::Note);
    }
    if draft.cut {
        return (cadrega_i18n::t("shell.timeline.onlyTheEndOfThe").into(), Status::Note);
    }
    (cadrega_i18n::t("shell.timeline.sendNewLineEscCancel").into(), Status::Keys)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Keys,
    Note,
    Busy,
    Error,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(v: Value) -> Item {
        let mut base = json!({ "id": "m", "conversationId": "c", "runId": "r", "kind": "user", "status": "completed", "text": "" });
        for (k, x) in v.as_object().unwrap() {
            base[k] = x.clone();
        }
        serde_json::from_value(base).unwrap()
    }

    #[test]
    fn a_record_opens_with_its_text_files_and_chats() {
        let it = item(json!({
            "text": "ciao\nmondo",
            "length": 10,
            "attachments": [{ "id": "a1", "name": "foto.png", "size": 3, "type": "image/png" }, { "name": "senza id" }],
            "chats": [{ "id": "x", "title": "Una" }, { "id": "y", "title": "Altrove", "computer": { "pin": "P", "name": "Studio" } }, "z"],
        }));
        let d = draft_of(&it);
        assert_eq!(d.text, "ciao\nmondo");
        assert_eq!(d.attachments, vec![("a1".to_string(), "foto.png".to_string())]);
        assert_eq!(d.chats, vec![json!("x"), json!({ "id": "y", "title": "Altrove", "computer": { "pin": "P", "name": "Studio" } }), json!("z")]);
        assert!(!d.cut);
        assert_eq!(d.carried(), "1 allegato · 3 chat");
    }

    /// Artefatti v3: the artifacts a message carried open with it, and go again as they came;
    /// alone they are something to send.
    #[test]
    fn a_record_keeps_its_artifacts_and_sends_them_again() {
        let page = json!({ "kind": "page", "id": "p1", "title": "Note" });
        let it = item(json!({ "text": "", "length": 0, "artifacts": [page, { "kind": "nope" }] }));
        let d = draft_of(&it);
        assert_eq!(d.artifacts.iter().map(|a| a.key()).collect::<Vec<_>>(), ["page:p1"]);
        assert_eq!(d.carried(), "1 artefatto");
        let (method, p) = submit_request("c", &d, "", false, None, "i").unwrap();
        assert_eq!((method, p["artifacts"].clone()), ("run.start", json!([page])));
        let plain = draft_of(&item(json!({ "text": "a", "length": 1 })));
        assert!(submit_request("c", &plain, "a", false, None, "i").unwrap().1.get("artifacts").is_none());
    }

    #[test]
    fn a_long_record_says_its_text_is_only_its_tail() {
        let tail = "x".repeat(32_768);
        let d = draft_of(&item(json!({ "text": tail, "length": 40_000 })));
        assert!(d.cut);
        assert_eq!(status_line(&d, false, None).0, "Solo la parte finale del messaggio");
    }

    #[test]
    fn a_resting_chat_starts_a_turn_and_a_working_one_queues_with_a_model() {
        let d = EditDraft { text: "a".into(), attachments: vec![("f".into(), "f.txt".into())], chats: vec![json!("k")], cut: false, artifacts: vec![] };
        let (method, p) = submit_request("c", &d, "nuovo testo", false, None, "id-1").unwrap();
        assert_eq!(method, "run.start");
        assert_eq!(p, json!({ "conversationId": "c", "text": "nuovo testo", "attachments": ["f"], "chats": ["k"] }));
        assert_eq!(submit_request("c", &d, "x", true, None, "id-1"), Err(Refused::NoModel));
        let sel = json!({ "provider": "codex", "model": "m", "effort": "", "fast": false });
        let (method, p) = submit_request("c", &d, "x", true, Some(sel.clone()), "id-1").unwrap();
        assert_eq!(method, "queue.add");
        assert_eq!(p["id"], "id-1");
        assert_eq!(p["selection"], sel);
        assert_eq!(p["conversationId"], "c");
    }

    #[test]
    fn nothing_to_send_is_refused_but_files_alone_go() {
        let empty = EditDraft::default();
        assert_eq!(submit_request("c", &empty, "  \n", false, None, "i"), Err(Refused::Empty));
        let files = EditDraft { attachments: vec![("f".into(), String::new())], ..Default::default() };
        let (_, p) = submit_request("c", &files, "", false, None, "i").unwrap();
        assert_eq!(p["attachments"], json!(["f"]));
        assert!(p.get("chats").is_none());
    }

    #[test]
    fn the_card_grows_with_its_field_up_to_eight_lines() {
        assert_eq!(card_height(0.), PAD_TOP + LINE + GAP + BAR + PAD_BOTTOM);
        assert_eq!(card_height(3. * LINE), PAD_TOP + 3. * LINE + GAP + BAR + PAD_BOTTOM);
        assert_eq!(card_height(40. * LINE), card_height(field_max()));
        assert_eq!(told_height(LINE), TOP + card_height(LINE));
        assert_eq!(field_width(400.), 400. - 2. * PAD_X);
    }

    #[test]
    fn its_row_says_an_error_then_sending_then_what_it_keeps_then_the_keys() {
        let d = EditDraft::default();
        assert_eq!(status_line(&d, false, None), ("↵ invia · ⇧↵ a capo · Esc annulla".into(), Status::Keys));
        assert_eq!(status_line(&d, true, None).1, Status::Busy);
        assert_eq!(status_line(&d, true, Some("no")), ("no".into(), Status::Error));
        let kept = EditDraft { chats: vec![json!("a"), json!("b")], ..Default::default() };
        assert_eq!(status_line(&kept, false, None), ("2 chat restano col messaggio".into(), Status::Note));
    }
}
