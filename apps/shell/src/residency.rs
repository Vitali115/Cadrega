//! Which chats keep a live surface (docs/shell.md, "Chats and their surfaces"): a chat
//! surface already laid out and painted is what makes the switch cost the window server
//! only, and each one is a Chromium page, so which are kept is a policy. Chats are named with
//! their Computer (front.rs): which of them may have a page at all is the caller's (`Shell::keep`
//! opens one only for a chat of this Mac).
use crate::front::{ChatKey, Front};

/// At most this many chat surfaces are kept.
pub const KEPT: usize = 10;
/// The chats shown most recently are kept, active or not.
pub const RECENT: usize = 6;

#[derive(Default)]
pub struct Residency {
    /// Chats in the order they were last in front, the most recent first.
    shown: Vec<Front>,
}

impl Residency {
    /// A chat came in front.
    pub fn shown(&mut self, id: &Front) {
        self.shown.retain(|s| s != id);
        self.shown.insert(0, id.clone());
        self.shown.truncate(64);
    }

    /// Only the chats that still are: a new chat's space closed, a chat deleted.
    pub fn retain(&mut self, still: impl Fn(&Front) -> bool) {
        self.shown.retain(|id| still(id));
    }

    /// The chats whose surfaces should be open now: the one in front, those about to come
    /// in (read ahead), the active ones, the most recent; at most `KEPT`, in that order of
    /// claim, so what is cut is the least recent chat that nobody is waiting on.
    pub fn wanted(&self, front: &Front, ahead: &[Front], active: &[ChatKey]) -> Vec<Front> {
        let mut wanted: Vec<Front> = Vec::with_capacity(KEPT);
        let mut add = |id: &Front| {
            if wanted.len() < KEPT && !wanted.iter().any(|w| w == id) {
                wanted.push(id.clone());
            }
        };
        add(front);
        for id in ahead {
            add(id);
        }
        for id in active {
            add(&Front::Chat(id.clone()));
        }
        for id in self.shown.iter().take(RECENT) {
            add(id);
        }
        wanted
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn ids(names: &[&str]) -> Vec<Front> {
        names.iter().map(|s| Front::here(s).unwrap()).collect()
    }
    fn keys(names: &[&str]) -> Vec<ChatKey> {
        names.iter().map(|s| ChatKey::here(s).unwrap()).collect()
    }
    fn at(name: &str) -> Front {
        Front::here(name).unwrap()
    }
    #[test]
    fn the_front_ahead_active_and_recent_are_kept_in_that_order() {
        let mut r = Residency::default();
        for id in ["a", "b", "c", "d", "e", "f", "g", "h"] {
            r.shown(&at(id));
        }
        let wanted = r.wanted(&at("x"), &ids(&["y"]), &keys(&["a", "z"]));
        assert_eq!(&wanted[..4], &ids(&["x", "y", "a", "z"])[..]);
        // Then the six most recent: h g f e d c (a already in).
        assert_eq!(&wanted[4..], &ids(&["h", "g", "f", "e", "d", "c"])[..]);
        assert_eq!(wanted.len(), KEPT);
    }
    #[test]
    fn showing_again_moves_a_chat_to_the_front_without_doubling_it() {
        let mut r = Residency::default();
        r.shown(&at("a"));
        r.shown(&at("b"));
        r.shown(&at("a"));
        assert_eq!(r.wanted(&at("a"), &[], &[]), ids(&["a", "b"]));
    }
}
