use super::state::ComposerComputer;
use cadrega_core_client::{
    Client, Endpoint, Error, EventStream, Events, UploadCancel, composer::Attachment,
};
use serde_json::Value;
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ComposerCapabilities {
    pub can_stash: bool,
    pub can_attach_chat_ref: bool,
    pub can_refresh_models: bool,
    pub can_list_accounts: bool,
    pub is_paired: bool,
}

/// Commands and file transfer run on the effect worker. A port is never rebound.
pub trait ComposerPort {
    fn computer(&self) -> &ComposerComputer;
    fn capabilities(&self) -> ComposerCapabilities {
        let local = matches!(self.computer(), ComposerComputer::Local) && crate::core::window().is_none();
        ComposerCapabilities {
            can_stash: local,
            can_attach_chat_ref: local,
            can_refresh_models: local,
            can_list_accounts: local,
            is_paired: !local,
        }
    }
    fn request(&self, method: &str, params: Value) -> Result<Value, Error>;
    fn bootstrap(&self) -> Result<cadrega_core_client::Bootstrap, Error> {
        decode(self.request("bootstrap", json!({}))?)
    }
    fn models(&self, refresh: bool) -> Result<cadrega_core_client::ModelCatalog, Error> {
        if refresh && !self.capabilities().can_refresh_models {
            return Err(Error::Rejected(
                cadrega_i18n::t("shell.composer.updateModelsOnTheirHost").into(),
            ));
        }
        decode(self.request("models.list", json!({"refresh":refresh}))?)
    }
    fn loadout(&self) -> Result<Option<cadrega_core_client::composer::Loadout>, Error> {
        decode(self.request("loadout.get", json!({}))?)
    }
    fn footer_page(&self, chat: &str) -> Result<cadrega_core_client::Page, Error> {
        decode(self.request(
            "timeline.page",
            json!({"conversationId":chat,"scope":"root","limit":1}),
        )?)
    }
    fn executions(
        &self,
        chat: &str,
    ) -> Result<Vec<cadrega_core_client::composer::ExecutionSummary>, Error> {
        decode(self.request("executions.list", json!({"conversationId":chat}))?)
    }
    fn subscribe(&self, chat: &str) -> (EventStream, Events);
    fn inline(&self, id: &str, image: &[u8], mime: &str) -> Result<(), Error>;
    fn upload(&self, path: &Path, mime: &str, cancel: &UploadCancel) -> Result<Attachment, Error>;
}
pub struct CoreComposerPort {
    computer: ComposerComputer,
    core: Client,
}
impl CoreComposerPort {
    pub(crate) fn client(&self) -> Client { self.core.clone() }
    pub(crate) fn bound(computer: ComposerComputer, core: Client) -> Self {
        Self { computer, core }
    }
    pub fn local(core: Client) -> Self {
        Self {
            computer: ComposerComputer::Local,
            core,
        }
    }
    pub fn paired(
        ready: &crate::computer_helpers::Next,
        clients: &crate::computer_helpers::HelperClients,
    ) -> Result<Self, Error> {
        let crate::computer_helpers::Next::GiveHelper { pin, url } = ready else {
            return Err(Error::Closed);
        };
        if !clients.running(pin) {
            return Err(Error::Closed);
        }
        let token = clients.secret_line(pin).ok_or(Error::Closed)?;
        let endpoint = Endpoint::new(url, token.trim_end())?;
        Ok(Self {
            computer: ComposerComputer::Paired(pin.clone()),
            core: Client::new(endpoint),
        })
    }
}
impl ComposerPort for CoreComposerPort {
    fn computer(&self) -> &ComposerComputer {
        &self.computer
    }
    fn request(&self, method: &str, params: Value) -> Result<Value, Error> {
        self.core.call_blocking(method, params)
    }
    fn subscribe(&self, chat: &str) -> (EventStream, Events) {
        self.core.events(chat)
    }
    fn inline(&self, id: &str, image: &[u8], mime: &str) -> Result<(), Error> {
        self.core.upload_inline(id, image, mime)
    }
    fn upload(&self, path: &Path, mime: &str, cancel: &UploadCancel) -> Result<Attachment, Error> {
        self.core
            .upload_file(path, mime, !self.capabilities().is_paired, cancel)
    }
}

use super::{
    attempts::run_held,
    drafts::DraftStore,
    state::{ComposerEffect, ComposerIntent, Effect},
};
use serde_json::json;
use std::{collections::HashMap, sync::Mutex};
/// Shared by the workers of one connection. Cancellation can arrive on the UI
/// thread even before the file worker starts opening its file.
#[derive(Default)]
pub struct ComposerWorker {
    generation: u64,
    retired: std::sync::atomic::AtomicBool,
    uploads: Mutex<HashMap<u64, UploadCancel>>,
}
impl ComposerWorker {
    pub fn new(generation: u64) -> Self {
        Self {
            generation,
            ..Default::default()
        }
    }
    pub fn retire(&self) {
        let uploads = self.uploads.lock().unwrap();
        self.retired
            .store(true, std::sync::atomic::Ordering::Release);
        for upload in uploads.values() {
            upload.cancel();
        }
    }
    fn register_upload(&self, id: u64) -> Result<UploadCancel, String> {
        let mut uploads = self.uploads.lock().unwrap();
        if !self.live() { return Err(cadrega_i18n::t("shell.composer.connectionChanged").into()); }
        Ok(uploads.entry(id).or_default().clone())
    }
    pub(crate) fn live(&self) -> bool {
        !self.retired.load(std::sync::atomic::Ordering::Acquire)
    }

    pub fn execute(
        &self,
        port: &dyn ComposerPort,
        store: &dyn DraftStore,
        e: &ComposerEffect,
    ) -> ComposerIntent {
        let op = &e.operation;
        let result = (|| -> Result<Value, String> {
            let slot = op.target.draft_key();
            let key = slot.as_ref();
            if op.generation != self.generation || !self.live() {
                return Err(cadrega_i18n::t("shell.composer.connectionChanged").into());
            }
            if port.computer() != &op.target.computer || store.computer() != port.computer() {
                return Err(cadrega_i18n::t("shell.composer.computerChanged").into());
            }
            let request = |m: &str, p: Value| {
                if !self.live() {
                    return Err(cadrega_i18n::t("shell.composer.connectionChanged").into());
                }
                port.request(m, p).map_err(|e| e.to_string())
            };
            match &e.action {
                Effect::TakeStash {
                    draft,
                    clears,
                    stash,
                } => {
                    let saved = store.save(key, draft.clone(), *clears, op.op_id)?;
                    if ["stale", "failed", "tooLong", "notHolder"]
                        .iter()
                        .any(|k| saved[*k] == true)
                    {
                        return Err(cadrega_i18n::t("shell.composer.draftNotSavedThePrompt").into());
                    }
                    request(
                        "stash.save",
                        json!({"stash":stash,"expectedRevision":stash.revision}),
                    )
                }
                Effect::LoadDraft => store.load(key),
                Effect::Persist { draft, clears } => {
                    store.save(key, draft.clone(), *clears, op.op_id)
                }
                Effect::Begin { content, clears } => {
                    let grant = uuid::Uuid::new_v4().to_string();
                    let receipt = store.begin(key, &grant, json!(content), *clears).inspect_err(|_| {
                        // A lost receipt may have assigned this grant. No Core step has run.
                        let _ = store.finish(&grant, json!({"kind":"notStarted"}));
                    })?;
                    Ok(json!({"grant":grant,"receipt":receipt}))
                }
                Effect::Claim(id) => {
                    let grant = uuid::Uuid::new_v4().to_string();
                    let receipt = store.claim(key, &grant, id).inspect_err(|_| {
                        let _ = store.finish(&grant, json!({"kind":"unknown","received":"unknown"}));
                    })?;
                    Ok(json!({"grant":grant,"receipt":receipt}))
                }
                Effect::DispatchHeld {
                    grant,
                    receipt,
                    permission_held,
                    skip_question,
                } => run_held(
                    port,
                    store,
                    key,
                    grant,
                    receipt,
                    *permission_held,
                    skip_question.as_ref(),
                ),
                Effect::Forget { id, restore } => store.forget(key, id, *restore),
                Effect::Rpc { method, params } => request(method, params.clone()),
                Effect::Upload(src) => {
                    let cancel = self.register_upload(op.op_id)?;
                    let answer = port.upload(&src.path, &src.mime, &cancel);
                    self.uploads.lock().unwrap().remove(&op.op_id);
                    answer.map(|a| json!(a)).map_err(|e| e.to_string())
                }
                Effect::CancelUpload(id) => {
                    self.uploads
                        .lock()
                        .unwrap()
                        .entry(*id)
                        .or_default()
                        .cancel();
                    Ok(Value::Null)
                }
            }
        })();
        ComposerIntent::Complete(op.clone(), result)
    }
}

fn decode<T: serde::de::DeserializeOwned>(v: Value) -> Result<T, Error> {
    serde_json::from_value(v).map_err(|e| Error::Decode(e.to_string()))
}

#[test]
fn retirement_cancels_registered_uploads_and_fences_late_registration() {
    let worker = ComposerWorker::new(1);
    let cancel = worker.register_upload(1).unwrap();
    worker.retire();
    assert!(cancel.cancelled());
    assert!(worker.register_upload(2).is_err());
}
