//! What the supervisor says, held for the window's thread until the window takes it (Astra's review
//! of S1, 2). One queue, in the order things were said, bounded per paired Computer in frames AND
//! bytes, so one Computer that sends faster than the window takes can neither grow the memory of the
//! process that also draws this Mac's chats nor hold the others back.
//!
//! - **A Computer's frames** (`catalog`, `rows`, `pulse`): at most `PER_COMPUTER` of them held.
//!   Past it, that Computer's frames held are dropped, and ONE `Said::Resync` stands for them (the
//!   window asks the broker for the directory again: a fresh `catalog` of every Computer). Until K's
//!   next `catalog` comes, every other frame of K is dropped as it comes: none applies over a hole.
//! - **The others** (`welcome`, `computers`, the leases): at most `CONTROL` held. Past it, the
//!   connection is ended (`post_frame` says false): the supervisor makes it again, and the window
//!   retires every reader and reads everything again, as for any connection that ends.
//! - **The connection's life** (`Attached`, `Detached`, `Stopped`, `Resync`) is never dropped: the
//!   supervisor's own limits bound it (three connections a minute).
//! - **The window takes a turn at a time** (`TURN`): then other work, this Mac's chats included,
//!   comes before the next turn (broker/mod.rs `broker_begin`).
use super::protocol::FromBroker;
use super::supervisor::Said;
use cadrega_core_client::Pin;
use futures::Stream;
use std::collections::{HashMap, HashSet, VecDeque};
use std::pin::Pin as Pinned;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::task::{Context, Poll, Waker};

/// What may be held at once.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bound {
    pub frames: usize,
    pub bytes: usize,
}

/// One paired Computer's frames: 1,024 frames or 4 MiB. A live catalog is 512 KiB of rows at most
/// (`CATALOG_MAX_BYTES`): eight of them, and a thousand deltas, are far past what a window that
/// draws at all leaves behind.
pub const PER_COMPUTER: Bound = Bound { frames: 1_024, bytes: 4 << 20 };
/// The frames of no Computer: the list of Computers and the leases. As many.
pub const CONTROL: Bound = Bound { frames: 1_024, bytes: 4 << 20 };
/// What the window takes before others have their turn: 64 frames or 1 MiB.
pub const TURN: Bound = Bound { frames: 64, bytes: 1 << 20 };

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Owner {
    Computer(Pin),
    Control,
    Life,
}

#[derive(Default, Clone, Copy)]
struct Load {
    frames: usize,
    bytes: usize,
}

struct State {
    items: VecDeque<(Said, Owner, usize)>,
    loads: HashMap<Owner, Load>,
    /// The Computers whose frames are dropped until their next `catalog`.
    resync: HashSet<Pin>,
    per_computer: Bound,
    control: Bound,
    overflows: u64,
    waker: Option<Waker>,
    closed: bool,
}

struct Shared {
    state: Mutex<State>,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The supervisor's end: cloned for each of its threads.
#[derive(Clone)]
pub(crate) struct Post(Arc<Shared>);

/// The window's end: what was said, in order, as a `futures::Stream`.
pub(crate) struct Mail(Arc<Shared>);

pub(crate) fn mailbox() -> (Post, Mail) {
    bounded(PER_COMPUTER, CONTROL)
}

pub(crate) fn bounded(per_computer: Bound, control: Bound) -> (Post, Mail) {
    let state = State { items: VecDeque::new(), loads: HashMap::new(), resync: HashSet::new(), per_computer, control, overflows: 0, waker: None, closed: false };
    let shared = Arc::new(Shared { state: Mutex::new(state) });
    (Post(shared.clone()), Mail(shared))
}

/// Whose a frame is.
fn owner_of(frame: &FromBroker) -> Owner {
    match frame {
        FromBroker::Catalog(c) => Owner::Computer(c.computer.clone()),
        FromBroker::Rows(r) => Owner::Computer(r.computer.clone()),
        FromBroker::Pulse(p) => Owner::Computer(p.computer.clone()),
        _ => Owner::Control,
    }
}

impl Post {
    /// The connection's life: always held.
    pub fn life(&self, said: Said) {
        let mut state = self.0.lock();
        state.items.push_back((said, Owner::Life, 0));
        wake(&mut state);
    }

    /// A frame of connection `attachment`, `bytes` long as read. False: the frames of no Computer
    /// are past their bound, and the connection is to be ended.
    pub fn post_frame(&self, attachment: u64, frame: FromBroker, bytes: usize) -> bool {
        let mut state = self.0.lock();
        let owner = owner_of(&frame);
        match &owner {
            Owner::Computer(pin) if state.resync.contains(pin) => {
                // Its next catalog is the baseline its rows wait for, whatever its size.
                if !matches!(frame, FromBroker::Catalog(_)) {
                    return true;
                }
                state.resync.remove(pin);
            }
            Owner::Computer(pin) => {
                let load = state.loads.get(&owner).copied().unwrap_or_default();
                if load.frames + 1 > state.per_computer.frames || load.bytes + bytes > state.per_computer.bytes {
                    let pin = pin.clone();
                    state.items.retain(|(_, o, _)| *o != owner);
                    state.loads.remove(&owner);
                    state.resync.insert(pin);
                    state.overflows += 1;
                    crate::motion::frame_log(|| format!("mailbox overflow held {} frames {} bytes arriving {bytes} bytes", load.frames, load.bytes));
                    let said = state.items.iter().any(|(s, _, _)| matches!(s, Said::Resync { attachment: a } if *a == attachment));
                    if !said {
                        state.items.push_back((Said::Resync { attachment }, Owner::Life, 0));
                    }
                    wake(&mut state);
                    return true;
                }
            }
            Owner::Control => {
                let load = state.loads.get(&owner).copied().unwrap_or_default();
                if load.frames + 1 > state.control.frames || load.bytes + bytes > state.control.bytes {
                    state.overflows += 1;
                    return false;
                }
            }
            Owner::Life => {}
        }
        let load = state.loads.entry(owner.clone()).or_default();
        load.frames += 1;
        load.bytes += bytes;
        state.items.push_back((Said::Frame { attachment, frame }, owner, bytes));
        wake(&mut state);
        true
    }
}

fn wake(state: &mut State) {
    if let Some(waker) = state.waker.take() {
        waker.wake();
    }
}

impl Drop for Post {
    fn drop(&mut self) {
        // The last of the supervisor's ends: nothing more will be said.
        if Arc::strong_count(&self.0) == 2 {
            let mut state = self.0.lock();
            state.closed = true;
            wake(&mut state);
        }
    }
}

impl Mail {
    /// The next thing said, if one is held now; with its size.
    pub fn pop(&mut self) -> Option<(Said, usize)> {
        self.pop_within(usize::MAX)
    }

    pub fn pop_within(&mut self, remaining: usize) -> Option<(Said, usize)> {
        let mut state = self.0.lock();
        if state.items.front()?.2 > remaining {
            return None;
        }
        let (said, owner, bytes) = state.items.pop_front()?;
        if let Some(load) = state.loads.get_mut(&owner) {
            load.frames = load.frames.saturating_sub(1);
            load.bytes = load.bytes.saturating_sub(bytes);
        }
        Some((said, bytes))
    }

    /// How many times what was held was dropped.
    pub fn overflows(&self) -> u64 {
        self.0.lock().overflows
    }
}

impl Stream for Mail {
    type Item = (Said, usize);

    fn poll_next(mut self: Pinned<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        if let Some(item) = self.pop() {
            return Poll::Ready(Some(item));
        }
        let mut state = self.0.lock();
        // Something said between the two locks.
        if !state.items.is_empty() {
            drop(state);
            cx.waker().wake_by_ref();
            return Poll::Pending;
        }
        if state.closed {
            return Poll::Ready(None);
        }
        state.waker = Some(cx.waker().clone());
        Poll::Pending
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(c: char, kind: &str) -> FromBroker {
        let pin = c.to_string().repeat(43);
        let generation = r#"{"start":"00112233aabbccdd","n":1}"#;
        let row = r#"{"id":"x","title":"x","cwd":"/w","provider":"codex","state":"idle","updatedAt":1,"waiting":false}"#;
        let line = match kind {
            "catalog" => format!(r#"{{"type":"catalog","computer":"{pin}","incarnation":"1:2:3","generation":{generation},"live":true,"total":1,"rows":[{row}]}}"#),
            "rows" => format!(r#"{{"type":"rows","computer":"{pin}","incarnation":"1:2:3","generation":{generation},"upsert":[{row}],"total":1}}"#),
            _ => r#"{"type":"welcome"}"#.to_string(),
        };
        FromBroker::parse(&line).unwrap_or_else(|| panic!("{line}"))
    }

    fn kinds(mail: &mut Mail) -> Vec<String> {
        std::iter::from_fn(|| mail.pop())
            .map(|(said, _)| match said {
                Said::Frame { frame: FromBroker::Catalog(c), .. } => format!("catalog {}", &c.computer.as_str()[..1]),
                Said::Frame { frame: FromBroker::Rows(r), .. } => format!("rows {}", &r.computer.as_str()[..1]),
                Said::Frame { .. } => "control".into(),
                Said::Resync { .. } => "resync".into(),
                other => format!("{other:?}"),
            })
            .collect()
    }

    /// Astra's review of S1, 2: one Computer past its bound loses only its own frames, for ONE
    /// resync, and nothing of it applies until its next catalog; another Computer's stay, in order.
    #[test]
    fn a_computer_past_its_bound_loses_its_frames_for_one_resync() {
        let (post, mut mail) = bounded(Bound { frames: 3, bytes: 1 << 20 }, Bound { frames: 10, bytes: 1 << 20 });
        assert!(post.post_frame(1, frame('B', "rows"), 10));
        for _ in 0..3 {
            assert!(post.post_frame(1, frame('A', "rows"), 10));
        }
        // A's fourth: past its bound.
        assert!(post.post_frame(1, frame('A', "rows"), 10));
        assert_eq!(mail.overflows(), 1);
        // A's deltas until its catalog are dropped; B's go on.
        assert!(post.post_frame(1, frame('A', "rows"), 10));
        assert!(post.post_frame(1, frame('B', "rows"), 10));
        // Its catalog, the baseline its rows waited for, is held whatever its size.
        assert!(post.post_frame(1, frame('A', "catalog"), 100));
        assert!(post.post_frame(1, frame('A', "rows"), 10));
        assert_eq!(kinds(&mut mail), ["rows B", "resync", "rows B", "catalog A", "rows A"]);
    }

    #[test]
    fn bytes_count_as_frames_do_and_control_past_its_bound_ends_the_connection() {
        let (post, mut mail) = bounded(Bound { frames: 100, bytes: 25 }, Bound { frames: 2, bytes: 1 << 20 });
        assert!(post.post_frame(1, frame('A', "rows"), 20));
        assert!(post.post_frame(1, frame('A', "rows"), 20));
        assert_eq!(mail.overflows(), 1, "past the bytes");
        assert!(post.post_frame(1, frame('C', "welcome"), 1));
        assert!(post.post_frame(1, frame('C', "welcome"), 1));
        assert!(!post.post_frame(1, frame('C', "welcome"), 1), "the connection is ended");
        // The connection's life is always held.
        post.life(Said::Detached { attachment: 1 });
        assert_eq!(kinds(&mut mail).last().map(String::as_str), Some("Detached { attachment: 1 }"));
    }

    #[test]
    fn the_first_frame_is_charged_and_the_next_frame_waits_for_another_turn() {
        let (post, mut mail) = mailbox();
        let first_bytes = TURN.bytes - 10;
        assert!(post.post_frame(1, frame('A', "rows"), first_bytes));
        assert!(post.post_frame(1, frame('B', "rows"), 11));
        let last = futures::executor::block_on(futures::StreamExt::next(&mut mail)).unwrap().1;
        assert_eq!(last, first_bytes);
        assert!(mail.pop_within(TURN.bytes - last).is_none());
        assert_eq!(mail.pop().unwrap().1, 11);
    }

    #[test]
    fn a_window_that_takes_frees_the_room() {
        let (post, mut mail) = bounded(Bound { frames: 2, bytes: 1 << 20 }, CONTROL);
        for _ in 0..100 {
            assert!(post.post_frame(1, frame('A', "rows"), 10));
            assert!(mail.pop().is_some());
        }
        assert_eq!(mail.overflows(), 0);
    }
}
