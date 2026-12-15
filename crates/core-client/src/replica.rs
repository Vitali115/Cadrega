//! A window's copy of a document the core holds for every window: the sidebar's arrangement,
//! the workspace (`Replica` in packages/client/src/replica.ts). A change applies here at once,
//! with the reducer the core runs, and travels to the core as an operation. What the core sends
//! back (a push, a read after a reconnection) replaces the copy, and this window's operations
//! the core has not shown yet are applied again on top: a push caused by an earlier change, or
//! by another window, never takes back a later one shown here. One batch travels at a time, so
//! the core receives a window's operations in the order they were made. No I/O here: the caller
//! sends what `next_batch` gives and says how it went.

/// What a batch holds at most: the core takes 500 operations.
const BATCH_OPS: usize = 200;

/// A document's reducer, as the core runs it, for the operations a window makes.
pub trait Reducer {
    type Doc: Clone + Default;
    type Op: Clone;
    /// Applies `op` to `doc`; false when it changed nothing (it is then not sent).
    fn apply(doc: &mut Self::Doc, op: &Self::Op) -> bool;
    /// Two operations waiting to leave as one (a value set twice keeps the last).
    fn merge(_earlier: &Self::Op, _later: &Self::Op) -> Option<Self::Op> {
        None
    }
}

pub struct Replica<R: Reducer> {
    /// The document as this window shows it: the core's, with its own operations on top.
    pub doc: R::Doc,
    base: R::Doc,
    revision: Option<u64>,
    /// Batches the core answered for, until a document at least that new arrives.
    acked: Vec<(Vec<R::Op>, u64)>,
    /// The batch on its way; `echoed` once its push came before the answer.
    sending: Option<(Vec<R::Op>, bool)>,
    queued: Vec<R::Op>,
}

impl<R: Reducer> Default for Replica<R> {
    fn default() -> Self {
        Self { doc: R::Doc::default(), base: R::Doc::default(), revision: None, acked: Vec::new(), sending: None, queued: Vec::new() }
    }
}

impl<R: Reducer> Replica<R> {
    pub fn new() -> Self {
        Self::default()
    }

    /// Applies a change here, to be sent. False when it changed nothing: it is not sent.
    pub fn apply(&mut self, op: R::Op) -> bool {
        if !R::apply(&mut self.doc, &op) {
            return false;
        }
        match self.queued.last().and_then(|last| R::merge(last, &op)) {
            Some(merged) => *self.queued.last_mut().expect("merged with it") = merged,
            None => self.queued.push(op),
        }
        true
    }

    /// The document the core sent: a push (with the window whose batch caused it, if one did),
    /// or a read. False when it is older than what the copy has seen.
    pub fn receive(&mut self, doc: R::Doc, revision: u64, client_id: Option<&str>, own_id: &str) -> bool {
        if self.revision.is_some_and(|seen| revision <= seen) {
            return false;
        }
        // This window's push before the answer: the batch on its way is in it. Its earlier
        // batches are older than the copy, or answered with their revision.
        if client_id == Some(own_id)
            && !self.acked.iter().any(|(_, r)| *r == revision)
            && let Some((_, echoed)) = self.sending.as_mut()
        {
            *echoed = true;
        }
        self.base = doc;
        self.revision = Some(revision);
        self.acked.retain(|(_, r)| *r > revision);
        self.rebase();
        true
    }

    /// The next batch to send, when none is on its way.
    pub fn next_batch(&mut self) -> Option<Vec<R::Op>> {
        if self.sending.is_some() || self.queued.is_empty() {
            return None;
        }
        let ops: Vec<R::Op> = self.queued.drain(..self.queued.len().min(BATCH_OPS)).collect();
        self.sending = Some((ops.clone(), false));
        Some(ops)
    }

    /// The core applied the batch on its way, making `revision`.
    pub fn sent(&mut self, revision: u64) {
        let Some((ops, echoed)) = self.sending.take() else { return };
        if echoed {
            // Already in the copy's base.
        } else if self.revision.is_none_or(|seen| revision > seen) {
            self.acked.push((ops, revision));
        } else {
            // A document at least that new arrived first: the operations are in it.
            self.rebase();
        }
    }

    /// The core refused the batch, or cannot be reached: the copy goes back to what the core
    /// holds. The caller reads it again.
    pub fn refused(&mut self) {
        self.sending = None;
        self.rebase();
    }

    /// Something is on its way or waiting to be.
    pub fn busy(&self) -> bool {
        self.sending.is_some() || !self.queued.is_empty()
    }

    fn rebase(&mut self) {
        let mut doc = self.base.clone();
        let sending = self.sending.iter().filter(|(_, echoed)| !echoed).flat_map(|(ops, _)| ops);
        for op in self.acked.iter().flat_map(|(ops, _)| ops).chain(sending).chain(&self.queued) {
            R::apply(&mut doc, op);
        }
        self.doc = doc;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A list of words; an op adds one, or sets the last (which merges).
    struct Words;
    #[derive(Clone, Debug, PartialEq)]
    enum Op {
        Add(&'static str),
        Last(&'static str),
    }
    impl Reducer for Words {
        type Doc = Vec<&'static str>;
        type Op = Op;
        fn apply(doc: &mut Self::Doc, op: &Op) -> bool {
            match op {
                Op::Add(w) if !doc.contains(w) => doc.push(w),
                Op::Last(w) if doc.last() != Some(w) => match doc.last_mut() {
                    Some(last) => *last = w,
                    None => doc.push(w),
                },
                _ => return false,
            }
            true
        }
        fn merge(a: &Op, b: &Op) -> Option<Op> {
            matches!((a, b), (Op::Last(_), Op::Last(_))).then(|| b.clone())
        }
    }

    #[test]
    fn a_later_change_survives_the_push_of_an_earlier_one() {
        let mut r: Replica<Words> = Replica::new();
        r.receive(vec![], 1, None, "me");
        r.apply(Op::Add("a"));
        let first = r.next_batch().unwrap();
        assert_eq!(first, [Op::Add("a")]);
        // A second change while the first is on its way.
        r.apply(Op::Add("b"));
        assert_eq!(r.doc, ["a", "b"]);
        // The first one's push: "b" is not in it, and still shows.
        r.receive(vec!["a"], 2, Some("me"), "me");
        assert_eq!(r.doc, ["a", "b"]);
        r.sent(2);
        assert_eq!(r.next_batch().unwrap(), [Op::Add("b")]);
        r.receive(vec!["a", "b"], 3, Some("me"), "me");
        r.sent(3);
        assert_eq!(r.doc, ["a", "b"]);
        assert!(!r.busy());
    }

    #[test]
    fn another_window_s_push_keeps_ours_on_top_and_older_reads_change_nothing() {
        let mut r: Replica<Words> = Replica::new();
        r.receive(vec![], 1, None, "me");
        r.apply(Op::Add("a"));
        r.next_batch();
        r.receive(vec!["x"], 2, Some("other"), "me");
        assert_eq!(r.doc, ["x", "a"]);
        r.sent(3);
        assert!(!r.receive(vec![], 2, None, "me"));
        assert_eq!(r.doc, ["x", "a"]);
    }

    #[test]
    fn values_set_twice_leave_as_one_and_a_refusal_goes_back_to_the_core_s_copy() {
        let mut r: Replica<Words> = Replica::new();
        r.receive(vec!["a"], 1, None, "me");
        r.apply(Op::Last("b"));
        r.apply(Op::Last("c"));
        assert_eq!(r.next_batch().unwrap(), [Op::Last("c")]);
        r.refused();
        assert_eq!(r.doc, ["a"]);
    }
}
