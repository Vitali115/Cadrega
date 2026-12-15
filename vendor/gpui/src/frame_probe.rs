//! Per-call-site frame counts for a diagnostic build. The main thread owns the
//! window, its frame callbacks, and these counts. Reading them never schedules a frame.
use crate::{EntityId, WindowId};
use std::{cell::RefCell, collections::BTreeMap, panic::Location};

type Site = (&'static str, &'static Location<'static>);
struct Probe {
    window: WindowId,
    root: EntityId,
    counts: BTreeMap<Site, u64>,
}
thread_local! {
    static PROBE: RefCell<Option<Probe>> = const { RefCell::new(None) };
}

/// Count this window's calls and distinguish its root's notifications.
pub fn start(window: WindowId, root: EntityId) {
    PROBE.with(|p| p.replace(Some(Probe { window, root, counts: BTreeMap::new() })));
}

#[track_caller]
fn count(select: impl FnOnce(&Probe) -> Option<&'static str>) {
    let caller = Location::caller();
    PROBE.with_borrow_mut(|state| {
        if let Some(probe) = state
            && let Some(event) = select(probe)
        {
            *probe.counts.entry((event, caller)).or_default() += 1;
        }
    });
}

#[track_caller]
pub(crate) fn event(event: &'static str) { count(|_| Some(event)); }

#[track_caller]
pub(crate) fn window_event(id: WindowId, event: &'static str) {
    count(|p| (id == p.window).then_some(event));
}

#[track_caller]
pub(crate) fn notify(id: EntityId) {
    count(|p| Some(if id == p.root { "notify-root" } else { "notify-entity" }));
}

/// Counts since the last reading. Formatting and I/O stay outside the frame.
pub fn take() -> Option<Vec<(&'static str, String, u64)>> {
    PROBE.with_borrow_mut(|state| Some(std::mem::take(&mut state.as_mut()?.counts)
        .into_iter().map(|((event, site), n)| (event, site.to_string(), n)).collect()))
}
