//! Wire 4 against its fixture (packages/contracts/src/fixtures/continuity.json, the cases of the
//! design's «Contratto 4»): the requests this crate makes are the fixture's, byte for byte as JSON,
//! and every answer, refusal and published record of the fixture reads here.
use crate::client::{mark_unread, read_through, run_cancel, sidebar_flag};
use crate::error::Error;
use crate::types::{Conversation, FlagOp, LaunchSelection, NewConversation, Provider, QueuedMessage, ReadMarker, StopAnswer, StopOutcome, StopTarget};
use serde_json::{Value, json};

fn fixture() -> Value {
    serde_json::from_str(include_str!("../../../packages/contracts/src/fixtures/continuity.json")).expect("continuity.json")
}

fn cases() -> Vec<Value> {
    fixture()["cases"].as_array().unwrap().clone()
}

/// The request without its method: the parameters this crate sends beside it.
fn params(case: &Value) -> Value {
    let mut request = case["request"].clone();
    request.as_object_mut().unwrap().remove("method");
    request
}

fn method(case: &Value) -> &str {
    case["request"]["method"].as_str().unwrap()
}

fn admitted(case: &Value) -> bool {
    case["door"] == "admitted"
}

#[test]
fn the_fixture_is_wire_4() {
    assert_eq!(fixture()["wire"], 4);
    assert!(cases().len() >= 50);
}

#[test]
fn reads_are_sent_as_the_fixture_says() {
    let mut seen = 0;
    for case in cases().iter().filter(|c| method(c) == "conversation.read" && admitted(c)) {
        let request = params(case);
        let chat = request["conversationId"].as_str().unwrap();
        let sent = match request.get("through") {
            Some(through) => read_through(chat, through.as_u64().unwrap()),
            None => mark_unread(chat),
        };
        assert_eq!(sent, request, "{}", case["name"]);
        let answer: ReadMarker = serde_json::from_value(case["answer"].clone()).unwrap();
        assert_eq!((answer.outcome, answer.seen), (case["answer"]["outcome"].as_u64().unwrap(), case["answer"]["seen"].as_u64().unwrap()));
        seen += 1;
    }
    assert!(seen >= 7);
}

#[test]
fn stops_name_their_object_as_the_fixture_says() {
    let mut outcomes = Vec::new();
    for case in cases().iter().filter(|c| method(c) == "run.cancel" && admitted(c)) {
        let request = params(case);
        let target: StopTarget = serde_json::from_value(request["target"].clone()).unwrap_or_else(|e| panic!("{}: {e}", case["name"]));
        assert_eq!(run_cancel(request["conversationId"].as_str().unwrap(), &target), request, "{}", case["name"]);
        let answer: StopAnswer = serde_json::from_value(case["answer"].clone()).unwrap();
        assert_ne!(answer.stop, StopOutcome::Unknown, "{}", case["name"]);
        outcomes.push(answer.stop);
    }
    for outcome in [StopOutcome::Requested, StopOutcome::Already, StopOutcome::Gone, StopOutcome::Unavailable] {
        assert!(outcomes.contains(&outcome), "{outcome:?} has its case");
    }
    // The chat alone names nothing: no such form here.
    assert!(cases().iter().any(|c| c["name"] == "stop.chat_only" && c["invalid"] == true));
}

#[test]
fn a_pin_or_an_archive_goes_alone_and_unnumbered() {
    for case in cases().iter().filter(|c| method(c) == "sidebar.apply" && admitted(c)) {
        let request = params(case);
        let op = &request["ops"][0];
        let id = op["id"].as_str().unwrap().to_owned();
        let flag = match op["type"].as_str().unwrap() {
            "chat.pin" => FlagOp::Pin { id, pinned: op["pinned"].as_bool().unwrap() },
            "chat.archive" => FlagOp::Archive { id, archived: op["archived"].as_bool().unwrap() },
            other => panic!("{other}"),
        };
        assert_eq!(sidebar_flag(&flag), request, "{}", case["name"]);
    }
}

#[test]
fn a_recoverable_creation_is_sent_as_the_fixture_says() {
    let mut seen = 0;
    for case in cases().iter().filter(|c| method(c) == "conversation.create" && admitted(c)) {
        let request = params(case);
        let selection = &request["selection"];
        let mut new = if request["projectless"] == true {
            NewConversation::projectless(Provider::Codex)
        } else {
            NewConversation::in_folder(Provider::Codex, request["cwd"].as_str().unwrap())
        };
        new.name_hint = request["nameHint"].as_str().map(str::to_owned);
        new.launch_id = Some(request["launchId"].as_str().unwrap().to_owned());
        new.selection = Some(LaunchSelection {
            provider: Provider::Codex,
            provider_instance_id: None,
            model: selection["model"].as_str().unwrap().to_owned(),
            effort: selection["effort"].as_str().unwrap().to_owned(),
            fast: selection["fast"].as_bool().unwrap(),
        });
        assert_eq!(serde_json::to_value(&new).unwrap(), request, "{}", case["name"]);
        seen += 1;
    }
    assert!(seen >= 6);
}

#[test]
fn every_answer_and_refusal_reads() {
    for case in cases() {
        let name = &case["name"];
        if let Some(code) = case["refusal"].as_str() {
            let body = json!({ "error": "refused", "conflict": { "code": code, "current": case.get("current").cloned().unwrap_or(Value::Null) } });
            let error = Error::from_status(409, &body.to_string());
            assert_eq!(error.refusal(), Some(code), "{name}");
            if let Some(current) = case.get("current") {
                let row: QueuedMessage = serde_json::from_value(current.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
                assert_eq!(row.conversation_id, case["request"]["conversationId"].as_str().unwrap(), "{name}");
            }
            continue;
        }
        let Some(answer) = case.get("answer") else { continue };
        match method(&case) {
            "conversation.create" => {
                let chat: Conversation = serde_json::from_value(answer.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
                assert!(!chat.unseen(), "{name}: a new chat has nothing to read");
            }
            m if m.starts_with("queue.") => {
                let row: QueuedMessage = serde_json::from_value(answer.clone()).unwrap_or_else(|e| panic!("{name}: {e}"));
                assert_eq!(row.sending_revision, answer["sendingRevision"].as_u64(), "{name}");
            }
            _ => {}
        }
    }
    // A refusal of another kind reads as none.
    assert_eq!(Error::Rejected("x".into()).refusal(), None);
}

#[test]
fn the_records_wire_4_publishes_read() {
    let published = &fixture()["published"];
    let chat: Conversation = serde_json::from_value(published["conversation"].clone()).unwrap();
    assert_eq!((chat.outcome, chat.seen), (3, 2));
    assert!(chat.unseen());
    // No run: the Stop of its row names the residual work of the turn the core published.
    assert_eq!(chat.stop_target(), Some(StopTarget::Background { turn_id: chat.background_turn_id.clone().unwrap() }));
    // A catalog row is read as a chat, as every row is.
    let row: Conversation = serde_json::from_value(published["catalogRow"].clone()).unwrap();
    assert_eq!((row.outcome, row.seen, row.background_turn_id.as_deref()), (3, 2, chat.background_turn_id.as_deref()));
    let queued: QueuedMessage = serde_json::from_value(published["outboxRow"].clone()).unwrap();
    assert_eq!((queued.state.as_str(), queued.sending_revision), ("sending", Some(queued.revision)));
    let target = StopTarget::Admission { queue_id: queued.id.clone(), sending_revision: queued.sending_revision.unwrap() };
    assert_eq!(serde_json::to_value(&target).unwrap(), json!({ "kind": "admission", "queueId": queued.id, "sendingRevision": 2 }));
    // A record without the pair (before wire 4) reads as 0/0 here: the core always sends it.
    let bare: Conversation = serde_json::from_value(json!({ "id": "c", "title": "t", "cwd": "/", "provider": "codex", "state": "idle", "updatedAt": 1 })).unwrap();
    assert!(!bare.unseen() && bare.stop_target().is_none());
}

/// Wire 4: a timeline page carries the chat's committed pair of its own snapshot.
#[test]
fn a_page_carries_its_pair() {
    let page: crate::timeline::Page = serde_json::from_value(fixture()["published"]["page"].clone()).unwrap();
    assert_eq!(page.state, Some(crate::types::ReadPair { outcome: 3, seen: 2 }));
    let before: crate::timeline::Page = serde_json::from_value(json!({ "items": [], "before": null })).unwrap();
    assert_eq!(before.state, None);
}
