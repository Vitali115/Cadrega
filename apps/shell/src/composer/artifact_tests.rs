//! Artefatti v3 in the native composer: an artifact attached as a pointer, once by its key and
//! at most twelve, refused on another Computer's chat; kept in the draft as the web composer
//! keeps it, sent beside the chats, parked and restored with the prompt.
use super::{attempts::*, *};
use cadrega_core_client::{ArtifactRef, MAX_ARTIFACT_ATTACHMENTS, Pin, composer::*};
use serde_json::{Value, json};

const CANVAS: &str = "00000000-0000-4000-8000-000000000006";

fn local() -> ComposerTarget {
    ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Chat("chat".into()) }
}
fn paired() -> ComposerTarget {
    ComposerTarget { computer: ComposerComputer::Paired(Pin::new(&"A".repeat(43)).unwrap()), place: ComposerPlace::Chat("chat".into()) }
}
fn selection() -> ModelSelection {
    serde_json::from_value(json!({"provider":"codex","providerInstanceId":"codex:default","model":"m","effort":"high","fast":false})).unwrap()
}
fn loaded(s: &mut ComposerStore, t: &ComposerTarget, draft: Value) {
    let e = s.dispatch(t.clone(), ComposerIntent::Connect(1)).remove(0);
    s.dispatch(e.operation.target.clone(), ComposerIntent::Complete(e.operation, Ok(json!({"state":"open","n":1,"drafts":{"chat":draft}}))));
}
fn artifact(v: Value) -> ArtifactRef {
    ArtifactRef::read(&v).unwrap_or_else(|| panic!("{v}"))
}
fn page(i: usize) -> ArtifactRef {
    artifact(json!({ "kind": "page", "id": format!("p{i}"), "title": format!("Pagina {i}") }))
}
fn keys(s: &ComposerStore, t: &ComposerTarget) -> Vec<String> {
    s.snapshot(t).draft.artifacts.iter().map(ArtifactRef::key).collect()
}
fn persisted(effects: &[ComposerEffect]) -> Option<Value> {
    effects.iter().find_map(|e| match &e.action {
        Effect::Persist { draft, .. } => Some(draft.clone()),
        _ => None,
    })
}

#[test]
fn an_artifact_is_attached_once_by_its_key_and_at_most_twelve() {
    let mut s = ComposerStore::default();
    let t = local();
    loaded(&mut s, &t, json!({"text":"","files":[],"selection":selection()}));
    let board = artifact(json!({ "kind": "canvas", "id": CANVAS, "title": "Tavole", "pageId": "p", "boardId": "b" }));
    let whole = artifact(json!({ "kind": "canvas", "id": CANVAS, "title": "Tavole" }));
    let saved = persisted(&s.dispatch(t.clone(), ComposerIntent::Artifact(board.clone()))).expect("a draft with an artifact is saved");
    assert_eq!(saved["artifacts"], json!([board]), "kept in the draft as the web composer keeps it");
    // The same board again, renamed: one artifact. The whole canvas: another.
    let renamed = artifact(json!({ "kind": "canvas", "id": CANVAS, "title": "Altro", "pageId": "p", "boardId": "b", "boardTitle": "Hero" }));
    assert!(persisted(&s.dispatch(t.clone(), ComposerIntent::Artifact(renamed))).is_none(), "a duplicate changes nothing");
    s.dispatch(t.clone(), ComposerIntent::Artifact(whole));
    assert_eq!(keys(&s, &t), [format!("canvas:{CANVAS}:p:b"), format!("canvas:{CANVAS}")]);
    for i in 0..20 {
        s.dispatch(t.clone(), ComposerIntent::Artifact(page(i)));
    }
    assert_eq!(s.snapshot(&t).draft.artifacts.len(), MAX_ARTIFACT_ATTACHMENTS);
    assert_eq!(s.snapshot(&t).notice.as_deref(), Some(state::ARTIFACTS_FULL));
    // Removed one by one by its place, as its × says.
    s.dispatch(t.clone(), ComposerIntent::RemoveArtifact(0));
    assert_eq!(keys(&s, &t)[0], format!("canvas:{CANVAS}"));
    assert_eq!(s.snapshot(&t).draft.artifacts.len(), MAX_ARTIFACT_ATTACHMENTS - 1);
}

#[test]
fn another_computers_chat_takes_no_artifact() {
    let mut s = ComposerStore::default();
    let t = paired();
    loaded(&mut s, &t, json!({"text":"","files":[],"selection":selection()}));
    assert!(persisted(&s.dispatch(t.clone(), ComposerIntent::Artifact(page(1)))).is_none());
    assert!(s.snapshot(&t).draft.artifacts.is_empty());
    assert_eq!(s.snapshot(&t).notice.as_deref(), Some(state::ARTIFACTS_HERE_ONLY));
}

#[test]
fn a_saved_draft_brings_its_artifacts_back_and_alone_they_send() {
    let mut s = ComposerStore::default();
    let t = local();
    let board = json!({ "kind": "canvas", "id": CANVAS, "title": "Tavole", "pageId": "p", "boardId": "b" });
    loaded(&mut s, &t, json!({"text":"","files":[],"selection":selection(),"artifacts":[board, {"kind":"nope"}, board]}));
    assert_eq!(keys(&s, &t), [format!("canvas:{CANVAS}:p:b")], "read leniently, each once");
    let sent = s.dispatch(t.clone(), ComposerIntent::Submit { from_keyboard: true, mode: AttemptMode::NextTurn, computer_name: "Mac".into() });
    let content = sent.iter().find_map(|e| match &e.action { Effect::Begin { content, .. } => Some(content.clone()), _ => None }).expect("artifacts alone are a message");
    // `queue.add` carries them beside the chats, as the contracts name them.
    let message = serde_json::to_value(content.message()).unwrap();
    assert_eq!(message["artifacts"], json!([board]));
    assert_eq!(message["chats"], json!([]));
    // A message without any leaves the field out, for an older core.
    let mut plain = content.clone();
    plain.artifacts.clear();
    assert!(serde_json::to_value(plain.message()).unwrap().get("artifacts").is_none());
    // The attempt's record reads back with them, and one recorded before them with none.
    let record: AttemptContent = serde_json::from_value(serde_json::to_value(&content).unwrap()).unwrap();
    assert_eq!(record.artifacts, content.artifacts);
    let mut before = serde_json::to_value(&content).unwrap();
    before.as_object_mut().unwrap().remove("artifacts");
    assert!(serde_json::from_value::<AttemptContent>(before).unwrap().artifacts.is_empty());
}

#[test]
fn the_stash_keeps_the_web_composers_artifacts_when_written_back() {
    let entry = json!({ "id": "e1", "text": "t", "attachments": [], "chats": [], "artifacts": [{ "kind": "page", "id": "p1", "title": "A" }, { "kind": "nope" }], "savedAt": 1, "conversationId": null });
    let read: StashEntry = serde_json::from_value(entry).unwrap();
    assert_eq!(read.artifacts.iter().map(ArtifactRef::key).collect::<Vec<_>>(), ["page:p1"]);
    let back = serde_json::to_value(&read).unwrap();
    assert_eq!(back["artifacts"], json!([{ "kind": "page", "id": "p1", "title": "A" }]));
    let none: StashEntry = serde_json::from_value(json!({ "id": "e2", "text": "t", "attachments": [], "savedAt": 1, "conversationId": null })).unwrap();
    assert!(serde_json::to_value(&none).unwrap().get("artifacts").is_none());
    // A queued row's artifacts open with it in the editor.
    let row: cadrega_core_client::QueuedMessage = serde_json::from_value(json!({ "id": "q", "conversationId": "chat", "state": "queued", "revision": 1, "artifacts": [{ "kind": "media", "id": "m1", "name": "a.png" }] })).unwrap();
    assert_eq!(row.artifacts.iter().map(ArtifactRef::key).collect::<Vec<_>>(), ["media:m1"]);
}

fn footer_with(s: &mut ComposerStore, t: &ComposerTarget, row: Value) {
    let row = serde_json::from_value(row).unwrap();
    s.dispatch(t.clone(), ComposerIntent::Footer { generation: 1, sequence: 1, snapshot: FooterSnapshot { rows: vec![row], ..Default::default() } });
}
fn submit() -> ComposerIntent {
    ComposerIntent::Submit { from_keyboard: true, mode: AttemptMode::NextTurn, computer_name: "Mac".into() }
}
fn rpcs(effects: &[ComposerEffect]) -> Vec<(&'static str, Value)> {
    effects.iter().filter_map(|e| match &e.action { Effect::Rpc { method, params } => Some((*method, params.clone())), _ => None }).collect()
}

/// Another Computer's queued row: its artifacts are not this Mac's to change. Edited here they
/// stay with the row (no chip to take off, none sent: its core keeps them), its text is edited;
/// emptied, the edit goes nowhere (neither an empty message nor the row removed) and says why.
#[test]
fn another_computers_queued_row_keeps_its_artifacts_through_an_edit() {
    let mut s = ComposerStore::default();
    let t = paired();
    loaded(&mut s, &t, json!({"text":"","files":[],"selection":selection()}));
    let page = json!({ "kind": "page", "id": "p1", "title": "Note" });
    footer_with(&mut s, &t, json!({"id":"r","conversationId":"chat","revision":3,"state":"queued","text":"prima","artifacts":[page]}));
    s.dispatch(t.clone(), ComposerIntent::EditRow("r".into()));
    let snap = s.snapshot(&t);
    assert!(snap.draft.artifacts.is_empty(), "no chip of another Computer's artifact");
    assert_eq!((snap.editing_keeps, snap.notice.as_deref()), (1, Some(state::EDIT_KEEPS_ARTIFACTS)));
    s.dispatch(t.clone(), ComposerIntent::Text("corretta".into()));
    let sent = rpcs(&s.dispatch(t.clone(), submit()));
    assert_eq!(sent.len(), 1);
    let (method, params) = &sent[0];
    assert_eq!((*method, params["text"].clone()), ("queue.edit", json!("corretta")));
    assert!(params.get("artifacts").is_none(), "nothing to say about them: they stay");

    // A row of artifacts alone, its text emptied here: nothing goes, and the person is told.
    let mut s = ComposerStore::default();
    loaded(&mut s, &t, json!({"text":"","files":[],"selection":selection()}));
    footer_with(&mut s, &t, json!({"id":"r","conversationId":"chat","revision":3,"state":"queued","text":"","artifacts":[page]}));
    s.dispatch(t.clone(), ComposerIntent::EditRow("r".into()));
    assert!(rpcs(&s.dispatch(t.clone(), submit())).is_empty(), "neither queue.edit empty nor queue.remove");
    assert_eq!(s.snapshot(&t).notice.as_deref(), Some(state::EDIT_KEEPS_EMPTY));
    assert!(s.snapshot(&t).editing.is_some(), "still editing: Esc puts it back as it was");
    s.dispatch(t.clone(), ComposerIntent::CancelEdit);
    assert_eq!((s.snapshot(&t).editing.is_none(), s.snapshot(&t).editing_keeps), (true, 0));

    // This Mac's own row: its artifacts open as chips, to keep or take off.
    let mut s = ComposerStore::default();
    let here = local();
    loaded(&mut s, &here, json!({"text":"","files":[],"selection":selection()}));
    footer_with(&mut s, &here, json!({"id":"r","conversationId":"chat","revision":3,"state":"queued","text":"","artifacts":[page]}));
    s.dispatch(here.clone(), ComposerIntent::EditRow("r".into()));
    assert_eq!((keys(&s, &here), s.snapshot(&here).editing_keeps), (vec!["page:p1".to_string()], 0));
}

/// A prompt whose artifacts would take the message past twelve stays in the Stash, whole, and
/// the limit is said (the web composer's `restoreStash`); one that fits comes back.
#[test]
fn a_stash_prompt_past_twelve_artifacts_stays_in_the_stash() {
    let mut s = ComposerStore::default();
    let t = local();
    let attached: Vec<Value> = (0..10).map(|i| json!({ "kind": "page", "id": format!("p{i}"), "title": "T" })).collect();
    loaded(&mut s, &t, json!({"text":"","files":[],"selection":selection(),"artifacts":attached}));
    let parked = |ids: std::ops::Range<usize>| ids.map(|i| json!({ "kind": "page", "id": format!("p{i}"), "title": "T" })).collect::<Vec<_>>();
    let read = s.dispatch(t.clone(), ComposerIntent::ReadStash).remove(0);
    let stash = json!({"version":1,"revision":7,"entries":[
        {"id":"big","text":"tre in più","savedAt":1,"conversationId":null,"attachments":[],"artifacts":parked(8..13)},
        {"id":"fits","text":"due in più","savedAt":2,"conversationId":null,"attachments":[],"artifacts":parked(9..12)},
    ],"archived":[]});
    s.dispatch(read.operation.target.clone(), ComposerIntent::Complete(read.operation, Ok(stash)));
    let restore = |s: &mut ComposerStore, id: &str| s.dispatch(t.clone(), ComposerIntent::RestoreStash { id: id.into(), missing: Default::default() });
    // p8, p9 are attached already: p10, p11, p12 more make thirteen.
    let took = restore(&mut s, "big");
    assert!(!took.iter().any(|e| matches!(e.action, Effect::TakeStash { .. })), "not taken from the Stash");
    assert_eq!(s.snapshot(&t).notice.as_deref(), Some(state::ARTIFACTS_FULL));
    assert_eq!(s.snapshot(&t).draft.artifacts.len(), 10);
    assert_eq!(s.snapshot(&t).stash.unwrap().entries.len(), 2);
    // p9 is attached: p10, p11 more make twelve.
    let took = restore(&mut s, "fits");
    assert!(took.iter().any(|e| matches!(e.action, Effect::TakeStash { .. })));
    assert_eq!(s.snapshot(&t).draft.artifacts.len(), 12);
}
