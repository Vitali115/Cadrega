//! The window's frame across launches (docs/shell.md, "The app"): where it was on each
//! display, and whether it was full screen, in `window.json` in the data folder.
//!
//! The frame is kept per display, by the display's UUID (stable across restarts and
//! reconnections), so a laptop that is sometimes at a desk opens where the window was on
//! the screen it has now. The window opens on the display it was last on when that one is
//! connected, else on another it has been on, the main one first; on none of them, centred
//! on the main display. A frame that no longer fits its display (its resolution changed) is
//! brought inside it.
//!
//! The file is the shell's own and is read before the window opens, before the core is up:
//! frames belong to this Mac's displays, not to the documents the core keeps.
use crate::shell::Shell;
use gpui::{App, Bounds, Context, DisplayId, Pixels, Size, Task, Window, WindowBounds, point, px, size};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::Path;
use std::rc::Rc;
use std::time::Duration;

const FILE: &str = "window.json";

/// A pause after the last move or resize before the frame is written: a drag is written once.
const SETTLE: Duration = Duration::from_millis(500);

/// The window on one display: its frame in points from the display's top left, as GPUI
/// gives it (the frame it goes back to, when full screen), and whether it was full screen.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    #[serde(default)]
    pub full_screen: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Saved {
    /// The display the window was last on.
    #[serde(default)]
    pub display: Option<String>,
    /// The window's frame on each display it has been on.
    #[serde(default)]
    pub displays: BTreeMap<String, Frame>,
}

/// A display connected now: its UUID and its size in points.
pub struct Screen {
    pub uuid: String,
    pub size: (f32, f32),
}

impl Saved {
    /// Where the window opens among `screens` (the main display first): the display it was
    /// last on, else the first it has been on, with its frame there fitted to it.
    pub fn restore(&self, screens: &[Screen], min: (f32, f32)) -> Option<(usize, Frame)> {
        let last = self.display.as_deref().and_then(|uuid| screens.iter().position(|s| s.uuid == uuid));
        let at = last.filter(|i| self.displays.contains_key(&screens[*i].uuid)).or_else(|| screens.iter().position(|s| self.displays.contains_key(&s.uuid)))?;
        let frame = self.displays[&screens[at].uuid];
        Some((at, fit(frame, screens[at].size, min)))
    }

    /// The window is at `frame` on the display `uuid`; true if that is news.
    pub fn record(&mut self, uuid: &str, frame: Frame) -> bool {
        let changed = self.display.as_deref() != Some(uuid) || self.displays.get(uuid) != Some(&frame);
        self.display = Some(uuid.to_string());
        self.displays.insert(uuid.to_string(), frame);
        changed
    }
}

/// A frame brought inside a display of `screen` points: no larger than it (and no smaller
/// than the window may be), and moved in if it hangs over an edge.
pub fn fit(frame: Frame, screen: (f32, f32), min: (f32, f32)) -> Frame {
    let width = frame.width.min(screen.0).max(min.0);
    let height = frame.height.min(screen.1).max(min.1);
    let x = frame.x.min(screen.0 - width).max(0.);
    let y = frame.y.min(screen.1 - height).max(0.);
    Frame { x, y, width, height, ..frame }
}

fn read_current() -> Saved {
    crate::core::data_dir().map_or_else(Saved::default, |data| read(&data.join(FILE)))
}

fn write_current(saved: &Saved) {
    if let Some(data) = crate::core::data_dir() {
        write(&data.join(FILE), saved);
    }
}

fn read(path: &Path) -> Saved {
    std::fs::read(path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

/// Written whole and renamed into place, so a crash mid-write leaves the last one.
fn write(path: &Path, saved: &Saved) {
    let Ok(json) = serde_json::to_vec_pretty(saved) else { return };
    let temporary = path.with_extension("json.tmp");
    let written = std::fs::create_dir_all(path.parent().unwrap_or(Path::new("."))).and_then(|_| std::fs::write(&temporary, json)).and_then(|_| std::fs::rename(&temporary, path));
    if let Err(error) = written {
        eprintln!("window: could not keep its frame in {}: {error}", path.display());
    }
}

/// Where the window opens: the display and the bounds the last launch left, or `default`
/// centred on the main display.
pub fn opening(default: Size<Pixels>, min: Size<Pixels>, cx: &App) -> (Option<DisplayId>, WindowBounds) {
    let mut displays = cx.displays();
    // The main display first: where a window goes that has been nowhere connected now.
    let primary = cx.primary_display().map(|d| d.id());
    displays.sort_by_key(|d| Some(d.id()) != primary);
    let screens: Vec<Screen> = displays
        .iter()
        .map(|d| Screen { uuid: d.uuid().map(|u| u.to_string()).unwrap_or_default(), size: (f32::from(d.bounds().size.width), f32::from(d.bounds().size.height)) })
        .collect();
    match read_current().restore(&screens, (f32::from(min.width), f32::from(min.height))) {
        Some((at, frame)) => {
            let bounds = Bounds::new(point(px(frame.x), px(frame.y)), size(px(frame.width), px(frame.height)));
            let bounds = if frame.full_screen { WindowBounds::Fullscreen(bounds) } else { WindowBounds::Windowed(bounds) };
            (Some(displays[at].id()), bounds)
        }
        None => (None, WindowBounds::Windowed(Bounds::centered(None, default, cx))),
    }
}

/// The frame kept for `bounds`. A Collaudo in the background opens windowed what was left full
/// screen (main.rs), to go full screen when the person takes it over: until then the bit stays as
/// it was found (`was_full_screen`), so a session that ends unseen does not lose it.
fn frame_of(bounds: WindowBounds, was_full_screen: bool) -> Frame {
    let (bounds, full_screen) = match bounds {
        WindowBounds::Fullscreen(bounds) => (bounds, true),
        WindowBounds::Windowed(bounds) | WindowBounds::Maximized(bounds) => (bounds, false),
    };
    Frame {
        x: f32::from(bounds.origin.x),
        y: f32::from(bounds.origin.y),
        width: f32::from(bounds.size.width),
        height: f32::from(bounds.size.height),
        full_screen: full_screen || was_full_screen,
    }
}

/// Keeps the window's frame from now on: each move, resize and change of display or full
/// screen, written once things settle, and at quit.
pub fn keep(window: &mut Window, cx: &mut Context<Shell>) {
    let saved = Rc::new(RefCell::new(read_current()));
    let pending: Rc<RefCell<Option<Task<()>>>> = Rc::default();
    let kept = saved.clone();
    cx.observe_window_bounds(window, move |_, window, cx| {
        let Some(uuid) = window.display(cx).and_then(|d| d.uuid().ok()) else { return };
        let frame = frame_of(window.window_bounds(), crate::collaudo::background() && crate::collaudo::full_screen_pending());
        if !kept.borrow_mut().record(&uuid.to_string(), frame) {
            return;
        }
        let kept = kept.clone();
        // A new change puts the write off again: dropping the task cancels it.
        *pending.borrow_mut() = Some(cx.spawn(async move |_, cx| {
            cx.background_executor().timer(SETTLE).await;
            write_current(&kept.borrow());
        }));
    })
    .detach();
    // The app's, not the window's: closing the window quits, and the window is gone by then,
    // with the write it had put off.
    let app: &mut App = cx;
    app.on_app_quit(move |_| {
        write_current(&saved.borrow());
        async {}
    })
    .detach();
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: (f32, f32) = (800., 600.);

    fn frame(x: f32, y: f32, width: f32, height: f32) -> Frame {
        Frame { x, y, width, height, full_screen: false }
    }

    fn screen(uuid: &str, width: f32, height: f32) -> Screen {
        Screen { uuid: uuid.into(), size: (width, height) }
    }

    #[test]
    fn opens_on_the_display_it_was_last_on() {
        let mut saved = Saved::default();
        saved.record("laptop", frame(40., 60., 1200., 800.));
        saved.record("desk", frame(300., 100., 1450., 950.));
        let screens = [screen("laptop", 1512., 982.), screen("desk", 2560., 1440.)];
        assert_eq!(saved.restore(&screens, MIN), Some((1, frame(300., 100., 1450., 950.))));
    }

    #[test]
    fn away_from_the_desk_it_opens_where_it_was_on_the_laptop() {
        let mut saved = Saved::default();
        saved.record("laptop", frame(40., 60., 1200., 800.));
        saved.record("desk", frame(300., 100., 1450., 950.));
        assert_eq!(saved.restore(&[screen("laptop", 1512., 982.)], MIN), Some((0, frame(40., 60., 1200., 800.))));
    }

    #[test]
    fn on_displays_it_has_never_been_on_it_has_no_place() {
        let mut saved = Saved::default();
        saved.record("desk", frame(300., 100., 1450., 950.));
        assert_eq!(saved.restore(&[screen("projector", 1920., 1080.)], MIN), None);
        assert_eq!(Saved::default().restore(&[screen("laptop", 1512., 982.)], MIN), None);
    }

    #[test]
    fn full_screen_is_kept_with_the_frame_it_goes_back_to() {
        let mut saved = Saved::default();
        let full = Frame { full_screen: true, ..frame(100., 80., 1450., 950.) };
        assert!(saved.record("desk", full));
        assert!(!saved.record("desk", full), "the same frame again is no news");
        assert_eq!(saved.restore(&[screen("desk", 2560., 1440.)], MIN), Some((0, full)));
    }

    #[test]
    fn in_the_background_a_window_left_full_screen_stays_so_in_what_is_kept() {
        let bounds = Bounds::new(point(px(100.), px(80.)), size(px(1450.), px(950.)));
        // Opened windowed in the background while the bit waits: kept full screen, so quitting
        // unseen writes it back as it was found (second reading, point 4).
        assert_eq!(frame_of(WindowBounds::Windowed(bounds), true), Frame { full_screen: true, ..frame(100., 80., 1450., 950.) });
        assert_eq!(frame_of(WindowBounds::Windowed(bounds), false), frame(100., 80., 1450., 950.));
        assert!(frame_of(WindowBounds::Fullscreen(bounds), false).full_screen);
        let source = include_str!("window_state.rs");
        assert!(source.contains(concat!("frame_of(window.window_bounds(), crate::collaudo::background() && crate::collaudo::", "full_screen_pending())")));
    }

    #[test]
    fn a_frame_too_large_or_off_its_display_is_brought_inside() {
        // The display went from 2560 × 1440 to 1512 × 982.
        assert_eq!(fit(frame(1200., 500., 1450., 950.), (1512., 982.), MIN), frame(62., 32., 1450., 950.));
        assert_eq!(fit(frame(-300., -40., 2400., 1300.), (1512., 982.), MIN), frame(0., 0., 1512., 982.));
        // Never smaller than the window may be.
        assert_eq!(fit(frame(10., 10., 300., 200.), (1512., 982.), MIN), frame(10., 10., 800., 600.));
    }

    #[test]
    fn reads_what_it_writes_and_survives_what_it_cannot_read() {
        let dir = std::env::temp_dir().join(format!("cadrega-window-state-{}", std::process::id()));
        let file = dir.join(FILE);
        let mut saved = Saved::default();
        saved.record("desk", Frame { full_screen: true, ..frame(1., 2., 1000., 700.) });
        write(&file, &saved);
        assert_eq!(read(&file), saved);
        let json = std::fs::read_to_string(&file).unwrap();
        assert!(json.contains("\"fullScreen\": true"), "{json}");
        std::fs::write(&file, "{ not json").unwrap();
        assert_eq!(read(&file), Saved::default());
        let _ = std::fs::remove_dir_all(dir);
    }
}
