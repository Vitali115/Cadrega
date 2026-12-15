//! The native list's web islands (docs/shell.md, "The timeline: web islands"): a row's part the
//! list does not draw itself (a page an agent showed) is a page of its own, placed by the shell
//! in the list's flow at its frame, clipped to the timeline, moved as the list scrolls (the page
//! is never told the scroll), its height the page's to tell for the width it was laid out at
//! (a generation of its context).
//!
//! The pool is the web's visual gate (apps/renderer/src/visual/visualGate.ts) but for one rule.
//! Nothing changes while the reader moves the list (two fingers and their momentum, a key, the
//! scroll bar, the edge springing back: `List::stirred`); 150 ms after it stops, the blocks in
//! view go live, the three that show the most of themselves, and the others go back to what
//! stands in for them; a page the person used stays live (six at most, the oldest let go
//! first), out of sight too, so its state survives scrolling away and back. A page with no
//! still (one the agent is still writing, one nothing could measure) has nothing else to show
//! and is live in view beside those three.
//!
//! The one rule left out: the gate turns no page with a still live while the view follows a
//! streaming turn, because its live pages are frames in the timeline's own page and the follow
//! is that page scrolling. Here a live page is a surface of its own (an island), placed in the
//! frame's transaction as the list glides, exactly as when two fingers move it; and the still
//! stands until the page opened says it shows. So a stream followed is not the list moving: a
//! page shown while a turn runs is live, and takes a press, as soon as it is there, not once
//! the turn has ended.
//!
//! With no hand on the list the pool is then asked every frame of a turn, while blocks land
//! and the list catches up with them. So a page is let go only once it has been out of the
//! pool for those 150 ms: a block pushed past the view's end for a frame by what landed above
//! it keeps its page (under the reader's hand that changes nothing: a page scrolled away has
//! been out for as long as the list took to stop).
use super::layout::Rect;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use crate::surface_policy::{Unused, policy};

/// visualGate's `LIVE_LIMIT`, `PIN_LIMIT`, `SETTLE_MS`.
pub const LIVE_LIMIT: usize = 3;
pub const PIN_LIMIT: usize = 6;
/// visualGate's `MAX_LIVE` (gateRules.ts): at most eight pages live at once, whatever their
/// reason. Their sandboxed frames share a renderer process (seen 2026-11-17: one page holding
/// its thread silenced every island's), and Chromium keeps 16 WebGL contexts in a process.
pub const MAX_LIVE: usize = 8;
pub const SETTLE_MS: f64 = 150.;

/// A block in view this frame that may be an island: its record, its chat, its frame in the
/// window and what of it shows there (the timeline's clip), and whether its record names a
/// still for the list to draw in its place.
#[derive(Clone, Debug, PartialEq)]
pub struct Candidate {
    pub item: String,
    pub conversation: String,
    pub frame: Rect,
    pub clip: Rect,
    pub still: bool,
}

/// An island placed this frame.
#[derive(Clone, Debug, PartialEq)]
pub struct Slot {
    /// Its surface (`island:<record>`), and what it shows.
    pub id: String,
    pub conversation: String,
    pub item: String,
    /// Its frame, laid out in the list, in window points (its layout size), and what shows.
    pub frame: Rect,
    pub clip: Rect,
    /// The width its page is laid out at, and that layout's generation.
    pub generation: u64,
    /// Its page shows its part, painted; until then the list draws what stands in for it.
    pub shown: bool,
}

#[derive(Clone, Debug, Default)]
struct Island {
    conversation: String,
    width: f32,
    generation: u64,
    /// Its page is open (the window's `Pages` opened it for this timeline).
    open: bool,
    /// The person's: pinned in the window's `Pages`.
    pinned: bool,
    /// The page opened for it shows its part (`island.shown`), since it was opened.
    shown: bool,
}

static TIMELINES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

/// One timeline's pages an agent showed, as it sees them: which are in view and how much of
/// them shows, which it wants live (the three that show most, those with no still), what the
/// person pressed. It opens and closes nothing: the window's `Pages` does, for every timeline,
/// and tells it which of its pages are open (`slots`).
pub struct Islands {
    id: u64,
    islands: HashMap<String, Island>,
    /// The heights the pages told for their generation, by record (the list's blocks read them).
    pub heights: HashMap<String, f32>,
    /// What it wants live this frame, the most wanted first (pins are the window's).
    wanted: Vec<String>,
    /// The reader has left the list still for `SETTLE_MS` (nothing new while they move it).
    settled: bool,
    /// What the person did since `Pages` last looked: pages pressed (to wake, or used), and a
    /// press or a scroll at all.
    woken: Vec<String>,
    used: Vec<String>,
    acted: bool,
    /// A page of it is let go at a time to come (its 150 ms out of the pool): a frame then.
    due: bool,
    /// Its chat's list has no place this frame (`frame_unplaced`): its pages keep their places
    /// in the pool, none of them is one of this frame's islands.
    unplaced: bool,
    /// This frame's islands: its pages open and in view.
    pub slots: Vec<Slot>,
    /// This frame's blocks in view: a press on one not open wakes it (`wake`); the checks
    /// read them too (`NativeTimeline::visual_report`).
    pub seen: Vec<Candidate>,
}

impl Default for Islands {
    fn default() -> Self {
        Islands {
            id: TIMELINES.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            islands: HashMap::new(),
            heights: HashMap::new(),
            wanted: Vec::new(),
            settled: true,
            woken: Vec::new(),
            used: Vec::new(),
            acted: false,
            due: false,
            unplaced: false,
            slots: Vec::new(),
            seen: Vec::new(),
        }
    }
}

pub fn surface_id(item: &str) -> String {
    format!("island:{item}")
}

/**
 * The Widget panel viewer's live page (2026-11-17, Astra's fifth review): one of the window's
 * live widget pages, in `Pages` with the islands and with their cycle. Opened through the same
 * `Ledger`, by the same messages (`surface.open`, `surface.close`, `surface.closed`), its
 * identity the wire's generation; what differs is where its frame lives, in the overlay's page
 * (the helper gives that page its place once its own count leaves room too, and hears from it
 * that the frame is removed). Its place is taken from the moment it is asked and stays taken
 * until that end is confirmed, as a closed island's until its window is destroyed. Its slot's
 * `item` is the overlay layer it shows in.
 */
pub const VIEWER_SURFACE: &str = "viewer";
/// The timeline the viewer's page is held for in `Pages`: none, it shows over them all.
const VIEWER: u64 = u64::MAX;

/// A page in `Pages` by what it is for: a timeline's record, or the viewer's layer.
fn page_id(timeline: u64, item: &str) -> String {
    if timeline == VIEWER { VIEWER_SURFACE.to_string() } else { surface_id(item) }
}

fn area(r: &Rect) -> f32 {
    r.w.max(0.) * r.h.max(0.)
}

/// What shows of a page's frame in what its timeline shows (`seen`), cut on every side. A page
/// lies over everything the window draws (its layers are another process's, hosted over the
/// window's own), so nothing else cuts it: one cut only above and below spilled sideways out of
/// a column cut to less than its width (the floating card shrinking, a column the full view
/// leaves a part of). A frame wholly out of `seen` shows nothing (no width or no height), and is
/// no block in view (`Islands::frame`).
pub fn clipped(frame: Rect, seen: Rect) -> Rect {
    let (left, right) = (frame.x.max(seen.x), (frame.x + frame.w).min(seen.x + seen.w));
    let (top, bottom) = (frame.y.max(seen.y), (frame.y + frame.h).min(seen.y + seen.h));
    Rect { x: left, y: top, w: (right - left).max(0.), h: (bottom - top).max(0.) }
}

impl Islands {
    /// The frame's blocks in view; `settled` when the reader has not moved the list for
    /// `SETTLE_MS` (a stream it follows does not count: native.rs asks `List::stirred`).
    pub fn frame(&mut self, candidates: &[Candidate], settled: bool, _now: f64) {
        for c in candidates {
            let island = self.islands.entry(c.item.clone()).or_default();
            island.conversation = c.conversation.clone();
            // Laid out at another width: a new generation, whose height its page tells again.
            if (island.width - c.frame.w).abs() > 0.5 {
                island.width = c.frame.w;
                island.generation += 1;
            }
        }
        // CADREGA_ISLAND_LIMIT: another live limit, for the checks (0: the stills alone).
        let limit = crate::switches::island_limit().and_then(|v| v.parse().ok()).unwrap_or(LIVE_LIMIT);
        let seen = || candidates.iter().filter(|c| area(&c.clip) > 0.);
        let mut ranked: Vec<&Candidate> = seen().filter(|c| c.still).collect();
        ranked.sort_by(|a, b| area(&b.clip).total_cmp(&area(&a.clip)));
        // Without a still a page has nothing else to show: live in view, beside the three.
        let bare = seen().filter(|c| !c.still);
        self.wanted = bare.chain(ranked.into_iter().take(limit)).map(|c| c.item.clone()).collect();
        self.settled = settled;
        self.unplaced = false;
        // What is neither open nor in view goes; its told height stays for its block.
        self.islands.retain(|item, i| i.open || i.pinned || candidates.iter().any(|c| c.item == *item));
        self.seen = seen().cloned().collect();
    }

    /// A frame in which `chat`, in front, has no place for its list (its column shows no
    /// timeline: the floating card closed over a tool in the full view, a column out of sight).
    /// What the last frame saw of another chat is let go: left as it was, the chat before's pages
    /// stayed this frame's islands, placed where they last were, over a page that is not theirs.
    /// What it saw of this chat stays (its pages keep their places in the pool while it is
    /// covered, and come back at once), but none is an island until a frame has a place for them.
    pub fn frame_unplaced(&mut self, chat: &str, now: f64) {
        if self.seen.iter().any(|c| c.conversation != chat) {
            self.frame(&[], true, now);
        }
        self.unplaced = true;
        self.slots.clear();
    }

    /// None of its pages shows this frame, though each keeps its place in the pool: the list
    /// draws what stands in for them (its column moves, fades or is scaled, where a page, which
    /// no opacity of the window's reaches, would lie whole over what crosses it). Those the
    /// frame may show are kept (`may`); the others, returned, are open still.
    pub fn show_only(&mut self, may: impl Fn(&Slot) -> bool) -> Vec<Slot> {
        let (shown, held) = std::mem::take(&mut self.slots).into_iter().partition(|s| may(s));
        self.slots = shown;
        held
    }

    /// Something a next frame does: a page of it let go once its 150 ms are over, or a press
    /// the window's `Pages` has not seen yet. A page it wants that waits for a place asks for no
    /// frame (2026-11-17, the third review: 120 frames in 120 with nothing changing): the place
    /// is freed in a frame of its own, or by the helper's word that a page is gone, which asks
    /// the window for one (shell.rs, `surface.closed`).
    pub fn waiting(&self) -> bool {
        self.due || !self.woken.is_empty()
    }

    /// A page told its height: taken for its present generation (the record, to lay out again).
    pub fn told(&mut self, surface: &str, generation: u64, height: f32) -> Option<String> {
        let item = surface.strip_prefix("island:")?;
        let island = self.islands.get(item)?;
        // A page that has drawn nothing yet has no height to give its block.
        if height <= 0. || island.generation != generation || self.heights.get(item) == Some(&height) {
            return None;
        }
        self.heights.insert(item.to_string(), height);
        Some(item.to_string())
    }

    /// A page shows its part, painted (`island.shown`): what stood in for it goes.
    pub fn shown(&mut self, surface: &str) -> bool {
        let Some(island) = surface.strip_prefix("island:").and_then(|item| self.islands.get_mut(item)) else { return false };
        let was = std::mem::replace(&mut island.shown, island.open);
        was != island.shown
    }

    /// The person acted in this timeline (a press, a scroll): its pages come first.
    pub fn acted(&mut self) {
        self.acted = true;
    }

    /// The person used a page (a press on it): kept live, out of sight too (`Pages` pins it).
    pub fn used(&mut self, surface: &str) {
        let Some(item) = surface.strip_prefix("island:") else { return };
        self.acted = true;
        self.used.push(item.to_string());
    }

    /// The block in view under a window point whose page is not open (its still shows): a
    /// press there wakes it.
    pub fn sleeping_at(&self, x: f32, y: f32) -> Option<String> {
        let c = self.seen.iter().find(|c| x >= c.clip.x && x < c.clip.x + c.clip.w && y >= c.clip.y && y < c.clip.y + c.clip.h)?;
        (!self.islands.get(&c.item).is_some_and(|i| i.open)).then(|| c.item.clone())
    }

    /// The person pressed a page that is not live (2026-11-17, the owner: "li vedo, sono
    /// immagini, ma non sono cliccabili"): `Pages` makes it live before anything else and keeps
    /// it as one used. The press only wakes it: the page was not there to take it.
    pub fn wake(&mut self, item: &str) {
        self.acted = true;
        self.woken.push(item.to_string());
    }

    /// The island under a window point, of those placed this frame.
    pub fn at(&self, x: f32, y: f32) -> Option<&Slot> {
        self.slots.iter().find(|s| x >= s.clip.x && x < s.clip.x + s.clip.w && y >= s.clip.y && y < s.clip.y + s.clip.h)
    }
}

/// What opens and closes the window's pages: the shell's surfaces (shell/timeline.rs), a list
/// in the tests. `has` says whether a page is really there (a page gone, or every page with a
/// helper that went, frees its place).
pub trait Ledger {
    fn placed(&self, _id: &str) -> bool { false }
    fn received_text(&self, _id: &str) -> bool { false }
    fn has(&self, id: &str) -> bool;
    /// Opens a page for a slot; false if it could not be (no helper).
    fn open(&mut self, slot: &Slot) -> bool;
    fn close(&mut self, id: &str);
    /// Pages closed that are not gone yet: the helper has not said their windows are destroyed
    /// (2026-11-17, the third review: a close waiting behind its page's own work let eight new
    /// pages open beside it). Their places are not free.
    fn closing(&self) -> usize {
        0
    }
}

/// A page open, the timeline it is open for, and since when it is not wanted there.
struct Page {
    timeline: u64,
    item: String,
    out_since: Option<Instant>,
}

struct Pin {
    page: String,
    timeline: u64,
    item: String,
    chat: String,
    unused: Unused,
}

pub struct PinFrame<'a> {
    pub now: Instant,
    pub front: Option<&'a str>,
    pub side: Option<&'a str>,
    pub focused: Option<&'a str>,
}

/**
 * The window's pages an agent showed (2026-11-17, the second review of widget-vivi): the one
 * owner of them, the only code that opens and closes one. Every timeline the window shows (the
 * chat in front's, the side chat in sight) says what it wants; this decides, closes first, then
 * opens, and its count is the pages it has open, which are the surfaces there: at most
 * `MAX_LIVE` live and `PIN_LIMIT` pinned in all, at every instant, because their frames share a
 * renderer process, which keeps 16 WebGL contexts at most. A place freed by a close is taken
 * again only once the helper says the page is gone (`Ledger::closing`). A timeline asks for a
 * place and gets one or waits, asking for no frame meanwhile. The order is the window's, not
 * timeline by timeline (the third review): the Widget panel viewer's page (`VIEWER_SURFACE`,
 * over everything), what the person pressed this frame, then the
 * person's pages in view, then what the timelines want (all in view), then the person's pages
 * out of view; within each, the timeline the person last acted in first. A disappearing
 * timeline releases its ordinary pages. Each pin belongs to its chat for pinAway after leaving
 * the front. A pin whose page received text keeps its place under the original live and pin
 * limits for the life of that document.
 */
#[derive(Default)]
pub struct Pages {
    open: HashMap<String, Page>,
    /// Pages the person used, oldest first, each with its owning chat.
    pins: Vec<Pin>,
    /// The timeline the person last acted in.
    first: Option<u64>,
    /// The Widget panel's viewer shows over the window: the overlay layer it shows in (the
    /// overlay's `widget` layer), set by the shell every frame. Its live page
    /// (`VIEWER_SURFACE`) comes first of all: what the person opened last, over everything.
    pub viewer: Option<u64>,
    /// A gallery's physical host (including its generation). The fullscreen
    /// layer takes precedence but both use the same single viewer slot.
    pub detail_host: Option<String>,
}

impl Pages {
    /// Pages open now: the timelines', and the viewer's (`viewer_open`).
    pub fn count(&self) -> usize {
        self.open.len()
    }

    /// Whether the viewer's live page is open: asked of the helper, which gives the overlay's
    /// page its frame once its own count leaves room too. One of `count()`.
    pub fn viewer_open(&self) -> bool {
        self.open.contains_key(VIEWER_SURFACE)
    }

    fn expire_pins(&mut self, frame: &PinFrame, ledger: &impl Ledger) -> (Option<Instant>, Vec<String>) {
        let mut next: Option<Instant> = None;
        let mut expired = Vec::new();
        self.pins.retain_mut(|p| {
            let visible_chat = [frame.front, frame.side].contains(&Some(p.chat.as_str()));
            let due = p.unused.deadline(visible_chat, frame.now, policy().pin_away);
            let Some(due) = due else { return true };
            if frame.focused == Some(p.page.as_str()) || ledger.received_text(&p.page) { return true; }
            if due <= frame.now { expired.push(p.item.clone()); return false; }
            next = Some(next.map_or(due, |at| at.min(due)));
            true
        });
        (next, expired)
    }

    /// Without a display frame the last placements still stand. Release only an expired
    /// pin's unplaced page; only a real frame can award a freed slot or open a new page.
    pub fn between_frames(&mut self, frame: PinFrame, ledger: &mut impl Ledger) -> Option<Instant> {
        let (next, expired) = self.expire_pins(&frame, ledger);
        for item in expired {
            let id = surface_id(&item);
            if self.open.contains_key(&id) && !ledger.placed(&id) { self.close(&id, ledger); }
        }
        next
    }

    /// A frame of the window: the timelines shown, each having said what it wants (`Islands::
    /// frame`). Closes and opens through the ledger, fills slots and returns the next pin expiry.
    pub fn frame(&mut self, timelines: &mut [&mut Islands], frame: PinFrame, ledger: &mut impl Ledger) -> Option<Instant> {
        let now = frame.now;
        let present: Vec<u64> = timelines.iter().map(|t| t.id).collect();
        // A page no longer there (gone, its helper gone) is no place held.
        self.open.retain(|id, _| ledger.has(id));
        // A pin follows its chat's record even if a different timeline now hosts that chat.
        for pin in &mut self.pins {
            if let Some(host) = timelines.iter().find(|t| t.seen.iter().any(|c| c.conversation == pin.chat && c.item == pin.item)) {
                pin.timeline = host.id;
                if let Some(page) = self.open.get_mut(&pin.page) { page.timeline = host.id; }
            }
        }
        // An unmounted timeline releases its ordinary pages immediately. A pin still occupies
        // a place in the same bounded pool while its chat is within the return window.
        let gone: Vec<_> = self.open.iter().filter(|(id, p)| p.timeline != VIEWER && !present.contains(&p.timeline)
            && frame.focused != Some(id.as_str()) && !self.pins.iter().any(|pin| pin.item == p.item))
            .map(|(id, _)| id.clone()).collect();
        for id in gone { self.close(&id, ledger); }
        if self.first.is_some_and(|f| !present.contains(&f)) {
            self.first = None;
        }
        // What the person did: pins (the oldest in the window let go past the limit), presses
        // first, and the timeline they acted in.
        let mut woken: Vec<(u64, String)> = Vec::new();
        for t in timelines.iter_mut() {
            if std::mem::take(&mut t.acted) {
                self.first = Some(t.id);
            }
            for item in std::mem::take(&mut t.used) {
                self.pin(t, &item);
            }
            for item in std::mem::take(&mut t.woken) {
                self.pin(t, &item);
                woken.push((t.id, item));
            }
        }
        let (next, expired) = self.expire_pins(&frame, ledger);
        // What is wanted, the most first, at most `MAX_LIVE`: a page can be wanted only where it
        // can be open (in view, or open already).
        let order: Vec<usize> = {
            let mut order: Vec<usize> = (0..timelines.len()).collect();
            order.sort_by_key(|&i| if Some(timelines[i].id) == self.first { 0 } else { 1 });
            order
        };
        // The viewer's page comes first: the timelines share the other places.
        let viewer = self.viewer.map(|layer| layer.to_string()).or_else(|| self.detail_host.clone());
        let mut wanted: Vec<(u64, String)> = viewer.map(|key| (VIEWER, key)).into_iter().collect();
        let push = |entry: (u64, String), wanted: &mut Vec<(u64, String)>| {
            if wanted.len() < MAX_LIVE && !wanted.contains(&entry) {
                wanted.push(entry);
            }
        };
        if let Some(page) = frame.focused.and_then(|id| self.open.get(id)) {
            push((page.timeline, page.item.clone()), &mut wanted);
        }
        for entry in woken.iter().cloned() {
            push(entry, &mut wanted);
        }
        // As the web gate's `chooseLive`, for the window: the person's pages in view, what the
        // timelines want, then the person's pages out of view (theirs the most recent first),
        // each category for every timeline before the next.
        for category in 0..3 {
            for &i in &order {
                let t = &timelines[i];
                let in_view = |item: &String| t.seen.iter().any(|c| c.item == *item);
                // Nothing new while the reader moves the list: what is open stays as it is.
                let may = |item: &String| self.open.contains_key(&surface_id(item)) || (t.settled && in_view(item));
                let pins = self.pins.iter().rev().filter(|pin| pin.timeline == t.id).map(|pin| &pin.item);
                let items: Vec<&String> = match category {
                    0 => pins.filter(|i| in_view(i)).collect(),
                    1 => t.wanted.iter().collect(),
                    _ => pins.filter(|i| !in_view(i)).collect(),
                };
                for item in items {
                    if may(item) {
                        push((t.id, item.clone()), &mut wanted);
                    }
                }
            }
        }
        for pin in self.pins.iter().rev().filter(|p| !present.contains(&p.timeline) && self.open.contains_key(&p.page)) {
            push((pin.timeline, pin.item.clone()), &mut wanted);
        }
        // Leaving: pages not wanted, after their 150 ms out (or at once when the room is wanted,
        // the oldest out first); a timeline whose reader moves its list keeps what it has open,
        // unless the room is wanted. The viewer's, once the viewer is gone or shows in another
        // layer, at once: nothing of it is seen any more.
        let waiting = wanted.iter().filter(|(t, item)| !self.open.contains_key(&page_id(*t, item))).count();
        let mut leaving: Vec<(String, Instant, bool)> = Vec::new();
        for (id, page) in self.open.iter_mut() {
            if wanted.iter().any(|(t, i)| *t == page.timeline && *i == page.item) {
                page.out_since = None;
                continue;
            }
            let since = *page.out_since.get_or_insert(now);
            let settled = timelines.iter().find(|t| t.id == page.timeline).is_none_or(|t| t.settled);
            leaving.push((id.clone(), since, page.timeline == VIEWER || expired.contains(&page.item) || (settled && now.duration_since(since) >= Duration::from_millis(SETTLE_MS as u64))));
        }
        leaving.sort_by(|a, b| a.1.cmp(&b.1));
        // The places there will be once every close is done.
        let mut room = MAX_LIVE.saturating_sub(self.open.len());
        for (id, _, due) in leaving {
            if due || room < waiting {
                self.close(&id, ledger);
                room += 1;
            }
        }
        // Opening, in order, only where a place is free now: a page closed holds its place until
        // the helper says it is gone (the viewer's until the overlay's page says its frame is
        // removed). The first that cannot open stops the rest: the viewer, first, waiting for a
        // place, keeps it from the islands.
        for (t, item) in &wanted {
            if self.open.contains_key(&page_id(*t, item)) {
                continue;
            }
            if self.open.len() + ledger.closing() >= MAX_LIVE {
                break;
            }
            if *t == VIEWER {
                let slot = Slot { id: VIEWER_SURFACE.to_string(), conversation: String::new(), item: item.clone(), frame: Rect::default(), clip: Rect::default(), generation: 0, shown: false };
                if ledger.open(&slot) {
                    self.open.insert(slot.id, Page { timeline: VIEWER, item: item.clone(), out_since: None });
                }
                continue;
            }
            let Some(timeline) = timelines.iter().find(|x| x.id == *t) else { continue };
            let Some(c) = timeline.seen.iter().find(|c| c.item == *item) else { continue };
            let island = timeline.islands.get(item).cloned().unwrap_or_default();
            let slot = Slot { id: surface_id(item), conversation: c.conversation.clone(), item: item.clone(), frame: c.frame, clip: c.clip, generation: island.generation, shown: false };
            if ledger.open(&slot) {
                self.open.insert(slot.id, Page { timeline: *t, item: item.clone(), out_since: None });
            }
        }
        // Each timeline hears which of its pages are open, which are pinned, and places those
        // in view.
        for t in timelines.iter_mut() {
            t.due = self.open.values().any(|p| p.timeline == t.id && p.out_since.is_some());
            let mine: Vec<String> = self.open.values().filter(|p| p.timeline == t.id).map(|p| p.item.clone()).collect();
            let pinned: Vec<String> = self.pins.iter().filter(|p| p.timeline == t.id).map(|p| p.item.clone()).collect();
            for item in mine.iter().chain(pinned.iter()) {
                t.islands.entry(item.clone()).or_default();
            }
            for (item, island) in t.islands.iter_mut() {
                island.open = mine.contains(item);
                island.pinned = pinned.contains(item);
                if !island.open {
                    island.shown = false;
                }
            }
            t.slots = t
                .seen
                .iter()
                .filter(|c| !t.unplaced && t.islands.get(&c.item).is_some_and(|i| i.open))
                .map(|c| {
                    let island = &t.islands[&c.item];
                    Slot { id: surface_id(&c.item), conversation: c.conversation.clone(), item: c.item.clone(), frame: c.frame, clip: c.clip, generation: island.generation, shown: island.shown }
                })
                .collect();
        }
        next
    }

    /// A page closes: it is no longer this owner's (its place is free once the helper says it
    /// is gone: `Ledger::closing`).
    fn close(&mut self, id: &str, ledger: &mut impl Ledger) {
        ledger.close(id);
        self.open.remove(id);
    }

    /// A page the person used, pinned; the oldest in the window past the limit unpinned.
    fn pin(&mut self, timeline: &Islands, item: &str) {
        let Some(island) = timeline.islands.get(item) else { return };
        self.pins.retain(|p| p.item != item);
        self.pins.push(Pin { page: surface_id(item), timeline: timeline.id, item: item.into(), chat: island.conversation.clone(), unused: Unused::default() });
        while self.pins.len() > PIN_LIMIT {
            self.pins.remove(0);
        }
    }
}

/// The diff card's hover preview: one island for the window (`island:diff`), a page as large as
/// the chat's column from the timeline's top, transparent, that runs the web card's own hover
/// intent, fetches and closing (WorkspaceDiffCard's `usePreview`) on what the list tells it: the
/// card the pointer is on and the file row it moved onto (a real move: what a scroll brings under
/// a still pointer is not one, though leaving a row so counts). It says where its preview shows
/// (`island.box`); the shell shows the page there, over the composer, and gives it the pointer
/// there. What only the list sees closes it: a scroll that moves the card, another chat, the
/// window losing the focus, and Escape, which the shell keeps from the page with the keyboard.
pub const DIFF_SURFACE: &str = "island:diff";

#[derive(Default)]
pub struct DiffPreview {
    /// The chat in front, and the card the pointer is on there (its run, its frame in the
    /// window) and the file row it moved onto (its path and frame).
    pub chat: String,
    pub card: Option<(String, Rect)>,
    pub row: Option<(String, Rect)>,
    /// The run of the card last pointed at: the preview's, while it shows.
    pub run: Option<String>,
    /// Closings the list saw, and Escapes, counted for the page.
    pub dismiss: u64,
    pub escape: u64,
    /// Counts the real moves onto a row the page should hear: onto another row, or the first on
    /// the same row since the preview closed (a closing by the page's own timers, a scroll, a
    /// resize, Revisione, Escape), which the web's hover hears again; never the content moving.
    pub moves: u64,
    armed: bool,
    /// Where the preview shows, in the page's points (none while closed or being highlighted).
    pub shown: Option<Rect>,
    /// The page's frame in the window, this frame (the shell's).
    pub page: Option<Rect>,
    /// The current front list actually shows part of a diff card.
    pub card_in_view: bool,
    /// The pointer is over the preview (it is the page's there).
    pub over: bool,
    /// The chat and the card's frame when it showed: either moving closes it, once.
    opened: Option<(String, Rect)>,
    closing: bool,
    /// The window had the focus last frame: losing it closes the preview (the page's `blur`).
    active: bool,
}

impl DiffPreview {
    /// Where the preview shows in the window.
    pub fn shown_in_window(&self) -> Option<Rect> {
        let (s, p) = (self.shown?, self.page?);
        Some(Rect { x: p.x + s.x, y: p.y + s.y, w: s.w, h: s.h })
    }

    pub fn at(&self, x: f32, y: f32) -> bool {
        self.shown_in_window().is_some_and(|r| x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)
    }

    /// The pointer moved (`real`) or the content moved under it: the card and row now under it.
    /// A row is taken only from a real move; one left either way is let go.
    pub fn pointed(&mut self, chat: &str, under: Option<(String, Rect, Option<(String, Rect)>)>, real: bool) -> bool {
        let before = (self.card.clone(), self.row.clone());
        self.chat = chat.to_string();
        match under {
            Some((run, card, row)) => {
                if real || self.card.as_ref().is_some_and(|(r, _)| *r == run) {
                    self.card = Some((run.clone(), card));
                    self.run = Some(run);
                } else {
                    self.card = None;
                }
                let same = |path: &str| self.row.as_ref().is_some_and(|(p, _)| p == path);
                self.row = match row {
                    Some((path, rect)) if real => {
                        if !same(&path) || self.armed {
                            self.moves += 1;
                            self.armed = false;
                        }
                        Some((path, rect))
                    }
                    Some((path, rect)) if same(&path) => Some((path, rect)),
                    _ => None,
                };
            }
            None => (self.card, self.row) = (None, None),
        }
        before != (self.card.clone(), self.row.clone())
    }

    /// Each frame: the chat in front, where the preview's card is now (none out of the list),
    /// whether the window has the focus. Returns whether a closing was counted.
    pub fn frame(&mut self, chat: &str, card: Option<Rect>, active: bool) -> bool {
        let blurred = std::mem::replace(&mut self.active, active) && !active;
        if self.shown.is_none() {
            // Closed: the next real move on the row is heard again.
            self.armed |= self.opened.is_some();
            (self.opened, self.closing) = (None, false);
            return false;
        }
        let Some((was_chat, was)) = &self.opened else {
            if let Some(card) = card {
                self.opened = Some((chat.to_string(), card));
            }
            return false;
        };
        let moved = card.is_none_or(|c| (c.x - was.x).abs() > 0.5 || (c.y - was.y).abs() > 0.5);
        if !self.closing && (was_chat != chat || moved || blurred) {
            self.closing = true;
            self.dismiss += 1;
            return true;
        }
        false
    }

    /// What the page is told, its rects in its own points.
    pub fn context(&self) -> Option<serde_json::Value> {
        let page = self.page?;
        let rel = |r: &Rect| [r.x - page.x, r.y - page.y, r.w, r.h];
        Some(serde_json::json!({
            "conversationId": self.chat,
            "card": self.card.as_ref().map(|(run, r)| serde_json::json!({ "runId": run, "rect": rel(r) })),
            "row": self.row.as_ref().map(|(path, r)| serde_json::json!({ "path": path, "rect": rel(r), "moves": self.moves })),
            "dismiss": self.dismiss,
            "escape": self.escape,
        }))
    }
}

/// A person's message edited in place: the real Composer in an island of its own
/// (`island:edit:<record>`, `/?surface=island&kind=edit`), where the bubble was, as wide as the row, its
/// height the page's to tell (`island.size`, by generation), pinned to the timeline's top while
/// the turn under it scrolls by, until the next message sent (the web's sticky track). The page
/// says where it shows with its menus (`island.box`) and when it closes (`island.closed`: sent,
/// Escape, a press outside it).
pub fn edit_surface(item: &str) -> String {
    format!("island:edit:{item}")
}

#[derive(Clone, Debug, Default)]
pub struct Edit {
    pub chat: String,
    pub item: String,
    /// The row's width and the column's (the page's `.leaf`, for its container queries), and
    /// the generation of the width its page lays it out at.
    pub width: f32,
    pub leaf: f32,
    pub generation: u64,
    /// The height its page told for that generation (`.user-turn.is-editing`).
    pub height: Option<f32>,
    /// Where it shows with its open menus, in its page's points.
    pub shown: Option<Rect>,
    /// Its frame in the window this frame (pinned) and what of the column it may show in.
    pub frame: Option<Rect>,
    pub clip: Option<Rect>,
}

impl Edit {
    pub fn new(chat: &str, item: &str) -> Self {
        Edit { chat: chat.into(), item: item.into(), ..Default::default() }
    }

    /// Laid out at a width: another generation, whose height its page tells again.
    pub fn width(&mut self, width: f32, leaf: f32) {
        if (self.width - width).abs() > 0.5 {
            self.width = width;
            self.generation += 1;
        }
        self.leaf = leaf;
    }

    /// The page told its height; taken for the present generation (true: lay its block out again).
    pub fn told(&mut self, generation: u64, height: f32) -> bool {
        if generation != self.generation || height <= 0. || self.height == Some(height) {
            return false;
        }
        self.height = Some(height);
        true
    }

    /// Where it shows with its menus, in the window.
    pub fn shown_in_window(&self) -> Option<Rect> {
        let (f, s, c) = (self.frame?, self.shown?, self.clip?);
        let r = Rect { x: f.x + s.x, y: f.y + s.y, w: s.w, h: s.h };
        let (top, bottom) = (r.y.max(c.y), (r.y + r.h).min(c.y + c.h));
        (bottom > top).then_some(Rect { x: r.x, y: top, w: r.w, h: bottom - top })
    }

    pub fn at(&self, x: f32, y: f32) -> bool {
        self.shown_in_window().is_some_and(|r| x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h)
    }
}

/// Where a message edited in place goes, in the view (0 at the timeline's top): its own place,
/// pinned at the top once that has scrolled past, and carried away by the next message sent
/// (`position: sticky; top: 0` in its track, which ends where the next send's begins).
pub fn pinned(own: f32, height: f32, track_end: f32) -> f32 {
    own.max(0.).min(track_end - height).max(own)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(item: &str, y: f32, h: f32, view: f32) -> Candidate {
        let frame = Rect { x: 0., y, w: 600., h };
        let top = y.max(0.);
        let bottom = (y + h).min(view);
        Candidate { item: item.into(), conversation: "c".into(), frame, clip: Rect { x: 0., y: top, w: 600., h: (bottom - top).max(0.) }, still: true }
    }

    /// A page with no still: one the agent is still writing.
    fn bare(item: &str, y: f32, h: f32, view: f32) -> Candidate {
        Candidate { still: false, ..c(item, y, h, view) }
    }

    fn live(islands: &Islands) -> Vec<&str> {
        islands.slots.iter().map(|s| s.item.as_str()).collect()
    }

    /// The surfaces as the window has them: what is open, at most how many at once, and how
    /// many closes there were (a fake of the shell's surfaces, shell/timeline.rs).
    #[derive(Default)]
    struct Open {
        received_text: bool,
        open: std::collections::HashSet<String>,
        most: usize,
        closes: usize,
    }
    impl Ledger for Open {
        fn received_text(&self, id: &str) -> bool { self.received_text && self.open.contains(id) }
        fn has(&self, id: &str) -> bool {
            self.open.contains(id)
        }
        fn open(&mut self, slot: &Slot) -> bool {
            self.open.insert(slot.id.clone());
            self.most = self.most.max(self.open.len());
            true
        }
        fn close(&mut self, id: &str) {
            self.open.remove(id);
            self.closes += 1;
        }
    }
    impl Pages {
        pub(crate) fn test_frame(&mut self, timelines: &mut [&mut Islands], ms: f64, ledger: &mut impl Ledger) {
            static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
            let now = *START.get_or_init(Instant::now) + Duration::from_secs_f64(ms / 1000.);
            self.frame(timelines, PinFrame { now, front: None, side: None, focused: None }, ledger);
        }
    }

    /// One frame of a window that shows one timeline.
    fn step(pages: &mut Pages, open: &mut Open, t: &mut Islands, blocks: &[Candidate], settled: bool, now: f64) {
        t.frame(blocks, settled, now);
        pages.test_frame(&mut [t], now, open);
        assert!(open.open.len() <= MAX_LIVE && pages.count() == open.open.len());
    }

    #[test]
    fn a_page_with_no_still_is_live_in_view_beside_the_three_that_show_most() {
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        // Three finished pages and, last and smallest, the one being written.
        let blocks = [c("a", 0., 200., 900.), c("b", 250., 200., 900.), c("d", 500., 200., 900.), bare("w", 750., 96., 900.)];
        step(&mut pages, &mut open, &mut islands, &blocks, false, 0.);
        assert!(islands.slots.is_empty(), "the reader's hand on the list: nothing changes, for it either");
        step(&mut pages, &mut open, &mut islands, &blocks, true, 150.);
        assert_eq!(live(&islands), ["a", "b", "d", "w"]);
        // Its call ended: the record names a still now, and it is ranked with the others. The
        // page stays the same one while it is among them; the one it outranks goes 150 ms on.
        let grown = [c("a", -150., 200., 900.), c("b", 100., 200., 900.), c("d", 350., 200., 900.), c("w", 600., 400., 900.)];
        step(&mut pages, &mut open, &mut islands, &grown, true, 200.);
        assert_eq!(live(&islands), ["a", "b", "d", "w"]);
        assert!(open.closes == 0 && islands.waiting());
        step(&mut pages, &mut open, &mut islands, &grown, true, 350.);
        assert_eq!(live(&islands), ["b", "d", "w"], "a shows 50 px of itself, the least");
        assert!(!open.open.contains("island:a") && open.closes == 1);
        assert!(!islands.waiting());
        // Out of sight it is no page at all, still or not.
        step(&mut pages, &mut open, &mut islands, &[bare("x", 950., 96., 900.)], true, 400.);
        assert!(islands.slots.is_empty());
    }

    #[test]
    fn a_page_shown_while_the_list_follows_a_stream_goes_live_as_it_comes_into_view() {
        // The list glides after a streaming turn: each frame the blocks are a little higher, and
        // the list is settled all along (no hand on it). The page the turn showed is live at
        // once, placed where the list has it frame after frame, the same page throughout.
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let mut t = 0.;
        for frame in 0..120 {
            t += 8.;
            let y = 700. - frame as f32 * 4.;
            step(&mut pages, &mut open, &mut islands, &[c("a", y, 200., 900.)], true, t);
            assert_eq!(live(&islands), ["a"], "frame {frame}");
            assert_eq!(islands.slots[0].frame.y, y);
        }
        assert_eq!(open.closes, 0, "never closed and opened again on the way");
        // The reader takes the list in hand: what is live stays, nothing new comes.
        let two = [c("a", 180., 200., 900.), c("b", 420., 200., 900.)];
        step(&mut pages, &mut open, &mut islands, &two, false, t + 8.);
        assert_eq!(live(&islands), ["a"]);
        step(&mut pages, &mut open, &mut islands, &two, true, t + 158.);
        assert_eq!(live(&islands), ["a", "b"]);
    }

    #[test]
    fn a_block_out_of_view_for_a_moment_keeps_its_page_and_one_scrolled_away_goes_as_the_list_settles() {
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        step(&mut pages, &mut open, &mut islands, &[bare("w", 800., 96., 900.)], true, 0.);
        assert_eq!(live(&islands), ["w"]);
        // What landed above pushes it past the view's end; the follow brings it back two frames
        // later. Not placed meanwhile, and never let go: the same page when it is back.
        step(&mut pages, &mut open, &mut islands, &[bare("w", 910., 96., 900.)], true, 8.);
        assert!(islands.slots.is_empty() && islands.waiting());
        step(&mut pages, &mut open, &mut islands, &[bare("w", 905., 96., 900.)], true, 16.);
        step(&mut pages, &mut open, &mut islands, &[bare("w", 760., 96., 900.)], true, 24.);
        assert_eq!(live(&islands), ["w"]);
        assert!(open.closes == 0 && !islands.waiting());
        // Under the reader's hand as before: scrolled out of view while the list moves, it goes
        // the moment the list has been still for 150 ms, not 150 ms after that.
        step(&mut pages, &mut open, &mut islands, &[bare("w", 400., 96., 900.)], false, 1000.);
        step(&mut pages, &mut open, &mut islands, &[], false, 1100.);
        step(&mut pages, &mut open, &mut islands, &[], false, 1200.);
        assert_eq!(open.closes, 0, "the list still moves");
        step(&mut pages, &mut open, &mut islands, &[], true, 1350.);
        assert!(open.open.is_empty() && open.closes == 1);
    }

    #[test]
    fn nothing_goes_live_while_the_list_moves_then_the_three_that_show_most() {
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let blocks = [c("a", 0., 200., 900.), c("b", 250., 200., 900.), c("d", 500., 200., 900.), c("e", 750., 400., 900.)];
        step(&mut pages, &mut open, &mut islands, &blocks, false, 0.);
        assert!(islands.slots.is_empty());
        step(&mut pages, &mut open, &mut islands, &blocks, true, 150.);
        assert_eq!(live(&islands), ["a", "b", "d"], "e shows 150 px of itself, the least");
    }

    #[test]
    fn a_page_used_stays_live_out_of_sight_and_a_height_is_its_generation_s() {
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        step(&mut pages, &mut open, &mut islands, &[c("a", 0., 200., 900.)], true, 0.);
        islands.used("island:a");
        step(&mut pages, &mut open, &mut islands, &[c("b", 0., 200., 900.)], true, 1000.);
        step(&mut pages, &mut open, &mut islands, &[c("b", 0., 200., 900.)], true, 2000.);
        assert!(open.closes == 0 && !islands.waiting(), "a is used: kept, out of sight");
        assert!(open.open.contains("island:a"));
        assert_eq!(islands.slots.len(), 1);
        assert_eq!(islands.told("island:b", 1, 188.), Some("b".into()));
        assert_eq!(islands.told("island:b", 0, 190.), None, "a report for a width it no longer has");
    }

    #[test]
    fn a_pin_is_its_chats_through_switches_and_focus_and_expires_once() {
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let now = Instant::now();
        let after = policy().pin_away;
        assert_eq!(after, Duration::from_secs(30 * 60));
        islands.frame(&[c("one", 0., 100., 300.)], true, 0.);
        islands.wake("one");
        let mut frame = |islands: &mut Islands, front: &str, at, focused| {
            pages.frame(&mut [islands], PinFrame { now: at, front: Some(front), side: None, focused }, &mut open)
        };
        assert_eq!(frame(&mut islands, "c", now, None), None);
        islands.frame(&[], true, 10.);
        assert_eq!(frame(&mut islands, "c", now + 3 * after, None), None, "the chat in front never expires");
        let left = now + 4 * after;
        assert_eq!(frame(&mut islands, "other", left, None), Some(left + after));
        assert_eq!(frame(&mut islands, "c", left + after / 2, None), None, "back in time");
        let left = left + after;
        assert_eq!(frame(&mut islands, "other", left, None), Some(left + after));
        assert_eq!(frame(&mut islands, "other", left + after, Some("island:one")), None);
        assert_eq!(frame(&mut islands, "other", left + after, None), None);
        assert_eq!(frame(&mut islands, "other", left + 2 * after, None), None);
        assert_eq!(open.closes, 1);
        assert!(open.open.is_empty());
        assert!(pages.pins.is_empty());
    }

    #[test]
    fn an_onscreen_side_chat_keeps_its_pin_until_the_side_chat_itself_leaves() {
        let (mut pages, mut ledger, mut side) = (Pages::default(), Open::default(), Islands::default());
        let start = Instant::now();
        let grace = policy().pin_away;
        let placement = |now, side| PinFrame { now, front:Some("main"), side, focused:None };
        side.frame(&[review_block("form")], true, 0.);
        side.wake("form");
        assert_eq!(pages.frame(&mut [&mut side], placement(start, Some("chat")), &mut ledger), None);
        side.frame(&[], true, 1.);
        let later = start + 4 * grace;
        assert_eq!(pages.frame(&mut [&mut side], placement(later, Some("chat")), &mut ledger), None);
        assert_eq!(pages.between_frames(placement(later + grace, Some("chat")), &mut ledger), None);
        assert!(ledger.open.contains("island:form"));
        let left = later + 2 * grace;
        assert_eq!(pages.frame(&mut [], placement(left, None), &mut ledger), Some(left + grace));
        assert_eq!(pages.between_frames(placement(left + grace, None), &mut ledger), None);
        assert_eq!(ledger.closes, 1);
    }

    #[test]
    fn a_press_on_a_still_wakes_its_page_at_once_and_keeps_it() {
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let block = |item: &str, y: f32| Candidate { item: item.into(), conversation: "c".into(), frame: Rect { x: 0., y, w: 400., h: 100. }, clip: Rect { x: 0., y, w: 400., h: 100. }, still: true };
        let view: Vec<Candidate> = ["a", "b", "c", "d"].iter().enumerate().map(|(i, item)| block(item, i as f32 * 120.)).collect();
        // The reader's hand on the list: nothing is live yet.
        step(&mut pages, &mut open, &mut islands, &view, false, 0.);
        assert!(islands.slots.is_empty());
        assert_eq!(islands.sleeping_at(10., 370.).as_deref(), Some("d"));
        islands.wake("d");
        step(&mut pages, &mut open, &mut islands, &view, false, 16.);
        assert_eq!(live(&islands), ["d"], "woken while the hand still moves the list");
        assert_eq!(islands.sleeping_at(10., 370.), None, "live, it is the page's own press now");
        // Settled: the three that show most and the one pressed, kept out of view too.
        step(&mut pages, &mut open, &mut islands, &view, true, 400.);
        assert_eq!(islands.slots.len(), 4);
        step(&mut pages, &mut open, &mut islands, &view[..1], true, 800.);
        step(&mut pages, &mut open, &mut islands, &view[..1], true, 1000.);
        assert!(open.open.contains("island:d"), "pressed, it stays live out of view");
        // Unmounting closes ordinary pages. The pin still belongs to its chat until expiry.
        pages.test_frame(&mut [], 1100., &mut open);
        assert_eq!(open.open.len(), 1);
        pages.test_frame(&mut [], 1_801_100., &mut open);
        assert!(open.open.is_empty() && pages.count() == 0);
    }

    #[test]
    fn at_most_eight_pages_are_live_the_oldest_used_let_go_first() {
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let block = |item: &str, y: f32| Candidate { item: item.into(), conversation: "c".into(), frame: Rect { x: 0., y, w: 400., h: 100. }, clip: Rect { x: 0., y, w: 400., h: 100. }, still: true };
        // Six pressed, then out of view; three new ones in view.
        let six: Vec<Candidate> = ["p1", "p2", "p3", "p4", "p5", "p6"].iter().enumerate().map(|(i, item)| block(item, i as f32 * 120.)).collect();
        for (i, b) in six.iter().enumerate() {
            islands.wake(&b.item);
            step(&mut pages, &mut open, &mut islands, &six, true, i as f32 as f64);
        }
        let view: Vec<Candidate> = ["a", "b", "c"].iter().enumerate().map(|(i, item)| block(item, i as f32 * 120.)).collect();
        step(&mut pages, &mut open, &mut islands, &view, true, 100.);
        step(&mut pages, &mut open, &mut islands, &view, true, 400.);
        assert_eq!(open.open.len(), MAX_LIVE, "{:?}", open.open);
        assert!(!open.open.contains("island:p1"), "the oldest pressed let go");
        assert!(open.open.contains("island:p6") && open.open.contains("island:a"));
        assert_eq!(open.most, MAX_LIVE, "never past the cap, not for a moment");
    }

    #[test]
    fn a_page_pressed_keeps_its_place_in_view_before_eight_without_a_still() {
        // The second review's R6, the shell's side: the person's page comes before every other.
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let mut view: Vec<Candidate> = (0..MAX_LIVE).map(|i| bare(&format!("b{i}"), i as f32 * 100., 90., 2000.)).collect();
        view.push(c("z", 900., 90., 2000.));
        step(&mut pages, &mut open, &mut islands, &view, true, 0.);
        assert!(!open.open.contains("island:z") && open.open.len() == MAX_LIVE);
        islands.wake("z");
        step(&mut pages, &mut open, &mut islands, &view, true, 16.);
        assert!(open.open.contains("island:z") && open.most == MAX_LIVE, "the place freed first, then opened");
        for now in [32., 200., 1000.] {
            step(&mut pages, &mut open, &mut islands, &view, true, now);
        }
        assert!(open.open.contains("island:z"), "pinned and in view: kept");
        assert_eq!(open.most, MAX_LIVE);
    }

    #[test]
    fn its_still_stands_until_the_page_opened_shows_its_part_each_time_it_opens() {
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let here = [c("a", 0., 200., 900.)];
        step(&mut pages, &mut open, &mut islands, &here, true, 0.);
        assert!(!islands.slots[0].shown, "opening: the list draws the still");
        assert!(islands.shown("island:a"));
        step(&mut pages, &mut open, &mut islands, &here, true, 8.);
        assert!(islands.slots[0].shown);
        // Out of the pool (out of sight, not used) and back: a new page, the still again.
        step(&mut pages, &mut open, &mut islands, &[], true, 16.);
        step(&mut pages, &mut open, &mut islands, &[], true, 166.);
        assert!(open.open.is_empty() && open.closes == 1);
        assert!(!islands.shown("island:b"), "no island of that record");
        step(&mut pages, &mut open, &mut islands, &here, true, 174.);
        assert!(!islands.slots[0].shown);
    }

    /// The surfaces with the helper's word that a page is gone still to come (`surface.closed`): a
    /// page closed holds its place, its window not destroyed yet, until `closing` is cleared.
    #[derive(Default)]
    struct Confirming {
        open: std::collections::HashSet<String>,
        closing: std::collections::HashSet<String>,
    }
    impl Ledger for Confirming {
        fn has(&self, id: &str) -> bool {
            self.open.contains(id)
        }
        fn open(&mut self, slot: &Slot) -> bool {
            self.open.insert(slot.id.clone());
            true
        }
        fn close(&mut self, id: &str) {
            if self.open.remove(id) {
                self.closing.insert(id.into());
            }
        }
        fn closing(&self) -> usize {
            self.closing.len()
        }
    }

    /// One frame; the window's live pages at that instant: open and closing, the viewer's page
    /// among them as an island is (its frame counted from its open to its confirmed end).
    fn live_now(pages: &mut Pages, surfaces: &mut Confirming, t: &mut Islands, blocks: &[Candidate], now: f64) -> usize {
        t.frame(blocks, true, now);
        pages.test_frame(&mut [t], now, surfaces);
        let live = surfaces.open.len() + surfaces.closing.len();
        assert!(live <= MAX_LIVE, "{live} live pages at {now} ms");
        live
    }

    #[test]
    fn the_viewer_takes_a_place_among_the_eight_and_gives_it_back() {
        // Astra's fourth review: eight islands live, then the Widget panel's viewer opens over the
        // window. Its live page takes a place in the first category: the last page of the
        // timeline closes at once, and the viewer's page opens only once the helper says that
        // page is gone; until then it shows the still. Closed, its place stays taken until the
        // overlay's page says its frame is removed (the fifth review), then it is free again.
        let (mut pages, mut surfaces, mut islands) = (Pages::default(), Confirming::default(), Islands::default());
        let eight: Vec<Candidate> = (0..MAX_LIVE).map(|i| bare(&format!("p{i}"), i as f32 * 100., 90., 900.)).collect();
        assert_eq!(live_now(&mut pages, &mut surfaces, &mut islands, &eight, 0.), MAX_LIVE);
        assert_eq!(pages.count(), MAX_LIVE);
        pages.viewer = Some(1);
        live_now(&mut pages, &mut surfaces, &mut islands, &eight, 16.);
        assert_eq!((pages.count(), surfaces.closing.len()), (MAX_LIVE - 1, 1), "one page closed at once for the viewer");
        assert!(!pages.viewer_open(), "its close not confirmed yet: the viewer shows the still");
        for now in [32., 48., 200., 400.] {
            live_now(&mut pages, &mut surfaces, &mut islands, &eight, now);
            assert!(!pages.viewer_open() && pages.count() == MAX_LIVE - 1, "nothing takes the place meanwhile");
        }
        // The helper's `surface.closed`.
        surfaces.closing.clear();
        live_now(&mut pages, &mut surfaces, &mut islands, &eight, 416.);
        assert!(pages.viewer_open() && surfaces.open.contains(VIEWER_SURFACE));
        for now in [432., 600., 900.] {
            assert_eq!(live_now(&mut pages, &mut surfaces, &mut islands, &eight, now), MAX_LIVE);
            assert_eq!(pages.count(), MAX_LIVE, "the timeline keeps seven while the viewer is live");
        }
        // The viewer closed: its page closes at once, and its place stays taken until the
        // overlay's page says its frame is removed.
        pages.viewer = None;
        live_now(&mut pages, &mut surfaces, &mut islands, &eight, 916.);
        assert!(!pages.viewer_open() && surfaces.closing.contains(VIEWER_SURFACE));
        for now in [932., 1000., 1400.] {
            live_now(&mut pages, &mut surfaces, &mut islands, &eight, now);
            assert_eq!(pages.count(), MAX_LIVE - 1, "the eighth island waits for the frame's end");
        }
        // The page's word, as the helper says it (`surface.closed`): the eighth comes back.
        surfaces.closing.clear();
        live_now(&mut pages, &mut surfaces, &mut islands, &eight, 1416.);
        assert_eq!((pages.count(), surfaces.open.len()), (MAX_LIVE, MAX_LIVE));
    }

    #[test]
    fn the_viewer_with_room_goes_live_at_once() {
        let (mut pages, mut surfaces, mut islands) = (Pages::default(), Confirming::default(), Islands::default());
        let three: Vec<Candidate> = (0..3).map(|i| bare(&format!("p{i}"), i as f32 * 100., 90., 900.)).collect();
        live_now(&mut pages, &mut surfaces, &mut islands, &three, 0.);
        pages.viewer = Some(1);
        live_now(&mut pages, &mut surfaces, &mut islands, &three, 16.);
        assert!(pages.viewer_open() && pages.count() == 4 && surfaces.closing.is_empty(), "no page closed when there is room");
    }

    #[test]
    fn a_gallery_detail_and_fullscreen_share_the_last_place_and_return_it() {
        let (mut pages, mut surfaces, mut islands) = (Pages::default(), Confirming::default(), Islands::default());
        let seven: Vec<_> = (0..MAX_LIVE - 1).map(|i| bare(&format!("p{i}"), i as f32 * 100., 90., 900.)).collect();
        pages.detail_host = Some("chat:new#4".into());
        assert_eq!(live_now(&mut pages, &mut surfaces, &mut islands, &seven, 0.), MAX_LIVE);
        assert_eq!(pages.open[VIEWER_SURFACE].item, "chat:new#4");
        for (i, (overlay, expected)) in [(Some(2), "2"), (None, "chat:new#4"), (None, "tab:a#7")].into_iter().enumerate() {
            if i == 2 { pages.detail_host = Some(expected.into()); }
            pages.viewer = overlay;
            let now = (i + 1) as f64 * 32.;
            live_now(&mut pages, &mut surfaces, &mut islands, &seven, now);
            assert!(!pages.viewer_open() && surfaces.closing.contains(VIEWER_SURFACE));
            surfaces.closing.clear();
            live_now(&mut pages, &mut surfaces, &mut islands, &seven, now + 16.);
            assert_eq!(pages.open[VIEWER_SURFACE].item, expected);
        }
        pages.detail_host = None;
        live_now(&mut pages, &mut surfaces, &mut islands, &seven, 144.);
        assert!(!pages.viewer_open() && surfaces.closing.contains(VIEWER_SURFACE));
    }

    #[test]
    fn the_viewer_in_another_layer_is_another_page_and_waits_for_the_first_ones_end() {
        // A viewer replaced by another (another overlay layer, the same surface id): the first
        // page closes, the second opens once a place is free; with eight live the second waits
        // for the first's end, never beside it.
        let (mut pages, mut surfaces, mut islands) = (Pages::default(), Confirming::default(), Islands::default());
        let seven: Vec<Candidate> = (0..MAX_LIVE - 1).map(|i| bare(&format!("p{i}"), i as f32 * 100., 90., 900.)).collect();
        pages.viewer = Some(1);
        assert_eq!(live_now(&mut pages, &mut surfaces, &mut islands, &seven, 0.), MAX_LIVE);
        assert!(pages.viewer_open());
        pages.viewer = Some(2);
        live_now(&mut pages, &mut surfaces, &mut islands, &seven, 16.);
        assert!(!pages.viewer_open() && surfaces.closing.contains(VIEWER_SURFACE), "the first frame not gone: the second waits");
        surfaces.closing.clear();
        live_now(&mut pages, &mut surfaces, &mut islands, &seven, 32.);
        assert!(pages.viewer_open() && pages.count() == MAX_LIVE);
    }

    // Astra's fifth review (review-tests/places-fifth.generated.rs, run on the real `Pages`),
    // ported. Adapted: `viewer` names the overlay layer (`Some(1)`) instead of a bool;
    // `viewer_live()` is `viewer_open()`; the viewer's page is one of `count()` and of the
    // ledger's pages (opened, closed and confirmed as an island is), so the counts with it live
    // are eight, the ledger opens nine pages in the second case, and the renderer's frame still
    // there in the third is the viewer's page in `closing`, not one more beside it.
    #[derive(Default)]
    struct LedgerFake {
        open: std::collections::HashSet<String>,
        closing: std::collections::HashSet<String>,
        opened: usize,
    }
    impl Ledger for LedgerFake {
        fn has(&self, id: &str) -> bool {
            self.open.contains(id)
        }
        fn open(&mut self, s: &Slot) -> bool {
            self.open.insert(s.id.clone());
            self.opened += 1;
            true
        }
        fn close(&mut self, id: &str) {
            self.open.remove(id);
            self.closing.insert(id.into());
        }
        fn closing(&self) -> usize {
            self.closing.len()
        }
    }
    fn review_frame(p: &mut Pages, l: &mut LedgerFake, t: &mut Islands, now: f64) {
        let blocks: Vec<_> = (0..8).map(|i| Candidate { item: format!("p{i}"), conversation: "chat".into(), frame: Rect { x: 0., y: 100. * i as f32, w: 100., h: 90. }, clip: Rect { x: 0., y: 100. * i as f32, w: 100., h: 90. }, still: false }).collect();
        t.frame(&blocks, true, now);
        p.test_frame(&mut [t], now, l);
        assert!(l.open.len() + l.closing.len() <= MAX_LIVE, "{} live at {now} ms", l.open.len() + l.closing.len());
    }

    #[test]
    fn review_viewer_cancelled_before_island_confirmation_never_mounts_later() {
        let (mut p, mut l, mut t) = (Pages::default(), LedgerFake::default(), Islands::default());
        review_frame(&mut p, &mut l, &mut t, 0.);
        p.viewer = Some(1);
        review_frame(&mut p, &mut l, &mut t, 16.);
        assert_eq!((p.count(), l.closing.len()), (7, 1));
        assert!(!p.viewer_open());
        p.viewer = None;
        review_frame(&mut p, &mut l, &mut t, 32.);
        assert!(!p.viewer_open());
        assert_eq!(p.count(), 7);
        l.closing.clear();
        review_frame(&mut p, &mut l, &mut t, 48.);
        assert!(!p.viewer_open());
        assert_eq!(p.count(), 8);
        assert!(!l.open.contains(VIEWER_SURFACE) && l.opened == 9, "the viewer's page never asked: eight islands and the eighth again");
    }

    #[test]
    fn review_viewer_switching_widgets_while_waiting_does_not_take_more_places() {
        let (mut p, mut l, mut t) = (Pages::default(), LedgerFake::default(), Islands::default());
        review_frame(&mut p, &mut l, &mut t, 0.);
        // Arrows in the viewer change its widget inside the overlay's page: the same layer.
        p.viewer = Some(1);
        for i in 1..60 {
            review_frame(&mut p, &mut l, &mut t, i as f64 * 16.);
            assert!(!p.viewer_open());
            assert_eq!((p.count(), l.closing.len()), (7, 1));
        }
        l.closing.clear();
        review_frame(&mut p, &mut l, &mut t, 1000.);
        assert!(p.viewer_open());
        assert_eq!(p.count(), 8);
        for i in 1..60 {
            review_frame(&mut p, &mut l, &mut t, 1000. + i as f64 * 16.);
            assert!(p.viewer_open());
            assert_eq!(p.count(), 8);
        }
        assert_eq!(l.opened, 9, "eight islands and the viewer's page once: nothing new for arrows in the viewer");
    }

    #[test]
    fn review_viewer_release_waits_for_actual_unmount() {
        let (mut p, mut l, mut t) = (Pages::default(), LedgerFake::default(), Islands::default());
        review_frame(&mut p, &mut l, &mut t, 0.);
        p.viewer = Some(1);
        review_frame(&mut p, &mut l, &mut t, 16.);
        l.closing.clear();
        review_frame(&mut p, &mut l, &mut t, 32.);
        assert!(p.viewer_open());
        // The viewer goes; its frame is still in the overlay's page (no word from it yet): that
        // frame is the viewer's page, closing.
        p.viewer = None;
        review_frame(&mut p, &mut l, &mut t, 48.);
        assert!(l.closing.contains(VIEWER_SURFACE));
        assert!(p.count() + l.closing.len() <= 8, "native owner reused a place still occupied in the overlay");
        for i in 1..30 {
            review_frame(&mut p, &mut l, &mut t, 48. + i as f64 * 16.);
            assert_eq!(p.count(), 7, "still taken while the frame is there");
        }
        // The page's word that its frame is removed, as the helper says it.
        l.closing.remove(VIEWER_SURFACE);
        review_frame(&mut p, &mut l, &mut t, 600.);
        assert_eq!(p.count(), 8);
    }

    #[test]
    fn a_page_gone_frees_its_place() {
        // Its layer went (its renderer gone, every page with a helper that went): the window's
        // count is the pages there, so the place is free at the next frame.
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let eight: Vec<Candidate> = (0..MAX_LIVE).map(|i| bare(&format!("p{i}"), i as f32 * 100., 90., 900.)).collect();
        step(&mut pages, &mut open, &mut islands, &eight, true, 0.);
        assert_eq!(pages.count(), MAX_LIVE);
        open.open.clear();
        let other: Vec<Candidate> = (0..MAX_LIVE).map(|i| bare(&format!("q{i}"), i as f32 * 100., 90., 900.)).collect();
        step(&mut pages, &mut open, &mut islands, &other, true, 16.);
        assert_eq!(islands.slots.len(), MAX_LIVE);
    }

    /// A page is cut to what its timeline shows on every side (2026-12-07, the swipe's leak): cut
    /// only above and below, one in a column cut to less than its width lay over what was beside
    /// it. Wholly out of what shows, it is no block in view, so no island.
    #[test]
    fn a_page_is_cut_on_every_side_and_one_wholly_out_is_no_island() {
        let seen = Rect { x: 100., y: 50., w: 400., h: 600. };
        // Inside: all of it.
        let inside = Rect { x: 120., y: 80., w: 300., h: 200. };
        assert_eq!(clipped(inside, seen), inside);
        // Over the left edge, the right one, both; over the top and the bottom.
        assert_eq!(clipped(Rect { x: 40., y: 80., w: 300., h: 200. }, seen), Rect { x: 100., y: 80., w: 240., h: 200. });
        assert_eq!(clipped(Rect { x: 320., y: 80., w: 300., h: 200. }, seen), Rect { x: 320., y: 80., w: 180., h: 200. });
        assert_eq!(clipped(Rect { x: 0., y: 80., w: 900., h: 200. }, seen), Rect { x: 100., y: 80., w: 400., h: 200. });
        assert_eq!(clipped(Rect { x: 120., y: 0., w: 300., h: 900. }, seen), Rect { x: 120., y: 50., w: 300., h: 600. });
        // Wholly aside, left and right, and above: nothing of it shows.
        for out in [Rect { x: -400., y: 80., w: 300., h: 200. }, Rect { x: 700., y: 80., w: 300., h: 200. }, Rect { x: 120., y: -400., w: 300., h: 200. }] {
            let clip = clipped(out, seen);
            assert_eq!(area(&clip), 0., "{out:?} shows {clip:?}");
            assert!(clip.w >= 0. && clip.h >= 0., "no size below nothing: {clip:?}");
        }
        // In the pool: the page cut sideways is an island with its cut, the one aside is none.
        let block = |item: &str, frame: Rect| Candidate { item: item.into(), conversation: "c".into(), frame, clip: clipped(frame, seen), still: true };
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let blocks = [block("cut", Rect { x: 320., y: 80., w: 300., h: 200. }), block("aside", Rect { x: 700., y: 80., w: 300., h: 200. })];
        step(&mut pages, &mut open, &mut islands, &blocks, true, 0.);
        assert_eq!(live(&islands), ["cut"]);
        assert_eq!(islands.slots[0].clip, Rect { x: 320., y: 80., w: 180., h: 200. });
        assert!(!open.open.contains("island:aside"), "a page out of sight is not opened");
        assert!(islands.at(510., 100.).is_none(), "no press reaches it past the cut");
    }

    /// The chat in front with no place for its list (its column shows no timeline): what the
    /// timeline last saw of the chat before goes, at once no island of this frame and its pages
    /// let go as the list settles. Left as it was, they stayed this frame's islands, placed where
    /// they last were, over the next chat's page.
    #[test]
    fn the_chat_before_s_pages_are_no_islands_of_a_chat_with_no_place() {
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let before = [Candidate { conversation: "before".into(), ..c("a", 100., 300., 800.) }];
        step(&mut pages, &mut open, &mut islands, &before, true, 0.);
        assert_eq!(live(&islands), ["a"]);
        islands.frame_unplaced("front", 16.);
        assert!(islands.slots.is_empty() && islands.seen.is_empty(), "nothing of the chat before is this frame's");
        pages.test_frame(&mut [&mut islands], 16., &mut open);
        assert!(islands.slots.is_empty());
        assert!(open.open.contains("island:a"), "out of the pool for less than its 150 ms: still open");
        islands.frame_unplaced("front", 16. + SETTLE_MS);
        pages.test_frame(&mut [&mut islands], 16. + SETTLE_MS, &mut open);
        assert!(open.open.is_empty() && islands.slots.is_empty(), "let go once out for 150 ms");
        assert!(!islands.waiting(), "and no frame asked for after that");
    }

    /// The same chat with no place for a while (covered, its card closed): its pages keep their
    /// places in the pool, none is an island meanwhile, and they are back, never opened again,
    /// with the first frame that has a place for them.
    #[test]
    fn a_chat_with_no_place_keeps_its_own_pages_open_and_places_none() {
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let blocks = [Candidate { conversation: "front".into(), ..c("a", 100., 300., 800.) }];
        step(&mut pages, &mut open, &mut islands, &blocks, true, 0.);
        assert_eq!(live(&islands), ["a"]);
        for n in 1..40 {
            let now = n as f64 * 16.;
            islands.frame_unplaced("front", now);
            assert!(islands.slots.is_empty(), "none placed by the timeline's own word");
            pages.test_frame(&mut [&mut islands], now, &mut open);
            assert!(islands.slots.is_empty(), "nor by the window's owner of pages");
            assert!(open.open.contains("island:a") && open.closes == 0, "its page keeps its place");
        }
        step(&mut pages, &mut open, &mut islands, &blocks, true, 700.);
        assert_eq!(live(&islands), ["a"]);
        assert_eq!((open.most, open.closes), (1, 0), "the same page, never closed nor opened again");
    }

    /// A frame that shows none of a timeline's pages (its column crosses, fades or is scaled):
    /// they are no islands of that frame, so the list draws what stands in for each, and every
    /// one keeps its place; the frame that shows them again has them as they were, shown.
    #[test]
    fn a_frame_that_shows_no_page_keeps_every_page_open_and_shown() {
        let (mut pages, mut open, mut islands) = (Pages::default(), Open::default(), Islands::default());
        let blocks = [c("a", 0., 300., 800.), c("b", 320., 300., 800.)];
        step(&mut pages, &mut open, &mut islands, &blocks, true, 0.);
        assert!(islands.shown("island:a") && islands.shown("island:b"));
        step(&mut pages, &mut open, &mut islands, &blocks, true, 16.);
        assert!(islands.slots.iter().all(|s| s.shown));
        // Only one of the two may show: the other is returned, open still.
        let held = islands.show_only(|s| s.item == "a");
        assert_eq!(live(&islands), ["a"]);
        assert_eq!(held.iter().map(|s| s.item.as_str()).collect::<Vec<_>>(), ["b"]);
        // None may: no island at all this frame, nothing under the pointer.
        step(&mut pages, &mut open, &mut islands, &blocks, true, 32.);
        let held = islands.show_only(|_| false);
        assert!(islands.slots.is_empty() && held.len() == 2);
        assert!(islands.at(10., 10.).is_none());
        assert_eq!((open.open.len(), open.closes), (2, 0), "both pages keep their places");
        // And back: the same pages, shown as they were, with no opening over a still again.
        step(&mut pages, &mut open, &mut islands, &blocks, true, 400.);
        assert_eq!(live(&islands).len(), 2);
        assert!(islands.slots.iter().all(|s| s.shown), "shown at once: no still, then page, again");
        assert_eq!((open.most, open.closes), (2, 0));
    }

    fn r(y: f32) -> Rect {
        Rect { x: 0., y, w: 600., h: 38. }
    }

    #[test]
    fn a_row_is_taken_from_a_real_move_and_let_go_when_the_content_moves_it_away() {
        let mut d = DiffPreview::default();
        let on = |path: &str, y: f32| Some(("run".to_string(), r(0.), Some((path.to_string(), r(y)))));
        assert!(d.pointed("c", on("a.rs", 100.), true));
        assert_eq!(d.row.as_ref().map(|r| r.0.as_str()), Some("a.rs"));
        // A scroll brings another row under the still pointer: the first is left, none taken.
        assert!(d.pointed("c", on("b.rs", 100.), false));
        assert!(d.row.is_none() && d.card.is_some());
        assert!(d.pointed("c", on("b.rs", 100.), true));
        assert_eq!(d.row.as_ref().map(|r| r.0.as_str()), Some("b.rs"));
        d.pointed("c", None, true);
        assert!(d.card.is_none() && d.row.is_none() && d.run.as_deref() == Some("run"), "its run stays the preview's");
    }

    #[test]
    fn a_move_on_the_same_row_is_heard_again_only_once_the_preview_closed() {
        let mut d = DiffPreview::default();
        let on = Some(("run".to_string(), r(0.), Some(("a.rs".to_string(), r(100.)))));
        d.pointed("c", on.clone(), true);
        let first = d.moves;
        d.pointed("c", on.clone(), true);
        assert_eq!(d.moves, first, "the same row: once");
        d.shown = Some(r(0.));
        d.frame("c", Some(r(0.)), true);
        d.pointed("c", on.clone(), true);
        assert_eq!(d.moves, first, "open on it");
        d.shown = None;
        d.frame("c", Some(r(0.)), true);
        d.pointed("c", on.clone(), false);
        assert_eq!(d.moves, first, "the content moving is no move");
        d.pointed("c", on, true);
        assert_eq!(d.moves, first + 1, "closed, then a real move: heard");
    }

    #[test]
    fn the_preview_closes_once_when_its_card_moves_another_chat_comes_or_the_window_lets_go() {
        let mut d = DiffPreview::default();
        d.shown = Some(r(0.));
        assert!(!d.frame("c", Some(r(200.)), true), "the card's place when it showed");
        assert!(!d.frame("c", Some(r(200.)), true));
        assert!(d.frame("c", Some(r(180.)), true), "scrolled");
        assert!(!d.frame("c", Some(r(160.)), true), "counted once");
        assert_eq!(d.dismiss, 1);
        d.shown = None;
        d.frame("c", None, true);
        d.shown = Some(r(0.));
        d.frame("c", Some(r(160.)), true);
        assert!(d.frame("c", Some(r(160.)), false), "the window lost the focus");
        assert_eq!(d.dismiss, 2);
        // A window that never had the focus shows it all the same (the page hears no blur).
        let mut d = DiffPreview { shown: Some(r(0.)), ..Default::default() };
        d.frame("c", Some(r(160.)), false);
        assert!(!d.frame("c", Some(r(160.)), false));
    }

    #[test]
    fn a_message_edited_pins_to_the_top_until_the_next_message_sent_takes_it_away() {
        // In view at 120: where it is.
        assert_eq!(pinned(120., 150., 900.), 120.);
        // Scrolled 200 past: at the top.
        assert_eq!(pinned(-200., 150., 900.), 0.);
        // The next send's top reaches it: carried up with it.
        assert_eq!(pinned(-200., 150., 100.), -50.);
        let mut e = Edit::new("c", "m");
        e.width(600., 640.);
        assert!(e.told(1, 180.));
        assert!(!e.told(0, 200.), "a height for a width it no longer has");
        e.width(500., 540.);
        assert!(!e.told(1, 200.));
    }

    // From the reviews of widget-vivi (GPT-6 Astra, 2026-11-17: review-tests/islands.review.rs,
    // budget-second.review.rs), as written there but for the window's one owner of its pages,
    // which the review asked for: each timeline says what it wants and `Pages::frame` opens
    // and closes for all of them at once, through a ledger of what is really open (`Open`, the
    // review's own `surfaces` set, which also keeps the most it ever held: `most`). Each test's
    // assertions are the review's, a few made stricter (the most at any instant, not only at the
    // end), but for control_handover's first one (below); how they are driven:
    // - w1, r1: `Pages::frame` after each timeline's frame, the count read from the ledger at
    //   every step (r1 cleared `closing` as side_prepare did: there is no such list now, nor
    //   that line in side_pictures.rs; the test's look at the source, `include_str!`, is gone
    //   with it);
    // - w2, r2: the two timelines go through one owner (no `share`, no budget to share); r2's
    //   side is still prepared alone first (side_pictures.rs) before the owner sees it;
    // - w2b: the twelve presses are on pages in view (a page opens only where it can be shown),
    //   then the view leaves them; what stays open is what is pinned;
    // - w3, r1b: hiding the side chat is a frame without it (side.rs no longer calls
    //   `release_all`, which is gone);
    // - r3: the timeline dropped is absent from the next frame;
    // - control_handover: the owner hands the places over in one frame, closing first: the side
    //   has its eight at once (the review asserted none at first, then eight a frame later, as
    //   two pools waited for each other); never nine;
    // - control_release_all: the first timeline leaving is a frame without it.
    fn review_block(name: &str) -> Candidate {
        let rect = Rect { x: 0., y: 0., w: 100., h: 24. };
        Candidate { item: name.into(), conversation: "chat".into(), frame: rect, clip: rect, still: false }
    }
    fn review_eight(prefix: &str) -> Vec<Candidate> {
        (0..MAX_LIVE)
            .map(|i| {
                let mut c = review_block(&format!("{prefix}{i}"));
                c.frame.y = i as f32 * 28.;
                c.clip = c.frame;
                c
            })
            .collect()
    }
    #[test]
    fn w1_single_timeline_does_not_exceed_eight_during_grace() {
        let (mut pages, mut surfaces, mut pool) = (Pages::default(), Open::default(), Islands::default());
        step(&mut pages, &mut surfaces, &mut pool, &review_eight("old"), true, 0.);
        step(&mut pages, &mut surfaces, &mut pool, &review_eight("new"), true, 16.);
        step(&mut pages, &mut surfaces, &mut pool, &review_eight("newer"), true, 32.);
        assert!(surfaces.most <= MAX_LIVE, "{} live frames at once", surfaces.most);
        assert!(surfaces.open.len() <= MAX_LIVE, "{} live frames (old frames still retained for 150ms): {:?}", surfaces.open.len(), surfaces.open);
    }
    #[test]
    fn w2_main_and_side_share_the_process_budget_of_eight() {
        let (mut pages, mut surfaces) = (Pages::default(), Open::default());
        let (mut main, mut side) = (Islands::default(), Islands::default());
        main.frame(&review_eight("main"), true, 0.);
        side.frame(&review_eight("side"), true, 0.);
        pages.test_frame(&mut [&mut main, &mut side], 0., &mut surfaces);
        assert!(main.slots.len() + side.slots.len() <= MAX_LIVE, "{} main + {} side = {}", main.slots.len(), side.slots.len(), main.slots.len() + side.slots.len());
        assert!(surfaces.most <= MAX_LIVE);
    }
    #[test]
    fn typed_widgets_still_give_way_at_the_original_pin_and_pool_limits() {
        for received_text in [false, true] {
            let mut ledger = Open { received_text, ..Default::default() };
            let (mut pages, mut timeline) = (Pages::default(), Islands::default());
            for n in 0..=PIN_LIMIT {
                let item = format!("form{n}");
                timeline.wake(&item);
                step(&mut pages, &mut ledger, &mut timeline, &[review_block(&item)], true, n as f64);
            }
            step(&mut pages, &mut ledger, &mut timeline, &[], true, 500.);
            let surviving = (1..=PIN_LIMIT).map(|n| format!("island:form{n}")).collect();
            assert_eq!(ledger.open, surviving, "the seventh pin displaces the oldest one");

            let full = review_eight("visible");
            step(&mut pages, &mut ledger, &mut timeline, &full, true, 600.);
            assert_eq!(ledger.open, full.iter().map(|c| surface_id(&c.item)).collect());
            assert_eq!(ledger.most, MAX_LIVE);
        }
    }

    #[test]
    fn w2b_main_and_side_do_not_keep_twelve_pinned_pages() {
        let (mut pages, mut surfaces) = (Pages::default(), Open::default());
        let (mut main, mut side) = (Islands::default(), Islands::default());
        let (mains, sides): (Vec<Candidate>, Vec<Candidate>) = ((0..PIN_LIMIT).map(|i| review_block(&format!("main{i}"))).collect(), (0..PIN_LIMIT).map(|i| review_block(&format!("side{i}"))).collect());
        for i in 0..PIN_LIMIT {
            main.wake(&format!("main{i}"));
            side.wake(&format!("side{i}"));
            main.frame(&mains, true, i as f64);
            side.frame(&sides, true, i as f64);
            pages.test_frame(&mut [&mut main, &mut side], i as f64, &mut surfaces);
        }
        main.frame(&[], true, 10.);
        side.frame(&[], true, 10.);
        pages.test_frame(&mut [&mut main, &mut side], 10., &mut surfaces);
        main.frame(&[], true, 200.);
        side.frame(&[], true, 200.);
        pages.test_frame(&mut [&mut main, &mut side], 200., &mut surfaces);
        let count = surfaces.open.len();
        assert!(count <= PIN_LIMIT, "{count} pages pinned across the two timelines");
        assert!(surfaces.most <= MAX_LIVE);
    }
    #[test]
    fn w3_closing_side_releases_its_offscreen_pin_at_its_chats_deadline() {
        let (mut pages, mut surfaces) = (Pages::default(), Open::default());
        let (mut main, mut side) = (Islands::default(), Islands::default());
        side.frame(&[review_block("pinned")], true, 0.);
        pages.test_frame(&mut [&mut main, &mut side], 0., &mut surfaces);
        side.used("island:pinned");
        side.frame(&[], true, 200.);
        pages.test_frame(&mut [&mut main, &mut side], 200., &mut surfaces);
        assert!(side.slots.is_empty() && surfaces.open.contains("island:pinned"), "pinned, out of view: still open");
        // The side chat hidden: a frame without it.
        pages.test_frame(&mut [&mut main], 216., &mut surfaces);
        assert!(surfaces.open.contains("island:pinned"));
        pages.test_frame(&mut [&mut main], 1_800_200., &mut surfaces);
        assert!(!surfaces.open.contains("island:pinned"), "side was hidden but closed nothing; still live: {:?}", surfaces.open);
    }
    #[test]
    fn the_timeline_the_person_last_acted_in_comes_first_in_the_window_budget() {
        let (mut pages, mut surfaces) = (Pages::default(), Open::default());
        let (mut main, mut side) = (Islands::default(), Islands::default());
        main.frame(&review_eight("main"), true, 0.);
        pages.test_frame(&mut [&mut main, &mut side], 0., &mut surfaces);
        assert_eq!(main.slots.len(), MAX_LIVE);
        // The person scrolls the side chat: it wants its pages and gets them, the main's closed
        // first, never nine open.
        side.acted();
        main.frame(&review_eight("main"), true, 16.);
        side.frame(&review_eight("side"), true, 16.);
        pages.test_frame(&mut [&mut main, &mut side], 16., &mut surfaces);
        assert_eq!(side.slots.len(), MAX_LIVE);
        assert_eq!(main.slots.len(), 0);
        assert!(surfaces.most <= MAX_LIVE);
    }
    #[test]
    fn r1_side_scroll_closes_old_surfaces_before_opening_new_ones() {
        let (mut pages, mut surfaces) = (Pages::default(), Open::default());
        let (mut main, mut side) = (Islands::default(), Islands::default());
        for (prefix, now) in [("old", 0.), ("new", 16.), ("last", 32.)] {
            main.frame(&[], true, now);
            side.frame(&review_eight(prefix), true, now);
            pages.test_frame(&mut [&mut main, &mut side], now, &mut surfaces);
            assert!(surfaces.open.len() <= MAX_LIVE);
        }
        assert!(surfaces.most <= MAX_LIVE, "{} actual surfaces open at once although the pool thinks only 8 are live", surfaces.most);
    }
    #[test]
    fn r1b_hiding_the_side_closes_even_the_surfaces_released_on_an_earlier_frame() {
        let (mut pages, mut surfaces) = (Pages::default(), Open::default());
        let (mut main, mut side) = (Islands::default(), Islands::default());
        for (prefix, now) in [("old", 0.), ("new", 16.)] {
            side.frame(&review_eight(prefix), true, now);
            pages.test_frame(&mut [&mut main, &mut side], now, &mut surfaces);
        }
        pages.test_frame(&mut [&mut main], 32., &mut surfaces);
        assert!(surfaces.open.is_empty(), "still open after side hidden: {:?}", surfaces.open);
    }
    #[test]
    fn r2_joining_a_prewarmed_side_pool_respects_the_shared_cap() {
        let (mut pages, mut surfaces) = (Pages::default(), Open::default());
        let (mut main, mut side) = (Islands::default(), Islands::default());
        main.frame(&review_eight("main"), true, 0.);
        pages.test_frame(&mut [&mut main], 0., &mut surfaces);
        // side_pictures.rs prepares a followed lens before it is shown.
        side.frame(&review_eight("side"), true, 0.);
        main.frame(&review_eight("main"), true, 16.);
        side.frame(&review_eight("side"), true, 16.);
        pages.test_frame(&mut [&mut main, &mut side], 16., &mut surfaces);
        assert!(surfaces.open.len() <= MAX_LIVE && surfaces.most <= MAX_LIVE, "{} pages after joining the prewarmed side", surfaces.open.len());
    }
    #[test]
    fn r3_dropping_a_timeline_returns_its_budget_to_the_surviving_timeline() {
        let (mut pages, mut surfaces) = (Pages::default(), Open::default());
        let (mut first, mut survivor) = (Islands::default(), Islands::default());
        first.frame(&review_eight("first"), true, 0.);
        pages.test_frame(&mut [&mut first, &mut survivor], 0., &mut surfaces);
        drop(first);
        survivor.acted();
        for now in [16., 200., 1000., 60000.] {
            survivor.frame(&review_eight("next"), true, now);
            pages.test_frame(&mut [&mut survivor], now, &mut surfaces);
        }
        assert_eq!(survivor.slots.len(), MAX_LIVE, "dead owner continues holding all eight permits");
    }
    #[test]
    fn control_handover_waits_until_the_other_pool_releases_its_pages() {
        let (mut pages, mut surfaces) = (Pages::default(), Open::default());
        let (mut main, mut side) = (Islands::default(), Islands::default());
        main.frame(&review_eight("main"), true, 0.);
        pages.test_frame(&mut [&mut main, &mut side], 0., &mut surfaces);
        side.acted();
        main.frame(&review_eight("main"), true, 16.);
        side.frame(&review_eight("side"), true, 16.);
        pages.test_frame(&mut [&mut main, &mut side], 16., &mut surfaces);
        assert_eq!(side.slots.len(), 8);
        assert_eq!(surfaces.open.len(), 8);
        assert_eq!(surfaces.most, 8);
    }
    #[test]
    fn control_release_all_returns_capacity_and_pins_for_replacement() {
        let (mut pages, mut surfaces) = (Pages::default(), Open::default());
        let (mut first, mut next) = (Islands::default(), Islands::default());
        let six: Vec<Candidate> = (0..6).map(|i| review_block(&format!("first{i}"))).collect();
        for i in 0..6 {
            first.wake(&format!("first{i}"));
        }
        first.frame(&six, true, 0.);
        pages.test_frame(&mut [&mut first, &mut next], 0., &mut surfaces);
        assert_eq!(surfaces.open.len(), 6);
        next.acted();
        next.frame(&review_eight("next"), true, 16.);
        pages.test_frame(&mut [&mut next], 16., &mut surfaces);
        assert_eq!(next.slots.len(), 8);
    }

    // From the third review of widget-vivi (GPT-6 Astra, 2026-11-17, review-tests/
    // owner-third.review.rs), as written there; only its ledger and helpers are renamed (`Live`,
    // `third_blocks`, `third_frame`) beside this module's own.
    #[derive(Default)]
    struct Live {
        live: std::collections::HashSet<String>,
        peak: usize,
    }
    impl Ledger for Live {
        fn has(&self, id: &str) -> bool {
            self.live.contains(id)
        }
        fn open(&mut self, slot: &Slot) -> bool {
            self.live.insert(slot.id.clone());
            self.peak = self.peak.max(self.live.len());
            true
        }
        fn close(&mut self, id: &str) {
            self.live.remove(id);
        }
    }
    fn third_blocks(prefix: &str, n: usize) -> Vec<Candidate> {
        (0..n)
            .map(|i| {
                let r = Rect { x: 0., y: i as f32 * 28., w: 100., h: 24. };
                Candidate { item: format!("{prefix}{i}"), conversation: "fixture".into(), frame: r, clip: r, still: false }
            })
            .collect()
    }
    fn third_frame(p: &mut Pages, l: &mut Live, t: &mut Islands, blocks: &[Candidate], now: f64) {
        t.frame(blocks, true, now);
        p.test_frame(&mut [t], now, l);
    }
    #[test]
    fn t2_idle_pages_waiting_for_full_owner_do_not_request_endless_frames() {
        let (mut p, mut l, mut a, mut b) = (Pages::default(), Live::default(), Islands::default(), Islands::default());
        let (mut requests, mut changes) = (0, 0);
        let mut previous = std::collections::HashSet::new();
        for i in 0..120 {
            let now = i as f64 * 16.;
            a.frame(&third_blocks("a", 8), true, now);
            b.frame(&third_blocks("b", 8), true, now);
            p.test_frame(&mut [&mut a, &mut b], now, &mut l);
            if a.waiting() || b.waiting() {
                requests += 1;
            }
            if l.live != previous {
                changes += 1;
                previous = l.live.clone();
            }
        }
        assert_eq!(changes, 1, "the owner is stable; no actual work is progressing");
        assert!(!a.waiting() && !b.waiting(), "NativeTimeline keeps requesting frames: {requests}/120, with no work progressing");
    }
    #[test]
    fn t3_visible_pages_precede_other_timelines_out_of_view_pins() {
        let (mut p, mut l, mut a, mut b) = (Pages::default(), Live::default(), Islands::default(), Islands::default());
        a.frame(&third_blocks("a", 6), true, 0.);
        for i in 0..6 {
            a.wake(&format!("a{i}"));
        }
        p.test_frame(&mut [&mut a], 0., &mut l);
        a.frame(&[], true, 1000.);
        b.frame(&third_blocks("b", 8), true, 1000.);
        p.test_frame(&mut [&mut a, &mut b], 1000., &mut l);
        assert_eq!(b.slots.len(), 8, "six out-of-view pins of the preferred timeline must not outrank six visible pages in the other one");
    }
    #[test]
    fn control_pressed_page_yields_only_when_out_of_view_and_capacity_is_needed() {
        let (mut p, mut l, mut t) = (Pages::default(), Live::default(), Islands::default());
        third_frame(&mut p, &mut l, &mut t, &third_blocks("p", 1), 0.);
        t.wake("p0");
        p.test_frame(&mut [&mut t], 1., &mut l);
        third_frame(&mut p, &mut l, &mut t, &third_blocks("new", 7), 2.);
        assert!(l.live.contains("island:p0"));
        third_frame(&mut p, &mut l, &mut t, &third_blocks("new", 8), 3.);
        assert!(!l.live.contains("island:p0"));
        assert_eq!(l.peak, 8);
    }
    #[test]
    fn control_no_timelines_closes_everything_even_before_grace() {
        let (mut p, mut l, mut t) = (Pages::default(), Live::default(), Islands::default());
        third_frame(&mut p, &mut l, &mut t, &third_blocks("p", 8), 0.);
        p.test_frame(&mut [], 1., &mut l);
        assert!(l.live.is_empty());
        assert_eq!(p.count(), 0);
    }

    /// The helper as the shell sees it (the third review's T1): a page closed is gone only once
    /// the helper says so (`surface.closed`), and until then its place is not free.
    #[derive(Default)]
    struct Helper {
        open: std::collections::HashSet<String>,
        closing: std::collections::HashSet<String>,
        /// The most windows the helper had at once: open and not yet destroyed.
        most: usize,
    }
    impl Ledger for Helper {
        fn has(&self, id: &str) -> bool {
            self.open.contains(id)
        }
        fn open(&mut self, slot: &Slot) -> bool {
            self.open.insert(slot.id.clone());
            self.most = self.most.max(self.open.len() + self.closing.len());
            true
        }
        fn close(&mut self, id: &str) {
            self.open.remove(id);
            self.closing.insert(id.to_string());
        }
        fn closing(&self) -> usize {
            self.closing.len()
        }
    }
    #[test]
    fn a_place_closed_is_taken_again_only_once_the_helper_says_the_page_is_gone() {
        let (mut pages, mut helper) = (Pages::default(), Helper::default());
        let (mut main, mut side) = (Islands::default(), Islands::default());
        main.frame(&review_eight("main"), true, 0.);
        pages.test_frame(&mut [&mut main, &mut side], 0., &mut helper);
        assert_eq!(helper.open.len(), MAX_LIVE);
        // The side chat in hand: the main's pages close, and nothing opens while the helper
        // still has them. Neither timeline asks for a frame meanwhile.
        side.acted();
        for now in [16., 32., 48.] {
            main.frame(&review_eight("main"), true, now);
            side.frame(&review_eight("side"), true, now);
            pages.test_frame(&mut [&mut main, &mut side], now, &mut helper);
            assert!(side.slots.is_empty() && helper.closing.len() == MAX_LIVE);
            assert!(!side.waiting() && !main.waiting());
        }
        // The helper says five are gone: five places.
        let gone: Vec<String> = helper.closing.iter().take(5).cloned().collect();
        for id in &gone {
            helper.closing.remove(id);
        }
        main.frame(&review_eight("main"), true, 64.);
        side.frame(&review_eight("side"), true, 64.);
        pages.test_frame(&mut [&mut main, &mut side], 64., &mut helper);
        assert_eq!(side.slots.len(), 5);
        helper.closing.clear();
        side.frame(&review_eight("side"), true, 80.);
        pages.test_frame(&mut [&mut main, &mut side], 80., &mut helper);
        assert_eq!(side.slots.len(), MAX_LIVE);
        assert_eq!(helper.most, MAX_LIVE, "never more windows than eight, closing ones counted");
    }
}
