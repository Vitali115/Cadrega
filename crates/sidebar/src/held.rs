//! The chats held among Completate (`SidebarHeld` in sidebarView.ts): a chat that ended unseen,
//! opened, stays there while it is open; left, it goes down to Inattivo only once the opening of
//! chats has rested `HELD_REST`, all those left together, once; coming back to it before that
//! keeps it (the guideline's activity.ts, «read chats leave for Inattivo»). Pure: the caller
//! says the instant and arms the one wake it answers. The same rule keeps a chat taken from «Per
//! dopo» in the third view while it is in front (`Holding`, later.rs `LaterHeld`).
use crate::status::unseen_ending;
use cadrega_core_client::Conversation;
use std::collections::{BTreeSet, HashSet};

/// How long the opening of chats must rest before the chats left go down (activity.css, T.rest).
pub const HELD_REST: f64 = 350.;

/// «Is this chat held among Completate?»: what the status, the view, the deck and the moveset ask.
pub trait Holds {
    fn holds(&self, id: &str) -> bool;

    /// What it holds, in one number that moves whenever an answer of `holds` may have: what a
    /// list made from it is kept by (the sidebar's lists are made again only when it moves).
    /// None: not known, and a list made from it is never kept.
    fn fingerprint(&self) -> Option<u64> {
        None
    }
}

/// The ids held, as one number (`Holds::fingerprint`), in the order given.
fn fingerprint_of<'a>(ids: impl Iterator<Item = &'a str>) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for id in ids {
        id.hash(&mut h);
    }
    h.finish()
}

/// Holds no chat: a paired Computer's chats here (their state is their core's), a list that
/// holds none by design.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NothingHeld;

impl Holds for NothingHeld {
    fn holds(&self, _: &str) -> bool {
        false
    }

    fn fingerprint(&self) -> Option<u64> {
        Some(fingerprint_of(std::iter::empty()))
    }
}

/// A set of ids read back (fixtures, tests: `heldIds`).
impl Holds for Vec<String> {
    fn holds(&self, id: &str) -> bool {
        self.iter().any(|h| h == id)
    }
}

/// The chats held, and the chat in front with them (`heldWithFront`): the active chats' walk and
/// the bar count the chat in front among Completate, as the moveset always has.
#[derive(Clone, Copy)]
pub struct HeldWithFront<'a>(pub &'a dyn Holds, pub &'a str);

impl Holds for HeldWithFront<'_> {
    fn holds(&self, id: &str) -> bool {
        self.0.holds(id) || (!self.1.is_empty() && self.1 == id)
    }

    fn fingerprint(&self) -> Option<u64> {
        use std::hash::{Hash, Hasher};
        let held = self.0.fingerprint()?;
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (held, self.1).hash(&mut h);
        Some(h.finish())
    }
}

/// The one rule that keeps a chat where it is while the person is on it (`Holding` in
/// sidebarView.ts): the open chat is held when it qualifies, or when it has just come in front
/// and qualified at the step before (its core changed it as it arrived); once in, it stays while
/// open. Left, it goes only once the opening of chats has rested `HELD_REST`, all those left
/// together, once; coming back to it before that keeps it.
#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct Holding {
    /// The open chat as last said ("" for none).
    front: String,
    held: BTreeSet<String>,
    /// When the open chat last changed (ms).
    since: f64,
    /// The chats that qualified at the last step.
    before: HashSet<String>,
}

impl Holding {
    /// One step, at `now` (ms): the chats that qualify now, the chats still listed (a chat no
    /// longer listed leaves at once), the open chat ("" for none). Answers `wake`. The same step
    /// twice is the same.
    ///
    /// `listed` need hold only the open chat and the chats held, if they are listed: nothing else
    /// of it is read (`wanted`), so a caller need not gather every chat at every step.
    pub(crate) fn step(&mut self, qualifying: HashSet<String>, listed: &HashSet<&str>, selected: &str, now: f64) -> Option<f64> {
        let arrived = selected != self.front;
        if arrived {
            self.front = selected.to_string();
            self.since = now;
        }
        if !selected.is_empty() && listed.contains(selected) && (qualifying.contains(selected) || (arrived && self.before.contains(selected))) {
            self.held.insert(selected.to_string());
        }
        if now - self.since >= HELD_REST {
            let front = &self.front;
            self.held.retain(|id| id == front);
        }
        self.held.retain(|id| listed.contains(id.as_str()));
        self.before = qualifying;
        self.wake()
    }

    /// When the chats left go: `since + HELD_REST` while a chat other than the open one is held;
    /// None otherwise. The one wake a caller arms.
    pub(crate) fn wake(&self) -> Option<f64> {
        self.held.iter().any(|id| *id != self.front).then_some(self.since + HELD_REST)
    }

    pub(crate) fn holds(&self, id: &str) -> bool {
        self.held.contains(id)
    }

    /// The chats a step reads of what is listed: the open chat, and those held.
    pub(crate) fn wanted(&self, selected: &str, id: &str) -> bool {
        (!selected.is_empty() && id == selected) || self.held.contains(id)
    }

    /// The chats held, in id order.
    pub(crate) fn ids(&self) -> impl Iterator<Item = &str> {
        self.held.iter().map(String::as_str)
    }
}

/// The machine's state.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Held(Holding);

impl Holds for Held {
    fn holds(&self, id: &str) -> bool {
        self.0.holds(id)
    }

    fn fingerprint(&self) -> Option<u64> {
        Some(fingerprint_of(self.0.ids()))
    }
}

impl Held {
    /// One step, at `now` (ms), with the chats as they are and the open chat (`selected`, "" for
    /// none): the open chat joins the set if it ended unseen now, or if it has just come in front
    /// and had ended unseen at the step before (read by its core as it arrived); once in, it stays
    /// while open (`Holding`). Answers `wake`.
    pub fn step(&mut self, conversations: &[Conversation], selected: &str, now: f64) -> Option<f64> {
        // One walk, and of what is listed only the chats the step reads (`Holding::wanted`): it
        // runs at every frame the sidebar draws, over every chat.
        let mut unseen = HashSet::new();
        let mut listed: HashSet<&str> = HashSet::new();
        for c in conversations {
            if unseen_ending(c) {
                unseen.insert(c.id.clone());
            }
            if self.0.wanted(selected, &c.id) {
                listed.insert(c.id.as_str());
            }
        }
        self.0.step(unseen, &listed, selected, now)
    }

    /// When the chats left go down (`Holding::wake`): the one wake a caller arms.
    pub fn wake(&self) -> Option<f64> {
        self.0.wake()
    }

    /// The chats held, in id order.
    pub fn ids(&self) -> impl Iterator<Item = &str> {
        self.0.ids()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// A chat that ended `outcome` times, the person shown `seen` of them.
    fn chat(id: &str, outcome: u64, seen: u64) -> Conversation {
        serde_json::from_value(json!({ "id": id, "title": id, "cwd": "/w", "provider": "codex", "state": "completed", "updatedAt": 1, "outcome": outcome, "seen": seen })).unwrap()
    }
    fn ids(h: &Held) -> Vec<&str> {
        h.ids().collect()
    }

    #[test]
    fn coming_back_before_the_rest_keeps_it_and_open_it_stays() {
        let mut h = Held::default();
        // A ended unseen; opened; its core reads it.
        assert_eq!(h.step(&[chat("a", 1, 0), chat("b", 0, 0)], "a", 0.), None);
        assert_eq!(h.step(&[chat("a", 1, 1), chat("b", 0, 0)], "a", 50.), None);
        assert_eq!(ids(&h), ["a"]);
        // B opened: A, left, waits for the rest.
        assert_eq!(h.step(&[chat("a", 1, 1), chat("b", 0, 0)], "b", 100.), Some(450.));
        // Back on A at +200: it stays, and stays past the rest, since it is open.
        assert_eq!(h.step(&[chat("a", 1, 1), chat("b", 0, 0)], "a", 300.), None);
        assert_eq!(h.step(&[chat("a", 1, 1), chat("b", 0, 0)], "a", 5_000.), None);
        assert!(h.holds("a"));
    }

    #[test]
    fn the_chats_left_go_down_together_once_the_opening_rests_and_each_opening_starts_it_again() {
        let mut h = Held::default();
        let list = |b, c| [chat("a", 0, 0), chat("b", 1, b), chat("c", 1, c)];
        h.step(&list(0, 0), "b", 0.);
        h.step(&list(1, 0), "b", 10.);
        assert_eq!(h.step(&list(1, 0), "c", 100.), Some(450.));
        h.step(&list(1, 1), "c", 120.);
        assert_eq!(h.step(&list(1, 1), "a", 300.), Some(650.));
        assert_eq!(ids(&h), ["b", "c"]);
        // Not before the rest, measured from the last opening.
        assert_eq!(h.step(&list(1, 1), "a", 649.), Some(650.));
        assert_eq!(ids(&h), ["b", "c"]);
        assert_eq!(h.step(&list(1, 1), "a", 650.), None);
        assert!(ids(&h).is_empty());
        // Once: nothing more leaves, nothing more to wake for.
        assert_eq!(h.step(&list(1, 1), "a", 2_000.), None);
    }

    #[test]
    fn read_as_it_arrives_it_is_held_and_nothing_in_front_holds_nothing() {
        let mut h = Held::default();
        h.step(&[chat("a", 1, 0)], "", 0.);
        // Its core read it in the same step it came in front: unseen at the step before.
        h.step(&[chat("a", 1, 1)], "a", 10.);
        assert!(h.holds("a"));
        // No chat in front: the rest takes it.
        assert_eq!(h.step(&[chat("a", 1, 1)], "", 20.), Some(370.));
        assert_eq!(h.step(&[chat("a", 1, 1)], "", 370.), None);
        assert!(!h.holds("a") && !h.holds(""));
    }

    #[test]
    fn the_same_step_twice_is_the_same_and_a_chat_gone_leaves() {
        let mut h = Held::default();
        let list = [chat("a", 1, 0), chat("b", 0, 0)];
        h.step(&list, "a", 0.);
        let w = h.step(&list, "b", 100.);
        let once = h.clone();
        assert_eq!(h.step(&list, "b", 100.), w);
        assert_eq!(h, once);
        // A no longer listed (archived elsewhere, deleted): it leaves at once.
        assert_eq!(h.step(&[chat("b", 0, 0)], "b", 110.), None);
        assert!(ids(&h).is_empty());
    }

    #[test]
    fn nothing_holds_nothing_and_the_front_is_held_with_the_set() {
        assert!(!NothingHeld.holds("a") && !NothingHeld.holds(""));
        let mut h = Held::default();
        h.step(&[chat("a", 1, 0), chat("b", 0, 0)], "a", 0.);
        h.step(&[chat("a", 1, 0), chat("b", 0, 0)], "b", 10.);
        let with = HeldWithFront(&h, "b");
        assert!(with.holds("a") && with.holds("b") && !with.holds("c"));
        // No chat in front adds nothing.
        assert!(!HeldWithFront(&NothingHeld, "").holds(""));
        assert!(HeldWithFront(&NothingHeld, "x").holds("x"));
    }
}
