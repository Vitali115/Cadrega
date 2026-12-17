//! Instantiate per target and connection generation. Capture a ticket before
//! starting reads, subscribe before requesting the bootstrap.
use super::super::models::{ModelSelection, select_context};
use super::FooterSnapshot;
use cadrega_core_client::{
    Bootstrap, Conversation, Event, Page, Push, QueuedMessage, StopTarget,
    composer::ExecutionSummary,
};
use indexmap::IndexMap;
use serde_json::{Value, json};

#[derive(Default, Clone, Copy)]
pub struct FooterTicket {
    chat: u64,
    approvals: u64,
    executions: u64,
}
pub struct FooterFeed {
    chat: String,
    conversation: Option<Conversation>,
    ticket: FooterTicket,
    rows: IndexMap<String, QueuedMessage>,
    data: FooterSnapshot,
    context: Value,
    /// Each turn's `WorkspaceDiff`, the newest revision (footerFeed.ts `takeDiff`).
    diffs: IndexMap<String, Value>,
    seq: u64,
}
impl FooterFeed {
    pub fn new(chat: String) -> Self {
        Self {
            chat,
            conversation: None,
            ticket: Default::default(),
            rows: Default::default(),
            data: Default::default(),
            context: json!({"seq":0,"sessions":[],"activeTurn":null}),
            diffs: Default::default(),
            seq: 0,
        }
    }
    pub fn ticket(&self) -> FooterTicket {
        self.ticket
    }
    fn row(&mut self, row: &QueuedMessage) {
        if row.conversation_id == self.chat
            && self
                .rows
                .get(&row.id)
                .is_none_or(|old| old.revision < row.revision)
        {
            self.rows.insert(row.id.clone(), row.clone());
        }
    }
    pub fn bootstrap(&mut self, t: FooterTicket, b: &Bootstrap) {
        if t.chat == self.ticket.chat {
            self.conversation = b.conversations.iter().find(|c| c.id == self.chat).cloned();
            self.ticket.chat += 1
        }
        if t.approvals == self.ticket.approvals {
            self.data.approvals = b
                .approvals
                .iter()
                .filter(|a| a.conversation_id == self.chat)
                .cloned()
                .collect();
            self.ticket.approvals += 1
        }
        for row in &b.outbox {
            self.row(row)
        }
        self.seq += 1;
    }
    pub fn executions(&mut self, t: FooterTicket, rows: Vec<ExecutionSummary>) {
        if t.executions == self.ticket.executions {
            self.data.executions = rows
                .into_iter()
                .filter(|r| r.conversation_id == self.chat)
                .collect();
            self.ticket.executions += 1;
            self.seq += 1
        }
    }
    /// A turn's diff, kept when it is newer than the one held; a few turns' at most.
    fn diff(&mut self, diff: &Value) {
        let Some(run) = diff["runId"].as_str() else { return };
        let revision = |d: &Value| d["revision"].as_u64().unwrap_or_default();
        if self.diffs.get(run).is_none_or(|held| revision(held) < revision(diff)) {
            self.diffs.insert(run.to_owned(), diff.clone());
            while self.diffs.len() > 8 {
                self.diffs.shift_remove_index(0);
            }
        }
    }
    pub fn page(&mut self, p: &Page) {
        for diff in p.diffs.iter().flatten() {
            self.diff(diff);
            self.seq += 1
        }
        if let Some(c) = &p.context {
            if c["seq"].as_u64() >= self.context["seq"].as_u64() {
                self.context = c.clone();
                self.seq += 1
            }
        }
    }
    pub fn push(&mut self, p: &Push) {
        match p {
            Push::Approvals(rows) => {
                self.data.approvals = rows
                    .iter()
                    .filter(|r| r.conversation_id == self.chat)
                    .cloned()
                    .collect();
                self.ticket.approvals += 1
            }
            Push::Executions(v) if v.conversation_id == self.chat => {
                self.data.executions = v
                    .executions
                    .iter()
                    .filter_map(|r| serde_json::from_value(r.clone()).ok())
                    .collect();
                self.ticket.executions += 1
            }
            Push::Events(events) => {
                for e in events
                    .iter()
                    .filter(|e| e.conversation_id() == Some(self.chat.as_str()))
                    .collect::<Vec<_>>()
                {
                    let newer = e.seq > self.context["seq"].as_u64().unwrap_or_default();
                    match &e.event {
                        Event::Conversation(chat) => {
                            self.conversation = Some(*chat.clone());
                            self.ticket.chat += 1
                        }
                        Event::WorkspaceDiff(v) => self.diff(&v.diff),
                        Event::Other { kind, value } if kind == "outbox.updated" => {
                            if let Ok(row) = serde_json::from_value(value["message"].clone()) {
                                self.row(&row)
                            }
                        }
                        Event::TurnPhase(v) if newer => {
                            if self.context["activeTurn"]["id"] == v.turn_id {
                                self.context["activeTurn"]["phase"] = json!(v.phase)
                            }
                            self.context["seq"] = json!(e.seq)
                        }
                        Event::TurnStarted(v) if newer => {
                            self.context["activeTurn"] = json!(v.turn);
                            self.context["seq"] = json!(e.seq)
                        }
                        Event::TurnCompleted(v) if newer => {
                            if self.context["activeTurn"]["id"] == v.turn_id {
                                self.context["activeTurn"] = Value::Null
                            }
                            self.context["seq"] = json!(e.seq)
                        }
                        Event::Other { kind, value } if newer && kind == "session.bound" => {
                            let s = &value["session"];
                            if let Some(rows) = self.context["sessions"].as_array_mut() {
                                let previous = rows
                                    .iter()
                                    .find(|r| r["session"]["bindingId"] == s["bindingId"])
                                    .map(|r| r["snapshot"].clone());
                                rows.retain(|r| {
                                    r["session"]["providerInstanceId"] != s["providerInstanceId"]
                                        || r["session"]["workspace"] != s["workspace"]
                                });
                                rows.insert(0, json!({"session":s,"snapshot":previous}));
                                rows.truncate(32);
                            }
                            if e.context
                                .as_ref()
                                .is_some_and(|id| self.context["activeTurn"]["id"] == id.turn_id)
                            {
                                let a = &mut self.context["activeTurn"];
                                a["sessionBindingId"] = s["bindingId"].clone();
                                a["sessionGeneration"] = s["generation"].clone();
                                a["effectiveModel"] = s["model"].clone()
                            }
                            self.context["seq"] = json!(e.seq)
                        }
                        Event::Other { kind, value } if newer && kind == "context.updated" => {
                            if let Some(id) = &e.context {
                                let selected =
                                    self.context["activeTurn"]["selection"]["model"].clone();
                                if let Some(rows) = self.context["sessions"].as_array_mut() {
                                    for r in rows {
                                        if r["session"]["bindingId"]
                                            == id
                                                .rest
                                                .get("sessionBindingId")
                                                .cloned()
                                                .unwrap_or(Value::Null)
                                            && r["session"]["generation"]
                                                == id
                                                    .rest
                                                    .get("sessionGeneration")
                                                    .cloned()
                                                    .unwrap_or(Value::Null)
                                        {
                                            let mut s = value["observation"].clone();
                                            if s.is_object() {
                                                s["turnId"] = json!(id.turn_id);
                                                s["runId"] = json!(id.run_id);
                                                s["selectedModel"] = selected.clone();
                                                s["seq"] = json!(e.seq);
                                                r["snapshot"] = s
                                            }
                                        }
                                    }
                                }
                            }
                            self.context["seq"] = json!(e.seq)
                        }
                        _ => {}
                    }
                }
            }
            _ => return,
        }
        self.seq += 1
    }
    pub fn snapshot(&self) -> (u64, FooterSnapshot) {
        let mut data = self.data.clone();
        data.rows = self
            .rows
            .values()
            .filter(|r| !matches!(r.state.as_str(), "sent" | "removed"))
            .cloned()
            .collect();
        if let Some(c) = &self.conversation {
            apply_conversation(&mut data, c);
            if let Some(model) = &data.selection {
                data.context = select_context(&self.context, c.run_id.as_deref(), &c.cwd, model);
            }
            if data.stop.is_none() {
                data.stop = data
                    .rows
                    .iter()
                    .find(|r| r.state == "sending")
                    .and_then(|r| {
                        Some(StopTarget::Admission {
                            queue_id: r.id.clone(),
                            sending_revision: r.sending_revision?,
                        })
                    });
            }
            // The running turn's changes (LiveDiffPill.tsx): its own, counted, and readable.
            data.diff = c.run_id.as_ref().and_then(|run| self.diffs.get(run)).and_then(|d| super::LiveDiff::of(d, &self.chat));
            data.approvals
                .retain(|a| Some(&a.run_id) == c.run_id.as_ref());
            // Blocking requests always take precedence. Never publish this projection
            // to the global approval list or filter it by the currently running turn.
            data.deferred_id = c.deferred_questions.first().map(|q| q.id.clone());
            if data.approvals.is_empty() && c.bot.is_none() && c.group.is_none()
                && let Some(q) = c.deferred_questions.first()
            {
                data.approvals.push(cadrega_core_client::Approval {
                    id: q.id.clone(), conversation_id: c.id.clone(), run_id: q.run_id.clone(),
                    deferred_count: c.deferred_questions.len(), title: q.title.clone(),
                    questions: Some(json!([{"id":q.id, "question":q.title, "options":q.options}])),
                    detail: String::new(), provider: None, reason: None, resource: None,
                    recovery: None, options: None, native: None, created_at: None,
                });
            }
        }
        (self.seq, data)
    }
}

/// Fills a [`FooterSnapshot`] from a live [`Conversation`] row already held by the shell model,
/// so passive miniatures and freshly mounted composers show the real model, permissions and
/// running state without extra RPCs or event streams.
pub fn apply_conversation(data: &mut FooterSnapshot, c: &Conversation) {
    let model = ModelSelection {
        provider: c.provider,
        provider_instance_id: c.provider_instance_id.clone(),
        model: c.model.clone(),
        effort: c.effort.clone().unwrap_or_default(),
        fast: c.fast.unwrap_or_default(),
    };
    data.can_steer = c.can_steer == Some(true);
    data.can_interrupt_and_send = c.can_interrupt_and_send == Some(true);
    data.running_provider = Some(c.running_provider.unwrap_or(c.provider));
    data.running_provider_instance_id = c.running_provider_instance_id.clone();
    data.in_chat_questions = c.bot.as_ref().is_some_and(|b| b.display != "full");
    data.selection = Some(model);
    data.running = c.run_id.is_some();
    data.stop = c.stop_target();
    // Composer.tsx `resumable`: a turn interrupted or failed that can continue.
    data.resume_turn = c
        .resume
        .as_ref()
        .filter(|_| matches!(c.state, cadrega_core_client::RunState::Interrupted | cadrega_core_client::RunState::Failed))
        .map(|r| r.turn_id.clone());
    data.cancelling = c.state == cadrega_core_client::RunState::Cancelling;
    data.run = c.run_id.clone();
    data.last_turn = c.last_turn_id.clone();
    data.active_permission = c
        .running_permission_mode
        .as_ref()
        .and_then(|v| serde_json::from_value(json!(v)).ok());
    data.next_permission = c
        .permissions
        .as_ref()
        .and_then(|p| p.get(json!(c.provider).as_str()?))
        .and_then(|v| serde_json::from_value(json!(v)).ok());
}

pub fn from_conversation(c: &Conversation) -> FooterSnapshot {
    let mut data = FooterSnapshot::default();
    apply_conversation(&mut data, c);
    data
}
