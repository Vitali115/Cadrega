//! The native deck of the agents' pages (spec-pip-overlay.md §2, `CADREGA_NATIVE_PIP`): what the
//! helper's Electron window over the shell's draws today (apps/desktop/pip.ts, pip/PipApp.tsx),
//! as the shell's own state. With the switch on the shell asks the helper for the deck on its
//! socket (`pip.native`, again at every `ready`) and hears the cards, their pictures (`rev`), the
//! agent's pointer, the dock and the size; it says back what it shows (`pip.showing`), a dock
//! (`pip.dock`) and a size (`pip.size`). The state and the rules are here; the deck's window
//! (window.rs), its drawing (view.rs) and its gestures (drag.rs) follow the shell's frame through
//! `Shell::pip_frame`, and the shell's pointer through `Shell::pip_hit`. On by default (PR 3): the
//! helper then makes no Electron window for the deck (pip.ts `setNative`), the pill still hears
//! every card. `CADREGA_NATIVE_PIP=0` turns it off: nothing of it runs, no window is made, and the
//! helper's window draws the deck as before.
pub mod cards;
pub mod cursor;
pub mod drag;
pub mod layout;
pub mod pictures;
pub mod view;
pub mod window;

use crate::deck::DeckContext;
use crate::protocol::{FromHelper, PipCursor, PipDock, Request, ShellRect, ToHelper};
use crate::shell::Shell;
use cards::{PipCards, Shown, card_label, deck_tree, tree_cards};
use gpui::{AppContext as _, Context, Pixels, Point as GPoint, Window};
use layout::{Corner, Rect};
use pictures::{Offer, Pictures};
use std::collections::{HashMap, HashSet};
use view::{Card, DeckEvent, PipDeck, Scene};

/// Whether the shell draws the deck itself: on unless `CADREGA_NATIVE_PIP=0` (PR 3's cutover).
#[cfg(not(test))]
pub fn enabled() -> bool {
    switched_on(crate::switches::native_pip())
}

/// The checks' default is off (a check's thread turns it on or off itself, `FORCED`): the shell's
/// other checks read the helper's wire line by line, and a `pip.native` at every `ready` is not
/// theirs. What the app does is `switched_on`'s, checked on its own.
#[cfg(test)]
pub fn enabled() -> bool {
    FORCED.with(std::cell::Cell::get).unwrap_or(false)
}

/// The switch's word: anything but `0` (unset included) is the native deck.
pub(crate) fn switched_on(switch: Option<&str>) -> bool {
    switch.map(str::trim) != Some("0")
}

#[cfg(test)]
thread_local! {
    /// The switch for one check's thread only (the process's environment is every check's):
    /// `Some(true)` the native deck, `Some(false)` the fallback (`CADREGA_NATIVE_PIP=0`), `None` the
    /// checks' default (off).
    pub(crate) static FORCED: std::cell::Cell<Option<bool>> = const { std::cell::Cell::new(None) };
}

/// What the deck shows over the chat in front this frame (PipApp.tsx's `cards`, `more`, `show`).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct DeckView {
    /// The cards shown, front first, by id.
    pub cards: Vec<String>,
    /// The cards left out, said as "+N".
    pub more: usize,
    /// Over the app (not under the pill), the chat at rest, at least one card.
    pub visible: bool,
}

/// The deck's state in the shell: the cards and their order, their pictures, the pointer on each
/// page, where the deck lives and its size (the helper's, pip.json), and what the person chose
/// for this session: a chat's deck hidden, a chat's corner.
pub struct Pip {
    pub cards: PipCards,
    pub pictures: Pictures,
    pub dock: PipDock,
    /// The cards' longest side, in points (100 to 400).
    pub size: f32,
    /// The pointer's last word on each page, by page.
    cursors: HashMap<String, PipCursor>,
    /// «Nascondi per questa chat», until its turn's pages are gone.
    hidden: HashSet<String>,
    /// The corner each chat's deck was left in (Codex remembers it per chat for the session).
    corners: HashMap<String, Corner>,
    /// What the helper was last told the deck shows.
    showing: Option<(Option<String>, Vec<String>)>,
    /// The deck drawn by the shell and its window (PR 2): none while nothing shows.
    pub window: window::DeckWindow,
    /// The checks' chat in front, column and obstacles, in place of the layout's (deck.rs tests those).
    #[cfg(test)]
    pub(crate) context: Option<DeckContext>,
}

impl Default for Pip {
    fn default() -> Self {
        Self {
            cards: PipCards::default(),
            pictures: Pictures::default(),
            dock: PipDock::App,
            size: layout::SIZE_INITIAL as f32,
            cursors: HashMap::new(),
            hidden: HashSet::new(),
            corners: HashMap::new(),
            showing: None,
            window: window::DeckWindow::default(),
            #[cfg(test)]
            context: None,
        }
    }
}

fn clamp_size(size: f32) -> f32 {
    if size.is_finite() { size.clamp(layout::SIZE_MIN as f32, layout::SIZE_MAX as f32) } else { layout::SIZE_INITIAL as f32 }
}

impl Pip {
    /// A word of the helper's about the deck; true if anything the deck draws changed. Every other
    /// message is not the deck's: false.
    pub fn hear(&mut self, message: FromHelper) -> bool {
        match message {
            FromHelper::PipState { dock, size, cards, cursors } => {
                // The helper's whole deck: cards it no longer has leave, their pictures with them.
                let keep: HashSet<&str> = cards.iter().map(|c| c.id.as_str()).collect();
                let gone: Vec<String> = self.cards.list(None).into_iter().filter(|c| !keep.contains(c.id.as_str())).map(|c| c.id.clone()).collect();
                for id in gone {
                    self.forget(&id);
                }
                for card in cards {
                    if self.pictures.offer(&card.id, card.rev, None) != Offer::Stale {
                        self.cards.set(card);
                    }
                }
                self.cursors = cursors.into_iter().map(|c| (c.tab_id.clone(), c)).collect();
                self.set_dock(dock);
                self.size = clamp_size(size);
                true
            }
            FromHelper::PipCard { card, image } => {
                // A card older than the one held (a late word) changes nothing, its marks neither.
                if self.pictures.offer(&card.id, card.rev, image.as_deref()) == Offer::Stale {
                    return false;
                }
                self.cards.set(card);
                true
            }
            FromHelper::PipDrop { id } => self.forget(&id),
            FromHelper::PipCursor(cursor) => {
                self.cursors.insert(cursor.tab_id.clone(), cursor);
                true
            }
            FromHelper::PipDock { dock } => self.set_dock(dock),
            FromHelper::PipSize { size } => {
                let size = clamp_size(size);
                let changed = size != self.size;
                self.size = size;
                changed
            }
            _ => false,
        }
    }

    /// A card left: its picture's texture is retired, the pointer on its page forgotten.
    fn forget(&mut self, id: &str) -> bool {
        self.pictures.drop(id);
        self.cursors.remove(id);
        self.cards.drop(id)
    }

    /// Brought back from the pill, the deck shows again over a chat it had been hidden for.
    fn set_dock(&mut self, dock: PipDock) -> bool {
        let changed = dock != self.dock;
        self.dock = dock;
        if changed && dock == PipDock::App {
            self.hidden.clear();
        }
        changed
    }

    /// A new helper: it numbers its pictures from the start again and says its deck anew
    /// (`pip.state`). The person's choices for the session stay.
    pub fn reset(&mut self) {
        let ids: Vec<String> = self.cards.list(None).into_iter().map(|c| c.id.clone()).collect();
        for id in ids {
            self.forget(&id);
        }
        self.pictures.clear();
        self.cursors.clear();
        self.showing = None;
    }

    pub fn cursor(&self, page: &str) -> Option<&PipCursor> {
        self.cursors.get(page)
    }

    pub fn corner(&self, chat: &str) -> Corner {
        self.corners.get(chat).copied().unwrap_or_default()
    }

    pub fn set_corner(&mut self, chat: &str, corner: Corner) {
        self.corners.insert(chat.to_string(), corner);
    }

    /// «Nascondi per questa chat»: its agents' pages leave the deck until they are gone; the person's own stay.
    pub fn hide(&mut self, chat: &str) {
        if !chat.is_empty() {
            self.hidden.insert(chat.to_string());
        }
    }

    pub fn is_hidden(&self, chat: &str) -> bool {
        self.hidden.contains(chat)
    }

    /// A card behind brought to the front.
    pub fn promote(&mut self, id: &str) {
        self.cards.promote(id);
    }

    /// What the deck shows over the chat in front (PipApp.tsx). A chat hidden for whose pages are
    /// gone (for the chat in front, its tree's too) is hidden no more; the person's own pages do
    /// not count.
    pub fn view(&mut self, context: &DeckContext) -> DeckView {
        let front = context.conversation_id.as_str();
        let (tree, _) = deck_tree(front, &context.chats);
        let agents = |cards: Vec<&crate::protocol::PipCardMeta>| cards.into_iter().filter(|c| !c.pinned).count();
        let gone: Vec<String> = self
            .hidden
            .iter()
            .filter(|h| if h.as_str() == front { agents(self.cards.list_of(&tree)) == 0 } else { agents(self.cards.list(Some(h))) == 0 })
            .cloned()
            .collect();
        for h in gone {
            self.hidden.remove(&h);
        }
        let shown = Shown { presented: context.presented, presented_page: context.presented_page.as_deref(), hidden: self.hidden.contains(front) };
        let (cards, more) = tree_cards(&self.cards, front, &tree, shown);
        let cards: Vec<String> = cards.into_iter().map(|c| c.id.clone()).collect();
        let visible = self.dock == PipDock::App && context.area.is_some() && !cards.is_empty();
        DeckView { cards, more, visible }
    }

    /// What the deck shows, for the helper's budget of pictures (pip-budget.ts), when it changed:
    /// the front card and every card in view; nothing while it shows nothing.
    pub fn showing(&mut self, view: &DeckView) -> Option<ToHelper> {
        let ids = if view.visible { view.cards.clone() } else { Vec::new() };
        let told = (ids.first().cloned(), ids);
        if self.showing.as_ref() == Some(&told) {
            return None;
        }
        self.showing = Some(told.clone());
        Some(ToHelper::PipShowing { front: told.0, ids: told.1 })
    }
}

impl Shell {
    /// A helper said `ready` (one started again included, with a new pid): with the switch on, it is
    /// asked for the deck on this socket, and the deck the shell held of the one before is let go.
    pub(crate) fn pip_ready(&mut self) {
        self.pip_ready_with(enabled());
    }

    fn pip_ready_with(&mut self, on: bool) {
        if !on {
            return;
        }
        self.pip.reset();
        self.helper.send(&ToHelper::PipNative { on: true });
    }

    /// The helper's word about the deck (`pip.state`, `pip.card`…), the shell's only with the switch on.
    pub(crate) fn pip_hear(&mut self, message: FromHelper) -> bool {
        self.pip_hear_with(message, enabled())
    }

    fn pip_hear_with(&mut self, message: FromHelper, on: bool) -> bool {
        on && self.pip.hear(message)
    }

    /// Each frame, once the chats are placed (beside `tell_deck`): the deck as the shell lays it,
    /// its pictures decoded for the cards it shows, its window opened, sized or let go once the frame
    /// is over. With the switch off nothing of it runs and no window is made.
    pub(crate) fn pip_frame(&mut self, moving: bool, window: &mut Window, cx: &mut Context<Self>) {
        if enabled() {
            self.pip_frame_on(moving, window, cx);
        }
    }

    pub(super) fn pip_frame_on(&mut self, moving: bool, window: &mut Window, cx: &mut Context<Self>) {
        #[cfg(test)]
        let context = self.pip.context.clone().unwrap_or_else(|| self.deck_context(moving));
        #[cfg(not(test))]
        let context = self.deck_context(moving);
        let view = self.pip.view(&context);
        if self.helper.is_up()
            && let Some(told) = self.pip.showing(&view)
        {
            self.helper.send(&told);
        }
        // Textures only for the cards shown and those still leaving; decodings for those shown.
        let drawn: Vec<String> = self.pip.window.deck.as_ref().map(|d| d.read(cx).drawn()).unwrap_or_default();
        self.pip.pictures.keep_textures(view.cards.iter().chain(&drawn).map(String::as_str));
        if view.visible {
            for job in self.pip.pictures.jobs(view.cards.iter().map(String::as_str)) {
                let (id, rev) = (job.id.clone(), job.rev);
                cx.spawn(async move |shell, cx| {
                    let image = cx.background_spawn(async move { job.run() }).await;
                    let _ = shell.update(cx, |shell, cx| {
                        if shell.pip.pictures.decoded(&id, rev, image) {
                            cx.notify();
                        }
                    });
                })
                .detach();
            }
        }
        let retired = self.pip.pictures.take_retired();
        if view.visible && self.pip.window.deck.is_none() {
            let deck = cx.new(PipDeck::new);
            self.pip.window.events = Some(cx.subscribe_in(&deck, window, |shell, _, event: &DeckEvent, window, cx| shell.pip_event(event.clone(), window, cx)));
            self.pip.window.deck = Some(deck);
        }
        match self.pip.window.deck.clone() {
            Some(deck) => {
                let scene = self.pip_scene(&context, &view);
                deck.update(cx, |d, cx| {
                    d.retire(retired);
                    d.set_scene(scene, cx);
                });
                // Without a window (a Collaudo in the background) there is no exit to see.
                if !view.visible && self.pip.window.windowed && self.pip.window.handle.is_none() {
                    self.pip.window.let_go();
                }
            }
            None => {
                for image in retired {
                    cx.drop_image(image, Some(window));
                }
            }
        }
        let size = (self.frame.width, self.frame.height);
        if self.pip.window.work(size) && !std::mem::replace(&mut self.pip.window.syncing, true) {
            cx.defer_in(window, |shell, window, cx| {
                shell.pip.window.syncing = false;
                shell.pip_window_sync(window, cx);
            });
        }
        if let Some(handle) = self.pip.window.handle {
            crate::popover::beneath(handle, &mut self.pip.window.beneath, cx);
        }
    }

    /// What the deck draws, in points: the layout's rectangles times the app's zoom (spec §2.4,
    /// parity with the helper's window at 100 %).
    fn pip_scene(&self, context: &DeckContext, view: &DeckView) -> Scene {
        let z = self.surfaces.zoom().max(0.01) as f64;
        let points = |r: &ShellRect| Rect::new(r.x as f64 * z, r.y as f64 * z, r.width as f64 * z, r.height as f64 * z);
        let front = context.conversation_id.as_str();
        let (_, chats) = deck_tree(front, &context.chats);
        let cards = view
            .cards
            .iter()
            .filter_map(|id| {
                let meta = self.pip.cards.get(id)?.clone();
                let label = card_label(&meta, front, &chats).cloned();
                Some(Card { image: self.pip.pictures.image(id).cloned(), cursor: self.pip.cursor(id).cloned(), label, meta })
            })
            .collect();
        Scene {
            cards,
            more: view.more,
            area: context.area.as_ref().map(points),
            obstacles: context.obstacles.iter().map(points).collect(),
            corner: self.pip.corner(front),
            size: self.pip.size as f64,
            zoom: z,
            owner: front.to_string(),
            shown: view.visible,
            reduce: crate::motion::reduced_cached(),
        }
    }

    /// The pointer over the shell's window: on a card or a control the deck's window takes it from
    /// now on (spec §2.2, 2). Nothing at all while no deck shows (the switch off included).
    pub(crate) fn pip_hit(&mut self, at: GPoint<Pixels>, cx: &mut Context<Self>) {
        let Some(deck) = self.pip.window.deck.clone() else { return };
        deck.update(cx, |d, cx| d.shell_pointer((f32::from(at.x), f32::from(at.y)), cx));
    }

    /// The front card pressed: its page in a panel. A page of a chat started under the one in front
    /// (or the person's own page from any chat) opens in the front chat's panel. Over a new chat (no
    /// chat yet, `owner` ""), in the new chat's own panel ("new", "new:<n>"): never in a chat named
    /// by the page's profile (a page browsed in a new chat is the browser's home's, no chat at all).
    pub(crate) fn pip_open_request(&self, card: crate::protocol::PipCardMeta, owner: String) -> Request {
        let front = if owner.is_empty() { self.current.is_draft().then(|| self.current.local()).flatten().map(str::to_string) } else { Some(owner) };
        let place = front.filter(|front| card.conversation_id != *front);
        Request::PageShow { conversation_id: card.conversation_id, page_id: card.id, place }
    }

    /// What the deck asks.
    fn pip_event(&mut self, event: DeckEvent, window: &mut Window, cx: &mut Context<Self>) {
        match event {
            DeckEvent::Open { card, owner } => {
                let request = self.pip_open_request(card, owner);
                self.windows_request("pip", request, window, cx);
            }
            DeckEvent::Promote(id) => {
                self.pip.promote(&id);
                cx.notify();
            }
            DeckEvent::Corner { chat, corner } => {
                self.pip.set_corner(&chat, corner);
                cx.notify();
            }
            DeckEvent::Size(size) => {
                let size = clamp_size(size as f32);
                if size != self.pip.size {
                    self.pip.size = size;
                    self.helper.send(&ToHelper::PipSize { size });
                    cx.notify();
                }
            }
            DeckEvent::Hide(chat) => {
                self.pip.hide(&chat);
                cx.notify();
            }
            DeckEvent::Dock => {
                self.pip.set_dock(PipDock::Pill);
                self.helper.send(&ToHelper::PipDock { dock: PipDock::Pill, show: None });
                cx.notify();
            }
            DeckEvent::Unpin(id) => self.browser_command_from(crate::panel::browser::Chosen::Deck(id), crate::panel::browser::Command::Pip(false), cx),
            DeckEvent::Video(id) => self.browser_command_from(crate::panel::browser::Chosen::Deck(id), crate::panel::browser::Command::VideoPip, cx),
            DeckEvent::Interactive(on) => {
                if let Some(handle) = self.pip.window.handle {
                    self::window::interactive(handle, on, cx);
                }
            }
            DeckEvent::Gone => {
                self.pip.window.let_go();
                cx.notify();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::cards::tests::card;
    use super::pictures::tests::jpeg;
    use super::*;
    use crate::protocol::{PipCardMeta, PipChat, PipCursorKind, PipFrame, ShellRect};
    use serde_json::{Value, json};

    fn meta(id: &str, chat: &str, rev: u64) -> PipCardMeta {
        PipCardMeta { rev, active: rev as f64, ..card(id, chat) }
    }
    fn heard(p: &mut Pip, v: Value) -> bool {
        p.hear(serde_json::from_value(v).unwrap())
    }
    fn ids(p: &Pip) -> Vec<String> {
        p.cards.list(None).into_iter().map(|c| c.id.clone()).collect()
    }
    fn context(front: &str, chats: Vec<PipChat>) -> DeckContext {
        DeckContext { conversation_id: front.into(), area: Some(ShellRect { x: 0., y: 0., width: 800., height: 600. }), chats, ..Default::default() }
    }

    #[test]
    fn hears_the_state_then_each_card_its_pictures_by_number() {
        let mut p = Pip::default();
        let state = json!({ "type": "pip.state", "dock": "app", "size": 320, "cards": [meta("a", "c", 1), meta("b", "c", 2)], "cursors": [] });
        assert!(heard(&mut p, state));
        assert_eq!((ids(&p), p.size, p.dock), (vec!["a".to_string(), "b".into()], 320., PipDock::App));
        // Each card's picture follows.
        assert!(heard(&mut p, json!({ "type": "pip.card", "card": meta("a", "c", 1), "image": jpeg(8, 8, [1, 2, 3]) })));
        assert_eq!(p.pictures.rev("a"), Some(1));
        let jobs = p.pictures.jobs(["a"]);
        for job in jobs {
            let image = job.run();
            assert!(p.pictures.decoded(&job.id, job.rev, image));
        }
        let first = p.pictures.image("a").cloned().unwrap();
        // The marks alone (held): the picture stays.
        let held = PipCardMeta { held: Some(crate::protocol::PipHeld { until: 9., field: false }), ..meta("a", "c", 1) };
        assert!(heard(&mut p, json!({ "type": "pip.card", "card": held })));
        assert!(p.cards.get("a").unwrap().held.is_some());
        assert!(std::sync::Arc::ptr_eq(p.pictures.image("a").unwrap(), &first));
        // A newer picture, then a late older one: the older one changes nothing, its marks neither.
        assert!(heard(&mut p, json!({ "type": "pip.card", "card": meta("a", "c", 5), "image": jpeg(8, 8, [9, 9, 9]) })));
        assert!(!heard(&mut p, json!({ "type": "pip.card", "card": PipCardMeta { title: "late".into(), ..meta("a", "c", 3) }, "image": jpeg(8, 8, [0, 0, 0]) })));
        assert_eq!((p.pictures.rev("a"), p.cards.get("a").unwrap().title.as_str()), (Some(5), "a"));
        // Dropped: the card goes, its texture retired for the window to let go.
        assert!(heard(&mut p, json!({ "type": "pip.drop", "id": "a" })));
        assert_eq!(ids(&p), ["b"]);
        assert_eq!(p.pictures.take_retired().len(), 1);
        assert!(!heard(&mut p, json!({ "type": "pip.drop", "id": "a" })));
        // A new state without `b`: it leaves.
        assert!(heard(&mut p, json!({ "type": "pip.state", "dock": "pill", "size": 50, "cards": [], "cursors": [] })));
        assert!(ids(&p).is_empty());
        assert_eq!((p.dock, p.size), (PipDock::Pill, 100.), "the size kept to 100..400");
        assert!(!heard(&mut p, json!({ "type": "surface.ready", "id": "x" })), "not the deck's");
    }

    #[test]
    fn hears_the_pointer_the_dock_and_the_size() {
        let mut p = Pip::default();
        let pointer = json!({ "type": "pip.cursor", "tabId": "a", "kind": "appear", "x": 4, "y": 5, "animate": false, "frame": { "width": 800, "height": 500 } });
        assert!(heard(&mut p, pointer));
        let c = p.cursor("a").unwrap();
        assert_eq!((c.kind, c.x, c.frame), (PipCursorKind::Appear, 4., PipFrame { width: 800., height: 500. }));
        assert!(heard(&mut p, json!({ "type": "pip.size", "size": 250 })));
        assert!(!heard(&mut p, json!({ "type": "pip.size", "size": 250 })));
        p.hide("c");
        assert!(heard(&mut p, json!({ "type": "pip.dock", "dock": "pill" })));
        assert!(p.is_hidden("c"));
        // Back from the pill: shown again over the chat it was hidden for.
        assert!(heard(&mut p, json!({ "type": "pip.dock", "dock": "app" })));
        assert!(!p.is_hidden("c"));
        assert!(!heard(&mut p, json!({ "type": "pip.dock", "dock": "app" })));
    }

    #[test]
    fn shows_the_tree_over_the_chat_at_rest_and_tells_the_helper_once() {
        let mut p = Pip::default();
        for (id, chat, rev) in [("own", "c", 1), ("kid-page", "kid", 2), ("else", "b", 3)] {
            p.hear(FromHelper::PipCard { card: meta(id, chat, rev), image: None });
        }
        let ctx = context("c", vec![PipChat { id: "kid".into(), title: "Kid".into(), provider: "demo".into(), depth: 0 }]);
        let view = p.view(&ctx);
        assert_eq!(view, DeckView { cards: vec!["own".into(), "kid-page".into()], more: 0, visible: true });
        let told = p.showing(&view).unwrap();
        assert_eq!(serde_json::to_value(&told).unwrap(), json!({ "type": "pip.showing", "front": "own", "ids": ["own", "kid-page"] }));
        assert!(p.showing(&view).is_none(), "said once");
        // Not at rest: nothing visible, and the helper hears the deck shows nothing.
        let aside = p.view(&DeckContext { area: None, ..ctx.clone() });
        assert!(!aside.visible);
        assert_eq!(serde_json::to_value(p.showing(&aside).unwrap()).unwrap(), json!({ "type": "pip.showing", "front": null, "ids": [] }));
        // Under the pill: nothing over the chat.
        p.dock = PipDock::Pill;
        assert!(!p.view(&ctx).visible);
        p.dock = PipDock::App;
        // Hidden for this chat until its tree's agent pages are gone; then shown again.
        p.hide("c");
        assert!(p.view(&ctx).cards.is_empty());
        p.hear(FromHelper::PipDrop { id: "own".into() });
        assert!(p.view(&ctx).cards.is_empty(), "the started chat's page is still there");
        assert!(p.is_hidden("c"));
        p.hear(FromHelper::PipDrop { id: "kid-page".into() });
        p.view(&ctx);
        assert!(!p.is_hidden("c"), "its pages gone, the chat is hidden no more");
        // The corner, per chat, for the session.
        assert_eq!(p.corner("c"), Corner::TopRight);
        p.set_corner("c", Corner::BottomLeft);
        assert_eq!((p.corner("c"), p.corner("b")), (Corner::BottomLeft, Corner::TopRight));
        // A new helper: its deck from the start, the person's choices kept.
        p.hear(FromHelper::PipCard { card: meta("else", "b", 9), image: Some(jpeg(4, 4, [0, 0, 0])) });
        p.reset();
        assert!(ids(&p).is_empty() && p.pictures.rev("else").is_none());
        assert_eq!(p.corner("c"), Corner::BottomLeft);
        assert!(p.showing(&DeckView::default()).is_some(), "a new helper hears what the deck shows");
    }

    // --- The shell's side: asked at every ready, heard only with the switch on. ---

    struct Blank;
    impl gpui::Render for Blank {
        fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl gpui::IntoElement {
            gpui::div()
        }
    }

    fn with_shell(f: impl FnOnce(&mut Shell, &mut std::os::unix::net::UnixStream)) {
        use gpui::AppContext;
        let mut cx = gpui::TestAppContext::single();
        cx.update(crate::app::init_test);
        let window = cx.add_window(|_, _| Blank);
        let (helper, mut wire) = crate::helper::Helper::piped();
        let shell = cx.new(|cx| Shell::new(helper, cx));
        window.update(&mut cx, |_, _, cx| shell.update(cx, |s, _| f(s, &mut wire))).expect("the test window");
    }

    fn lines(wire: &mut std::os::unix::net::UnixStream) -> Vec<Value> {
        use std::io::Read;
        wire.set_nonblocking(true).unwrap();
        let mut data = String::new();
        if let Err(err) = wire.read_to_string(&mut data) {
            assert_eq!(err.kind(), std::io::ErrorKind::WouldBlock);
        }
        data.lines().map(|l| serde_json::from_str(l).unwrap()).collect()
    }

    #[test]
    fn every_ready_asks_again_for_the_deck_only_with_the_switch_on() {
        with_shell(|s, wire| {
            lines(wire);
            // Off (`CADREGA_NATIVE_PIP=0`): nothing said, nothing heard.
            s.pip_ready_with(false);
            assert!(lines(wire).is_empty());
            assert!(!s.pip_hear_with(FromHelper::PipCard { card: meta("a", "c", 1), image: None }, false));
            assert!(s.pip.cards.is_empty());
            // On: asked at a ready, and again at the next one (a helper started again, a new pid).
            s.pip_ready_with(true);
            assert_eq!(lines(wire), [json!({ "type": "pip.native", "on": true })]);
            assert!(s.pip_hear_with(FromHelper::PipCard { card: meta("a", "c", 1), image: None }, true));
            assert_eq!(s.pip.cards.len(), 1);
            s.pip_ready_with(true);
            assert_eq!(lines(wire), [json!({ "type": "pip.native", "on": true })]);
            assert!(s.pip.cards.is_empty(), "the old helper's cards are let go");
        });
    }

    /// The app's switch: the native deck unless `CADREGA_NATIVE_PIP=0` (PR 3); unset, empty or any
    /// other word is the native deck.
    #[test]
    fn the_switch_is_on_by_default_and_off_only_at_zero() {
        assert!(switched_on(None), "unset: the native deck");
        for on in ["1", "", "yes", "true"] {
            assert!(switched_on(Some(on)), "{on:?}");
        }
        for off in ["0", " 0", "0\n"] {
            assert!(!switched_on(Some(off)), "{off:?}: the fallback");
        }
        // This process's own word, whatever it is, reads without fail.
        let _ = switched_on(crate::switches::native_pip());
    }

    /// `CADREGA_NATIVE_PIP=0`, the fallback: the deck's `pip.context` is what it always was, and
    /// nothing else of the deck goes on the wire; on, every `ready` asks for the deck.
    #[test]
    fn the_fallback_says_nothing_of_the_deck_and_the_native_deck_asks_for_it() {
        FORCED.with(|f| f.set(Some(false)));
        with_shell(|s, wire| {
            lines(wire);
            assert!(!enabled());
            s.pip_ready();
            assert!(lines(wire).is_empty());
            assert!(!s.pip_hear(FromHelper::PipCard { card: meta("a", "c", 1), image: None }));
            assert!(s.pip.cards.is_empty());
        });
        FORCED.with(|f| f.set(Some(true)));
        with_shell(|s, wire| {
            lines(wire);
            assert!(enabled());
            s.pip_ready();
            assert_eq!(lines(wire), [json!({ "type": "pip.native", "on": true })]);
            assert!(s.pip_hear(FromHelper::PipCard { card: meta("a", "c", 1), image: None }));
            assert_eq!(s.pip.cards.len(), 1);
        });
        FORCED.with(|f| f.set(None));
    }
}
