use super::{client::ComposerPort, drafts::DraftStore};
use cadrega_core_client::{Error, composer::*};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum AttemptMode {
    Queue,
    NextTurn,
    Steer,
}
/// «Nuovo worktree» armed on the new chat's tray: the core makes a Cadrega worktree for the chat
/// as it creates it (`conversation.create`'s `worktree`), from a local branch or, with none
/// chosen, from the project's HEAD. Nothing is made before the first message is sent.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeLaunch {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_branch: Option<String>,
}
impl WorktreeLaunch {
    /// As the core's contract writes it (`WorktreeRequest`: `{}` or `{"baseBranch": …}`).
    pub fn request(&self) -> cadrega_core_client::WorktreeRequest {
        cadrega_core_client::WorktreeRequest { base_branch: self.base_branch.clone() }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttemptContent {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub modes: Vec<TurnMode>,
    pub text: String,
    pub attachments: Vec<Attachment>,
    #[serde(default)]
    pub chats: Vec<ChatReference>,
    /// Artefatti v3: the artifacts attached; an attempt recorded before them has none.
    #[serde(default, deserialize_with = "cadrega_core_client::artifacts::read_artifacts", skip_serializing_if = "Vec::is_empty")]
    pub artifacts: Vec<cadrega_core_client::ArtifactRef>,
    pub selection: ModelSelection,
    pub mode: AttemptMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_run_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub permissions: std::collections::BTreeMap<String, PermissionMode>,
    pub computer: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub projectless: bool,
    /// The new chat works in a worktree of its own, made with it; an attempt recorded before
    /// worktrees has none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<WorktreeLaunch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
}
impl AttemptContent {
    pub fn message(&self) -> Message {
        Message {
            modes: self.modes.clone(),
            text: self.text.clone(),
            attachments: self.attachments.iter().map(|a| a.id.clone()).collect(),
            chats: self
                .chats
                .iter()
                .map(|c| {
                    if c.computer.is_some() {
                        AttachedChat::Remote(c.clone())
                    } else {
                        AttachedChat::Local(c.id.clone())
                    }
                })
                .collect(),
            artifacts: self.artifacts.clone(),
            selection: self.selection.clone(),
            reply_to: self.reply_to.clone(),
        }
    }
}
fn failure(e: &Error) -> Value {
    match e {
        Error::Busy(_) | Error::Http { status: 503, .. } => {
            json!({"kind":"unknown","received":"no"})
        }
        Error::Http {
            status: 400..=499, ..
        }
        | Error::Conflict { .. }
        | Error::Unauthorized
        | Error::Rejected(_)
        | Error::TooLarge(_)
        | Error::Forbidden(_) => json!({"kind":"refused","reason":e.to_string()}),
        _ => json!({"kind":"unknown","received":"unknown"}),
    }
}
/// Only a positive arbiter receipt may enter the wire. Recheck ownership
/// before every step, including the observation after a revision refusal.
pub fn run_held(
    port: &dyn ComposerPort,
    store: &dyn DraftStore,
    key: &str,
    grant: &str,
    receipt: &Value,
    permission_held: bool,
    skip_question: Option<&Value>,
) -> Result<Value, String> {
    if port.computer() != store.computer()
        || receipt["yours"] != true
    {
        return Err(cadrega_i18n::t("shell.composer.grantNotAssigned").into());
    }
    let n = receipt["n"].as_u64().ok_or(cadrega_i18n::t("shell.composer.missingGrantNumber"))?;
    let record = &receipt["attempt"];
    let content: AttemptContent =
        serde_json::from_value(record["content"].clone()).map_err(|e| e.to_string())?;
    let id = record["ids"]["queueId"]
        .as_str()
        .ok_or(cadrega_i18n::t("shell.composer.missingMessageID"))?;
    let owns = || store.snapshot().owns(key, grant, n);
    let request = |method: &str, params: Value| {
        if !owns() {
            Err(Error::Closed)
        } else {
            port.request(method, params)
        }
    };
    let mut destination = None;
    let mut attempt = || -> Result<Value, Error> {
        if permission_held {
            return Ok(json!({"kind":"notStarted","reason":"permission"}));
        }
        if let Some(skip) = skip_question {
            request("approval.resolve", skip.clone())?;
        }
        let launcher = content.conversation_id.is_none();
        let chat = if let Some(c) = &content.conversation_id {
            c.clone()
        } else {
            let launch = record["ids"]["launchId"]
                .as_str()
                .ok_or_else(|| Error::Decode("launchId".into()))?;
            let mut p = json!({"provider":content.selection.provider,"selection":content.selection,"launchId":launch});
            if let Some(a) = &content.selection.provider_instance_id {
                p["providerInstanceId"] = json!(a)
            }
            if !port.capabilities().is_paired && !content.permissions.is_empty() {
                p["permissions"] = json!(content.permissions);
            }
            if content.projectless {
                p["projectless"] = json!(true);
                p["nameHint"] = json!(content.text)
            } else {
                p["cwd"] = json!(content.cwd);
                // A worktree of the project for this chat alone: the core names its branch
                // `cadrega/<slug>` after the first message.
                if let Some(worktree) = &content.worktree {
                    p["worktree"] = json!(worktree.request());
                    p["nameHint"] = json!(content.text)
                }
            }
            request("conversation.create", p)?["id"]
                .as_str()
                .ok_or_else(|| Error::Decode("conversationId".into()))?
                .into()
        };
        destination = Some(chat.clone());
        let mut p = json!(content.message());
        p["conversationId"] = json!(chat);
        p["id"] = json!(id);
        let add = || request("queue.add", p.clone());
        let mut row = add()?;
        if row["state"] == "queued" && content.mode != AttemptMode::Queue {
            let mut params = json!({"conversationId":chat,"id":id,"revision":row["revision"],"mode":content.mode});
            if let Some(run) = &content.expected_run_id {
                params["expectedRunId"] = json!(run);
            }
            row = match request("queue.send", params) {
                Ok(r) => r,
                Err(e) if failure(&e)["kind"] == "refused" => add()?,
                Err(e) => return Err(e),
            }
        }
        Ok(match row["state"].as_str() {
            Some("sent") => json!({"kind":"done"}),
            Some("queued") if !launcher || content.mode == AttemptMode::Queue => {
                json!({"kind":"done"})
            }
            Some(kind @ ("queued" | "sending" | "uncertain")) => {
                json!({"kind":kind,"error":row["error"]})
            }
            Some("removed") => json!({"kind":"refused","reason":"removed"}),
            _ => return Err(Error::Decode(cadrega_i18n::t("shell.composer.unknownQueueStatus").into())),
        })
    };
    let mut outcome = attempt().unwrap_or_else(|e| failure(&e));
    if !owns() {
        return Err(cadrega_i18n::t("shell.composer.grantRevoked").into());
    }
    let recorded = store.finish(grant, outcome.clone())?;
    if let Some(reason) = recorded["refused"].as_str() {
        return Err(reason.into());
    }
    if recorded["ok"] != true {
        return Err(cadrega_i18n::t("shell.composer.missingSaveConfirmation").into());
    }
    if outcome["kind"] == "done" {
        outcome["conversationId"] = json!(destination)
    }
    Ok(outcome)
}
