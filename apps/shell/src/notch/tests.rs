//! The island's checks: the shell's own (its place, its page, the paired Computers' chats, its
//! window's bounds), and the engine's against the web build's (apps/renderer/src/notch/*.test.ts,
//! island/*.test.ts), whose cases are ported here with their words.
use super::bind::{self, Ask, Binder};
use super::derive::{Answer, Deriver, ElsewhereChat, Input, Moment, ProviderUpdate, Reminder, Standing};
use super::engine::{self, Engine, Feed, Line, Slot, Wanted};
use super::machine::{self, Event, ExpandedBy, State};
use super::model::{self, priority, Act, Alert, Category, Data, Kind, Mode, NoticeData, Sender, Settings, Severity};
use super::queue::{Ending, HoldReason, Queue};
use super::words::{self, Badge, Ink, Level, Tick};
use super::*;
use cadrega_core_client::{Approval, Conversation};
use gpui::AppContext as _;
use std::collections::HashMap;

// ── What the checks are made of ──────────────────────────────────────────────────

fn chat(id: &str, patch: Value) -> Conversation {
    let mut value = json!({ "id": id, "title": format!("Chat {id}"), "cwd": "/tmp", "provider": "codex", "model": "gpt", "state": "idle", "updatedAt": 0 });
    value.as_object_mut().unwrap().extend(patch.as_object().cloned().unwrap_or_default());
    serde_json::from_value(value).unwrap()
}

fn approval(id: &str, conversation: &str, detail: &str) -> Approval {
    serde_json::from_value(json!({ "id": id, "conversationId": conversation, "runId": "r", "title": "Vuole eseguire un comando", "detail": detail, "options": [{ "id": "once", "label": "Consenti", "allow": true, "scope": "once" }] })).unwrap()
}

fn started(id: &str, root: &str, patch: Value) -> Conversation {
    let mut all = json!({ "orchestra": { "parent": root, "root": root, "depth": 1, "key": "k" } });
    all.as_object_mut().unwrap().extend(patch.as_object().cloned().unwrap_or_default());
    chat(id, all)
}

/// A snapshot of the window, as derive.test.ts `base`: «a» in front, «a» and «b» listed.
struct Base {
    now: f64,
    front: &'static str,
    conversations: Vec<Conversation>,
    approvals: Vec<Approval>,
    online: bool,
    linked: bool,
    each: bool,
    updates: Vec<ProviderUpdate>,
    needs: Vec<(String, String)>,
    names: HashMap<String, String>,
    elsewhere: Vec<ElsewhereChat>,
    reminders: Vec<Reminder>,
    next: Option<f64>,
}

fn base() -> Base {
    Base { now: 1_000_000., front: "a", conversations: vec![chat("a", json!({})), chat("b", json!({}))], approvals: vec![], online: true, linked: true, each: false, updates: vec![], needs: vec![], names: HashMap::new(), elsewhere: vec![], reminders: vec![], next: None }
}

impl Base {
    fn derive(&self, d: &mut Deriver) -> Answer {
        d.update(&Input {
            now: self.now,
            orchestra_each: self.each,
            front: self.front,
            conversations: &self.conversations,
            approvals: &self.approvals,
            online: self.online,
            linked: self.linked,
            updates: &self.updates,
            needs: &self.needs,
            account_names: &self.names,
            elsewhere: &self.elsewhere,
            reminders: &self.reminders,
            reminder_next: self.next,
        })
    }
    fn feed(&self, engine: &mut Engine, say_moments: bool) {
        engine.feed(&Feed { now: self.now, front: self.front, conversations: &self.conversations, approvals: &self.approvals, online: self.online, linked: self.linked, elsewhere: &self.elsewhere, reminders: &self.reminders, reminder_next: self.next }, say_moments);
    }
}

fn keys(answer: &Answer) -> Vec<String> {
    answer.standing.iter().map(|s| s.key().to_string()).collect()
}
fn topics(answer: &Answer) -> Vec<String> {
    let mut all: Vec<String> = answer.moments.iter().map(|m| m.notice.topic.clone()).collect();
    all.sort();
    all
}
fn moment<'a>(answer: &'a Answer, topic: &str) -> &'a Moment {
    answer.moments.iter().find(|m| m.notice.topic == topic).unwrap_or_else(|| panic!("no {topic} among {:?}", topics(answer)))
}
fn notice(topic: &str, title: &str) -> NoticeData {
    NoticeData { topic: topic.into(), title: title.into(), ..NoticeData::default() }
}
fn standing_notice(key: &str, notice: NoticeData) -> Standing {
    Standing::Notice { key: key.into(), notice, root: None, period: None, account: None, need: None }
}
fn only(standing: Vec<Standing>) -> Answer {
    Answer { standing, moments: vec![] }
}
fn said(moments: Vec<Moment>) -> Answer {
    Answer { standing: vec![], moments }
}
fn labels(queue: &Queue, id: &str) -> Vec<String> {
    queue.get(id).unwrap().actions.iter().map(|a| a.label.clone()).collect()
}
fn topic_of(queue: &Queue, id: &str) -> String {
    match &queue.get(id).unwrap().data {
        Data::Notice(n) => n.topic.clone(),
        other => panic!("{other:?}"),
    }
}

fn enabled_settings() -> Settings {
    Settings { enabled: true, ..Settings::default() }
}

fn enabled_queue() -> Queue {
    let mut queue = Queue::default();
    queue.settings = enabled_settings();
    queue
}

/// An engine with no ledger to ask, in sight, moved to `now`.
fn engine() -> Engine {
    let mut engine = Engine::new(false, "consumer".into());
    engine.set_settings(enabled_settings());
    engine
}


// ── derive: what the island holds (derive.test.ts) ───────────────────────────────

#[test]
fn a_permission_waiting_in_a_chat_not_in_front_stands_and_the_chat_in_front_shows_its_own_card() {
    let mut d = Deriver::default();
    let out = Base { approvals: vec![approval("p1", "b", "pnpm test"), approval("p2", "a", "pnpm test")], ..base() }.derive(&mut d);
    assert_eq!(keys(&out), ["ask:p1"]);
    // A question is an approval with questions: it stands the same, and only opens.
    let question: Approval = serde_json::from_value(json!({ "id": "q1", "conversationId": "b", "runId": "r", "title": "Domanda", "detail": "Quale ramo uso?", "questions": [{ "id": "x" }] })).unwrap();
    let out = Base { approvals: vec![question], ..base() }.derive(&mut d);
    assert_eq!(keys(&out), ["ask:q1"]);
}

#[test]
fn a_call_is_never_the_islands() {
    // Voce & Chiamate 3.5: a chat with its voice starting, on or ending stands for nothing on the
    // island (its one face is the Floating Call Pill, call.rs); nor does a linked voice chat.
    let mut d = Deriver::default();
    for voice in ["starting", "active", "stopping"] {
        let out = Base { conversations: vec![chat("a", json!({ "voice": voice }))], ..base() }.derive(&mut d);
        assert_eq!(out.standing, vec![], "{voice}");
    }
    assert_eq!(base().derive(&mut d).standing, vec![]);
    // What happens on a chat under a call, or on a call's voice chat, is not said either.
    let mut d = Deriver::default();
    let before = Base { conversations: vec![chat("a", json!({ "voice": "active", "state": "running" })), chat("v", json!({ "voiceLinkOf": "x", "state": "running" }))], ..base() };
    before.derive(&mut d);
    let after = Base { conversations: vec![chat("a", json!({ "voice": "active", "state": "failed" })), chat("v", json!({ "voiceLinkOf": "x", "state": "failed" }))], ..base() };
    assert!(after.derive(&mut d).moments.is_empty());
    assert!(derive::in_call(&chat("a", json!({ "voice": "active" }))) && derive::in_call(&chat("v", json!({ "voiceLinkOf": "x" }))) && !derive::in_call(&chat("p", json!({}))));
}

#[test]
fn a_tree_whose_budget_or_chats_are_used_up_stands_unless_the_tree_is_in_front() {
    let mut d = Deriver::default();
    let root = chat("r", json!({ "orchestraOver": { "at": 1 }, "orchestraFull": { "at": 7 } }));
    let child = started("c", "r", json!({ "orchestraHeld": { "count": 3, "since": 5, "reason": "budget" } }));
    let all = vec![chat("a", json!({})), root, child];
    let out = Base { conversations: all.clone(), ..base() }.derive(&mut d);
    assert_eq!(keys(&out), ["orchestra-budget:r", "orchestra-full:r"]);
    let Standing::Notice { notice, period, root, .. } = &out.standing[0] else { panic!() };
    assert_eq!((notice.title.as_str(), notice.short.as_deref(), notice.count, period.as_deref(), root.as_deref()), ("Il budget è finito", Some("Budget finito"), Some(3), Some("1"), Some("r")));
    assert_eq!(notice.body.as_deref(), Some("Le chat al lavoro finiscono, non ne parte nessuna nuova."));
    let Standing::Notice { notice, period, .. } = &out.standing[1] else { panic!() };
    assert_eq!((notice.title.as_str(), notice.short.as_deref(), period.as_deref()), ("L'albero è pieno", Some("Albero pieno"), Some("7")));
    assert_eq!(notice.body.as_deref(), Some("Non parte nessuna chat nuova finché non lo concedi."));
    // In front by one of its started chats: the tree speaks for itself.
    assert_eq!(Base { front: "c", conversations: all, ..base() }.derive(&mut d).standing, vec![]);
}

#[test]
fn a_change_is_told_once_and_nothing_on_the_first_snapshot() {
    let mut d = Deriver::default();
    let child = |state: &str| started("c", "x", json!({ "state": state }));
    let with = |b: Conversation, c: Conversation| vec![chat("a", json!({})), b, c];
    assert_eq!(Base { conversations: with(chat("b", json!({ "state": "failed" })), child("running")), ..base() }.derive(&mut d).moments, vec![]);
    assert_eq!(Base { conversations: with(chat("b", json!({ "state": "running" })), child("running")), ..base() }.derive(&mut d).moments, vec![]);
    let failed = chat("b", json!({ "state": "failed", "resume": { "turnId": "t", "provider": "codex", "failure": { "class": "rate_limit", "message": "busy", "evidence": "structured", "retryable": true } } }));
    let out = Base { each: true, conversations: with(failed, child("completed")), ..base() }.derive(&mut d);
    assert_eq!(topics(&out), ["chat-failed", "orchestra-done"]);
    let failure = moment(&out, "chat-failed");
    assert_eq!(failure.notice.body.as_deref(), Some("Provider occupato, si può riprovare."));
    assert_eq!((failure.notice.title.as_str(), failure.notice.short.as_deref(), failure.notice.word.as_deref()), ("«Chat b» si è fermata", Some("«Chat b» fermata"), Some("Fermata")));
    assert_eq!((failure.conversation_id.as_deref(), failure.occurrence.as_deref()), (Some("b"), Some("t")));
    assert_eq!(failure.notice.sender, Some(Sender::provider("codex")));
    let done = moment(&out, "orchestra-done");
    assert_eq!((done.notice.title.as_str(), done.notice.short.as_deref()), ("«Chat c» ha finito", Some("«Chat c» finita")));
    assert_eq!(done.notice.sender, Some(Sender::Orchestra { root: Some("x".into()) }));
    // The chat in front failing: its own red notice says it.
    let front = |state: &str| vec![chat("a", json!({ "state": state })), chat("b", json!({ "state": "failed" })), child("completed")];
    assert_eq!(Base { conversations: front("running"), ..base() }.derive(&mut d).moments, vec![]);
    assert_eq!(Base { conversations: front("failed"), ..base() }.derive(&mut d).moments, vec![]);
}

#[test]
fn a_started_chat_that_fails_is_said_as_its_trees_and_a_fork_entering_the_list_says_nothing() {
    let mut d = Deriver::default();
    let with = |state: &str| vec![chat("a", json!({})), started("c", "x", json!({ "state": state, "lastTurnId": "t9" }))];
    Base { conversations: with("running"), ..base() }.derive(&mut d);
    let out = Base { conversations: with("failed"), ..base() }.derive(&mut d);
    let failed = moment(&out, "orchestra-failed");
    assert_eq!((failed.notice.title.as_str(), failed.notice.short.as_deref(), failed.notice.word.as_deref(), failed.occurrence.as_deref()), ("«Chat c» non è riuscita", Some("«Chat c»: non riuscita"), Some("Non riuscita"), Some("t9")));
    let mut d = Deriver::default();
    base().derive(&mut d);
    let fork = chat("f", json!({ "forkOf": "a", "createdAt": 999_000, "title": "Chat a (fork 2)" }));
    assert_eq!(Base { conversations: vec![chat("a", json!({})), chat("b", json!({})), fork], ..base() }.derive(&mut d).moments, vec![]);
}

#[test]
fn the_network_down_stands_its_return_is_told_once_and_the_core_only_after_a_grace() {
    let mut d = Deriver::default();
    let out = Base { online: false, ..base() }.derive(&mut d);
    assert_eq!(keys(&out), ["net"]);
    let Standing::Notice { notice, .. } = &out.standing[0] else { panic!() };
    assert_eq!((notice.topic.as_str(), notice.title.as_str(), notice.body.as_deref()), ("net-down", "Senza rete", Some("Le chat aspettano: riprendono quando torna.")));
    let back = base().derive(&mut d);
    assert_eq!(topics(&back), ["net-back"]);
    assert_eq!(back.moments[0].notice.title, "Di nuovo in rete");
    assert_eq!(base().derive(&mut d).moments, vec![]);
    assert_eq!(Base { linked: false, ..base() }.derive(&mut d).standing, vec![]);
    assert_eq!(d.wake_at(), Some(1_000_000. + derive::LINK_GRACE_MS));
    let down = Base { linked: false, now: 1_000_000. + derive::LINK_GRACE_MS, ..base() }.derive(&mut d);
    assert_eq!(keys(&down), ["core"]);
    let Standing::Notice { notice, .. } = &down.standing[0] else { panic!() };
    assert_eq!((notice.title.as_str(), notice.short.as_deref(), notice.body.as_deref()), ("Cadrega si sta ricollegando", Some("Mi ricollego…"), Some("Il motore delle chat non risponde. Niente è perso.")));
    let up = Base { now: 1_000_000. + derive::LINK_GRACE_MS + 10., ..base() }.derive(&mut d);
    assert_eq!(topics(&up), ["core-back"]);
    assert_eq!((up.moments[0].notice.title.as_str(), up.moments[0].notice.short.as_deref()), ("Di nuovo collegato", Some("Ricollegato")));
    // A quick reconnect is no news.
    Base { linked: false, now: 2_000_000., ..base() }.derive(&mut d);
    assert_eq!(Base { now: 2_000_500., ..base() }.derive(&mut d).moments, vec![]);
}

#[test]
fn a_paired_computers_chat_an_account_that_needs_the_person_an_update_and_a_reminder_stand() {
    let mut d = Deriver::default();
    let names = HashMap::from([("claude:work".to_string(), "Lavoro".to_string())]);
    let out = Base {
        elsewhere: vec![ElsewhereChat { key: "PIN/chat/c1".into(), title: "Rifare il menu".into(), computer: "Studio".into() }],
        needs: vec![("claude:work".into(), "signin".into()), ("codex:default".into(), "billing".into()), ("grok:default".into(), "key".into())],
        names,
        updates: vec![ProviderUpdate { provider: "codex".into(), label: "Codex".into(), installed: "0.169.1".into(), latest: "0.170.0".into(), via: "cli".into() }],
        reminders: vec![Reminder { chat: "a".into(), title: "Chat a".into(), until: 900_000., note: Some("riprendi".into()) }],
        next: Some(1_500_000.),
        ..base()
    }
    .derive(&mut d);
    assert_eq!(keys(&out), ["elsewhere:PIN/chat/c1", "later:a", "account:claude:work", "account:codex:default", "account:grok:default", "update:codex"]);
    // «Ricordamelo» is said with its own chat in front too; its next coming is the deriver's wake.
    assert_eq!(d.wake_at(), Some(1_500_000.));
    let need = |i: usize| match &out.standing[i] {
        Standing::Notice { notice, period, account, need, .. } => (notice.clone(), period.clone(), account.clone(), need.clone()),
        other => panic!("{other:?}"),
    };
    let (work, period, account, said) = need(2);
    assert_eq!((work.topic.as_str(), work.title.as_str(), work.body.as_deref()), ("login-expired", "Lavoro: accesso scaduto", Some("Le sue chat non partono finché non accedi di nuovo.")));
    // The provider above the headline only when the account's own name is not already it.
    assert_eq!((work.provider.as_deref(), work.source.as_deref(), period.as_deref(), account.as_deref(), said.as_deref()), (Some("Claude"), Some("claude:work"), Some("signin"), Some("claude:work"), Some("signin")));
    assert_eq!(work.sender, Some(Sender::Provider { provider: "claude".into(), account: Some("claude:work".into()), account_label: Some("Lavoro".into()) }));
    let (codex, ..) = need(3);
    assert_eq!((codex.topic.as_str(), codex.title.as_str(), codex.provider.as_deref(), codex.body.as_deref()), ("billing-refused", "Codex: pagamento rifiutato", None, Some("Le sue chat non partono finché il pagamento non va a buon fine.")));
    let (grok, ..) = need(4);
    assert_eq!((grok.topic.as_str(), grok.title.as_str(), grok.body.as_deref()), ("key-invalid", "Grok: chiave non valida", Some("Le sue chat non partono finché non cambi la chiave.")));
}

#[test]
fn what_just_happened_in_a_chat_not_in_front_is_said_in_its_own_words() {
    let mut d = Deriver::default();
    let before = vec![
        chat("a", json!({})),
        chat("swap", json!({})),
        chat("asked", json!({})),
        chat("root", json!({ "state": "running", "orchestraWork": { "startedAt": 0, "chats": 4, "atWork": 1 } })),
        chat("held", json!({})),
        chat("paused", json!({})),
        chat("undelivered", json!({})),
        started("late", "root", json!({})),
        started("stuck", "root", json!({})),
        chat("long", json!({ "state": "running", "turnStartedAt": 100_000 })),
        chat("short", json!({ "state": "running", "turnStartedAt": 990_000 })),
    ];
    Base { conversations: before, ..base() }.derive(&mut d);
    let after = vec![
        chat("a", json!({})),
        chat("swap", json!({ "title": "Piano", "modelSwap": { "turnId": "t1", "asked": "f", "askedName": "Fable 5.2", "got": ["o"], "gotNames": ["Opus 5.5"] } })),
        chat("asked", json!({ "forkOutcome": { "id": "o1", "ok": true, "at": 1, "turnId": "t", "fork": "f1", "forkTitle": "Piano (fork)", "open": "f1" } })),
        chat("root", json!({ "state": "completed", "orchestraWork": { "startedAt": 0, "chats": 4, "atWork": 0, "endedAt": 180_000 } })),
        chat("held", json!({ "orchestraHeld": { "count": 1, "since": 11, "reason": "person" } })),
        chat("paused", json!({ "orchestraHeld": { "count": 3, "since": 12, "reason": "paused" } })),
        chat("undelivered", json!({ "orchestraHeld": { "count": 2, "since": 13, "reason": "delivery-failed" } })),
        started("late", "root", json!({ "orchestra": { "parent": "root", "root": "root", "report": { "status": "interrupted", "reason": "time", "turnId": "t7" } } })),
        started("stuck", "root", json!({ "orchestra": { "parent": "root", "root": "root", "stalled": { "at": 3, "turnId": "t8" } } })),
        chat("long", json!({ "state": "completed", "turnStartedAt": 100_000, "turnEndedAt": 200_000, "lastTurnId": "t5" })),
        chat("short", json!({ "state": "completed", "turnStartedAt": 990_000, "turnEndedAt": 995_000 })),
    ];
    let out = Base { conversations: after, ..base() }.derive(&mut d);
    assert_eq!(topics(&out), ["chat-finished", "fork-done", "model-swapped", "orchestra-delivery-failed", "orchestra-failed", "orchestra-finished", "orchestra-held", "orchestra-paused", "orchestra-stalled"]);
    let swap = moment(&out, "model-swapped");
    assert_eq!((swap.notice.title.as_str(), swap.notice.short.as_deref(), swap.occurrence.as_deref()), ("Ha risposto Opus 5.5", Some("Opus 5.5 invece di Fable 5.2"), Some("turn:t1")));
    assert_eq!(swap.notice.body.as_deref(), Some("Questo turno ha girato su Opus 5.5 invece di Fable 5.2. La chat resta su Fable 5.2."));
    let fork = moment(&out, "fork-done");
    assert_eq!((fork.notice.title.as_str(), fork.notice.body.as_deref(), fork.notice.chat_name.as_deref(), fork.conversation_id.as_deref(), fork.occurrence.as_deref()), ("Fork riuscito", Some("È pronta."), Some("Piano (fork)"), Some("f1"), Some("fork-done:o1")));
    let finished = moment(&out, "orchestra-finished");
    assert_eq!((finished.notice.title.as_str(), finished.occurrence.as_deref()), ("Finito, 4 chat in 3 min", Some("180000")));
    assert_eq!(finished.notice.sender, Some(Sender::Orchestra { root: Some("root".into()) }));
    assert_eq!(moment(&out, "orchestra-held").notice.title, "Una risposta in attesa di consegna");
    assert_eq!((moment(&out, "orchestra-paused").notice.title.as_str(), moment(&out, "orchestra-paused").occurrence.as_deref()), ("3 risposte in attesa di consegna", Some("12")));
    assert_eq!(moment(&out, "orchestra-delivery-failed").notice.title, "Consegna non riuscita");
    assert_eq!((moment(&out, "orchestra-failed").notice.title.as_str(), moment(&out, "orchestra-failed").occurrence.as_deref()), ("Tempo scaduto", Some("t7")));
    assert_eq!((moment(&out, "orchestra-stalled").notice.title.as_str(), moment(&out, "orchestra-stalled").occurrence.as_deref()), ("Nessun progresso", Some("t8")));
    // Only a turn of half a minute or more is news when it ends out of sight.
    let done = moment(&out, "chat-finished");
    assert_eq!((done.notice.title.as_str(), done.conversation_id.as_deref(), done.occurrence.as_deref()), ("Ha finito", Some("long"), Some("t5")));
    assert_eq!(done.notice.chat_name.as_deref(), Some("Chat long"));
}

#[test]
fn a_fork_that_failed_a_provider_that_does_not_answer_and_an_account_that_needs_the_person() {
    let mut d = Deriver::default();
    let before = vec![chat("a", json!({})), chat("asked", json!({})), chat("net", json!({ "state": "running" })), chat("auth", json!({ "state": "running", "provider": "claude", "providerInstanceId": "claude:work" })), chat("limit", json!({ "state": "running" }))];
    Base { conversations: before, ..base() }.derive(&mut d);
    let failure = |class: &str| json!({ "turnId": "t", "provider": "codex", "failure": { "class": class, "message": "", "evidence": "structured", "retryable": false } });
    let after = vec![
        chat("a", json!({})),
        chat("asked", json!({ "forkOutcome": { "id": "o2", "ok": false, "at": 1, "turnId": "t", "open": "asked" } })),
        chat("net", json!({ "state": "failed", "resume": failure("transport") })),
        chat("auth", json!({ "state": "failed", "provider": "claude", "providerInstanceId": "claude:work", "resume": { "turnId": "t", "provider": "claude", "failure": { "class": "auth", "message": "", "evidence": "structured", "retryable": false, "need": "signin" } } })),
        chat("limit", json!({ "state": "failed", "resume": failure("usage_limit") })),
    ];
    // The need comes with the failure, before the core's push of the accounts' needs.
    let out = Base { conversations: after.clone(), ..base() }.derive(&mut d);
    // The limit's own notice says a usage limit, the account's standing one its need: neither twice.
    assert_eq!(topics(&out), ["chat-failed", "fork-failed", "provider-down"]);
    let fork = moment(&out, "fork-failed");
    assert_eq!((fork.notice.title.as_str(), fork.notice.body.as_deref(), fork.occurrence.as_deref()), ("Fork non riuscito", Some("Non è stato creato."), Some("fork-failed:o2")));
    let down = moment(&out, "provider-down");
    assert_eq!((down.notice.title.as_str(), down.notice.body.as_deref(), down.notice.source.as_deref(), down.conversation_id.as_deref()), ("Codex non risponde", Some("La rete c'è: è il servizio."), Some("codex"), None));
    assert_eq!(moment(&out, "chat-failed").notice.body.as_deref(), Some("Connessione interrotta."));
    // The provider answers again: said once, when a turn of it ends well.
    let mut back = after;
    back[2] = chat("net", json!({ "state": "running" }));
    Base { conversations: back.clone(), ..base() }.derive(&mut d);
    back[2] = chat("net", json!({ "state": "completed" }));
    let out = Base { conversations: back, ..base() }.derive(&mut d);
    assert_eq!((moment(&out, "provider-back").notice.title.as_str(), moment(&out, "provider-back").notice.short.as_deref()), ("Codex risponde di nuovo", Some("Codex di nuovo su")));
    // A refusal that says no need is the chat's own, said even while its account's need stands
    // (derive.ts: `failure.need`, not the accounts' list).
    let mut d = Deriver::default();
    let running = vec![chat("a", json!({})), chat("auth", json!({ "state": "running", "provider": "claude", "providerInstanceId": "claude:work" }))];
    let needs = vec![("claude:work".to_string(), "signin".to_string())];
    Base { conversations: running, needs: needs.clone(), ..base() }.derive(&mut d);
    let refused = vec![chat("a", json!({})), chat("auth", json!({ "state": "failed", "provider": "claude", "providerInstanceId": "claude:work", "resume": { "turnId": "t", "provider": "claude", "failure": { "class": "auth", "message": "", "evidence": "text", "retryable": false } } }))];
    let out = Base { conversations: refused, needs, ..base() }.derive(&mut d);
    assert_eq!(topics(&out), ["chat-failed"]);
    assert_eq!(moment(&out, "chat-failed").notice.body.as_deref(), Some("L'account ha bisogno di te."));
}

// ── model: the policy (notch/model.ts) ───────────────────────────────────────────

#[test]
fn each_topic_has_its_class_its_time_and_its_place_in_the_settings() {
    use Category::*;
    use Severity::*;
    let class = |topic: &str| {
        let r = model::notice_class(topic);
        (r.severity, r.category, r.persistent)
    };
    for (topic, want) in [
        ("ask", (Block, Ask, true)),
        ("chat-elsewhere", (Block, Connect, true)),
        ("done", (Ok, Background, false)),
        ("later", (Warn, Reminders, false)),
        ("orchestra-budget", (Block, Orchestra, true)),
        ("orchestra-full", (Block, Orchestra, true)),
        ("orchestra-failed", (Error, Orchestra, false)),
        ("orchestra-delivery-failed", (Error, Orchestra, false)),
        ("orchestra-held", (Warn, Orchestra, false)),
        ("orchestra-stalled", (Warn, Orchestra, false)),
        ("orchestra-paused", (Info, Orchestra, false)),
        ("orchestra-finished", (Info, Orchestra, false)),
        ("orchestra-done", (Info, Orchestra, false)),
        ("limit-near", (Warn, Limits, false)),
        ("limit-reached", (Warn, Limits, false)),
        ("limit-reset", (Info, Limits, false)),
        ("credits-out", (Warn, Limits, false)),
        ("billing-refused", (Block, Providers, true)),
        ("login-expired", (Block, Providers, true)),
        ("key-invalid", (Block, Providers, true)),
        ("net-down", (Error, Errors, true)),
        ("core-down", (Error, Errors, true)),
        ("net-back", (Ok, Errors, false)),
        ("provider-back", (Ok, Errors, false)),
        ("provider-down", (Error, Errors, false)),
        ("chat-failed", (Error, Errors, false)),
        ("fork-failed", (Error, Background, false)),
        ("fork-done", (Ok, Background, false)),
        ("chat-finished", (Info, Background, false)),
        ("model-swapped", (Info, Providers, false)),
        ("update", (Info, Providers, false)),
    ] {
        assert_eq!(class(topic), want, "{topic}");
    }
    assert_eq!([Ok, Info, Warn, Error, Block].map(|s| model::life_ms(s, model::Duration::Normal)), [2400., 5000., 8000., 10000., 6000.]);
    assert_eq!(model::life_ms(Warn, model::Duration::Short), 8000. * 0.6);
    assert_eq!(model::life_ms(Warn, model::Duration::Long), 8000. * 1.6);
    assert!(model::action_needs_arming("allow") && model::action_needs_arming("deny") && model::action_needs_arming("more") && !model::action_needs_arming("open"));
}

#[test]
fn the_settings_decide_what_may_be_said() {
    let all = enabled_settings();
    assert!(["ask", "chat-failed", "limit-near", "update", "call"].iter().all(|t| model::notification_allowed(t, &all, 0.)));
    let off = Settings::default();
    // Off: only a live call shows.
    assert!(model::notification_allowed("call", &off, 0.) && !model::notification_allowed("ask", &off, 0.) && !model::notification_allowed("net-down", &off, 0.));
    let mut no_errors = enabled_settings();
    no_errors.categories[Category::ALL.iter().position(|c| *c == Category::Errors).unwrap()] = false;
    no_errors.categories[Category::ALL.iter().position(|c| *c == Category::Providers).unwrap()] = false;
    // Network and core state, a login gone, a key, a payment: always said.
    assert!(!model::notification_allowed("chat-failed", &no_errors, 0.) && !model::notification_allowed("model-swapped", &no_errors, 0.));
    for required in ["net-down", "core-down", "net-back", "core-back", "login-expired", "key-invalid", "billing-refused"] {
        assert!(model::notification_allowed(required, &no_errors, 0.), "{required}");
    }
    // «Non disturbare»: only what blocks passes, while the person lets it.
    let dnd = Settings { dnd: model::Dnd::Hour, dnd_until: Some(100.), ..enabled_settings() };
    assert!(dnd.dnd_active(50.) && !dnd.dnd_active(100.));
    assert!(model::notification_allowed("ask", &dnd, 50.) && !model::notification_allowed("chat-failed", &dnd, 50.) && model::notification_allowed("chat-failed", &dnd, 150.));
    assert!(!model::notification_allowed("ask", &Settings { dnd_pass_blocking: false, ..dnd.clone() }, 50.));
    assert!(Settings { dnd: model::Dnd::On, ..enabled_settings() }.dnd_active(1e15));
    // The core's document, read field by field.
    let read = Settings::read(&json!({ "enabled": false, "categories": { "limits": false }, "orchestraFinished": "each", "limitThreshold": 80, "limitReset": false, "duration": "long", "dnd": "morning", "dndUntil": 5, "dndPassBlocking": false,
        "muted": [{ "provider": "claude", "account": "claude:default", "window": "five_hour", "resetsAt": 9 }, { "broken": true }] }));
    assert!(!read.enabled && !read.category(Category::Limits) && read.category(Category::Ask) && read.orchestra_each && !read.limit_reset && !read.dnd_pass_blocking);
    assert_eq!((read.limit_threshold, read.duration, read.dnd, read.dnd_until, read.muted.len()), (80., model::Duration::Long, model::Dnd::Morning, Some(5.), 1));
    assert_eq!(read.muted[0].key(), "claude\u{0}claude:default\u{0}five_hour");
    assert_eq!(Settings::read(&json!({})), Settings::default());
}

#[test]
fn a_usage_window_is_said_in_the_persons_words() {
    let label = |id: &str, kind: Option<&str>, minutes: Option<f64>| model::usage_window_label(id, kind, minutes);
    assert_eq!(label("credits", None, None), "crediti");
    assert_eq!(label("model:opus", None, None), "settimanale opus");
    assert_eq!(label("seven_day", None, None), "settimanale");
    assert_eq!(label("x", Some("weekly"), None), "settimanale");
    assert_eq!(label("secondary", None, None), "settimanale");
    assert_eq!(label("x", None, Some(10080.)), "settimanale");
    assert_eq!(label("x", Some("monthly"), None), "mensile");
    assert_eq!(label("x", None, Some(300.)), "5 ore");
    assert_eq!(label("x", None, Some(45.)), "45 min");
    assert_eq!(label("five_hour", None, None), "5 ore");
    assert_eq!(label("primary", Some("session"), None), "5 ore");
    assert_eq!(label("altro", None, None), "altro");
}

// ── bind: the queue's contents and their buttons (derive.test.ts «the binder») ────

#[test]
fn what_stands_is_pushed_once_removed_when_over_and_kept_away_once_closed() {
    let (mut q, mut b, mut d) = (enabled_queue(), Binder::new(false), Deriver::default());
    b.apply(Base { online: false, ..base() }.derive(&mut d), &mut q, 1.);
    assert!(q.get("net").is_some());
    b.apply(base().derive(&mut d), &mut q, 2.);
    // «Di nuovo in rete» takes the place of «Senza rete».
    assert_eq!(q.activities().iter().map(|a| topic_of(&q, &a.id)).collect::<Vec<_>>(), ["net-back"]);
    let limit = || standing_notice("credits:x", notice("credits-out", "Crediti finiti"));
    b.apply(only(vec![limit()]), &mut q, 3.);
    assert!(q.dismiss("credits:x"));
    b.apply(only(vec![limit()]), &mut q, 4.);
    assert!(q.get("credits:x").is_none());
    // Over, then true again: it is news again.
    b.apply(only(vec![]), &mut q, 5.);
    b.apply(only(vec![limit()]), &mut q, 6.);
    assert!(q.get("credits:x").is_some());
    // Closed in one period, it is news again in the next.
    let period = |p: &str| Standing::Notice { key: "orchestra-budget:r".into(), notice: notice("orchestra-budget", "Il budget è finito"), root: None, period: Some(p.into()), account: None, need: None };
    b.apply(only(vec![period("1")]), &mut q, 7.);
    assert!(q.close("orchestra-budget:r"));
    b.apply(only(vec![period("1")]), &mut q, 8.);
    assert!(q.get("orchestra-budget:r").is_none());
    b.apply(only(vec![period("2")]), &mut q, 9.);
    assert!(q.get("orchestra-budget:r").is_some());
}

#[test]
fn reached_arrives_as_itself_over_the_same_accounts_near_pill() {
    let (mut q, mut b) = (enabled_queue(), Binder::new(false));
    let about = |topic: &str, title: &str| NoticeData { provider: Some("Claude".into()), source: Some("claude:A".into()), ..notice(topic, title) };
    b.apply(said(vec![Moment { notice: about("limit-near", "Limite al 93 %"), conversation_id: None, occurrence: None }]), &mut q, 1.);
    let first = q.get("limit:claude:A").unwrap().clone();
    b.apply(only(vec![standing_notice("limit:claude:A", about("limit-reached", "Limite raggiunto"))]), &mut q, 2.);
    let now = q.get("limit:claude:A").unwrap();
    assert_eq!(topic_of(&q, "limit:claude:A"), "limit-reached");
    assert_ne!(now.seq, first.seq);
    assert_ne!(now.alert_seq, first.alert_seq);
}

#[test]
fn a_paired_computers_chat_waiting_is_a_notice_with_apri_alone_opening_it_by_its_key() {
    let (mut q, mut b, mut d) = (enabled_queue(), Binder::new(false), Deriver::default());
    let key = "PIN/chat/c1";
    let out = Base { elsewhere: vec![ElsewhereChat { key: key.into(), title: "Rifare il menu del sito".into(), computer: "Studio".into() }], ..base() }.derive(&mut d);
    b.apply(out, &mut q, 1.);
    let id = format!("elsewhere:{key}");
    let act = q.get(&id).unwrap();
    let Data::Notice(data) = &act.data else { panic!() };
    assert_eq!((data.topic.as_str(), data.title.as_str(), data.short.as_deref()), ("chat-elsewhere", "Rifare il menu del sito", Some("Aspetta te")));
    assert_eq!(data.body.as_deref(), Some("Su «Studio»: aspetta una tua risposta."));
    assert_eq!(data.sender, Some(Sender::Connect { computer: "Studio".into() }));
    // No allow, no deny: nothing of it is answered from the island.
    assert_eq!(labels(&q, &id), ["Apri"]);
    assert_eq!(act.actions[0].run, Act::OpenElsewhere(key.into()));
    let p = act.presentation.as_ref().unwrap();
    assert_eq!((p.severity, p.category, p.subject.as_str(), p.text.as_str()), (Severity::Block, Category::Connect, "Cadrega", "Aspetta te"));
    assert!(act.persistent && act.rest == model::Rest::Minimal);
    b.apply(base().derive(&mut d), &mut q, 2.);
    assert!(q.get(&id).is_none());
}

#[test]
fn a_permission_is_answered_here_only_when_its_whole_request_is_plainly_shown() {
    let ask = |detail: &str, resource: Option<&str>| {
        let mut a = approval("p1", "b", detail);
        a.resource = resource.map(str::to_string);
        let (mut q, mut b) = (enabled_queue(), Binder::new(false));
        b.apply(only(vec![Standing::Ask { key: "ask:p1".into(), approval: a, title: Some("Refactor".into()), provider: Some(cadrega_core_client::Provider::Claude), orchestra: false }]), &mut q, 1.);
        q.get("ask:p1").unwrap().clone()
    };
    let short = ask("pnpm test", Some("package.json"));
    assert_eq!(short.actions.iter().map(|a| (a.id, a.label.as_str())).collect::<Vec<_>>(), [("open", "Apri"), ("deny", "Rifiuta"), ("allow", "Consenti")]);
    assert_eq!(short.actions[2].run, Act::Resolve { approval: "p1".into(), allow: true, option: Some("once".into()) });
    assert_eq!(short.actions[1].run, Act::Resolve { approval: "p1".into(), allow: false, option: None });
    assert_eq!(short.actions[0].run, Act::Open("b".into()));
    // What «Rifiuta» and «Consenti» stand for: this approval, with exactly this text.
    assert_eq!(short.actions[2].key.as_deref(), Some("p1\u{0}package.json\npnpm test"));
    assert_eq!(short.label, "«Refactor» chiede il permesso: Vuole eseguire un comando");
    let p = short.presentation.as_ref().unwrap();
    assert_eq!((p.subject.as_str(), p.text.as_str(), p.code.as_deref(), &p.sender), ("Refactor", "Vuole eseguire un comando", Some("package.json\npnpm test"), &Sender::provider("claude")));
    // The answer first, then «Apri», then «Rifiuta» (the card's buttons, the first the full one).
    assert_eq!(p.actions.iter().map(|a| (a.id, a.requires_arming)).collect::<Vec<_>>(), [("allow", true), ("open", false), ("deny", true)]);
    assert!(short.persistent && !short.dismissible && short.priority == priority::BLOCKING);
    // Too long, too many lines, a space at an end, a hidden character: only opened.
    for detail in ["x".repeat(241), "a\nb\nc\nd".to_string(), "rm file ".to_string(), "rm \u{202e}file".to_string(), "a\tb".to_string()] {
        assert_eq!(ask(&detail, None).actions.iter().map(|a| a.id).collect::<Vec<_>>(), ["open"], "{detail:?}");
    }
    let request = bind::full_request(&"x".repeat(240), None);
    assert!(request.whole && request.fits);
    let hidden = bind::full_request("rm \u{200b}file", None);
    assert!(hidden.whole && !hidden.fits);
    assert!(!bind::full_request(&"x".repeat(241), None).whole);
    // The resource is not said twice when it is the detail itself.
    assert_eq!(bind::full_request("ls", Some("ls")).parts, vec![("ls".to_string(), true)]);
    // A question: «Apri e rispondi», never an answer from here.
    let mut q = approval("q1", "b", "Quale ramo uso?");
    q.questions = Some(json!([{ "id": "x" }]));
    let data = bind::ask_from_approval(&q, "Refactor", None, true);
    assert_eq!((data.title.as_str(), data.question_text.as_deref()), ("Ti fa una domanda", Some("Quale ramo uso?")));
    let asked = bind::ask_activity(data, None);
    assert_eq!(asked.actions.iter().map(|a| a.label.as_str()).collect::<Vec<_>>(), ["Apri", "Apri e rispondi"]);
    assert_eq!(asked.label, "«Refactor» ti fa una domanda: Ti fa una domanda");
}

#[test]
fn concedi_joins_a_used_up_budget_with_the_amount_the_tree_offers() {
    let (mut q, mut b) = (enabled_queue(), Binder::new(false));
    let over = |topic: &str| Standing::Notice { key: format!("{topic}:r"), notice: NoticeData { chat: Some("r".into()), ..notice(topic, "Il budget è finito") }, root: Some("r".into()), period: Some("1".into()), account: None, need: None };
    b.apply(only(vec![over("orchestra-budget")]), &mut q, 1.);
    assert_eq!(labels(&q, "orchestra-budget:r"), ["Apri"]);
    let (ask, what) = b.asks.pop().unwrap();
    assert_eq!(what, Ask::More { root: "r".into(), budget: true });
    b.offered(ask, Some(15.), &mut q, 2.);
    let act = q.get("orchestra-budget:r").unwrap();
    assert_eq!(labels(&q, "orchestra-budget:r"), ["Apri", "Concedi altri $15"]);
    assert_eq!(act.actions[1].run, Act::AllowMore { root: "r".into(), budget: true, amount: 15. });
    assert_eq!((act.actions[1].key.as_deref(), act.actions[1].dismisses), (Some("budget:15"), true));
    // «Concedi» is the answer: the card's full button.
    assert_eq!(act.presentation.as_ref().unwrap().actions.iter().map(|a| a.id).collect::<Vec<_>>(), ["more", "open"]);
    // An answer for an offer of a notice that left and came again is dropped.
    b.apply(only(vec![]), &mut q, 3.);
    b.apply(only(vec![over("orchestra-full")]), &mut q, 4.);
    let (stale, _) = (ask, ());
    b.offered(stale, Some(99.), &mut q, 5.);
    assert_eq!(labels(&q, "orchestra-full:r"), ["Apri"]);
    let (ask, what) = b.asks.pop().unwrap();
    assert_eq!(what, Ask::More { root: "r".into(), budget: false });
    b.offered(ask, Some(24.), &mut q, 6.);
    assert_eq!(labels(&q, "orchestra-full:r"), ["Apri", "Concedi altre 24"]);
    // What the tree offers (orchestraSpend.tsx `moreBudget`, orchestraChats.tsx `moreChats`).
    assert_eq!(more_amount(Some(&json!({ "budget": { "limit": 30, "more": 15 } })), true, None, None), Some(15.));
    assert_eq!(more_amount(None, true, Some(2.), None), Some(5.));
    assert_eq!(more_amount(None, true, Some(40.), Some(10.)), Some(40.));
    assert_eq!(more_amount(Some(&json!({ "chats": { "used": 16, "limit": 40, "more": 16 } })), false, None, None), Some(24.));
    assert_eq!(more_amount(Some(&json!({ "chats": { "used": 2, "limit": 4 } })), false, None, None), Some(8.));
    assert_eq!(more_amount(None, false, None, None), None);
}

#[test]
fn a_reminder_is_said_with_its_three_buttons_and_returns_as_its_pill_when_it_was_said_already() {
    let (mut q, mut b) = (enabled_queue(), Binder::new(false));
    let later = |until: f64| Standing::Later { key: "later:c".into(), reminder: Reminder { chat: "c".into(), title: "Migrazione".into(), until, note: Some("Riprendere dagli indici".into()) } };
    b.apply(only(vec![later(900.)]), &mut q, 1000.);
    let act = q.get("later:c").unwrap().clone();
    assert_eq!(act.actions.iter().map(|a| (a.label.as_str(), a.run.clone())).collect::<Vec<_>>(), [("Apri", Act::OpenLater("c".into())), ("Fra 1 ora", Act::PutOff("c".into())), ("Fatto", Act::TakeLater("c".into()))]);
    assert!(act.actions.iter().all(|a| a.key.as_deref() == Some("later:c:900")));
    assert_eq!(act.label, "Ricordamelo: «Migrazione». Riprendere dagli indici");
    assert!(!act.dismissible && act.alert.is_some() && act.priority == priority::ATTENTION);
    let p = act.presentation.as_ref().unwrap();
    assert_eq!((p.severity, p.category, &p.sender, p.subject.as_str(), p.text.as_str()), (Severity::Warn, Category::Reminders, &Sender::Reminder, "Migrazione", "Riprendere dagli indici"));
    // Seen and gone, then back with the same time (its take never reached the core): no arrival.
    q.present(Some(act.seq), 1000.);
    assert_eq!(q.prune(1000. + 8000.), ["later:c"]);
    b.apply(only(vec![later(900.)]), &mut q, 10_000.);
    assert!(q.get("later:c").is_none(), "seen and left: not again while it stands");
    b.apply(only(vec![]), &mut q, 10_001.);
    b.apply(only(vec![later(900.)]), &mut q, 10_002.);
    assert_eq!(q.get("later:c").unwrap().alert, Alert::Off);
    // Put off: another reminder, another arrival, other buttons.
    b.apply(only(vec![]), &mut q, 10_003.);
    b.apply(only(vec![later(5000.)]), &mut q, 10_004.);
    assert!(q.get("later:c").unwrap().alert.is_some());
    assert_eq!(bind::LATER_PUT_OFF, 3_600_000.);
}

#[test]
fn a_moments_apri_stands_for_where_it_goes_and_what_it_tells() {
    let (mut q, mut b) = (enabled_queue(), Binder::new(false));
    let held = Moment { notice: NoticeData { chat: Some("r".into()), chat_name: Some("Lavoro".into()), count: Some(2), sender: Some(Sender::Orchestra { root: Some("r".into()) }), ..notice("orchestra-held", "2 risposte in attesa di consegna") }, conversation_id: Some("r".into()), occurrence: Some("12".into()) };
    b.apply(said(vec![held.clone()]), &mut q, 1.);
    // One notice for a tree and a topic, whatever chat of it speaks.
    let id = json!(["r", "orchestra-held"]).to_string();
    let act = q.get(&id).unwrap();
    assert_eq!(act.actions.iter().map(|a| (a.id, a.label.as_str(), a.key.as_deref())).collect::<Vec<_>>(), [("deliver", "Consegna ora", Some("12")), ("open", "Apri", Some("open:r:12"))]);
    assert_eq!(act.actions[0].run, Act::Deliver { chat: "r".into(), resume: false, since: Some("12".into()) });
    assert!(act.actions[1].dismisses && act.actions[1].compact);
    let paused = Moment { notice: NoticeData { topic: "orchestra-paused".into(), ..held.notice.clone() }, ..held.clone() };
    b.apply(said(vec![paused]), &mut q, 2.);
    assert_eq!(labels(&q, &json!(["r", "orchestra-paused"]).to_string()), ["Riprendi", "Apri"]);
    // A chat's own moment keeps its occurrence, so a press armed on one never acts on the next.
    let failed = |turn: &str| Moment { notice: NoticeData { chat: Some("b".into()), ..notice("chat-failed", "«B» si è fermata") }, conversation_id: Some("b".into()), occurrence: Some(turn.into()) };
    b.apply(said(vec![failed("t1")]), &mut q, 3.);
    let first = q.get("chat:b").unwrap().seq;
    b.apply(said(vec![failed("t2")]), &mut q, 4.);
    assert_ne!(q.get("chat:b").unwrap().seq, first);
    assert_eq!(q.get("chat:b").unwrap().actions[0].key.as_deref(), Some("open:b:t2"));
    // What the ledger is asked for, and by which name.
    assert_eq!(bind::moment_identity(&failed("t1")), Some(model::Identity { key: "chat-failed:b".into(), occurrence: "t1".into() }));
    assert_eq!(bind::moment_identity(&held), None);
    let ask = Standing::Ask { key: "ask:p1".into(), approval: approval("p1", "b", "ls"), title: None, provider: None, orchestra: false };
    assert_eq!(bind::standing_identity(&ask), Some(model::Identity { key: "ask:b:p1".into(), occurrence: "p1".into() }));
    let update = Standing::Update { key: "update:codex".into(), update: ProviderUpdate { provider: "codex".into(), label: "Codex".into(), installed: "1".into(), latest: "2".into(), via: "cli".into() } };
    assert_eq!(bind::standing_identity(&update), Some(model::Identity { key: r#"["provider","codex","2"]"#.into(), occurrence: "2".into() }));
    assert_eq!(bind::standing_identity(&standing_notice("net", notice("net-down", "Senza rete"))), None);
}

#[test]
fn with_the_ledger_a_trees_burst_is_one_notice_the_core_grants() {
    let (mut q, mut b) = (enabled_queue(), Binder::new(true));
    let failed = Moment { notice: NoticeData { chat: Some("c".into()), sender: Some(Sender::Orchestra { root: Some("r".into()) }), ..notice("orchestra-failed", "«C» non è riuscita") }, conversation_id: Some("c".into()), occurrence: Some("t1".into()) };
    b.apply(said(vec![failed]), &mut q, 1.);
    assert!(q.activities().is_empty(), "said only once the core grants it");
    let (ask, what) = b.asks.pop().unwrap();
    assert_eq!(what, Ask::Group { key: r#"["r","orchestra-failed",null]"#.into(), occurrence: r#"["c","t1",null]"#.into(), cooldown: 3000, count: None });
    b.granted(ask, true, Some(3), &mut q, 2.);
    let act = q.get(&json!(["r", "orchestra-failed"]).to_string()).unwrap();
    assert_eq!(act.presentation.as_ref().unwrap().count, 3);
    // Not granted: another window said it.
    let again = Moment { notice: NoticeData { sender: Some(Sender::Orchestra { root: Some("r".into()) }), ..notice("orchestra-done", "«D» ha finito") }, conversation_id: Some("d".into()), occurrence: None };
    b.apply(said(vec![again]), &mut q, 3.);
    let (ask, what) = b.asks.pop().unwrap();
    assert!(matches!(what, Ask::Group { cooldown: 60000, .. }));
    b.granted(ask, false, None, &mut q, 4.);
    assert_eq!(q.activities().len(), 1);
}

// ── queue and machine (island/queue.test.ts, machine.test.ts) ────────────────────

fn timed(id: &str, topic: &str) -> model::ActivityInput {
    bind::notice_activity(NoticeData { chat: Some(id.into()), ..notice(topic, id) }, Some(id.into()), None, vec![])
}

#[test]
fn the_queue_ranks_by_priority_then_the_newest_and_keeps_what_was_closed_or_expired() {
    let mut q = Queue::default();
    q.push(timed("info", "chat-finished"), 1.);
    q.push(timed("attention", "chat-failed"), 2.);
    q.push(timed("blocking", "limit-reached"), 3.);
    q.push(timed("attention-2", "model-swapped"), 4.);
    assert_eq!(q.activities().iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["blocking", "attention-2", "attention", "info"]);
    // A timed notification spends its time only while it is the one drawn.
    assert_eq!(q.next_expiry(), None);
    let seq = q.get("attention").unwrap().seq;
    q.present(Some(seq), 10.);
    assert_eq!(q.next_expiry(), Some(10. + 10000.));
    // Under the pointer time stands still, and it gets back what it stood still.
    q.hold(HoldReason::Pointer, 1000.);
    assert_eq!((q.next_expiry(), q.prune(50_000.).len(), q.paused_at()), (None, 0, Some(1000.)));
    q.release(HoldReason::Pointer, 4000.);
    assert_eq!(q.next_expiry(), Some(10. + 10000. + 3000.));
    // Another comes in front: its unspent time waits with it.
    q.present(Some(q.get("blocking").unwrap().seq), 5010.);
    assert_eq!(q.get("attention").unwrap().remaining_ms, Some(8000.));
    assert_eq!(q.prune(1e9), ["blocking"]);
    assert_eq!((q.ending("blocking"), q.ending("attention")), (Some(Ending::Expired), None));
    assert!(q.dismiss("attention") && q.ending("attention") == Some(Ending::Closed));
    assert_eq!(q.closed.len(), 1);
    // What is not dismissible is not closed by the person; its owner removes it, with no ending.
    q.push(timed("net", "net-down"), 5.);
    assert!(!q.dismiss("net") && q.remove("net") && q.ending("net").is_none());
    // One of a group replaces the other.
    q.push(bind::notice_activity(notice("net-down", "Senza rete"), None, None, vec![]), 6.);
    q.push(bind::notice_activity(notice("net-back", "Di nuovo in rete"), None, None, vec![]), 7.);
    assert_eq!(q.get("net").map(|a| a.label.as_str()), Some("Di nuovo in rete"));
    // Past its limit the lowest that do not stay leave.
    let mut small = Queue::new(2);
    for (i, topic) in ["chat-finished", "chat-failed", "limit-reached"].iter().enumerate() {
        small.push(timed(topic, topic), i as f64);
    }
    assert_eq!(small.activities().iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["limit-reached", "chat-failed"]);
}

fn synced(q: &Queue, s: State, now: f64) -> State {
    machine::reduce(s, Event::Sync { activities: q.activities().to_vec(), now })
}

#[test]
fn an_arrival_peeks_then_rests_and_a_card_opens_only_by_the_persons_hand() {
    let mut q = Queue::default();
    let mut s = State::default();
    assert_eq!(machine::view(&s).mode, Mode::Hidden);
    q.push(bind::ask_activity(bind::ask_from_approval(&approval("p1", "b", "pnpm test"), "Refactor", None, false), Some("once".into())), 0.);
    s = synced(&q, s, 0.);
    // It comes to the front as its line (never a card by itself), for its time.
    assert_eq!((s.mode, s.expanded_by, s.alert_until), (Mode::Compact, Some(ExpandedBy::Alert), Some(6000.)));
    assert_eq!(machine::next_wake(&s), Some(6000.));
    assert_eq!(machine::reduce(s.clone(), Event::Tick { now: 5999. }).mode, Mode::Compact);
    s = machine::reduce(s, Event::Tick { now: 6000. });
    // A request that stays rests as its mark alone, with how many wait.
    assert_eq!((s.mode, s.expanded_by, machine::next_wake(&s)), (Mode::Minimal, None, None));
    assert_eq!(machine::view(&s).resting_count, 1);
    // The person opens it, and closes it.
    s = machine::reduce(s, Event::Toggle { id: None, now: 7000. });
    assert_eq!((s.mode, s.expanded_by), (Mode::Expanded, Some(ExpandedBy::User)));
    s = machine::reduce(s, Event::Toggle { id: None, now: 8000. });
    assert_eq!(s.mode, Mode::Minimal);
    // News arrives behind the mark: it takes the line for its time, then the mark is back.
    q.push(timed("b", "chat-finished"), 9000.);
    s = synced(&q, s, 9000.);
    let v = machine::view(&s);
    assert_eq!((v.mode, v.main.as_ref().map(|a| a.id.as_str()), v.secondary.as_ref().map(|a| a.id.as_str()), v.more, v.total), (Mode::Compact, Some("b"), Some("ask:p1"), 0, 2));
    q.present(v.main.as_ref().map(|a| a.seq), 9000.);
    q.prune(9000. + 5000.);
    s = synced(&q, s, 14_000.);
    assert_eq!((s.mode, s.focus_id.as_deref()), (Mode::Minimal, Some("ask:p1")));
    // Nothing left: nothing shows.
    q.remove("ask:p1");
    s = synced(&q, s, 15_000.);
    assert_eq!((s.mode, machine::view(&s).main), (Mode::Hidden, None));
}

#[test]
fn making_way_closes_an_open_card_shows_nothing_and_takes_its_place_back_after() {
    let mut q = Queue::default();
    q.push(timed("b", "chat-failed"), 0.);
    let mut s = synced(&q, State::default(), 0.);
    s = machine::reduce(s, Event::Expand { id: None, now: 1. });
    assert_eq!(s.mode, Mode::Expanded);
    s = machine::reduce(s, Event::Quiet { on: true, now: 2. });
    // A menu or a modal confirmation under it: an open card goes back to its pill, and nothing is drawn.
    assert_eq!((s.mode, s.quiet), (Mode::Compact, true));
    let v = machine::view(&s);
    assert_eq!((v.mode, v.main, v.secondary), (Mode::Hidden, None, None));
    s = machine::reduce(s, Event::Quiet { on: false, now: 3. });
    assert_eq!(machine::view(&s).mode, Mode::Compact);
}

#[test]
fn in_a_burst_each_takes_its_turn_and_what_else_waits_is_the_lines_count() {
    let mut q = Queue::default();
    let mut s = State::default();
    for (i, id) in ["one", "two", "three"].iter().enumerate() {
        q.push(timed(id, "chat-failed"), i as f64);
    }
    s = synced(&q, s, 3.);
    let v = machine::view(&s);
    // The newest first; the others wait their turn, counted on the line.
    assert_eq!((v.main.as_ref().map(|a| a.id.as_str()), v.total, v.more, s.pending_alerts.len()), (Some("three"), 3, 1, 2));
    // «+N»: the person passes to the next.
    s = machine::reduce(s, Event::Focus { id: "two".into(), now: 4. });
    assert_eq!((s.focus_id.as_deref(), s.pinned_id.as_deref()), (Some("two"), Some("two")));
    // Under the pointer nothing moves; when it leaves, what waited has its turn.
    let mut held = machine::reduce(synced(&q, State::default(), 3.), Event::Hold { now: 5. });
    q.push(timed("four", "limit-reached"), 6.);
    held = synced(&q, held, 6.);
    assert_eq!(held.focus_id.as_deref(), Some("three"));
    assert!(held.pending_alerts.contains(&"four".to_string()));
}

// ── words («Segno») ──────────────────────────────────────────────────────────────

#[test]
fn the_capsules_words_and_small_rules_are_the_web_builds() {
    assert_eq!(words::ticks(0., 90.), [Tick::Off; 5]);
    assert_eq!(words::ticks(50., 90.), [Tick::On, Tick::On, Tick::On, Tick::Off, Tick::Off]);
    assert_eq!(words::ticks(92., 90.), [Tick::On, Tick::On, Tick::On, Tick::On, Tick::Warn]);
    assert_eq!(words::ticks(100., 90.), [Tick::On, Tick::On, Tick::On, Tick::On, Tick::Danger]);
    assert_eq!([words::usage_level(10., 90.), words::usage_level(90., 90.), words::usage_level(100., 90.)], [Level::Under, Level::Near, Level::Reached]);
    assert_eq!(["session", "five_hour", "weekly", "seven_day", "monthly", "credits", "model:opus", "5 ore", ""].map(words::window_label), ["5 h", "5 h", "settimana", "settimana", "mese", "crediti", "settimana opus", "5 ore", ""]);
    let now = 1_700_000_000_000.;
    assert_eq!(words::reset_label(None, now), "");
    assert_eq!(words::reset_label(Some(now - 1.), now), "");
    assert_eq!(words::reset_label(Some(now + 20. * 60_000.), now), "reset fra 20 min");
    assert_eq!(words::reset_label(Some(now + 20_000.), now), "reset fra 1 min");
    assert_eq!(words::reset_label(Some(now + 2. * 3_600_000.), now), "reset fra 2 h");
    let far = now + 30. * 86_400_000.;
    assert_eq!(words::reset_label(Some(far), now), format!("reset {}", words::local(far).day_month()));
    let row = |pct: f64, resets_at: Option<f64>| model::UsageRow { provider: "claude".into(), account: "claude:default".into(), label: "Claudio".into(), pct, window: "five_hour".into(), window_label: "5 ore".into(), resets_at };
    assert_eq!(words::usage_words(&row(92.4, Some(now + 20. * 60_000.)), now, true), (Some("92%".into()), "5 ore · reset fra 20 min".into()));
    assert_eq!(words::usage_words(&row(92.4, Some(now + 20. * 60_000.)), now, false), (Some("92%".into()), String::new()));
    // At the limit there is room for one thing: the reset, or the share when there is none.
    assert_eq!(words::usage_words(&row(100., Some(now + 20. * 60_000.)), now, false), (None, "reset fra 20 min".into()));
    assert_eq!(words::usage_words(&row(120., None), now, true), (Some("100%".into()), String::new()));
    assert_eq!(words::usage_detail(&row(92.4, Some(now + 2. * 3_600_000.)), now), "92% · 5 ore · reset fra 2 h");
    assert_eq!([0., 8_000., 252_000., 3_729_000.].map(words::format_duration), ["0:00", "0:08", "4:12", "1:02:09"]);
    assert_eq!([Severity::Ok, Severity::Info, Severity::Warn, Severity::Error, Severity::Block].map(words::badge_of), [None, None, None, Some(Badge::Error), Some(Badge::Ask)]);
    assert_eq!([Severity::Error, Severity::Warn, Severity::Info].map(words::word_tone), [Some(Ink::Danger), Some(Ink::Warn), None]);
    assert_eq!([Severity::Warn, Severity::Error].map(words::text_tone), [Some(Ink::Warn), None]);
    assert_eq!(["codex", "claude", "grok", "meta", "antigravity", "opencode", "mistral", "x"].map(words::provider_label), ["Codex", "Claude", "Grok", "Muse", "Antigravity", "OpenCode", "Mistral", "x"]);
    assert_eq!(["meta", "demo", "codex", "opencode", "mistral"].map(words::adapter_label), ["Muse Code", "Diagnostic", "Codex", "OpenCode", "Mistral Vibe"]);
    assert_eq!(words::account_name("opencode:default", &std::collections::HashMap::new()), "OpenCode");
    assert_eq!((words::adapter_of("claude:work"), words::instance_id("codex", None), words::instance_id("codex", Some("codex:2"))), ("claude", "codex:default".to_string(), "codex:2".to_string()));
    let failure = |class: &str, reset_at: Option<f64>| cadrega_core_client::TurnFailure { class: class.into(), message: String::new(), code: None, reset_at, windows: vec![], evidence: "structured".into(), retryable: false, need: None };
    assert_eq!(["rate_limit", "context_limit", "auth", "transport", "other"].map(|c| words::failure_word(&failure(c, None), now)), ["provider occupato, si può riprovare", "non entra più nel contesto", "l'account ha bisogno di te", "connessione interrotta", "errore del provider"]);
    assert_eq!(words::failure_word(&failure("usage_limit", None), now), "limite d'uso raggiunto");
    let at = now + 60_000.;
    let clock = words::local(at);
    let want = if clock.same_day(words::local(now)) { format!("limite d'uso raggiunto, si azzera alle {}", clock.time()) } else { format!("limite d'uso raggiunto, si azzera {} alle {}", clock.weekday_day_month(), clock.time()) };
    assert_eq!(words::failure_word(&failure("usage_limit", Some(at)), now), want);
    assert_eq!(words::failure_body(Some(&failure("auth", None)), now).as_deref(), Some("L'account ha bisogno di te."));
    let update = model::UpdateData { provider_id: "codex".into(), provider: "Codex".into(), installed: "0.169.1".into(), latest: "0.170.0".into(), via: "cli".into() };
    assert_eq!((words::update_title(&update), words::update_text(&update), words::update_body(&update)), ("Codex 0.170.0 è uscita".into(), "0.170.0 è uscita".into(), "Hai la 0.169.1. Le chat aperte finiscono con quella di adesso.".into()));
    assert_eq!(words::update_body(&model::UpdateData { via: "cadrega".into(), ..update.clone() }), "Cadrega porta la 0.169.1: la nuova arriva col prossimo aggiornamento di Cadrega.");
    assert_eq!(words::update_body(&model::UpdateData { via: "self".into(), ..update }), "Hai la 0.169.1. Codex si aggiorna da solo al prossimo avvio.");
}

// ── the engine: what shows, and what a press does ────────────────────────────────

#[test]
fn a_permission_out_of_front_shows_as_its_line_then_its_mark_and_its_card_holds_the_answer() {
    let mut e = engine();
    let world = Base { approvals: vec![approval("p1", "b", "pnpm test --filter core")], conversations: vec![chat("a", json!({})), chat("b", json!({ "title": "Refactor del core", "provider": "claude" }))], ..base() };
    world.feed(&mut e, true);
    e.step(1_000_000., false, false);
    let shown = e.shown(1_000_000., Some(436.)).unwrap();
    assert_eq!((shown.mode, shown.id.as_str(), shown.kind, shown.severity), (Mode::Compact, "ask:p1", Kind::Ask, Some(Severity::Block)));
    assert_eq!(shown.line, Line::Text { subject: "Refactor del core".into(), word: None, text: Some(("Vuole eseguire un comando".into(), None)) });
    assert_eq!((shown.mark.sender.clone(), shown.mark.badge, shown.mark.ring.clone()), (Sender::provider("claude"), Some(Badge::Ask), None));
    // Short enough to be read whole on the line: drawn there, beside the «Consenti» that answers it.
    assert_eq!(shown.inline.as_deref(), Some("pnpm test --filter core"));
    let allow = shown.action.clone().unwrap();
    assert_eq!((allow.action.label.as_str(), allow.guarded, allow.armed), ("Consenti", true, false));
    assert!(!shown.close && shown.waiting == 0 && shown.card.is_none() && shown.by_alert);
    // In a narrow column the request is not drawn on the line: «Apri».
    assert_eq!(e.shown(1_000_000., Some(300.)).unwrap().action.unwrap().action.label, "Apri");
    // A press before it has been seen for half a second does nothing.
    e.shown(1_000_000., Some(436.));
    assert_eq!(e.press("ask:p1", shown.seq, &allow.action, allow.slot, 1_000_100.), None);
    // Its time over, it rests as its mark alone.
    e.step(1_006_000., false, false);
    let rest = e.shown(1_006_000., Some(436.)).unwrap();
    assert_eq!((rest.mode, rest.resting, rest.action.is_none(), rest.inline.is_none()), (Mode::Minimal, 1, true, true));
    // Opened: the request's parts, and full buttons, the answer first.
    e.toggle(1_006_100.);
    e.step(1_006_100., false, false);
    let open = e.shown(1_006_100., Some(436.)).unwrap();
    let card = open.card.clone().unwrap();
    assert_eq!((open.mode, card.request.clone(), card.request_cut, card.note.clone(), card.code.clone()), (Mode::Expanded, vec![("pnpm test --filter core".to_string(), true)], false, None, None));
    assert_eq!(card.buttons.iter().map(|b| (b.action.label.as_str(), b.primary, b.guarded, b.armed)).collect::<Vec<_>>(), [("Consenti", true, true, false), ("Apri", false, false, true), ("Rifiuta", false, true, false)]);
    assert!(open.action.is_none() && open.inline.is_none());
    // Armed once seen unchanged for half a second: the answer goes out with the option for once.
    assert_eq!(e.press("ask:p1", open.seq, &card.buttons[0].action, Slot::Card, 1_006_300.), None);
    assert!(e.shown(1_006_700., Some(436.)).unwrap().card.unwrap().buttons[0].armed);
    assert_eq!(e.press("ask:p1", open.seq, &card.buttons[0].action, Slot::Card, 1_006_700.), Some(Act::Resolve { approval: "p1".into(), allow: true, option: Some("once".into()) }));
    assert_eq!(e.mode(), Mode::Minimal);
    // Answered anywhere: gone.
    Base { approvals: vec![], ..world }.feed(&mut e, true);
    e.step(1_007_000., false, false);
    assert_eq!(e.shown(1_007_000., Some(436.)), None);
    assert_eq!(e.wake_at(1_007_000.), None, "nothing to wait for at rest");
}

#[test]
fn a_press_acts_only_on_what_was_drawn_when_it_was_pressed() {
    let mut e = engine();
    let world = Base { approvals: vec![approval("p1", "b", "pnpm test")], ..base() };
    world.feed(&mut e, true);
    e.step(1_000_000., false, false);
    e.toggle(1_000_000.);
    let open = e.shown(1_000_000., Some(436.)).unwrap();
    let card = open.card.unwrap();
    let apri = card.buttons.iter().find(|b| b.action.id == "open").unwrap().action.clone();
    // Another occurrence, an action that no longer shows the same: nothing runs.
    assert_eq!(e.press("ask:p1", open.seq + 1, &apri, Slot::Card, 1_001_000.), None);
    assert_eq!(e.press("ask:p9", open.seq, &apri, Slot::Card, 1_001_000.), None);
    assert_eq!(e.press("ask:p1", open.seq, &model::Action { label: "Apri tutto".into(), ..apri.clone() }, Slot::Card, 1_001_000.), None);
    // The request changed under the button: «Consenti» for the old text answers nothing.
    let allow = card.buttons[0].action.clone();
    Base { approvals: vec![approval("p1", "b", "rm -rf build")], ..base() }.feed(&mut e, true);
    e.step(1_002_000., false, false);
    e.shown(1_002_000., Some(436.));
    assert_eq!(e.press("ask:p1", open.seq, &allow, Slot::Card, 1_003_000.), None);
    // «Apri» as drawn opens the chat, and the card goes back to its mark.
    let open = e.shown(1_003_000., Some(436.)).unwrap();
    let apri = open.card.unwrap().buttons.iter().find(|b| b.action.id == "open").unwrap().action.clone();
    assert_eq!(e.press("ask:p1", open.seq, &apri, Slot::Card, 1_003_000.), Some(Act::Open("b".into())));
    assert_eq!(e.mode(), Mode::Minimal);
    // Out of sight no button arms, and none acts.
    e.toggle(1_004_000.);
    e.step(1_004_000., true, false);
    let away = e.shown(1_004_000., Some(436.)).unwrap();
    let allow = away.card.unwrap().buttons[0].action.clone();
    assert_eq!(e.press("ask:p1", away.seq, &allow, Slot::Card, 1_010_000.), None);
}

#[test]
fn making_way_shows_nothing_and_takes_no_click_and_the_window_out_of_sight_stops_time() {
    let mut e = engine();
    let world = Base { conversations: vec![chat("a", json!({})), chat("b", json!({ "state": "running" }))], ..base() };
    world.feed(&mut e, true);
    Base { conversations: vec![chat("a", json!({})), chat("b", json!({ "state": "failed" }))], ..base() }.feed(&mut e, true);
    e.step(1_000_000., false, false);
    let shown = e.shown(1_000_000., Some(436.)).unwrap();
    assert_eq!(shown.line, Line::Text { subject: "Chat b".into(), word: Some(("Fermata".into(), Some(Ink::Danger))), text: Some(("«Chat b» fermata".into(), None)) });
    assert_eq!((shown.mark.badge, shown.close, shown.action.as_ref().map(|b| b.action.label.as_str())), (Some(Badge::Error), true, Some("Apri")));
    let ring = shown.mark.ring.unwrap();
    assert!(ring.running && ring.left == 1.);
    // A menu or a dialog under it: nothing is drawn, no pointer is taken, no press acts.
    e.step(1_001_000., false, true);
    assert_eq!((e.shown(1_001_000., Some(436.)), e.mode()), (None, Mode::Hidden));
    e.pointer(true, 1_001_000.);
    assert_eq!(e.queue.paused_at(), Some(1_001_000.), "held only by making way, not by a pointer it cannot have");
    // Its time did not run meanwhile: back, it has all but the second it showed.
    e.step(1_005_000., false, false);
    let back = e.shown(1_005_000., Some(436.)).unwrap();
    assert_eq!(back.mark.ring.unwrap().left_ms, 9000.);
    // The window out of sight: time stands still, and it is there when the person is back.
    e.step(1_006_000., true, false);
    e.step(2_000_000., true, false);
    assert!(e.shown(2_000_000., Some(436.)).is_some());
    e.step(2_000_000., false, false);
    assert_eq!(e.shown(2_000_000., Some(436.)).unwrap().mark.ring.unwrap().left_ms, 8000.);
    // Under the pointer the ring stands still; its × closes it, and it leaves.
    e.pointer(true, 2_001_000.);
    assert!(!e.shown(2_005_000., Some(436.)).unwrap().mark.ring.unwrap().running);
    let dismiss = model::Action::new(model::DISMISS, "Chiudi", Act::None);
    assert_eq!(e.press(&shown.id, shown.seq, &dismiss, Slot::Line, 2_005_000.), None);
    e.step(2_005_000., false, false);
    assert_eq!(e.shown(2_005_000., Some(436.)), None);
}

#[test]
fn the_most_important_is_in_front_and_what_else_waits_is_counted_and_passed_to() {
    let mut e = engine();
    let world = |approvals: Vec<Approval>, online: bool| Base { approvals, online, ..base() };
    world(vec![approval("p1", "b", "ls")], false).feed(&mut e, true);
    e.step(1_000_000., false, false);
    // What blocks the work comes before what only wants a look.
    let shown = e.shown(1_000_000., Some(436.)).unwrap();
    assert_eq!((shown.id.as_str(), shown.waiting), ("ask:p1", 1));
    e.next(1_000_100.);
    let next = e.shown(1_000_100., Some(436.)).unwrap();
    assert_eq!(next.id, "net");
    assert_eq!(next.line, Line::Text { subject: "Cadrega".into(), word: None, text: Some(("Senza rete".into(), None)) });
    // The network down is not the person's to close, and it stays: no ×, no ring.
    assert!(!next.close && next.mark.ring.is_none() && next.mark.badge == Some(Badge::Error));
    e.next(1_000_200.);
    assert_eq!(e.front_id().as_deref(), Some("ask:p1"));
    // A press beside the island closes an open card, and only an open card.
    assert!(!e.outside(1_000_300.));
    e.toggle(1_000_300.);
    assert!(e.outside(1_000_400.) && e.mode() != Mode::Expanded);
    // Two requests at rest: the mark says how many.
    world(vec![approval("p1", "b", "ls"), approval("p2", "b", "pwd")], true).feed(&mut e, true);
    // Each arrival has its turn («Di nuovo in rete» among them), then the mark is back.
    for at in [1_100_000., 1_110_000., 1_120_000., 1_130_000.] {
        e.step(at, false, false);
    }
    let rest = e.shown(1_130_000., Some(436.)).unwrap();
    assert_eq!((rest.mode, rest.resting), (Mode::Minimal, 2));
}

#[test]
fn the_settings_keep_a_category_quiet_and_do_not_disturb_brings_nothing_forward() {
    let mut e = engine();
    let mut quiet = enabled_settings();
    quiet.categories[Category::ALL.iter().position(|c| *c == Category::Connect).unwrap()] = false;
    e.set_settings(quiet);
    let world = Base { elsewhere: vec![ElsewhereChat { key: "PIN/chat/c1".into(), title: "Menu".into(), computer: "Studio".into() }], approvals: vec![approval("p1", "b", "ls")], ..base() };
    world.feed(&mut e, true);
    e.step(1_000_000., false, false);
    assert_eq!(e.queue.activities().iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["ask:p1"]);
    // «Non disturbare»: what blocks still appears, as its resting mark only.
    e.set_settings(Settings { dnd: model::Dnd::On, ..enabled_settings() });
    world.feed(&mut e, true);
    e.step(1_001_000., false, false);
    assert!(e.calm(1_001_000.));
    assert!(e.queue.activities().iter().all(|a| a.alert == Alert::Off));
    assert_eq!(e.shown(1_001_000., Some(436.)).unwrap().mode, Mode::Minimal);
    // Turned off: nothing is said.
    e.set_settings(Settings::default());
    world.feed(&mut e, true);
    e.step(1_002_000., false, false);
    assert_eq!(e.shown(1_002_000., Some(436.)), None);
}

#[test]
fn while_its_page_says_them_moments_are_not_kept_for_later() {
    let mut e = engine();
    Base { conversations: vec![chat("a", json!({})), chat("b", json!({ "state": "running" }))], ..base() }.feed(&mut e, true);
    Base { conversations: vec![chat("a", json!({})), chat("b", json!({ "state": "failed" }))], approvals: vec![approval("p1", "b", "ls")], ..base() }.feed(&mut e, false);
    // What stands is kept (it is true), what just happened was the page's to say.
    assert_eq!(e.queue.activities().iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["ask:p1"]);
}

/// The requests the engine sent since last asked, by method.
fn calls(e: &mut Engine) -> Vec<(u64, &'static str, Value)> {
    e.take_effects().into_iter().filter_map(|effect| match effect.what {
        Wanted::Call { method, params } => Some((effect.id, method, params)),
        Wanted::More { .. } => None,
    }).collect()
}

#[test]
fn with_a_core_each_occurrence_is_claimed_before_it_shows_and_settled_once_drawn() {
    let mut e = Engine::new(true, "me".into());
    let world = Base { approvals: vec![approval("p1", "b", "ls")], ..base() };
    world.feed(&mut e, true);
    // Its settings and the providers' versions are read first; nothing is said before.
    let first = calls(&mut e);
    assert_eq!(first.iter().map(|c| c.1).collect::<Vec<_>>(), ["notifications.settings.read", "provider.versions"]);
    assert!(e.queue.activities().is_empty());
    e.reply(first[0].0, Ok(json!({ "settings": { "enabled": true }, "revision": 1 })), 1_000_000.);
    e.reply(first[1].0, Ok(json!({ "versions": [{ "provider": "codex", "label": "Codex", "installed": "0.169.1", "latest": "0.170.0", "newer": true, "via": "cli" }, { "provider": "grok", "label": "Grok", "installed": "1", "latest": "1", "newer": false, "via": "cli" }] })), 1_000_000.);
    assert!(e.feed_due(1_000_000.));
    world.feed(&mut e, true);
    e.step(1_000_000., false, false);
    assert_eq!(e.queue.activities().iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["ask:p1", "update:codex"]);
    // Not shown until the ledger grants it to this window.
    assert_eq!(e.shown(1_000_000., Some(436.)), None);
    let sent = calls(&mut e);
    let claim = sent.iter().find(|c| c.1 == "notifications.claim").unwrap();
    assert_eq!(claim.2, json!({ "consumer": "me", "key": "ask:b:p1", "occurrence": "p1" }));
    assert!(sent.iter().any(|c| c.1 == "notifications.limits"));
    e.reply(claim.0, Ok(json!({ "granted": true, "token": "tok", "until": 1_010_000 })), 1_000_100.);
    e.step(1_000_100., false, false);
    assert_eq!(e.shown(1_000_100., Some(436.)).map(|s| s.id), Some("ask:p1".to_string()));
    // Drawn once: the core is told it was presented, and the occurrence is no longer the ledger's.
    e.drawn();
    e.step(1_000_200., false, false);
    let sent = calls(&mut e);
    let settle = sent.iter().find(|c| c.1 == "notifications.settle").unwrap();
    assert_eq!(settle.2, json!({ "token": "tok", "consumer": "me", "status": "presented" }));
    e.reply(settle.0, Ok(json!({ "saved": true })), 1_000_300.);
    assert_eq!(e.queue.get("ask:p1").unwrap().receipt, None);
    // Another window presented the update: it does not arrive here again, and leaves.
    world.feed(&mut e, true);
    e.next(1_000_400.);
    e.step(1_000_400., false, false);
    assert_eq!(e.front_id().as_deref(), Some("update:codex"));
    let sent = calls(&mut e);
    let claim = sent.iter().find(|c| c.1 == "notifications.claim").unwrap();
    assert_eq!(claim.2["key"], r#"["provider","codex","0.170.0"]"#);
    e.reply(claim.0, Ok(json!({ "granted": false })), 1_000_500.);
    assert!(e.queue.get("update:codex").is_none());
    // A request another window presented stays here at rest, without an arrival.
    let mut other = Engine::new(true, "you".into());
    world.feed(&mut other, true);
    let first = calls(&mut other);
    other.reply(first[0].0, Ok(json!({ "settings": { "enabled": true } })), 0.);
    world.feed(&mut other, true);
    other.step(1_000_000., false, false);
    let claim = calls(&mut other).into_iter().find(|c| c.1 == "notifications.claim").unwrap();
    other.reply(claim.0, Ok(json!({ "granted": false })), 1_000_100.);
    other.step(1_000_100., false, false);
    let rest = other.shown(1_000_100., Some(436.)).unwrap();
    assert_eq!((rest.id.as_str(), rest.mode), ("ask:p1", Mode::Minimal));
}

#[test]
fn a_limit_is_said_by_the_cores_ledger_with_its_account_its_window_and_its_two_buttons() {
    let mut e = Engine::new(true, "me".into());
    base().feed(&mut e, true);
    let first = calls(&mut e);
    e.reply(first[0].0, Ok(json!({ "settings": { "enabled": true } })), 1_000_000.);
    e.pushed("usage", &json!({ "type": "usage", "snapshot": { "accounts": [
        { "provider": "claude", "instanceId": "claude:default", "limits": { "windows": [{ "id": "five_hour", "kind": "session", "windowMinutes": 300 }] } },
        { "provider": "claude", "instanceId": "claude:work" }] } }));
    let world = Base { conversations: vec![chat("a", json!({})), chat("b", json!({ "provider": "claude", "state": "failed", "resume": { "turnId": "t", "provider": "claude", "failure": { "class": "usage_limit", "message": "", "evidence": "structured", "retryable": false } } }))], ..base() };
    world.feed(&mut e, true);
    e.step(1_000_000., false, false);
    let sent = calls(&mut e);
    // A provider with several accounts: their names are the catalog's.
    let names = sent.iter().find(|c| c.1 == "models.list").unwrap();
    e.reply(names.0, Ok(json!({ "models": [], "accounts": [{ "id": "claude:default", "name": "Claudio" }] })), 1_000_000.);
    let limits = sent.iter().find(|c| c.1 == "notifications.limits").unwrap();
    let resets = 1_000_000. + 20. * 60_000.;
    e.reply(limits.0, Ok(json!({ "nextWake": 1_500_000, "events": [{ "stage": "near", "occurrence": "o1", "cycle": { "provider": "claude", "account": "claude:default", "window": "five_hour", "pct": 92.4, "resetsAt": resets, "stage": "near" } }] })), 1_000_000.);
    let act = e.queue.get("limit:o1").unwrap().clone();
    assert_eq!(topic_of(&e.queue, "limit:o1"), "limit-near");
    assert_eq!(act.actions.iter().map(|a| (a.id, a.label.as_str())).collect::<Vec<_>>(), [("providers", "Apri"), ("mute", "Silenzia")]);
    assert_eq!(act.actions[0].run, Act::OpenProviders(Some("claude:default".into())));
    assert!(matches!(&act.actions[1].run, Act::Mute(m) if m.key() == "claude\u{0}claude:default\u{0}five_hour" && m.resets_at == Some(resets)));
    let p = act.presentation.as_ref().unwrap();
    assert_eq!((p.subject.as_str(), p.text.as_str(), p.count, p.usage.len()), ("Claudio", "Limite al 92%", 1, 1));
    assert_eq!((p.usage[0].label.as_str(), p.usage[0].window_label.as_str()), ("Claudio", "5 ore"));
    assert_eq!(act.receipt, Some(model::Identity { key: "limit".into(), occurrence: "o1".into() }));
    assert_eq!(e.wake_at(1_000_000.).is_some_and(|at| at <= 1_500_000.), true);
    // Granted and shown: a segment of five ticks, the last one amber, its share and its reset.
    e.step(1_000_100., false, false);
    let claim = calls(&mut e).into_iter().find(|c| c.1 == "notifications.claim").unwrap();
    e.reply(claim.0, Ok(json!({ "token": "t", "until": 1_100_000 })), 1_000_200.);
    e.step(1_000_200., false, false);
    let shown = e.shown(1_000_200., Some(436.)).unwrap();
    let Line::Usage(segments) = &shown.line else { panic!("{:?}", shown.line) };
    assert_eq!((segments[0].label.as_str(), segments[0].ticks, segments[0].pct.clone(), segments[0].rest.as_str()), ("Claudio", words::ticks(92.4, 90.), Some(("92%".into(), Level::Near)), "5 ore · reset fra 20 min"));
    // Closed by the person: the ledger is told, so it is not said again in this window's cycle.
    let dismiss = model::Action::new(model::DISMISS, "Chiudi", Act::None);
    e.press("limit:o1", shown.seq, &dismiss, Slot::Line, 1_000_300.);
    e.take_closed();
    let told = calls(&mut e);
    let dismissed = told.iter().find(|c| c.1 == "notifications.dismiss").unwrap();
    assert_eq!(dismissed.2["cycle"]["stage"], "near");
    assert_eq!(dismissed.2["cycle"]["account"], "claude:default");
    // A window silenced: its event is not said, and the ledger is told so.
    e.set_settings(Settings { muted: vec![model::Mute { provider: "claude".into(), account: "claude:default".into(), window: "five_hour".into(), resets_at: Some(resets) }], ..enabled_settings() });
    e.pushed("usage", &json!({ "snapshot": { "accounts": [] } }));
    e.step(1_000_400., false, false);
    let limits = calls(&mut e).into_iter().find(|c| c.1 == "notifications.limits").unwrap();
    e.reply(limits.0, Ok(json!({ "nextWake": null, "events": [{ "stage": "reached", "occurrence": "o2", "cycle": { "provider": "claude", "account": "claude:default", "window": "five_hour", "pct": 100, "resetsAt": resets } }] })), 1_000_500.);
    assert!(e.queue.get("limit:o2").is_none());
    assert!(calls(&mut e).iter().any(|c| c.1 == "notifications.claim" && c.2["suppressed"] == true && c.2["occurrence"] == "o2"));
}

#[test]
fn a_first_read_that_fails_is_asked_again_and_a_limit_waits_for_its_accounts_name() {
    let mut e = Engine::new(true, "me".into());
    base().feed(&mut e, true);
    let first = calls(&mut e);
    // The core not up yet: the island goes on with the defaults, and asks again a little later.
    e.reply(first[0].0, Err("the core cannot be reached".into()), 1_000_000.);
    e.reply(first[1].0, Err("the core cannot be reached".into()), 1_000_000.);
    assert_eq!(e.wake_at(1_000_000.), Some(1_004_000.));
    e.step(1_003_000., false, false);
    let meanwhile = calls(&mut e);
    assert!(meanwhile.iter().all(|c| c.1 != "notifications.settings.read"));
    e.step(1_004_000., false, false);
    let again = calls(&mut e);
    assert_eq!(again.iter().filter(|c| c.1 == "notifications.settings.read" || c.1 == "provider.versions").count(), 2);
    let settings = again.iter().find(|c| c.1 == "notifications.settings.read").unwrap();
    e.reply(settings.0, Ok(json!({ "settings": { "enabled": true, "limitThreshold": 80 } })), 1_004_100.);
    // The ledger's limit before the accounts' names: held until they are read, then said by name.
    let limits = meanwhile.iter().find(|c| c.1 == "notifications.limits").unwrap();
    e.reply(limits.0, Ok(json!({ "nextWake": null, "events": [{ "stage": "reached", "occurrence": "o1", "cycle": { "provider": "codex", "account": "codex:2", "window": "seven_day", "pct": 100, "resetsAt": null } }] })), 1_004_200.);
    assert!(e.queue.get("limit:o1").is_none());
    let names = calls(&mut e).into_iter().find(|c| c.1 == "models.list").expect("the catalog is read for the name");
    e.reply(names.0, Ok(json!({ "models": [{ "provider": "codex", "providerInstanceId": "codex:2", "accountName": "Codex 2" }] })), 1_004_300.);
    let p = e.queue.get("limit:o1").unwrap().presentation.clone().unwrap();
    assert_eq!((p.text.as_str(), p.usage[0].label.as_str(), p.usage[0].window_label.as_str(), p.limit_threshold), ("Limite raggiunto", "Codex 2", "settimanale", 80.));
    assert_eq!(topic_of(&e.queue, "limit:o1"), "limit-reached");
}

#[test]
fn the_engine_reads_what_only_the_stream_tells() {
    let mut e = engine();
    e.pushed("accounts", &json!({ "type": "accounts", "needs": { "claude:work": "billing" }, "only": "needs" }));
    e.pushed("provider.versions", &json!({ "type": "provider.versions", "versions": { "versions": [{ "provider": "codex", "label": "Codex", "installed": "1", "latest": "2", "newer": true, "via": "self" }], "checkedAt": 1, "checking": false } }));
    assert!(e.feed_due(0.));
    base().feed(&mut e, true);
    assert!(!e.feed_due(0.));
    assert_eq!(e.queue.activities().iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["account:claude:work", "update:codex"]);
    let need = e.queue.get("account:claude:work").unwrap();
    assert_eq!(need.actions[0].run, Act::OpenProviders(Some("claude:work".into())));
    assert_eq!(need.actions[0].key.as_deref(), Some("account:claude:work:billing"));
    // An update: the provider in bold, what is out; its card says how it comes.
    e.step(10., false, false);
    e.next(11.);
    e.toggle(12.);
    let shown = e.shown(12., Some(436.)).unwrap();
    assert_eq!(shown.line, Line::Text { subject: "Codex".into(), word: None, text: Some(("2 è uscita".into(), None)) });
    let card = shown.card.unwrap();
    assert_eq!(card.detail.as_deref(), Some("Hai la 1. Codex si aggiorna da solo al prossimo avvio."));
    assert_eq!(card.buttons.iter().map(|b| b.action.label.as_str()).collect::<Vec<_>>(), ["Provider"]);
    // The needs gone: its notice with them.
    e.pushed("accounts", &json!({ "needs": {}, "only": "needs" }));
    base().feed(&mut e, true);
    assert!(e.queue.get("account:claude:work").is_none());
}

#[test]
fn the_scenes_play_into_the_real_queue() {
    for (name, want) in [("notice", vec!["limit:Claude"]), ("ask", vec!["ask:scene-ask"]), ("call", vec!["call"]), ("two", vec!["ask:scene-ask", "update:codex"]), ("later", vec!["later:scene-later"]), ("later-two", vec!["later:scene-later", "later:scene-later-2"])] {
        let mut q = Queue::default();
        play_scene(&mut q, name, 1_000_000.);
        assert_eq!(q.activities().iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), want, "{name}");
    }
    assert_eq!(scene_parts("ask@1500"), ("ask", Duration::from_millis(1500)));
    assert_eq!(scene_parts("call"), ("call", Duration::ZERO));
    let mut e = engine();
    play_scene(&mut e.queue, "later", 1_000_000.);
    e.step(1_000_000., false, false);
    let shown = e.shown(1_000_000., Some(436.)).unwrap();
    assert_eq!(shown.line, Line::Text { subject: "Promemoria".into(), word: None, text: Some(("Migrazione dello schema v16: «Riprendere dagli indici mancanti»".into(), Some(Ink::Warn))) });
    assert_eq!((shown.mark.sender, shown.action.unwrap().action.label.as_str().to_string(), shown.close), (Sender::Reminder, "Apri".to_string(), false));
    let mut call = engine();
    play_scene(&mut call.queue, "call", 1_000_000.);
    call.step(1_000_000., false, false);
    let shown = call.shown(1_000_000., Some(436.)).unwrap();
    assert_eq!(shown.line, Line::Text { subject: "Isola dinamica".into(), word: None, text: Some(("In linea · 1:14".into(), None)) });
}

// ── the shell: where it sits, what it takes, its page ────────────────────────────

/// K as the broker says it, with two chats: «Aspetta» waiting, «Quieta» not, «Vecchia» waiting
/// but archived (live, access ok, same wire unless told).
fn studio(live: bool) -> crate::broker::model::ComputerEntry {
    let pin = "A".repeat(43);
    let mut computers = crate::broker::Computers::default();
    let list = format!(r#"{{"type":"computers","list":[{{"computer":"{pin}","name":"Studio","incarnation":"1:2:3","status":{{"reach":{{"state":"reachable"}},"access":{{"state":"ok"}},"version":{{"state":"same","here":"1"}}}}}}]}}"#);
    // `archived` only when true: the broker's wire says only `true` (protocol.rs `yes`).
    let row = |id: &str, title: &str, waiting: bool, archived: bool| format!(r#"{{"id":"{id}","title":"{title}","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":{waiting}{}}}"#, if archived { r#","archived":true"# } else { "" });
    let rows = [row("w", "Aspetta", true, false), row("q", "Quieta", false, false), row("o", "Vecchia", true, true)].join(",");
    let catalog = format!(r#"{{"type":"catalog","computer":"{pin}","incarnation":"1:2:3","generation":{{"start":"00112233aabbccdd","n":1}},"live":{live},"total":3,"rows":[{rows}]}}"#);
    for line in [list, catalog] {
        computers.apply(1, crate::broker::protocol::FromBroker::parse(&line).unwrap_or_else(|| panic!("{line}")));
    }
    computers.entries()[0].clone()
}

/// P1b: the island is told a paired Computer's chats that wait for the person, by key, title
/// and Computer; not the one in front while seen, not one archived, nothing of a Computer hidden
/// or not read now (its stream not live).
#[test]
fn the_island_is_told_a_paired_computers_waiting_chats_and_nothing_else() {
    let key = format!("{}/chat/w", "A".repeat(43));
    let entries = [studio(true)];
    assert_eq!(waiting_elsewhere(&entries, |_| false, "here-chat", true), vec![(key.clone(), "Aspetta".to_string(), "Studio".to_string())]);
    assert_eq!(waiting_elsewhere(&entries, |_| false, &key, true), Vec::<(String, String, String)>::new(), "in front and seen");
    assert_eq!(waiting_elsewhere(&entries, |_| false, &key, false).len(), 1, "in front, the window out of sight");
    assert_eq!(waiting_elsewhere(&entries, |_| true, "here-chat", true), Vec::<(String, String, String)>::new(), "its Computer hidden");
    assert_eq!(waiting_elsewhere(&[studio(false)], |_| false, "here-chat", true), Vec::<(String, String, String)>::new(), "not read now");
    assert_eq!(waiting_elsewhere(&[], |_| false, "here-chat", true), Vec::<(String, String, String)>::new(), "the switch off: no broker, no entries");
    // No more than eight are told at once, whatever the Computers hold.
    let mut many = studio(true);
    let row = many.rows[0].clone();
    many.rows = (0..20).map(|i| { let mut r = row.clone(); r.id = format!("w{i}"); r }).collect();
    many.waiting = many.rows.iter().map(|r| r.id.clone()).collect();
    assert_eq!(waiting_elsewhere(&[many], |_| false, "here-chat", true).len(), ELSEWHERE_MAX);
}

/// The door's reading of P1b (I1): a title past 400 UTF-16 units or a Computer's name past 200
/// dropped the island's whole context at the contract. Cut in the shell, with «…», under both
/// bounds, emoji included: the island stays.
#[test]
fn a_very_long_title_or_name_from_a_computer_is_cut_and_the_island_stays() {
    for (title, name) in [("t".repeat(5000), "n".repeat(1000)), ("😀".repeat(5000), "😀".repeat(1000))] {
        let mut entry = studio(true);
        entry.name = name.clone();
        for row in entry.rows.iter_mut() {
            row.title = title.clone();
        }
        let told = waiting_elsewhere(&[entry], |_| false, "here-chat", true);
        assert_eq!(told.len(), 1);
        let (_, t, n) = &told[0];
        assert!(t.ends_with('…') && t.chars().count() == TITLE_MOST && t.encode_utf16().count() <= 400, "{}", t.encode_utf16().count());
        assert!(n.ends_with('…') && n.chars().count() == NAME_MOST && n.encode_utf16().count() <= 200, "{}", n.encode_utf16().count());
    }
    assert_eq!(clipped("Studio", NAME_MOST), "Studio", "a short one as it is");
}

/// The seventh reading of the shell (guscio-p1b-read.rs:48, :58): «Apri» took a key of the list
/// told before a catalog's change; and the chat in front stayed out of the island in the
/// Panoramica, where the person does not see it.
#[test]
fn apri_takes_only_a_chat_still_waiting_and_the_front_is_left_out_only_while_seen() {
    let key = format!("{}/chat/w", "A".repeat(43));
    let told = vec![key.clone()];
    let now = waiting_elsewhere(&[studio(true)], |_| false, "here-chat", true);
    assert!(still_elsewhere(&told, &now, &key));
    // Answered there meanwhile: no longer waiting, whatever was told.
    assert!(!still_elsewhere(&told, &[], &key), "a chat no longer waiting opened from the old list");
    // Waiting now but never told: not this notice's.
    assert!(!still_elsewhere(&[], &now, &key));
    assert!(front_seen(false, false, false));
    assert!(!front_seen(false, false, true), "in the Panoramica the chat in front is not seen");
    assert!(!front_seen(true, false, false) && !front_seen(false, true, false));
    assert_eq!(waiting_elsewhere(&[studio(true)], |_| false, &key, front_seen(false, false, true)).len(), 1, "told in the Panoramica");
}

#[test]
fn only_a_press_that_changes_columns_requests_a_new_placement() {
    let main = crate::front::Front::here("main").unwrap();
    let side = crate::front::Front::here("side").unwrap();
    let rect = crate::motion::Rect { x: 0., y: 80., w: 600., h: 500. };
    let mut notch = Notch {
        active_column: Some(main.clone()),
        columns: vec![(main.clone(), rect), (side.clone(), crate::motion::Rect { x: 400., ..rect })],
        ..Default::default()
    };
    assert!(!notch.column_press(120., 40.));
    assert!(!notch.column_press(120., 150.));
    assert!(notch.column_press(480., 150.));
    assert_eq!(notch.active_column, Some(side));
    assert!(!notch.column_press(480., 150.));
    assert!(notch.column_press(120., 150.));
    assert_eq!(notch.active_column, Some(main));
}

#[test]
fn an_expanded_notice_stays_clear_of_the_pinned_summary() {
    use crate::motion::Rect;
    for w in [360., 380., 468., 620., 733., 740., 741., 951., 1035., 1354.] {
        let column = Rect { x: 320., y: TOP, w, h: 800. };
        let card = crate::poses::summary_place(crate::poses::Pose::Split, column, column, None, 850.);
        let card = Rect { x: card.x, y: card.y, w: card.w, h: 320. };
        let clear = clear_summary(column, card);
        let ((x, y), page) = anchor(1750., Some(clear));
        assert!(x + page <= card.x || y >= card.y + card.h, "{w}: {clear:?}");
        assert!(x >= column.x && x + page <= column.x + w);
        if w < 741. {
            assert_eq!(y, card.y + card.h + 10.);
            assert_eq!(x + page / 2., column.x + w / 2.);
        }
        if w == 1354. { assert_eq!(clear, column); }
    }
}

#[test]
fn a_tall_floating_summary_never_pushes_the_notice_out_of_the_window() {
    use crate::motion::Rect;
    use crate::poses::{Pose, SUMMARY_BOTTOM};
    let window_h = 850.;
    for w in [360., 380., 468., 620., 680., 733., 740.] {
        let column = Rect { x: 320., y: TOP, w, h: window_h - TOP };
        let place = crate::poses::summary_place(Pose::Split, column, column, None, window_h);
        // As tall as a floating card gets: down to the window's bottom margin.
        let card = Rect { x: place.x, y: place.y, w: place.w, h: place.max_h };
        assert_eq!(card.y + card.h, window_h - SUMMARY_BOTTOM);
        let clear = clear_summary(column, card);
        let ((x, y), page) = anchor(1750., Some(clear));
        let seat = seat((x, y), page);
        assert!(seat.top + H <= window_h, "{w}: the notice stays inside the window ({} + {H})", seat.top);
        assert!(y >= TOP && x >= column.x && x + page <= column.x + w, "{w}: inside its column");
        let beside = card.x - column.x - 10.;
        if beside >= view::CARD_LEAST + 2. * view::MARGIN {
            assert!(x + page <= card.x, "{w}: beside the card when a notice fits there");
        } else {
            assert_eq!(clear, column, "{w}: no room beside or under it: the column's top");
        }
    }
    // A card that leaves room under it: the notice goes under it, as before.
    let column = Rect { x: 320., y: TOP, w: 620., h: window_h - TOP };
    let place = crate::poses::summary_place(Pose::Split, column, column, None, window_h);
    let card = Rect { x: place.x, y: place.y, w: place.w, h: 200. };
    assert_eq!(clear_summary(column, card).y, card.y + card.h + 10.);
}

#[test]
fn the_island_sits_at_the_top_centre_of_its_column_under_the_band() {
    assert_eq!(anchor(1200., None), ((370., TOP), W));
    let column = crate::motion::Rect { x: 700., y: 80., w: 240., h: 600. };
    assert_eq!(anchor(1200., Some(column)), ((706., 80.), 228.));
    assert_eq!(anchor(1800., Some(crate::motion::Rect { w: 1000., ..column })), ((970., 80.), W));
    assert_eq!(TOP, crate::layout::HEADER);
    // The capsule: centred on its place, a little under its top; its line never past the column,
    // its card 300 wide where the column allows and never wider than the line may be.
    let wide = seat((370., TOP), W);
    assert_eq!((wide.centre, wide.top, wide.room, wide.card), (600., TOP + DROP, 436., 300.));
    let narrow = seat((706., 80.), 228.);
    assert_eq!((narrow.centre, narrow.top, narrow.room, narrow.card), (820., 86., 204., 204.));
}

#[test]
fn its_window_is_the_capsule_itself_so_everything_beside_it_is_the_windows_own() {
    use window::{capsule, frame, Outline};
    let place = seat((370., TOP), W);
    // At rest its window is exactly the capsule: nothing of it lies beside what it draws.
    let pill = (212., 36.);
    let at = frame(&place, pill, pill);
    assert_eq!(at, [494., TOP + DROP, 212., 36.]);
    let shape = capsule(at, pill);
    assert_eq!((shape.x, shape.y, shape.w, shape.h), (494., TOP + DROP, 212., 36.));
    let notch = Notch { shown: Some(shape), ..Default::default() };
    assert!(notch.takes(600., TOP + DROP + 18.) && notch.takes(494., TOP + DROP));
    // Beside it the titlebar keeps dragging and the pages take their own, a pixel away.
    for (x, y) in [(493., TOP + DROP + 10.), (706., TOP + DROP + 10.), (600., TOP + DROP - 1.), (600., TOP + DROP + 36.), (10., 10.), (600., 300.)] {
        assert!(!notch.takes(x, y), "{x} {y}");
    }
    // The open card takes its own larger shape, and no more.
    let card = (300., 148.);
    let open = Notch { shown: Some(capsule(frame(&place, card, card), card)), ..Default::default() };
    assert!(open.takes(455., TOP + DROP + 140.) && !open.takes(455., TOP + DROP + 150.) && !open.takes(449., TOP + DROP + 10.));
    assert!(!notch.takes(455., TOP + DROP + 100.), "the pill does not take what its card would");
    // While it moves its window is large enough for the whole motion, and exact when it lands.
    let moving = frame(&place, (212., 36.), card);
    assert_eq!((moving[2], moving[3]), (300., 148.));
    let mid = capsule(moving, (250., 90.));
    assert_eq!((mid.x, mid.w, mid.h), (475., 250., 90.));
    // Nothing shows (nothing queued, or making way): nothing is taken anywhere.
    assert!(!Notch::default().takes(600., TOP + DROP + 10.));
    assert_eq!(Notch::default().shown_rect(), None);
    // The outline grows to its size and stops there, never past it; with reduced motion at once.
    let mut outline = Outline::at((212., 36.), 1.);
    let mut widest: f32 = 0.;
    let mut steps = 0;
    while outline.step(card, true, 1. / 60., false) {
        widest = widest.max(outline.size.0);
        steps += 1;
        assert!(steps < 120, "it comes to rest");
    }
    assert_eq!(outline.size, card);
    assert!(widest <= 300. && steps > 5, "{widest} in {steps} steps");
    let mut at_once = Outline::at((212., 36.), 0.);
    assert!(!at_once.step(card, true, 1. / 60., true));
    assert_eq!((at_once.size, at_once.alpha), (card, 1.));
    // Going: it fades where it is, in 0.12 s.
    let mut going = Outline::at(card, 1.);
    let mut frames = 0;
    while going.step(card, false, 1. / 60., false) {
        frames += 1;
    }
    assert!(going.alpha == 0. && (6..=9).contains(&frames), "{frames}");
}

#[test]
fn its_shape_goes_with_what_shows_it_and_the_helper_gone_leaves_the_shells_own_island() {
    let shape = crate::motion::Rect { x: 494., y: 50., w: 212., h: 36. };
    // Its page showing (the island as a page): where the window hands it the pointer.
    let mut page = Notch { shown: Some(shape), page_shows: true, elsewhere: vec!["k".into()], ..Default::default() };
    assert_eq!((page.shown_rect(), page.page_rect()), (Some(shape), Some(shape)));
    page.reset();
    assert_eq!((page.shown_rect(), page.page_rect(), page.elsewhere.len()), (None, None, 0));
    // The shell's own capsule: its window has the pointer, not a page; the helper lost changes nothing of it.
    let native = || Native { engine: engine(), stage: window::Stage::default(), read: None, scene: None, want: None, syncing: false };
    let mut own = Notch { shown: Some(shape), native: Some(native()), elsewhere: vec!["k".into()], ..Default::default() };
    assert_eq!((own.shown_rect(), own.page_rect()), (Some(shape), None));
    own.reset();
    assert_eq!((own.shown_rect(), own.elsewhere.len()), (Some(shape), 1));
    assert!(own.native.is_some());
}

#[test]
fn its_page_is_wanted_only_by_its_switch() {
    // Natively nothing opens a page: not at start, not a notice, not a call (Voce & Chiamate
    // 3.5: a call is the call layer's, call.rs).
    assert!(!wants_page(false));
    // With its switch the island is its page, whatever there is to say.
    assert!(wants_page(true));
    // Unset in a check's process: the shell draws it.
    assert!(!web());
    assert_eq!(crate::switches::web_notch(), None);
}

#[test]
fn a_shape_it_could_not_measure_takes_no_pointer() {
    assert_eq!(valid_shape(Some([10., 6., 200., 38.])), Some([10., 6., 200., 38.]));
    assert_eq!(valid_shape(Some([10., 6., 0., 38.])), None);
    assert_eq!(valid_shape(Some([f32::NAN, 6., 20., 38.])), None);
    assert_eq!(valid_shape(None), None);
}

/// Astra's third review, `T1_crashed_page_must_not_leave_the_new_page_muting_the_island`
/// (review-tests/third-native.rs), on the real code: the shell's own report handling
/// (`Surfaces::say`, as `Request::Occluded` calls it), the page gone as `FromHelper::Gone`
/// does it (`Surfaces::gone`), and the notch's own decision (`makes_way`).
#[test]
fn t1_crashed_page_must_not_leave_the_new_page_muting_the_island() {
    use crate::helper::Helper;
    use crate::protocol::SurfaceQuery;
    let (helper, _theirs) = Helper::piped();
    let mut surfaces = crate::surfaces::Surfaces::new();
    let id = crate::column::COMPOSER;
    surfaces.test_open(&helper, id, SurfaceQuery::Composer);
    surfaces.say(id, |s| s.occluded = true);
    assert!(makes_way(false, &surfaces));
    surfaces.gone(id);
    assert!(!makes_way(false, &surfaces));
    // A new document with no menu, which has not said anything yet.
    surfaces.test_open(&helper, id, SurfaceQuery::Composer);
    assert!(!makes_way(false, &surfaces), "new page inherited an occluded report from its crashed predecessor");
    // A layer over the window still makes it make way.
    assert!(makes_way(true, &surfaces));
}

#[test]
fn its_page_lies_over_every_window_wide_layer_and_is_not_one_of_the_timelines_islands() {
    // Settings and the overlay's page are placed at the default z of their container.
    let overlay = crate::surfaces::Place { top: true, ..crate::surfaces::Place::at_home(0., 0., 800., 600.) };
    assert!(Z > overlay.z);
    assert!(!NOTCH.starts_with("island:"));
    assert!(!NOTCH.contains('~'));
}

#[test]
fn its_switch_is_one_a_repositorys_run_alone_honours() {
    let lists: [&[&str]; 3] = [crate::installation::INSTALLATION, crate::installation::SET_FOR_CHILDREN, crate::installation::REPOSITORY_ONLY];
    assert_eq!(lists.iter().filter(|list| list.contains(&"CADREGA_WEB_NOTCH")).count(), 1);
    assert!(crate::installation::REPOSITORY_ONLY.contains(&"CADREGA_WEB_NOTCH"));
    assert!(crate::installation::PACKAGED.iter().all(|(name, _)| *name != "CADREGA_WEB_NOTCH"));
    // Its sibling, the scene for pictures and checks, is listed with it.
    assert!(crate::installation::REPOSITORY_ONLY.contains(&"CADREGA_NOTCH_SCENE"));
}

// ── the material: the menus' own, in Flat and Fumé, light and dark ───────────────

fn luminance(c: gpui::Hsla) -> f32 {
    let rgb: gpui::Rgba = c.into();
    let lin = |v: f32| if v <= 0.03928 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) };
    0.2126 * lin(rgb.r) + 0.7152 * lin(rgb.g) + 0.0722 * lin(rgb.b)
}
fn contrast(a: gpui::Hsla, b: gpui::Hsla) -> f32 {
    let (a, b) = (luminance(a), luminance(b));
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

#[test]
fn its_inks_read_on_the_menus_material_in_flat_and_fume_light_and_dark() {
    use crate::kit::css::Mode as Scheme;
    use crate::kit::style::StyleDoc;
    use crate::kit::theme::{Appearance, Theme};
    let styles = [("flat", StyleDoc::flat().clone()), ("fume", StyleDoc::certified_one("fume").expect("Fumé is certified"))];
    for (name, style) in &styles {
        for mode in [Scheme::Dark, Scheme::Light] {
            let theme = Theme::new(&Appearance::default(), style, mode);
            let inks = view::Inks::of(&theme);
            let what = format!("{name} {mode:?}");
            // The capsule is the menus' material, with the capsule's own corners.
            assert_eq!(inks.sheet.fill, theme.menu_sheet.fill, "{what}");
            assert_eq!((inks.sheet.radius, inks.sheet.rim.clone()), (view::RADIUS, theme.menu_sheet.rim.clone()), "{what}");
            // It always has its hairline, inside its own window: the style's border (Fumé), or the
            // ring the style draws round its menus (Flat), in the same colour.
            assert_eq!(inks.sheet.inset(), 1., "{what}");
            match theme.menu_sheet.border {
                Some(border) => assert_eq!(inks.sheet.border, Some(border), "{what}"),
                None => {
                    let ring = theme.menu_sheet.shadows.iter().find(|s| !s.inset && s.blur == 0. && s.spread > 0.).expect("a style with no border rings its menus");
                    assert_eq!(inks.sheet.border, Some((ring.spread, ring.color)), "{what}");
                }
            }
            assert_eq!(inks.edge, inks.sheet.border.unwrap().1, "{what}");
            assert!(contrast(inks.edge, inks.ground) > 1.05, "{what} hairline: {:.2}", contrast(inks.edge, inks.ground));
            // Its shade is its window's: nothing is painted where the window would cut it.
            assert!(inks.sheet.shadows.iter().all(|s| s.inset), "{what}");
            assert_eq!(inks.ground.a, 1., "{what}");
            // The words and the tinted inks reach 4.5:1 on the ground; the quieter words 3:1.
            for (ink, said) in [(inks.text, "text"), (inks.warn, "warn"), (inks.danger, "danger"), (inks.info, "info")] {
                assert!(contrast(ink, inks.ground) >= 4.5, "{what} {said}: {:.2}", contrast(ink, inks.ground));
            }
            assert!(contrast(inks.sub, inks.ground) >= 3., "{what} sub: {:.2}", contrast(inks.sub, inks.ground));
            // The full button reads its own words; the badge's glyph is cut out of its ground.
            assert!(contrast(inks.on_ink, inks.on.solid()) >= 4.5, "{what} primary: {:.2}", contrast(inks.on_ink, inks.on.solid()));
            for (badge, said) in [(inks.warn, "ask"), (inks.danger, "error")] {
                assert!(contrast(inks.ground, badge) >= 3., "{what} badge {said}: {:.2}", contrast(inks.ground, badge));
            }
        }
    }
    // Light and dark are different inks of the same hues.
    let (dark, light) = (view::Inks::of(&Theme::new(&Appearance::default(), StyleDoc::flat(), Scheme::Dark)), view::Inks::of(&Theme::new(&Appearance::default(), StyleDoc::flat(), Scheme::Light)));
    assert!(luminance(dark.ground) < 0.2 && luminance(light.ground) > 0.7);
    assert!(luminance(dark.warn) > luminance(light.warn) && luminance(dark.danger) > luminance(light.danger));
}

#[test]
fn every_sender_has_its_glyph_among_the_shells_icons() {
    use gpui::AssetSource;
    let senders = [
        Sender::provider("claude"), Sender::provider("codex"), Sender::provider("openai"), Sender::provider("grok"), Sender::provider("antigravity"), Sender::provider("gemini"), Sender::provider("meta"), Sender::provider("cursor"), Sender::provider("opencode"), Sender::provider("mistral"),
        Sender::provider("demo"), Sender::Orchestra { root: None }, Sender::Usage, Sender::Connect { computer: "Studio".into() }, Sender::Reminder, Sender::Cadrega,
    ];
    for sender in &senders {
        let path = format!("icons/{}.svg", view::sender_glyph(sender));
        assert!(crate::kit::Assets.load(&path).unwrap().is_some(), "{path}");
    }
    assert_eq!(view::sender_glyph(&Sender::provider("demo")), view::sender_glyph(&Sender::Cadrega), "a provider with no logo speaks as Cadrega");
    assert_eq!(view::sender_glyph(&Sender::provider("opencode")), "inline/notch/opencode");
    assert_eq!(view::sender_glyph(&Sender::provider("mistral")), "inline/notch/mistral");
    for file in ["badge-error", "badge-ask", "close", "call"] {
        assert!(crate::kit::Assets.load(&format!("icons/inline/notch/{file}.svg")).unwrap().is_some(), "{file}");
    }
}

#[test]
fn opencode_s_glyph_keeps_its_inner_tone_in_gpui_s_mask() {
    // GPUI draws a glyph as a mask in the current colour (vendor/gpui svg_renderer.rs `render`):
    // usvg's tree at the asset's size, rasterized by resvg, each pixel's alpha kept. The same
    // steps here: the frame is whole, the window's top a hole, the recessed block at .38.
    use gpui::AssetSource;
    let bytes = crate::kit::Assets.load("icons/inline/notch/opencode.svg").unwrap().unwrap();
    let tree = resvg::usvg::Tree::from_data(&bytes, &resvg::usvg::Options::default()).unwrap();
    let side = 48u32;
    let scale = side as f32 / tree.size().width();
    let mut pixmap = resvg::tiny_skia::Pixmap::new(side, side).unwrap();
    resvg::render(&tree, resvg::tiny_skia::Transform::from_scale(scale, scale), &mut pixmap.as_mut());
    let mask: Vec<u8> = pixmap.pixels().iter().map(|p| p.alpha()).collect();
    // Two pixels a unit; (x, y) in units.
    let alpha = |x: usize, y: usize| mask[(y * 2) * side as usize + x * 2];
    assert_eq!((alpha(5, 12), alpha(12, 3), alpha(12, 20)), (255, 255, 255), "the frame");
    assert_eq!(alpha(12, 8), 0, "the window's top");
    assert!((alpha(12, 14) as i32 - 97).abs() <= 1, "the block at .38: {}", alpha(12, 14));
    assert_eq!((alpha(2, 12), alpha(21, 12)), (0, 0), "outside the monolith");
}

/// The capsule laid out as its window draws it, for each form it takes: its natural size.
fn laid_out(cx: &mut gpui::TestAppContext, shown: engine::Shown, room: f32) -> (f32, f32) {
    let window = cx.add_window(|_, _| {
        let theme = crate::kit::theme::Theme::flat_dark();
        let mut view = view::NotchView::new(gpui::WeakEntity::new_invalid(), view::Inks::of(&theme));
        view.shown = Some(shown);
        view.room = room;
        view.card = view::CARD_LEAST.min(room);
        view.size = (room, 300.);
        view
    });
    cx.simulate_display_frame(window.into());
    cx.run_until_parked();
    window.update(cx, |view, _, _| view.natural()).unwrap()
}

#[test]
fn the_capsule_is_as_large_as_what_it_says_and_never_wider_than_its_column() {
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let inset = view::Inks::of(&crate::kit::theme::Theme::flat_dark()).sheet.inset();
    assert_eq!(view::MARK + 2. * (view::PAD + inset), 36., "the line is the page's 36 px pill");
    // A permission short enough for the line: the mark, the chat, what it wants, the request, «Consenti».
    let mut e = engine();
    let world = Base { approvals: vec![approval("p1", "b", "pnpm test --filter core")], conversations: vec![chat("a", json!({})), chat("b", json!({ "title": "Refactor del core", "provider": "claude" }))], ..base() };
    world.feed(&mut e, true);
    e.step(1_000_000., false, false);
    let line = laid_out(&mut cx, e.shown(1_000_000., Some(436.)).unwrap(), 436.);
    assert_eq!(line.1, view::MARK + 2. * (view::PAD + inset), "one line: the mark's height and the capsule's padding");
    assert!(line.0 > 250. && line.0 <= 436., "{line:?}");
    // In a narrow column the line is cut to it, never wider; the request then gives way to «Apri».
    let narrow = laid_out(&mut cx, e.shown(1_000_000., Some(204.)).unwrap(), 204.);
    assert!(narrow.0 <= 204. && narrow.0 > 100. && narrow.1 == line.1, "{narrow:?}");
    // At rest: the mark alone, a little smaller than the line.
    e.step(1_006_000., false, false);
    let rest = laid_out(&mut cx, e.shown(1_006_000., Some(436.)).unwrap(), 436.);
    assert_eq!(rest, (view::MARK + 2. * (1. + inset), view::MARK + 2. * inset));
    // Open: at least a card's width, the request and three full buttons under the line.
    e.toggle(1_006_100.);
    let card = laid_out(&mut cx, e.shown(1_006_100., Some(436.)).unwrap(), 436.);
    assert!(card.0 >= view::CARD_LEAST && card.0 <= 436. && card.1 > line.1 + 60. && card.1 < H, "{card:?}");
    let tight = laid_out(&mut cx, e.shown(1_006_100., Some(204.)).unwrap(), 204.);
    assert!(tight.0 <= 204. && tight.1 > card.1, "the buttons wrap in a narrow card: {tight:?}");
    // A limit: a segment of ticks; several waiting: the count on the line.
    let mut limits = engine();
    play_scene(&mut limits.queue, "two", 1_000_000.);
    play_scene(&mut limits.queue, "later-two", 1_000_000.);
    limits.step(1_000_000., false, false);
    let several = laid_out(&mut cx, limits.shown(1_000_000., Some(436.)).unwrap(), 436.);
    assert!(several.0 > 150. && several.0 <= 436. && several.1 == line.1, "{several:?}");
    // A few words: the capsule is as wide as they are, not as its column.
    let mut short = engine();
    short.queue.push(bind::notice_activity(notice("net-back", "Di nuovo in rete"), None, None, vec![]), 1_000_000.);
    short.step(1_000_000., false, false);
    let few = laid_out(&mut cx, short.shown(1_000_000., Some(436.)).unwrap(), 436.);
    assert!(few.0 > 80. && few.0 < 300. && few.1 == line.1, "{few:?}");
    // A call another window holds: its chat, what happens, since when.
    let mut call = engine();
    play_scene(&mut call.queue, "call", 1_000_000.);
    call.step(1_000_000., false, false);
    let calling = laid_out(&mut cx, call.shown(1_000_000., Some(436.)).unwrap(), 436.);
    assert!(calling.0 > 120. && calling.0 < 300. && calling.1 == line.1, "{calling:?}");
    call.toggle(1_000_100.);
    let call_card = laid_out(&mut cx, call.shown(1_000_100., Some(436.)).unwrap(), 436.);
    assert!(call_card.0 >= view::CARD_LEAST && call_card.1 > line.1 + 30., "{call_card:?}");
    cx.quit();
}

// ── the shell itself: no page, no helper, no key ─────────────────────────────────

/// The window as the shell's own draws the island: placed in its render, frame after frame.
struct Host(gpui::Entity<Shell>);
impl gpui::Render for Host {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl gpui::IntoElement {
        self.0.update(cx, |s, cx| s.place_notch(std::ptr::null_mut(), window, cx));
        gpui::div()
    }
}

fn frames(cx: &mut gpui::TestAppContext, host: gpui::WindowHandle<Host>, n: usize) {
    for _ in 0..n {
        host.update(cx, |_, window, _| window.refresh()).unwrap();
        cx.executor().advance_clock(Duration::from_millis(16));
        // Every window of the app draws: the shell's, and the island's own once it has one.
        // Drawing the host window can close the island's popup once its exit finishes, so skip
        // handles that closed earlier in the same frame.
        for window in cx.windows() {
            if cx.windows().contains(&window) {
                cx.simulate_display_frame(window);
            }
        }
        cx.run_until_parked();
    }
}

fn wire(socket: &mut std::os::unix::net::UnixStream) -> Vec<Value> {
    use std::io::Read;
    socket.set_nonblocking(true).unwrap();
    let mut data = String::new();
    if let Err(err) = socket.read_to_string(&mut data) {
        assert_eq!(err.kind(), std::io::ErrorKind::WouldBlock);
    }
    data.lines().map(|line| serde_json::from_str(line).unwrap()).collect()
}

/// A scene with a permission waiting in a chat not in front, and a chat on a call another
/// window holds: everything the island's page was opened for before.
fn scene_with_notices() -> crate::fixture::Scene {
    serde_json::from_value(json!({
        "bootstrap": { "conversations": [
            { "id": "a", "title": "Davanti", "cwd": "/test", "provider": "demo", "state": "idle", "updatedAt": 10 },
            { "id": "b", "title": "Refactor", "cwd": "/test", "provider": "claude", "state": "approval", "updatedAt": 8 },
            { "id": "c", "title": "Voce", "cwd": "/test", "provider": "codex", "state": "idle", "updatedAt": 7, "voice": "active" }
        ], "approvals": [{ "id": "p1", "conversationId": "b", "runId": "r", "title": "Vuole eseguire un comando", "detail": "pnpm test", "options": [{ "id": "once", "label": "Consenti", "allow": true, "scope": "once" }] }],
        "providers": [], "defaultCwd": "/test" },
        "selected": "a"
    }))
    .unwrap()
}

#[test]
fn the_shell_draws_the_island_with_no_page_and_no_helper_asked() {
    use crate::helper::Helper;
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    // A helper whose line is up: whatever the shell sends it can be read. Nothing must be.
    let (helper, mut theirs) = Helper::piped();
    let host = cx.add_window(|_, cx| {
        Host(cx.new(|cx| {
            let mut shell = Shell::new(helper, cx);
            shell.load_fixture(scene_with_notices());
            shell.notch_native().engine.set_settings(enabled_settings());
            shell
        }))
    });
    frames(&mut cx, host, 4);
    let before = host
        .update(&mut cx, |host, _, cx| {
            host.0.update(cx, |s, cx| {
                // The island has the permission alone: chat «c» is on a call, and a call is never
                // the island's (Voce & Chiamate 3.5: its one face is the call layer's pill).
                let native = s.notch.native.as_mut().expect("the shell draws the island itself");
                assert_eq!(native.engine.queue.activities().iter().map(|a| a.id.as_str()).collect::<Vec<_>>(), ["ask:p1"]);
                assert_eq!(native.engine.front_id().as_deref(), Some("ask:p1"));
                assert!(native.stage.is_open(), "its capsule has its own window");
                // Its view laid its capsule out: the outline has a size to move towards.
                assert!(s.notch.native.as_ref().unwrap().stage.natural().is_some_and(|(w, h)| w > 0. && h >= view::MARK));
                // Laid out, its window shows and takes the pointer.
                let (alpha, takes) = s.notch.native.as_ref().unwrap().stage.seen();
                assert!(alpha.is_some_and(|a| a > 0.) && takes == Some(true), "{alpha:?} {takes:?}");
                assert!(!s.surfaces.has(NOTCH), "no page of the island's");
                assert!(!s.notch.page_shows && s.notch.page_rect().is_none());
                let before = (format!("{:?}", s.keyboard), format!("{:?}", s.keyboard_follow));
                // Updated: the permission answered elsewhere.
                s.model.as_mut().unwrap().state.approvals.clear();
                s.notch_look_again(cx);
                before
            })
        })
        .unwrap();
    frames(&mut cx, host, 2);
    host.update(&mut cx, |host, _, cx| {
        host.0.update(cx, |s, cx| {
            assert!(s.notch.native.as_ref().unwrap().engine.queue.get("ask:p1").is_none());
            // Acted on: its body pressed, «+N», the pointer on it, a press beside it, a button.
            s.notch_toggle(cx);
            s.notch_next(cx);
            s.notch_pointer(true, cx);
            s.notch_pointer(false, cx);
            s.notch_outside_press(cx);
            assert!(s.notch.native.as_ref().unwrap().engine.queue.get("call").is_none(), "never a call");
            let coming = |s: &Shell| s.pending.as_ref().and_then(|p| p.to.local().map(str::to_string));
            s.notch_act(Act::Open("c".into()), cx);
            assert_eq!(coming(s).as_deref(), Some("c"), "«Apri» brings its chat in front");
            s.notch_act(Act::StopVoice("c".into()), cx);
            s.notch_act(Act::Resolve { approval: "p1".into(), allow: false, option: None }, cx);
            s.notch_act(Act::Open("b".into()), cx);
            assert_eq!(coming(s).as_deref(), Some("b"), "«Apri» brings its chat in front");
            // Nothing of it took the keyboard: the window's keys are where they were.
            assert_eq!((format!("{:?}", s.keyboard), format!("{:?}", s.keyboard_follow)), before);
        })
    })
    .unwrap();
    frames(&mut cx, host, 2);
    host.update(&mut cx, |host, _, cx| host.0.update(cx, |s, _| assert!(!s.surfaces.has(NOTCH)))).unwrap();
    // Not one message of the shell's named the island's page: none opened, placed or told.
    let sent = wire(&mut theirs);
    assert!(sent.iter().all(|m| m["id"].as_str().and_then(|id| id.split('#').next()) != Some(NOTCH)), "{sent:?}");
    assert!(sent.iter().all(|m| m["type"] != "surface.open"), "{sent:?}");
    cx.quit();
}

#[test]
fn the_helper_not_started_stays_so_while_the_island_has_things_to_say() {
    use crate::helper::Helper;
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let host = cx.add_window(|_, cx| {
        Host(cx.new(|cx| {
            let mut shell = Shell::new(Helper::none().0, cx);
            shell.load_fixture(scene_with_notices());
            shell.notch_native().engine.set_settings(enabled_settings());
            shell
        }))
    });
    frames(&mut cx, host, 4);
    host.update(&mut cx, |host, _, cx| {
        host.0.update(cx, |s, _| {
            // No helper at all, and the island is there with its notices.
            assert!(!s.helper.is_up() && !s.helper.was_started());
            assert_eq!(s.notch.native.as_ref().unwrap().engine.queue.activities().len(), 1, "the permission; never the call");
            assert!(!s.surfaces.has(NOTCH));
            // A call is held by the call layer's page (call.rs), never the island's: none here,
            // with no helper to open it.
            assert!(!s.call_voice_host());
        })
    })
    .unwrap();
    cx.quit();
}

#[test]
fn with_nothing_to_say_the_island_has_no_window_and_asks_for_no_frame() {
    use crate::helper::Helper;
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let host = cx.add_window(|window, cx| {
        gpui::frame_probe::start(gpui::Window::window_handle(window).window_id(), cx.entity_id());
        Host(cx.new(|cx| {
            let mut shell = Shell::new(Helper::none().0, cx);
            let quiet: crate::fixture::Scene = serde_json::from_value(json!({ "bootstrap": { "conversations": [
                { "id": "a", "title": "Davanti", "cwd": "/test", "provider": "demo", "state": "completed", "updatedAt": 10 }
            ], "approvals": [], "providers": [], "defaultCwd": "/test" }, "selected": "a" }))
            .unwrap();
            shell.load_fixture(quiet);
            shell
        }))
    });
    frames(&mut cx, host, 3);
    gpui::frame_probe::take();
    // At rest: left alone for two minutes, the window asks for nothing and draws nothing.
    for _ in 0..120 {
        cx.executor().advance_clock(Duration::from_secs(1));
        cx.simulate_display_frame(host.into());
        cx.run_until_parked();
    }
    let counts = gpui::frame_probe::take().unwrap();
    assert!(counts.iter().all(|(event, _, _)| *event == "tick"), "{counts:?}");
    host.update(&mut cx, |host, _, cx| {
        host.0.update(cx, |s, _| {
            let native = s.notch.native.as_ref().unwrap();
            assert!(!native.stage.is_open() && native.engine.queue.activities().is_empty());
            assert_eq!(s.notch.shown_rect(), None);
        })
    })
    .unwrap();
    cx.quit();
}

// ── the third wave's readings: the ledger after the core, no idle frames, the window's glass ─

/// An engine with the ledger, its settings and versions read, the window's limits answered with
/// nothing: what a session looks like once the core answered.
fn ledger(world: &Base) -> Engine {
    let mut e = Engine::new(true, "me".into());
    world.feed(&mut e, true);
    for (id, method, _) in calls(&mut e) {
        let answer = if method == "provider.versions" { json!({ "versions": [] }) } else { json!({ "settings": { "enabled": true } }) };
        e.reply(id, Ok(answer), 1_000_000.);
    }
    world.feed(&mut e, true);
    e
}

#[test]
fn an_island_drawn_before_the_core_is_known_has_the_ledger_once_it_is() {
    use crate::helper::Helper;
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let shell = cx.new(|cx| {
        let mut shell = Shell::new(Helper::none().0, cx);
        shell.load_fixture(scene_with_notices());
        shell
    });
    shell.update(&mut cx, |s, _| {
        // A frame before `CoreReady`: the island is made, with no ledger to ask.
        assert!(s.core.is_none());
        assert!(!s.notch_native().engine.receipts());
        s.notch_native().read = Some(("a".into(), vec![], true, true));
        // The core known: the next use makes it again, with the ledger, and reads the window anew.
        s.core = Some(("http://127.0.0.1:9".into(), "token".into()));
        let native = s.notch_native();
        assert!(native.engine.receipts(), "the ledger is the island's once there is a core");
        assert!(native.read.is_none());
        // Its first requests: the settings (and «Non disturbare», the categories, the mutes) and the versions.
        let e = &mut native.engine;
        let first = calls(e);
        assert_eq!(first.iter().map(|c| c.1).collect::<Vec<_>>(), ["notifications.settings.read", "provider.versions"]);
        e.reply(first[0].0, Ok(json!({ "settings": { "enabled": true } })), 1_000_000.);
        e.reply(first[1].0, Ok(json!({ "versions": [] })), 1_000_000.);
        // A provider with two accounts: their names are read; the limits are asked; what shows is claimed.
        e.pushed("usage", &json!({ "snapshot": { "accounts": [{ "provider": "claude", "instanceId": "claude:default" }, { "provider": "claude", "instanceId": "claude:work" }] } }));
        let world = Base { approvals: vec![approval("p1", "b", "ls")], ..base() };
        world.feed(e, true);
        e.step(1_000_000., false, false);
        let sent = calls(e);
        for method in ["models.list", "notifications.limits", "notifications.claim"] {
            assert!(sent.iter().any(|c| c.1 == method), "{method} among {:?}", sent.iter().map(|c| c.1).collect::<Vec<_>>());
        }
        let claim = sent.iter().find(|c| c.1 == "notifications.claim").unwrap();
        assert_eq!(claim.2["key"], "ask:b:p1");
        // Made once: a later use keeps it.
        let id = s.notch_native().engine.queue.version();
        assert_eq!(s.notch_native().engine.queue.version(), id);
        assert!(s.notch_native().engine.queue.get("ask:p1").is_some());
    });
    cx.quit();
}

#[test]
fn a_claims_retry_with_nothing_left_to_claim_asks_for_no_frame() {
    let world = Base { approvals: vec![approval("p1", "b", "ls")], ..base() };
    let mut e = ledger(&world);
    e.step(1_000_000., false, false);
    let sent = calls(&mut e);
    let claim = sent.iter().find(|c| c.1 == "notifications.claim").unwrap();
    let limits = sent.iter().find(|c| c.1 == "notifications.limits").unwrap();
    e.reply(limits.0, Ok(json!({ "nextWake": null, "events": [] })), 1_000_000.);
    // The core did not answer the claim: asked again in a second.
    e.reply(claim.0, Err("no answer".into()), 1_000_100.);
    assert_eq!(e.wake_at(1_000_100.), Some(1_001_100.));
    // Answered elsewhere meanwhile: nothing left to claim, and nothing to wake for, then or later.
    Base { approvals: vec![], ..base() }.feed(&mut e, true);
    e.step(1_002_000., false, false);
    assert_eq!(e.wake_at(1_002_000.), None, "no wake in the past: it would be asked for at every frame");
    e.step(1_010_000., false, false);
    assert_eq!(e.wake_at(1_010_000.), None);
    assert!(calls(&mut e).iter().all(|c| c.1 != "notifications.claim"));
}

#[test]
fn out_of_sight_a_grant_not_presented_is_given_back_and_nothing_wakes_for_it() {
    let world = Base { approvals: vec![approval("p1", "b", "ls")], ..base() };
    let mut e = ledger(&world);
    e.step(1_000_000., false, false);
    let claim = calls(&mut e).into_iter().find(|c| c.1 == "notifications.claim").unwrap();
    e.reply(claim.0, Ok(json!({ "token": "tok", "until": 1_030_000 })), 1_000_100.);
    e.step(1_000_100., false, false);
    assert!(e.shown(1_000_100., Some(436.)).is_some());
    // The window goes out of sight before the capsule had its paint: the grant is given back.
    e.step(1_000_200., true, false);
    let sent = calls(&mut e);
    let release = sent.iter().find(|c| c.1 == "notifications.settle").expect("released");
    assert_eq!(release.2, json!({ "token": "tok", "consumer": "me", "status": "release" }));
    assert_eq!(e.wake_at(1_000_200.), None);
    // Its time over, out of sight still: nothing spins.
    e.step(1_040_000., true, false);
    assert_eq!(e.wake_at(1_040_000.), None);
    // A release's answer changes nothing to read again.
    world.feed(&mut e, true);
    e.reply(release.0, Ok(json!({})), 1_040_000.);
    assert!(!e.feed_due(1_040_000.));
    // Back in sight: claimed again.
    e.step(1_041_000., false, false);
    assert!(calls(&mut e).iter().any(|c| c.1 == "notifications.claim" && c.2["occurrence"] == "p1"));
}

#[test]
fn a_presentation_not_saved_is_claimed_again_and_one_not_answered_is_told_again_a_moment_after() {
    let world = Base { approvals: vec![approval("p1", "b", "ls")], ..base() };
    let mut e = ledger(&world);
    e.step(1_000_000., false, false);
    let claim = calls(&mut e).into_iter().find(|c| c.1 == "notifications.claim").unwrap();
    e.reply(claim.0, Ok(json!({ "token": "tok", "until": 1_030_000 })), 1_000_100.);
    e.step(1_000_100., false, false);
    e.shown(1_000_100., Some(436.));
    e.drawn();
    e.step(1_000_200., false, false);
    let settle = calls(&mut e).into_iter().find(|c| c.1 == "notifications.settle").unwrap();
    assert_eq!(settle.2["status"], "presented");
    // Not answered: told again half a second later, not at every frame.
    e.reply(settle.0, Err("no answer".into()), 1_000_700.);
    assert_eq!(e.wake_at(1_000_700.), Some(1_001_200.));
    e.step(1_001_000., false, false);
    assert!(calls(&mut e).iter().all(|c| c.1 != "notifications.settle"));
    e.step(1_001_200., false, false);
    let again = calls(&mut e).into_iter().find(|c| c.1 == "notifications.settle").expect("told again");
    assert_eq!(again.2, json!({ "token": "tok", "consumer": "me", "status": "presented" }));
    // Not saved: the grant is not this window's any more; it is claimed again, not given back.
    e.reply(again.0, Ok(json!({ "saved": false })), 1_001_300.);
    e.step(1_001_300., false, false);
    let sent = calls(&mut e);
    assert!(sent.iter().any(|c| c.1 == "notifications.claim" && c.2["occurrence"] == "p1"));
    assert!(sent.iter().all(|c| c.1 != "notifications.settle"));
}

#[test]
fn a_full_accounts_push_takes_away_the_notice_of_an_account_that_no_longer_needs_the_person() {
    use crate::helper::Helper;
    use cadrega_core_client::{Push, StreamEvent};
    let mut cx = gpui::TestAppContext::single();
    cx.update(crate::app::init_test);
    let shell = cx.new(|cx| {
        let mut shell = Shell::new(Helper::none().0, cx);
        shell.load_fixture(scene_with_notices());
        shell
    });
    shell.update(&mut cx, |s, _| {
        s.notch_native().engine.set_settings(enabled_settings());
        let heard = |s: &mut Shell, push: Value| {
            s.notch_heard(&StreamEvent::Push(Push::from_value(push)));
            base().feed(&mut s.notch_native().engine, true);
        };
        heard(s, json!({ "type": "accounts", "needs": { "claude:work": "signin" }, "only": "needs" }));
        assert!(s.notch_native().engine.queue.get("account:claude:work").is_some());
        // The account turned off: the core tells the accounts and their needs once, with no `only`.
        heard(s, json!({ "type": "accounts", "needs": {} }));
        assert!(s.notch_native().engine.queue.get("account:claude:work").is_none(), "«accesso scaduto» stays no longer");
        // An older core's push with no needs keeps what was told.
        heard(s, json!({ "type": "accounts", "needs": { "codex:a": "key" }, "only": "needs" }));
        heard(s, json!({ "type": "accounts" }));
        assert!(s.notch_native().engine.queue.get("account:codex:a").is_some());
        // The bootstrap's usage is the island's from the start.
        s.notch_bootstrapped(Some(json!({ "accounts": [{ "provider": "claude", "instanceId": "claude:default" }] })));
        assert_eq!(s.notch_native().engine.usage().and_then(|u| u["accounts"][0]["instanceId"].as_str()), Some("claude:default"));
        s.notch_bootstrapped(None);
        assert!(s.notch_native().engine.usage().is_some(), "a bootstrap with none keeps it");
    });
    cx.quit();
}

#[test]
fn the_cards_consenti_has_its_own_time_in_sight_not_the_lines() {
    let mut e = engine();
    let world = Base { approvals: vec![approval("p1", "b", "pnpm test --filter core")], conversations: vec![chat("a", json!({})), chat("b", json!({ "title": "Refactor del core", "provider": "claude" }))], ..base() };
    world.feed(&mut e, true);
    e.step(1_000_000., false, false);
    let line = e.shown(1_000_000., Some(436.)).unwrap().action.unwrap();
    assert_eq!((line.action.label.as_str(), line.slot), ("Consenti", Slot::Line));
    assert!(e.shown(1_000_600., Some(436.)).unwrap().action.unwrap().armed, "the line's, seen for half a second");
    // Opened: its «Consenti» is a button of its own, seen from now.
    e.toggle(1_000_600.);
    e.step(1_000_600., false, false);
    let open = e.shown(1_000_600., Some(436.)).unwrap();
    let allow = open.card.unwrap().buttons[0].clone();
    assert_eq!((allow.action.label.as_str(), allow.slot, allow.armed), ("Consenti", Slot::Card, false));
    assert_eq!(e.press("ask:p1", open.seq, &allow.action, Slot::Card, 1_000_600.), None);
    assert!(e.shown(1_001_100., Some(436.)).unwrap().card.unwrap().buttons[0].armed);
    assert!(e.press("ask:p1", open.seq, &allow.action, Slot::Card, 1_001_100.).is_some());
}

#[test]
fn a_question_is_not_said_again_as_code_in_its_card() {
    let mut e = engine();
    let mut q = approval("q1", "b", "Quale ramo uso?");
    q.questions = Some(json!([{ "id": "x" }]));
    Base { approvals: vec![q], ..base() }.feed(&mut e, true);
    e.step(1_000_000., false, false);
    e.toggle(1_000_000.);
    let card = e.shown(1_000_000., Some(436.)).unwrap().card.unwrap();
    assert_eq!((card.code, card.request.len()), (None, 0));
    assert_eq!(card.buttons.iter().map(|b| b.action.label.as_str()).collect::<Vec<_>>(), ["Apri e rispondi"]);
}

#[test]
fn a_call_starting_on_or_ending_is_never_queued_on_the_island() {
    // Voce & Chiamate 3.5 (Vitali's live review: the banner overflowed and doubled the call):
    // whether this window draws its moments or not, a call is the call layer's pill's alone.
    for says in [false, true] {
        let mut e = engine();
        for voice in ["starting", "active", "stopping"] {
            Base { conversations: vec![chat("a", json!({})), chat("c", json!({ "voice": voice }))], ..base() }.feed(&mut e, says);
            assert!(e.queue.activities().is_empty(), "{voice}: {:?}", e.queue.activities().iter().map(|a| a.id.as_str()).collect::<Vec<_>>());
        }
        base().feed(&mut e, says);
        assert!(e.queue.get("call").is_none() && e.queue.activities().is_empty(), "no «finita» either");
    }
}

#[test]
fn its_glass_lies_under_the_capsule_fades_with_its_window_and_shows_nothing_before_its_size() {
    use window::{backdrop, capsule, frame, shown_alpha, takes_pointer, Outline, Styled};
    let place = seat((370., TOP), W);
    // Moving from the line to the card: the window holds the whole motion, the glass the capsule.
    let (now, card) = ((250., 90.), (300., 148.));
    let at = frame(&place, now, card);
    assert_eq!((at[2], at[3]), (300., 148.));
    for zoom in [1., 1.25, 2.] {
        let ((w, h), radius) = backdrop(now, zoom);
        assert_eq!((w, h, radius), (250. * zoom, 90. * zoom, 18. * zoom));
        // Centred at the top of its window, where the capsule is drawn (flipped and not).
        let rect = crate::glass::top_centre((at[2] as f64 * zoom as f64, at[3] as f64 * zoom as f64), (w as f64, h as f64), true);
        let shape = capsule(at, now);
        assert_eq!(rect, [((shape.x - at[0]) * zoom) as f64, ((shape.y - at[1]) * zoom) as f64, w as f64, h as f64]);
        let up = crate::glass::top_centre((at[2] as f64 * zoom as f64, at[3] as f64 * zoom as f64), (w as f64, h as f64), false);
        assert_eq!(up[1], ((at[3] - now.1) * zoom) as f64);
    }
    // A line lower than its corners: they are half its height, never more.
    assert_eq!(backdrop((212., 30.), 2.).1, 30.);
    assert_eq!(backdrop((212., 36.), 1.).1, 18.);
    // Before its size is laid out its window shows nothing and lets the pointer through.
    assert_eq!(shown_alpha(false, 1.), 0.);
    assert!(!takes_pointer(false, false));
    // Then it comes in 0.12 s with its glass and its shade (its window's opacity), and goes the same way.
    let mut outline = Outline::at((30., 30.), 0.);
    let mut seen = vec![];
    while outline.step(now, true, 1. / 60., false) {
        seen.push(shown_alpha(true, outline.alpha));
    }
    assert!(seen.windows(2).all(|p| p[1] >= p[0]) && seen.iter().any(|a| *a > 0. && *a < 1.), "{seen:?}");
    assert_eq!(shown_alpha(true, outline.alpha), 1.);
    assert!(takes_pointer(true, false));
    assert!(!takes_pointer(true, true), "going, it takes nothing");
    // Flat and Fumé, its corners, the zoom: a change while it shows makes its glass again.
    let fume = Styled { glass: Some(18.), squircle: false, zoom: 1. };
    assert_ne!(fume, Styled { glass: None, ..fume });
    assert_ne!(fume, Styled { squircle: true, ..fume });
    assert_ne!(fume, Styled { zoom: 1.25, ..fume });
    assert_eq!(fume, Styled { glass: Some(18.), squircle: false, zoom: 1. });
}
