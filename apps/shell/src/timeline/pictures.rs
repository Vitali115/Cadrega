//! Pictures of each chat's native timeline (docs/shell.md, "The timeline: pictures for the
//! Panoramica"). GPUI cannot scale an element, and the Panoramica scales a chat's column; so,
//! as the web build's moveset shows a view transition's picture, each chat keeps a picture of
//! its timeline, shown at the column's scale while it is scaled, and the live timeline takes
//! its place again when the column is back at home.
//!
//! A picture is the timeline's own drawing (no ground, nothing over it), drawn again alone by
//! GPUI after a frame into a texture kept on the GPU (vendor/CADREGA.md, "pictures of a part of
//! the frame") and drawn by Metal in the frame like the list itself, so the two never reach the
//! screen apart; taken when the chat has been still for a moment and drew something
//! else since its last one, so opening the Panoramica finds it ready. What each chat drew is
//! known by a fingerprint of the frame's primitives: the one on screen, and the one of the
//! picture (which draws a page an agent showed by its still, where the screen has its page).
//! A chat not in front keeps its last picture.
//!
//! A book is keyed by what names a chat where it is kept: the window's by `ChatKey` (a chat of
//! this Mac's and a paired Computer's with the same id are two), a side chat's by its id. Each
//! entry belongs to the timeline entity that drew it (`owner`, `NativeTimeline::serial`): a
//! picture the GPU finishes for another owner, or for an entry gone, is refused (and released by
//! the caller), never recreating the entry: a Computer forgotten and paired again never shows a
//! picture of its earlier reader.
use gpui::PictureDone;
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// Still this long after it last drew something new, a chat's timeline is pictured.
pub const STILL: Duration = Duration::from_millis(450);
/// The Panoramica opening waits at most this long for a picture it needs (a crossing: `CROSS_WAIT`).
pub const WAIT: Duration = Duration::from_millis(300);
/// A chat crossing into the Panoramica with no picture at all waits at most this long, out of
/// sight, for its first one: laid out and measured meanwhile, it goes on the moment the picture
/// comes. A chat with any picture never waits: its last one shows until the new one replaces it.
pub const CROSS_WAIT: Duration = Duration::from_millis(150);
/// At most this many chats keep a picture.
pub const KEPT: usize = 6;
/// A picture asked and not come back after this long is asked again.
const LOST: Duration = Duration::from_millis(1000);
/// While the Panoramica rests, a picture of the chat in front is taken again at most this often;
/// while a turn runs in it (it streams, its marks turn), this often, so what it writes moves on
/// there as it does at home rather than four times a second.
const AGAIN: Duration = Duration::from_millis(250);
const AGAIN_RUNNING: Duration = Duration::from_millis(50);
/// And this often while it moves with no turn running in it (it waits for the chats it started:
/// its wait line, the rows that say what each does): ten pictures a second, where the resting
/// pace showed it four frames a second.
const AGAIN_MOVING: Duration = Duration::from_millis(100);
/// A picture taken this lately stands for a chat that goes on drawing something new (it
/// streams): the Panoramica waiting for "a picture of what it draws" never had one of a chat
/// that writes, and waited its whole `WAIT` at every opening.
pub const FRESH: Duration = Duration::from_millis(120);
/// How far a picture's size may be from the one asked and still stand for it: the column's home
/// as the Panoramica lays it out and as the chat had it on screen differ by a rounding (1099
/// against 1100); a picture taken again for that cost the Panoramica its wait at every opening.
const FITS: f32 = 2.;

/// What a picture stands for: the fingerprint of its own drawing, the screen's at the frame it
/// was taken (when on screen), the timeline's size it was taken at (logical pixels).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Held {
    pub picture: u64,
    pub screen: Option<u64>,
    pub size: (f32, f32),
}

impl Held {
    pub fn fits(&self, size: (f32, f32)) -> bool {
        (self.size.0 - size.0).abs() <= FITS && (self.size.1 - size.1).abs() <= FITS
    }
}

/// What a book is keyed by: a chat as the book's owner names it, and how a log line says it.
pub trait BookKey: Clone + Eq + std::hash::Hash + Send + 'static {
    fn label(&self) -> String;
}

impl BookKey for String {
    fn label(&self) -> String {
        self.clone()
    }
}

impl BookKey for crate::front::ChatKey {
    fn label(&self) -> String {
        self.text()
    }
}

/// A picture the GPU has finished, kept there: of a chat, drawn by a timeline (`owner`), for
/// the request `ticket` (`Book::drawn`).
pub struct Arrived<K = String> {
    pub chat: K,
    pub owner: u64,
    pub ticket: u64,
    pub held: Held,
    pub picture: Option<gpui::KeptPicture>,
}

/// What a chat last drew: on screen, or in a picture's drawing.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Drew {
    Screen(u64),
    Picture(u64),
}

#[derive(Default)]
pub struct Entry {
    /// The timeline entity that drew it (`NativeTimeline::serial`).
    pub owner: u64,
    /// What it last drew, and since when it has drawn the same on screen.
    pub drew: Option<Drew>,
    pub since: Option<Instant>,
    /// The picture it has.
    pub held: Option<Held>,
    /// Only for a local side chat handed between the camera and a live timeline.
    /// Shown until its replacement arrives, never counted as a current drawing.
    fallback: Option<Held>,
    /// A picture asked for, not back yet.
    pub asked: Option<Instant>,
    /// The last request's ticket: only its picture is taken (an earlier one coming back late
    /// would stand for an older drawing, at an older size).
    pub ticket: u64,
    /// When it was last shown or taken: the least recent goes past `KEPT`.
    pub used: Option<Instant>,
    /// When it was last drawn apart, to be looked at (the Panoramica at rest).
    pub checked: Option<Instant>,
    /// When the picture it has came back from the GPU.
    pub taken: Option<Instant>,
    /// Its last drawing apart showed something its picture did not: it moves (a wait line's
    /// marks, a row that says what a chat it started is doing), whether a turn runs in it or not.
    pub moving: bool,
}

/// How a hidden drawing of a chat's timeline is used: taken whatever it drew (`force`), or only
/// if it drew something its picture does not show.
#[derive(Clone, Copy, Debug)]
pub struct Take {
    pub force: bool,
}

pub struct Book<K: BookKey = String> {
    pub chats: HashMap<K, Entry>,
    send: futures::channel::mpsc::UnboundedSender<Arrived<K>>,
    /// How many chats keep a picture.
    kept: usize,
    /// In a side book the visible panel wins over a retiring panel and late arrivals.
    panel: Option<Vec<K>>,
    /// The last ticket given to a request, across all its chats (never given twice).
    tickets: u64,
    /// CADREGA_PICTURE_LOG=1: what is pictured, shown and waited for, frame by frame.
    pub log: bool,
}

impl<K: BookKey> Book<K> {
    pub fn new(send: futures::channel::mpsc::UnboundedSender<Arrived<K>>) -> Self {
        Book { chats: HashMap::new(), send, kept: KEPT, panel: None, tickets: 0, log: std::env::var_os("CADREGA_PICTURE_LOG").is_some() }
    }

    /// A book that keeps `kept` pictures (the side chats': side_pictures.rs).
    pub fn keeping(mut self, kept: usize) -> Self {
        self.kept = kept;
        self
    }

    /// The picture a chat has, if it has one, without counting as shown.
    pub fn held(&self, chat: &K) -> Option<Held> {
        self.chats.get(chat)?.held
    }

    /// Whether a chat has a picture at all, of whatever size or age (a crossing shows it at once).
    pub fn pictured(&self, chat: &K) -> bool {
        self.chats.get(chat).is_some_and(|e| e.held.is_some())
    }

    /// What a chat's timeline drew on screen this frame: true when it differs from before.
    pub fn seen(&mut self, chat: &K, owner: u64, fingerprint: u64, now: Instant) -> bool {
        let entry = self.entry(chat, owner);
        let changed = entry.drew != Some(Drew::Screen(fingerprint));
        if changed {
            entry.drew = Some(Drew::Screen(fingerprint));
            entry.since = Some(now);
        }
        changed
    }

    /// Whether the picture a chat has shows what it draws now, at `size`.
    pub fn current(&self, chat: &K, size: (f32, f32)) -> bool {
        let Some(entry) = self.chats.get(chat) else { return false };
        let Some(held) = entry.held.filter(|h| h.fits(size)) else { return false };
        match entry.drew {
            Some(Drew::Screen(f)) => held.screen == Some(f),
            Some(Drew::Picture(f)) => held.picture == f,
            None => true,
        }
    }

    /// Whether the Panoramica may open on the picture a chat has, at `size`: it shows what the
    /// chat draws, or was taken a moment ago of a chat that keeps drawing something new.
    pub fn ready(&self, chat: &K, size: (f32, f32), now: Instant) -> bool {
        self.current(chat, size) || self.chats.get(chat).is_some_and(|e| e.held.is_some_and(|h| h.fits(size)) && e.taken.is_some_and(|t| now.duration_since(t) < FRESH))
    }

    /// Whether a chat on screen at home is due a picture: still for a moment, drawing what its
    /// picture does not show, none on its way.
    pub fn due(&self, chat: &K, size: (f32, f32), now: Instant) -> bool {
        let Some(entry) = self.chats.get(chat) else { return false };
        let still = entry.since.is_some_and(|s| now.duration_since(s) >= STILL);
        still && !self.asking(chat, now) && !self.current(chat, size)
    }

    /// When a chat on screen will have been still long enough, if it is not yet.
    pub fn still_in(&self, chat: &K, now: Instant) -> Option<Duration> {
        let since = self.chats.get(chat)?.since?;
        STILL.checked_sub(now.duration_since(since)).filter(|d| !d.is_zero())
    }

    /// Whether a picture of the chat is on its way.
    pub fn asking(&self, chat: &K, now: Instant) -> bool {
        self.chats.get(chat).and_then(|e| e.asked).is_some_and(|a| now.duration_since(a) < LOST)
    }

    /// Whether the Panoramica at rest may look at the chat in front again (`running`: a turn runs
    /// in it).
    pub fn may_check(&self, chat: &K, now: Instant, running: bool) -> bool {
        // A chat that waits for the chats it started has no turn running, and its timeline
        // moves all the same: at the resting pace its wait line went four frames a second.
        let entry = self.chats.get(chat);
        let again = if running {
            AGAIN_RUNNING
        } else if entry.is_some_and(|e| e.moving) {
            AGAIN_MOVING
        } else {
            AGAIN
        };
        !self.asking(chat, now) && entry.and_then(|e| e.checked).is_none_or(|c| now.duration_since(c) >= again)
    }

    /// A hidden drawing of a chat's timeline, at `size`: what it drew noted (`on_screen`: the
    /// chat is on screen this frame too, and its picture then stands for what the screen drew),
    /// and if a picture is to be taken of it, what takes it.
    pub fn drawn(&mut self, chat: &K, owner: u64, fingerprint: u64, on_screen: bool, size: (f32, f32), take: Take, now: Instant) -> Option<PictureDone> {
        let ticket = self.tickets + 1;
        let entry = self.entry(chat, owner);
        entry.checked = Some(now);
        let screen = match entry.drew {
            Some(Drew::Screen(f)) if on_screen => Some(f),
            _ => None,
        };
        if !on_screen {
            entry.drew = Some(Drew::Picture(fingerprint));
        }
        if entry.held.is_some_and(|h| h.fits(size) && h.picture == fingerprint) {
            // The picture already shows it: it stands for what is on screen too.
            if let (Some(h), Some(s)) = (entry.held.as_mut(), screen) {
                h.screen = Some(s);
            }
            entry.used = Some(now);
            entry.moving = false;
            return None;
        }
        entry.moving = true;
        if !take.force && entry.asked.is_some_and(|a| now.duration_since(a) < LOST) {
            return None;
        }
        entry.asked = Some(now);
        entry.used = Some(now);
        entry.ticket = ticket;
        self.tickets = ticket;
        let held = Held { picture: fingerprint, screen, size };
        if self.log {
            eprintln!("picture {:.1} {}: asked at {:.0}×{:.0}{}", crate::timeline::native::epoch_ms(), chat.label(), size.0, size.1, if take.force { " (waited for)" } else { "" });
        }
        let send = self.send.clone();
        let chat = chat.clone();
        let log = self.log;
        Some(Box::new(move |picture: Option<gpui::KeptPicture>| {
            if log {
                eprintln!("picture {:.1} {}: drawn by the GPU ({})", crate::timeline::native::epoch_ms(), chat.label(), if picture.is_some() { "kept" } else { "none" });
            }
            let _ = send.unbounded_send(Arrived { chat, owner, ticket, held, picture });
        }))
    }

    /// A picture came back for the request `ticket`: held, unless a later one was asked since.
    /// The chats past `KEPT`, least recently used first, are returned to be let go.
    /// Refused (false, and nothing let go) when the chat has no entry of that owner any more, or
    /// a later request is on its way (its `asked` stays): the caller releases the picture.
    pub fn arrived(&mut self, chat: &K, owner: u64, ticket: u64, held: Held, ok: bool, now: Instant) -> (bool, Vec<K>) {
        let Some(entry) = self.chats.get_mut(chat).filter(|e| e.owner == owner && e.ticket == ticket) else { return (false, Vec::new()) };
        entry.asked = None;
        if !ok {
            return (false, Vec::new());
        }
        entry.held = Some(held);
        entry.fallback = None;
        entry.used = Some(now);
        entry.taken = Some(now);
        (true, self.trim())
    }

    fn trim(&mut self) -> Vec<K> {
        let mut kept: Vec<_> = self.chats.iter().filter(|(_, e)| e.held.is_some() || e.fallback.is_some())
            .map(|(c, e)| (c, (self.panel.as_ref().is_some_and(|p| p.contains(c)), e.used))).collect();
        kept.sort_by_key(|(_, priority)| std::cmp::Reverse(*priority));
        let gone: Vec<K> = kept.into_iter().skip(self.kept).map(|(c, _)| c.clone()).collect();
        for chat in &gone {
            if let Some(e) = self.chats.get_mut(chat) {
                e.held = None;
                e.fallback = None;
            }
        }
        gone
    }

    /// A chat's entry for a timeline: the one there if that timeline drew it, else a new one (what
    /// another timeline drew is not this one's).
    fn entry(&mut self, chat: &K, owner: u64) -> &mut Entry {
        let entry = self.chats.entry(chat.clone()).or_default();
        if entry.owner != owner {
            // Same side-chat key, different native drawer. Keep the last complete
            // texture for display but invalidate every outstanding capture ticket.
            let fallback = if self.panel.is_some() { entry.held.or(entry.fallback) } else { None };
            *entry = Entry { owner, fallback, ..Default::default() };
        }
        entry
    }

    /// The chats `gone` says no longer are (a Computer retired): their entries go, and what they
    /// held is returned to be let go.
    pub fn forget(&mut self, gone: impl Fn(&K) -> bool) -> Vec<K> {
        let out: Vec<K> = self.chats.keys().filter(|k| gone(k)).cloned().collect();
        for k in &out {
            self.chats.remove(k);
        }
        out
    }

    /// The picture a chat has, shown this frame.
    pub fn shown(&mut self, chat: &K, now: Instant) -> Option<Held> {
        let entry = self.chats.get_mut(chat)?;
        entry.used = Some(now);
        entry.held.or(entry.fallback)
    }
}

impl Book<String> {
    /// Configure only the local side camera. Returning home gives back spare slots
    /// immediately, even when the panel has no new captures to make.
    pub fn keep_panel(&mut self, kept: usize, visible: &[String]) -> Vec<String> {
        if self.panel.as_deref() != Some(visible) {
            self.panel = Some(visible.to_vec());
        }
        let shrink = kept < self.kept;
        self.kept = kept;
        if shrink { self.trim() } else { Vec::new() }
    }
}

/// The key a chat's picture has among the surfaces' pictures.
pub fn key(chat: &str) -> String {
    format!("timeline:{chat}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book() -> Book {
        Book::new(futures::channel::mpsc::unbounded().0)
    }

    /// The ticket of the last request for a chat (none: 0).
    fn ticket<K: BookKey>(b: &Book<K>, chat: &K) -> u64 {
        b.chats.get(chat).map_or(0, |e| e.ticket)
    }

    #[test]
    fn a_chat_still_and_changed_is_due_once() {
        let mut b = book();
        let t = Instant::now();
        assert!(b.seen(&"a".to_string(), 0, 1, t));
        assert!(!b.due(&"a".to_string(), (800., 600.), t + Duration::from_millis(100)));
        let later = t + STILL;
        assert!(b.due(&"a".to_string(), (800., 600.), later));
        assert!(b.drawn(&"a".to_string(), 0, 11, true, (800., 600.), Take { force: false }, later).is_some());
        // Asked: not due again until it is back.
        assert!(!b.due(&"a".to_string(), (800., 600.), later));
        let (held, gone) = b.arrived(&"a".to_string(), 0, ticket(&b, &"a".to_string()), Held { picture: 11, screen: Some(1), size: (800., 600.) }, true, later);
        assert!(held && gone.is_empty());
        assert!(b.current(&"a".to_string(), (800., 600.)));
        assert!(!b.current(&"a".to_string(), (700., 600.)));
        // Drawing the same on screen stays current; something new is not.
        assert!(!b.seen(&"a".to_string(), 0, 1, later));
        assert!(b.current(&"a".to_string(), (800., 600.)));
        assert!(b.seen(&"a".to_string(), 0, 2, later));
        assert!(!b.current(&"a".to_string(), (800., 600.)));
    }

    #[test]
    fn a_hidden_drawing_like_the_picture_takes_nothing() {
        let mut b = book();
        let t = Instant::now();
        b.chats.entry("a".into()).or_default().held = Some(Held { picture: 7, screen: None, size: (500., 400.) });
        assert!(b.drawn(&"a".to_string(), 0, 7, false, (500., 400.), Take { force: false }, t).is_none());
        assert!(b.current(&"a".to_string(), (500., 400.)));
        assert!(b.drawn(&"a".to_string(), 0, 8, false, (500., 400.), Take { force: false }, t).is_some());
        assert!(!b.current(&"a".to_string(), (500., 400.)));
    }

    #[test]
    fn a_chat_that_keeps_writing_is_ready_on_a_picture_just_taken() {
        let mut b = book();
        let t = Instant::now();
        // On screen it draws something new at every frame: no picture is ever of what it draws.
        b.seen(&"a".to_string(), 0, 1, t);
        assert!(b.drawn(&"a".to_string(), 0, 11, true, (500., 400.), Take { force: true }, t).is_some());
        b.seen(&"a".to_string(), 0, 2, t + Duration::from_millis(8));
        b.arrived(&"a".to_string(), 0, ticket(&b, &"a".to_string()), Held { picture: 11, screen: Some(1), size: (500., 400.) }, true, t + Duration::from_millis(12));
        assert!(!b.current(&"a".to_string(), (500., 400.)));
        // Just taken, it will do; not at another size, and not once it is old.
        assert!(b.ready(&"a".to_string(), (500., 400.), t + Duration::from_millis(20)));
        assert!(!b.ready(&"a".to_string(), (300., 400.), t + Duration::from_millis(20)));
        assert!(!b.ready(&"a".to_string(), (500., 400.), t + Duration::from_millis(12) + FRESH));
        // What it drew apart was not its picture: it moves, and is looked at again as a running
        // chat is; once a look finds its picture current, at the resting pace again.
        assert!(b.chats["a"].moving);
        assert!(b.may_check(&"a".to_string(), t + Duration::from_millis(1100), false));
        b.chats.get_mut("a").unwrap().checked = Some(t);
        assert!(!b.may_check(&"a".to_string(), t + AGAIN_RUNNING, false));
        assert!(b.may_check(&"a".to_string(), t + AGAIN_MOVING, false));
        assert!(b.may_check(&"a".to_string(), t + AGAIN_RUNNING, true));
        b.chats.get_mut("a").unwrap().asked = None;
        assert!(b.drawn(&"a".to_string(), 0, 11, false, (500., 400.), Take { force: false }, t + Duration::from_millis(60)).is_none());
        assert!(!b.chats["a"].moving);
        assert!(!b.may_check(&"a".to_string(), t + Duration::from_millis(60) + AGAIN_MOVING, false));
        // A chat at rest is ready on a picture of what it draws, however old.
        b.seen(&"b".to_string(), 0, 5, t);
        b.drawn(&"b".to_string(), 0, 55, true, (500., 400.), Take { force: false }, t);
        b.arrived(&"b".to_string(), 0, ticket(&b, &"b".to_string()), Held { picture: 55, screen: Some(5), size: (500., 400.) }, true, t);
        assert!(b.ready(&"b".to_string(), (500., 400.), t + Duration::from_secs(60)));
    }

    #[test]
    fn a_picture_is_its_drawers_and_never_brings_back_an_entry_gone() {
        let mut b: Book<crate::front::ChatKey> = Book::new(futures::channel::mpsc::unbounded().0);
        let t = Instant::now();
        let pin = crate::front::Pin::new(&"A".repeat(43)).unwrap();
        let here = crate::front::ChatKey::here("x").unwrap();
        let there = crate::front::ChatKey::new(crate::front::Computer::Paired(pin), "x").unwrap();
        let held = Held { picture: 3, screen: None, size: (500., 400.) };
        // Two chats of one id on two Computers are two entries.
        assert!(b.drawn(&here, 1, 3, false, (500., 400.), Take { force: true }, t).is_some());
        assert!(b.drawn(&there, 2, 3, false, (500., 400.), Take { force: true }, t).is_some());
        assert_eq!(b.chats.len(), 2);
        // The paired Computer retired: its entry goes, and its picture coming back is refused.
        assert_eq!(b.forget(|k| !k.computer().is_here()), vec![there.clone()]);
        assert!(!b.arrived(&there, 2, ticket(&b, &there), held, true, t).0);
        assert!(!b.chats.contains_key(&there), "a late picture recreates nothing");
        // Paired again, a new reader (another owner) draws it: the old reader's picture is refused.
        assert!(b.drawn(&there, 5, 4, false, (500., 400.), Take { force: true }, t).is_some());
        assert!(!b.arrived(&there, 2, ticket(&b, &there), held, true, t).0);
        assert!(b.held(&there).is_none());
        assert!(b.arrived(&there, 5, ticket(&b, &there), Held { picture: 4, ..held }, true, t).0);
        // This Mac's chat of the same id keeps its own.
        assert!(b.arrived(&here, 1, ticket(&b, &here), held, true, t).0);
    }

    /// A picture asked (A), then asked again before it came back (B, past `LOST` or forced):
    /// A coming back late is refused (its texture let go by the caller), B stays asked and
    /// nothing of A is held, even before B comes; B itself is then held.
    #[test]
    fn a_late_picture_of_an_earlier_request_never_stands_for_a_later_one() {
        let mut b = book();
        let a = "a".to_string();
        let t = Instant::now();
        let old = Held { picture: 1, screen: None, size: (400., 300.) };
        let new = Held { picture: 2, screen: None, size: (500., 300.) };
        assert!(b.drawn(&a, 7, 1, false, old.size, Take { force: true }, t).is_some());
        let first = ticket(&b, &a);
        let later = t + LOST + Duration::from_millis(10);
        assert!(b.drawn(&a, 7, 2, false, new.size, Take { force: false }, later).is_some(), "lost: asked again");
        let second = ticket(&b, &a);
        assert!(second > first);
        let (kept, gone) = b.arrived(&a, 7, first, old, true, later);
        assert!(!kept && gone.is_empty(), "refused: the caller releases it");
        assert!(b.held(&a).is_none() && b.asking(&a, later), "B still asked, nothing of A held");
        assert!(!b.ready(&a, old.size, later), "the Panoramica never opens on A's size");
        // A failed A coming back changes nothing either.
        assert!(!b.arrived(&a, 7, first, old, false, later).0);
        assert!(b.asking(&a, later));
        // B comes back: held.
        assert!(b.arrived(&a, 7, second, new, true, later).0);
        assert_eq!(b.held(&a), Some(new));
        assert!(!b.asking(&a, later));
    }
}
