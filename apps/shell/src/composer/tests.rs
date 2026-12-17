use super::{attach::*, attempts::*, client::*, drafts::*, *};
use cadrega_core_client::{Error, EventStream, Events, Pin, StopTarget, UploadCancel, composer::*};
use serde_json::{Value, json};
use std::cell::{Cell, RefCell};
use std::path::Path;
fn paired() -> ComposerComputer {
    ComposerComputer::Paired(Pin::new(&"A".repeat(43)).unwrap())
}
fn target(computer: ComposerComputer) -> ComposerTarget {
    ComposerTarget {
        computer,
        place: ComposerPlace::Chat("chat".into()),
    }
}
fn selection(account: &str) -> ModelSelection {
    serde_json::from_value(json!({"provider":"codex","providerInstanceId":account,"model":"m","effort":"high","fast":false})).unwrap()
}
fn complete(s: &mut ComposerStore, e: ComposerEffect, v: Value) -> Vec<ComposerEffect> {
    s.dispatch(
        e.operation.target.clone(),
        ComposerIntent::Complete(e.operation, Ok(v)),
    )
}
fn loaded(s: &mut ComposerStore, t: &ComposerTarget) {
    let e = s.dispatch(t.clone(), ComposerIntent::Connect(1)).remove(0);
    complete(
        s,
        e,
        json!({"state":"open","n":1,"drafts":{"chat":{"text":"","files":[],"selection":selection("codex:default")}}}),
    );
}
#[test]
fn vetro_account_search_commits_only_on_enter_and_preserves_the_draft() {
    use super::keys::{KeyOutcome, PickerKey};
    use super::picker::model::{ModelCommit, ModelPickerState};
    let mut store = ComposerStore::default();
    let t = target(ComposerComputer::Local);
    loaded(&mut store, &t);
    store.dispatch(t.clone(), ComposerIntent::Text("bozza".into()));
    let c = serde_json::from_value(json!({"models": [
        {"provider":"codex","accountName":"Codex 1","model":"m","label":"GPT-6 Sol","efforts":["high"]},
        {"provider":"codex","providerInstanceId":"codex:3","accountName":"Codex 3","model":"m","label":"GPT-6 Sol","efforts":["high"]}
    ]})).unwrap();
    let initial = store.snapshot(&t).selection().unwrap();
    let mut picker = ModelPickerState::new(Some(&c), None, &initial, &Default::default());
    picker.open_brand();
    picker.handle_key(&PickerKey::Text("3".into()));
    assert_eq!(picker.selection, initial);
    let KeyOutcome::Commit(ModelCommit::Select(next)) = picker.handle_key(&PickerKey::Enter) else { panic!() };
    store.dispatch(t.clone(), ComposerIntent::Pick(next));
    let snap = store.snapshot(&t);
    assert_eq!(snap.selection(), Some(selection("codex:3")));
    assert_eq!(snap.draft.text, "bozza");
}

fn submit() -> ComposerIntent {
    ComposerIntent::Submit {
        from_keyboard: true,
        mode: AttemptMode::NextTurn,
        computer_name: "Mini".into(),
    }
}
#[test]
fn return_steers_only_the_shown_run_on_the_selected_account() {
    for computer in [ComposerComputer::Local, paired()] {
        for (running, steerable, cancelling, account, expected) in [
            (true, true, false, "codex:default", AttemptMode::Steer),
            (true, true, false, "codex:other", AttemptMode::Queue),
            (true, false, false, "codex:default", AttemptMode::Queue),
            (true, true, true, "codex:default", AttemptMode::Queue),
            (false, false, false, "codex:default", AttemptMode::NextTurn),
        ] {
            let mut store = ComposerStore::default();
            let t = target(computer.clone());
            loaded(&mut store, &t);
            let snapshot = FooterSnapshot {
                running,
                run: running.then(|| "original".into()),
                running_provider: Some(cadrega_core_client::Provider::Codex),
                can_steer: steerable,
                can_interrupt_and_send: !steerable,
                cancelling,
                selection: Some(selection(account)),
                ..Default::default()
            };
            store.dispatch(t.clone(), ComposerIntent::Footer { generation: 1, sequence: 1, snapshot });
            store.dispatch(t.clone(), ComposerIntent::Text("ancora".into()));
            let Effect::Begin { content, .. } = store.dispatch(t, submit()).remove(0).action else { panic!() };
            assert_eq!(content.mode, expected);
            assert_eq!(content.expected_run_id.as_deref(), (expected == AttemptMode::Steer).then_some("original"));
        }
    }
}
#[test]
fn same_chat_on_two_computers_and_obsolete_completions() {
    let mut store = ComposerStore::default();
    let a = target(ComposerComputer::Local);
    let b = target(paired());
    loaded(&mut store, &a);
    loaded(&mut store, &b);
    store.dispatch(a.clone(), ComposerIntent::Text("prima".into()));
    let sent = store.dispatch(a.clone(), submit()).remove(0);
    store.dispatch(b.clone(), ComposerIntent::Text("altra".into()));
    store.dispatch(b.clone(), ComposerIntent::Visit(4));
    store.dispatch(a.clone(), ComposerIntent::Text("dopo".into()));
    complete(&mut store, sent, json!({}));
    assert_eq!(store.snapshot(&a).draft.text, "prima");
    assert_eq!(
        (store.snapshot(&b).draft.text, store.snapshot(&b).visit),
        ("altra".into(), 4)
    );
}
#[test]
fn last_model_pick_settles_before_submit_and_keeps_account() {
    let mut s = ComposerStore::default();
    let t = target(paired());
    loaded(&mut s, &t);
    s.dispatch(t.clone(), ComposerIntent::Text("hello".into()));
    let first = s
        .dispatch(t.clone(), ComposerIntent::Pick(selection("codex:first")))
        .remove(0);
    assert!(
        s.dispatch(t.clone(), ComposerIntent::Pick(selection("codex:last")))
            .is_empty()
    );
    assert!(s.dispatch(t.clone(), submit()).is_empty());
    let last = complete(&mut s, first, json!({})).remove(0);
    complete(&mut s, last, json!({}));
    let e = s.dispatch(t, submit()).remove(0);
    let Effect::Begin { content, .. } = e.action else {
        panic!()
    };
    assert_eq!(
        content.selection.provider_instance_id.as_deref(),
        Some("codex:last")
    );
}
#[test]
fn late_upload_cannot_resurrect_a_removed_file_or_move_to_another_chat() {
    let mut s = ComposerStore::default();
    let t = target(paired());
    loaded(&mut s, &t);
    let src = AttachSource {
        path: "a".into(),
        fingerprint: "a".into(),
        name: "a".into(),
        mime: "text/plain".into(),
        size: 3,
    };
    let upload = s
        .dispatch(t.clone(), ComposerIntent::AddFile(src.clone()))
        .remove(0);
    assert!(
        s.dispatch(t.clone(), ComposerIntent::AddFile(src))
            .is_empty()
    );
    assert!(s.dispatch(t.clone(), submit()).is_empty());
    assert!(matches!(
        s.dispatch(
            t.clone(),
            ComposerIntent::RemoveFile(upload.operation.op_id)
        )[0]
        .action,
        Effect::CancelUpload(_)
    ));
    complete(
        &mut s,
        upload,
        json!({"name":"a","id":"i","type":"text/plain","size":3}),
    );
    assert_eq!(
        s.snapshot(&t).draft.files[0].state,
        AttachmentState::Removed
    );
}
#[test]
fn late_footer_read_cannot_replace_the_run_captured_at_a_stop() {
    let mut s = ComposerStore::default();
    let t = target(paired());
    loaded(&mut s, &t);
    let run = |id: &str| StopTarget::Run { run_id: id.into() };
    for (n, id) in [(2, "new"), (1, "old")] {
        s.dispatch(
            t.clone(),
            ComposerIntent::Footer {
                generation: 1,
                sequence: n,
                snapshot: FooterSnapshot {
                    stop: Some(run(id)),
                    ..Default::default()
                },
            },
        );
    }
    assert!(
        s.dispatch(t.clone(), ComposerIntent::Stop(run("old")))
            .is_empty()
    );
    assert_eq!(
        s.snapshot(&t).notice.as_deref(),
        Some("Il turno è cambiato")
    );
}
struct MemoryStore {
    computer: ComposerComputer,
    finish: RefCell<Vec<Value>>,
    updates: DraftUpdates,
}
impl DraftStore for MemoryStore {
    fn computer(&self) -> &ComposerComputer {
        &self.computer
    }
    fn snapshot(&self) -> DraftUpdates {
        self.updates.clone()
    }
    fn command(&self, c: Value) -> Result<Value, String> {
        assert_eq!(c["op"], "finish");
        self.finish.borrow_mut().push(c["outcome"].clone());
        Ok(json!({"ok":true}))
    }
}
struct Wire {
    computer: ComposerComputer,
    loss: Cell<Option<&'static str>>,
    sent: Cell<u32>,
    ids: RefCell<Vec<String>>,
    launch: RefCell<Vec<String>>,
    row: RefCell<Value>,
}
impl ComposerPort for Wire {
    fn computer(&self) -> &ComposerComputer {
        &self.computer
    }
    fn request(&self, method: &str, p: Value) -> Result<Value, Error> {
        let answer = match method {
            "conversation.create" => {
                self.launch
                    .borrow_mut()
                    .push(p["launchId"].as_str().unwrap().into());
                assert_eq!(p["providerInstanceId"], "codex:last");
                json!({"id":"chat"})
            }
            "queue.add" => {
                self.ids.borrow_mut().push(p["id"].as_str().unwrap().into());
                self.row.borrow().clone()
            }
            "queue.send" => {
                assert!(p.get("retryUncertain").is_none());
                assert_eq!(p["revision"], self.row.borrow()["revision"]);
                self.sent.set(self.sent.get() + 1);
                self.row.borrow_mut()["state"] = json!("sent");
                self.row.borrow().clone()
            }
            _ => panic!("{method}"),
        };
        if self.loss.get() == Some(method) {
            self.loss.set(None);
            Err(Error::Closed)
        } else {
            Ok(answer)
        }
    }
    fn subscribe(&self, _: &str) -> (EventStream, Events) {
        unreachable!()
    }
    fn inline(&self, _: &str, _: &[u8], _: &str) -> Result<(), Error> {
        unreachable!()
    }
    fn upload(&self, _: &Path, _: &str, _: &UploadCancel) -> Result<Attachment, Error> {
        unreachable!()
    }
}
#[test]
fn wire4_lost_answers_after_each_step_recover_the_same_turn() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../packages/contracts/src/fixtures/continuity.json"
    ))
    .unwrap();
    let cases = fixture["cases"].as_array().unwrap();
    let row = &cases.iter().find(|c| c["name"] == "queue.add.new").unwrap()["answer"];
    for computer in [ComposerComputer::Local, paired()] {
        for step in ["conversation.create", "queue.add", "queue.send"] {
            let port = Wire {
                computer: computer.clone(),
                loss: Cell::new(Some(step)),
                sent: Cell::new(0),
                ids: Default::default(),
                launch: Default::default(),
                row: RefCell::new(row.clone()),
            };
            let store = MemoryStore {
                computer: computer.clone(),
                finish: Default::default(),
                updates: Default::default(),
            };
            let r = json!({"yours":true,"n":1,"attempt":{"ids":{"queueId":row["id"],"launchId":"stable-launch"},"content":{"text":"ciao","attachments":[],"selection":selection("codex:last"),"mode":"next_turn","computer":"Mini","projectless":true}}});
            assert_eq!(
                run_held(&port, &store, "new", "grant1", &r, false, None).unwrap(),
                json!({"kind":"unknown","received":"unknown"})
            );
            assert_eq!(
                run_held(&port, &store, "new", "grant2", &r, false, None).unwrap()["kind"],
                "done"
            );
            assert_eq!(port.sent.get(), 1);
            assert!(
                port.ids
                    .borrow()
                    .iter()
                    .all(|id| id == row["id"].as_str().unwrap())
            );
            assert!(port.launch.borrow().iter().all(|id| id == "stable-launch"));
            port.row.borrow_mut()["state"] = json!("uncertain");
            assert_eq!(
                run_held(&port, &store, "new", "grant3", &r, false, None).unwrap()["kind"],
                "uncertain"
            );
            assert_eq!(port.sent.get(), 1);
        }
    }
}

#[test]
fn grants_revoked_before_dispatch_issue_no_step() {
    let port = Wire {
        computer: paired(),
        loss: Cell::new(None),
        sent: Cell::new(0),
        ids: Default::default(),
        launch: Default::default(),
        row: RefCell::new(Value::Null),
    };
    let mut store = MemoryStore {
        computer: paired(),
        finish: Default::default(),
        updates: Default::default(),
    };
    store
        .updates
        .take(&json!({"state":"open","n":9,"attempts":{"new":{"sender":"someone-else"}}}));
    store
        .updates
        .take(&json!({"state":"open","n":8,"attempts":{"new":{"sender":"mine"}}}));
    let r = json!({"yours":true,"n":8,"attempt":{"ids":{"queueId":"queue","launchId":"launch"},"content":{"text":"ciao","attachments":[],"selection":selection("codex:last"),"mode":"next_turn","computer":"Mini","projectless":true}}});
    assert!(run_held(&port, &store, "new", "mine", &r, false, None).is_err());
    assert!(port.launch.borrow().is_empty());
    assert!(store.finish.borrow().is_empty());
}
#[test]
fn late_bootstrap_keeps_newer_outbox_and_approval_pushes() {
    use cadrega_core_client::{Bootstrap, Push};
    let mut feed = super::footer::FooterFeed::new("chat".into());
    let ticket = feed.ticket();
    let row =
        json!({"id":"row","conversationId":"chat","text":"old","revision":1,"state":"queued"});
    let mut fresh = row.clone();
    fresh["state"] = json!("sent");
    fresh["revision"] = json!(2);
    feed.push(&Push::from_json(&json!({"type":"events","events":[{"type":"outbox.updated","conversationId":"chat","message":fresh,"seq":12}]}).to_string()));
    feed.push(&Push::Approvals(vec![]));
    let old:Bootstrap=serde_json::from_value(json!({"conversations":[],"approvals":[{"id":"a","conversationId":"chat","runId":"r","title":"permesso"}],"providers":[],"outbox":[row],"defaultCwd":"/"})).unwrap();
    feed.bootstrap(ticket, &old);
    let (_, snap) = feed.snapshot();
    assert!(snap.rows.is_empty());
    assert!(snap.approvals.is_empty());
}
#[test]
fn the_footer_feed_follows_the_running_turns_changes_and_what_its_chat_can_do() {
    use cadrega_core_client::{Bootstrap, Page, Push};
    let mut feed = super::footer::FooterFeed::new("chat".into());
    let chat = |state: &str, extra: serde_json::Value| {
        let mut c = json!({"id":"chat","title":"t","cwd":"/w","provider":"claude","state":state,"updatedAt":1});
        for (k, v) in extra.as_object().unwrap() {
            c[k] = v.clone();
        }
        c
    };
    let boot = |c: serde_json::Value| -> Bootstrap { serde_json::from_value(json!({"conversations":[c],"approvals":[],"providers":[],"outbox":[],"defaultCwd":"/"})).unwrap() };
    let diff = |run: &str, revision: u64, files: u64| json!({"conversationId":"chat","runId":run,"revision":revision,"files":files,"additions":4,"deletions":1,"state":"live"});
    // The page's own read brings the running turn's diff; its events move it on, newest wins.
    feed.bootstrap(feed.ticket(), &boot(chat("running", json!({"runId":"r1"}))));
    let page: Page = serde_json::from_value(json!({"items":[],"diffs":[diff("r1", 2, 1)]})).unwrap();
    feed.page(&page);
    assert_eq!(feed.snapshot().1.diff.map(|d| (d.run, d.files)), Some(("r1".into(), 1)));
    let event = |d: serde_json::Value| Push::from_json(&json!({"type":"events","events":[{"type":"workspace.diff","conversationId":"chat","diff":d,"seq":20}]}).to_string());
    feed.push(&event(diff("r1", 5, 3)));
    feed.push(&event(diff("r1", 4, 9)));
    let snap = feed.snapshot().1;
    assert_eq!(snap.diff.as_ref().map(|d| (d.files, d.additions, d.deletions)), Some((3, Some(4), Some(1))), "an older revision changes nothing");
    assert_eq!((snap.run.as_deref(), snap.running, snap.cancelling), (Some("r1"), true, false));
    // Another turn's diff is not this turn's pill; no run, no pill.
    feed.push(&event(diff("r0", 9, 7)));
    assert_eq!(feed.snapshot().1.diff.map(|d| d.run), Some("r1".into()));
    let conversation = |c: serde_json::Value| Push::from_json(&json!({"type":"events","events":[{"type":"conversation","conversation":c,"seq":30}]}).to_string());
    feed.push(&conversation(chat("cancelling", json!({"runId":"r1"}))));
    assert!(feed.snapshot().1.cancelling);
    feed.push(&conversation(chat("interrupted", json!({"resume":{"turnId":"t1","provider":"claude"}}))));
    let snap = feed.snapshot().1;
    assert!(snap.diff.is_none() && snap.run.is_none() && !snap.running);
    assert_eq!(snap.resume_turn.as_deref(), Some("t1"), "an interrupted turn that can continue");
    // A turn that ended well keeps nothing to resume, whatever the record still holds.
    feed.push(&conversation(chat("completed", json!({"resume":{"turnId":"t1","provider":"claude"}}))));
    assert!(feed.snapshot().1.resume_turn.is_none());
}
#[test]
fn confirms_full_access_for_the_shown_provider_and_restores_an_edited_queue_draft() {
    let mut s = ComposerStore::default();
    let t = target(ComposerComputer::Local);
    loaded(&mut s, &t);
    assert!(
        s.dispatch(
            t.clone(),
            ComposerIntent::Permission(PermissionMode::FullAccess)
        )
        .is_empty()
    );
    assert!(s.snapshot(&t).confirm_full_access);
    let permission = s
        .dispatch(t.clone(), ComposerIntent::ConfirmFullAccess(true))
        .remove(0);
    complete(&mut s, permission, json!({"applied":"next_turn"}));
    assert_eq!(
        s.snapshot(&t).footer.next_permission,
        Some(PermissionMode::FullAccess)
    );
    assert!(s.snapshot(&t).footer.active_permission.is_none());
    s.dispatch(t.clone(), ComposerIntent::Text("lavoro precedente".into()));
    let row = serde_json::from_value(
        json!({"id":"r","conversationId":"chat","revision":3,"state":"queued","text":"prima"}),
    )
    .unwrap();
    s.dispatch(
        t.clone(),
        ComposerIntent::Footer {
            generation: 1,
            sequence: 1,
            snapshot: FooterSnapshot {
                rows: vec![row],
                ..Default::default()
            },
        },
    );
    s.dispatch(t.clone(), ComposerIntent::EditRow("r".into()));
    s.dispatch(t.clone(), ComposerIntent::Text("corretta".into()));
    let send = s.dispatch(t.clone(), submit()).remove(0);
    assert!(
        matches!(&send.action,Effect::Rpc{method:"queue.edit",params} if params["revision"]==3 && params["text"]=="corretta")
    );
    complete(&mut s, send, json!({}));
    assert_eq!(s.snapshot(&t).draft.text, "lavoro precedente");
}

#[test]
fn restore_appends_keeps_existing_files_and_consumes_only_after_save() {
    let mut s = ComposerStore::default();
    let t = target(ComposerComputer::Local);
    loaded(&mut s, &t);
    s.dispatch(t.clone(), ComposerIntent::Text("prima".into()));
    let read = s.dispatch(t.clone(), ComposerIntent::ReadStash).remove(0);
    let stash = json!({"version":1,"revision":7,"entries":[{"id":"x","text":"dopo","savedAt":1,"conversationId":null,"attachments":[{"id":"gone","name":"a","type":"x","size":20}]}],"archived":[]});
    complete(&mut s, read, stash);
    let restore = s
        .dispatch(
            t.clone(),
            ComposerIntent::RestoreStash {
                id: "x".into(),
                missing: ["gone".to_string()].into_iter().collect(),
            },
        )
        .remove(0);
    assert!(matches!(restore.action, Effect::TakeStash { .. }));
    assert_eq!(s.snapshot(&t).draft.text, "prima\n\ndopo");
    assert_eq!(s.snapshot(&t).stash.unwrap().entries.len(), 1);
    complete(&mut s, restore, json!({"saved":true,"revision":8}));
    assert!(s.snapshot(&t).stash.unwrap().entries.is_empty());
}
#[test]
fn context_is_bound_to_the_selected_account_and_report() {
    let mut view = json!({"seq":7,"activeTurn":null,"sessions":[{"session":{"workspace":"/p","provider":"codex","providerInstanceId":"codex:work"},"snapshot":{"status":"observed","model":"m","selectedModel":"m","used":125,"capacity":500,"categories":{"skills":20}}}]});
    assert!(
        super::models::select_context(&view, None, "/p", &selection("codex:different")).is_none()
    );
    let account = selection("codex:work");
    let context = super::models::select_context(&view, None, "/p", &account).unwrap();
    assert_eq!(context.percent(), Some(25.));
    assert_eq!(context.categories["skills"], 20.);
    view["sessions"][0]["snapshot"]["status"] = json!("invalidated");
    assert!(super::models::select_context(&view, None, "/p", &account).is_none());
}

#[test]
fn same_generation_load_retry_and_forget_lock() {
    let mut store = ComposerStore::default();
    let t = target(ComposerComputer::Local);
    let load = store.dispatch(t.clone(), ComposerIntent::Connect(4)).remove(0);
    assert!(store.dispatch(t.clone(), ComposerIntent::Connect(4)).is_empty());
    store.dispatch(t.clone(), ComposerIntent::Complete(load.operation, Err("timeout".into())));
    let retry = store.dispatch(t.clone(), ComposerIntent::Connect(4)).remove(0);
    complete(&mut store, retry, json!({"state":"open","n":1,"drafts":{}}));
    let restore = store.dispatch(t.clone(), ComposerIntent::Forget { id:"held".into(), restore:true }).remove(0);
    assert!(store.snapshot(&t).sending);
    assert!(store.dispatch(t.clone(), ComposerIntent::Text("too soon".into())).is_empty());
    assert!(!store.evict(&t));
    let save = complete(&mut store, restore, json!({"draft":{"text":"recovered"},"clears":7})).remove(0);
    let snapshot = store.snapshot(&t);
    assert_eq!((snapshot.draft.text.as_str(), snapshot.clears, snapshot.sending), ("recovered",7,false));
    complete(&mut store, save, json!({}));
    assert!(store.evict(&t));
    assert_eq!(store.snapshot(&t).generation,0);
}

fn footer_with(s: &mut ComposerStore, t: &ComposerTarget, approvals: Value, sequence: u64) {
    let approvals: Vec<cadrega_core_client::Approval> = serde_json::from_value(approvals).unwrap();
    s.dispatch(t.clone(), ComposerIntent::Footer { generation: 1, sequence, snapshot: FooterSnapshot { approvals, ..Default::default() } });
}

#[test]
fn deferred_questions_survive_their_run_and_leave_the_draft_and_permissions_alone() {
    use cadrega_core_client::{Bootstrap, Push};
    let mut feed = footer::FooterFeed::new("chat".into());
    let b: Bootstrap = serde_json::from_value(json!({
        "conversations": [{"id":"chat", "title":"t", "cwd":"/w", "provider":"codex",
            "model":"m", "state":"running", "runId":"later", "updatedAt":1,
            "deferredQuestions":[
                {"id":"q1", "runId":"past", "title":"Quale?", "options":["A","B"]},
                {"id":"q2", "runId":"past", "title":"Come?"}
            ]}],
        "approvals":[], "providers":[], "outbox":[], "defaultCwd":"/"
    })).unwrap();
    feed.bootstrap(feed.ticket(), &b);
    let (sequence, snapshot) = feed.snapshot();
    assert_eq!(snapshot.approvals.len(), 1);
    let first = &snapshot.approvals[0];
    assert_eq!(first.deferred_count, 2);
    let mut card = cards::QuestionCard::new(first).unwrap();
    assert!(card.collapsed);
    card.choose(1);
    let cards::Advance::Finish(resolution) = card.advance(false) else { panic!() };
    let mut s = ComposerStore::default();
    let t = target(ComposerComputer::Local);
    loaded(&mut s, &t);
    s.dispatch(t.clone(), ComposerIntent::Text("bozza".into()));
    s.dispatch(t.clone(), ComposerIntent::Footer { generation: 1, sequence, snapshot });
    let effects = s.dispatch(t.clone(), ComposerIntent::Resolve(resolution.clone()));
    let Effect::Rpc { method: "question.reply", params } = &effects[0].action else { panic!() };
    assert_eq!(params, &json!({"id":"q1", "conversationId":"chat", "runId":"past", "answer":"B"}));
    assert_eq!(s.snapshot(&t).draft.text, "bozza");
    assert!(s.dispatch(t, ComposerIntent::Resolve(resolution)).is_empty());

    feed.push(&Push::Approvals(serde_json::from_value(json!([{
        "id":"p", "conversationId":"chat", "runId":"later", "title":"Permesso?", "detail":""
    }])).unwrap()));
    let approvals = feed.snapshot().1.approvals;
    assert_eq!(approvals.len(), 1);
    assert_eq!(approvals[0].id, "p");
    feed.push(&Push::Approvals(vec![]));
    assert_eq!(feed.snapshot().1.approvals[0].id, "q1");
}

#[test]
fn a_questionnaire_resolves_once_with_its_answers_skips_and_ids() {
    let mut s = ComposerStore::default();
    let t = target(ComposerComputer::Local);
    loaded(&mut s, &t);
    let approvals = json!([{"id": "ap1", "conversationId": "chat", "runId": "r1", "title": "Domande", "questions": [
        {"id": "q1", "question": "Quale?", "options": ["Rosso", "Blu"]},
        {"id": "q2", "question": "Altro?", "options": ["Sì", "No"]}
    ]}]);
    footer_with(&mut s, &t, approvals.clone(), 1);
    let a: cadrega_core_client::Approval = serde_json::from_value(approvals[0].clone()).unwrap();
    let mut card = cards::QuestionCard::new(&a).unwrap();
    card.choose(1);
    assert_eq!(card.advance(false), cards::Advance::Moved);
    let cards::Advance::Finish(resolution) = card.advance(true) else { panic!("Skip on the last finishes") };
    let effects = s.dispatch(t.clone(), ComposerIntent::Resolve(resolution.clone()));
    assert_eq!(effects.len(), 1);
    let Effect::Rpc { method: "approval.resolve", params } = &effects[0].action else { panic!("{:?}", effects[0].action) };
    assert_eq!(params["conversationId"], "chat");
    assert_eq!(params["runId"], "r1");
    assert_eq!(params["id"], "ap1");
    assert_eq!(params["allow"], true);
    assert_eq!(params["answers"], json!({"q1": "Blu", "q2": []}));
    assert_eq!(params["skipped"], json!(["q2"]));
    assert!(params.get("optionId").is_none());
    // A second press, or the same key held: under way, nothing more leaves.
    assert!(s.snapshot(&t).approval_locked("ap1"));
    assert!(s.dispatch(t.clone(), ComposerIntent::Resolve(resolution.clone())).is_empty());
    // Refused: the card says why and can be answered again.
    s.dispatch(t.clone(), ComposerIntent::Complete(effects[0].operation.clone(), Err("Non inviato".into())));
    assert_eq!(s.snapshot(&t).approval_error("ap1"), Some("Non inviato"));
    assert!(!s.snapshot(&t).approval_locked("ap1"));
    assert_eq!(s.dispatch(t.clone(), ComposerIntent::Resolve(resolution)).len(), 1);
    // The core takes it away: its progress goes with it.
    footer_with(&mut s, &t, json!([]), 2);
    assert!(s.snapshot(&t).approval_progress.is_empty());
}

#[test]
fn a_permission_resolves_with_the_option_chosen_and_never_twice() {
    let mut s = ComposerStore::default();
    let t = target(ComposerComputer::Local);
    loaded(&mut s, &t);
    let approvals = json!([{"id": "p1", "conversationId": "chat", "runId": "r9", "title": "Eseguire git push?", "detail": "git push origin main",
        "options": [{"id": "deny", "label": "Nega", "allow": false, "scope": "once"}, {"id": "allow-once", "label": "Consenti una volta", "allow": true, "scope": "once"}, {"id": "allow-rule", "label": "Consenti sempre", "allow": true, "scope": "persistent"}]}]);
    footer_with(&mut s, &t, approvals.clone(), 1);
    let a: cadrega_core_client::Approval = serde_json::from_value(approvals[0].clone()).unwrap();
    let c = cards::choices(&cards::options_of(&a));
    let allow = cards::resolution(&a, c.primary.as_ref().unwrap());
    let first = s.dispatch(t.clone(), ComposerIntent::Resolve(allow.clone()));
    let Effect::Rpc { params, .. } = &first[0].action else { panic!() };
    assert_eq!((params["optionId"].as_str(), params["allow"].as_bool(), params["runId"].as_str()), (Some("allow-once"), Some(true), Some("r9")));
    // A double click: the second answer, even another one, finds the card locked.
    assert!(s.dispatch(t.clone(), ComposerIntent::Resolve(allow)).is_empty());
    assert!(s.dispatch(t.clone(), ComposerIntent::Resolve(cards::resolution(&a, c.deny.as_ref().unwrap()))).is_empty());
    complete(&mut s, first[0].clone(), json!({"resolved": true}));
    assert!(s.snapshot(&t).approval_locked("p1"), "answered: still while the core takes it away");
    // Another chat's approval, or one no longer open, is never answered from here.
    let mut stray = cards::resolution(&a, c.deny.as_ref().unwrap());
    stray.id = "gone".into();
    assert!(s.dispatch(t.clone(), ComposerIntent::Resolve(stray)).is_empty());
}

#[test]
fn a_model_pick_shows_at_once_and_settles_on_the_answer() {
    let mut s = ComposerStore::default();
    let t = target(ComposerComputer::Local);
    loaded(&mut s, &t);
    let mut low = selection("codex:default");
    low.effort = "low".into();
    let mut medium = low.clone();
    medium.effort = "medium".into();
    let first = s.dispatch(t.clone(), ComposerIntent::Pick(low.clone())).remove(0);
    assert_eq!(s.snapshot(&t).selection().unwrap().effort, "low", "shown before the chat answers");
    assert!(s.snapshot(&t).picking());
    assert!(s.dispatch(t.clone(), ComposerIntent::Pick(medium.clone())).is_empty());
    assert_eq!(s.snapshot(&t).selection().unwrap().effort, "medium", "quick steps add up");
    // The chat's footer still says the old one meanwhile: the pick stays in front.
    s.dispatch(t.clone(), ComposerIntent::Footer { generation: 1, sequence: 5, snapshot: FooterSnapshot { selection: Some(selection("codex:default")), ..Default::default() } });
    assert_eq!(s.snapshot(&t).selection().unwrap().effort, "medium");
    let second = complete(&mut s, first, json!({})).remove(0);
    assert_eq!(s.snapshot(&t).selection().unwrap().effort, "medium");
    // Refused: back to what the chat has.
    s.dispatch(t.clone(), ComposerIntent::Complete(second.operation, Err("rifiutato".into())));
    assert!(!s.snapshot(&t).picking());
    assert_eq!(s.snapshot(&t).selection().unwrap().effort, "low");
}

/// What the arbiter answers a `begin` that took the draft (drafts_arbiter.rs `begin`).
fn taken(clears: u64) -> Value {
    json!({"grant":uuid::Uuid::new_v4().to_string(),"receipt":{"yours":true,"clears":clears,"n":2,"attempt":{"attemptId":"a","ids":{"queueId":"q"},"at":1,"content":{}}}})
}
/// A keystroke's save and the send right after it, both on their way.
fn typed_and_sent(s: &mut ComposerStore, t: &ComposerTarget) -> (ComposerEffect, ComposerEffect) {
    let persist = s.dispatch(t.clone(), ComposerIntent::Text("ciao".into())).remove(0);
    assert!(matches!(persist.action, Effect::Persist { clears: 0, .. }));
    let begin = s.dispatch(t.clone(), submit()).remove(0);
    assert!(matches!(begin.action, Effect::Begin { clears: 0, .. }));
    (persist, begin)
}

/// Wave 8 bug 2: the send got to the store before the keystroke's save, raised the clear number,
/// and the save's `stale` answer came back first. No «Salvataggio della bozza non riuscito»: the
/// send's receipt takes the text, the field empties and the turn goes.
#[test]
fn a_save_refused_stale_behind_its_own_send_says_nothing_and_the_send_takes_the_text() {
    let mut s = ComposerStore::default();
    let t = target(ComposerComputer::Local);
    loaded(&mut s, &t);
    let (persist, begin) = typed_and_sent(&mut s, &t);
    assert!(complete(&mut s, persist, json!({"failed":true,"stale":true})).is_empty());
    assert_eq!(s.snapshot(&t).notice, None, "the send's receipt decides, not the save");
    let after = complete(&mut s, begin, taken(1));
    let snap = s.snapshot(&t);
    assert_eq!((snap.notice.as_deref(), snap.draft.text.as_str(), snap.clears), (None, "", 1));
    let [held, empty] = <[ComposerEffect; 2]>::try_from(after).ok().unwrap();
    assert!(matches!(empty.action, Effect::Persist { clears: 1, draft: Value::Null }));
    assert!(matches!(held.action, Effect::DispatchHeld { .. }));
    complete(&mut s, empty, json!({}));
    complete(&mut s, held, json!({"kind":"done"}));
    let snap = s.snapshot(&t);
    assert_eq!((snap.notice, snap.held, snap.sending), (None, None, false));
    // Answered in the other order the save is an old revision's: nothing either.
    let mut s = ComposerStore::default();
    loaded(&mut s, &t);
    let (persist, begin) = typed_and_sent(&mut s, &t);
    complete(&mut s, begin, taken(1));
    complete(&mut s, persist, json!({"failed":true,"stale":true}));
    assert_eq!(s.snapshot(&t).notice, None);
}

/// The same race while the person swipes to another chat and types there, then comes back:
/// chat A's composer reconnects (same connection) and reads its draft again. No notice on A at
/// any step, and B's own save is B's.
#[test]
fn fast_send_then_swipe_away_and_back_leaves_no_save_notice() {
    let mut s = ComposerStore::default();
    let a = target(ComposerComputer::Local);
    let b = ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Chat("altra".into()) };
    loaded(&mut s, &a);
    let (persist, begin) = typed_and_sent(&mut s, &a);
    // Swiped: B in front, its draft read, typed into.
    s.dispatch(b.clone(), ComposerIntent::Visit(2));
    let load_b = s.dispatch(b.clone(), ComposerIntent::Connect(1)).remove(0);
    complete(&mut s, load_b, json!({"state":"open","n":1,"drafts":{}}));
    let save_b = s.dispatch(b.clone(), ComposerIntent::Text("altro".into())).remove(0);
    let quiet = |s: &ComposerStore| assert_eq!(s.snapshot(&a).notice, None);
    complete(&mut s, persist, json!({"failed":true,"stale":true}));
    quiet(&s);
    complete(&mut s, save_b, json!({}));
    quiet(&s);
    let mut after = complete(&mut s, begin, taken(1));
    quiet(&s);
    let empty = after.pop().unwrap();
    assert!(matches!(empty.action, Effect::Persist { clears: 1, .. }));
    complete(&mut s, empty, json!({}));
    quiet(&s);
    complete(&mut s, after.pop().unwrap(), json!({"kind":"done"}));
    quiet(&s);
    // Back on A: its composer connects again on the same connection and reads its draft.
    let load_a = s.dispatch(a.clone(), ComposerIntent::Connect(1)).remove(0);
    assert!(matches!(load_a.action, Effect::LoadDraft));
    complete(&mut s, load_a, json!({"state":"open","n":3,"drafts":{},"clears":{"chat":1}}));
    let snap = s.snapshot(&a);
    assert_eq!((snap.notice, snap.draft.text.as_str(), snap.clears), (None, "", 1));
    assert_eq!(s.snapshot(&b).draft.text, "altro");
    assert_eq!(s.snapshot(&b).notice, None);
}

/// Saves answered out of order: the older one, not written because a newer one came first, says
/// nothing whether the arbiter names it `superseded` or not (its revision is old).
#[test]
fn an_older_save_answered_after_a_newer_one_says_nothing() {
    for older in [json!({"failed":true,"superseded":true}), json!({"failed":true})] {
        let mut s = ComposerStore::default();
        let t = target(ComposerComputer::Local);
        loaded(&mut s, &t);
        let first = s.dispatch(t.clone(), ComposerIntent::Text("c".into())).remove(0);
        let second = s.dispatch(t.clone(), ComposerIntent::Text("ci".into())).remove(0);
        complete(&mut s, second, json!({}));
        complete(&mut s, first, older);
        assert_eq!(s.snapshot(&t).notice, None);
        assert!(s.evict(&t), "the newer save settled the draft");
    }
    // `superseded` on the text shown (a stash restore's save took the key meanwhile): nothing.
    let mut s = ComposerStore::default();
    let t = target(ComposerComputer::Local);
    loaded(&mut s, &t);
    let only = s.dispatch(t.clone(), ComposerIntent::Text("c".into())).remove(0);
    complete(&mut s, only, json!({"failed":true,"superseded":true}));
    assert_eq!(s.snapshot(&t).notice, None);
}

/// A save that really did not keep the person's unsent text still says so: the store failed
/// (`writeFailed`, `writeLate` both answer `failed`), too long, not the holder, or stale with no
/// send of its own on the way. And a send that does not take the text leaves a deferred stale
/// save to say it (or says its own refusal); a connection gone with the send says it too.
#[test]
fn genuine_save_failures_of_unsent_text_still_say_so() {
    let save_failed = Some(SAVE_FAILED.to_string());
    for answer in [
        json!({"failed":true}),
        json!({"tooLong":true}),
        json!({"failed":true,"notHolder":true}),
        json!({"failed":true,"stale":true}),
        json!({"failed":true,"reading":true}),
    ] {
        let mut s = ComposerStore::default();
        let t = target(ComposerComputer::Local);
        loaded(&mut s, &t);
        let save = s.dispatch(t.clone(), ComposerIntent::Text("non salvato".into())).remove(0);
        complete(&mut s, save, answer.clone());
        assert_eq!(s.snapshot(&t).notice, save_failed, "{answer}");
    }
    let t = target(ComposerComputer::Local);
    // Stale behind a send that found another attempt already held (not `yours`): said.
    let mut s = ComposerStore::default();
    loaded(&mut s, &t);
    let (persist, begin) = typed_and_sent(&mut s, &t);
    complete(&mut s, persist, json!({"failed":true,"stale":true}));
    complete(&mut s, begin, json!({"grant":"g","receipt":{"yours":false,"n":2,"attempt":{"attemptId":"other"}}}));
    assert_eq!(s.snapshot(&t).notice, save_failed);
    // Behind a send the store refused: the refusal is what is said, and the draft is read again.
    let mut s = ComposerStore::default();
    loaded(&mut s, &t);
    let (persist, begin) = typed_and_sent(&mut s, &t);
    complete(&mut s, persist, json!({"failed":true,"stale":true}));
    let reload = complete(&mut s, begin, json!({"grant":"g","receipt":{"refused":"stale"}}));
    assert_eq!(s.snapshot(&t).notice.as_deref(), Some("stale"));
    assert!(matches!(reload[0].action, Effect::LoadDraft));
    // Behind a send whose connection went before its receipt: its fate unknown, said.
    let mut s = ComposerStore::default();
    loaded(&mut s, &t);
    let (persist, _begin) = typed_and_sent(&mut s, &t);
    complete(&mut s, persist, json!({"failed":true,"stale":true}));
    assert_eq!(s.snapshot(&t).notice, None);
    s.dispatch(t.clone(), ComposerIntent::Connect(2));
    assert_eq!(s.snapshot(&t).notice, save_failed);
    // A real failure said earlier goes once a send takes that text into its attempt.
    let mut s = ComposerStore::default();
    loaded(&mut s, &t);
    let save = s.dispatch(t.clone(), ComposerIntent::Text("lungo".into())).remove(0);
    complete(&mut s, save, json!({"tooLong":true}));
    assert_eq!(s.snapshot(&t).notice, save_failed);
    let begin = s.dispatch(t.clone(), submit()).remove(0);
    complete(&mut s, begin, taken(1));
    assert_eq!(s.snapshot(&t).notice, None);
}

#[test]
fn launcher_submit_with_loaded_empty_catalog_guides_to_settings_without_starting_chat() {
    let mut s = ComposerStore::default();
    let t = ComposerTarget {
        computer: ComposerComputer::Local,
        place: ComposerPlace::Launcher("new".into()),
    };
    let e = s.dispatch(t.clone(), ComposerIntent::Connect(1)).remove(0);
    complete(
        &mut s,
        e,
        json!({"state":"open","n":1,"drafts":{"new":{"text":"","files":[],"selection":selection("codex:default")}}}),
    );
    let read_models = s.dispatch(t.clone(), ComposerIntent::ReadModels { refresh: false }).remove(0);
    complete(
        &mut s,
        read_models,
        json!({
            "models": [],
            "errors": { "codex": "Catalogo Codex non disponibile." },
            "accounts": []
        }),
    );
    s.dispatch(
        t.clone(),
        ComposerIntent::Place { cwd: Some("/tmp/project".into()), projectless: false, worktree: None },
    );
    s.dispatch(t.clone(), ComposerIntent::Text("ciao".into()));
    let effects = s.dispatch(t.clone(), submit());
    assert!(
        effects.iter().all(|eff| !matches!(eff.action, Effect::Begin { .. })),
        "must not start a broken conversation when 0 providers are installed"
    );
    let snap = s.snapshot(&t);
    assert!(!snap.sending);
    assert_eq!(snap.draft.text, "ciao", "draft is preserved");
    let notice = snap.notice.as_deref().unwrap_or("");
    assert!(notice.contains("Impostazioni › Provider"), "got notice: {notice}");
}

// ── A new chat: its permissions and its worktree, as shown and as sent ───────────────────

fn launcher() -> ComposerTarget {
    ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Launcher("new".into()) }
}
fn model_of(provider: &str) -> ModelSelection {
    serde_json::from_value(json!({"provider":provider,"model":"m","effort":"high","fast":false})).unwrap()
}
/// A new chat's composer with its draft read: nothing typed, the model of `provider` shown.
fn launcher_loaded(s: &mut ComposerStore, t: &ComposerTarget, provider: &str) {
    let e = s.dispatch(t.clone(), ComposerIntent::Connect(1)).remove(0);
    complete(s, e, json!({"state":"open","n":1,"drafts":{"new":{"text":"","files":[],"selection":model_of(provider)}}}));
}
/// «Accesso completo» chosen and confirmed for the model shown.
fn full_access(s: &mut ComposerStore, t: &ComposerTarget) -> Vec<ComposerEffect> {
    assert!(s.dispatch(t.clone(), ComposerIntent::Permission(PermissionMode::FullAccess)).is_empty());
    assert!(s.snapshot(t).confirm_full_access, "full access asks first");
    s.dispatch(t.clone(), ComposerIntent::ConfirmFullAccess(true))
}
/// The message typed and sent from the launcher, in a project: what the send carries.
fn launched(s: &mut ComposerStore, t: &ComposerTarget, text: &str, place: ComposerIntent) -> AttemptContent {
    s.dispatch(t.clone(), place);
    s.dispatch(t.clone(), ComposerIntent::Text(text.into()));
    let effects = s.dispatch(t.clone(), submit());
    effects
        .into_iter()
        .find_map(|e| match e.action {
            Effect::Begin { content, .. } => Some(content),
            _ => None,
        })
        .expect("the send begins")
}
fn in_project() -> ComposerIntent {
    ComposerIntent::Place { cwd: Some("/tmp/project".into()), projectless: false, worktree: None }
}
/// A core that takes the new chat and its first message, and keeps what `conversation.create`
/// was asked.
struct Creates {
    asked: RefCell<Vec<Value>>,
}
impl ComposerPort for Creates {
    fn computer(&self) -> &ComposerComputer {
        &ComposerComputer::Local
    }
    fn request(&self, method: &str, p: Value) -> Result<Value, Error> {
        Ok(match method {
            "conversation.create" => {
                self.asked.borrow_mut().push(p);
                json!({"id":"chat"})
            }
            "queue.add" => json!({"id":p["id"],"conversationId":"chat","revision":1,"state":"sent"}),
            _ => panic!("{method}"),
        })
    }
    fn subscribe(&self, _: &str) -> (EventStream, Events) {
        unreachable!()
    }
    fn inline(&self, _: &str, _: &[u8], _: &str) -> Result<(), Error> {
        unreachable!()
    }
    fn upload(&self, _: &Path, _: &str, _: &UploadCancel) -> Result<Attachment, Error> {
        unreachable!()
    }
}
/// What `conversation.create` is asked for a send that carries `content`.
fn created_with(content: &AttemptContent) -> Value {
    let port = Creates { asked: Default::default() };
    let store = MemoryStore { computer: ComposerComputer::Local, finish: Default::default(), updates: Default::default() };
    let receipt = json!({"yours":true,"n":1,"attempt":{"ids":{"queueId":"queue","launchId":"launch"},"content":content}});
    assert_eq!(run_held(&port, &store, "new", "grant", &receipt, false, None).unwrap()["kind"], "done");
    let asked = port.asked.borrow();
    assert_eq!(asked.len(), 1, "one chat is created");
    asked[0].clone()
}

/// The user's report: the launcher said «Accesso completo» and the chat started «Manuale». The
/// mode was kept twice, once per provider in the draft (what is sent) and once for whatever
/// provider in the footer (what was shown): another model picked, the footer's stayed.
#[test]
fn a_new_chats_permission_is_its_providers_own_and_another_model_never_shows_it() {
    use super::picker::permission::{PermissionPickerState, mode_of};
    use cadrega_core_client::Provider;
    let mut s = ComposerStore::default();
    let t = launcher();
    launcher_loaded(&mut s, &t, "claude");
    full_access(&mut s, &t);
    let snap = s.snapshot(&t);
    assert_eq!(mode_of(&snap, Provider::Claude), PermissionMode::FullAccess);
    assert_eq!(snap.draft.permissions.get("claude"), Some(&PermissionMode::FullAccess));
    assert_eq!(snap.footer.next_permission, None, "a new chat has no footer: its modes are the draft's alone");
    // Another provider's model: its own mode, which nobody chose. Never Claude's.
    s.dispatch(t.clone(), ComposerIntent::Pick(model_of("antigravity")));
    let snap = s.snapshot(&t);
    assert_eq!(snap.selection().map(|m| m.provider), Some(Provider::Antigravity));
    assert_eq!(mode_of(&snap, Provider::Antigravity), PermissionMode::Ask, "«Manuale», as it will start");
    assert_eq!(PermissionPickerState::new(&snap, Provider::Antigravity).mode, PermissionMode::Ask);
    // What is shown is what is sent: Antigravity's own «ask», beside Claude's choice kept for Claude.
    let content = launched(&mut s, &t, "ciao", in_project());
    assert_eq!(content.permissions.get("antigravity"), Some(&PermissionMode::Ask));
    assert_eq!(created_with(&content)["permissions"], json!({"antigravity":"ask","claude":"fullAccess"}));
    // Back on Claude: its mode is still there.
    let mut s = ComposerStore::default();
    launcher_loaded(&mut s, &t, "claude");
    full_access(&mut s, &t);
    s.dispatch(t.clone(), ComposerIntent::Pick(model_of("antigravity")));
    s.dispatch(t.clone(), ComposerIntent::Pick(model_of("claude")));
    assert_eq!(mode_of(&s.snapshot(&t), Provider::Claude), PermissionMode::FullAccess);
    assert_eq!(launched(&mut s, &t, "ciao", in_project()).permissions.get("claude"), Some(&PermissionMode::FullAccess));
}

#[test]
fn full_access_confirmed_on_an_empty_launcher_is_sent_with_the_chat_it_creates() {
    use super::picker::permission::mode_of;
    use cadrega_core_client::Provider;
    let mut s = ComposerStore::default();
    let t = launcher();
    launcher_loaded(&mut s, &t, "antigravity");
    // Nothing typed yet: the mode is the draft's all the same.
    let saved = full_access(&mut s, &t);
    assert!(saved.iter().all(|e| !matches!(e.action, Effect::Rpc { .. })), "a new chat has nothing to configure on the core");
    assert_eq!(mode_of(&s.snapshot(&t), Provider::Antigravity), PermissionMode::FullAccess);
    assert!(!s.snapshot(&t).confirm_full_access);
    let content = launched(&mut s, &t, "ciao", in_project());
    assert_eq!(content.permissions, [("antigravity".to_string(), PermissionMode::FullAccess)].into());
    let asked = created_with(&content);
    assert_eq!(asked["permissions"], json!({"antigravity":"fullAccess"}));
    assert_eq!(asked["provider"], "antigravity");
    // Sent: the text goes, the mode stays for the next new chat, shown as it will be sent.
    let after = s.snapshot(&t);
    assert_eq!(mode_of(&after, Provider::Antigravity), PermissionMode::FullAccess);
    // «Annulla» applies nothing, and a confirmation for a model no longer shown applies nothing.
    let mut s = ComposerStore::default();
    launcher_loaded(&mut s, &t, "codex");
    s.dispatch(t.clone(), ComposerIntent::Permission(PermissionMode::FullAccess));
    s.dispatch(t.clone(), ComposerIntent::ConfirmFullAccess(false));
    assert_eq!(mode_of(&s.snapshot(&t), Provider::Codex), PermissionMode::Ask);
    s.dispatch(t.clone(), ComposerIntent::Permission(PermissionMode::FullAccess));
    s.dispatch(t.clone(), ComposerIntent::Pick(model_of("claude")));
    s.dispatch(t.clone(), ComposerIntent::ConfirmFullAccess(true));
    let snap = s.snapshot(&t);
    assert!(snap.draft.permissions.is_empty(), "{:?}", snap.draft.permissions);
    // Nothing chosen: «Manuale» is shown, and «ask» is what the chat is created with.
    assert_eq!(created_with(&launched(&mut s, &t, "ciao", in_project()))["permissions"], json!({"claude":"ask"}));
}

#[test]
fn a_draft_read_without_permissions_takes_none_away_from_the_launcher() {
    use super::picker::permission::mode_of;
    use cadrega_core_client::Provider;
    let mut s = ComposerStore::default();
    let t = launcher();
    launcher_loaded(&mut s, &t, "claude");
    // Chosen before anything is typed: the empty draft is saved as none.
    let save = full_access(&mut s, &t).remove(0);
    assert!(matches!(&save.action, Effect::Persist { draft, .. } if draft.is_null()));
    complete(&mut s, save, json!({}));
    // The draft read again (the connection back, a send given back): one that names no mode.
    for draft in [json!({"text":"","files":[],"selection":model_of("claude")}), json!({"text":"ripresa","files":[],"selection":model_of("claude"),"permissions":{}}), json!({"text":"ripresa","files":[],"selection":model_of("claude"),"permissions":null})] {
        let read = s.dispatch(t.clone(), ComposerIntent::Connect(1)).remove(0);
        assert!(matches!(read.action, Effect::LoadDraft));
        complete(&mut s, read, json!({"state":"open","n":2,"drafts":{"new":draft}}));
        assert_eq!(mode_of(&s.snapshot(&t), Provider::Claude), PermissionMode::FullAccess, "still shown");
    }
    let content = launched(&mut s, &t, "ciao", in_project());
    assert_eq!(created_with(&content)["permissions"], json!({"claude":"fullAccess"}), "and still sent");
    // A draft that names a mode is that draft's: read, it is the one shown and sent.
    let mut s = ComposerStore::default();
    launcher_loaded(&mut s, &t, "claude");
    let save = full_access(&mut s, &t).remove(0);
    complete(&mut s, save, json!({}));
    let read = s.dispatch(t.clone(), ComposerIntent::Connect(1)).remove(0);
    complete(&mut s, read, json!({"state":"open","n":2,"drafts":{"new":{"text":"bozza","files":[],"selection":model_of("claude"),"permissions":{"claude":"acceptEdits","codex":"auto"}}}}));
    let snap = s.snapshot(&t);
    assert_eq!(mode_of(&snap, Provider::Claude), PermissionMode::AcceptEdits);
    assert_eq!(mode_of(&snap, Provider::Codex), PermissionMode::Auto);
}

#[test]
fn a_chats_own_permission_is_still_its_footers() {
    use super::picker::permission::mode_of;
    use cadrega_core_client::Provider;
    // An existing chat: the mode is configured on the core, and shown as the core says it.
    let mut s = ComposerStore::default();
    let t = target(ComposerComputer::Local);
    loaded(&mut s, &t);
    let configure = full_access(&mut s, &t).remove(0);
    assert!(matches!(&configure.action, Effect::Rpc { method: "permissions.configure", params } if params["provider"] == "codex" && params["mode"] == "fullAccess"));
    assert!(s.snapshot(&t).draft.permissions.is_empty());
    complete(&mut s, configure, json!({"applied":"live"}));
    let snap = s.snapshot(&t);
    assert_eq!(mode_of(&snap, Provider::Codex), PermissionMode::FullAccess);
    assert_eq!(snap.footer.active_permission, Some(PermissionMode::FullAccess));
    // A chat whose model is the chat's own (no draft selection): the permission is still its provider's.
    let mut s = ComposerStore::default();
    let e = s.dispatch(t.clone(), ComposerIntent::Connect(1)).remove(0);
    complete(&mut s, e, json!({"state":"open","n":1,"drafts":{}}));
    s.dispatch(t.clone(), ComposerIntent::Footer { generation: 1, sequence: 1, snapshot: FooterSnapshot { selection: Some(model_of("claude")), ..Default::default() } });
    let asked = s.dispatch(t.clone(), ComposerIntent::Permission(PermissionMode::AcceptEdits));
    assert!(matches!(&asked[0].action, Effect::Rpc { method: "permissions.configure", params } if params["provider"] == "claude" && params["mode"] == "acceptEdits"), "{asked:?}");
}

#[test]
fn a_worktree_armed_for_the_new_chat_is_asked_with_its_first_message_and_named_after_it() {
    let t = launcher();
    let armed = |base: Option<&str>| ComposerIntent::Place { cwd: Some("/tmp/project".into()), projectless: false, worktree: Some(WorktreeLaunch { base_branch: base.map(str::to_string) }) };
    // From a branch chosen: `worktree: { baseBranch }`, and the prompt names the Cadrega branch.
    let mut s = ComposerStore::default();
    launcher_loaded(&mut s, &t, "codex");
    let content = launched(&mut s, &t, "Fix login modal", armed(Some("main")));
    assert_eq!(content.worktree, Some(WorktreeLaunch { base_branch: Some("main".into()) }));
    assert_eq!(serde_json::to_value(&content).unwrap()["worktree"], json!({"baseBranch":"main"}), "kept with the attempt, for a retry");
    let asked = created_with(&content);
    assert_eq!(asked["worktree"], json!({"baseBranch":"main"}));
    assert_eq!(asked["nameHint"], "Fix login modal");
    assert_eq!(asked["cwd"], "/tmp/project");
    assert_eq!(asked["launchId"], "launch");
    assert!(asked.get("projectless").is_none());
    // No branch chosen: from the project's HEAD (`worktree: {}`).
    let mut s = ComposerStore::default();
    launcher_loaded(&mut s, &t, "codex");
    let content = launched(&mut s, &t, "Prova", armed(None));
    let asked = created_with(&content);
    assert_eq!(asked["worktree"], json!({}));
    assert_eq!(asked["nameHint"], "Prova");
    // Not armed: the chat is created as before, in the project's own folder.
    let mut s = ComposerStore::default();
    launcher_loaded(&mut s, &t, "codex");
    let content = launched(&mut s, &t, "Prova", in_project());
    assert_eq!(content.worktree, None);
    assert!(serde_json::to_value(&content).unwrap().get("worktree").is_none());
    let asked = created_with(&content);
    assert!(asked.get("worktree").is_none() && asked.get("nameHint").is_none(), "{asked}");
    assert_eq!(asked["cwd"], "/tmp/project");
    // An attempt recorded before worktrees reads as one without.
    let old: AttemptContent = serde_json::from_value(json!({"text":"ciao","attachments":[],"selection":model_of("codex"),"mode":"next_turn","computer":"","cwd":"/tmp/project"})).unwrap();
    assert_eq!(old.worktree, None);
    // Without a project there is nothing to make a worktree of: the mark is dropped at the place.
    let mut s = ComposerStore::default();
    launcher_loaded(&mut s, &t, "codex");
    let content = launched(&mut s, &t, "Prova", ComposerIntent::Place { cwd: None, projectless: true, worktree: Some(WorktreeLaunch::default()) });
    assert_eq!((content.worktree.clone(), content.projectless), (None, true));
    let asked = created_with(&content);
    assert!(asked.get("worktree").is_none());
    assert_eq!((asked["projectless"].clone(), asked["nameHint"].clone()), (json!(true), json!("Prova")));
    // Armed, then switched off before the send: the next place says none.
    let mut s = ComposerStore::default();
    launcher_loaded(&mut s, &t, "codex");
    s.dispatch(t.clone(), armed(Some("main")));
    assert!(s.snapshot(&t).worktree.is_some());
    assert_eq!(launched(&mut s, &t, "Prova", in_project()).worktree, None);
    // Arming one starts nothing by itself: no effect leaves the store before the message does.
    let mut s = ComposerStore::default();
    launcher_loaded(&mut s, &t, "codex");
    assert!(s.dispatch(t.clone(), armed(Some("main"))).is_empty());
}

#[test]
fn command_modes_travel_in_the_attempt_and_never_steer() {
    let mut store = ComposerStore::default();
    let chat = target(ComposerComputer::Local);
    loaded(&mut store, &chat);
    let snapshot = FooterSnapshot {
        running: true,
        run: Some("original".into()),
        running_provider: Some(cadrega_core_client::Provider::Codex),
        can_steer: true,
        selection: Some(selection("codex:default")),
        ..Default::default()
    };
    store.dispatch(chat.clone(), ComposerIntent::Footer { generation: 1, sequence: 1, snapshot });
    store.dispatch(chat.clone(), ComposerIntent::ToggleMode(TurnMode::Goal));
    store.dispatch(chat.clone(), ComposerIntent::Text("verifica".into()));
    let Effect::Begin { content, .. } = store.dispatch(chat, submit()).remove(0).action else { panic!() };
    assert_eq!(content.mode, AttemptMode::Queue);
    assert_eq!(json!(content.message())["modes"], json!(["goal"]));
}

fn request_models(store: &mut ComposerStore, t: &ComposerTarget) -> ComposerEffect {
    store.dispatch(t.clone(), ComposerIntent::ReadModels { refresh: false }).remove(0)
}

#[test]
fn accounts_change_during_models_read_queues_one_reread() {
    for fail in [false, true] {
        let mut store = ComposerStore::default();
        let t = target(ComposerComputer::Local);
        loaded(&mut store, &t);
        let first = request_models(&mut store, &t);
        for refresh in [fail, false] {
            assert!(store.dispatch(t.clone(), ComposerIntent::ReadModels { refresh }).is_empty());
        }
        let reply = if fail { Err("offline".into()) } else { Ok(json!({"models":[]})) };
        let mut next = store.dispatch(t.clone(), ComposerIntent::Complete(first.operation, reply));
        assert_eq!(next.len(), 1);
        assert!(matches!(&next[0].action, Effect::Rpc { method: "models.list", params } if params["refresh"] == fail));
        assert!(complete(&mut store, next.remove(0), json!({"models":[]})).is_empty());
    }
}

#[test]
fn old_chat_dispatch_cannot_replace_newer_shared_catalog() {
    let mut store = ComposerStore::default();
    let a = target(ComposerComputer::Local);
    let b = ComposerTarget { place: ComposerPlace::Chat("b".into()), ..a.clone() };
    let c = ComposerTarget { place: ComposerPlace::Chat("c".into()), ..a.clone() };
    loaded(&mut store, &a);
    loaded(&mut store, &b);
    let partial = json!({"models":[{"provider":"grok","model":"grok","label":"Grok"}]});
    let first = request_models(&mut store, &a);
    complete(&mut store, first, partial.clone());
    let slow = request_models(&mut store, &a);
    let fast = request_models(&mut store, &b);
    let mut full = partial.clone();
    full["models"].as_array_mut().unwrap().push(json!({"provider":"antigravity","model":"gemini-4-neon","label":"Gemini 4 Neon"}));
    complete(&mut store, fast, full);
    assert_eq!(store.snapshot_seeded(&a, None, false).catalog.unwrap().models.len(), 2);
    store.dispatch(a.clone(), ComposerIntent::Text("bozza".into()));
    store.dispatch(a.clone(), ComposerIntent::Footer { generation: 1, sequence: 1, snapshot: Default::default() });
    complete(&mut store, slow, partial);
    for t in [&a, &b, &c] {
        assert_eq!(store.snapshot_seeded(t, None, false).catalog.unwrap().models.len(), 2);
    }
}

#[test]
fn retired_generation_cannot_publish_catalog() {
    let mut store = ComposerStore::default();
    let a = target(ComposerComputer::Local);
    let b = ComposerTarget { place: ComposerPlace::Chat("b".into()), ..a.clone() };
    let other = target(paired());
    for t in [&a, &b, &other] { loaded(&mut store, t); }
    let old = json!({"models":[{"provider":"grok","model":"grok","label":"Grok"}]});
    let first = request_models(&mut store, &a);
    complete(&mut store, first, old.clone());
    let late = request_models(&mut store, &a);
    let retired = request_models(&mut store, &b);
    store.dispatch(b.clone(), ComposerIntent::Connect(2));
    assert!(store.snapshot_seeded(&b, None, false).catalog.is_none());
    assert!(store.snapshot(&a).catalog.is_none());
    complete(&mut store, late, old.clone());
    complete(&mut store, retired, old);
    for t in [&a, &b, &other] {
        assert!(store.snapshot_seeded(t, None, false).catalog.is_none());
    }
}
