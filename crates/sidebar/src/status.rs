//! Where a chat stands, as the sidebar's Activity groups it and its rows lead with it.
use crate::held::Holds;
use cadrega_core_client::{Approval, Conversation, RunState};
use std::collections::HashSet;

/// Activity's groups, in their order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum SidebarStatus {
    /// Waiting for the person: an approval or a question.
    Attention,
    Running,
    /// Its last turn ended and nobody has looked yet.
    Done,
    Inactive,
}

impl SidebarStatus {
    pub const ALL: [SidebarStatus; 4] = [SidebarStatus::Attention, SidebarStatus::Running, SidebarStatus::Done, SidebarStatus::Inactive];

    /// As the TypeScript names it, in a group's id (`status:running`) and the view's filter.
    pub fn id(self) -> &'static str {
        match self {
            SidebarStatus::Attention => "attention",
            SidebarStatus::Running => "running",
            SidebarStatus::Done => "done",
            SidebarStatus::Inactive => "inactive",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            SidebarStatus::Attention => cadrega_i18n::t("shell.sidebar.needsInput"),
            SidebarStatus::Running => cadrega_i18n::t("shell.sidebar.running"),
            SidebarStatus::Done => cadrega_i18n::t("shell.sidebar.completed"),
            SidebarStatus::Inactive => cadrega_i18n::t("shell.sidebar.inactive"),
        }
    }
}

/// The chats a question or a permission waits on.
pub fn attention(approvals: &[Approval]) -> HashSet<&str> {
    approvals.iter().map(|a| a.conversation_id.as_str()).collect()
}

/// A turn ended after the person last read the chat.
pub fn unseen_ending(c: &Conversation) -> bool {
    // A Bot's preview alone belongs to its tile, outside the Activity walk.
    c.unseen() && (c.bot.is_none() || c.turn_ended_at.is_some())
}

/// A turn of the chat's own is running: its id, when the chat says one. The chats its agent
/// started (docs/orchestra.md) are not its run: they have the Orchestra mark at its row's end.
pub fn run_id(c: &Conversation) -> Option<&str> {
    c.run_id.as_deref().filter(|id| !id.is_empty())
}

/// The dots on a folded group represent an active member if one exists. If every
/// running member rests, its first run still appears on the closed group.
pub fn group_run<'a>(members: impl Iterator<Item = &'a Conversation>) -> Option<(&'a str, bool)> {
    let mut quiet = None;
    for c in members {
        if let Some(run) = run_id(c) {
            if !c.run_activity().rests() { return Some((run, false)); }
            quiet.get_or_insert((run, true));
        }
    }
    quiet
}

/// Where a chat stands for Activity, the filter and the moveset: its own state, or Richiede
/// input while a chat its agent started (at any depth) asks the person something
/// (`orchestraAsks`, kept on the tree's first chat). The person answers in the asking chat,
/// but they look for it here: so the first chat groups with the chats that wait for them, and
/// the moveset walks to it. What its row leads with stays its own (`own_status`): the
/// Orchestra mark at the row's end says that its chats ask.
pub fn sidebar_status(c: &Conversation, attention: &HashSet<&str>, held: &(impl Holds + ?Sized)) -> SidebarStatus {
    let own = own_status(c, attention, held);
    if own != SidebarStatus::Attention && !c.orchestra_asks.is_empty() { SidebarStatus::Attention } else { own }
}

/// The chat's own state, without what its started chats ask. `held` is the open chat that
/// ended unseen: it stays among Completate until the person moves to another one, even once
/// read. A chat whose own turn has ended while chats its agent started still work is In corso,
/// once it has nothing of its own to say: its row leads with nothing for it (`row_status`),
/// the Orchestra mark tells.
pub fn own_status(c: &Conversation, attention: &HashSet<&str>, held: &(impl Holds + ?Sized)) -> SidebarStatus {
    if c.state == RunState::Approval || attention.contains(c.id.as_str()) {
        return SidebarStatus::Attention;
    }
    if run_id(c).is_some() || matches!(c.state, RunState::Running | RunState::Cancelling) {
        return SidebarStatus::Running;
    }
    if held.holds(&c.id) || unseen_ending(c) {
        return SidebarStatus::Done;
    }
    if c.chats_at_work { SidebarStatus::Running } else { SidebarStatus::Inactive }
}

/// The colour a row's state is drawn in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tone {
    Amber,
    Sky,
    Red,
    Muted,
}

/// How a run ended, on the run indicator's square standing still.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Still {
    /// Its X, in red.
    Failed,
    /// The whole square, dim, as the stop button.
    Stopped,
    /// Its middle row, while the chat is among Completate.
    Done,
}

impl Still {
    /// The dots lit, of the nine in the square (row by row from the top left).
    pub fn dots(self) -> &'static [u8] {
        match self {
            Still::Failed => &[0, 2, 4, 6, 8],
            Still::Stopped => &[0, 1, 2, 3, 4, 5, 6, 7, 8],
            Still::Done => &[3, 4, 5],
        }
    }
}

/// What a row leads with (`statusOf` and `threadRow` in Sidebar.tsx): a run's moving
/// dots, a square standing still, or a dot.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RowStatus {
    /// Its tooltip.
    pub label: &'static str,
    pub tone: Tone,
    /// Running: the indicator's pattern is the run's.
    pub run_id: Option<String>,
    pub resting: bool,
    pub still: Option<Still>,
}

/// The state a row shows, from the chat and its Activity status.
pub fn row_status(c: &Conversation, status: SidebarStatus) -> Option<RowStatus> {
    let plain = |label, tone| Some(RowStatus { label, tone, run_id: None, resting: false, still: None });
    if status == SidebarStatus::Attention {
        return plain(cadrega_i18n::t("shell.sidebar.needsInput"), Tone::Amber);
    }
    if c.state == RunState::Approval {
        return plain(cadrega_i18n::t("shell.sidebar.pendingApproval"), Tone::Amber);
    }
    if let Some(run) = run_id(c) {
        return Some(RowStatus { label: cadrega_i18n::t("shell.timeline.working"), tone: Tone::Sky, run_id: Some(run.to_string()), resting: c.run_activity().rests(), still: None });
    }
    let still = |label, tone, still| Some(RowStatus { label, tone, run_id: None, resting: false, still: Some(still) });
    match c.state {
        RunState::Failed => still(cadrega_i18n::t("shell.sidebar.failed"), Tone::Red, Still::Failed),
        RunState::Interrupted => still(cadrega_i18n::t("shell.sidebar.interrupted"), Tone::Muted, Still::Stopped),
        _ if status == SidebarStatus::Done => still(cadrega_i18n::t("shell.sidebar.completedStatus"), Tone::Muted, Still::Done),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_chat_whose_started_chats_work_is_in_corso_and_its_row_says_only_its_own() {
        let mut c: Conversation = serde_json::from_value(json!({ "id": "p", "title": "P", "cwd": "/w", "provider": "claude", "state": "completed", "outcome": 1, "seen": 1, "turnEndedAt": 5, "readAt": 9, "updatedAt": 1 })).unwrap();
        let none = HashSet::new();
        assert_eq!(sidebar_status(&c, &none, &crate::NothingHeld), SidebarStatus::Inactive);
        c.chats_at_work = true;
        assert_eq!(sidebar_status(&c, &none, &crate::NothingHeld), SidebarStatus::Running);
        // Its own turn is over: no run's dots on its row; the Orchestra mark at its end works.
        assert_eq!(row_status(&c, SidebarStatus::Running), None);
        // Its own ending unread still reads as Completate, with its mark.
        c.seen = 0;
        assert_eq!(sidebar_status(&c, &none, &crate::NothingHeld), SidebarStatus::Done);
        assert_eq!(row_status(&c, SidebarStatus::Done).and_then(|s| s.still), Some(Still::Done));
    }

    #[test]
    fn in_inattivo_an_ending_that_went_well_has_no_mark_a_failed_one_its_x_a_stopped_one_its_square() {
        let chat = |state: &str| -> Conversation {
            serde_json::from_value(json!({ "id": "c", "title": "C", "cwd": "/w", "provider": "codex", "state": state, "outcome": 1, "seen": 1, "turnEndedAt": 5, "updatedAt": 5 })).unwrap()
        };
        let none = HashSet::new();
        for (state, still) in [("completed", None), ("failed", Some(Still::Failed)), ("interrupted", Some(Still::Stopped))] {
            let c = chat(state);
            assert_eq!(sidebar_status(&c, &none, &crate::NothingHeld), SidebarStatus::Inactive, "{state}");
            assert_eq!(row_status(&c, SidebarStatus::Inactive).and_then(|s| s.still), still, "{state}");
        }
        // Among Completate the one that went well has its middle row.
        assert_eq!(row_status(&chat("completed"), SidebarStatus::Done).and_then(|s| s.still), Some(Still::Done));
    }

    #[test]
    fn a_chat_whose_started_chats_ask_is_richiede_input_and_its_row_leads_with_its_own() {
        let mut c: Conversation = serde_json::from_value(json!({ "id": "p", "title": "P", "cwd": "/w", "provider": "claude", "state": "completed", "outcome": 1, "seen": 1, "turnEndedAt": 5, "readAt": 9, "updatedAt": 1,
            "orchestraAsks": [{ "chat": "k", "at": 2, "kind": "question", "question": "Quale branch?" }] })).unwrap();
        let none = HashSet::new();
        // Activity, the filter and the moveset find it with the chats that wait for the person.
        assert_eq!(sidebar_status(&c, &none, &crate::NothingHeld), SidebarStatus::Attention);
        // Its lead says only what it does itself: nothing, its turn has ended and was read.
        assert_eq!(own_status(&c, &none, &crate::NothingHeld), SidebarStatus::Inactive);
        assert_eq!(row_status(&c, own_status(&c, &none, &crate::NothingHeld)), None);
        // Working itself, it leads with its own run.
        c.run_id = Some("r".into());
        c.state = RunState::Running;
        assert_eq!(sidebar_status(&c, &none, &crate::NothingHeld), SidebarStatus::Attention);
        assert_eq!(row_status(&c, own_status(&c, &none, &crate::NothingHeld)).and_then(|s| s.run_id), Some("r".into()));
        // Its own question is its own: amber.
        let mine = HashSet::from(["p"]);
        assert_eq!(row_status(&c, own_status(&c, &mine, &crate::NothingHeld)).map(|s| s.tone), Some(Tone::Amber));
    }
}
