//! What an event stream holds for its reader until the reader takes it (Astra's review of S1, 2):
//! a queue between the thread that reads the socket and the window's thread, bounded in pushes AND
//! bytes for a paired Computer's reader (`StreamBound::READER`).
//!
//! Past either bound, the pushes it held are dropped and ONE `Push::Reset` stands for them: whoever
//! reads the stream reads everything again (the timeline's `refresh`), so nothing is applied out of
//! a sequence with a hole in it. One extra slot holds the latest connection state. A new open
//! supersedes the previous stream and precedes every push of its own. One frame larger than the byte bound is no push either:
//! a `Reset` stands for it too (`frame_bound`).
//!
//! This Mac's own core keeps an unbounded stream (no bound: nothing is ever dropped), as before.
use crate::push::Push;
use crate::events::StreamEvent;
use futures::Stream;
use std::collections::VecDeque;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, Waker};

/// The push and byte budgets, beside one slot for the latest transport transition.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StreamBound {
    pub pushes: usize,
    pub bytes: usize,
}

impl StreamBound {
    /// A paired Computer's native reader. Its timeline applies at most 200 pushes a frame and reads
    /// everything again past that (crates/transcript `PENDING_PUSHES`): 2,000 is ten such frames the
    /// window did not take. 16 MiB is one event of a Computer's stream at the broker's bound
    /// (`BROKER_LIMITS.event`), so the largest event the broker passes still fits alone.
    pub const READER: StreamBound = StreamBound { pushes: 2_000, bytes: 16 << 20 };
}

struct State {
    items: VecDeque<(StreamEvent, usize)>,
    /// The pushes held, and their bytes.
    pushes: usize,
    bytes: usize,
    bound: Option<StreamBound>,
    /// How many times what was held was dropped for one `Reset` (for the checks).
    overflows: u64,
    waker: Option<Waker>,
    /// The reading thread is done: once empty, the stream ends.
    closed: bool,
    /// Nobody reads any more: the reading thread stops.
    gone: bool,
}

struct Inbox {
    state: Mutex<State>,
}

impl Inbox {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The reading thread's end.
pub(crate) struct Sender {
    inbox: Arc<Inbox>,
}

/// The reader's end: the stream's events in order, as a `futures::Stream`.
pub struct Events {
    inbox: Arc<Inbox>,
}

/// A queue, bounded or not.
pub(crate) fn channel(bound: Option<StreamBound>) -> (Sender, Events) {
    let state = State { items: VecDeque::new(), pushes: 0, bytes: 0, bound, overflows: 0, waker: None, closed: false, gone: false };
    let inbox = Arc::new(Inbox { state: Mutex::new(state) });
    (Sender { inbox: inbox.clone() }, Events { inbox })
}

impl Sender {
    /// An event read (`bytes`: its frame's size), held for the reader; false when nobody reads.
    pub fn deliver(&self, event: StreamEvent, bytes: usize) -> bool {
        let mut state = self.inbox.lock();
        if state.gone {
            return false;
        }
        match (&event, state.bound) {
            (StreamEvent::Push(_), Some(bound)) if state.pushes >= bound.pushes || bytes > bound.bytes.saturating_sub(state.bytes) => overflow(&mut state),
            (StreamEvent::Push(_), _) => {
                state.pushes += 1;
                state.bytes += bytes;
                state.items.push_back((event, bytes));
            }
            (_, Some(_)) => {
                if matches!(event, StreamEvent::Opened { .. }) {
                    state.items.clear();
                    state.pushes = 0;
                    state.bytes = 0;
                } else {
                    state.items.retain(|(item, _)| matches!(item, StreamEvent::Push(_)));
                }
                state.items.push_back((event, 0));
            }
            _ => state.items.push_back((event, 0)),
        }
        if let Some(waker) = state.waker.take() {
            waker.wake();
        }
        true
    }

    /// The largest frame a push may come in, if the stream is bounded: past it, the frame is
    /// dropped as it is read and a `Reset` stands for it (`overflowed`).
    pub fn frame_bound(&self) -> Option<usize> {
        self.inbox.lock().bound.map(|b| b.bytes)
    }

    /// A frame too large to be held came: what was held is dropped, one `Reset` stands for all.
    pub fn overflowed(&self) -> bool {
        let mut state = self.inbox.lock();
        if state.gone {
            return false;
        }
        overflow(&mut state);
        if let Some(waker) = state.waker.take() {
            waker.wake();
        }
        true
    }
}

/// The pushes held dropped (what says the connection kept, in order), and one `Reset` after them.
fn overflow(state: &mut State) {
    state.items.retain(|(event, _)| !matches!(event, StreamEvent::Push(_)));
    state.items.push_back((StreamEvent::Push(Push::Reset), 0));
    state.pushes = 1;
    state.bytes = 0;
    state.overflows += 1;
}

impl Drop for Sender {
    fn drop(&mut self) {
        let mut state = self.inbox.lock();
        state.closed = true;
        if let Some(waker) = state.waker.take() {
            waker.wake();
        }
    }
}

impl State {
    fn pop(&mut self) -> Option<(StreamEvent, usize)> {
        let (event, bytes) = self.items.pop_front()?;
        if matches!(event, StreamEvent::Push(_)) {
            self.pushes -= 1;
            self.bytes -= bytes;
        }
        Some((event, bytes))
    }
}

impl Events {
    /// The next event if one is held now, without waiting (Ok(None): the stream ended).
    // Err(()) is "nothing yet", as futures' `try_next` says it: there is no error to carry.
    #[allow(clippy::result_unit_err)]
    pub fn try_next_now(&mut self) -> Result<Option<StreamEvent>, ()> {
        let mut state = self.inbox.lock();
        match state.pop() {
            Some((event, _)) => Ok(Some(event)),
            None if state.closed => Ok(None),
            None => Err(()),
        }
    }

    fn poll_sized(&mut self, cx: &mut Context<'_>) -> Poll<Option<(StreamEvent, usize)>> {
        let mut state = self.inbox.lock();
        if let Some(item) = state.pop() {
            return Poll::Ready(Some(item));
        }
        if state.closed {
            return Poll::Ready(None);
        }
        state.waker = Some(cx.waker().clone());
        Poll::Pending
    }

    /// The original frame size lets a foreground task budget a turn without encoding it again.
    pub async fn next_sized(&mut self) -> Option<(StreamEvent, usize)> {
        futures::future::poll_fn(|cx| self.poll_sized(cx)).await
    }

    /// How many times what it held was dropped for one `Reset`.
    pub fn overflows(&self) -> u64 {
        self.inbox.lock().overflows
    }
}

impl Stream for Events {
    type Item = StreamEvent;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<StreamEvent>> {
        self.poll_sized(cx).map(|item| item.map(|(event, _)| event))
    }
}

impl Drop for Events {
    fn drop(&mut self) {
        let mut state = self.inbox.lock();
        state.gone = true;
        state.items.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::StreamExt;
    use futures::executor::block_on;

    fn push() -> StreamEvent {
        StreamEvent::Push(Push::Approvals(Vec::new()))
    }

    /// Astra's review of S1, 2: a reader's stream holds a bounded number of pushes and bytes; past
    /// either, what it held goes and one `Reset` stands for it, what says the connection kept.
    #[test]
    fn a_bounded_stream_keeps_one_reset_for_what_it_dropped() {
        let (sender, mut events) = channel(Some(StreamBound { pushes: 3, bytes: 100 }));
        assert!(sender.deliver(StreamEvent::Opened { conversation_id: "x".into() }, 0));
        for _ in 0..3 {
            assert!(sender.deliver(push(), 10));
        }
        // The fourth push: past the count.
        assert!(sender.deliver(push(), 10));
        assert_eq!(events.overflows(), 1);
        // More come while nobody reads: past the bytes this time.
        assert!(sender.deliver(push(), 95));
        assert!(sender.deliver(push(), 10));
        assert_eq!(events.overflows(), 2);
        drop(sender);
        let got: Vec<StreamEvent> = block_on(events.by_ref().collect());
        // The connection's word kept, then ONE reset, whatever was dropped.
        assert!(matches!(got[0], StreamEvent::Opened { .. }));
        assert_eq!(got.iter().filter(|e| matches!(e, StreamEvent::Push(Push::Reset))).count(), 1);
        assert_eq!(got.len(), 2, "{got:?}");
    }

    #[test]
    fn a_stream_without_a_bound_keeps_everything_and_ends_when_its_reader_goes() {
        let (sender, events) = channel(None);
        for _ in 0..10_000 {
            assert!(sender.deliver(push(), 1 << 20));
        }
        assert_eq!(events.overflows(), 0);
        drop(events);
        assert!(!sender.deliver(push(), 1), "nobody reads: the reading thread stops");
    }

    #[test]
    fn stalled_reader_keeps_only_the_current_transition_and_its_pushes() {
        let (sender, mut events) = channel(Some(StreamBound { pushes: 3, bytes: 1024 }));
        for _ in 0..4 {
            sender.deliver(StreamEvent::Opened { conversation_id: "a".into() }, 0);
            sender.deliver(StreamEvent::Lost(crate::Error::Closed), 0);
        }
        assert!(matches!(events.try_next_now(), Ok(Some(StreamEvent::Lost(_)))));
        assert!(events.try_next_now().is_err());
        sender.deliver(StreamEvent::Opened { conversation_id: "a".into() }, 0);
        sender.deliver(push(), 1000);
        sender.deliver(StreamEvent::Opened { conversation_id: "b".into() }, 0);
        sender.deliver(StreamEvent::Push(Push::Reset), 0);
        sender.deliver(push(), 1024);
        drop(sender);
        assert!(matches!(block_on(events.next_sized()), Some((StreamEvent::Opened { conversation_id }, 0)) if conversation_id == "b"));
        assert!(matches!(block_on(events.next_sized()), Some((StreamEvent::Push(Push::Reset), 0))));
        assert!(matches!(block_on(events.next_sized()), Some((StreamEvent::Push(Push::Approvals(_)), 1024))));
        assert!(block_on(events.next_sized()).is_none());
    }

    #[test]
    fn taking_frees_the_room() {
        let (sender, mut events) = channel(Some(StreamBound { pushes: 2, bytes: 100 }));
        for _ in 0..100 {
            assert!(sender.deliver(push(), 40));
            assert!(matches!(block_on(events.next()), Some(StreamEvent::Push(Push::Approvals(_)))));
        }
        assert_eq!(events.overflows(), 0, "a reader that keeps up loses nothing");
    }
}
