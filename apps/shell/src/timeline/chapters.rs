//! Chapters (docs/shell.md, "Chapters"): the ruler at the left of a chat's timeline, a tick
//! for each chapter, as ChatGPT's and Claude's apps keep one. A chapter is a turn (a person's
//! message and its answer), named by its run. A message long enough opens a chapter by itself;
//! the person adds or takes out any turn from its actions (the pin) and saves a chapter from
//! its card (the bookmark), which then stays marked on the ruler. What they chose is kept in
//! the data folder's `chapters.json`, by chat.
//!
//! The ruler: ticks `PITCH` apart from the timeline's top; past its room it shows a window of
//! them that follows the chapter being read and scrolls under the fingers, fading at its ends. Under the pointer the ticks near it grow (as the Dock's icons do), and the
//! chapter's card comes beside it (sidebar/cards.rs, `Card::Chapter`).
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// A person's message this long, or of this many words, opens a chapter by itself; a shorter
/// one ("Sì", "ok, commita") only when the person adds it.
const MIN_CHARS: usize = 24;
const MIN_WORDS: usize = 4;

/// Whether a turn whose message says `text` is a chapter with no choice of the person's.
pub fn opens_by_itself(text: &str) -> bool {
    let text = text.trim();
    text.chars().count() >= MIN_CHARS || text.split_whitespace().count() >= MIN_WORDS
}

/// What the person chose in a chat, by run.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Marks {
    /// Turns made chapters by hand, and chapters taken out.
    pub added: Vec<String>,
    pub removed: Vec<String>,
    /// Chapters saved (the card's bookmark).
    pub saved: Vec<String>,
}

impl Marks {
    fn is_empty(&self) -> bool {
        self.added.is_empty() && self.removed.is_empty() && self.saved.is_empty()
    }
}

/// The chapters chosen in every chat, as `chapters.json` keeps them.
pub struct Store {
    path: Option<PathBuf>,
    chats: HashMap<String, Marks>,
    /// Moves at every change: what was made from the store is made again.
    pub revision: u64,
}

impl Store {
    /// The store of the data folder.
    pub fn load() -> Self {
        crate::core::data_dir().map_or_else(Self::none, |data| Self::at(data.join("chapters.json")))
    }

    pub fn at(path: PathBuf) -> Self {
        let chats = std::fs::read(&path).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
        Store { path: Some(path), chats, revision: 0 }
    }

    /// One that keeps nothing (the checks without a data folder).
    pub fn none() -> Self {
        Store { path: None, chats: HashMap::new(), revision: 0 }
    }

    /// Whether a chat's turn is a chapter: the person's choice, else its message's length.
    pub fn is_chapter(&self, chat: &str, run: &str, text: &str) -> bool {
        match self.chats.get(chat) {
            Some(m) if m.added.iter().any(|r| r == run) => true,
            Some(m) if m.removed.iter().any(|r| r == run) => false,
            _ => opens_by_itself(text),
        }
    }

    pub fn is_saved(&self, chat: &str, run: &str) -> bool {
        self.chats.get(chat).is_some_and(|m| m.saved.iter().any(|r| r == run))
    }

    /// The turn becomes a chapter if it was not, or stops being one; a choice that gives back
    /// what the message's length does is forgotten.
    pub fn toggle_chapter(&mut self, chat: &str, run: &str, text: &str) {
        let was = self.is_chapter(chat, run, text);
        let marks = self.chats.entry(chat.to_string()).or_default();
        marks.added.retain(|r| r != run);
        marks.removed.retain(|r| r != run);
        if was == opens_by_itself(text) {
            if was { marks.removed.push(run.to_string()) } else { marks.added.push(run.to_string()) }
        }
        self.changed(chat);
    }

    pub fn toggle_saved(&mut self, chat: &str, run: &str) {
        let marks = self.chats.entry(chat.to_string()).or_default();
        if marks.saved.iter().any(|r| r == run) {
            marks.saved.retain(|r| r != run);
        } else {
            marks.saved.push(run.to_string());
        }
        self.changed(chat);
    }

    fn changed(&mut self, chat: &str) {
        if self.chats.get(chat).is_some_and(Marks::is_empty) {
            self.chats.remove(chat);
        }
        self.revision += 1;
        if let Some(path) = &self.path
            && crate::core::window().is_none_or(|window| window.folder_unchanged())
        {
            write(path, &self.chats);
        }
    }
}

/// Written whole beside and moved in place, as window.json is.
fn write(path: &Path, chats: &HashMap<String, Marks>) {
    let Ok(json) = serde_json::to_vec_pretty(chats) else { return };
    let temporary = path.with_extension("json.tmp");
    let written = std::fs::create_dir_all(path.parent().unwrap_or(Path::new("."))).and_then(|_| std::fs::write(&temporary, json)).and_then(|_| std::fs::rename(&temporary, path));
    if let Err(e) = written {
        eprintln!("Shell: chapters not kept ({e})");
    }
}

// ── The ruler ────────────────────────────────────────────────────────────────────────────

/// Ticks this far apart.
pub const PITCH: f32 = 12.;
/// A tick's length at rest, the chapter being read's, a saved one's (with its dot).
pub const TICK: f32 = 8.;
pub const CURRENT: f32 = 12.;
pub const SAVED: f32 = 10.;
/// How much longer the tick under the pointer grows, and how far the growth reaches.
pub const REACH: f32 = 10.;
pub const SPREAD: f32 = 18.;
/// The ticks' left from the timeline's, and the width that takes the pointer from there.
pub const LEFT: f32 = 10.;
pub const ZONE: f32 = 30.;
/// Where the ruler starts under the timeline's top (the person asked it there, not centred),
/// the room kept under it, where its ticks fade when it scrolls, and the longest it gets: past
/// 25 chapters it shows a window of them rather than growing on.
pub const TOP: f32 = 28.;
pub const EDGE: f32 = 48.;
pub const FADE: f32 = 30.;
pub const MAX_ROOM: f32 = 25. * PITCH;
/// A chapter is being read once its top is this far under the view's top, or above it (in the
/// middle of a chat: `read_line` brings the line to the view's ends near the chat's).
pub const READ_LINE: f32 = 120.;
/// How fast the ruler's window glides to keep the chapter read in sight (ms to 63 %).
pub const GLIDE_MS: f64 = 70.;

/// How a tick is drawn.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Kind {
    Rest,
    Saved,
    /// The chapter being read.
    Current,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tick {
    pub index: usize,
    /// Its middle, from the timeline's top.
    pub y: f32,
    pub len: f32,
    pub alpha: f32,
    pub kind: Kind,
    /// Under the pointer (the nearest tick to it).
    pub hovered: bool,
}

/// How tall the ruler's window is in a timeline `height` tall.
fn room(height: f32) -> f32 {
    (height - TOP - EDGE).max(PITCH).min(MAX_ROOM)
}

/// The ruler's window, at the top: its top and bottom from the timeline's top.
fn window(height: f32) -> (f32, f32) {
    (TOP, TOP + room(height))
}

/// Where the ruler's ticks are for `n` chapters in a timeline `height` tall: the first tick's
/// middle at `top + PITCH / 2`, and how far it can scroll (0 when it fits).
pub fn frame(n: usize, height: f32) -> (f32, f32) {
    let span = n as f32 * PITCH;
    (TOP, (span - room(height)).max(0.))
}

/// The ruler's scroll kept in its range.
pub fn clamp(n: usize, height: f32, scroll: f32) -> f32 {
    scroll.clamp(0., frame(n, height).1)
}

/// The scroll that keeps chapter `current` in sight, `PITCH * 2` from the window's ends.
pub fn follow(n: usize, height: f32, scroll: f32, current: usize) -> f32 {
    let (_, max) = frame(n, height);
    if max <= 0. {
        return 0.;
    }
    let room = room(height);
    let at = current as f32 * PITCH;
    let (lo, hi) = (at - (room - 3. * PITCH), at - 2. * PITCH);
    scroll.clamp(lo.min(hi), hi.max(lo)).clamp(0., max)
}

/// The middle of chapter `i`'s tick, from the timeline's top.
pub fn tick_y(i: usize, n: usize, height: f32, scroll: f32) -> f32 {
    let (top, _) = frame(n, height);
    top + i as f32 * PITCH + PITCH / 2. - clamp(n, height, scroll)
}

/// The chapter whose tick is nearest a point of the ruler, if within half a pitch of its ends.
pub fn nearest(n: usize, height: f32, scroll: f32, y: f32) -> Option<usize> {
    if n == 0 {
        return None;
    }
    let first = tick_y(0, n, height, scroll);
    let i = ((y - first) / PITCH).round();
    (i >= -0.5 && i <= n as f32 - 0.5).then_some(i.clamp(0., (n - 1) as f32) as usize).filter(|&i| {
        let at = tick_y(i, n, height, scroll);
        (at - y).abs() <= PITCH && at >= 0. && at <= height
    })
}

/// The ticks to draw: those in the ruler's window, each at its length (the pointer's
/// growth on top of its kind's) and its fade.
pub fn ticks(saved: &[bool], current: Option<usize>, height: f32, scroll: f32, pointer: Option<f32>) -> Vec<Tick> {
    let n = saved.len();
    let (_, max) = frame(n, height);
    let hovered = pointer.and_then(|y| nearest(n, height, scroll, y));
    let (lo, hi) = window(height);
    (0..n)
        .filter_map(|i| {
            let y = tick_y(i, n, height, scroll);
            // Past the window's ends: not drawn; near them, fading while there is more beyond.
            if max > 0. && (y < lo - PITCH / 2. || y > hi + PITCH / 2.) {
                return None;
            }
            let mut alpha: f32 = 1.;
            if max > 0. {
                let s = clamp(n, height, scroll);
                if s > 0. {
                    alpha = alpha.min(((y - lo) / FADE).clamp(0., 1.));
                }
                if s < max {
                    alpha = alpha.min(((hi - y) / FADE).clamp(0., 1.));
                }
            }
            let kind = if Some(i) == current { Kind::Current } else if saved[i] { Kind::Saved } else { Kind::Rest };
            let base = match kind {
                Kind::Rest => TICK,
                Kind::Saved => SAVED,
                Kind::Current => CURRENT,
            };
            let grow = pointer.map_or(0., |p| REACH * (-((y - p) / SPREAD).powi(2)).exp());
            Some(Tick { index: i, y, len: base + grow, alpha, kind, hovered: Some(i) == hovered })
        })
        .filter(|t| t.alpha > 0.02)
        .collect()
}

/// The timeline's view as the ruler reads it: the list's scroll, its pull past an end, how far
/// it can scroll, the view's height, and whether it is at its end (list.rs `at_end`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct View {
    pub scroll: f32,
    pub over: f32,
    pub max: f32,
    pub viewport: f32,
    pub at_end: bool,
}

/// Where the read line is in the content: `READ_LINE` under the view's top in the middle of a
/// chat. Near its top the line comes up with the view, to the view's top at scroll 0 (nothing
/// is reached there but the first chapter, whatever lies within the first 120 points); over
/// the last view of it the line goes down to the view's bottom, reached at the end (every
/// chapter in sight is reached there, the last one is read). A fixed line never reached the
/// chapters of the last view: short turns at a chat's end, under the line when the scroll stops,
/// stayed unread however far one scrolled, and a jump to one of them lit the one before. The
/// line moves on as the view does, never back, with no jump.
pub fn read_line(view: View) -> f32 {
    let viewport = view.viewport.max(0.);
    let max = view.max.max(0.);
    let s = view.scroll.clamp(0., max);
    let into = if max <= 0. {
        viewport
    } else if max >= viewport {
        let line = READ_LINE.min(viewport);
        s.min(line) + (s - (max - (viewport - line))).max(0.)
    } else {
        viewport * s / max
    };
    s + view.over + into
}

/// The chapter being read, given each chapter's top in the content (None where its page is not
/// loaded) and the view: at the end the last loaded; else the last loaded whose top has reached
/// the read line (`read_line`); above the first loaded one, that one (what is ahead).
pub fn current(tops: &[Option<f32>], view: View) -> Option<usize> {
    if view.at_end && let Some(last) = tops.iter().rposition(Option::is_some) {
        return Some(last);
    }
    let line = read_line(view);
    tops.iter().rposition(|y| y.is_some_and(|y| y <= line)).or_else(|| tops.iter().position(Option::is_some))
}

/// The ruler's scroll a frame of `dt` ms on, gliding to `target` (`GLIDE_MS`), there within half
/// a point: the window follows the chapter read without jumping a whole run of ticks at once.
pub fn glide(scroll: f32, target: f32, dt: f64) -> f32 {
    if (target - scroll).abs() <= 0.5 {
        return target;
    }
    let k = 1. - (-(dt.clamp(0., 100.)) / GLIDE_MS).exp();
    scroll + (target - scroll) * k as f32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_answer_is_no_chapter_by_itself() {
        assert!(!opens_by_itself("Sì, riaprila"));
        assert!(!opens_by_itself("  ok  "));
        assert!(opens_by_itself("commita che è perfetta, grande"));
        assert!(opens_by_itself("fai il fix ora"));
    }

    #[test]
    fn a_choice_that_gives_back_the_default_is_forgotten() {
        let mut s = Store::none();
        let long = "un messaggio abbastanza lungo da essere un capitolo";
        assert!(s.is_chapter("c", "r1", long));
        s.toggle_chapter("c", "r1", long);
        assert!(!s.is_chapter("c", "r1", long));
        s.toggle_chapter("c", "r1", long);
        assert!(s.is_chapter("c", "r1", long));
        assert!(s.chats.is_empty());
        assert!(!s.is_chapter("c", "r2", "Sì"));
        s.toggle_chapter("c", "r2", "Sì");
        assert!(s.is_chapter("c", "r2", "Sì"));
        s.toggle_saved("c", "r2");
        assert!(s.is_saved("c", "r2"));
        s.toggle_saved("c", "r2");
        assert!(!s.is_saved("c", "r2"));
        assert_eq!(s.revision, 5);
    }

    #[test]
    fn the_store_is_kept_and_read_again() {
        let dir = std::env::temp_dir().join(format!("cadrega-chapters-{}", std::process::id()));
        let path = dir.join("chapters.json");
        let mut s = Store::at(path.clone());
        s.toggle_saved("c", "r");
        s.toggle_chapter("c", "q", "Sì");
        let again = Store::at(path);
        assert!(again.is_saved("c", "r") && again.is_chapter("c", "q", "Sì"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_few_chapters_sit_at_the_top_and_do_not_scroll() {
        let (top, max) = frame(3, 600.);
        assert_eq!((top, max), (TOP, 0.));
        assert_eq!(tick_y(0, 3, 600., 50.), TOP + 6.);
        let t = ticks(&[false, true, false], Some(2), 600., 0., None);
        assert_eq!(t.iter().map(|t| (t.kind, t.len)).collect::<Vec<_>>(), vec![(Kind::Rest, TICK), (Kind::Saved, SAVED), (Kind::Current, CURRENT)]);
        assert!(t.iter().all(|t| t.alpha == 1.));
    }

    #[test]
    fn many_chapters_scroll_fade_at_the_ends_and_follow_the_reading() {
        let n = 100;
        let (_, max) = frame(n, 600.);
        assert_eq!(max, n as f32 * PITCH - MAX_ROOM);
        // A window of 25 ticks from the top, however tall the timeline.
        let (lo, hi) = window(1200.);
        assert_eq!((lo, hi), (TOP, TOP + MAX_ROOM));
        let t = ticks(&vec![false; n], None, 600., 0., None);
        // At the top: nothing fades above, the bottom fades.
        assert_eq!(t[0].alpha, 1.);
        assert!(t.last().unwrap().alpha < 0.5);
        // Reading chapter 80: in sight, away from the ends.
        let s = follow(n, 600., 0., 80);
        let y = tick_y(80, n, 600., s);
        let (lo, hi) = window(600.);
        assert!(y >= lo + PITCH && y <= hi - PITCH, "{y}");
        assert_eq!(follow(n, 600., s, 80), s);
    }

    #[test]
    fn the_pointer_grows_the_ticks_near_it_and_finds_the_nearest() {
        let t = ticks(&[false; 5], None, 600., 0., Some(tick_y(2, 5, 600., 0.)));
        assert!(t[2].hovered && t[2].len == TICK + REACH);
        assert!(t[1].len > t[0].len && t[1].len < t[2].len);
        assert_eq!(nearest(5, 600., 0., tick_y(4, 5, 600., 0.) + 4.), Some(4));
        assert_eq!(nearest(5, 600., 0., 10.), None);
    }

    /// A view of a list `content` tall, `viewport` high, scrolled to `scroll`.
    fn view(content: f32, viewport: f32, scroll: f32) -> View {
        let max = (content - viewport).max(0.);
        View { scroll, over: 0., max, viewport, at_end: content - scroll - viewport < 24. }
    }

    #[test]
    fn the_chapter_read_is_the_last_reached() {
        let tops = [Some(26.), Some(500.), Some(900.)];
        assert_eq!(current(&tops, view(4000., 600., 0.)), Some(0));
        assert_eq!(current(&tops, view(4000., 600., 450.)), Some(1));
        assert_eq!(current(&tops, view(4000., 600., 800.)), Some(2));
        assert_eq!(current(&[Some(200.), Some(500.)], view(4000., 600., 0.)), Some(0));
        // Earlier pages not loaded: the reading is among the loaded ones.
        assert_eq!(current(&[None, None, Some(40.), Some(900.)], view(4000., 600., 0.)), Some(2));
        assert_eq!(current(&[], view(4000., 600., 0.)), None);
    }

    /// The bug: with a fixed line 120 under the view's top, the chapters of a chat's last view
    /// were never read. Here the last four turns are short and all lie in the last view: at the
    /// end the ruler lit the one before them, and the last never lit at all.
    #[test]
    fn the_last_chapters_are_read_on_the_way_to_the_end_and_the_last_at_the_end() {
        let (content, viewport) = (5000., 700.);
        let max = content - viewport;
        let tops = [Some(26.), Some(1500.), Some(3000.), Some(4380.), Some(4520.), Some(4660.), Some(4800.)];
        let fixed = |scroll: f32| tops.iter().rposition(|y| y.is_some_and(|y| y <= scroll + READ_LINE));
        assert_eq!(fixed(max), Some(3), "the fixed line stopped short of the last three");
        assert_eq!(current(&tops, view(content, viewport, max)), Some(6), "at the end, the last");
        // Each is read in turn over the last view, in order, none skipped.
        let mut seen = Vec::new();
        let mut last = 0;
        for k in 0..=2000 {
            let scroll = max * k as f32 / 2000.;
            let at = current(&tops, view(content, viewport, scroll)).unwrap();
            assert!(at >= last, "never back while going down: {at} after {last} at {scroll}");
            if at != last || seen.is_empty() {
                seen.push(at);
            }
            last = at;
        }
        assert_eq!(seen, vec![0, 1, 2, 3, 4, 5, 6]);
    }

    #[test]
    fn at_the_top_the_first_even_with_the_second_close_under_it() {
        let tops = [Some(26.), Some(90.), Some(1200.)];
        assert_eq!(current(&tops, view(4000., 600., 0.)), Some(0), "scroll 0: the first");
        // The line comes down with the view: the second is read once the view has moved on.
        assert_eq!(current(&tops, view(4000., 600., 50.)), Some(1));
        // Pulled down past the top: still the first.
        assert_eq!(current(&tops, View { over: -40., ..view(4000., 600., 0.) }), Some(0));
    }

    #[test]
    fn the_read_line_follows_the_view_with_no_jump() {
        for (content, viewport) in [(5000f32, 700f32), (900., 700.), (700., 700.), (300., 700.), (1400., 700.)] {
            let max = (content - viewport).max(0.);
            let mut last = f32::NEG_INFINITY;
            for k in 0..=1000 {
                let scroll = max * k as f32 / 1000.;
                let line = read_line(view(content, viewport, scroll));
                assert!(line >= last - 1e-3, "never back: {line} after {last} ({content}, {scroll})");
                if k > 0 {
                    // As fast as it must go to reach the view's bottom at the end, never faster:
                    // twice the view's step, more only over a chat barely taller than its view.
                    let slope = 1. + (viewport / max.max(1.)).max(1.);
                    assert!(line - last <= slope * max / 1000. + 1e-2, "a jump of {} at {scroll} ({content})", line - last);
                }
                last = line;
            }
            assert!((read_line(view(content, viewport, max)) - content.max(viewport)).abs() < 1e-2, "at the end, the view's bottom");
        }
        // In the middle, 120 under the view's top.
        assert_eq!(read_line(view(5000., 700., 2000.)), 2000. + READ_LINE);
        assert_eq!(read_line(view(5000., 700., 0.)), 0.);
    }

    #[test]
    fn many_chapters_the_window_glides_to_the_one_read_and_keeps_it_in_sight() {
        // A chat of 60 chapters scrolled from the top to the end: at every step the chapter
        // read is in the window, once it has glided there.
        let n = 60;
        let height = 600.;
        let tops: Vec<Option<f32>> = (0..n).map(|i| Some(26. + i as f32 * 400.)).collect();
        let content = 26. + n as f32 * 400. + 300.;
        let viewport = height;
        let max = content - viewport;
        let mut scroll_ruler = 0.;
        let (lo, hi) = window(height);
        for k in 0..=600 {
            let scroll = max * k as f32 / 600.;
            let at = current(&tops, view(content, viewport, scroll)).unwrap();
            let target = follow(n, height, scroll_ruler, at);
            // Some frames of 8 ms to glide.
            for _ in 0..12 {
                scroll_ruler = glide(scroll_ruler, target, 8.);
            }
            let y = tick_y(at, n, height, scroll_ruler);
            assert!(y >= lo && y <= hi, "chapter {at} at {y}, window {lo}..{hi}");
        }
        assert_eq!(current(&tops, view(content, viewport, max)), Some(n - 1));
        // A glide is no jump, and ends where it goes.
        assert!((glide(0., 100., 8.) - 100. * (1. - (-8f64 / GLIDE_MS).exp()) as f32).abs() < 1e-3);
        assert_eq!(glide(99.8, 100., 8.), 100.);
    }
}
