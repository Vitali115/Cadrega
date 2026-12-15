//! A composer's typing written to its drafts store once it pauses: the keystrokes of a burst are
//! one write (one sealed file, one pair of `fsync`), not one each.
//!
//! The wait runs on the background executor, so a quit that blocks the UI thread waiting for the
//! drafts' receipts (`Helper::flush_edits`) still sees this write land: its receipt is taken at the
//! first keystroke, and the write goes at the end of the pause whatever the UI thread is doing.
//! What must not wait (a send, a note taken, the field left, the chat changed) writes it at once.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// The pause after the last keystroke before its draft is written.
pub(crate) const SAVE_QUIET: Duration = Duration::from_millis(300);
/// The longest an input method's open composition holds a typed draft back after its last
/// keystroke: marked text is not written while it is chosen, unless the person stays on it this
/// long (a quit that comes then still finds the draft written within its own wait).
pub(crate) const COMPOSE_HOLD: Duration = Duration::from_secs(2);

/// One composer's typed draft waiting for its write. The newest keystroke's save takes the place
/// of the one before it, which never reaches the store (`replace`).
pub(crate) struct DeferredSave {
    pub(super) generation: u64,
    waiting: Mutex<Option<Waiting>>,
    wake: futures::channel::mpsc::UnboundedSender<()>,
    composing: Arc<AtomicBool>,
}

pub(super) struct Waiting {
    pub effect: ComposerEffect,
    pub receipt: Option<crate::helper::EditReceipt>,
    due: Instant,
    hold: Instant,
    now: bool,
}

impl DeferredSave {
    pub(super) fn new(
        effect: ComposerEffect,
        receipt: Option<crate::helper::EditReceipt>,
        composing: Arc<AtomicBool>,
        at: Instant,
    ) -> (Arc<Self>, futures::channel::mpsc::UnboundedReceiver<()>) {
        let (wake, woken) = futures::channel::mpsc::unbounded();
        let save = Arc::new(Self {
            generation: effect.operation.generation,
            waiting: Mutex::new(Some(Waiting {
                effect,
                receipt,
                due: at + SAVE_QUIET,
                hold: at + COMPOSE_HOLD,
                now: false,
            })),
            wake,
            composing,
        });
        (save, woken)
    }

    /// Still waiting: not yet taken by its write.
    pub(super) fn waiting(&self) -> bool {
        self.waiting.lock().unwrap().is_some()
    }

    /// The newer save in the place of the waiting one, its pause counted again from `at` (written
    /// at once with `now`). Gives back the save it replaced, or the newer one when the write has
    /// already taken the place (it then needs a place of its own).
    pub(super) fn replace(
        &self,
        effect: ComposerEffect,
        receipt: Option<crate::helper::EditReceipt>,
        now: bool,
        at: Instant,
    ) -> Result<ComposerEffect, (ComposerEffect, Option<crate::helper::EditReceipt>)> {
        let mut waiting = self.waiting.lock().unwrap();
        let Some(w) = waiting.as_mut() else {
            return Err((effect, receipt));
        };
        let old = std::mem::replace(&mut w.effect, effect);
        // The older receipt needs no answer: the newer one, registered after it, is the one
        // `flush_edits` waits for (helper.rs `DraftWrites::latest`).
        w.receipt = receipt;
        w.due = at + SAVE_QUIET;
        w.hold = at + COMPOSE_HOLD;
        if now {
            w.now = true;
            let _ = self.wake.unbounded_send(());
        }
        Ok(old)
    }

    /// Written now, without the rest of its pause.
    pub(super) fn flush(&self) {
        if let Some(w) = self.waiting.lock().unwrap().as_mut()
            && !w.now
        {
            w.now = true;
            let _ = self.wake.unbounded_send(());
        }
    }

    /// Never written: its connection is gone. Its receipt stays unanswered, so a quit keeps
    /// waiting for the save that takes its place.
    pub(super) fn cancel(&self) -> Option<Waiting> {
        let taken = self.waiting.lock().unwrap().take();
        let _ = self.wake.unbounded_send(());
        taken
    }

    /// Whether the waiting save is due at `now`, else how long to wait before looking again.
    fn due(&self, now: Instant) -> Result<Option<Waiting>, Duration> {
        let mut waiting = self.waiting.lock().unwrap();
        let Some(w) = waiting.as_ref() else { return Ok(None) };
        let composing = self.composing.load(Ordering::Acquire);
        if w.now || (now >= w.due && (!composing || now >= w.hold)) {
            return Ok(waiting.take());
        }
        // Still typing: wait for the pause; composing: look again at each pause, up to the hold.
        let until = if now < w.due { w.due } else { w.hold.min(now + SAVE_QUIET) };
        Err(until.saturating_duration_since(now).max(Duration::from_millis(1)))
    }

    /// Waits for the pause (or a flush) and takes the save: none once it was cancelled.
    pub(super) async fn wait(
        &self,
        executor: &gpui::BackgroundExecutor,
        mut woken: futures::channel::mpsc::UnboundedReceiver<()>,
    ) -> Option<Waiting> {
        use futures::FutureExt;
        loop {
            let pause = match self.due(executor.now()) {
                Ok(taken) => return taken,
                Err(pause) => pause,
            };
            let timer = executor.timer(pause).fuse();
            let wake = woken.next().fuse();
            futures::pin_mut!(timer, wake);
            futures::select! {
                _ = timer => {},
                _ = wake => {},
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn save(op_id: u64) -> ComposerEffect {
        ComposerEffect {
            operation: Operation {
                target: ComposerTarget { computer: ComposerComputer::Local, place: ComposerPlace::Chat("t".into()) },
                op_id,
                revision: op_id,
                generation: 1,
            },
            action: Effect::Persist { draft: serde_json::json!({ "text": op_id.to_string() }), clears: 0 },
        }
    }

    /// The save a `wait` takes, by its operation: none yet, none at all (cancelled), or which.
    type Taken = Arc<Mutex<Option<Option<u64>>>>;

    fn waiting(app: &gpui::TestAppContext, composing: Arc<AtomicBool>) -> (Arc<DeferredSave>, Taken) {
        let executor = app.executor();
        let (deferred, woken) = DeferredSave::new(save(1), None, composing, executor.now());
        let taken: Taken = Default::default();
        let (t, d, ex) = (taken.clone(), deferred.clone(), executor.clone());
        executor
            .spawn(async move {
                let w = d.wait(&ex, woken).await;
                *t.lock().unwrap() = Some(w.map(|w| w.effect.operation.op_id));
            })
            .detach();
        (deferred, taken)
    }

    /// Ten keystrokes 30 ms apart: one save, the last one, taken once the typing has paused for
    /// `SAVE_QUIET`, never before. A save after that needs a place of its own.
    #[test]
    fn ten_keystrokes_are_one_save_taken_after_the_pause() {
        let app = gpui::TestAppContext::single();
        let executor = app.executor();
        let (deferred, taken) = waiting(&app, Default::default());
        for n in 2..=10 {
            executor.advance_clock(Duration::from_millis(30));
            assert!(deferred.replace(save(n), None, false, executor.now()).is_ok_and(|old| old.operation.op_id == n - 1));
        }
        executor.advance_clock(SAVE_QUIET - Duration::from_millis(1));
        assert_eq!(*taken.lock().unwrap(), None, "still within the pause");
        executor.advance_clock(Duration::from_millis(1));
        assert_eq!(*taken.lock().unwrap(), Some(Some(10)), "the last keystroke's, once");
        assert!(!deferred.waiting());
        assert!(deferred.replace(save(11), None, false, executor.now()).is_err());
    }

    /// An open composition holds the save past its pause: taken once the composition closes, or
    /// at `COMPOSE_HOLD` after the last keystroke when it stays open (a quit still finds it written).
    #[test]
    fn an_open_composition_holds_the_save_until_it_closes() {
        let app = gpui::TestAppContext::single();
        let executor = app.executor();
        let composing = Arc::new(AtomicBool::new(true));
        let (_deferred, taken) = waiting(&app, composing.clone());
        executor.advance_clock(SAVE_QUIET * 3);
        assert_eq!(*taken.lock().unwrap(), None, "marked text is not written");
        composing.store(false, Ordering::Release);
        executor.advance_clock(SAVE_QUIET);
        assert_eq!(*taken.lock().unwrap(), Some(Some(1)), "written once the composition closed");

        let composing = Arc::new(AtomicBool::new(true));
        let (_deferred, taken) = waiting(&app, composing);
        executor.advance_clock(COMPOSE_HOLD - Duration::from_millis(1));
        assert_eq!(*taken.lock().unwrap(), None);
        executor.advance_clock(SAVE_QUIET);
        assert_eq!(*taken.lock().unwrap(), Some(Some(1)), "an open composition holds it at most COMPOSE_HOLD");
    }

    /// A flush (a send, the field left, the chat changed) takes the save at once, composing or
    /// not; a newer save asked to go now goes now; a cancel takes nothing.
    #[test]
    fn a_flush_takes_it_at_once_and_a_cancel_never() {
        let app = gpui::TestAppContext::single();
        let executor = app.executor();
        let (deferred, taken) = waiting(&app, Arc::new(AtomicBool::new(true)));
        deferred.flush();
        executor.run_until_parked();
        assert_eq!(*taken.lock().unwrap(), Some(Some(1)));

        let (deferred, taken) = waiting(&app, Default::default());
        assert!(deferred.replace(save(2), None, true, executor.now()).is_ok());
        executor.run_until_parked();
        assert_eq!(*taken.lock().unwrap(), Some(Some(2)), "a save that is not a keystroke's goes now");

        let (deferred, taken) = waiting(&app, Default::default());
        assert!(deferred.cancel().is_some());
        executor.advance_clock(SAVE_QUIET);
        assert_eq!(*taken.lock().unwrap(), Some(None));
    }
}
