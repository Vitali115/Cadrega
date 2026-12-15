//! What every window keeps of the core, as the web client keeps it (packages/client): the chats
//! from bootstrap and their `conversation` events, the approvals, what the Bots are doing.
//! It holds no connection: the app feeds it what the stream delivers and the bootstraps it
//! asks for, and it says when to ask for one.
//!
//! Read the stream while a bootstrap is in flight. Give the snapshot its original
//! `Since` stamp so a reset can invalidate it, including during a retry delay.
use crate::events::StreamEvent;
use crate::push::{Event, Push};
use crate::types::{Approval, Bootstrap, BotPulse, Conversation, ProviderInfo};
use indexmap::IndexMap;
use std::collections::{BTreeMap, HashMap};

#[derive(Debug, Default)]
pub struct State {
    /// Newest first (`updated_at`).
    pub conversations: Vec<Conversation>,
    generation: u64,
    storage_failure: Option<(u64, String)>,
    pub approvals: Vec<Approval>,
    /// What each working Bot is doing, by conversation.
    pub pulses: HashMap<String, BotPulse>,
    pub default_cwd: String,
    pub projects: Option<crate::Projects>,
    projects_pushed: u64,
    pub projects_revision: u64,
    pub providers: Vec<ProviderInfo>,
    /// None: no cap on simultaneous turns.
    pub max_runs: Option<u32>,
    /// The kind of Mac this core runs on, as its bootstrap said it (laptop, desktop, server).
    pub machine: Option<String>,
    bootstrapped: bool,
    /// One stream revision for all pushes a snapshot can otherwise overwrite.
    serial: u64,
    pushed: HashMap<String, u64>,
    approvals_pushed: u64,
    appearance_pushed: u64,
    pull_requests_pushed: HashMap<String, u64>,
    pulses_pushed: HashMap<String, u64>,
    /// Moves whenever the chats' list changes: a snapshot read, a chat pushed.
    revision: u64,
    /// Moves whenever the provider accounts may have changed: a snapshot read (pushes may have
    /// been missed), an `accounts` push.
    accounts_revision: u64,
}

/// Where the state stood when a bootstrap was asked for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Since { serial: u64, generation: u64 }

impl Since {
    fn newer_push(self, revisions: &HashMap<String, u64>, key: &str) -> bool {
        revisions.get(key).is_some_and(|&serial| serial > self.serial)
    }
}

/// What a change touched, to redraw only that; `bootstrap` asks for a new snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Changes {
    pub conversations: bool,
    pub approvals: bool,
    pub pulses: bool,
    pub bootstrap: bool,
    pub storage_error: bool,
}

impl State {
    pub fn new() -> State {
        State::default()
    }

    /// A bootstrap has been read since the state was made.
    pub fn is_bootstrapped(&self) -> bool {
        self.bootstrapped
    }

    /// Moves whenever the chats' list changes (a snapshot read, a chat pushed): what was read of
    /// it is read again only then.
    pub fn revision(&self) -> u64 {
        self.revision
    }

    /// Moves whenever the provider accounts may have changed (a snapshot read, an `accounts`
    /// push): the catalog of accounts is read again only then.
    pub fn accounts_revision(&self) -> u64 {
        self.accounts_revision
    }

    pub fn conversation(&self, id: &str) -> Option<&Conversation> {
        self.conversations.iter().find(|c| c.id == id)
    }

    /// To take before asking for a bootstrap, and give back with its answer.
    pub fn since(&self) -> Since {
        Since { serial: self.serial, generation: self.generation }
    }

    pub fn storage_error(&self) -> Option<&str> {
        self.storage_failure.as_ref().map(|(_, detail)| detail.as_str())
    }

    /// A fatal reset seals this generation. An ordinary reset opens a new one.
    pub fn accepts_bootstrap(&self, since: Since) -> bool {
        since.generation == self.generation && !self.storage_failure.as_ref().is_some_and(|(failed, _)| *failed == self.generation)
    }

    /// The shell reads appearance with bootstrap; a later push is already on screen.
    pub fn accepts_appearance(&self, since: Since) -> bool {
        self.accepts_bootstrap(since) && self.appearance_pushed <= since.serial
    }

    /// The sidebar owns its typed PR badges. Merge a snapshot with both the
    /// lists changed and the badges removed by this stream since the request.
    pub fn merge_pull_requests<T>(&self, since: Since, current: &mut BTreeMap<String, T>, snapshot: BTreeMap<String, T>) {
        if !self.accepts_bootstrap(since) { return }
        current.retain(|id, _| since.newer_push(&self.pull_requests_pushed, id));
        current.extend(snapshot.into_iter().filter(|(id, _)| !since.newer_push(&self.pull_requests_pushed, id)));
    }

    /// Apply the snapshot, preserving any later push to the list or key it owns.
    pub fn bootstrap(&mut self, since: Since, bootstrap: Bootstrap) -> Changes {
        if !self.accepts_bootstrap(since) { return Changes::default() }
        let mut conversations = bootstrap.conversations;
        if since.serial < self.serial {
            let mut pushed: IndexMap<_, _> = self.conversations.drain(..)
                .filter(|c| since.newer_push(&self.pushed, &c.id))
                .map(|c| (c.id.clone(), Some(c))).collect();
            // A newer record with the snapshot's timestamp replaces it in its original slot.
            // New chats and those that changed time precede their ties, in their current order.
            conversations.retain_mut(|c| {
                let Some(slot) = pushed.get_mut(&c.id) else {
                    // A newer snapshot may already have dropped a chat that was pushed.
                    return !since.newer_push(&self.pushed, &c.id);
                };
                let Some(current) = slot.take_if(|row| row.updated_at == c.updated_at) else { return false };
                *c = current;
                true
            });
            conversations.splice(..0, pushed.into_values().flatten());
        }
        conversations.sort_by(|a, b| b.updated_at.total_cmp(&a.updated_at));
        self.conversations = conversations;
        if self.approvals_pushed <= since.serial {
            self.approvals = bootstrap.approvals;
        }
        // A pulse push updates one Bot, and clearing it is just as recent as setting it.
        let newer = |id: &String| since.newer_push(&self.pulses_pushed, id);
        self.pulses.retain(|id, _| newer(id));
        self.pulses.extend(bootstrap.pulses.into_iter().filter(|(id, _)| !newer(id)));
        self.default_cwd = bootstrap.default_cwd;
        if self.projects_pushed <= since.serial && self.projects != bootstrap.projects { self.projects = bootstrap.projects; self.projects_revision += 1; }
        self.providers = bootstrap.providers;
        self.max_runs = bootstrap.max_runs;
        self.storage_failure = None;
        self.machine = bootstrap.machine;
        self.bootstrapped = true;
        self.revision += 1;
        self.accounts_revision += 1;
        self.mark_chats_at_work();
        Changes { conversations: true, approvals: true, pulses: true, ..Changes::default() }
    }

    /// What the stream delivered. A bootstrap is asked for when the stream first opens, after
    /// a break (`Reset`), and when a push it keeps could not be read.
    pub fn apply(&mut self, event: &StreamEvent) -> Changes {
        match event {
            StreamEvent::Opened { .. } => Changes { bootstrap: !self.bootstrapped && self.accepts_bootstrap(self.since()), ..Changes::default() },
            StreamEvent::Push(push) => self.apply_push(push),
            StreamEvent::Lost(_) => Changes::default(),
        }
    }

    pub fn apply_push(&mut self, push: &Push) -> Changes {
        let mut changes = Changes::default();
        self.serial += 1;
        match push {
            Push::Reset => {
                self.generation += 1;
                changes.bootstrap = true;
            }
            Push::StorageFailure(error) => {
                changes.storage_error = self.storage_error() != Some(error.as_str());
                self.generation += 1;
                self.storage_failure = Some((self.generation, error.clone()));
                self.bootstrapped = false;
            }
            Push::Projects(projects) => {
                self.projects_pushed = self.serial;
                if self.projects.as_ref() != Some(projects) { self.projects = Some(projects.clone()); self.projects_revision += 1; }
                self.revision += 1;
                changes.conversations = true;
            }
            Push::Accounts { .. } => self.accounts_revision += 1,
            Push::Appearance(_) => self.appearance_pushed = self.serial,
            Push::PullRequests(changed) => {
                for id in changed.keys() {
                    self.pull_requests_pushed.insert(id.clone(), self.serial);
                }
            }
            Push::Unreadable { kind, .. } => changes.bootstrap = self.accepts_bootstrap(self.since()) && matches!(kind.as_str(), "events" | "approvals" | "bot.pulse"),
            Push::Approvals(approvals) => {
                self.approvals_pushed = self.serial;
                self.approvals = approvals.clone();
                changes.approvals = true;
            }
            Push::BotPulse(change) => {
                self.pulses_pushed.insert(change.conversation_id.clone(), self.serial);
                match &change.pulse {
                    Some(pulse) => self.pulses.insert(change.conversation_id.clone(), pulse.clone()),
                    None => self.pulses.remove(&change.conversation_id),
                };
                changes.pulses = true;
            }
            Push::Events(events) => {
                for saved in events {
                    if let Event::Conversation(conversation) = &saved.event {
                        self.upsert((**conversation).clone());
                        changes.conversations = true;
                    }
                }
                // A started chat moves its starter's state, and a starter's copy comes anew
                // without the mark: one pass over the chats, once for the push.
                if changes.conversations {
                    self.mark_chats_at_work();
                }
            }
            _ => {}
        }
        changes
    }

    /// Every chat whose started chats are at work (`Conversation::chats_at_work`), while its own
    /// turn has ended. A started chat waiting for chats of its own is `held`, so a chat's
    /// direct children say it for the whole tree.
    fn mark_chats_at_work(&mut self) {
        let busy: std::collections::HashSet<String> =
            self.conversations.iter().filter(|c| c.is_started_at_work()).filter_map(|c| c.orchestra.as_ref().map(|o| o.parent.clone())).collect();
        // Usually every working branch beats. Only walk the ancestry if a child's own run rests.
        let animating = self.conversations.iter().any(|c| c.is_started_at_work() && c.run_activity().rests()).then(|| {
            let parents: HashMap<_,_> = self.conversations.iter().filter_map(|c| Some((&c.id, &c.orchestra.as_ref()?.parent))).collect();
            let mut active = std::collections::HashSet::new();
            for c in self.conversations.iter().filter(|c| c.started_mark_moves(busy.contains(&c.id))) {
                let mut parent = parents.get(&c.id);
                while let Some(&id) = parent {
                    if !active.insert(id.clone()) { break; }
                    parent = parents.get(id);
                }
            }
            active
        });
        for c in &mut self.conversations {
            c.chats_at_work = !busy.is_empty() && busy.contains(&c.id);
            c.chats_animating = animating.as_ref().map_or(c.chats_at_work, |set| set.contains(&c.id));
        }
    }

    /// Keep the chat's position while its timestamp stays the same. A new or moved chat
    /// comes before the chats already at its timestamp.
    fn upsert(&mut self, conversation: Conversation) {
        self.revision += 1;
        self.pushed.insert(conversation.id.clone(), self.serial);
        if let Some(i) = self.conversations.iter().position(|c| c.id == conversation.id) {
            if self.conversations[i].updated_at == conversation.updated_at {
                self.conversations[i] = conversation;
                return;
            }
            self.conversations.remove(i);
        }
        let at = self.conversations.partition_point(|c| c.updated_at > conversation.updated_at);
        self.conversations.insert(at, conversation);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::push::SavedEvent;
    use serde_json::json;

    fn chat(id: &str, title: &str, updated_at: u64) -> Conversation {
        serde_json::from_value(json!({ "id": id, "title": title, "cwd": "/", "provider": "demo", "state": "idle", "runId": null, "updatedAt": updated_at })).unwrap()
    }

    fn pushed(conversation: Conversation) -> StreamEvent {
        StreamEvent::Push(Push::Events(vec![SavedEvent { seq: 1, context: None, json_len: 0, event: Event::Conversation(Box::new(conversation)) }]))
    }

    fn snapshot(conversations: Vec<Conversation>) -> Bootstrap {
        serde_json::from_value(json!({ "conversations": [], "approvals": [], "defaultCwd": "/w", "providers": [], "maxRuns": null }))
            .map(|b: Bootstrap| Bootstrap { conversations, ..b })
            .unwrap()
    }

    fn titles(state: &State) -> Vec<&str> {
        state.conversations.iter().map(|c| c.title.as_str()).collect()
    }

    #[test]
    fn a_chat_whose_started_chats_work_is_at_work_until_they_end() {
        let started = |id: &str, parent: &str, at_work: bool| {
            let mut c = chat(id, id, 5);
            c.orchestra = Some(serde_json::from_value(json!({ "parent": parent, "live": at_work.then(|| json!({ "runId": "r" })) })).unwrap());
            c
        };
        let mut state = State::new();
        state.bootstrap(state.since(), snapshot(vec![chat("p", "P", 10), started("a", "p", true), started("b", "p", false), chat("q", "Q", 1)]));
        let at_work = |state: &State| state.conversations.iter().filter(|c| c.chats_at_work).map(|c| c.id.clone()).collect::<Vec<_>>();
        assert_eq!(at_work(&state), ["p"]);
        // The starter's own copy comes anew: still marked.
        state.apply(&pushed(chat("p", "P2", 20)));
        assert_eq!(at_work(&state), ["p"]);
        // Its last chat at work ends.
        state.apply(&pushed(started("a", "p", false)));
        assert!(at_work(&state).is_empty());
    }

    #[test]
    fn the_first_open_and_every_reset_ask_for_a_bootstrap() {
        let mut state = State::new();
        assert!(state.apply(&StreamEvent::Opened { conversation_id: String::new() }).bootstrap);
        state.bootstrap(state.since(), snapshot(vec![]));
        assert!(!state.apply(&StreamEvent::Opened { conversation_id: "c".into() }).bootstrap);
        assert!(state.apply(&StreamEvent::Push(Push::Reset)).bootstrap);
    }

    #[test]
    fn a_reset_keeps_the_chats_until_its_bootstrap_says_what_they_are() {
        // The stream came back after a break (a session with another Computer lost and made
        // again): the window keeps what it shows meanwhile. Its surfaces are kept by the chats
        // and the workspace it knows (the shell's `keep_chats`, `keep_tabs`): were the chats
        // forgotten at the reset, every page would be closed and opened again at each break.
        let mut state = State::new();
        state.bootstrap(state.since(), snapshot(vec![chat("a", "A", 10), chat("b", "B", 5)]));
        assert!(state.apply(&StreamEvent::Push(Push::Reset)).bootstrap);
        assert_eq!(titles(&state), ["A", "B"]);
        assert!(state.conversation("a").is_some());
        // The bootstrap it asked for names them still: nothing went meanwhile.
        state.bootstrap(state.since(), snapshot(vec![chat("a", "A", 10), chat("b", "B", 5)]));
        assert_eq!(titles(&state), ["A", "B"]);
    }

    #[test]
    fn the_revision_moves_with_the_chats_list_and_only_with_it() {
        let mut state = State::new();
        let r0 = state.revision();
        state.bootstrap(state.since(), snapshot(vec![chat("a", "A", 10)]));
        let r1 = state.revision();
        assert_ne!(r1, r0);
        // An approval or a Bot's pulse leaves the list as it is.
        state.apply(&StreamEvent::Push(Push::Approvals(Vec::new())));
        assert_eq!(state.revision(), r1);
        state.apply(&pushed(chat("a", "A2", 20)));
        assert_ne!(state.revision(), r1);
    }

    #[test]
    fn the_accounts_revision_moves_when_the_accounts_change() {
        let mut state = State::new();
        let r0 = state.accounts_revision();
        state.bootstrap(state.since(), snapshot(vec![]));
        let r1 = state.accounts_revision();
        assert_ne!(r1, r0, "a snapshot: pushes may have been missed");
        state.apply(&pushed(chat("a", "A", 20)));
        state.apply(&StreamEvent::Push(Push::Approvals(Vec::new())));
        assert_eq!(state.accounts_revision(), r1, "a chat or an approval is no account");
        // What the accounts need, alone: no account changed, nothing to read again.
        state.apply(&StreamEvent::Push(Push::from_value(json!({ "type": "accounts", "needs": { "claude:work": "billing" }, "only": "needs" }))));
        assert_eq!(state.accounts_revision(), r1, "a need is no change of the accounts");
        state.apply(&StreamEvent::Push(Push::from_value(json!({ "type": "accounts", "needs": {} }))));
        assert_ne!(state.accounts_revision(), r1);
    }

    #[test]
    fn storage_reset_keeps_its_diagnosis_and_shows_it_once() {
        let mut state = State::default();
        let failure = Push::from_json(r#"{"type":"reset","error":"tabella outbox, riga q1"}"#);
        let old = state.since();
        let first = state.apply_push(&failure);
        assert!(first.storage_error && !first.bootstrap);
        assert_eq!(state.storage_error(), Some("tabella outbox, riga q1"));
        assert!(!state.accepts_bootstrap(old));
        assert!(!state.accepts_bootstrap(state.since()));
        assert!(!state.apply(&StreamEvent::Opened { conversation_id: String::new() }).bootstrap);
        state.bootstrap(old, snapshot(vec![]));
        assert!(!state.apply_push(&failure).storage_error);
        assert!(!state.is_bootstrapped());
        assert!(state.apply_push(&Push::Reset).bootstrap);
        assert!(state.storage_error().is_some());
        state.bootstrap(old, snapshot(vec![]));
        assert!(!state.is_bootstrapped());
        state.bootstrap(state.since(), snapshot(vec![]));
        assert!(state.is_bootstrapped());
        assert!(state.storage_error().is_none());

        let silent = Push::from_json(r#"{"type":"reset","error":"L'archivio non risponde."}"#);
        assert!(state.apply_push(&silent).storage_error);
        state.bootstrap(state.since(), snapshot(vec![]));
        assert!(!state.is_bootstrapped());
        assert_eq!(state.storage_error(), Some("L'archivio non risponde."));
        assert!(state.apply_push(&Push::Reset).bootstrap);
        assert!(!state.apply_push(&silent).storage_error);
    }

    #[test]
    fn pushed_chats_take_their_place_newest_first() {
        let mut state = State::new();
        state.bootstrap(state.since(), snapshot(vec![chat("a", "A", 30), chat("b", "B", 20), chat("c", "C", 10)]));
        state.apply(&pushed(chat("c", "C2", 40)));
        assert_eq!(titles(&state), ["C2", "A", "B"]);
        // A chat moving to another time comes before the chats already at that time.
        state.apply(&pushed(chat("b", "B2", 30)));
        assert_eq!(titles(&state), ["C2", "B2", "A"]);
    }

    #[test]
    fn a_chat_keeps_its_place_among_equal_times_when_it_goes_silent_and_wakes() {
        let mut state = State::new();
        let mut run = chat("a", "A", 20);
        run.state = crate::RunState::Running;
        run.run_id = Some("run".into());
        state.bootstrap(state.since(), snapshot(vec![chat("z", "Z", 20), run.clone(), chat("m", "M", 20)]));
        for silent in [true, false] {
            run.silent = silent;
            let revision = state.revision();
            assert!(state.apply(&pushed(run.clone())).conversations);
            assert!(state.revision() > revision);
            assert_eq!(titles(&state), ["Z", "A", "M"]);
            assert_eq!(state.conversation("a").unwrap().silent, silent);
        }
    }

    #[test]
    fn an_older_snapshot_does_not_undo_a_newer_push() {
        let mut state = State::new();
        state.bootstrap(state.since(), snapshot(vec![chat("a", "A", 10)]));
        let since = state.since();
        // While the bootstrap is on its way, the chat is renamed and a new one is made.
        state.apply(&pushed(chat("a", "Renamed", 50)));
        state.apply(&pushed(chat("n", "New", 60)));
        state.bootstrap(since, snapshot(vec![chat("a", "A", 10), chat("z", "Z", 5)]));
        assert_eq!(titles(&state), ["New", "Renamed", "Z"]);
        // A snapshot asked for after the pushes is the truth again.
        state.bootstrap(state.since(), snapshot(vec![chat("a", "A3", 70)]));
        assert_eq!(titles(&state), ["A3"]);
        // An older request still in flight cannot bring back the chat that snapshot omitted.
        state.bootstrap(since, snapshot(vec![chat("n", "New", 60)]));
        assert_eq!(titles(&state), ["A3"]);
    }

    #[test]
    fn a_silence_push_during_bootstrap_keeps_its_place_among_equal_times() {
        let mut state = State::new();
        let mut run = chat("b", "B", 20);
        run.state = crate::RunState::Running;
        run.run_id = Some("run".into());
        let rows = vec![chat("a", "A", 20), run.clone(), chat("c", "C", 20), chat("m", "Moved", 10)];
        state.bootstrap(state.since(), snapshot(rows.clone()));
        let since = state.since();
        run.silent = true;
        state.apply(&pushed(run));
        state.apply(&pushed(chat("m", "Moved", 20)));
        state.apply(&pushed(chat("n", "New", 20)));
        state.bootstrap(since, snapshot(rows));
        assert_eq!(titles(&state), ["New", "Moved", "A", "B", "C"]);
        assert!(state.conversation("b").unwrap().silent);
    }

    #[test]
    fn pulses_come_and_go() {
        let mut state = State::new();
        let pulse = json!({ "type": "bot.pulse", "conversationId": "b", "pulse": { "doing": "writing", "at": 1 } });
        assert!(state.apply_push(&Push::from_value(pulse)).pulses);
        assert_eq!(state.pulses["b"].doing, "writing");
        state.apply_push(&Push::from_value(json!({ "type": "bot.pulse", "conversationId": "b", "pulse": null })));
        assert!(state.pulses.is_empty());
        assert!(state.apply_push(&Push::Unreadable { kind: "events".into(), error: String::new(), value: json!(null) }).bootstrap);
    }
}
