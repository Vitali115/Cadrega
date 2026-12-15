//! `CADREGA_SIDEBAR_TIMES=<file>`: what the sidebar costs each frame, a line a frame (`seconds
//! build laid frame rows`): the seconds since the window's first frame, the sidebar's elements
//! built (µs), its own layout requests, prepaint and paint (µs), the whole frame from the
//! window's render to the end of its paint (µs), and the rows it built. For the list drawn only
//! where it is seen (scripts/shell/sidebar-bench.mjs, docs/shell.md "The sidebar").
use gpui::{AnyElement, App, Bounds, Element, ElementId, GlobalElementId, InspectorElementId, IntoElement, LayoutId, Pixels, Window};
use std::cell::Cell;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

thread_local! {
    static FRAME: Cell<Option<Instant>> = const { Cell::new(None) };
    static BUILD: Cell<Duration> = const { Cell::new(Duration::ZERO) };
    static LAID: Cell<Duration> = const { Cell::new(Duration::ZERO) };
    static ROWS: Cell<usize> = const { Cell::new(0) };
    static EPOCH: Cell<Option<Instant>> = const { Cell::new(None) };
}

/// Extra columns on the native frame probe: thumbnail hits, full-picture reads, their
/// placement time, level changes on the wire, wakes from away, and total lifetime work.
#[cfg(feature = "frame-probe")]
pub mod surfaces {
    use super::{Cell, Duration, FRAME, Instant};

    #[derive(Default, Clone, Copy)]
    pub(super) struct Costs {
        pub thumbs: u32, pub reads: u32, pub picture: Duration,
        pub levels: u32, pub wakes: u32, pub upkeep: Duration,
    }
    thread_local! { static COSTS: Cell<Costs> = Cell::default(); }
    pub(super) fn take() -> Costs { COSTS.take() }
    pub fn start() -> Option<Instant> { FRAME.get().map(|_| Instant::now()) }
    pub fn picture(start: Option<Instant>, hit: bool, read: bool) {
        if let Some(at) = start {
            let mut c = COSTS.get();
            c.thumbs += u32::from(hit);
            c.reads += u32::from(read);
            c.picture += at.elapsed();
            COSTS.set(c);
        }
    }
    pub fn level(woke: bool) {
        if FRAME.get().is_some() {
            let mut c = COSTS.get();
            c.levels += 1;
            c.wakes += u32::from(woke);
            COSTS.set(c);
        }
    }
    pub fn upkeep(start: Option<Instant>) {
        if let Some(at) = start {
            let mut c = COSTS.get();
            c.upkeep += at.elapsed();
            COSTS.set(c);
        }
    }
}

fn file() -> Option<&'static std::path::PathBuf> {
    static FILE: OnceLock<Option<std::path::PathBuf>> = OnceLock::new();
    FILE.get_or_init(|| std::env::var_os("CADREGA_SIDEBAR_TIMES").map(Into::into)).as_ref()
}

pub fn on() -> bool {
    file().is_some()
}

/// The window's render begins.
pub fn frame() {
    if on() {
        let now = Instant::now();
        FRAME.set(Some(now));
        EPOCH.set(EPOCH.get().or(Some(now)));
        BUILD.set(Duration::ZERO);
        LAID.set(Duration::ZERO);
        ROWS.set(0);
        #[cfg(feature = "frame-probe")]
        surfaces::take();
    }
}

pub fn built(spent: Duration, rows: usize) {
    BUILD.set(BUILD.get() + spent);
    ROWS.set(ROWS.get() + rows);
}

/// The frame's paint has ended: its line.
pub fn painted() {
    let (Some(path), Some(start), Some(epoch)) = (file(), FRAME.take(), EPOCH.get()) else { return };
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let us = |d: Duration| d.as_micros();
        let paint = us(start.elapsed());
        #[cfg(feature = "frame-probe")]
        {
            let c = surfaces::take();
            let _ = writeln!(f, "{:.4} {} {} {} {} {} {} {} {} {} {}", start.duration_since(epoch).as_secs_f64(),
                us(BUILD.get()), us(LAID.get()), paint, ROWS.get(), c.thumbs, c.reads, us(c.picture), c.levels, c.wakes, us(c.upkeep));
        }
        #[cfg(not(feature = "frame-probe"))]
        let _ = writeln!(f, "{:.4} {} {} {} {}", start.duration_since(epoch).as_secs_f64(), us(BUILD.get()), us(LAID.get()), paint, ROWS.get());
    }
}

/// The sidebar's element, its layout requests, prepaint and paint timed.
pub struct Timed(Option<AnyElement>);

pub fn timed(child: AnyElement) -> AnyElement {
    if on() { Timed(Some(child)).into_any_element() } else { child }
}

impl IntoElement for Timed {
    type Element = Self;
    fn into_element(self) -> Self {
        self
    }
}

fn spend<R>(f: impl FnOnce() -> R) -> R {
    let t = Instant::now();
    let r = f();
    LAID.set(LAID.get() + t.elapsed());
    r
}

impl Element for Timed {
    type RequestLayoutState = AnyElement;
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, AnyElement) {
        let mut child = self.0.take().expect("laid out once");
        (spend(|| child.request_layout(window, cx)), child)
    }

    fn prepaint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, _: Bounds<Pixels>, child: &mut AnyElement, window: &mut Window, cx: &mut App) {
        spend(|| child.prepaint(window, cx));
    }

    fn paint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, _: Bounds<Pixels>, child: &mut AnyElement, _: &mut (), window: &mut Window, cx: &mut App) {
        spend(|| child.paint(window, cx));
    }
}
