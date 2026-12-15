//! A fork family as Projects' deck shows it (`sidebarDeck` in sidebarView.ts): which forks are
//! out, how many stay in the deck and how many edges say so, what the original's tail says, and
//! which state of a fork still in the deck the original lends.
use crate::held::Holds;
use crate::status::{SidebarStatus, own_status};
use cadrega_core_client::{Conversation, RunState};
use std::collections::HashSet;

/// The most edges a closed deck shows under its last card in sight.
pub const DECK_EDGES: usize = 3;

#[derive(Debug, Clone, PartialEq)]
pub struct Deck<'a> {
    /// The forks out of the deck, in the family's order.
    pub out: Vec<&'a Conversation>,
    /// How many are still in the deck.
    pub hidden: usize,
    /// The edges drawn: one per fork in the deck, at most `DECK_EDGES`.
    pub edges: usize,
    /// The edges hang under the last fork out, else under the original.
    pub under_fork: bool,
    /// «+N» on the original at rest, while the deck holds forks; otherwise its tail is its
    /// forks' count, under the pointer.
    pub plus: Option<usize>,
    /// The folded fork with the most urgent status, if it outranks the original.
    pub lends: Option<&'a Conversation>,
}

/// A folded family has one lead. Live work comes before endings, including an old failure.
fn urgency(chat: &Conversation, status: SidebarStatus) -> u8 {
    match status {
        SidebarStatus::Attention => 5,
        SidebarStatus::Running => 4,
        _ if chat.state == RunState::Failed => 3,
        SidebarStatus::Done => 2,
        _ if chat.state == RunState::Interrupted => 1,
        SidebarStatus::Inactive => 0,
    }
}

/// Only an explicit toggle changes the footprint of a family. A selected or interrupted
/// fork stays counted in a closed deck. Its most urgent status moves to the original.
pub fn deck<'a>(head: &'a Conversation, forks: &[&'a Conversation], open: bool, selected: &str, attention: &HashSet<&str>, held: &(impl Holds + ?Sized)) -> Deck<'a> {
    let rank = |c: &Conversation| urgency(c, own_status(c, attention, held));
    let in_deck = if open { &[][..] } else { forks };
    let mut best = rank(head);
    let mut lends = None;
    for &f in in_deck {
        let score = rank(f);
        if score > best || (score == best && lends.is_some() && f.id == selected) {
            best = score;
            lends = Some(f);
        }
    }
    Deck {
        under_fork: open && !forks.is_empty(),
        hidden: in_deck.len(),
        edges: in_deck.len().min(DECK_EDGES),
        plus: (!open && !in_deck.is_empty()).then_some(in_deck.len()),
        lends,
        out: if open { forks.to_vec() } else { Vec::new() },
    }
}

/// A Computer is said once per family, on the original: a fork says its own only when it lives on
/// another one (`forkShowsComputer`).
pub fn fork_shows_computer(fork: Option<&str>, head: Option<&str>) -> bool {
    fork.is_some() && fork != head
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn chat(id: &str, patch: serde_json::Value) -> Conversation {
        let mut value = json!({ "id": id, "title": id, "cwd": "/w/app", "provider": "codex", "state": "completed", "updatedAt": 0.0, "forkRoot": "h" });
        value.as_object_mut().unwrap().extend(patch.as_object().unwrap().clone());
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn closed_deck_counts_every_fork_and_keeps_the_most_urgent_signal() {
        let head = chat("h", json!({ "forkRoot": null }));
        let forks = [
            chat("front", json!({})),
            chat("works", json!({ "runId": "r", "state": "running" })),
            chat("asks", json!({})),
            chat("failed", json!({ "state": "failed" })),
            chat("unread", json!({ "outcome": 1, "seen": 0 })),
            chat("rest1", json!({})),
            chat("rest2", json!({})),
        ];
        let refs: Vec<&Conversation> = forks.iter().collect();
        let attention = HashSet::from(["asks"]);
        let d = deck(&head, &refs, false, "front", &attention, &crate::NothingHeld);
        assert!(d.out.is_empty());
        assert_eq!((d.hidden, d.edges, d.under_fork, d.plus), (7, 3, false, Some(7)));
        assert_eq!(d.lends.map(|c| c.id.as_str()), Some("asks"));
        let stopped = chat("stop", json!({"state":"interrupted"}));
        let folded = deck(&head, &[&stopped], false, "stop", &attention, &crate::NothingHeld);
        assert_eq!((folded.out.len(), folded.plus, folded.edges, folded.lends), (0, Some(1), 1, Some(&stopped)));
        let failed = deck(&head, &refs[3..], false, "rest1", &attention, &crate::NothingHeld);
        assert_eq!(failed.lends.map(|c| c.id.as_str()), Some("failed"));
        // Open: every fork out, no deck, no «+N».
        let d = deck(&head, &refs, true, "front", &attention, &crate::NothingHeld);
        assert_eq!((d.out.len(), d.hidden, d.edges, d.under_fork, d.plus, d.lends), (7, 0, 0, true, None, None));
        // Twelve at rest: three edges under the original, «+12».
        let rest: Vec<Conversation> = (0..12).map(|i| chat(&format!("r{i}"), json!({}))).collect();
        let refs: Vec<&Conversation> = rest.iter().collect();
        let d = deck(&head, &refs, false, "", &HashSet::new(), &crate::NothingHeld);
        assert_eq!((d.out.len(), d.hidden, d.edges, d.under_fork, d.plus, d.lends), (0, 12, 3, false, Some(12), None));
        // The original that wants the person more lends nothing.
        let asking = chat("h", json!({ "forkRoot": null, "state": "approval" }));
        let unread = [chat("u", json!({ "outcome": 1, "seen": 0 }))];
        assert_eq!(deck(&asking, &[&unread[0]], false, "", &HashSet::new(), &crate::NothingHeld).lends, None);
    }

    #[test]
    fn the_computer_is_said_once_per_family() {
        assert!(!fork_shows_computer(None, None));
        assert!(!fork_shows_computer(Some("mini"), Some("mini")));
        assert!(fork_shows_computer(Some("mini"), Some("book")));
        assert!(fork_shows_computer(Some("mini"), None));
    }
}
