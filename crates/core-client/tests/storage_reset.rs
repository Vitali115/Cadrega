use cadrega_core_client::{Bootstrap, Push, State, StreamEvent};
use serde_json::json;

fn snapshot() -> Bootstrap {
    serde_json::from_value(json!({
        "conversations": [],
        "approvals": [{ "id": "fixture", "conversationId": "c", "runId": "r", "title": "Old approval" }],
        "defaultCwd": "/fixture", "providers": []
    })).unwrap()
}

#[test]
fn stale_bootstrap_cannot_resurrect_an_approval_resolved_while_in_flight() {
    let mut state = State::new();
    state.bootstrap(state.since(), snapshot());
    let since = state.since();
    state.apply_push(&Push::Approvals(vec![]));
    state.bootstrap(since, snapshot());
    assert!(state.approvals.is_empty(), "a stale snapshot restored a resolved approval");
}

#[test]
fn an_event_stream_reconnect_does_not_repeat_the_retained_fatal_prompt() {
    let mut state = State::new();
    let failure = Push::from_json(r#"{"type":"reset","error":"L'archivio non risponde."}"#);
    assert!(state.apply_push(&failure).storage_error);
    // The actual stream emits Opened and a synthetic plain Reset before reading the retained error.
    assert!(!state.apply(&StreamEvent::Opened { conversation_id: String::new() }).bootstrap);
    state.apply_push(&Push::Reset);
    assert!(!state.apply_push(&failure).storage_error, "duplicate prompt for the same retained diagnosis");
}

#[test]
fn fatal_reset_invalidates_a_pending_retry_and_only_the_latest_plain_reset_reopens() {
    let mut state = State::new();
    let old = state.since();
    state.apply_push(&Push::from_json(r#"{"type":"reset","error":"L'archivio non risponde."}"#));
    assert!(!state.accepts_bootstrap(old));
    assert!(!state.accepts_bootstrap(state.since()));
    assert!(state.apply_push(&Push::Reset).bootstrap);
    let first = state.since();
    assert!(state.apply_push(&Push::Reset).bootstrap);
    assert!(!state.accepts_bootstrap(first));
    state.bootstrap(first, snapshot());
    assert!(!state.is_bootstrapped());
    state.bootstrap(state.since(), snapshot());
    assert!(state.is_bootstrapped());
    assert!(state.storage_error().is_none());
}

#[test]
fn a_newer_pulse_and_clear_survive_while_an_untouched_bot_uses_the_snapshot() {
    let mut state = State::new();
    let since = state.since();
    let pulse = |bot: &str, at: i64| Push::from_value(json!({
        "type": "bot.pulse", "conversationId": bot, "pulse": {"doing": "writing", "at": at}
    }));
    state.apply_push(&pulse("updated", 2));
    state.apply_push(&Push::from_value(json!({"type": "bot.pulse", "conversationId": "clear", "pulse": null})));
    let mut boot = snapshot();
    for id in ["updated", "clear", "untouched"] {
        boot.pulses.insert(id.into(), serde_json::from_value(json!({"doing":"idle","at":1})).unwrap());
    }
    state.bootstrap(since, boot);
    assert_eq!(state.pulses["updated"].at, 2.);
    assert!(!state.pulses.contains_key("clear"));
    assert_eq!(state.pulses["untouched"].at, 1.);
}

#[test]
fn a_pr_badge_clear_survives_a_delayed_snapshot() {
    use std::collections::BTreeMap;
    let mut state = State::new();
    let since = state.since();
    state.apply_push(&Push::PullRequests(BTreeMap::from([("cleared".into(), vec![])])));
    let mut badges = BTreeMap::new();
    let snapshot = BTreeMap::from([("cleared".into(), 1), ("unchanged".into(), 2)]);
    state.merge_pull_requests(since, &mut badges, snapshot);
    assert_eq!(badges, BTreeMap::from([("unchanged".into(), 2)]));
}

#[test]
fn a_pushed_appearance_survives_an_older_read() {
    let mut state = State::new();
    let since = state.since();
    state.apply_push(&Push::from_value(json!({"type":"appearance","appearance":{"theme":"light"}})));
    assert!(!state.accepts_appearance(since));
    assert!(state.accepts_appearance(state.since()));
}
