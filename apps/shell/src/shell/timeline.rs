//! The native timeline in the window (docs/shell.md, "The timeline: the native list"), behind
//! `CADREGA_NATIVE_TIMELINE=1`: where shell.rs meets timeline/native.rs. Each chat's column
//! (column.rs) says where its timeline goes this frame, above the composer surface's footer
//! (two columns while a switch crosses); the native list is drawn there, at the column's
//! opacity, its rows centred in the column less the window's slack and moved with the footer
//! beside the docked activity panel; two fingers over it are given to it.
use super::Shell;
use crate::front::{ChatKey, Computer, Front};
use crate::protocol::SurfaceQuery;
use crate::surfaces::Place;
use crate::timeline::layout::Rect as TRect;
use crate::timeline::islands::DIFF_SURFACE;
use crate::timeline::native::{self, Event, Frame, NativeTimeline, Watch};
use crate::timeline::pictures::{self, Arrived, Book};
use cocoa::base::id;
use gpui::{AnyElement, AppContext, Context, IntoElement, ParentElement, Styled, Window, prelude::FluentBuilder};
use std::cell::RefCell;
use std::time::Instant;

thread_local! {
    /// The islands placed this frame (timeline/islands.rs), for the pointer's surface: the pages
    /// an agent showed (`place_pages`, every frame), then a message's editor.
    static VISUALS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    static ISLANDS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

/// Where the native timeline's elements are read among the window's (accessibility.rs).
const TIMELINE_SLOT: &str = "timeline";

/// The chat in front's timeline at home size this frame: where it is laid out, its rows'
/// column, whether it is drawn there (or its column is scaled), and its column's look.
#[derive(Clone, Copy)]
struct FrontHome {
    rect: TRect,
    /// The column's left and width, and how much narrower its rows are (`Area::narrow`).
    column: (f32, f32, f32),
    live: bool,
    ground: bool,
    opacity: f32,
}

/// How near its own width (logical pixels) a picture is drawn at its own size.
const SNAP: f32 = 2.;

/// What a page an agent showed is told of its place in the list: the width it is laid out at,
/// and that layout's generation (its height is told for it).
fn island_context(s: &crate::timeline::islands::Slot) -> serde_json::Value {
    serde_json::json!({ "visible": true, "island": { "width": s.frame.w.max(1.), "generation": s.generation } })
}

/// Whether a column of this frame is `chat`'s (this Mac's), live where it is and at rest: its
/// timeline drawn by its list (no picture), at its own size, at whole opacity, something of it
/// showing. Only there may a page of that chat be placed (`Shell::island_shows`).
pub(crate) fn island_column(area: &crate::column::Area, chat: &str) -> bool {
    !area.picture_only
        && area.conversation.id_on(&Computer::Here) == Some(chat)
        && (area.scale - 1.).abs() < 1e-3
        && area.opacity >= 0.999
        && area.clip.w > 0.
        && area.clip.h > 0.
}

/// For the islands' log: whether a turn of the chat in front runs.
fn turn_note(timeline: &NativeTimeline) -> &'static str {
    if timeline.streaming() { cadrega_i18n::t("shell.header.aTurnRunning") } else { "" }
}

/// The window's surfaces as the owner of its pages an agent showed sees them (islands.rs
/// `Ledger`): a page is there while its layer is (a page gone, every page with a helper that
/// went, frees its place); one opens only with a helper to open it; one closed holds its place
/// until the helper says its window is destroyed (`surface.closed`).
struct Opener<'a> {
    surfaces: &'a mut crate::surfaces::Surfaces,
    helper: &'a crate::helper::Helper,
    closing: &'a mut std::collections::HashSet<String>,
    /// CADREGA_ISLAND_LOG=1: each island as it opens and closes.
    log: bool,
}

impl crate::timeline::islands::Ledger for Opener<'_> {
    fn placed(&self, id: &str) -> bool { self.surfaces.placed(id).is_some() }
    fn received_text(&self, id: &str) -> bool { self.helper.island_received_text(id) }
    fn has(&self, id: &str) -> bool {
        self.surfaces.has(id)
    }
    fn open(&mut self, s: &crate::timeline::islands::Slot) -> bool {
        let (w, h) = (s.frame.w.max(1.), s.frame.h.max(1.));
        let query = if s.id == crate::timeline::islands::VIEWER_SURFACE {
            // Overlay layers are numeric. A detail is keyed by its physical host,
            // so reopening a tab cannot transfer an earlier document's grant.
            if let Ok(layer) = s.item.parse() {
                let Some(overlay) = self.helper.generation(crate::shell::OVERLAY).filter(|_| self.surfaces.has(crate::shell::OVERLAY)) else { return false };
                SurfaceQuery::Viewer { overlay: format!("{}#{overlay}", crate::shell::OVERLAY), layer }
            } else {
                SurfaceQuery::Viewer { overlay: s.item.clone(), layer: 0 }
            }
        } else {
            SurfaceQuery::Island { kind: "visual".into(), conversation: s.conversation.clone(), item: s.item.clone() }
        };
        self.surfaces.open(self.helper, &s.id, query, (w, h));
        let opened = self.surfaces.has(&s.id);
        if self.log {
            eprintln!("island {:.1} {} open at {:.0},{:.0} {:.0}×{:.0}{}", native::epoch_ms(), s.id, s.frame.x, s.frame.y, w, h, if opened { "" } else { ", no helper" });
        }
        opened
    }
    fn close(&mut self, id: &str) {
        if self.log {
            eprintln!("island {:.1} {id} close", native::epoch_ms());
        }
        // Said to the helper only for a page it has: then its word that it is gone is awaited.
        if self.surfaces.has(id)
            && self.helper.is_up()
            && let Some(generation) = self.helper.generation(id)
        {
            self.closing.insert(format!("{id}#{generation}"));
        }
        self.surfaces.close(self.helper, id);
    }
    fn closing(&self) -> usize {
        self.closing.len()
    }
}

impl Shell {
    /// The native timeline's place among what a screen reader reads, when the chat in front
    /// has it (filled by `native_frame`, later in the frame).
    /// A paired Computer's chat has none in S1: its reader generates no action (§19.7).
    /// A paired Computer's chat in front reserves it for its reader, read as this Mac's timeline
    /// is and pressing only what a reader serves (timeline/access `served`).
    pub(crate) fn timeline_slot(&self) {
        if self.paired_bot_transcript(&self.current) {
            self.accessibility.surface(&crate::bot::chat_page(&self.current));
            return;
        }
        let reads = match self.current.paired() {
            None => self.native.is_some() && self.column_native(&self.current),
            Some(_) => self.column_native(&self.current) && self.front_timeline().is_some(),
        };
        if reads {
            self.accessibility.slot(TIMELINE_SLOT);
        }
    }

    /// The native timeline's islands placed this frame: pages the pointer may be over, under
    /// the composer's.
    pub(crate) fn native_islands(&self) -> Vec<String> {
        let mut ids = VISUALS.with(|i| i.borrow().clone());
        ids.extend(ISLANDS.with(|i| i.borrow().clone()));
        if self.surfaces.placed(DIFF_SURFACE).is_some() {
            ids.push(DIFF_SURFACE.to_string());
        }
        ids
    }

    /// An island's page told its height (`island.size`).
    pub(crate) fn native_island_size(&mut self, from: &str, generation: u64, height: f32, cx: &mut Context<Self>) {
        // An editor is the chat in front's; a page is whichever timeline has its record.
        let timelines = if from.starts_with("island:edit:") { self.native.iter().cloned().collect() } else { self.island_timelines() };
        for entity in timelines {
            Self::island_size_in(&entity, from, generation, height, cx);
        }
    }
    fn island_size_in(entity: &gpui::Entity<NativeTimeline>, from: &str, generation: u64, height: f32, cx: &mut Context<Self>) {
        // A message's editor tells its height natively (shell/native_islands.rs), never a page.
        if from.starts_with("island:edit:") {
            return;
        }
        entity.update(cx, |t, cx| {
            let taken = t.island_size(from, generation, height);
            if taken && crate::switches::island_log().is_some() {
                eprintln!("island {:.1} {from} tells {height:.0} for generation {generation}{}", native::epoch_ms(), if taken { "" } else { ", not taken" });
            }
            cx.notify();
        });
    }

    /// The message's editor closed (`island.closed`): the bubble again, followed to the end once
    /// sent; the keyboard it had goes to no page.
    pub(crate) fn native_edit_closed(&mut self, sent: bool, cx: &mut Context<Self>) {
        let Some(entity) = self.native.clone() else { return };
        entity.update(cx, |t, cx| {
            t.edit_close(sent);
            cx.notify();
        });
    }

    /// A key the shell routes to a page an agent showed (the person's own: the shell gives it
    /// the keys itself): kept as one used, as a press on it is (islands.rs `used`). Nothing else
    /// pins such a page; a frame taking the focus in it is no evidence of the person (the third
    /// review of widget-vivi, 2026-11-17).
    pub(crate) fn native_island_key(&mut self, id: &str, cx: &mut Context<Self>) {
        if !id.starts_with("island:") || id == DIFF_SURFACE || id.starts_with("island:edit:") {
            return;
        }
        for entity in self.island_timelines() {
            entity.update(cx, |t, _| {
                if t.islands.slots.iter().any(|s| s.id == id) {
                    t.islands.used(id);
                }
            });
        }
    }

    /// An island's page shows its part (`island.shown`): the list stops drawing its still.
    pub(crate) fn native_island_shown(&mut self, from: &str, cx: &mut Context<Self>) {
        for entity in self.island_timelines() {
            entity.update(cx, |t, cx| {
                if t.islands.shown(from) {
                    if crate::switches::island_log().is_some() {
                        eprintln!("island {:.1} {from} shown{}", native::epoch_ms(), turn_note(t));
                    }
                    cx.notify();
                }
            });
        }
    }

    /// `island.box` was the word of the pages of a message's editor and of the diff card's
    /// preview, both drawn natively now (shell/native_islands.rs): no such page is opened, and
    /// one that still says where it shows is not this window's to place.
    pub(crate) fn native_island_box(&mut self, from: &str, rect: Option<[f32; 4]>, _cx: &mut Context<Self>) {
        if crate::switches::island_log().is_some() {
            eprintln!("island {:.1} {from} told its box {rect:?}: ignored, drawn natively", native::epoch_ms());
        }
    }

    /// Escape while the diff card's preview shows: it closes, and nothing else hears the key.
    pub(crate) fn native_preview_escape(&mut self, cx: &mut Context<Self>) -> bool {
        let Some(entity) = self.native.clone() else { return false };
        entity.update(cx, |t, cx| {
            if t.diff.shown.is_none() {
                return false;
            }
            t.diff.escape += 1;
            cx.notify();
            true
        })
    }

    /// The diff card's page as the web island had it: opened once wanted, kept awake while it is.
    /// The native timeline draws its preview itself (shell/native_islands.rs) and never calls
    /// this; it stays for the surfaces' lifetime tests, the diff page being one of their pages.
    #[cfg(test)]
    pub(super) fn keep_diff_page(&mut self, wanted: bool, conversation: &str, size: (f32, f32)) -> bool {
        self.diff_in_use = wanted;
        if wanted {
            if !self.surfaces.has(DIFF_SURFACE) {
                let query = SurfaceQuery::Island { kind: "diff".into(), conversation: conversation.into(), item: "diff".into() };
                self.surfaces.open(&self.helper, DIFF_SURFACE, query, size);
            }
            self.surfaces.keep_awake(DIFF_SURFACE);
        }
        self.surfaces.has(DIFF_SURFACE)
    }

    /// The islands of this frame: the diff card's preview and a message's editor, drawn
    /// natively (shell/native_islands.rs), so no page of theirs is placed nor presented with the
    /// list's frame (the pages an agent showed are `place_pages`', once every timeline has said
    /// what it wants).
    fn place_islands(&mut self, _view: id, entity: &gpui::Entity<NativeTimeline>, window: &mut Window, cx: &mut Context<Self>) {
        ISLANDS.with(|i| i.borrow_mut().clear());
        self.native_islands_frame(entity, window, cx);
    }

    /// Every timeline whose islands a page's message may be about: the chat in front's and the
    /// side chats' (an island's id names its record, which is one chat's).
    fn island_timelines(&self) -> Vec<gpui::Entity<NativeTimeline>> {
        self.native.iter().cloned().chain(self.side.lenses.iter().map(|l| l.entity.clone())).collect()
    }

    pub(super) fn expire_unplaced_pins(&mut self, now: Instant) -> Option<Instant> {
        let focused = self.surfaces.focused.clone();
        let frame = crate::timeline::islands::PinFrame { now, front: self.current.local(), side: self.side.pictures.live.as_ref().map(|(id, _)| id.as_str()), focused: focused.as_deref() };
        let mut ledger = Opener { surfaces: &mut self.surfaces, helper: &self.helper, closing: &mut self.island_closing, log: crate::switches::island_log().is_some() };
        self.island_pages.between_frames(frame, &mut ledger)
    }

    /// The pages an agent showed, this frame (2026-11-17, the second review of widget-vivi): the
    /// window's one owner of them (islands.rs `Pages`) hears every timeline shown (the chat in
    /// front's, always, its pages kept while the Panoramica or Settings covers it; the side chat
    /// in sight's), closes and opens through the surfaces, the pages there being its count; a
    /// timeline not shown has its pages closed. Then each timeline whose list is drawn has its
    /// open pages placed at their frames.
    pub(crate) fn place_pages(&mut self, view: id, _window: &mut Window, cx: &mut Context<Self>) -> Option<Instant> {
        // Each timeline once (a frame names it once; never twice, whatever happened before).
        let mut hosts: Vec<(gpui::Entity<NativeTimeline>, bool)> = Vec::new();
        for (entity, drawn) in std::mem::take(&mut self.island_hosts) {
            match hosts.iter_mut().find(|h| h.0 == entity) {
                Some(host) => host.1 |= drawn,
                None => hosts.push((entity, drawn)),
            }
        }
        let mut taken: Vec<crate::timeline::islands::Islands> = hosts.iter().map(|(e, drawn)| e.update(cx, |t, _| {
            // A hidden reader can still describe the previous chat's last frame.
            if !drawn && t.islands.seen.iter().any(|c| Some(c.conversation.as_str()) != self.current.local()) {
                t.islands.frame(&[], true, native::epoch_ms());
            }
            std::mem::take(&mut t.islands)
        })).collect();
        // The detail and the full-window viewer share VIEWER_SURFACE. Resolve
        // the host here, after placement, never from an id supplied by a page.
        self.island_pages.detail_host = self.surfaces.preview_host().filter(|id| {
            if self.pano_showing() || self.settings.is_some() { return false; }
            if *id == "chat:new" || *id == crate::column::COMPOSER {
                return self.sidebar.artifacts && self.current == crate::front::Front::new_chat();
            }
            let Some(tab) = id.strip_prefix("tab:") else { return false };
            self.model.as_ref().and_then(|m| m.workspace.as_ref()).is_some_and(|w| w.tabs.iter().any(|t|
                t.id == tab && matches!(t.kind, cadrega_core_client::TabKind::Widgets | cadrega_core_client::TabKind::Artifacts)))
        }).and_then(|id| self.helper.generation(id).map(|generation| format!("{id}#{generation}")));
        // Keep the detail live while a cold overlay boots. Its first frame can
        // already draw the selected widget's cover before the grant transfers.
        self.island_pages.viewer = self.overlay.as_ref()
            .filter(|o| o["kind"] == "widget")
            .filter(|_| self.island_pages.detail_host.is_none() || self.surfaces.is_ready(crate::shell::OVERLAY))
            .and_then(|o| o["layer"].as_u64());
        let focused = self.surfaces.focused.clone();
        let pin_frame = crate::timeline::islands::PinFrame { now: cx.background_executor().now(), front: self.current.local(), side: self.side.pictures.live.as_ref().map(|(id, _)| id.as_str()), focused: focused.as_deref() };
        let mut ledger = Opener { surfaces: &mut self.surfaces, helper: &self.helper, closing: &mut self.island_closing, log: crate::switches::island_log().is_some() };
        let due = self.island_pages.frame(&mut taken.iter_mut().collect::<Vec<_>>(), pin_frame, &mut ledger);
        if self.island_pages.viewer_open() {
            self.surfaces.shown_elsewhere(crate::timeline::islands::VIEWER_SURFACE);
        }
        // Of each timeline's pages open and in view, those that show this frame: its list drawn,
        // nothing of the window crossing (`islands_rest`), its chat's column at rest where it
        // is (`island_shows`). The others keep their places in the pool, are told the width they
        // are laid out at all the same (one opened as its chat comes in is ready when it lands),
        // and the list draws what stands in for them (`Islands::show_only`).
        let rests = self.islands_rest();
        let mut held = Vec::new();
        for ((entity, drawn), mut islands) in hosts.iter().zip(taken) {
            let main = self.native.as_ref() == Some(entity);
            held.extend(islands.show_only(|s| *drawn && rests && self.island_shows(main, s)));
            entity.update(cx, |t, _| t.islands = islands);
        }
        if self.frame.chrome.is_none() {
            for s in &held {
                self.surfaces.context(&self.helper, &s.id, island_context(s));
            }
        }
        let mut ids = Vec::new();
        for (entity, drawn) in &hosts {
            if *drawn && rests && !view.is_null() {
                ids.extend(self.place_visual_islands(view, entity, cx));
            }
        }
        // The frame that takes its pages off the window is presented with its layers as those
        // that place them are: the list's stills and the pages' going are one commit, never a
        // frame with neither (or the page still there over the chat that crossed).
        let had = VISUALS.with(|i| !i.borrow().is_empty());
        self.present_layers.islands(!ids.is_empty() || had);
        VISUALS.with(|i| *i.borrow_mut() = ids);
        due
    }

    /// Whether the window is at rest sideways: no switch crossing, no two fingers holding the
    /// chat in front off its place, no Panoramica. While it is not, a column moves, fades or is
    /// scaled, and a page an agent showed there is not placed: its layers are hosted over the
    /// window's own drawing, which no opacity nor scale of a column reaches, so it lay whole
    /// and opaque over the chat crossing it (and stayed where a frame last had it, over the next
    /// chat). Its still, the list's own drawing, moves and fades with its column instead; the
    /// page keeps its place in the pool, and is back as the window rests.
    fn islands_rest(&self) -> bool {
        self.switch.is_none() && !self.swipe_active() && !self.pano_showing()
    }

    /// Whether a page open in a timeline's list shows this frame: something of it in view, and
    /// its chat's column there, live, at its own size and whole opacity (the chat in front's
    /// timeline: a column of this frame's, `column.areas`; a side chat's: the one in sight). A
    /// page whose chat has no such column is not this frame's, whatever its timeline last said.
    fn island_shows(&self, main: bool, s: &crate::timeline::islands::Slot) -> bool {
        if s.clip.w <= 0. || s.clip.h <= 0. {
            return false;
        }
        if !main {
            return self.side.pictures.live.as_ref().is_some_and(|(chat, _)| *chat == s.conversation);
        }
        self.column.areas.iter().any(|a| island_column(a, &s.conversation))
    }

    /// A timeline's pages an agent showed, open this frame: each at its frame in the list,
    /// clipped to the timeline, under the composer. Their ids.
    fn place_visual_islands(&mut self, view: id, entity: &gpui::Entity<NativeTimeline>, cx: &mut Context<Self>) -> Vec<String> {
        let slots: Vec<_> = entity.read(cx).islands.slots.iter().filter(|s| self.surfaces.has(&s.id)).cloned().collect();
        // The front chat's pages fade as its rows do at the column's top (veil.rs).
        let fade = self.front_top_fade();
        let front_id = self.current.chat().map(|k| k.id().to_string());
        for s in &slots {
            let front = front_id.as_deref() == Some(s.conversation.as_str());
            let side = self.side.pictures.live.as_ref().is_some_and(|(id, _)| id == &s.conversation);
            self.surfaces.set_fade(&s.id, if side { self.side.top_fade.map(|(f, _)| f) } else { fade.filter(|_| front) });
            // And as they do into the composer, going on under it (poses.rs `FootFade`).
            let foot = entity.read(cx).foot_fade(&s.conversation);
            self.surfaces.set_foot(&s.id, foot);
            let (w, h) = (s.frame.w.max(1.), s.frame.h.max(1.));
            // Keep a live island (including one without a still) at its last
            // layout. Only its clip follows the column until the final frame.
            let held = self.frame.chrome.and_then(|_| self.surfaces.placed(&s.id));
            if held.is_none() {
                self.surfaces.context(&self.helper, &s.id, island_context(s));
            }
            let size = held.map_or((w, h), |p| p.size);
            let frame = TRect { x: s.frame.x + (w - size.0) / 2., w: size.0, h: size.1, ..s.frame };
            let clip = crate::timeline::islands::clipped(frame, s.clip);
            let window = [clip.x - frame.x, clip.y - frame.y, clip.w, clip.h];
            let place = Place { size, at: (clip.x, clip.y), scale: 1., opacity: 1., radius: 0., top: false, z: -1., cut: 0., hole: None, window: Some(window) };
            self.surfaces.place(view, &self.helper, &s.id, place);
        }
        let cursors = slots.iter().map(|s| (s.id.clone(), super::cursor_style(self.surfaces.cursor(&s.id)))).collect();
        entity.update(cx, |t, _| t.island_cursors = cursors);
        // CADREGA_ISLAND_LOG=1: each frame's islands, where the list put their frames and where
        // they were placed (the same numbers, in the same transaction), for the checks.
        if crate::switches::island_log().is_some() {
            let now = crate::timeline::native::epoch_ms();
            for s in &slots {
                let placed = self.surfaces.placed(&s.id).map(|p| p.at.1 - (s.clip.y - s.frame.y));
                eprintln!("island {now:.1} {} frame {:.2} placed {:.2} ({:.0}×{:.0}, generation {})", s.item, s.frame.y, placed.unwrap_or(f32::NAN), s.frame.w, s.frame.h, s.generation);
            }
        }
        slots.iter().map(|s| s.id.clone()).collect()
    }


    /// With the switch on, the timeline's own connection to this Mac's core.
    pub(crate) fn native_connect(&mut self, url: &str, token: &str, window: &mut Window, cx: &mut Context<Self>) {
        if !native::enabled() {
            return;
        }
        let entity = cx.new(|cx| {
            let mut timeline = NativeTimeline::new(cx);
            timeline.connect(url, token, cx);
            timeline
        });
        // Every chat id it says is this Mac's: the Computer is the entity's, never the event's (§6).
        cx.subscribe_in(&entity, window, |shell: &mut Shell, _, event: &Event, window, cx| shell.native_event(event, window, cx)).detach();
        cx.observe(&entity, |shell, _, cx| { shell.hold_walk_page(false, cx); cx.notify(); }).detach();
        self.native = Some(entity);
        // The timelines' pictures, kept on the GPU, noted as the GPU finishes them: one book for
        // every Computer's chats, by `ChatKey`.
        let (send, mut arrivals) = futures::channel::mpsc::unbounded();
        self.pictures = Some(std::rc::Rc::new(RefCell::new(Book::new(send))));
        cx.spawn_in(window, async move |this, cx| {
            use futures::StreamExt;
            while let Some(arrived) = arrivals.next().await {
                if this.update_in(cx, |shell, window, cx| shell.timeline_picture(arrived, window, cx)).is_err() {
                    break;
                }
            }
        })
        .detach();
    }

    /// A picture of a chat's timeline is finished: kept, the one it replaces and the oldest
    /// past the budget let go; the Panoramica waiting for it goes on. One the book refuses (its
    /// entry gone, or drawn by a timeline that no longer reads the chat) is let go at once.
    fn timeline_picture(&mut self, arrived: Arrived<ChatKey>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(book) = self.pictures.clone() else { return };
        let now = Instant::now();
        let Arrived { chat, owner, ticket, held, picture } = arrived;
        let (kept, gone) = book.borrow_mut().arrived(&chat, owner, ticket, held, picture.is_some(), now);
        if let Some(picture) = picture {
            let old = if kept { self.timeline_kept.insert(chat.clone(), picture) } else { Some(picture) };
            if let Some(old) = old {
                window.release_kept_picture(old);
            }
        }
        for chat in gone {
            if let Some(old) = self.timeline_kept.remove(&chat) {
                window.release_kept_picture(old);
            }
        }
        if book.borrow().log {
            eprintln!("picture {:.1} {}: {} {:.0}×{:.0}", native::epoch_ms(), chat.text(), if kept { "back" } else { "lost" }, held.size.0, held.size.1);
        }
        // The chat in front's picture: whatever waited for it goes on, even if its size is not
        // quite the one asked (it shows centred and cut until one of that size comes).
        if kept && self.current.chat() == Some(&chat) {
            self.pano_picture_arrived(now);
        } else {
            self.pano_release(now);
        }
        cx.notify();
    }

    /// The size a chat's timeline has in its window in the Panoramica, unscaled (as
    /// `pano_windows` lays the column out).
    pub(crate) fn pano_timeline_size(&self, chat: &Front) -> (f32, f32) {
        // Its home there, the same as its window's: a chat with its tabs hidden (its panel
        // closed, a folded Media view) at its whole column, the last tab closing included.
        let (_, _, home) = self.pano_home(chat);
        self.column_timeline_size(chat, (home.w, home.h))
    }

    /// Whether the Panoramica, or a chat coming into it, waits for a chat's timeline to be
    /// pictured: a native column whose picture is not of what it draws, at the size it shows
    /// (its footer as the composer's page lays it out for that column: until the page has said
    /// it, the timeline's height is not known).
    pub(crate) fn timeline_waits(&self, chat: &Front) -> bool {
        let Some(book) = self.pictures.as_ref() else { return false };
        let Some(key) = chat.chat() else { return false };
        self.native_transcript(chat) && (!self.column_ready(chat) || !book.borrow().ready(key, self.pano_timeline_size(chat), Instant::now()))
    }

    /// Whether a chat crossing into the Panoramica waits for a picture: a native column with no
    /// picture at all. One with any picture crosses at once on it (`timeline_picture_element`
    /// shows one of another size centred and cut), and its new one replaces it as it comes; never
    /// on its measure, which a chat out of sight may not have (`column_ready`).
    pub(crate) fn crossing_waits(&self, chat: &Front) -> bool {
        let Some(book) = self.pictures.as_ref() else { return false };
        let Some(key) = chat.chat() else { return false };
        self.native_transcript(chat) && !book.borrow().pictured(key)
    }

    /// The chats the Panoramica may bring in next, read ahead in that order: the spaces above and
    /// below the chat in front as its bar draws them (one away, the way the last step went first,
    /// then two away), then the moveset's walk (`walk_ahead`). Native transcripts only, each once.
    pub(crate) fn pano_ahead(&self) -> Vec<ChatKey> {
        let spaces = self.drawn_spaces();
        let at = spaces.iter().position(|f| *f == self.current);
        let d: isize = if self.pano_dir < 0. { -1 } else { 1 };
        let mut out: Vec<ChatKey> = Vec::new();
        if let Some(at) = at {
            for k in [d, -d, 2 * d, -2 * d] {
                let Some(front) = usize::try_from(at as isize + k).ok().and_then(|i| spaces.get(i)) else { continue };
                if let Some(key) = front.chat().filter(|_| self.native_transcript(front)) {
                    out.push(key.clone());
                }
            }
        }
        out.extend(self.walk_ahead(4, 2).into_iter().filter(|c| self.native_transcript(&Front::Chat(c.clone()))));
        let mut seen = std::collections::HashSet::new();
        out.retain(|key| !self.current.is(key) && seen.insert(key.clone()));
        out
    }

    /// A chat's picture where its column is scaled: at the column's scale over its timeline's
    /// place, under the composer's footer, from the bottom. One taken at another width (the
    /// chat's home changed in the Panoramica: a tab opened, or back to the chat alone) keeps the
    /// column's scale, centred and cut to the timeline's place, until one of the new width comes:
    /// stretched to the width, its text grew or shrank by the two widths' ratio (back to the chat
    /// alone, 1.8 times) and jumped back as the live list took its place. Drawn by Metal in the
    /// frame, where the live list would be. None when it has none.
    fn timeline_picture_element(&mut self, area: &crate::column::Area, now: Instant) -> Option<AnyElement> {
        let key = area.conversation.chat()?;
        let held = self.pictures.as_ref()?.borrow_mut().shown(key, now)?;
        let picture = self.timeline_kept.get(key)?.clone();
        let size = held.size;
        let t = area.timeline;
        let home_w = t.w / area.scale.max(1e-4);
        let other_width = (home_w - size.0).abs() > 2.;
        // Within a couple of pixels of home (the Panoramica's last frames as it closes, its
        // first as it opens) at its own size: drawn pixel for pixel (vendor/CADREGA.md), it is
        // the list it stands for, rather than the list a hair softer.
        let k = if other_width { area.scale } else { t.w / size.0.max(1.) };
        let k = if (k * size.0 - size.0).abs() < SNAP { 1. } else { k };
        let shown = (t.h / k.max(1e-4)).min(size.1);
        // The picture's own pixels for a logical pixel of it (the window's scale when taken).
        let (sx, sy) = (picture.width as f32 / size.0.max(1.), picture.height as f32 / size.1.max(1.));
        let part = gpui::Bounds { origin: gpui::point(0., (size.1 - shown) * sy), size: gpui::size(size.0 * sx, shown * sy) };
        let radius = gpui::Corners::all(gpui::px(area.radius));
        let (w, h) = (size.0 * k, shown * k);
        // Cut to what of the timeline shows (its window, as the Panoramica narrows a window round
        // its content).
        let c = area.clip;
        let cut = other_width || c.w + 0.5 < t.w || c.h + 0.5 < t.h;
        let (ox, oy) = if cut { (c.x, c.y) } else { (t.x, t.y) };
        let drawn = gpui::div()
            .absolute()
            .left(gpui::px(t.x - ox + if other_width && w < t.w { (t.w - w) / 2. } else { 0. }))
            .top(gpui::px(t.y - oy + t.h - h))
            .w(gpui::px(w))
            .h(gpui::px(h))
            .child(gpui::canvas(|_, _, _| {}, move |bounds, _, window, _| window.paint_kept_picture(bounds, part, radius, &picture)).size_full());
        Some(
            gpui::div()
                .absolute()
                .left(gpui::px(ox))
                .top(gpui::px(oy))
                .w(gpui::px(if cut { c.w } else { t.w }))
                .h(gpui::px(if cut { c.h } else { t.h }))
                .when(cut, |d| d.overflow_hidden())
                .opacity(area.opacity)
                .child(drawn)
                .into_any_element(),
        )
    }

    /// Artefatti v3: what an artifact's tile points to opens, as the web timeline's pills open it
    /// (openArtifact.ts): a canvas or a page in a tab of `owner`'s panel, a widget or a picture in
    /// the window's viewer; a media file that is no picture, nothing.
    pub(crate) fn open_artifact(&mut self, owner: &str, artifact: &cadrega_core_client::ArtifactRef, cx: &mut Context<Self>) {
        let thumb = crate::artifact_thumbs::known_any(cx, artifact);
        match crate::artifact_thumbs::opens(owner, artifact, crate::header::new_id(), thumb.as_ref()) {
            Some(crate::artifact_thumbs::Opens::Workspace(op)) => self.apply(vec![op], cx),
            Some(crate::artifact_thumbs::Opens::Overlay(layer)) => {
                self.show_overlay(layer);
                cx.notify();
            }
            None => {}
        }
    }

    /// What this Mac's timeline asks of the window. Its chat ids are this Mac's; whatever a chat
    /// of this Mac's asks of this Mac's core names the chat in front by its local id, and nothing
    /// is asked while a paired Computer's chat is in front (`Front::local`).
    pub(crate) fn native_event(&mut self, event: &Event, window: &mut Window, cx: &mut Context<Self>) {
        let owner = self.current.local().map(str::to_string);
        match event {
            Event::ReaderPanel {..} | Event::ReaderPanelChanged => {},
            // The diff card's preview and a message's editor take their pointer themselves
            // (shell/native_islands.rs): no page of theirs hears it.
            Event::IslandPointer { id, .. } if id == DIFF_SURFACE || id.starts_with("island:edit:") => {}
            // The pointer over an island: as the workspace's input gives a page its own (the
            // keyboard to the page on a press, the gesture its own until let go).
            Event::IslandPointer { id, kind, position, clicks, held } => {
                if *kind == "mouseDown" {
                    if crate::switches::island_log().is_some() {
                        let note = self.native.as_ref().map_or("", |t| turn_note(t.read(cx)));
                        eprintln!("island {:.1} {id} press at {:.0},{:.0}{note}", native::epoch_ms(), f32::from(position.x), f32::from(position.y));
                    }
                    window.focus(&self.surface_focus);
                    if let Some(focused) = self.surfaces.focused.clone().filter(|f| f == id) {
                        self.surfaces.finish_composition(&self.helper, &focused);
                    }
                    // Where the person pressed (keyboard.rs).
                    self.press_keyboard(Some(id));
                    self.pointer_surface = self.surfaces.generation(id).map(|g| (id.clone(), g));
                }
                if *kind == "mouseUp" {
                    self.end_page_press(Some((*position, *clicks)));
                } else {
                    self.pointer_to(Some(id), kind, *position, *clicks, *held);
                }
                cx.notify();
            }
            Event::OpenLink { source, destination } => {
                use crate::timeline::links::Destination;
                let Some(owner) = owner else { return };
                match destination {
                    Destination::Web(url) => self.summary_open_address(&owner, url.clone(), cx),
                    Destination::Page(page) => {
                        self.apply(vec![serde_json::json!({ "type":"spazio.show", "owner":owner, "pageId":page, "title":"Pagina", "id":crate::header::new_id() })], cx);
                    }
                    Destination::Relative(relative) => {
                        let Some(chat) = self.model.as_ref().and_then(|m| m.state.conversation(source)) else { return };
                        if let Some((cwd, path)) = native::file_inside(&chat.cwd, relative) {
                            self.native_event(&Event::OpenFile { cwd, path }, window, cx);
                        }
                    }
                }
            }
            Event::OpenFile { cwd, path } => {
                let Some(owner) = owner else { return };
                let op = serde_json::json!({ "type": "file.open", "owner": owner, "path": path, "cwd": cwd, "preview": true, "id": crate::header::new_id() });
                self.apply(vec![op], cx);
            }
            // A chat attached to a message comes in front.
            Event::OpenChatReference(chip) => {
                if let Some(source) = self.current.chat().filter(|key| key.computer().is_here()).cloned()
                    && self.panel_of(&self.current).place_for(&self.current) == crate::model::ChatPlace::Column {
                    self.native_reference(&source, self.native.clone(), chip, cx);
                }
            }
            // An artifact's tile (Artefatti v3): what it points to, in the chat's panel or the window's
            // viewer, as the web timeline's pills open it (openArtifact.ts).
            Event::OpenArtifact { chat, artifact } => {
                let Some(owner) = owner.filter(|o| o == chat) else { return };
                self.open_artifact(&owner, artifact, cx);
            }
            // A chat this chat's agent started: beside, as a side chat, or in front with ⌘ (side.rs).
            Event::OpenStarted { chat, front } => self.open_started(chat, *front, cx),
            // A click on nothing opens the Panoramica (`empty_click`).
            Event::EmptyClick => self.empty_click(cx),
            // An agent's row: the agent in the chat's Subagenti tab, as `showExecution`.
            Event::OpenAgent { execution, name } => {
                let Some(owner) = owner else { return };
                let op = serde_json::json!({ "type": "agents.show", "owner": owner, "executionId": execution, "name": name, "id": crate::header::new_id() });
                self.apply(vec![op], cx);
            }
            // The Revisione tab on the turn (`openReview({ scope: "turn", runId, path })`).
            Event::OpenReview { run, path } => {
                let Some(owner) = owner else { return };
                let mut review = serde_json::json!({ "scope": "turn", "runId": run });
                if let Some(path) = path {
                    review["path"] = serde_json::json!(path);
                }
                let op = serde_json::json!({ "type": "review.open", "owner": owner, "review": review, "id": crate::header::new_id() });
                self.apply(vec![op], cx);
            }
            // The Subagenti panel on its list (`showExecution(null)`: no name).
            Event::OpenAgents => {
                let Some(owner) = owner else { return };
                let op = serde_json::json!({ "type": "agents.show", "owner": owner, "executionId": null, "id": crate::header::new_id() });
                self.apply(vec![op], cx);
            }
            // The image viewer in the overlay, as the chat page asks for it (`useViewerInOverlay`).
            Event::OpenImages { images, index } => {
                if owner.is_none() {
                    return;
                }
                self.show_overlay(serde_json::json!({ "kind": "image", "args": { "images": images, "index": index } }));
                cx.notify();
            }
            // Only a path evidence_path made, which is none for a window on another Computer.
            Event::OpenEvidence(path) if crate::core::window().is_none() && owner.is_some() => cx.open_with_system(path),
            Event::OpenEvidence(_) => {}
            Event::Fork { conversation, turn, item } => {
                if ChatKey::here(conversation).is_none() || owner.is_none() {
                    return;
                }
                let mut args = serde_json::json!({ "conversationId": conversation });
                if let Some(turn) = turn {
                    args["turn"] = turn.clone();
                }
                if let Some(item) = item {
                    args["item"] = item.clone();
                }
                self.show_overlay(serde_json::json!({ "kind": "fork", "args": args }));
                cx.notify();
            }
            // The timeline has the keyboard: the person pressed what the shell draws, no page has it.
            Event::Focused => {
                // The chat in front's timeline pressed (a side chat's says its own after: side.rs).
                self.find.touched(crate::find::Pane::Main);
                self.press_keyboard(None)
            }
            // A message's editor opened: the frame makes it and gives it the keys (no page has
            // them for it, shell/native_islands.rs), the window's focus followed again.
            Event::EditOpened => {
                self.keyboard_follow.again();
                cx.notify();
            }
            // A card's «⋯»: its menu. «Vai alla chat» goes where a press on «Messaggio da» went:
            // a chat the agent started beside the chat in front, any other in front.
            Event::CardMenu { serial, chat, item, open, peers, text, anchor } => {
                // Each destination by the title its timeline gives it, reachable when this Mac has it.
                let go: Vec<(String, String, bool)> = peers.iter().map(|(p, title)| (p.clone(), title.clone(), self.model.as_ref().is_some_and(|m| m.state.conversation(p).is_some()))).collect();
                let go_to = std::rc::Rc::new(|shell: &mut Shell, id: &str, front: bool, cx: &mut Context<Shell>| shell.go_to_peer(id, front, cx));
                self.open_card_menu(*serial, chat, item, *open, go, text, *anchor, go_to, window, cx);
            }
            // «Il resto è nella chat»: what the menu's «Vai alla chat» opens.
            Event::CardGo { peer, front, .. } => self.go_to_peer(peer, *front, cx),
            Event::CardTip { item, text, anchor, hovered } => self.card_tip(item, text, *anchor, *hovered, window, cx),
            // The pointer on a chapter's tick: its card beside the ruler, as the sidebar's
            // rows have theirs (sidebar/cards.rs); off the ruler, the card goes.
            Event::Chapter { chat, run, anchor } => {
                let (Some(chat), Some(entity)) = (ChatKey::here(chat), self.native.clone()) else { return };
                self.chapter_hover(chat, entity.read(cx).serial, run.clone(), *anchor, window, cx);
            }
            // The plan's arrow on the native card (planPlacement.ts `movePlan`): the choice saved in
            // the appearance, as a page saves it, and the chat's Riepilogo pinned open if it was not,
            // so the plan is seen where it went.
            Event::DockPlan(chat) => {
                if ChatKey::here(chat).is_none() {
                    return;
                }
                let chat = chat.clone();
                self.dock_plan(&chat, cx);
            }
            // ⌃O, as cycleChatView: the chat's view in the appearance, saved whole as a page
            // saves it; its push brings it back to every page (the offer to make it the default
            // is the page's, not drawn here).
            Event::CycleView(chat) => {
                if ChatKey::here(chat).is_none() {
                    return;
                }
                let Some(model) = self.model.as_mut() else { return };
                let Some(mut appearance) = model.appearance.clone() else { return };
                let next = cadrega_transcript::views::next_view(cadrega_transcript::views::view_of(&appearance, Some(chat)));
                appearance.transcript_views = cadrega_transcript::views::with_chat_view(&appearance, chat, next);
                let Ok(value) = serde_json::to_value(&appearance) else { return };
                model.appearance = Some(appearance);
                let client_id = model.client.client_id().to_string();
                let call = model.client.call("appearance.save", serde_json::json!({ "appearance": value, "clientId": client_id }));
                cx.spawn(async move |_, _| {
                    if let Err(error) = call.await {
                        eprintln!("timeline: ⌃O not saved: {error}");
                    }
                })
                .detach();
                cx.notify();
            }
        }
    }

    /// A card's menu (timeline/worklog/cards.rs) over its «⋯»: «Vai alla chat» (each
    /// destination when there are several, disabled where this window cannot reach one),
    /// «Estendi» or «Riduci», and «Copia il messaggio» (its stored text, as it is).
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn open_card_menu(&mut self, serial: u64, chat: &str, item: &str, open: bool, go: Vec<(String, String, bool)>, text: &str, anchor: (f32, f32, f32, f32), go_to: std::rc::Rc<dyn Fn(&mut Shell, &str, bool, &mut Context<Shell>)>, window: &mut Window, cx: &mut Context<Self>) {
        use crate::sidebar::menu::{Entry, Item, Side};
        // ⌘ held as the choice is made: in front, as a press on the card's line with ⌘.
        let to = |id: &str, name: &str, ok: bool| {
            let (id, go_to) = (id.to_string(), go_to.clone());
            let item = Item::new(name.to_string()).glyph("cxArrowUpRight");
            if ok { item.on(move |shell, window, cx| go_to(shell, &id, window.modifiers().platform, cx)) } else { item.disabled() }
        };
        // A card sent to several chats: a row for each, «Vai a …» (a press on its head opens this
        // menu for that choice), as the page's menu has them.
        let mut entries = match go.as_slice() {
            [] => vec![Item::new(cadrega_i18n::t("shell.header.goToChat")).glyph("cxArrowUpRight").disabled().entry()],
            [(id, _, ok)] => vec![to(id, cadrega_i18n::t("shell.header.goToChat"), *ok).entry()],
            many => many.iter().map(|(id, name, ok)| to(id, &cadrega_i18n::tf("shell.header.goTo", &[("name", &(name).to_string())]), *ok).entry()).collect(),
        };
        let (c, i) = (chat.to_string(), item.to_string());
        entries.push(Item::new(if open { cadrega_i18n::t("shell.header.collapse") } else { cadrega_i18n::t("shell.header.expand") }).glyph(if open { "collapseCorners" } else { "expandCorners" }).on(move |shell, _, cx| shell.toggle_card(serial, &c, &i, cx)).entry());
        entries.push(Entry::Separator);
        let text = text.to_string();
        entries.push(Item::new(cadrega_i18n::t("shell.header.copyMessage")).glyph("cxCopy").on(move |_, _, cx| cx.write_to_clipboard(gpui::ClipboardItem::new_string(text.clone()))).entry());
        let key = format!("card-menu:{item}");
        let (x, y, w, h) = anchor;
        self.sidebar.placed.borrow_mut().insert(key.clone(), gpui::Bounds::new(gpui::point(gpui::px(x), gpui::px(y)), gpui::size(gpui::px(w), gpui::px(h))));
        self.open_menu_wide(&key, entries, Side::AboveEnd, None, window, cx);
    }

    /// A sent card's tip (what its chat is doing) over its head, as a control's tip shows.
    pub(crate) fn card_tip(&mut self, item: &str, text: &crate::tips::Tip, anchor: (f32, f32, f32, f32), hovered: bool, window: &mut Window, cx: &mut Context<Self>) {
        let key = format!("card:{item}");
        let (x, y, w, h) = anchor;
        self.tips.anchor(&key, (x, y), (w, h));
        self.tip_hover(&key, &text.clone().side(crate::tips::Side::Above), hovered, window, cx);
    }

    /// The plan docked in a chat's Riepilogo (`Appearance.planPlacement` "panel"), its Riepilogo
    /// pinned open if it was closed: the native card's arrow, as planPlacement.ts `movePlan` does
    /// it from a page. The appearance's push brings the choice to every page.
    pub(crate) fn dock_plan(&mut self, chat: &str, cx: &mut Context<Self>) {
        let Some(model) = self.model.as_mut() else { return };
        let Some(mut appearance) = model.appearance.clone() else { return };
        if appearance.plan_placement != cadrega_core_client::PlanPlacement::Panel {
            appearance.plan_placement = cadrega_core_client::PlanPlacement::Panel;
            if let Ok(value) = serde_json::to_value(&appearance) {
                model.appearance = Some(appearance);
                let client_id = model.client.client_id().to_string();
                let call = model.client.call("appearance.save", serde_json::json!({ "appearance": value, "clientId": client_id }));
                cx.spawn(async move |_, _| {
                    if let Err(error) = call.await {
                        eprintln!("timeline: the plan's place not saved: {error}");
                    }
                })
                .detach();
            }
        }
        if !self.activity_open_of(chat) {
            self.workspace_op(crate::workspace::WorkspaceOp::ActivitySet { owner: chat.to_string(), open: true }, cx);
        }
        cx.notify();
    }

    /// A card extended or reduced from its menu, in the timeline it came from only (`serial`).
    pub(crate) fn toggle_card(&mut self, serial: u64, chat: &str, item: &str, cx: &mut Context<Self>) {
        let mut timelines: Vec<gpui::Entity<NativeTimeline>> = self.native.iter().cloned().chain(self.side.timeline()).collect();
        timelines.extend(self.paired.readers.values().filter_map(|r| r.entity.clone()));
        timelines.extend(self.paired.side.as_ref().and_then(|s| s.reader.entity.clone()));
        if let Some(t) = timelines.into_iter().find(|t| t.read(cx).serial == serial) {
            t.update(cx, |t, cx| t.toggle_card(chat, item, cx));
        }
        cx.notify();
    }

    /// A card's peer on this Mac, as a press on «Messaggio da» went: a chat the agent started
    /// beside the chat in front (⌘: in front), any other in front.
    pub(crate) fn go_to_peer(&mut self, id: &str, front: bool, cx: &mut Context<Self>) {
        let started = self.model.as_ref().and_then(|m| m.state.conversation(id)).is_some_and(|c| c.orchestra.is_some());
        self.open_started(id, front || !started, cx);
    }

    /// The pointer on a chapter's tick of a timeline (`owner`, its serial): the card beside the
    /// ruler, bound to that timeline; off the ruler, the card goes.
    pub(crate) fn chapter_hover(&mut self, chat: ChatKey, owner: u64, run: Option<String>, anchor: Option<(f32, f32, f32, f32)>, window: &mut Window, cx: &mut Context<Self>) {
        use crate::sidebar::cards::Card;
        match (run, anchor) {
            // Its anchor is recorded each frame (`native_frame`), as a row's is.
            (Some(run), Some((x, y, w, h))) => {
                let card = Card::Chapter { chat, run, owner };
                let at = gpui::Bounds::new(gpui::point(gpui::px(x), gpui::px(y)), gpui::size(gpui::px(w), gpui::px(h)));
                self.sidebar.placed.borrow_mut().insert(card.key(), at);
                self.hover_card(card, true, window, cx);
            }
            _ => self.hover_card(Card::Chapter { chat, run: String::new(), owner }, false, window, cx),
        }
    }

    /// Two fingers over an island (shell.rs's wheel, before the list): the diff card's preview
    /// takes them whole, as the web's portal does (nothing past its ends: its page does not
    /// scroll, and the chat is not under it); another island takes them when what is under them
    /// can move their way as they first move, latched with their momentum, else they are the
    /// list's (a nested scroller at its end hands the gesture back, as Chromium chains it). True
    /// when an island took or held the event. Islands are this Mac's timeline's only.
    pub(crate) fn island_wheel(&mut self, e: &crate::switch::Scroll, cx: &mut Context<Self>) -> bool {
        let Some(entity) = self.native.clone().filter(|_| self.current.paired().is_none()) else { return false };
        if matches!(e.phase, gpui::TouchPhase::Started) {
            let under = entity.read(cx).island_at(gpui::point(gpui::px(e.x), gpui::px(e.y))).filter(|id| self.surfaces.placed(id).is_some());
            if crate::switches::island_log().is_some() {
                eprintln!("island {:.1} wheel begins at {:.0},{:.0} over {under:?} (the preview at {:?})", native::epoch_ms(), e.x, e.y, entity.read(cx).diff.shown_in_window());
            }
            self.island_wheel = match under {
                Some(id) if id == DIFF_SURFACE => Some((Some(id), Vec::new())),
                Some(id) => Some((Some(id), vec![e.clone()])),
                None => None,
            };
            if let Some((Some(id), held)) = &self.island_wheel
                && held.is_empty()
            {
                let id = id.clone();
                self.island_scroll(&id, e);
            }
            return self.island_wheel.is_some();
        }
        let Some((owner, held)) = self.island_wheel.as_mut() else { return false };
        let Some(id) = owner.clone() else { return false };
        if !held.is_empty() {
            // Undecided: held back until the fingers first move.
            if e.dy == 0. && e.dx == 0. && matches!(e.phase, gpui::TouchPhase::Moved) {
                held.push(e.clone());
                return true;
            }
            let mut held = std::mem::take(held);
            held.push(e.clone());
            let sideways = e.dx.abs() > e.dy.abs();
            let takes = if sideways { self.surfaces.over_scroller(&id, e.x, e.y) } else { self.surfaces.can_scroll(&id, e.x, e.y, e.dy) };
            if crate::switches::island_log().is_some() {
                eprintln!("island {:.1} wheel {id} {}", native::epoch_ms(), if takes { "takes it" } else { "hands it to the list" });
            }
            if takes {
                for h in &held {
                    self.island_scroll(&id, h);
                }
            } else {
                // The list's, from its beginning.
                self.island_wheel = Some((None, Vec::new()));
                for h in &held {
                    self.native_wheel(h.x, h.y, h.phase, h.dy, false, cx);
                }
            }
            return true;
        }
        self.island_scroll(&id, e);
        true
    }

    fn island_scroll(&mut self, id: &str, e: &crate::switch::Scroll) {
        if let Some((sx, sy)) = self.surfaces.point_in(id, e.x, e.y) {
            self.surfaces.scroll(&self.helper, id, e.phase, e.dx, e.dy, sx, sy);
        }
    }

    /// The timeline that reads the chat in front: this Mac's, or its Computer's reader.
    /// The timeline of the chat the keyboard types at (column.rs `typing_front`: the chat a switch
    /// brings, else the chat in front): this Mac's, or a paired Computer's reader once it is there.
    pub(crate) fn typing_timeline(&self) -> Option<gpui::Entity<NativeTimeline>> {
        match self.typing_front().chat().cloned() {
            Some(key) => self.timeline_of(&key).map(|(e, _)| e.clone()),
            None => self.native.clone(),
        }
    }

    pub(crate) fn front_timeline(&self) -> Option<gpui::Entity<NativeTimeline>> {
        match self.current.chat() {
            Some(key) => self.timeline_of(key).map(|(e, _)| e.clone()),
            None => self.native.clone(),
        }
    }

    /// The native timeline under a point, the one two fingers there scroll (a pinch there is
    /// nobody's: pinch.rs).
    pub(crate) fn native_timeline_at(&self, x: f32, y: f32, cx: &gpui::App) -> Option<gpui::Entity<NativeTimeline>> {
        // In the Panoramica the timeline is a picture: the fingers are the Panoramica's.
        if self.pano.is_some() {
            return None;
        }
        // A side chat's timeline under them (side.rs), else the chat in front's.
        let side = self.paired.side.as_ref().and_then(|s| s.reader.entity.clone()).or_else(|| self.side.timeline()).filter(|e| e.read(cx).contains(x,y));
        side.or_else(|| self.front_timeline()).filter(|entity| entity.read(cx).contains(x, y))
    }

    /// Two fingers on the native timeline: true when it took them. Only the timeline of the chat
    /// in front takes them (a crossing's other one is a picture of where it was).
    pub(crate) fn native_wheel(&mut self, x: f32, y: f32, phase: gpui::TouchPhase, dy: f32, lines: bool, cx: &mut Context<Self>) -> bool {
        let Some(entity) = self.native_timeline_at(x, y, cx) else { return false };
        let now = native::epoch_ms();
        entity.update(cx, |t, cx| {
            if lines { t.wheel_lines(dy, now) } else { t.wheel(phase, dy, now) }
            cx.notify();
        });
        true
    }

    /// The timelines of this frame, each with the Computer it reads: this Mac's, then each
    /// paired Computer's reader.
    fn frame_timelines(&self) -> Vec<(Computer, gpui::Entity<NativeTimeline>)> {
        let mut out: Vec<(Computer, gpui::Entity<NativeTimeline>)> = self.native.iter().map(|e| (Computer::Here, e.clone())).collect();
        out.extend(self.paired.readers.iter().filter_map(|(pin, r)| r.entity.clone().map(|e| (Computer::Paired(pin.clone()), e))));
        out
    }

    /// The run and its decoration belong to the chat named by this front, on its own Computer.
    pub(super) fn run_of(&self, front: &Front) -> Option<(&str, cadrega_core_client::RunActivity)> {
        let key = front.chat()?;
        match key.computer() {
            Computer::Here => {
                let model = self.model.as_ref()?;
                let run = model.state.conversation(key.id())?.run_id.as_deref()?;
                Some((run, model.run_activity(key.id(), run)))
            }
            Computer::Paired(pin) => {
                let entry = self.paired_entry(pin)?;
                let run = entry.rows.iter().find(|c| c.id == key.id())?.run_id.as_deref()?;
                Some((run, entry.run_activity(key.id(), run)))
            }
        }
    }

    /// The frame's native timelines: the chat in front read and stepped, and each chat's
    /// column placed this frame drawn where its timeline goes, at its opacity, or where the
    /// column is scaled (the Panoramica), its picture there (timeline/pictures.rs). The chat in
    /// front pictured when it has been still a moment, and while the Panoramica waits for it.
    /// Read before the columns' ground is drawn (`column_elements` takes their areas).
    ///
    /// Each timeline is given only its own Computer's chats, by their ids there: its places,
    /// clips, grounds, neighbours and read-ahead are split from the window's before any id
    /// reaches it, and a timeline whose Computer's chat is not in front has none in front (its
    /// lists take no input during a crossing). Islands and what a screen reader reads are this
    /// Mac's timeline's only (§19.7).
    #[cfg(test)]
    pub(crate) fn native_frame(&mut self, view: id, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        super::layers::untagged(self.native_frame_by_chat(view, window, cx))
    }

    /// `native_frame`, each element with the chat it is of: a crossing draws each chat whole,
    /// its timeline over its own ground and under the chat coming (shell/layers.rs).
    pub(crate) fn native_frame_by_chat(&mut self, view: id, window: &mut Window, cx: &mut Context<Self>) -> Vec<(Option<Front>, AnyElement)> {
        self.release_page_drawn_reader();
        self.reconcile_side_reader();
        if let Some(side) = &self.paired.side && let Some(pin) = side.child.computer().pin().cloned().filter(|p| self.current.paired() != Some(p)) {
            self.computer_wanted(&pin, cx);
        }
        // Where the chat in front's timeline shows this frame, for its search (find.rs): said below.
        self.find.clear_place(crate::find::Pane::Main);
        let mut timelines = self.frame_timelines();
        let side = self.paired.side.as_ref().map(|s| (Front::Chat(s.child.clone()),s.reader.entity.clone()));
        if let Some((Front::Chat(key),Some(entity))) = &side { timelines.push((key.computer().clone(),entity.clone())); }
        if timelines.is_empty() {
            return Vec::new();
        }
        // Its pages an agent showed keep their places while it shows (`place_pages`), placed
        // where its list is drawn at home: this Mac's timeline only.
        if let Some(local) = self.native.clone() {
            self.island_hosts.push((local, false));
        }
        // Under Settings nothing of the timelines would show. Under the overlay they stay drawn,
        // and its input layer (`modal` in Shell::render) keeps every press and scroll from them.
        if self.covered() {
            ISLANDS.with(|i| i.borrow_mut().clear());
            return Vec::new();
        }
        let now = Instant::now();
        let book = self.pictures.clone();
        let in_pano = self.pano.is_some();
        // A Panoramica waiting for the chat in front's picture goes on once it has it (a
        // picture of what it draws may have been there all along), and the side chat in
        // sight its own (side_pictures.rs).
        self.pano_release(now);
        let pano_resting = self.pano.as_ref().is_some_and(|p| p.spring.resting(0.001) && p.cross.is_none() && !p.holding(now));
        // Each column: live where it is at its own size, else its picture.
        let mut places: Vec<(Front, TRect, (f32, f32, f32), f32)> = Vec::new();
        // Of those, the ones that show only in part (the floating card opening), and the ones
        // drawn on another ground than their column's (the card's).
        let mut clips: Vec<(Front, TRect)> = Vec::new();
        let mut unders: Vec<(Front, gpui::Hsla)> = Vec::new();
        // Of those, the ones whose rows go on under the header and its fade (poses.rs), and
        // under their composer, through the fade into it.
        let mut underlaps: Vec<(Front, f32)> = Vec::new();
        let mut footers: Vec<(Front, f32)> = Vec::new();
        // What a column's fade into its composer is drawn in where it paints its own ground.
        let ground = crate::veil::column_foot_ground(&self.theme);
        let mut scaled: Vec<crate::column::Area> = Vec::new();
        // The chat in front's timeline at home size, wherever it shows.
        let mut front_home: Option<FrontHome> = None;
        for area in &self.column.areas {
            if self.paired_bot_transcript(&area.conversation) { continue; }
            let (t, c) = (area.timeline, area.clip);
            if t.w <= 0. || t.h <= 0. || c.w <= 0. || c.h <= 0. {
                continue;
            }
            if area.picture_only {
                scaled.push(area.clone());
                continue;
            }
            let live = (area.scale - 1.).abs() < 1e-3;
            if live {
                let rect = TRect { x: t.x, y: t.y, w: t.w, h: t.h };
                let column = (area.column.x + area.shift, area.column.w, area.narrow);
                if !places.iter().any(|(c, ..)| *c == area.conversation) {
                    places.push((area.conversation.clone(), rect, column, area.opacity));
                    if c != t {
                        clips.push((area.conversation.clone(), TRect { x: c.x, y: c.y, w: c.w, h: c.h }));
                    }
                    match area.under {
                        Some(under) => unders.push((area.conversation.clone(), under)),
                        None if area.ground => unders.push((area.conversation.clone(), ground)),
                        None => {}
                    }
                    if area.underlap > 0. {
                        underlaps.push((area.conversation.clone(), area.underlap));
                    }
                    if area.footer_under > 0. {
                        footers.push((area.conversation.clone(), area.footer_under));
                    }
                }
                if area.conversation == self.current && front_home.is_none() {
                    front_home = Some(FrontHome { rect, column, live: true, ground: area.ground, opacity: area.opacity });
                }
            } else {
                let h = area.home_timeline;
                if area.conversation == self.current && front_home.is_none() {
                    let column = (area.home_column.x + area.shift / area.scale.max(0.01), area.home_column.w, area.narrow / area.scale.max(0.01));
                    front_home = Some(FrontHome { rect: TRect { x: h.x, y: h.y, w: h.w, h: h.h }, column, live: false, ground: area.ground, opacity: area.opacity });
                }
                scaled.push(area.clone());
            }
        }
        if in_pano && book.as_ref().is_some_and(|b| b.borrow().log) {
            for (chat, rect, _, opacity) in &places {
                eprintln!("picture {:.1} {chat}: live at {:.1},{:.1} {:.1}×{:.1} opacity {:.2} (Panoramica at {:.3}{})", native::epoch_ms(), rect.x, rect.y, rect.w, rect.h, opacity, self.pano.as_ref().map_or(0., |p| p.progress()), if self.pano.as_ref().is_some_and(|p| p.holding(now)) { ", waiting" } else { "" });
            }
        }
        // The chat in front where its column is scaled: laid out at home size only while its
        // picture is to be taken (it has none of that size, or the Panoramica rests).
        let front_key = self.current.chat().cloned().filter(|_| self.native_transcript(&self.current));
        let front_native = front_key.is_some();
        let front_scaled = front_native && front_home.is_some_and(|f| !f.live);
        let front_size = front_home.map(|f| (f.rect.w, f.rect.h));
        let front_run = self.run_of(&self.current);
        let running = front_run.is_some_and(|(_, activity)| !activity.rests());
        // The current picture can be cut to the animated window. Don't
        // synchronously lay it out and capture a different width every frame.
        let wants_front = front_scaled
            && (self.frame.chrome.is_none() || front_key.as_ref().is_some_and(|k| book.as_ref().is_some_and(|b| !b.borrow().pictured(k))))
            && front_key.as_ref().is_some_and(|key| book.as_ref().is_some_and(|b| front_size.is_some_and(|size| !b.borrow().current(key, size)) || pano_resting && b.borrow().may_check(key, now, running)));
        // The chats the moveset may bring in next, read ahead in that order: the one a switch
        // waits for, then the way the walk goes, then behind (`walk_ahead`); in the Panoramica,
        // the spaces above and below first (`pano_ahead`).
        let neighbours_all: Vec<ChatKey> = if in_pano {
            self.pano_ahead()
        } else {
            self.walk_ahead(4, 2).into_iter().filter(|c| self.native_transcript(&Front::Chat(c.clone()))).collect()
        };
        if in_pano && places.is_empty() && !wants_front {
            // Nothing live and nothing to picture: the Panoramica costs the timeline nothing but
            // its read ahead (data only: no layout, no stream, no picture), so that the chat a
            // swipe brings has its page held.
            let now_ms = native::epoch_ms();
            for (computer, entity) in &timelines {
                if side.as_ref().is_some_and(|(_, e)| e.as_ref() == Some(entity)) { continue; }
                let ids: Vec<String> = neighbours_all.iter().filter(|k| k.computer() == computer).map(|k| k.id().to_string()).collect();
                entity.update(cx, |t, cx| t.read_ahead(&ids, now_ms, cx));
            }
            return self.timeline_pictures(&scaled, now);
        }
        let model = self.model.as_ref();
        let appearance = model.and_then(|m| m.appearance.as_ref());
        let style = model.and_then(|m| m.style.as_ref());
        let mode = self.theme.mode;
        // The theme's revision (`restyle`): the look is made again only when it changes. A paired
        // Computer's chats are drawn in this Mac's look.
        let look_key = format!("{}:{}", self.style_rev, cadrega_i18n::locale_gen());
        let icons = appearance.is_some_and(|a| a.timeline_icons);
        let docks_plans = appearance.is_some_and(|a| a.plan_placement == cadrega_core_client::PlanPlacement::Panel);
        let make_look = move || {
            let kit_appearance: Option<crate::kit::Appearance> = appearance.and_then(|a| serde_json::to_value(a).ok()).and_then(|v| serde_json::from_value(v).ok());
            let kit_style: crate::kit::style::StyleDoc = style.and_then(|s| serde_json::to_value(s).ok()).and_then(|v| serde_json::from_value(v).ok()).unwrap_or_else(|| crate::kit::style::StyleDoc::flat().clone());
            crate::timeline::worklog::WorkLook::new(mode, &kit_style, kit_appearance.as_ref(), icons)
        };
        let moving = self.chat_moving();
        // The window as the pages are told it (surfaces.rs `set_window`): their media queries'.
        let window_size = (self.frame.width.round(), self.frame.height.round());
        let mut elements: Vec<(Option<Front>, AnyElement)> = Vec::new();
        let mut front_entity: Option<(Computer, gpui::Entity<NativeTimeline>)> = None;
        for (computer, entity) in timelines {
            // This timeline's own: its Computer's chats, by their ids there.
            let for_child = side.as_ref().is_some_and(|(_,e)| e.as_ref() == Some(&entity));
            let mine = |f: &Front| {
                if for_child != side.as_ref().is_some_and(|(child,_)| child == f) { return None; }
                f.id_on(&computer).map(str::to_string)
            };
            let mut frame_places: Vec<(String, TRect, (f32, f32, f32))> = places.iter().filter_map(|(f, r, col, _)| Some((mine(f)?, *r, *col))).collect();
            let reading = if for_child { &side.as_ref().unwrap().0 } else { &self.current };
            let in_front = mine(reading).filter(|_| front_native);
            if !for_child && wants_front && let (Some(f), Some(id)) = (front_home, in_front.clone()) {
                frame_places.push((id, f.rect, f.column));
            }
            let own_clips: Vec<(String, TRect)> = clips.iter().filter_map(|(f, r)| Some((mine(f)?, *r))).collect();
            let own_unders: Vec<(String, gpui::Hsla)> = unders.iter().filter_map(|(f, u)| Some((mine(f)?, *u))).collect();
            let own_underlaps: Vec<(String, f32)> = underlaps.iter().filter_map(|(f, u)| Some((mine(f)?, *u))).collect();
            let own_footers: Vec<(String, f32)> = footers.iter().filter_map(|(f, u)| Some((mine(f)?, *u))).collect();
            let own: Vec<&ChatKey> = neighbours_all.iter().filter(|k| !for_child && *k.computer() == computer).collect();
            let neighbours: Vec<String> = own.iter().map(|k| k.id().to_string()).collect();
            // The two likeliest, laid out ahead at their columns at home (timeline/native/ahead.rs).
            let ahead: Vec<(String, (f32, f32, f32))> = own.iter().take(2).map(|k| (k.id().to_string(), self.column_home(&Front::Chat((*k).clone())))).collect();
            // The new chat's page, a Bot's own transcript and another Computer's chat have no
            // timeline in front here.
            let current = in_front.clone().unwrap_or_else(|| "new".into());
            let source = if for_child { self.run_of(reading) } else { front_run.filter(|_| in_front.is_some()) };
            let (run, activity) = source.map(|(run, activity)| (Some(run), activity)).unwrap_or_default();
            let approvals = if computer.is_here() { model.map_or(&[][..], |m| m.state.approvals.as_slice()) } else { &[] };
            let (chats_rev, accounts_rev) = match &computer {
                Computer::Here => (model.map_or((0, 0), |m| m.chats_rev()), model.map_or(0, |m| m.state.accounts_revision())),
                Computer::Paired(pin) => ((self.paired.revs.get(pin).copied().unwrap_or(0), self.paired_entry(pin).map_or(0, |e| e.rows.len())), 0),
            };
            // The chats of this Mac whose plan is docked in their open Riepilogo (planPlacement.ts):
            // the choice is the appearance's, the Riepilogo each chat's own. A paired Computer's
            // reader keeps its plan in the chat.
            let docked: Vec<String> = if computer.is_here() && docks_plans {
                frame_places.iter().map(|(id, ..)| id.as_str()).chain(ahead.iter().map(|(id, _)| id.as_str())).chain(in_front.as_deref())
                    .filter(|id| self.activity_open_of(id)).map(str::to_string).collect()
            } else {
                Vec::new()
            };
            let accounts = || match &computer {
                Computer::Here => model.map(|m| m.accounts()).unwrap_or_default(),
                Computer::Paired(pin) => self.paired_entry(pin).map(|e| crate::paired::accounts_of(&e.rows)).unwrap_or_default(),
            };
            let more = entity.update(cx, |t, cx| {
                t.panel_exposure = self.computers.panel_exposure + 1;
                t.reference_context(&self.references.names, self.native_reference_visit());
                t.prepare(
                    Frame { front: &current, run, activity, approvals, labels_on_screen: places.iter().any(|(f, ..)| f == reading), appearance, look_key: &look_key, make_look: &make_look, neighbours: &neighbours, places: &frame_places, clips: &own_clips, unders: &own_unders, window: window_size, now: native::epoch_ms(), moving, ahead: &ahead, chats_rev, accounts_rev, accounts: &accounts, docked: &docked, underlaps: &own_underlaps, footers: &own_footers },
                    window,
                    cx,
                )
            });
            if more {
                window.request_animation_frame();
            }
            if !for_child && in_front.is_some() {
                front_entity = Some((computer.clone(), entity.clone()));
            }
            // Its lists where they are live: what is in front takes the pointer and the keys,
            // watched for its picture.
            for (f, rect, _, opacity) in &places {
                let Some(id) = mine(f) else { continue };
                let watch = book.clone().filter(|_| for_child || *f == self.current && front_native)
                    .zip(f.chat().cloned()).map(|(book, key)| Watch { book, key });
                elements.push((Some(f.clone()), NativeTimeline::element(&entity, &id, *rect, *opacity, watch.clone(), cx)));
                // Take the child's picture only while its real reader is already on screen. Its miniature never waits for one.
                if for_child && !in_pano && !moving && *opacity >= 1. && entity.read(cx).settled(&id) && self.column_ready(f)
                    && let Some(watch) = watch.filter(|w| w.book.borrow().due(&w.key, (rect.w, rect.h), now)) {
                    elements.push((Some(f.clone()), NativeTimeline::picture_element(&entity, &id, *rect, watch, pictures::Take { force: false }, true)));
                }
            }
        }
        // This Mac's timeline's islands and what a screen reader reads of it, while a chat of
        // this Mac's is in front.
        let local_front = front_entity.as_ref().filter(|(c, _)| c.is_here()).map(|(_, e)| e.clone());
        let front_live = front_home.is_some_and(|f| f.live) || !front_native;
        match local_front.filter(|_| !in_pano || front_live) {
            Some(entity) => {
                self.place_islands(view, &entity, window, cx);
                // A message edited in place, its editor where the bubble was, under the composer.
                elements.extend(self.native_edit_element(window, cx).map(|e| (Some(self.current.clone()), e)));
                if let Some(host) = self.island_hosts.iter_mut().find(|h| h.0 == entity) {
                    host.1 = true;
                }
                // What a screen reader reads of the timeline (timeline/access/, marked): the
                // elements brought up to date, and their root put where `timeline_slot` reserved
                // its place.
                let surfaces = &self.surfaces;
                let filled = entity.update(cx, |t, cx| crate::timeline::access::frame(t, window, cx, &|surface| surfaces.accessible(surface).cloned()));
                if let Some(f) = filled {
                    let r = crate::motion::Rect { x: f.rect.x, y: f.rect.y, w: f.rect.w, h: f.rect.h };
                    self.accessibility.fill(TIMELINE_SLOT, f.root, r, f.focused);
                }
            }
            None => {
                ISLANDS.with(|i| i.borrow_mut().clear());
                self.native_islands_away(window, cx);
            }
        }
        // A paired Computer's chat in front: what a screen reader reads of its reader, which has
        // no islands of this Mac's (no page of another Computer's is hosted here).
        let paired_front = front_entity.as_ref().filter(|(c, _)| !c.is_here()).map(|(_, e)| e.clone());
        if let Some(entity) = paired_front.filter(|_| !in_pano || front_live) {
            let filled = entity.update(cx, |t, cx| crate::timeline::access::frame(t, window, cx, &|_| None));
            if let Some(f) = filled {
                let r = crate::motion::Rect { x: f.rect.x, y: f.rect.y, w: f.rect.w, h: f.rect.h };
                self.accessibility.fill(TIMELINE_SLOT, f.root, r, f.focused);
            }
        }
        elements.extend(self.timeline_pictures(&scaled, now));
        let Some((computer, entity)) = front_entity else { return elements };
        let Some(key) = front_key else { return elements };
        // The chat in front's timeline, live at home: where its search's pill stands (find.rs).
        if !in_pano && let Some(home) = front_home.filter(|f| f.live && f.opacity > 0.) {
            let rect = crate::motion::Rect { x: home.rect.x, y: home.rect.y, w: home.rect.w, h: home.rect.h };
            self.find.place(crate::find::Pane::Main, entity.clone(), key.id(), rect, home.opacity);
        }
        // The tick under the pointer on the ruler, where its card's anchor is recorded each
        // frame (the sidebar's rows record theirs so; the map is made again every frame).
        let serial = entity.read(cx).serial;
        if let Some((chat, run, (x, y, w, h))) = entity.read(cx).ruler_hovered()
            && let Some(chat) = ChatKey::new(computer.clone(), &chat)
        {
            let key = crate::sidebar::cards::Card::Chapter { chat, run, owner: serial }.key();
            elements.push((Some(self.current.clone()), gpui::div().absolute().left(gpui::px(x)).top(gpui::px(y)).w(gpui::px(w)).h(gpui::px(h)).child(crate::sidebar::placed(&self.sidebar.placed, &key)).into_any_element()));
        }
        // The chat in front pictured, drawn apart: at home once still a moment and drawing what
        // its picture does not show; at once while the Panoramica waits for it (it is live at
        // home size then, or laid out there out of sight); again while the Panoramica rests.
        if let (Some(book), Some(FrontHome { rect, ground, opacity, .. })) = (book.clone(), front_home) {
            let size = (rect.w, rect.h);
            let settled = entity.read(cx).settled(key.id()) && self.column_ready(&self.current);
            let at_rest = !in_pano && self.moveset_rests();
            let live = !front_scaled;
            let take = if !settled || (self.frame.chrome.is_some() && book.borrow().pictured(&key)) {
                None
            } else if live && in_pano {
                (!book.borrow().current(&key, size) && !book.borrow().asking(&key, now)).then_some(pictures::Take { force: true })
            } else if live {
                (at_rest && ground && opacity >= 1. && book.borrow().due(&key, size, now)).then_some(pictures::Take { force: false })
            } else if wants_front {
                let waits = !book.borrow().current(&key, size);
                (!book.borrow().asking(&key, now)).then_some(pictures::Take { force: waits })
            } else {
                None
            };
            if let Some(take) = take {
                elements.push((Some(self.current.clone()), NativeTimeline::picture_element(&entity, key.id(), rect, Watch { book: book.clone(), key: key.clone() }, take, live)));
            }
            // Local layout work requests its next frame through prepare above. Reader data,
            // composer geometry and completed pictures each notify when they arrive.
        }
        elements
    }

    /// The pictures of the columns scaled this frame, each where its timeline shows, drawn in
    /// the frame as the live lists are: a chat back at its own size has its list in the same
    /// drawable that no longer has its picture.
    fn timeline_pictures(&mut self, scaled: &[crate::column::Area], now: Instant) -> Vec<(Option<Front>, AnyElement)> {
        let log = self.pictures.as_ref().is_some_and(|b| b.borrow().log);
        let mut elements = Vec::new();
        for area in scaled {
            let element = self.timeline_picture_element(area, now);
            let shown = element.is_some();
            elements.extend(element.map(|e| (Some(area.conversation.clone()), e)));
            if log {
                let t = area.timeline;
                eprintln!(
                    "picture {:.1} {}: {} at {:.1},{:.1} {:.1}×{:.1} scale {:.3} opacity {:.2}{}",
                    native::epoch_ms(),
                    area.conversation,
                    if shown { "shown" } else { "NONE" },
                    t.x,
                    t.y,
                    t.w,
                    t.h,
                    area.scale,
                    area.opacity,
                    self.pano.as_ref().map_or(String::new(), |p| format!(" (Panoramica at {:.3}{})", p.progress(), if p.holding(now) { ", waiting" } else { "" })),
                );
            }
        }
        elements
    }
}

/// The pages an agent showed and the window's motion (2026-12-07, a piece of a widget left over
/// the next chat after a swipe): `place_pages` shows a page only in its own chat's column at
/// rest, and `islands.slots`, what it then places, is what the list does not draw the still of.
#[cfg(test)]
mod island_tests {
    use super::*;
    use crate::column::Area;
    use crate::helper::Helper;
    use crate::motion::Rect;
    use crate::timeline::islands::{Candidate, Slot};
    use gpui::Render;

    const FRONT: &str = "30000000-0000-4000-8000-000000000001";
    const OTHER: &str = "30000000-0000-4000-8000-000000000002";
    const PAGE: &str = "island:item";

    fn area(chat: &str) -> Area {
        let rect = Rect { x: 0., y: 0., w: 600., h: 400. };
        Area {
            conversation: Front::here(chat).unwrap(), picture_only: false, column: rect, timeline: rect, clip: rect, opacity: 1., radius: 0., ground: true, under: None,
            shift: 0., narrow: 0., scale: 1., home_column: rect, home_timeline: rect, underlap: 0., footer_under: 0.,
        }
    }

    fn slot(chat: &str) -> Slot {
        let rect = TRect { x: 20., y: 40., w: 300., h: 200. };
        Slot { id: PAGE.into(), conversation: chat.into(), item: "item".into(), frame: rect, clip: rect, generation: 1, shown: true }
    }

    /// Only a column of the page's own chat, drawn by its list at its own size and whole
    /// opacity with something of it showing, is one a page may be placed in.
    #[test]
    fn a_page_s_column_is_its_chat_s_live_at_its_size_and_whole() {
        assert!(island_column(&area(FRONT), FRONT));
        assert!(!island_column(&area(OTHER), FRONT), "another chat's column");
        // The switch's crossing and two fingers holding the chat: its column fades.
        assert!(!island_column(&Area { opacity: 0.88, ..area(FRONT) }, FRONT));
        assert!(!island_column(&Area { opacity: 0.998, ..area(FRONT) }, FRONT));
        assert!(island_column(&Area { opacity: 0.9995, ..area(FRONT) }, FRONT), "whole but for rounding");
        assert!(!island_column(&Area { opacity: 0., ..area(FRONT) }, FRONT));
        // The Panoramica: scaled, or a miniature drawn from its picture.
        assert!(!island_column(&Area { scale: 0.7, ..area(FRONT) }, FRONT));
        assert!(!island_column(&Area { scale: 0.998, ..area(FRONT) }, FRONT));
        assert!(!island_column(&Area { picture_only: true, ..area(FRONT) }, FRONT));
        // Nothing of it shows (the floating card closed).
        let none = Rect { x: 0., y: 0., w: 600., h: 0. };
        assert!(!island_column(&Area { clip: none, ..area(FRONT) }, FRONT));
        assert!(!island_column(&Area { clip: Rect { w: 0., h: 400., ..none }, ..area(FRONT) }, FRONT));
        // A paired Computer's chat of the same id is not this Mac's timeline's.
        let pin = crate::front::Pin::new(&"A".repeat(43)).expect("a pin");
        let paired = ChatKey::new(Computer::Paired(pin), FRONT).expect("a paired chat's key");
        assert!(!island_column(&Area { conversation: Front::Chat(paired), ..area(FRONT) }, FRONT));
    }

    struct Scene { shell: gpui::Entity<Shell>, reader: gpui::Entity<NativeTimeline> }
    impl Render for Scene {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let reader = self.reader.clone();
            self.shell.update(cx, |shell, cx| {
                shell.surfaces.begin_frame();
                shell.island_hosts.push((reader, true));
                shell.place_pages(std::ptr::null_mut(), window, cx);
                shell.surfaces.hide_unplaced();
                shell.surfaces.end_frame();
            });
            gpui::div()
        }
    }

    /// The whole of it, through `place_pages`: at rest the page is this frame's island; while two
    /// fingers hold the chat, a switch crosses, the Panoramica shows, its column fades or is
    /// scaled, or no column is its chat's, it is none (so nothing of it is placed and the list
    /// draws its still), its page open all the while, told its width, and back as the window
    /// rests. A page that says it is ready meanwhile is placed by nothing.
    #[test]
    fn a_page_shows_only_in_its_own_chat_s_column_at_rest_and_keeps_its_place_meanwhile() {
        let mut cx = gpui::TestAppContext::single();
        cx.update(crate::app::init_test);
        let (helper, _wire) = Helper::piped();
        let handle = cx.add_window(|_, cx| {
            let shell = cx.new(|cx| {
                let mut s = Shell::new(helper, cx);
                s.current = Front::here(FRONT).unwrap();
                s.column.areas.push(area(FRONT));
                s
            });
            let reader = cx.new(NativeTimeline::new);
            reader.update(cx, |r, _| {
                let rect = TRect { x: 20., y: 40., w: 300., h: 200. };
                r.islands.frame(&[Candidate { item: "item".into(), conversation: FRONT.into(), frame: rect, clip: rect, still: true }], true, 0.);
            });
            shell.update(cx, |s, _| s.native = Some(reader.clone()));
            Scene { shell, reader }
        });
        // One frame with the window as `set` leaves it; what the frame shows of the page.
        let frame = |cx: &mut gpui::TestAppContext, set: &dyn Fn(&mut Shell)| -> usize {
            handle.update(cx, |scene, _, cx| scene.shell.update(cx, |s, cx| { set(s); cx.notify(); })).unwrap();
            cx.executor().advance_clock(std::time::Duration::from_millis(16));
            cx.simulate_display_frame(handle.into());
            cx.run_until_parked();
            handle.update(cx, |scene, _, cx| {
                assert!(scene.shell.read(cx).surfaces.has(PAGE), "its page keeps its place in the pool");
                assert!(scene.shell.read(cx).surfaces.placed(PAGE).is_none(), "no view: nothing is ever placed here");
                scene.reader.read(cx).islands.slots.len()
            }).unwrap()
        };
        let rest = |s: &mut Shell| { s.switch = None; s.held = 0.; s.pano = None; s.column.areas = vec![area(FRONT)]; };
        assert_eq!(frame(&mut cx, &rest), 1, "at rest in its chat's column: this frame's island");
        // Two fingers hold the chat off its place.
        assert_eq!(frame(&mut cx, &|s| s.held = 30.), 0);
        assert_eq!(frame(&mut cx, &|s| s.held = -0.5), 0);
        handle.update(&mut cx, |scene, _, cx| scene.shell.update(cx, |s, _| {
            // Told the width it is laid out at all the same, and ready meanwhile: placed by nothing.
            assert_eq!(s.surfaces.told(PAGE).and_then(|t| t["island"]["width"].as_f64()), Some(300.));
            s.surfaces.layers(PAGE, 7);
            s.surfaces.ready(&s.helper, PAGE);
            assert!(s.surfaces.is_ready(PAGE) && s.surfaces.placed(PAGE).is_none());
            assert!(!s.native_islands().iter().any(|id| id == PAGE), "nor is the pointer's");
        })).unwrap();
        assert_eq!(frame(&mut cx, &|_| {}), 0, "ready, and still held: none");
        assert_eq!(frame(&mut cx, &rest), 1, "let go: back");
        // A switch crossing.
        assert_eq!(frame(&mut cx, &|s| s.switch = Some(crate::switch::Switch::new(Front::here(OTHER).unwrap(), 1., 0., 0., Instant::now()))), 0);
        assert_eq!(frame(&mut cx, &rest), 1);
        // The Panoramica.
        assert_eq!(frame(&mut cx, &|s| s.pano = Some(crate::pano::Pano::opening(Instant::now()))), 0);
        assert_eq!(frame(&mut cx, &rest), 1);
        // Its column faded, scaled, showing nothing.
        assert_eq!(frame(&mut cx, &|s| s.column.areas = vec![Area { opacity: 0.6, ..area(FRONT) }]), 0);
        assert_eq!(frame(&mut cx, &|s| s.column.areas = vec![Area { scale: 0.7, ..area(FRONT) }]), 0);
        assert_eq!(frame(&mut cx, &|s| s.column.areas = vec![Area { clip: Rect { x: 0., y: 0., w: 600., h: 0. }, ..area(FRONT) }]), 0);
        assert_eq!(frame(&mut cx, &rest), 1);
        // No column of its chat this frame (what its timeline last said is another chat's by now).
        assert_eq!(frame(&mut cx, &|s| s.column.areas = vec![area(OTHER)]), 0);
        assert_eq!(frame(&mut cx, &|s| s.column.areas.clear()), 0);
        assert_eq!(frame(&mut cx, &rest), 1);
        handle.update(&mut cx, |scene, _, cx| scene.shell.update(cx, |s, _| {
            // The window's own word, and a page's that is not the chat in front's timeline's.
            assert!(s.islands_rest());
            assert!(s.island_shows(true, &slot(FRONT)) && !s.island_shows(true, &slot(OTHER)));
            assert!(!s.island_shows(true, &Slot { clip: TRect { w: 0., ..slot(FRONT).clip }, ..slot(FRONT) }), "nothing of it in view");
            assert!(!s.island_shows(false, &slot(FRONT)), "no side chat in sight");
            s.side.pictures.live = Some((OTHER.into(), (300., 200.)));
            assert!(s.island_shows(false, &slot(OTHER)) && !s.island_shows(false, &slot(FRONT)));
            s.held = 4.;
            assert!(!s.islands_rest());
        })).unwrap();
        cx.quit();
    }
}
