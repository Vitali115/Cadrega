//! The window's common dialogs, natively (cx.css `.cx-dialog`): «Rinomina la chat»
//! (RenameDialog.tsx), «Rinomina Bot» and «Elimina» (bots/BotDialogs.tsx, BotPanel.tsx
//! `Confirm`), and the two the shell itself asks for: a confirmation (`confirm`) and what
//! went wrong (`error`). Plain data: the sheet draws it (view.rs), the window sends what it
//! decides to the core (mod.rs).
use crate::kit::confirm;
use cadrega_core_client::Conversation;
use serde_json::{Value, json};

/// The button that confirms: plain (`is-primary`) or one that destroys (`is-danger`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Tone {
    Primary,
    Danger,
}

/// A request to this Mac's core, sent when the dialog is confirmed.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Call {
    pub method: String,
    pub params: Value,
}

/// What confirming does.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Act {
    /// The field's text as the chat's title (`conversation.rename`).
    Rename { conversation: String, was: String },
    /// The field's text as the Bot's name (`bot.update`).
    BotRename { conversation: String, was: String },
    /// A request as it is given (`bot.delete`, a `confirm` layer's own), or none.
    Call(Option<Call>),
    /// Nothing: the dialog only tells (`error`).
    Dismiss,
}

/// A single line the person edits, selected whole as the dialog opens.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Field {
    /// What a screen reader calls it (`aria-label`).
    pub label: String,
    pub value: String,
    /// `maxLength`, in characters.
    pub max: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Dialog {
    pub title: String,
    pub body: Option<String>,
    pub field: Option<Field>,
    /// «Annulla»; none for a dialog that only tells.
    pub cancel: Option<String>,
    pub action: String,
    /// What the action says while its request is on its way.
    pub busy_action: Option<String>,
    pub tone: Tone,
    pub act: Act,
    /// The request is on its way: nothing is pressed, Escape does nothing.
    pub busy: bool,
    /// What the core answered when it refused, under the field or the body.
    pub error: Option<String>,
}

/// The dialog's width and margin and its buttons: the confirmation sheet's own (kit/confirm.rs),
/// so a dialog in the middle of the window and a confirmation over the composer are one sheet.
/// Its field is cx.css's.
pub(crate) const WIDTH: f32 = confirm::WIDTH;
pub(crate) const PADDING: f32 = confirm::PAD;
pub(crate) const FIELD: f32 = 36.;
pub(crate) const BUTTON: f32 = confirm::ACTION;

impl Dialog {
    fn new(title: impl Into<String>, action: &str, tone: Tone, act: Act) -> Self {
        Self { title: title.into(), body: None, field: None, cancel: Some(cadrega_i18n::t("common.cancel").into()), action: action.into(), busy_action: None, tone, act, busy: false, error: None }
    }

    /// «Rinomina la chat» (RenameDialog.tsx).
    pub(crate) fn rename(chat: &Conversation) -> Self {
        Self {
            field: Some(Field { label: cadrega_i18n::t("shell.header.chatTitle").into(), value: chat.title.clone(), max: 200 }),
            ..Self::new(cadrega_i18n::t("shell.dialog.renameChat"), cadrega_i18n::t("common.save"), Tone::Primary, Act::Rename { conversation: chat.id.clone(), was: chat.title.clone() })
        }
    }

    /// «Rinomina Bot», or «Rinomina chat» for a group (BotDialogs.tsx `RenameBot`).
    pub(crate) fn bot_rename(chat: &Conversation) -> Option<Self> {
        let bot = chat.bot.as_ref()?;
        let group = chat.group.is_some();
        let name = if bot.name.is_empty() { chat.title.clone() } else { bot.name.clone() };
        Some(Self {
            field: Some(Field { label: if group { cadrega_i18n::t("shell.dialog.groupName") } else { cadrega_i18n::t("shell.dialog.botName") }.into(), value: name, max: 160 }),
            ..Self::new(if group { cadrega_i18n::t("shell.sidebar.renameChat") } else { cadrega_i18n::t("shell.sidebar.renameBot") }, cadrega_i18n::t("common.save"), Tone::Primary, Act::BotRename { conversation: chat.id.clone(), was: bot.name.clone() })
        })
    }

    /// «Elimina» (BotDialogs.tsx `DeleteBot`).
    pub(crate) fn bot_delete(chat: &Conversation) -> Option<Self> {
        let bot = chat.bot.as_ref()?;
        let name = if bot.name.is_empty() { &chat.title } else { &bot.name };
        let body = if chat.group.is_some() {
            cadrega_i18n::t("shell.dialog.theBotsInThisGroup")
        } else {
            cadrega_i18n::t("shell.dialog.youCanRestoreThisBot")
        };
        let call = Call { method: "bot.delete".into(), params: json!({ "conversationId": chat.id }) };
        Some(Self { body: Some(body.into()), busy_action: Some(cadrega_i18n::t("shell.dialog.deleting").into()), ..Self::new(cadrega_i18n::tf("shell.dialog.delete", &[("name", &(name).to_string())]), cadrega_i18n::t("common.delete"), Tone::Danger, Act::Call(Some(call))) })
    }

    /// Presentation of a shell confirmation. Executable actions never come from JSON.
    pub(crate) fn confirm(args: &Value) -> Option<Self> {
        let title = args["title"].as_str().filter(|t| !t.is_empty())?;
        let tone = if args["danger"].as_bool().unwrap_or(false) { Tone::Danger } else { Tone::Primary };
        Some(Self {
            body: args["body"].as_str().map(str::to_string),
            cancel: Some(args["cancel"].as_str().unwrap_or(cadrega_i18n::t("common.cancel")).into()),
            ..Self::new(title, args["action"].as_str().unwrap_or(cadrega_i18n::t("shell.dialog.confirm")), tone, Act::Call(None))
        })
    }

    /// What went wrong: `{title?, message}` (or `detail`). One button, which Invio and Esc both press.
    pub(crate) fn error(args: &Value) -> Self {
        let message = args["message"].as_str().or_else(|| args["detail"].as_str()).filter(|m| !m.is_empty());
        Self { body: message.map(str::to_string), cancel: None, ..Self::new(args["title"].as_str().filter(|t| !t.is_empty()).unwrap_or(cadrega_i18n::t("shell.dialog.somethingWentWrong")), "OK", Tone::Primary, Act::Dismiss) }
    }

    /// What the core refused, in place of the dialog that asked it (a deletion: nothing to edit).
    pub(crate) fn failed(message: &str) -> Self {
        Self::error(&json!({ "title": cadrega_i18n::t("shell.dialog.actionFailed"), "message": message }))
    }

    /// The signal beside the title, as the confirmation sheet draws it (kit/confirm.rs): none
    /// over a field (a form, not a confirmation); amber where the dialog tells what went wrong;
    /// red where confirming destroys (the bin for a deletion); neutral for a plain choice.
    pub(crate) fn signal(&self) -> Option<(confirm::Tone, &'static str)> {
        if self.field.is_some() {
            return None;
        }
        Some(match (&self.act, self.tone) {
            (Act::Dismiss, _) => (confirm::Tone::Caution, "alert"),
            (Act::Call(Some(call)), Tone::Danger) if call.method.ends_with(".delete") => (confirm::Tone::Danger, "trash"),
            (_, Tone::Danger) => (confirm::Tone::Danger, "alert"),
            _ => (confirm::Tone::Neutral, "info"),
        })
    }

    /// The action's words now.
    pub(crate) fn action_label(&self) -> &str {
        match (&self.busy_action, self.busy) {
            (Some(busy), true) => busy,
            _ => &self.action,
        }
    }

    /// Whether the action can be pressed with this text in the field: not while busy, nor with
    /// a field left empty.
    pub(crate) fn can_confirm(&self, text: &str) -> bool {
        !self.busy && (self.field.is_none() || !text.trim().is_empty())
    }

    /// Whether the dialog can be let go (Esc, «Annulla», a press beside it): not while busy.
    pub(crate) fn can_cancel(&self) -> bool {
        !self.busy
    }

    /// What confirming with this text in the field does (`save`): a request to send, or the
    /// dialog simply closed (nothing changed, nothing to ask).
    pub(crate) fn decide(&self, text: &str) -> Decision {
        if !self.can_confirm(text) {
            return Decision::Nothing;
        }
        let value = text.trim();
        match &self.act {
            Act::Rename { conversation, was } => {
                if value == was {
                    Decision::Close
                } else {
                    Decision::Send(Call { method: "conversation.rename".into(), params: json!({ "conversationId": conversation, "title": value }) })
                }
            }
            Act::BotRename { conversation, was } => {
                if value == was {
                    Decision::Close
                } else {
                    Decision::Send(Call { method: "bot.update".into(), params: json!({ "conversationId": conversation, "patch": { "name": value } }) })
                }
            }
            Act::Call(Some(call)) => Decision::Send(call.clone()),
            Act::Call(None) | Act::Dismiss => Decision::Close,
        }
    }

    /// The field's text cut to its `maxLength`, in characters.
    pub(crate) fn limited(&self, text: &str) -> Option<String> {
        let max = self.field.as_ref()?.max;
        (text.chars().count() > max).then(|| text.chars().take(max).collect())
    }
}

/// What a confirmation comes to.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Decision {
    /// Not now: busy, or the field is empty.
    Nothing,
    Close,
    Send(Call),
}

/// The dialog a layer of this kind opens, from the chats this Mac's core tells: none for a
/// chat it does not have (the page's dialog lets go of a chat it cannot find), or a Bot's
/// dialog on a chat that is no Bot.
pub(crate) fn of(kind: &str, args: &Value, chats: &[Conversation]) -> Option<Dialog> {
    let chat = || {
        let id = args["conversationId"].as_str()?;
        chats.iter().find(|c| c.id == id)
    };
    match kind {
        "rename" => Some(Dialog::rename(chat()?)),
        "bot.rename" => Dialog::bot_rename(chat()?),
        "bot.delete" => Dialog::bot_delete(chat()?),
        "confirm" => Dialog::confirm(args),
        "error" => Some(Dialog::error(args)),
        _ => None,
    }
}
