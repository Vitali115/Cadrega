//! One composer document per core endpoint and paired identity.
use super::*;

type Exchange = Box<dyn Fn(Value) -> Result<Value, String> + Send + Sync>;

pub struct Connection {
    pub(crate) identity: Option<crate::broker::model::Identity>,
    pub(crate) generation: u64,
    pub(super) port: CoreComposerPort,
    pub(super) worker: ComposerWorker,
    pub(crate) drafts: Box<dyn DraftStore + Send + Sync>,
    pub(super) updates: Mutex<Vec<futures::channel::mpsc::UnboundedSender<Value>>>,
}

impl Connection {
    pub fn new(
        generation: u64,
        computer: ComposerComputer,
        endpoint: Endpoint,
        identity: Option<crate::broker::model::Identity>,
        exchange: Exchange,
    ) -> Arc<Self> {
        Arc::new(Self {
            generation,
            identity,
            port: CoreComposerPort::bound(computer.clone(), Client::new(endpoint)),
            worker: ComposerWorker::new(generation),
            drafts: Box::new(HelperDraftStore::new(computer, exchange)),
            updates: Default::default(),
        })
    }
    pub(crate) fn native(
        computer: ComposerComputer,
        endpoint: Endpoint,
        identity: Option<crate::broker::model::Identity>,
        arbiter: drafts_arbiter::Arbiter,
    ) -> Arc<Self> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let generation = NEXT.fetch_add(1, Ordering::Relaxed);
        Arc::new_cyclic(|this: &std::sync::Weak<Self>| {
            let weak = this.clone();
            let notify = Arc::new(move |snapshot: Value| {
                if let Some(binding) = weak.upgrade() {
                    binding
                        .updates
                        .lock()
                        .unwrap()
                        .retain(|tx| tx.unbounded_send(snapshot.clone()).is_ok());
                }
            });
            Self {
                generation,
                identity,
                port: CoreComposerPort::bound(computer.clone(), Client::new(endpoint)),
                worker: ComposerWorker::new(generation),
                drafts: Box::new(drafts_arbiter::Document::new(
                    computer, generation, arbiter, notify,
                )),
                updates: Default::default(),
            }
        })
    }

    #[cfg(test)]
    pub(crate) fn test_draft_load(&self) -> Result<Value, String> {
        self.drafts.load("one")
    }

    pub(crate) fn active(&self) -> bool {
        self.worker.live()
    }
    pub fn retire(&self) {
        self.worker.retire();
        self.drafts.close_document();
        self.updates.lock().unwrap().clear();
    }
    pub fn changed(&self, value: &Value) {
        if self.drafts.accept_change(value) {
            self.updates
                .lock()
                .unwrap()
                .retain(|tx| tx.unbounded_send(value["snapshot"].clone()).is_ok());
        }
    }
}

#[derive(Default)]
pub(crate) struct NativeBindings {
    pub endpoint: Option<Endpoint>,
    pub writer: Option<Arc<Connection>>,
    pub location: Option<drafts_arbiter::Location>,
    pub arbiter: Option<drafts_arbiter::Arbiter>,
}

impl NativeBindings {
    pub fn shutdown(&mut self) {
        self.disconnected();
        if let Some(arbiter) = self.arbiter.take() {
            arbiter.shutdown();
        }
    }

    pub fn disconnected(&mut self) {
        if let Some(writer) = self.writer.take() {
            writer.retire();
        }
        self.endpoint = None;
    }
    pub fn ready(&mut self, url: &str, token: &str) {
        let next = Endpoint::new(url, token).ok();
        if self.endpoint != next {
            self.disconnected();
            self.endpoint = next;
        }
    }
}
