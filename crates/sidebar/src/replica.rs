//! The window's copy of the arrangement the core holds for every window: the generic
//! `Replica` (crates/core-client/src/replica.rs) with the sidebar's reducer, the one the core
//! runs (ops.rs).
use crate::ops::{SidebarOp, apply, merge};
use cadrega_core_client::SidebarState;
use cadrega_core_client::replica::Reducer;

/// The sidebar's operations, reduced as the core reduces them.
pub struct SidebarReducer;

impl Reducer for SidebarReducer {
    type Doc = SidebarState;
    type Op = SidebarOp;
    fn apply(doc: &mut SidebarState, op: &SidebarOp) -> bool {
        apply(doc, op)
    }
    fn merge(earlier: &SidebarOp, later: &SidebarOp) -> Option<SidebarOp> {
        merge(earlier, later)
    }
}

pub type Replica = cadrega_core_client::replica::Replica<SidebarReducer>;

#[cfg(test)]
mod tests {
    use super::*;

    fn pin(id: &str) -> SidebarOp {
        SidebarOp::PinChat { id: id.into(), pinned: true }
    }

    fn pinned(doc: &SidebarState) -> Vec<&str> {
        doc.pinned.iter().map(String::as_str).collect()
    }

    #[test]
    fn a_change_shows_at_once_and_survives_an_older_push() {
        let mut r = Replica::new();
        r.receive(SidebarState::default(), 1, None, "me");
        assert!(r.apply(pin("a")));
        assert!(!r.apply(pin("a")));
        let batch = r.next_batch().unwrap();
        assert_eq!(batch, [pin("a")]);
        // Another window's change arrives before ours is applied: ours stays on top.
        let theirs = SidebarState { pinned: vec!["b".into()], ..Default::default() };
        r.receive(theirs.clone(), 2, Some("other"), "me");
        assert_eq!(pinned(&r.doc), ["a", "b"]);
        // The core applied ours after theirs.
        r.sent(3);
        assert_eq!(pinned(&r.doc), ["a", "b"]);
        let mut both = theirs;
        both.pinned.insert(0, "a".into());
        r.receive(both, 3, Some("me"), "me");
        assert_eq!(pinned(&r.doc), ["a", "b"]);
        assert!(!r.busy());
    }

    #[test]
    fn our_own_push_before_the_answer_is_not_applied_twice() {
        let mut r = Replica::new();
        r.receive(SidebarState::default(), 1, None, "me");
        r.apply(SidebarOp::ArchiveChat { id: "a".into(), archived: true });
        r.next_batch();
        let echoed = SidebarState { archived: vec!["a".into()], ..Default::default() };
        r.receive(echoed, 2, Some("me"), "me");
        r.sent(2);
        assert_eq!(r.doc.archived, ["a"]);
        // An older read changes nothing.
        assert!(!r.receive(SidebarState::default(), 1, None, "me"));
    }

    #[test]
    fn a_refused_batch_goes_back_to_the_core_s_copy_and_widths_leave_as_one() {
        let mut r = Replica::new();
        r.receive(SidebarState::default(), 1, None, "me");
        r.apply(SidebarOp::SetWidth { width: 300. });
        r.apply(SidebarOp::SetWidth { width: 320. });
        let batch = r.next_batch().unwrap();
        assert_eq!(batch, [SidebarOp::SetWidth { width: 320. }]);
        assert_eq!(r.doc.width, Some(320));
        r.refused();
        assert_eq!(r.doc.width, None);
    }
}
