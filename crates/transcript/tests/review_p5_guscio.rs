//! The selected front recovers its committed marker after a transient latest-page failure.
use cadrega_core_client::Push;
use cadrega_transcript::timeline::{Command, Timeline};
use serde_json::{Value, json};

fn push(t: &mut Timeline, chat: &str, outcome: u64) {
    t.push(Push::from_value(json!({"type":"events","events":[
        {"type":"item.start","seq":2*outcome, "item":{"id":format!("{chat}-{outcome}"),
            "conversationId":chat,"runId":"r","kind":"assistant","status":"completed","text":"A reply"}},
        {"type":"conversation","seq":2*outcome+1,"conversation":{"id":chat,"title":chat,"cwd":"/",
            "provider":"codex","state":"idle","updatedAt":1,"outcome":outcome,"seen":0}}
    ]})));
}

#[test]
fn a_failed_latest_page_retries_only_for_its_front_after_the_deadline() {
    let mut t = Timeline::default();
    t.select("a");
    let watch = t.take_requests().into_iter().find(|r| matches!(r.command, Command::Watch { .. })).unwrap();
    t.answer(watch.id, Ok(Value::Null), 0.);
    let page = t.take_requests().into_iter().find(|r| matches!(r.command, Command::Page { .. })).unwrap();
    t.answer(page.id, Err("the core was busy".into()), 0.);
    assert!(!t.loading(), "the failed select ends its loading: the window takes live events");
    for n in 3..6 {
        push(&mut t, "a", n);
        t.drain();
    }
    assert!(t.items.contains_key("a-5"), "the live stream is drawn");
    assert_eq!(t.displayed_outcome(), None);
    let due = cadrega_transcript::timeline::PAGE_RETRY_MS;
    assert_eq!(t.retry_latest("b", due), None);
    assert_eq!(t.retry_latest("a", due - 1.), Some(due));
    assert!(t.take_requests().is_empty());
    t.retry_latest("a", due);
    t.retry_latest("a", due + 1.);
    let requests = t.take_requests();
    assert_eq!(requests.len(), 1);
    assert!(matches!(requests[0].command, Command::Watch { .. }));
    t.answer(requests[0].id, Ok(Value::Null), due);
    let page = t.take_requests().into_iter().find(|r| matches!(r.command, Command::Page { .. })).unwrap();
    t.answer(page.id, Ok(json!({"items":[],"state":{"outcome":5,"seen":3}})), due);
    assert_eq!(t.displayed_outcome(), Some(5));
}

#[test]
fn a_page_without_a_marker_waits_for_the_first_commit_and_reloads_once() {
    let mut t = Timeline::default();
    t.select("new-chat");
    let watch = t.take_requests().pop().unwrap();
    t.answer(watch.id, Ok(Value::Null), 0.);
    let page = t.take_requests().pop().unwrap();
    t.answer(page.id, Ok(json!({"items":[]})), 0.);
    t.take_requests(); // executions
    t.retry_latest("new-chat", 5000.);
    assert!(t.take_requests().is_empty(), "no polling a chat before its first commit");
    push(&mut t, "new-chat", 1);
    t.drain();
    assert_eq!(t.displayed_outcome(), None);
    t.retry_latest("new-chat", 5000.);
    let watch = t.take_requests().pop().unwrap();
    assert!(matches!(watch.command, Command::Watch { .. }));
    t.answer(watch.id, Ok(Value::Null), 5000.);
    let page = t.take_requests().pop().unwrap();
    t.answer(page.id, Ok(json!({"items":[],"state":{"outcome":1,"seen":0}})), 5000.);
    assert_eq!(t.displayed_outcome(), Some(1));
}
