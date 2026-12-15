//! Adapter for the authenticated helper socket. Construct a new adapter for
//! each socket generation. The callback correlates requestId on that socket.
use super::state::ComposerComputer;
use serde_json::{Value, json};
use std::collections::BTreeMap;
pub trait DraftStore {
    fn computer(&self) -> &ComposerComputer;
    fn command(&self, command: Value) -> Result<Value, String>;
    fn snapshot(&self) -> DraftUpdates;
    fn close_document(&self) {}
    fn accept_change(&self, _frame: &Value) -> bool { false }
    /// How many times this store wrote its file, where it can say (the native archive).
    fn writes(&self) -> Option<u64> { None }
    fn load(&self, key: &str) -> Result<Value, String> {
        self.command(json!({"op":"load","key":key}))
    }
    fn save(&self, key: &str, draft: Value, clears: u64, seq: u64) -> Result<Value, String> {
        self.command(json!({"op":"save","key":key,"draft":draft,"clears":clears,"seq":seq}))
    }
    fn begin(&self, key: &str, grant: &str, content: Value, clears: u64) -> Result<Value, String> {
        self.command(
            json!({"op":"begin","key":key,"grant":grant,"content":content,"clears":clears}),
        )
    }
    fn claim(&self, key: &str, grant: &str, id: &str) -> Result<Value, String> {
        self.command(json!({"op":"claim","key":key,"grant":grant,"attemptId":id}))
    }
    fn finish(&self, grant: &str, outcome: Value) -> Result<Value, String> {
        self.command(json!({"op":"finish","grant":grant,"outcome":outcome}))
    }
    fn forget(&self, key: &str, id: &str, restore: bool) -> Result<Value, String> {
        self.command(
            json!({"op":"forget","key":key,"attemptId":id,"to":if restore{"draft"}else{"nothing"}}),
        )
    }
}
/// A save's answer that did not keep the text it carried: refused (the store failed, or this
/// document does not hold it), out of step with the key's clear number, or too long to keep.
pub fn save_refused(answer: &Value) -> bool {
    ["failed", "stale", "tooLong", "notHolder"].iter().any(|k| answer[*k] == true)
}
/// The answer to an older save of a key than one the store already took from the same document
/// (`seq` not past the last): not written, and not about the text shown, which the newer save's
/// own answer speaks for.
pub fn superseded(answer: &Value) -> bool {
    answer["superseded"] == true
}
#[derive(Clone, Default)]
pub struct DraftUpdates {
    pub n: Option<u64>,
    pub senders: BTreeMap<String, String>,
}
impl DraftUpdates {
    pub fn take(&mut self, s: &Value) {
        let Some(n) = s["n"].as_u64() else { return };
        if self.n.is_some_and(|seen| seen >= n) {
            return;
        }
        self.n = Some(n);
        self.senders.clear();
        if s["state"] == "open" {
            if let Some(entries) = s["attempts"].as_object() {
                for (k, v) in entries {
                    if let Some(sender) = v["sender"].as_str() {
                        self.senders.insert(k.clone(), sender.into());
                    }
                }
            }
        }
    }
    pub fn owns(&self, key: &str, grant: &str, receipt: u64) -> bool {
        self.n.is_none_or(|n| n <= receipt) || self.senders.get(key).is_some_and(|s| s == grant)
    }
}
pub struct HelperDraftStore<F> {
    pub computer: ComposerComputer,
    pub exchange: F,
    pub updates: std::sync::Mutex<DraftUpdates>,
}
impl<F> HelperDraftStore<F> {
    pub fn new(computer: ComposerComputer, exchange: F) -> Self {
        Self {
            computer,
            exchange,
            updates: Default::default(),
        }
    }
    fn pin(&self) -> &str {
        match &self.computer {
            ComposerComputer::Local => crate::core::window().map_or("local", |w| w.key.as_str()),
            ComposerComputer::Paired(pin) => pin.as_str(),
        }
    }
    /// Revoke all outstanding grants as soon as the authenticated socket ends.
    pub fn closed(&self) {
        let mut updates = self.updates.lock().unwrap();
        updates.n = Some(u64::MAX);
        updates.senders.clear();
    }
    /// Call on the matching socket's reader before publishing a change to UI.
    pub fn changed(&self, frame: &Value) -> bool {
        if frame["type"] != "composer.drafts.changed" || frame["pin"] != self.pin() {
            return false;
        }
        let mut updates = self.updates.lock().unwrap();
        let seen = updates.n;
        updates.take(&frame["snapshot"]);
        updates.n != seen
    }
}
impl<F: Fn(Value) -> Result<Value, String>> DraftStore for HelperDraftStore<F> {
    fn close_document(&self) { self.closed(); }
    fn accept_change(&self, frame: &Value) -> bool { self.changed(frame) }
    fn computer(&self) -> &ComposerComputer {
        &self.computer
    }
    fn snapshot(&self) -> DraftUpdates {
        self.updates.lock().unwrap().clone()
    }
    fn command(&self, command: Value) -> Result<Value, String> {
        let pin = self.pin();
        let id = uuid::Uuid::new_v4().to_string();
        let reply = (self.exchange)(
            json!({"type":"composer.drafts","pin":pin,"requestId":id,"command":command}),
        )?;
        if reply["type"] != "composer.drafts.answer"
            || reply["pin"] != pin
            || reply["requestId"] != id
        {
            return Err(cadrega_i18n::t("shell.composer.unexpectedStorageResponse").into());
        }
        Ok(reply["answer"].clone())
    }
}
