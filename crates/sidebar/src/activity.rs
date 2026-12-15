//! Activity's times: why and since when a chat waits for the person, the moment each group
//! orders its chats by, and the words a row says its time with, with the moment those words
//! become others (`activityTime` and its neighbours in sidebarView.ts). Pure functions of the
//! chat and a clock read by the caller: the view wakes only at a row's `next`.
use crate::format::{age, seconds_since};
use crate::status::SidebarStatus;
use cadrega_core_client::{Approval, Conversation, RunState};
use std::collections::HashMap;

const MINUTE: u64 = 60;

/// What a chat's own open approvals tell its row (`Asked` in the contracts' catalog.ts): since
/// when the oldest waits for the person (its `created_at`; None from a core before it), and
/// whether it asks leave (a permission) rather than an answer (a question). Another Computer's
/// chat brings its own in its catalog row (`asked`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Asked {
    pub since: Option<f64>,
    pub permission: bool,
}

/// Each chat's open approvals, said by the oldest: the first listed, as a core lists them in the
/// order it opened them (`askedChats`).
pub fn asked(approvals: &[Approval]) -> HashMap<&str, Asked> {
    let mut out = HashMap::new();
    for a in approvals {
        out.entry(a.conversation_id.as_str()).or_insert_with(|| Asked {
            since: a.created_at.filter(|t| t.is_finite()),
            permission: a.questions.as_ref().and_then(|q| q.as_array()).is_none_or(Vec::is_empty),
        });
    }
    out
}

/// What a chat in Richiede input waits for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WaitingFor {
    /// An answer of the person: a question, or a wait whose kind this Mac does not know.
    You,
    /// Leave: a permission.
    Approval,
    /// The chats of its tree that ask (`orchestraAsks`), how many.
    Answers(usize),
}

/// Why a chat waits for the person, and since when (`SidebarWaiting`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Waiting {
    pub what: WaitingFor,
    pub since: f64,
}

/// Its own oldest open approval; its approval state with none known; else what its tree's chats
/// ask, since the oldest of them. Without a date, its `updated_at` (`sidebarWaiting`).
pub fn waiting(c: &Conversation, asked: Option<&Asked>) -> Waiting {
    if let Some(a) = asked {
        return Waiting { what: if a.permission { WaitingFor::Approval } else { WaitingFor::You }, since: a.since.unwrap_or(c.updated_at) };
    }
    if c.state != RunState::Approval && !c.orchestra_asks.is_empty() {
        let since = c.orchestra_asks.iter().map(|a| a.at).fold(f64::INFINITY, f64::min);
        return Waiting { what: WaitingFor::Answers(c.orchestra_asks.len()), since };
    }
    Waiting { what: WaitingFor::You, since: c.updated_at }
}

/// The moment a chat's place in its Activity group counts from, and its time is said from: when
/// it was first asked, began working (its last turn's start: a chat whose started chats still work
/// counts from its own last turn), ended, or was last updated (`activityAt`).
pub fn activity_at(c: &Conversation, status: SidebarStatus, asked: Option<&Asked>) -> f64 {
    match status {
        SidebarStatus::Attention => waiting(c, asked).since,
        SidebarStatus::Running => c.turn_started_at.unwrap_or(c.updated_at),
        SidebarStatus::Done => c.turn_ended_at.unwrap_or(c.updated_at),
        SidebarStatus::Inactive => c.updated_at,
    }
}

/// A row's time in Activity, said for its group.
#[derive(Debug, Clone, PartialEq)]
pub struct ActivityTime {
    pub text: String,
    /// The same time without its framing words, Activity's last step of giving way
    /// (`GiveWay::TimeWords`): «approval · 3m», «you · 3m», «2 answers · 12m». The same as `text`
    /// where there is no shorter form (every group but Richiede input).
    pub short: String,
    /// Richiede input's: drawn in amber.
    pub amber: bool,
    /// The moment (milliseconds since the epoch) the words become others: the only one the view
    /// must wake at for this row. Every second while it works or waits under a minute, then at the
    /// next minute, hour, day…
    pub next: f64,
}

/// A turn's running time, to the second: "49s", "4m 12s", "1h 02m 05s" (`runningTime`).
pub fn running_time(s: u64) -> String {
    match s {
        0..60 => format!("{s}s"),
        60..3600 => format!("{}m {:02}s", s / 60, s % 60),
        _ => format!("{}h {:02}m {:02}s", s / 3600, (s % 3600) / 60, s % 60),
    }
}

/// In corso how long it has worked ("4m 12s"); Richiede input what it waits for and since when,
/// in amber ("waiting for approval · 3m", "2 answers needed · 12m", "waiting for you · 40s");
/// Completate how it ended and when ("failed 1h ago", "stopped 2h ago", "ended just now");
/// Inattivo its age ("18h ago", "just now": its mark says how it ended). `activityTime`.
pub fn activity_time(c: &Conversation, status: SidebarStatus, asked: Option<&Asked>, now: f64) -> ActivityTime {
    let at = activity_at(c, status, asked);
    let s = seconds_since(at, now);
    let when = |next: u64| at + next as f64 * 1000.;
    let ago = |word: &str| {
        let lead = if word.is_empty() { String::new() } else { format!("{word} ") };
        let (text, next) = if s < MINUTE { (cadrega_i18n::tf("shell.dates.justNow", &[("lead", &lead)]), MINUTE) } else {
            let (age, next) = age(s);
            (cadrega_i18n::tf("shell.dates.ago", &[("lead", &lead), ("age", &age)]), next)
        };
        ActivityTime { short: text.clone(), text, amber: false, next: when(next) }
    };
    match status {
        SidebarStatus::Running => {
            let text = running_time(s);
            ActivityTime { short: text.clone(), text, amber: false, next: when(s + 1) }
        }
        SidebarStatus::Attention => {
            let (what, short) = match waiting(c, asked).what {
                WaitingFor::Approval => (cadrega_i18n::t("shell.dates.waitingForApproval").to_string(), cadrega_i18n::t("shell.dates.approval").to_string()),
                WaitingFor::Answers(1) => (cadrega_i18n::t("shell.dates.1AnswerNeeded").to_string(), cadrega_i18n::t("shell.dates.1Answer").to_string()),
                WaitingFor::Answers(n) => (cadrega_i18n::tf("shell.dates.answersNeeded", &[("n", &(n).to_string())]), cadrega_i18n::tf("shell.dates.answers", &[("n", &(n).to_string())])),
                WaitingFor::You => (cadrega_i18n::t("shell.dates.waitingForYou").to_string(), cadrega_i18n::t("shell.dates.you").to_string()),
            };
            let (age, next) = age(s);
            ActivityTime { text: format!("{what} · {age}"), short: format!("{short} · {age}"), amber: true, next: when(next) }
        }
        SidebarStatus::Done => ago(match c.state {
            RunState::Failed => cadrega_i18n::t("shell.dates.failed"),
            RunState::Interrupted => cadrega_i18n::t("shell.dates.stopped"),
            _ => cadrega_i18n::t("shell.dates.ended"),
        }),
        SidebarStatus::Inactive => ago(""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn chat(patch: serde_json::Value) -> Conversation {
        let mut value = json!({ "id": "c", "title": "c", "cwd": "/w/app", "provider": "codex", "state": "running", "runId": "r", "updatedAt": 1_000.0 });
        value.as_object_mut().unwrap().extend(patch.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    }
    const T0: f64 = 1_800_000_000_000.;

    #[test]
    fn in_corso_counts_every_second_from_the_turns_start() {
        let c = chat(json!({ "turnStartedAt": T0 }));
        let at = |s: f64| activity_time(&c, SidebarStatus::Running, None, T0 + s * 1000.);
        assert_eq!(at(49.4), ActivityTime { text: "49s".into(), short: "49s".into(), amber: false, next: T0 + 50_000. });
        assert_eq!(at(252.).text, "4m 12s");
        assert_eq!(at(3725.).text, "1h 02m 05s");
        assert_eq!(at(3725.).next, T0 + 3_726_000.);
        // A start a little ahead of this clock reads as 0s, and changes a second after it.
        assert_eq!(at(-3.), ActivityTime { text: "0s".into(), short: "0s".into(), amber: false, next: T0 + 1000. });
        // A core before turnStartedAt: from the chat's last update.
        let old = chat(json!({ "updatedAt": T0 }));
        assert_eq!(activity_time(&old, SidebarStatus::Running, None, T0 + 61_000.).text, "1m 01s");
    }

    #[test]
    fn richiede_input_says_what_it_waits_for_and_since_when() {
        let c = chat(json!({ "state": "approval", "updatedAt": T0 - 3_600_000. }));
        let permission = Asked { since: Some(T0), permission: true };
        let t = activity_time(&c, SidebarStatus::Attention, Some(&permission), T0 + 12_000.);
        assert_eq!(t, ActivityTime { text: "waiting for approval · 12s".into(), short: "approval · 12s".into(), amber: true, next: T0 + 13_000. });
        let t = activity_time(&c, SidebarStatus::Attention, Some(&permission), T0 + 185_000.);
        assert_eq!((t.text.as_str(), t.next), ("waiting for approval · 3m", T0 + 240_000.));
        let question = Asked { since: Some(T0), permission: false };
        assert_eq!(activity_time(&c, SidebarStatus::Attention, Some(&question), T0 + 185_000.).text, "waiting for you · 3m");
        // Without its framing words, Activity's last step of giving way: the same time, the same next.
        let words = |asked: &Asked| activity_time(&c, SidebarStatus::Attention, Some(asked), T0 + 185_000.);
        assert_eq!((words(&question).short.as_str(), words(&question).next), ("you · 3m", T0 + 240_000.));
        assert_eq!(words(&permission).short, "approval · 3m");
        // No date on the approval (an older core): from the chat's last update.
        let undated = Asked { since: None, permission: true };
        assert_eq!(activity_time(&c, SidebarStatus::Attention, Some(&undated), T0).text, "waiting for approval · 1h");
        // Its approval state with no approval known here: the person, since its last update.
        assert_eq!(waiting(&c, None), Waiting { what: WaitingFor::You, since: T0 - 3_600_000. });
        // Its tree's chats ask: how many, since the oldest.
        let tree = chat(json!({ "state": "completed", "runId": null, "orchestraAsks": [{ "chat": "k", "at": T0 + 5_000., "kind": "question" }, { "chat": "j", "at": T0, "kind": "permission" }] }));
        assert_eq!(waiting(&tree, None), Waiting { what: WaitingFor::Answers(2), since: T0 });
        assert_eq!(activity_time(&tree, SidebarStatus::Attention, None, T0 + 720_000.).text, "2 answers needed · 12m");
        assert_eq!(activity_time(&tree, SidebarStatus::Attention, None, T0 + 720_000.).short, "2 answers · 12m");
        let one = chat(json!({ "orchestraAsks": [{ "chat": "k", "at": T0, "kind": "question" }] }));
        assert_eq!(activity_time(&one, SidebarStatus::Attention, None, T0).text, "1 answer needed · 0s");
        assert_eq!(activity_time(&one, SidebarStatus::Attention, None, T0).short, "1 answer · 0s");
        // Its own wait comes before its tree's.
        assert_eq!(waiting(&tree, Some(&question)).what, WaitingFor::You);
    }

    #[test]
    fn completate_says_how_it_ended_and_inattivo_only_when() {
        let ended = chat(json!({ "state": "completed", "runId": null, "turnEndedAt": T0, "updatedAt": T0 - 9_000_000. }));
        let at = |c: &Conversation, status, s: f64| activity_time(c, status, None, T0 + s * 1000.);
        assert_eq!(at(&ended, SidebarStatus::Done, 59.), ActivityTime { text: "ended just now".into(), short: "ended just now".into(), amber: false, next: T0 + 60_000. });
        assert_eq!(at(&ended, SidebarStatus::Done, 18. * 60.), ActivityTime { text: "ended 18m ago".into(), short: "ended 18m ago".into(), amber: false, next: T0 + 19. * 60_000. });
        let failed = chat(json!({ "state": "failed", "runId": null, "turnEndedAt": T0 }));
        assert_eq!(at(&failed, SidebarStatus::Done, 3600.).text, "failed 1h ago");
        let stopped = chat(json!({ "state": "interrupted", "runId": null, "turnEndedAt": T0 }));
        assert_eq!(at(&stopped, SidebarStatus::Done, 7300.).text, "stopped 2h ago");
        // Without turnEndedAt (a chat of before it): from its last update.
        let old = chat(json!({ "state": "completed", "runId": null, "updatedAt": T0 }));
        assert_eq!(at(&old, SidebarStatus::Done, 120.).text, "ended 2m ago");
        // Inattivo: the age alone, from the last update, whatever the ending.
        let idle = chat(json!({ "state": "failed", "runId": null, "turnEndedAt": T0, "updatedAt": T0 - 18. * 3_600_000. }));
        assert_eq!(at(&idle, SidebarStatus::Inactive, 0.), ActivityTime { text: "18h ago".into(), short: "18h ago".into(), amber: false, next: T0 + 3_600_000. });
        assert_eq!(at(&idle, SidebarStatus::Inactive, 7. * 86_400. - 18. * 3600.).text, "1w ago");
        assert_eq!(activity_time(&old, SidebarStatus::Inactive, None, T0 + 10_000.), ActivityTime { text: "just now".into(), short: "just now".into(), amber: false, next: T0 + 60_000. });
    }

    #[test]
    fn approvals_are_said_by_the_oldest() {
        let approval = |id: &str, chat: &str, extra: serde_json::Value| -> Approval {
            let mut v = json!({ "id": id, "conversationId": chat, "runId": "r", "title": "T" });
            v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            serde_json::from_value(v).unwrap()
        };
        let list = [
            approval("1", "c", json!({ "createdAt": 300, "questions": [{ "id": "q", "question": "?", "options": [] }] })),
            approval("2", "c", json!({ "createdAt": 100 })),
            approval("3", "d", json!({ "createdAt": 200, "questions": [] })),
            approval("4", "e", json!({})),
        ];
        let asked = asked(&list);
        assert_eq!(asked["c"], Asked { since: Some(300.), permission: false });
        assert_eq!(asked["d"], Asked { since: Some(200.), permission: true });
        assert_eq!(asked["e"], Asked { since: None, permission: true });
        assert!(!asked.contains_key("x"));
    }
}
