//! Two pills that float over the chat, in our Riepilogo's clothes (kit/panel_theme.rs
//! `SummaryInk`: its card's ground, rim, hairline and shadow, as a capsule): the search in a
//! chat (⌘F) and the zoom's readout (⌘+, ⌘−, ⌘0).
//!
//! **The search** is each pane's own. A pane is a place a chat's native timeline shows: the
//! chat in front (`Pane::Main`), a side chat beside it (`Pane::Side`, side.rs). Each pane's pill
//! is kept by pane and chat (`Finds::pills`), and each searches its own timeline
//! (timeline/native/finding.rs): two can be open at once, each with its words, its hits and its
//! place. A pill goes with its chat: another chat in its pane closes it.
//!
//! - **Whose ⌘F it is** (`route`): the side chat's while the person is in it (its composer has
//!   the keys, its timeline was pressed last, its own pill has them, or it is the chat of a full
//!   view); never the window's while a browser tab has the keys (the page keeps its own ⌘F);
//!   nobody's under Settings, a window-wide layer or the Panoramica; else the chat in front's.
//! - **Its keys**: the pill's field is the shell's own (textfield.rs), and holds the keyboard
//!   as a press does (keyboard.rs `Pressed::Field`): no page has the keys meanwhile and no
//!   composer takes them back, frame after frame, until it lets go or the person presses
//!   elsewhere. Return goes to the next hit, ⇧Return to the one before, Escape closes and the
//!   keys go back where they go without it; ⌘G and ⇧⌘G go on from wherever the keyboard is while
//!   the pill stays open.
//! - **Its shape** (`Look`): a lens, the field and «×» while nothing is typed; with words, the
//!   count («1/4», or «0 risultati»), a hairline and the two arrows come in beside them.
//!
//! **The zoom's readout** shows when the zoom changes (`app::zoom`), says the percentage, offers
//! «Ripristina» while it is not 100 %, and goes two seconds after the last change; the wait
//! starts again when the pointer leaves it (`ZoomHud`).
use crate::kit::elements::surface;
use crate::kit::fonts::Tracking;
use crate::kit::icon;
use crate::kit::style::Corners;
use crate::kit::text::Typeset;
use crate::kit::theme::Surface;
use crate::motion::Rect;
use crate::shell::Shell;
use crate::sidebar::style::{kind, text_width};
use crate::textfield::{FieldEvent, FieldStyle, TextField};
use crate::timeline::native::NativeTimeline;
use crate::tips::{Tip, tipped};
use gpui::{
    AnyElement, App, AppContext as _, ClickEvent, Context, Entity, Focusable, InteractiveElement, IntoElement, MouseButton, ParentElement, PathBuilder, SharedString,
    StatefulInteractiveElement, Styled, Subscription, Window, canvas, div, point, px,
};
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// A pill's height, how far it stands from its pane's right edge and from its timeline's top,
/// and the room between two pills.
pub const PILL_H: f32 = 36.;
pub const MARGIN: f32 = 12.;
pub const TOP: f32 = 10.;
pub const GAP: f32 = 8.;
/// The search's pill with nothing typed, the least and the most it is with words, and the least
/// a narrow pane leaves it.
pub const COMPACT_W: f32 = 232.;
pub const WORDS_MIN_W: f32 = 290.;
pub const WORDS_MAX_W: f32 = 340.;
const LEAST_W: f32 = 168.;
/// What the pill holds besides its field and its count, with words: its padding (12, 6), the
/// lens (15) and its gap (8), the count's margins (8, 8), the hairline (1) and its gap (4), the
/// two arrows (24 each), the gap before «×» (2) and «×» (24).
const WORDS_FIXED_W: f32 = 12. + 15. + 8. + 8. + 8. + 1. + 4. + 24. + 24. + 2. + 24. + 6.;
/// The room its field keeps beside them.
const FIELD_W: f32 = 110.;

/// A place a chat's native timeline shows in the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Pane {
    /// The chat in front.
    Main,
    /// A side chat, in the panel beside it or over the whole view.
    Side,
}

impl Pane {
    fn name(self) -> &'static str {
        match self {
            Pane::Main => "main",
            Pane::Side => "side",
        }
    }
}

/// Who has the keyboard when ⌘F is pressed, as far as the search is concerned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Keys {
    /// A search's own field, of that pane.
    Find(Pane),
    /// The side chat's composer.
    SideField,
    /// A browser tab: its page, or its address.
    Browser,
    /// Anything else: the chat in front's composer, a tool's page, a native press, nobody.
    Other,
}

/// Whose keys a page's are, by its name: the side chat's composer's; a browser's, where it is
/// the page of the browser tab in front (`browser_page`) or a paired Computer's browser; any
/// other page's (the chat in front's composer, a page an agent showed, a tool's tab).
pub fn page_keys(id: &str, browser_page: Option<&str>) -> Keys {
    if id == crate::side::SIDE_COMPOSER {
        Keys::SideField
    } else if browser_page == Some(id) || crate::remote_tab::is_browser(id) {
        Keys::Browser
    } else {
        Keys::Other
    }
}

/// What the window knows of who has the keyboard (`keys`).
#[derive(Clone, Copy, Debug, Default)]
pub struct Held<'a> {
    /// A search's own field has the window's focus: its pane.
    pub find: Option<Pane>,
    /// A side chat is over the whole view: every key there is its own.
    pub side_full: bool,
    /// The page with the keys, and the page of the browser tab in front, if one is.
    pub page: Option<&'a str>,
    pub browser_page: Option<&'a str>,
    /// With no page having them: the browser's address has the focus, or the side chat's
    /// native composer.
    pub address: bool,
    pub side_composer: bool,
}

/// Who has the keyboard, for ⌘F.
pub fn keys(held: &Held) -> Keys {
    if let Some(pane) = held.find {
        return Keys::Find(pane);
    }
    if held.side_full {
        return Keys::SideField;
    }
    match held.page {
        Some(id) => page_keys(id, held.browser_page),
        None if held.address => Keys::Browser,
        None if held.side_composer => Keys::SideField,
        None => Keys::Other,
    }
}

/// What ⌘F is decided from (`route`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Scene {
    /// Settings, a window-wide layer or the Panoramica shows: no pill opens over them.
    pub covered: bool,
    /// The chat in front's native timeline shows, and a side chat's.
    pub main: bool,
    pub side: bool,
    pub keys: Keys,
    /// The pane whose timeline was pressed last.
    pub touched: Pane,
}

/// The pane ⌘F opens its search in, or none: the key is not the window's then (a browser tab
/// with the keyboard keeps it for its page), or there is nothing to search.
pub fn route(s: &Scene) -> Option<Pane> {
    if s.covered || s.keys == Keys::Browser {
        return None;
    }
    let shown = |pane: Pane| match pane {
        Pane::Main => s.main,
        Pane::Side => s.side,
    };
    let wanted = match s.keys {
        Keys::Find(pane) => pane,
        Keys::SideField => Pane::Side,
        Keys::Other | Keys::Browser => s.touched,
    };
    // The pane the person is in; where that one shows no timeline, the other.
    [wanted, Pane::Main, Pane::Side].into_iter().find(|pane| shown(*pane))
}

/// The pane ⌘G and ⇧⌘G step in: the one ⌘F would open if its search is open, else the other
/// one's if that is; none with no search open, or a browser tab holding the keys.
pub fn step_route(s: &Scene, open: impl Fn(Pane) -> bool) -> Option<Pane> {
    let first = route(s)?;
    let other = if first == Pane::Main { Pane::Side } else { Pane::Main };
    [first, other].into_iter().find(|pane| open(*pane))
}

/// The pill's shape, from what is typed and what was found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Look {
    /// Nothing typed: the lens, the field, «×».
    Compact,
    /// Words, and none of them in the chat.
    Nothing,
    /// Words found: the one stood on, counted from one, and how many.
    Counted { at: usize, of: usize },
}

impl Look {
    pub fn of(query: &str, (at, of): (usize, usize)) -> Look {
        if query.is_empty() {
            Look::Compact
        } else if of == 0 {
            Look::Nothing
        } else {
            Look::Counted { at: at.clamp(1, of), of }
        }
    }

    /// What the pill says beside the field: nothing while nothing is typed (never «0/0»).
    pub fn words(&self) -> Option<String> {
        match self {
            Look::Compact => None,
            Look::Nothing => Some(cadrega_i18n::t("shell.header.0Results").into()),
            Look::Counted { at, of } => Some(format!("{at}/{of}")),
        }
    }

    /// The widest its count gets while the chat has as many hits: what its box is as wide as,
    /// so the arrows do not move as the count goes up («8» is the widest figure).
    pub fn widest(&self) -> Option<String> {
        match self {
            Look::Counted { of, .. } => {
                let figures = "8".repeat(of.to_string().len());
                Some(format!("{figures}/{figures}"))
            }
            other => other.words(),
        }
    }

    /// The arrows have somewhere to go.
    pub fn steps(&self) -> bool {
        matches!(self, Look::Counted { .. })
    }
}

/// How wide the search's pill is: compact with nothing typed; with words, wide enough for its
/// count and its arrows, between `WORDS_MIN_W` and `WORDS_MAX_W`; never wider than its pane
/// leaves it (`room`: the pane's width within its margins).
pub fn find_width(look: &Look, count_w: f32, room: f32) -> f32 {
    let room = room.max(LEAST_W);
    match look {
        Look::Compact => COMPACT_W.min(room),
        _ => (WORDS_FIXED_W + count_w + FIELD_W).clamp(WORDS_MIN_W, WORDS_MAX_W).min(room),
    }
}

/// Where a pane's pills go: the right edge they end at, their top, and the room they have.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slot {
    pub left: f32,
    pub right: f32,
    pub top: f32,
}

impl Slot {
    pub fn room(&self) -> f32 {
        (self.right - self.left).max(0.)
    }
}

/// A pane's slot: the top right of its timeline (`area`), within the margins. Where our
/// Riepilogo's card is docked there (`avoid`, a window of its own over the chat: what is under
/// it does not show), the slot ends before the card; with no room left beside it, under it.
pub fn slot(area: Rect, avoid: Option<Rect>) -> Slot {
    let home = Slot { left: area.x + MARGIN, right: area.x + area.w - MARGIN, top: area.y + TOP };
    let Some(card) = avoid else { return home };
    let over = card.x < home.right && card.x + card.w > home.left && card.y < home.top + PILL_H && card.y + card.h > home.top;
    if !over {
        return home;
    }
    let beside = Slot { right: card.x - GAP, ..home };
    let under = Slot { top: card.y + card.h + GAP, ..home };
    if beside.room() >= COMPACT_W || under.top + PILL_H > area.y + area.h {
        beside
    } else {
        under
    }
}

/// Where the zoom's readout goes, `w` wide: its slot's top right; with the search's pill there
/// (`find`: its box), beside it to its left where the pane has the room, else under it. Never
/// over it, and `GAP` away.
pub fn zoom_at(slot: Slot, find: Option<Rect>, w: f32) -> (f32, f32) {
    let Some(find) = find else { return (slot.right - w, slot.top) };
    let beside = find.x - GAP - w;
    if beside >= slot.left { (beside, find.y) } else { (slot.right - w, find.y + find.h + GAP) }
}

/// A width on its way to another, 160 ms, easing out: a pill grows and shrinks, it does not jump.
#[derive(Clone, Copy, Debug, Default)]
pub struct Glide {
    from: f32,
    to: f32,
    since: Option<Instant>,
}

impl Glide {
    const TIME: f32 = 0.16;

    /// The value now on its way to `to`, and whether it is still moving. The first one asked is
    /// where it starts.
    pub fn toward(&mut self, to: f32, now: Instant) -> (f32, bool) {
        let Some(since) = self.since else {
            *self = Glide { from: to, to, since: Some(now) };
            return (to, false);
        };
        let at = |from: f32, to: f32, since: Instant| {
            let t = (now.saturating_duration_since(since).as_secs_f32() / Self::TIME).clamp(0., 1.);
            (from + (to - from) * (1. - (1. - t).powi(3)), t < 1.)
        };
        if (to - self.to).abs() > 0.25 {
            let (here, _) = at(self.from, self.to, since);
            *self = Glide { from: here, to, since: Some(now) };
        }
        let (here, moving) = at(self.from, self.to, self.since.unwrap_or(since));
        (here, moving && (self.to - self.from).abs() > 0.25)
    }

    /// How far along it is, 0 to 1 (what fades in with it): 1 at rest, and where it started at
    /// the width it has (a pill that opens as wide as it is shows whole at once).
    pub fn progress(&self, now: Instant) -> f32 {
        match self.since {
            Some(since) if (self.to - self.from).abs() > 0.25 => (now.saturating_duration_since(since).as_secs_f32() / Self::TIME).clamp(0., 1.),
            _ => 1.,
        }
    }
}

/// The zoom as the readout says it: a whole percentage of the factor pages are drawn at.
pub fn percent(factor: f32) -> i32 {
    (factor * 100.).round() as i32
}

/// The zoom's readout: shown when the zoom changes, gone `LINGER` after the last change, the
/// wait held while the pointer is on it and started again when it leaves.
#[derive(Debug, Default)]
pub struct ZoomHud {
    shown: bool,
    percent: i32,
    hovered: bool,
    /// Counted up at each change and each time the pointer leaves: the wait armed before is void.
    wait: u64,
    width: Glide,
}

impl ZoomHud {
    pub const LINGER: Duration = Duration::from_secs(2);

    /// The zoom changed (or was asked to, at its end): shown at `factor`. The wait to arm.
    pub fn bump(&mut self, factor: f32) -> u64 {
        self.shown = true;
        self.percent = percent(factor);
        self.wait += 1;
        self.wait
    }

    /// The pointer came on it or left it. Leaving, a new wait to arm: it is never gone under
    /// the pointer, nor the moment the pointer moves off.
    pub fn hover(&mut self, hovered: bool) -> Option<u64> {
        let left = self.hovered && !hovered;
        self.hovered = hovered;
        (left && self.shown).then(|| {
            self.wait += 1;
            self.wait
        })
    }

    /// The wait armed as `wait` is over: gone, unless the zoom changed since, or the pointer
    /// is on it (its leaving arms another). True if it went.
    pub fn expire(&mut self, wait: u64) -> bool {
        let goes = self.shown && wait == self.wait && !self.hovered;
        if goes {
            self.shown = false;
            self.hovered = false;
        }
        goes
    }

    /// The percentage it says, while it shows.
    pub fn shown(&self) -> Option<i32> {
        self.shown.then_some(self.percent)
    }

    /// «Ripristina» is offered: only away from 100 %.
    pub fn resets(&self) -> bool {
        self.shown && self.percent != 100
    }
}

/// Where a pane's timeline shows this frame, and whose it is.
#[derive(Clone)]
pub(crate) struct Place {
    pub entity: Entity<NativeTimeline>,
    /// The chat, as its timeline names it.
    pub chat: String,
    /// Its timeline's place in the window.
    pub rect: Rect,
    pub opacity: f32,
}

/// A pane's search: its field, and what it looks for.
pub(crate) struct Pill {
    field: Entity<TextField>,
    query: String,
    /// The timeline it searches (a side chat's is made again after a while out of sight).
    entity: Entity<NativeTimeline>,
    /// The theme its field was last dressed in (`Shell::style_rev`).
    styled: u64,
    width: Glide,
    _events: Subscription,
}

/// The pills' state, the window's.
#[derive(Default)]
pub(crate) struct Finds {
    /// Each open search, by its pane and its chat.
    pills: HashMap<(Pane, String), Pill>,
    /// Where each pane's timeline shows this frame (shell/timeline.rs, side.rs).
    main: Option<Place>,
    side: Option<Place>,
    /// The pane whose timeline was pressed last (`Pane::Main` at first).
    touched: Option<Pane>,
    /// Where the chat in front's pill was drawn this frame: the zoom's readout stands clear of it.
    drawn: Option<Rect>,
    pub(crate) zoom: ZoomHud,
}

impl Finds {
    /// This frame's places are told again by what draws the timelines.
    pub(crate) fn clear_place(&mut self, pane: Pane) {
        match pane {
            Pane::Main => self.main = None,
            Pane::Side => self.side = None,
        }
    }

    pub(crate) fn place(&mut self, pane: Pane, entity: Entity<NativeTimeline>, chat: &str, rect: Rect, opacity: f32) {
        let place = Some(Place { entity, chat: chat.to_owned(), rect, opacity });
        match pane {
            Pane::Main => self.main = place,
            Pane::Side => self.side = place,
        }
    }

    fn place_of(&self, pane: Pane) -> Option<&Place> {
        match pane {
            Pane::Main => self.main.as_ref(),
            Pane::Side => self.side.as_ref(),
        }
    }

    /// A timeline of this pane was pressed.
    pub(crate) fn touched(&mut self, pane: Pane) {
        self.touched = Some(pane);
    }

    /// The open search of a pane's chat in view, if it has one.
    fn open_in(&self, pane: Pane) -> Option<(&(Pane, String), &Pill)> {
        let chat = &self.place_of(pane)?.chat;
        self.pills.iter().find(|((p, c), _)| *p == pane && c == chat)
    }

    /// Whether any search is open (for the checks).
    #[cfg(test)]
    pub(crate) fn open_count(&self) -> usize {
        self.pills.len()
    }
}

fn capsule(s: &Surface) -> Surface {
    Surface { radius: 999., ..s.clone() }
}

/// An arrow's head, up or down, in the text's colour where it is drawn.
fn chevron(up: bool) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |bounds, _, window, _| {
            let color = window.text_style().color;
            let c = bounds.center();
            let dy = if up { 1. } else { -1. };
            let mut path = PathBuilder::stroke(px(1.5));
            path.move_to(c + point(px(-4.), px(2.25 * dy)));
            path.line_to(c + point(px(0.), px(-2.25 * dy)));
            path.line_to(c + point(px(4.), px(2.25 * dy)));
            if let Ok(path) = path.build() {
                window.paint_path(path, color);
            }
        },
    )
    .size(px(16.))
}

impl Shell {
    /// Who has the keyboard now, for ⌘F (`keys`).
    fn find_keys(&self, window: &Window, cx: &App) -> Keys {
        let find = self.find.pills.iter().find(|(_, pill)| pill.field.read(cx).focus_handle(cx).is_focused(window)).map(|((pane, _), _)| *pane);
        let side_chat = self.find.side.as_ref().map(|p| p.chat.as_str());
        let browser_page = self.front_browser_page();
        keys(&Held {
            find,
            side_full: self.keyboard_names.side(),
            page: self.surfaces.focused.as_deref(),
            browser_page: browser_page.as_deref(),
            address: self.panel.browser.address_focused(window, cx) || self.computers.browser.address.as_ref().is_some_and(|(_, field)| field.read(cx).focus_handle(cx).is_focused(window)),
            side_composer: side_chat.is_some() && self.composer.focused_target(window, cx).map(|target| target.key()) == side_chat,
        })
    }

    /// The page of the browser tab in front of the open panel, if a browser's is in front.
    fn front_browser_page(&self) -> Option<String> {
        let panel = self.panel_of(&self.current);
        let active = panel.active.as_ref().filter(|_| panel.open)?;
        panel.tabs.iter().find(|t| &t.id == active).and_then(crate::shell::browser_page)
    }

    fn find_scene(&self, window: &Window, cx: &App) -> Scene {
        Scene {
            covered: self.modal() || self.native_overlay().is_some() || self.pano_showing(),
            main: self.find.main.is_some(),
            side: self.find.side.is_some(),
            keys: self.find_keys(window, cx),
            touched: self.find.touched.unwrap_or(Pane::Main),
        }
    }

    /// The pane ⌘F opens its search in now, and the one ⌘G steps in (app.rs: the menu's items
    /// are the window's only while there is one).
    pub(crate) fn find_routes(&self, window: &Window, cx: &App) -> (Option<Pane>, Option<Pane>) {
        let scene = self.find_scene(window, cx);
        (route(&scene), step_route(&scene, |pane| self.find.open_in(pane).is_some()))
    }

    /// ⌘F: the search of the pane the person is in, opened; open already, its field takes the
    /// keys again with what is typed selected whole.
    pub(crate) fn find_open(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(pane) = self.find_routes(window, cx).0 else { return };
        let Some(place) = self.find.place_of(pane).cloned() else { return };
        self.close_popovers(cx);
        let key = (pane, place.chat.clone());
        match self.find.pills.get(&key) {
            Some(pill) => {
                pill.field.update(cx, |field, cx| {
                    let typed = field.text().to_string();
                    field.set_text(typed, cx);
                });
            }
            None => {
                let style = self.find_field_style();
                let field = cx.new(|cx| TextField::new(cadrega_i18n::t("shell.header.findInChat"), style, cx));
                let events = cx.subscribe_in(&field, window, |shell, field, event: &FieldEvent, window, cx| {
                    let Some(key) = shell.find.pills.iter().find(|(_, pill)| &pill.field == field).map(|(key, _)| key.clone()) else { return };
                    match event {
                        FieldEvent::Changed { text, .. } => shell.find_typed(&key, text, cx),
                        FieldEvent::Submit(_) => shell.find_step_in(&key, true, cx),
                        FieldEvent::Cancel => shell.find_close(&key, window, cx),
                        _ => {}
                    }
                });
                place.entity.update(cx, |t, _| t.find_set(&place.chat, ""));
                self.find.pills.insert(key.clone(), Pill { field, query: String::new(), entity: place.entity.clone(), styled: self.style_rev, width: Glide::default(), _events: events });
            }
        }
        self.find_take_keys(&key, window, cx);
    }

    fn find_field_style(&self) -> FieldStyle {
        let ink = &self.theme.panel.summary;
        FieldStyle { text: ink.ink, placeholder: ink.quiet, caret: ink.ink, selection: self.theme.accent.opacity(0.38), size: 13. }
    }

    /// The keys to a search's field, and kept there: no page has them and no composer takes
    /// them back while it holds them (keyboard.rs `Pressed::Field`), every frame and at every
    /// key; the window's focus is the field's, which the frame leaves alone meanwhile (shell.rs
    /// `follow_keyboard_under`).
    fn find_take_keys(&mut self, key: &(Pane, String), window: &mut Window, cx: &mut Context<Self>) {
        let Some(focus) = self.find.pills.get(key).map(|pill| pill.field.read(cx).focus_handle(cx)) else { return };
        if !focus.is_focused(window) || !self.keyboard.at_field(self.keyboard_names.press_scope()) {
            // What was being composed in the page that had the keys is committed there first.
            if let Some(page) = self.surfaces.focused.clone() {
                self.surfaces.finish_composition(&self.helper, &page);
            }
            self.keyboard.field_pressed(self.keyboard_names.press_scope().to_owned());
            self.settle_keyboard();
            self.keyboard_follow.held();
            window.focus(&focus);
        }
        cx.notify();
    }

    /// What is typed in a search's field: looked for in its timeline.
    fn find_typed(&mut self, key: &(Pane, String), text: &str, cx: &mut Context<Self>) {
        let Some(pill) = self.find.pills.get_mut(key) else { return };
        pill.query = text.to_owned();
        pill.entity.update(cx, |t, cx| {
            t.find_set(&key.1, text);
            cx.notify();
        });
        cx.notify();
    }

    fn find_step_in(&mut self, key: &(Pane, String), forward: bool, cx: &mut Context<Self>) {
        let Some(pill) = self.find.pills.get(key) else { return };
        pill.entity.update(cx, |t, cx| {
            t.find_step(&key.1, forward);
            cx.notify();
        });
        cx.notify();
    }

    /// ⌘G and ⇧⌘G, Return and ⇧Return in the field, the pill's arrows: the next hit, or the one
    /// before, of the pane the person is in (the other's, if only that one has a search open).
    pub(crate) fn find_step(&mut self, forward: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(pane) = self.find_routes(window, cx).1 else { return };
        let Some(key) = self.find.open_in(pane).map(|(key, _)| key.clone()) else { return };
        self.find_step_in(&key, forward, cx);
    }

    /// A search closed (Escape, its «×», its chat gone from its pane): its marks go, and the keys
    /// it held go back where they go without it, in its own pane: the chat in front's composer,
    /// or the side chat's own beside it.
    fn find_close(&mut self, key: &(Pane, String), window: &mut Window, cx: &mut Context<Self>) {
        let Some(pill) = self.find.pills.remove(key) else { return };
        pill.entity.update(cx, |t, cx| {
            t.find_close(&key.1);
            cx.notify();
        });
        cx.notify();
        if !pill.field.read(cx).focus_handle(cx).is_focused(window) {
            return;
        }
        let place = self.find.place_of(key.0).filter(|p| p.chat == key.1).cloned();
        self.keyboard.forget_field();
        // Beside the chat in front, the keys' own way back is to the chat in front's composer:
        // the side chat's search gives them to the side chat, as a press in it does.
        if let (Pane::Side, false, Some(place)) = (key.0, self.keyboard_names.side(), place) {
            self.find.touched = Some(Pane::Side);
            let native = crate::front::Front::here(&place.chat).filter(|front| self.native_footer(front));
            if let Some(front) = native {
                self.keyboard.composer_pressed(self.keyboard_names.press_scope());
                self.settle_keyboard();
                self.focus_editor(&crate::composer::host::target(&front), window, cx);
                self.keyboard_follow.again();
                return;
            }
            if self.surfaces.has(crate::side::SIDE_COMPOSER) {
                self.press_keyboard(Some(crate::side::SIDE_COMPOSER));
                self.settle_keyboard();
                self.keyboard_follow.again();
                window.focus(&self.surface_focus);
                return;
            }
        }
        self.settle_keyboard();
        self.keyboard_follow.again();
        window.focus(&self.focus);
    }

    /// The chat a pane holds now, as its timeline names it: what a pill is kept for.
    fn find_pane_chat(&self, pane: Pane) -> Option<String> {
        match pane {
            Pane::Main => self.current.chat().map(|key| key.id().to_owned()),
            Pane::Side => {
                let panel = self.panel_of(&self.current);
                let active = panel.active.as_ref().filter(|_| panel.open)?;
                let chat = panel.tabs.iter().find(|t| &t.id == active).and_then(|t| self.side_chat_of(t))?;
                (self.current.local() != Some(chat.as_str())).then_some(chat)
            }
        }
    }

    /// Whether a pane still holds a chat: it shows there this frame, or is the one the pane is
    /// for (while nothing of it is drawn: the Panoramica, a layer over the window).
    fn find_holds(&self, pane: Pane, chat: &str) -> bool {
        self.find.place_of(pane).is_some_and(|p| p.chat == chat) || self.find_pane_chat(pane).as_deref() == Some(chat)
    }

    /// Once a frame, after the timelines are placed and before the keys are settled: a search
    /// goes with its chat (another chat in its pane closes it), follows the theme and its
    /// timeline, and never holds the keys where it does not show.
    pub(crate) fn find_follow(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.find.pills.is_empty() {
            return;
        }
        let gone: Vec<(Pane, String)> = self.find.pills.keys().filter(|(pane, chat)| !self.find_holds(*pane, chat)).cloned().collect();
        for key in gone {
            self.find_close(&key, window, cx);
        }
        let hidden = self.modal() || self.native_overlay().is_some() || self.pano_showing();
        let style = self.find_field_style();
        let rev = self.style_rev;
        let (mut unseen, mut focused) = (false, false);
        let keys: Vec<(Pane, String)> = self.find.pills.keys().cloned().collect();
        for key in keys {
            let place = self.find.place_of(key.0).filter(|p| p.chat == key.1).cloned();
            let Some(pill) = self.find.pills.get_mut(&key) else { continue };
            if pill.styled != rev {
                pill.styled = rev;
                pill.field.update(cx, |field, cx| field.set_style(style, cx));
            }
            let has_keys = pill.field.read(cx).focus_handle(cx).is_focused(window);
            focused |= has_keys;
            unseen |= has_keys && (hidden || place.is_none());
            if let Some(place) = place {
                // Its timeline made again (a side chat back in sight), or its chat's view (let
                // go while out of sight): told again what is looked for.
                pill.entity = place.entity.clone();
                if place.entity.read(cx).find_count(&key.1).is_none() {
                    let query = pill.query.clone();
                    place.entity.update(cx, |t, _| t.find_set(&key.1, &query));
                }
            }
        }
        // Not shown, a field takes no key: what is typed would go where nobody sees it.
        if unseen {
            window.focus(&self.focus);
            focused = false;
        }
        let scope = self.keyboard_names.press_scope().to_owned();
        match (focused, self.keyboard.at_field(&scope)) {
            // The keys held for a field that no longer has the window's focus (it went elsewhere
            // without a press: a layer over the window, the Panoramica): let go, they go where
            // they go without it.
            (false, true) => {
                self.keyboard.forget_field();
                self.keyboard_follow.again();
            }
            // The window's focus given back to a field without a press (a layer closed gives it
            // back where it was: overlay/mod.rs): the keys are the field's again, and held.
            (true, false) => {
                self.keyboard.field_pressed(scope);
                self.settle_keyboard();
                self.keyboard_follow.held();
            }
            _ => {}
        }
    }

    /// The zoom changed (app.rs `zoom`): its readout shows, and goes `ZoomHud::LINGER` later.
    pub(crate) fn zoom_bumped(&mut self, cx: &mut Context<Self>) {
        let wait = self.find.zoom.bump(crate::zoom::factor(self.zoom));
        self.zoom_linger(wait, cx);
        cx.notify();
    }

    fn zoom_linger(&mut self, wait: u64, cx: &mut Context<Self>) {
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(ZoomHud::LINGER).await;
            let _ = this.update(cx, |shell, cx| {
                if shell.find.zoom.expire(wait) {
                    cx.notify();
                }
            });
        })
        .detach();
    }

    /// A round button of a pill: its glyph, its tip, what a press does; with nothing to do, dim.
    fn pill_button(&self, id: &'static str, pane: Pane, glyph: AnyElement, tip: Tip, enabled: bool, on: impl Fn(&mut Shell, &mut Window, &mut Context<Shell>) + 'static, cx: &mut Context<Self>) -> AnyElement {
        let ink = &self.theme.panel.summary;
        let (rest, lit, ground) = (ink.dots, ink.ink, ink.hover);
        let key = format!("find-{id}-{}", pane.name());
        let button = div()
            .id(SharedString::from(key.clone()))
            .relative()
            .flex()
            .flex_none()
            .items_center()
            .justify_center()
            .size(px(24.))
            .rounded_full()
            .text_color(if enabled { rest } else { rest.opacity(0.38) })
            .child(glyph);
        if !enabled {
            return button.into_any_element();
        }
        let button = button.cursor_pointer().hover(move |s| s.bg(ground).text_color(lit)).on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, window, cx| {
            cx.stop_propagation();
            on(shell, window, cx);
        }));
        tipped(button, key, tip, &self.sidebar.placed, cx).into_any_element()
    }

    /// A pane's search pill, where its timeline shows.
    fn find_pill(&mut self, pane: Pane, now: Instant, window: &mut Window, cx: &mut Context<Self>) -> Option<(AnyElement, Rect)> {
        let place = self.find.place_of(pane)?.clone();
        let key = (pane, place.chat.clone());
        let count = place.entity.read(cx).find_count(&place.chat).unwrap_or((0, 0));
        let theme = self.theme.clone();
        let ink = &theme.panel.summary;
        let type_ = kind(13., 18., 400., Tracking::Body);
        let small = kind(12.5, 18., 400., Tracking::Body);
        // Clear of our Riepilogo's card where it is docked over the chat in front.
        let avoid = if pane == Pane::Main { self.panel.summary.shown_rect() } else { None };
        let slot = slot(place.rect, avoid);
        let pill = self.find.pills.get_mut(&key)?;
        let look = Look::of(&pill.query, count);
        let count_w = look.widest().map_or(0., |widest| text_width(window, &widest, small, theme.font).ceil() + 2.);
        let (w, moving) = pill.width.toward(find_width(&look, count_w, slot.room()), now);
        let coming = pill.width.progress(now);
        let field = pill.field.clone();
        if moving {
            window.request_animation_frame();
        }
        let rect = Rect { x: slot.right - w, y: slot.top, w, h: PILL_H };
        // What it holds, cut to the capsule while it grows or shrinks; its shadow is not.
        let mut row = div()
            .size_full()
            .flex()
            .items_center()
            .pl(px(12.))
            .pr(px(6.))
            .rounded_full()
            .overflow_hidden()
            .child(div().flex_none().text_color(ink.quiet).child(icon("search").size(px(15.))))
            .child(div().flex_1().min_w_0().ml(px(8.)).child(field));
        if let Some(words) = look.words() {
            let steps = look.steps();
            let mut counter = div().flex_none().ml(px(8.)).mr(px(8.)).w(px(count_w)).flex().justify_end().whitespace_nowrap().text_color(ink.quiet).typeset(small, theme.font).opacity(coming).child(words);
            counter.text_style().get_or_insert_with(Default::default).font_features = Some(crate::sidebar::end::tabular());
            let (up, down) = (key.clone(), key.clone());
            row = row
                .child(counter)
                .child(div().flex_none().w(px(1.)).h(px(16.)).mr(px(4.)).bg(ink.rule).opacity(coming))
                .child(self.pill_button("prev", pane, chevron(true).into_any_element(), Tip::new(cadrega_i18n::t("shell.header.previous")).keys("⇧⌘G"), steps, move |shell, _, cx| shell.find_step_in(&up, false, cx), cx))
                .child(self.pill_button("next", pane, chevron(false).into_any_element(), Tip::new(cadrega_i18n::t("shell.header.next")).keys("⌘G"), steps, move |shell, _, cx| shell.find_step_in(&down, true, cx), cx))
                .child(div().flex_none().w(px(2.)));
        } else {
            row = row.child(div().flex_none().w(px(4.)));
        }
        let close = key.clone();
        let row = row.child(self.pill_button("close", pane, icon("close").size(px(14.)).into_any_element(), Tip::new(cadrega_i18n::t("common.close")).keys("Esc"), true, move |shell, window, cx| shell.find_close(&close, window, cx), cx));
        let take = key.clone();
        let capsule = surface(&capsule(&ink.card), Corners::Round)
            .id(SharedString::from(format!("find-pill-{}", pane.name())))
            .absolute()
            .left(px(rect.x))
            .top(px(rect.y))
            .w(px(rect.w))
            .h(px(rect.h))
            .opacity(place.opacity)
            .occlude()
            .key_context("FindPill")
            .text_color(ink.ink)
            .typeset(type_, theme.font)
            // A press anywhere on it is the field's: its keys, and nothing under it pressed.
            .on_mouse_down(MouseButton::Left, cx.listener(move |shell: &mut Shell, _, window, cx| {
                cx.stop_propagation();
                shell.find_take_keys(&take, window, cx);
            }))
            .child(row);
        Some((capsule.into_any_element(), rect))
    }

    /// The zoom's readout: the percentage, and «Ripristina» away from 100 %.
    fn zoom_pill(&mut self, slot: Slot, find: Option<Rect>, now: Instant, window: &mut Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let percent = self.find.zoom.shown()?;
        let resets = self.find.zoom.resets();
        let theme = self.theme.clone();
        let ink = &theme.panel.summary;
        let type_ = kind(13., 18., 500., Tracking::Body);
        let small = kind(12.5, 18., 500., Tracking::Body);
        // As wide as its widest figures: the pill does not twitch from 91 % to 110 %.
        let figures = text_width(window, &format!("{}%", "8".repeat(percent.to_string().len().max(3))), type_, theme.font).ceil() + 2.;
        let label = cadrega_i18n::t("shell.sidebar.restore");
        let button_w = text_width(window, label, small, theme.font).ceil() + 2. * 10.;
        let wanted = if resets { 14. + figures + 10. + 1. + 6. + button_w + 6. } else { 14. + figures + 14. };
        let (w, moving) = self.find.zoom.width.toward(wanted, now);
        let coming = self.find.zoom.width.progress(now);
        if moving {
            window.request_animation_frame();
        }
        let (x, y) = zoom_at(slot, find, w);
        let mut value = div().flex_none().w(px(figures)).flex().justify_center().whitespace_nowrap().child(format!("{percent}%"));
        value.text_style().get_or_insert_with(Default::default).font_features = Some(crate::sidebar::end::tabular());
        let mut row = div().size_full().flex().items_center().pl(px(14.)).rounded_full().overflow_hidden().child(value);
        if resets {
            // A button standing on the card, in the style's own material (`SummaryInk::raised`),
            // lit under the pointer as the card's rows are.
            let lit = ink.hover;
            let reset = surface(&capsule(&ink.raised), Corners::Round)
                .id("zoom-reset")
                .flex_none()
                .h(px(24.))
                .w(px(button_w))
                .cursor_pointer()
                .text_color(ink.ink)
                .typeset(small, theme.font)
                .child(div().absolute().inset_0().rounded_full().hover(move |s| s.bg(lit)))
                .child(div().absolute().inset_0().flex().items_center().justify_center().whitespace_nowrap().child(label))
                .on_click(cx.listener(|shell: &mut Shell, _: &ClickEvent, _, cx| {
                    cx.stop_propagation();
                    crate::app::actual_size(shell, cx);
                }));
            row = row
                .child(div().flex_none().w(px(1.)).h(px(16.)).ml(px(10.)).mr(px(6.)).bg(ink.rule).opacity(coming))
                .child(div().flex_none().opacity(coming).child(reset));
        }
        let capsule = surface(&capsule(&ink.card), Corners::Round)
            .id("zoom-pill")
            .absolute()
            .left(px(x))
            .top(px(y))
            .w(px(w))
            .h(px(PILL_H))
            .occlude()
            .text_color(ink.ink)
            .typeset(type_, theme.font)
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            // Under the pointer it stays: «Ripristina» is never gone as it is reached for.
            .on_hover(cx.listener(|shell: &mut Shell, hovered: &bool, _, cx| {
                if let Some(wait) = shell.find.zoom.hover(*hovered) {
                    shell.zoom_linger(wait, cx);
                }
            }))
            .child(row);
        Some(capsule.into_any_element())
    }

    /// This frame's pills, over the timelines and the header: each pane's search where its
    /// timeline shows (none under Settings, a window-wide layer or the Panoramica), and the
    /// zoom's readout at the chat in front's top right, clear of its search.
    pub(crate) fn find_elements(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let now = Instant::now();
        let mut elements = Vec::new();
        self.find.drawn = None;
        if !(self.modal() || self.native_overlay().is_some() || self.pano_showing()) {
            for pane in [Pane::Main, Pane::Side] {
                if let Some((element, rect)) = self.find_pill(pane, now, window, cx) {
                    if pane == Pane::Main {
                        self.find.drawn = Some(rect);
                    }
                    elements.push(element);
                }
            }
        }
        if self.find.zoom.shown().is_some() {
            // The chat in front's timeline, else the workspace's top right.
            let (area, avoid) = match self.find.main.as_ref() {
                Some(place) => (place.rect, self.panel.summary.shown_rect()),
                None => (self.frame.regions().workspace, None),
            };
            let drawn = self.find.drawn;
            elements.extend(self.zoom_pill(slot(area, avoid), drawn, now, window, cx));
        }
        elements
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scene(keys: Keys) -> Scene {
        Scene { covered: false, main: true, side: true, keys, touched: Pane::Main }
    }

    #[test]
    fn command_f_opens_the_search_of_the_pane_the_person_is_in() {
        // Nothing in particular has the keys (the chat in front's composer, a native press on
        // its timeline, nobody): the chat in front's.
        assert_eq!(route(&scene(Keys::Other)), Some(Pane::Main));
        // The side chat's composer has them: the side chat's.
        assert_eq!(route(&scene(Keys::SideField)), Some(Pane::Side));
        // The side chat's timeline was pressed last, and no page has the keys: the side chat's.
        assert_eq!(route(&Scene { touched: Pane::Side, ..scene(Keys::Other) }), Some(Pane::Side));
        // A search's own field has them: that pane's again (its words selected), whichever was pressed last.
        assert_eq!(route(&Scene { touched: Pane::Main, ..scene(Keys::Find(Pane::Side)) }), Some(Pane::Side));
        assert_eq!(route(&Scene { touched: Pane::Side, ..scene(Keys::Find(Pane::Main)) }), Some(Pane::Main));
        // No side chat in sight: the chat in front's, whatever was pressed before it went.
        assert_eq!(route(&Scene { side: false, touched: Pane::Side, ..scene(Keys::Other) }), Some(Pane::Main));
        assert_eq!(route(&Scene { side: false, ..scene(Keys::SideField) }), Some(Pane::Main));
        // A side chat over the whole view (the chat in front's timeline does not show): its own.
        assert_eq!(route(&Scene { main: false, ..scene(Keys::Other) }), Some(Pane::Side));
        // No native timeline at all (a new chat's page, a tool over the whole view): nothing to search.
        assert_eq!(route(&Scene { main: false, side: false, ..scene(Keys::Other) }), None);
    }

    #[test]
    fn a_browser_tab_keeps_its_command_f_and_no_pill_opens_over_a_layer() {
        // The browser's page or its address has the keys: the key is the page's, not the window's.
        assert_eq!(route(&scene(Keys::Browser)), None);
        assert_eq!(route(&Scene { touched: Pane::Side, ..scene(Keys::Browser) }), None);
        assert_eq!(step_route(&scene(Keys::Browser), |_| true), None, "⌘G too");
        // A browser tab in front that the person is not in (the composer has the keys): the chat's.
        assert_eq!(route(&scene(Keys::Other)), Some(Pane::Main));
        // Settings, a window-wide layer, the Panoramica: no pill over them, whoever has the keys.
        for keys in [Keys::Other, Keys::SideField, Keys::Find(Pane::Main), Keys::Find(Pane::Side), Keys::Browser] {
            assert_eq!(route(&Scene { covered: true, ..scene(keys) }), None, "{keys:?}");
            assert_eq!(step_route(&Scene { covered: true, ..scene(keys) }, |_| true), None, "{keys:?}");
        }
    }

    #[test]
    fn who_has_the_keyboard_is_read_from_the_page_and_the_field_that_have_it() {
        let side = crate::side::SIDE_COMPOSER;
        // The chat in front's composer (the native column's page, a web column's chat page), a
        // page an agent showed, a tool's tab that is no browser: the chat in front's ⌘F.
        for page in [crate::column::COMPOSER, "chat:alpha", "island:visual:alpha:item", "tab:files-1", "tab:terminal-2"] {
            assert_eq!(page_keys(page, None), Keys::Other, "{page}");
            assert_eq!(page_keys(page, Some("browser-page-7")), Keys::Other, "{page}: a browser tab in front that does not have the keys");
        }
        // The side chat's composer: the side chat's.
        assert_eq!(page_keys(side, None), Keys::SideField);
        assert_eq!(page_keys(side, Some("browser-page-7")), Keys::SideField);
        // The page of the browser tab in front has the keys: the browser's own.
        assert_eq!(page_keys("browser-page-7", Some("browser-page-7")), Keys::Browser);
        assert_eq!(page_keys("browser-page-7", None), Keys::Other, "no browser tab in front");
        assert_eq!(page_keys("browser-page-7", Some("browser-page-8")), Keys::Other, "another browser's page is in front");

        let held = Held::default();
        assert_eq!(keys(&held), Keys::Other, "nobody: a native press, the chrome");
        // A search's own field first, whatever the pages last heard.
        assert_eq!(keys(&Held { find: Some(Pane::Side), page: Some(crate::column::COMPOSER), ..held }), Keys::Find(Pane::Side));
        assert_eq!(keys(&Held { find: Some(Pane::Main), side_full: true, ..held }), Keys::Find(Pane::Main));
        // A side chat over the whole view: its own, whichever page has the keys.
        assert_eq!(keys(&Held { side_full: true, page: Some(side), ..held }), Keys::SideField);
        assert_eq!(keys(&Held { side_full: true, ..held }), Keys::SideField);
        // The browser: its page with the keys, or its address being written in.
        assert_eq!(keys(&Held { page: Some("b1"), browser_page: Some("b1"), ..held }), Keys::Browser);
        assert_eq!(keys(&Held { address: true, browser_page: Some("b1"), ..held }), Keys::Browser);
        assert_eq!(keys(&Held { address: true, ..held }), Keys::Browser);
        // The browser tab in front, the person typing in the chat's composer: not the browser's.
        assert_eq!(keys(&Held { page: Some(crate::column::COMPOSER), browser_page: Some("b1"), ..held }), Keys::Other);
        assert_eq!(keys(&Held { page: Some(side), browser_page: Some("b1"), ..held }), Keys::SideField);
        // The side chat's native composer has the focus.
        assert_eq!(keys(&Held { side_composer: true, ..held }), Keys::SideField);
        // And from there to the pane, with both timelines in sight.
        let scene = |keys| Scene { covered: false, main: true, side: true, keys, touched: Pane::Main };
        assert_eq!(route(&scene(keys(&Held { page: Some("b1"), browser_page: Some("b1"), ..held }))), None);
        assert_eq!(route(&scene(keys(&Held { page: Some(side), browser_page: Some("b1"), ..held }))), Some(Pane::Side));
        assert_eq!(route(&scene(keys(&Held { page: Some(crate::column::COMPOSER), browser_page: Some("b1"), ..held }))), Some(Pane::Main));
    }

    #[test]
    fn command_g_steps_where_a_search_is_open_wherever_the_keyboard_is() {
        let both = |_: Pane| true;
        let none = |_: Pane| false;
        let only = |open: Pane| move |pane: Pane| pane == open;
        // No search open: nothing to step in (the menu's items are dim).
        assert_eq!(step_route(&scene(Keys::Other), none), None);
        // Both open: the pane the person is in.
        assert_eq!(step_route(&scene(Keys::Other), both), Some(Pane::Main));
        assert_eq!(step_route(&scene(Keys::SideField), both), Some(Pane::Side));
        assert_eq!(step_route(&scene(Keys::Find(Pane::Side)), both), Some(Pane::Side));
        // The person pressed in the chat, its pill left open: ⌘G still steps in it.
        assert_eq!(step_route(&Scene { touched: Pane::Main, ..scene(Keys::Other) }, only(Pane::Main)), Some(Pane::Main));
        assert_eq!(step_route(&Scene { touched: Pane::Side, ..scene(Keys::Other) }, only(Pane::Side)), Some(Pane::Side));
        // Only the other pane has one open: that one's, rather than nothing.
        assert_eq!(step_route(&scene(Keys::Other), only(Pane::Side)), Some(Pane::Side));
        assert_eq!(step_route(&scene(Keys::SideField), only(Pane::Main)), Some(Pane::Main));
    }

    #[test]
    fn the_pill_is_compact_with_nothing_typed_and_grows_for_its_count() {
        // Nothing typed: no «0/0», no hairline, no arrows.
        let compact = Look::of("", (0, 0));
        assert_eq!((compact, compact.words(), compact.steps()), (Look::Compact, None, false));
        assert_eq!(Look::of("", (3, 9)), Look::Compact, "words deleted: compact again, whatever was found");
        // Words, none found: «0 risultati», the arrows dim.
        let nothing = Look::of("zebra", (0, 0));
        assert_eq!((nothing.words().as_deref(), nothing.steps()), (Some("0 risultati"), false));
        // Words found: «1/4», the arrows lit.
        let counted = Look::of("città", (1, 4));
        assert_eq!((counted, counted.words().as_deref(), counted.steps()), (Look::Counted { at: 1, of: 4 }, Some("1/4"), true));
        assert_eq!(Look::of("a", (12, 345)).words().as_deref(), Some("12/345"));
        // Its box is as wide as its widest count: the arrows stay put from 1/345 to 345/345.
        assert_eq!(Look::of("a", (1, 345)).widest().as_deref(), Some("888/888"));
        assert_eq!(Look::of("a", (1, 4)).widest().as_deref(), Some("8/8"));
        assert_eq!(nothing.widest().as_deref(), Some("0 risultati"));
        // The widths: compact, then within 290 to 340 with words, the count's width telling.
        assert_eq!(find_width(&compact, 0., 800.), COMPACT_W);
        assert!((220. ..=240.).contains(&COMPACT_W));
        for count_w in [0., 20., 40., 66., 120.] {
            for look in [nothing, counted] {
                let w = find_width(&look, count_w, 800.);
                assert!((WORDS_MIN_W..=WORDS_MAX_W).contains(&w), "{look:?} {count_w}: {w}");
                assert!(w > COMPACT_W);
            }
        }
        assert!(find_width(&nothing, 66., 800.) > find_width(&counted, 20., 800.));
        // A narrow side chat: never wider than the pane within its margins.
        let narrow = Rect { x: 900., y: 80., w: 280., h: 600. };
        let room = slot(narrow, None).room();
        assert_eq!(room, 280. - 2. * MARGIN);
        assert_eq!(find_width(&nothing, 66., room), room);
        assert_eq!(find_width(&compact, 0., room), COMPACT_W);
        assert_eq!(find_width(&compact, 0., 200.), 200.);
        // A sliver of a pane still gets a pill it can be typed in.
        assert_eq!(find_width(&counted, 20., 40.), LEAST_W);
    }

    fn apart(a: Rect, b: Rect) -> bool {
        a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y
    }

    #[test]
    fn a_pill_stands_at_its_panes_top_right_clear_of_the_riepilogo_and_of_the_other_pill() {
        let area = Rect { x: 260., y: 52., w: 900., h: 700. };
        let home = slot(area, None);
        assert_eq!(home, Slot { left: 272., right: 1148., top: 62. });
        // Our Riepilogo's card elsewhere (not over the slot): nothing changes.
        assert_eq!(slot(area, Some(Rect { x: 1200., y: 60., w: 300., h: 400. })), home);
        assert_eq!(slot(area, Some(Rect { x: 840., y: 300., w: 300., h: 200. })), home);
        // Docked at the chat's right: the pill ends before it.
        let card = Rect { x: 840., y: 56., w: 308., h: 420. };
        let beside = slot(area, Some(card));
        assert_eq!(beside, Slot { left: 272., right: 832., top: 62. });
        let pill = Rect { x: beside.right - WORDS_MAX_W, y: beside.top, w: WORDS_MAX_W, h: PILL_H };
        assert!(apart(pill, card));
        // A column too narrow to have it beside: under the card.
        let slim = Rect { x: 260., y: 52., w: 420., h: 700. };
        let card = Rect { x: 380., y: 56., w: 300., h: 200. };
        let under = slot(slim, Some(card));
        assert_eq!(under, Slot { left: 272., right: 668., top: 264. });
        assert!(apart(Rect { x: under.right - COMPACT_W, y: under.top, w: COMPACT_W, h: PILL_H }, card));

        // The zoom's readout, alone: the slot's top right.
        let zoom_w = 150.;
        assert_eq!(zoom_at(home, None, zoom_w), (1148. - zoom_w, 62.));
        // With the search's pill there: beside it, 8 away, on its line.
        for find_w in [COMPACT_W, WORDS_MIN_W, WORDS_MAX_W] {
            let find = Rect { x: home.right - find_w, y: home.top, w: find_w, h: PILL_H };
            let (x, y) = zoom_at(home, Some(find), zoom_w);
            let zoom = Rect { x, y, w: zoom_w, h: PILL_H };
            assert!(apart(zoom, find), "{find_w}");
            assert_eq!((zoom.x + zoom.w + GAP, zoom.y), (find.x, find.y));
        }
        // No room beside it (a narrow column): under it, 8 away, at the same right edge.
        let slim = slot(Rect { x: 260., y: 52., w: 400., h: 700. }, None);
        let find = Rect { x: slim.right - WORDS_MAX_W, y: slim.top, w: WORDS_MAX_W, h: PILL_H };
        let (x, y) = zoom_at(slim, Some(find), zoom_w);
        let zoom = Rect { x, y, w: zoom_w, h: PILL_H };
        assert!(apart(zoom, find));
        assert_eq!((zoom.x + zoom.w, zoom.y), (slim.right, find.y + PILL_H + GAP));
    }

    #[test]
    fn the_zoom_readout_says_whole_percentages_and_offers_ripristina_away_from_100() {
        // Electron's steps (zoom.rs): half a level, a level being 1.2 times.
        assert_eq!(percent(crate::zoom::factor(0.)), 100);
        assert_eq!(percent(crate::zoom::factor(0.5)), 110);
        assert_eq!(percent(crate::zoom::factor(1.)), 120);
        assert_eq!(percent(crate::zoom::factor(-0.5)), 91);
        assert_eq!(percent(crate::zoom::factor(2.)), 144);
        assert_eq!((percent(1.1), percent(0.9), percent(1.2), percent(1.), percent(0.999_6)), (110, 90, 120, 100, 100));
        let mut hud = ZoomHud::default();
        // Never before the zoom is touched: nothing at the window's start.
        assert_eq!((hud.shown(), hud.resets()), (None, false));
        hud.bump(crate::zoom::factor(0.5));
        assert_eq!((hud.shown(), hud.resets()), (Some(110), true));
        hud.bump(crate::zoom::factor(1.));
        assert_eq!((hud.shown(), hud.resets()), (Some(120), true));
        hud.bump(crate::zoom::factor(-0.5));
        assert_eq!((hud.shown(), hud.resets()), (Some(91), true));
        // Back at 100 %: it says so, with no «Ripristina».
        hud.bump(crate::zoom::factor(0.));
        assert_eq!((hud.shown(), hud.resets()), (Some(100), false));
    }

    #[test]
    fn the_zoom_readout_goes_two_seconds_after_the_last_change_and_never_under_the_pointer() {
        assert_eq!(ZoomHud::LINGER, Duration::from_secs(2));
        let mut hud = ZoomHud::default();
        let first = hud.bump(1.1);
        // Zoomed again before the wait is over: the first wait is void, the second counts.
        let second = hud.bump(1.2);
        assert!(!hud.expire(first), "the zoom changed since: it stays");
        assert_eq!(hud.shown(), Some(120));
        assert!(hud.expire(second));
        assert_eq!((hud.shown(), hud.resets()), (None, false));
        assert!(!hud.expire(second), "gone once");
        // The pointer on it when its wait ends: it stays, «Ripristina» within reach.
        let wait = hud.bump(1.2);
        assert_eq!(hud.hover(true), None);
        assert!(!hud.expire(wait));
        assert_eq!((hud.shown(), hud.resets()), (Some(120), true));
        // «Ripristina» pressed under the pointer: 100 %, and still there while the pointer is.
        let reset = hud.bump(1.);
        assert!(!hud.expire(reset));
        assert_eq!((hud.shown(), hud.resets()), (Some(100), false));
        // The pointer leaves: a new wait, and it goes when that one ends (not the moment it leaves).
        let left = hud.hover(false).expect("leaving arms a new wait");
        assert_eq!(hud.shown(), Some(100));
        assert!(!hud.expire(reset), "the wait of before the pointer left is void");
        assert!(hud.expire(left));
        assert_eq!(hud.shown(), None);
        // The pointer coming and going over nothing shown arms nothing.
        assert_eq!((hud.hover(true), hud.hover(false)), (None, None));
        // Leaving twice (two hover reports) arms once.
        let wait = hud.bump(1.1);
        hud.hover(true);
        let left = hud.hover(false).unwrap();
        assert_eq!(hud.hover(false), None);
        assert!(!hud.expire(wait) && hud.expire(left));
    }

    #[test]
    fn a_pill_glides_to_its_new_width() {
        let start = Instant::now();
        let mut glide = Glide::default();
        // The first width asked is where it starts: no motion as the pill opens, and what it
        // holds shows whole at once (the zoom's «Ripristina» on its first frame).
        assert_eq!(Glide::default().progress(start), 1.);
        assert_eq!(glide.toward(232., start), (232., false));
        assert_eq!(glide.progress(start), 1.);
        assert_eq!(glide.toward(232., start + Duration::from_millis(500)), (232., false));
        // Words typed: on its way, part of the way, then there.
        let typed = start + Duration::from_secs(1);
        let (w, moving) = glide.toward(320., typed);
        assert_eq!((w, moving), (232., true));
        assert_eq!(glide.progress(typed), 0., "what comes in with the words fades in from nothing");
        let (mid, moving) = glide.toward(320., typed + Duration::from_millis(80));
        assert!(mid > 232. && mid < 320. && moving, "{mid}");
        assert!(glide.progress(typed + Duration::from_millis(80)) > 0.4);
        assert_eq!(glide.toward(320., typed + Duration::from_millis(400)), (320., false));
        assert_eq!(glide.progress(typed + Duration::from_millis(400)), 1.);
        // Turned back half way: from where it is, never a jump.
        let back = typed + Duration::from_secs(2);
        glide.toward(232., back);
        let (a, _) = glide.toward(232., back + Duration::from_millis(40));
        let (b, _) = glide.toward(320., back + Duration::from_millis(40));
        assert!((a - b).abs() < 0.01, "{a} {b}");
        assert_eq!(glide.toward(320., back + Duration::from_secs(1)), (320., false));
    }
}

/// The pills in a real window, over real timelines: the window's part of a frame that they live
/// by (the timelines' places said, the searches followed, the keys settled, the window's focus
/// followed, the pills drawn, the app's actions on the root), with a composer that has the keys
/// when nothing else does: the web composer's page, or the native composer's editor.
#[cfg(test)]
mod window_tests {
    use super::*;
    use crate::front::Front;
    use crate::protocol::SurfaceQuery;
    use gpui::{EntityInputHandler, Render, TestAppContext, VisualTestContext};

    const MAIN: Rect = Rect { x: 0., y: 40., w: 700., h: 560. };
    const SIDE: Rect = Rect { x: 720., y: 84., w: 300., h: 516. };

    struct Stage {
        shell: Entity<Shell>,
        main: Option<(Entity<NativeTimeline>, &'static str)>,
        side: Option<(Entity<NativeTimeline>, &'static str)>,
    }

    impl Render for Stage {
        fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let (main, side) = (self.main.clone(), self.side.clone());
            self.shell.update(cx, |s, cx| {
                // As shell/timeline.rs and side.rs say them, each timeline stepped first.
                for (pane, placed, rect) in [(Pane::Main, &main, MAIN), (Pane::Side, &side, SIDE)] {
                    s.find.clear_place(pane);
                    if let Some((entity, chat)) = placed {
                        entity.update(cx, |t, _| {
                            t.test_find_frame(chat);
                        });
                        s.find.place(pane, entity.clone(), chat, rect, 1.);
                    }
                }
                // The native composer of the chat in front, where that is the composer in use.
                s.composer.hits.clear();
                let front = s.current.clone();
                let footer = crate::composer::host::enabled().then(|| s.native_footer_element(&front, crate::composer::Placement::Main, Rect { x: 0., y: 200., w: 600., h: 400. }, None, 1., window, cx).1);
                s.find_follow(window, cx);
                s.settle_keyboard();
                s.follow_keyboard(window, cx);
                let pills = s.find_elements(window, cx);
                // What can have the window's focus is in the window: the pages' input, and each
                // timeline (as its own element tracks it).
                let timelines: Vec<_> = [&main, &side].into_iter().flatten().map(|(entity, _)| div().track_focus(&entity.read(cx).focus)).collect();
                let root = div().size_full().relative().key_context("Shell").track_focus(&s.focus).child(div().track_focus(&s.surface_focus)).children(timelines);
                crate::app::on(s, root, window, cx).children(footer).children(pills)
            })
        }
    }

    struct World<'a> {
        stage: Entity<Stage>,
        shell: Entity<Shell>,
        main: Entity<NativeTimeline>,
        side: Entity<NativeTimeline>,
        cx: &'a mut VisualTestContext,
        _wire: std::os::unix::net::UnixStream,
    }

    /// Chat `alpha` in front and a side chat `child` beside it, each with its own timeline; the
    /// app's keys and a field's bound as at its start.
    fn world(app: &mut TestAppContext) -> World<'_> {
        app.update(|cx| {
            crate::app::init_test(cx);
            cx.bind_keys(crate::app::bindings());
            cx.bind_keys(crate::textfield::bindings());
        });
        let (helper, wire) = crate::helper::Helper::piped();
        let shell = app.new(|cx| Shell::new(helper, cx));
        let main = app.new(NativeTimeline::new);
        main.update(app, |t, _| t.test_chat("alpha", &["Parlami della città di Milano", "Milano è una CITTÀ grande.", "Lettura di 3 file", "E Roma?", "Roma è una Città antica: la città eterna."]));
        let side = app.new(NativeTimeline::new);
        side.update(app, |t, _| t.test_chat("child", &["Controlla i test della città", "I test passano: test per test."]));
        shell.update(app, |s, _| {
            s.current = Front::here("alpha").unwrap();
            // The web composer's page, whichever the column is: this chat's own, or the window's.
            // With the native composer there is none: its editor is the shell's own.
            if !crate::composer::host::enabled() {
                for page in ["chat:alpha", crate::column::COMPOSER] {
                    s.surfaces.test_open(&s.helper, page, SurfaceQuery::Composer);
                }
            }
        });
        let (stage, cx) = app.add_window_view(|_, _| Stage { shell: shell.clone(), main: Some((main.clone(), "alpha")), side: Some((side.clone(), "child")) });
        let mut world = World { stage, shell, main, side, cx, _wire: wire };
        world.frames(4);
        world
    }

    impl World<'_> {
        fn frames(&mut self, count: usize) {
            for _ in 0..count {
                self.stage.update(self.cx, |_, cx| cx.notify());
                self.cx.executor().advance_clock(Duration::from_millis(16));
                self.cx.run_until_parked();
            }
        }

        fn keys(&mut self, keys: &str) {
            self.cx.simulate_keystrokes(keys);
            self.frames(3);
        }

        fn typed(&mut self, text: &str) {
            self.cx.simulate_input(text);
            self.frames(3);
        }

        /// Each open search: its pane, its chat, what its field says, whether the field has the keys.
        fn pills(&mut self) -> Vec<(Pane, String, String, bool)> {
            let shell = self.shell.clone();
            self.cx.update(|window, cx| {
                let mut pills: Vec<_> = shell.read(cx).find.pills.iter().map(|((pane, chat), pill)| (*pane, chat.clone(), pill.field.read(cx).text().to_owned(), pill.field.read(cx).focus_handle(cx).is_focused(window))).collect();
                pills.sort_by_key(|p| p.0 == Pane::Side);
                pills
            })
        }

        fn count(&mut self, pane: Pane) -> Option<(usize, usize)> {
            let (entity, chat) = if pane == Pane::Main { (self.main.clone(), "alpha") } else { (self.side.clone(), "child") };
            entity.read_with(self.cx, |t, _| t.find_count(chat))
        }

        /// The page with the keys, and whether a field of the shell's holds them.
        fn page(&mut self) -> (Option<String>, bool) {
            self.shell.read_with(self.cx, |s, _| (s.surfaces.focused.clone(), s.keyboard.at_field(s.keyboard_names.press_scope())))
        }

        /// What the chat in front's native composer says, and whether its editor has the keys.
        fn composer(&mut self) -> (String, bool) {
            let shell = self.shell.clone();
            self.cx.update(|window, cx| {
                let s = shell.read(cx);
                let editor = s.composer.view(&crate::composer::host::target(&s.current)).expect("mounted").read(cx).editor().read(cx);
                (editor.text().to_owned(), editor.focus_handle(cx).is_focused(window))
            })
        }

        /// A press on a pane's timeline, as its `mouse_down` gives it to the window.
        fn press_timeline(&mut self, pane: Pane) {
            let (shell, entity) = (self.shell.clone(), if pane == Pane::Main { self.main.clone() } else { self.side.clone() });
            self.cx.update(|window, cx| {
                window.focus(&entity.read(cx).focus);
                shell.update(cx, |s, _| {
                    s.find.touched(pane);
                    s.press_keyboard(None);
                });
            });
            self.frames(3);
        }
    }

    /// The same test again in a process of its own with the native composer on or off, when
    /// this one is not so: true, and this one has nothing more to do.
    fn ran_with_native_composer(on: bool) -> bool {
        if crate::composer::host::enabled() == on {
            return false;
        }
        let thread = std::thread::current();
        let test = thread.name().expect("named test");
        let output = std::process::Command::new(std::env::current_exe().unwrap()).args(["--exact", test, "--nocapture"]).env("CADREGA_NATIVE_COMPOSER", if on { "1" } else { "0" }).output().unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success() && stdout.contains("1 passed"), "{stdout} {}", String::from_utf8_lossy(&output.stderr));
        true
    }

    #[test]
    fn command_f_opens_types_steps_and_closes_and_the_composers_page_never_takes_the_keys_back() {
        if ran_with_native_composer(false) {
            return;
        }
        let mut app = TestAppContext::single();
        let mut w = world(&mut app);
        // At the window's start the composer's page has the keys.
        let composer = w.shell.read_with(w.cx, |s, _| s.keyboard_names.composer().to_owned());
        assert!(composer == "chat:alpha" || composer == crate::column::COMPOSER, "{composer}");
        assert_eq!(w.page(), (Some(composer.clone()), false));
        assert!(w.pills().is_empty());
        // ⌘G with no search open is nobody's: nothing opens.
        w.keys("cmd-g");
        assert!(w.pills().is_empty());
        // ⌘F, with the composer's page holding the keyboard: the chat in front's pill, its field
        // with the keys, no page having them.
        w.keys("cmd-f");
        assert_eq!(w.pills(), [(Pane::Main, "alpha".into(), String::new(), true)]);
        assert_eq!(w.page(), (None, true));
        assert_eq!(w.count(Pane::Main), Some((0, 0)), "nothing typed: nothing marked");
        // Frame after frame, key after key, the composer does not take them back.
        w.frames(20);
        assert_eq!(w.pills()[0].3, true);
        assert_eq!(w.page(), (None, true));
        w.typed("milano");
        assert_eq!(w.pills(), [(Pane::Main, "alpha".into(), "milano".into(), true)]);
        assert_eq!(w.count(Pane::Main), Some((1, 2)));
        assert_eq!(w.page(), (None, true));
        // Return: the next, round; ⇧Return: the one before, round.
        w.keys("enter");
        assert_eq!(w.count(Pane::Main), Some((2, 2)));
        w.keys("enter");
        assert_eq!(w.count(Pane::Main), Some((1, 2)), "2/2 then 1/2");
        w.keys("shift-enter");
        assert_eq!(w.count(Pane::Main), Some((2, 2)), "1/2 then 2/2");
        assert_eq!(w.pills()[0], (Pane::Main, "alpha".into(), "milano".into(), true), "Return never leaves the field");
        // ⌘G and ⇧⌘G from the field too.
        w.keys("cmd-g");
        assert_eq!(w.count(Pane::Main), Some((1, 2)));
        w.keys("shift-cmd-g");
        assert_eq!(w.count(Pane::Main), Some((2, 2)));
        // Accents, typed through the input method's own way in.
        let field = w.shell.read_with(w.cx, |s, _| s.find.pills.values().next().unwrap().field.clone());
        w.keys("cmd-a");
        w.cx.update(|window, cx| field.update(cx, |f, cx| f.replace_text_in_range(None, "Città", window, cx)));
        w.frames(3);
        assert_eq!(w.pills()[0].2, "Città");
        assert_eq!(w.count(Pane::Main), Some((1, 4)));
        // New text streams in under the search: found as it comes, the hit stood on kept.
        w.keys("enter");
        assert_eq!(w.count(Pane::Main), Some((2, 4)));
        let scroll = w.main.read_with(w.cx, |t, _| t.test_scroll("alpha"));
        w.main.update(w.cx, |t, _| t.test_stream("alpha", 4, "Roma è una Città antica: la città eterna. Una città, molte città."));
        w.frames(3);
        assert_eq!(w.count(Pane::Main), Some((2, 6)));
        assert_eq!(w.main.read_with(w.cx, |t, _| t.test_scroll("alpha")), scroll, "the view stays where the reader has it");
        // The words deleted: compact again, nothing marked.
        w.keys("cmd-a");
        w.keys("backspace");
        assert_eq!(w.pills(), [(Pane::Main, "alpha".into(), String::new(), true)]);
        assert_eq!(w.count(Pane::Main), Some((0, 0)));
        // A press in the chat with the pill open: the pill stays, without the keys; ⌘G still steps.
        w.typed("roma");
        assert_eq!(w.count(Pane::Main), Some((1, 2)));
        w.press_timeline(Pane::Main);
        assert_eq!(w.pills(), [(Pane::Main, "alpha".into(), "roma".into(), false)]);
        w.keys("cmd-g");
        assert_eq!(w.count(Pane::Main), Some((2, 2)));
        w.keys("shift-cmd-g");
        assert_eq!(w.count(Pane::Main), Some((1, 2)));
        // ⌘F again: the same pill, its field with the keys again (what is typed selected whole:
        // the next letter replaces it).
        w.keys("cmd-f");
        assert_eq!(w.pills(), [(Pane::Main, "alpha".into(), "roma".into(), true)]);
        w.typed("e");
        assert_eq!(w.pills()[0].2, "e");
        // Escape: closed, no marks, and the keys back with the composer's page.
        w.keys("escape");
        assert!(w.pills().is_empty());
        assert_eq!(w.count(Pane::Main), None);
        assert_eq!(w.page(), (Some(composer.clone()), false));
        // Under Settings no pill opens.
        w.shell.update(w.cx, |s, _| s.settings = Some(String::new()));
        w.frames(2);
        w.keys("cmd-f");
        assert!(w.pills().is_empty());
        w.shell.update(w.cx, |s, _| s.settings = None);
        w.frames(2);
        w.keys("cmd-f");
        assert_eq!(w.pills().len(), 1);
        // Open with the keys, then Settings over it: the field lets go; Settings closed, the
        // composer has the keys and the pill is still there.
        w.shell.update(w.cx, |s, _| s.settings = Some(String::new()));
        w.frames(3);
        assert_eq!(w.pills()[0].3, false);
        assert_eq!(w.page().1, false);
        w.shell.update(w.cx, |s, _| s.settings = None);
        w.frames(3);
        assert_eq!(w.page(), (Some(composer), false));
        assert_eq!(w.pills().len(), 1);
        app.quit();
    }

    #[test]
    fn the_chat_in_front_and_the_side_chat_each_have_their_search_open_at_once() {
        if ran_with_native_composer(false) {
            return;
        }
        let mut app = TestAppContext::single();
        let mut w = world(&mut app);
        // The chat in front's, from its composer.
        w.keys("cmd-f");
        w.typed("citt");
        assert_eq!(w.count(Pane::Main), Some((1, 4)));
        // The person presses in the side chat: ⌘F is the side chat's own now.
        w.press_timeline(Pane::Side);
        w.keys("cmd-f");
        assert_eq!(w.pills(), [(Pane::Main, "alpha".into(), "citt".into(), false), (Pane::Side, "child".into(), String::new(), true)]);
        assert_eq!(w.shell.read_with(w.cx, |s, _| s.find.open_count()), 2);
        w.typed("test");
        assert_eq!((w.count(Pane::Main), w.count(Pane::Side)), (Some((1, 4)), Some((1, 4))));
        // Its steps are its own.
        w.keys("enter");
        w.keys("enter");
        assert_eq!((w.count(Pane::Main), w.count(Pane::Side)), (Some((1, 4)), Some((3, 4))));
        w.keys("shift-cmd-g");
        assert_eq!((w.count(Pane::Main), w.count(Pane::Side)), (Some((1, 4)), Some((2, 4))));
        // Back in the chat in front (a press on its timeline): ⌘G steps there, the side chat's stays.
        w.press_timeline(Pane::Main);
        w.keys("cmd-g");
        assert_eq!((w.count(Pane::Main), w.count(Pane::Side)), (Some((2, 4)), Some((2, 4))));
        // ⌘F there: its own pill again, the other one untouched.
        w.keys("cmd-f");
        assert_eq!(w.pills(), [(Pane::Main, "alpha".into(), "citt".into(), true), (Pane::Side, "child".into(), "test".into(), false)]);
        // Escape closes the one with the keys only.
        w.keys("escape");
        assert_eq!(w.pills(), [(Pane::Side, "child".into(), "test".into(), false)]);
        assert_eq!((w.count(Pane::Main), w.count(Pane::Side)), (None, Some((2, 4))));
        // With only the side chat's open, ⌘G steps in it wherever the person is.
        w.keys("cmd-g");
        assert_eq!(w.count(Pane::Side), Some((3, 4)));
        // The side chat's tab goes (another tab in front): its search goes with it.
        w.stage.update(w.cx, |stage, _| stage.side = None);
        w.frames(3);
        assert!(w.pills().is_empty());
        assert_eq!(w.count(Pane::Side), None, "its marks are gone from its timeline");
        // Another chat in front: the chat in front's search does not follow it.
        w.keys("cmd-f");
        w.typed("roma");
        assert_eq!(w.pills().len(), 1);
        w.shell.update(w.cx, |s, _| s.current = Front::here("beta").unwrap());
        w.stage.update(w.cx, |stage, _| stage.main = None);
        w.frames(3);
        assert!(w.pills().is_empty());
        assert_eq!(w.count(Pane::Main), None);
        // And with no timeline to search, ⌘F is nobody's.
        w.keys("cmd-f");
        assert!(w.pills().is_empty());
        app.quit();
    }

    #[test]
    fn the_native_composer_does_not_take_the_keys_from_the_search_and_has_them_back_after() {
        if ran_with_native_composer(true) {
            return;
        }
        let mut app = TestAppContext::single();
        let mut w = world(&mut app);
        // The native composer's editor has the keys: what is typed is its.
        assert_eq!(w.composer().1, true);
        w.typed("a");
        assert_eq!(w.composer(), ("a".into(), true));
        // ⌘F from it: the pill's field has them, and keeps them frame after frame.
        w.keys("cmd-f");
        assert_eq!(w.pills(), [(Pane::Main, "alpha".into(), String::new(), true)]);
        w.frames(20);
        assert_eq!(w.pills()[0].3, true);
        assert_eq!(w.composer(), ("a".into(), false));
        // What is typed is the search's, never the composer's.
        w.typed("milano");
        assert_eq!(w.pills(), [(Pane::Main, "alpha".into(), "milano".into(), true)]);
        assert_eq!(w.composer(), ("a".into(), false));
        assert_eq!(w.count(Pane::Main), Some((1, 2)));
        w.keys("enter");
        assert_eq!(w.count(Pane::Main), Some((2, 2)));
        assert_eq!(w.composer(), ("a".into(), false), "Return is the search's: nothing is sent");
        w.keys("shift-enter");
        assert_eq!(w.count(Pane::Main), Some((1, 2)));
        // Escape: the composer has the keys again, and what is typed is its.
        w.keys("escape");
        assert!(w.pills().is_empty());
        assert_eq!(w.composer().1, true);
        w.typed("b");
        assert_eq!(w.composer(), ("ab".into(), true));
        app.quit();
    }

    #[test]
    fn the_zoom_readout_shows_on_a_zoom_and_goes_two_seconds_later() {
        let mut app = TestAppContext::single();
        let mut w = world(&mut app);
        let shown = |w: &mut World| w.shell.read_with(w.cx, |s, _| (s.find.zoom.shown(), s.find.zoom.resets()));
        assert_eq!(shown(&mut w), (None, false), "nothing at the window's start");
        // ⌘+ (and ⌘= and ⇧⌘=, the same action): 110 %, with «Ripristina».
        w.keys("cmd-=");
        assert_eq!(shown(&mut w), (Some(110), true));
        w.keys("cmd-+");
        assert_eq!(shown(&mut w), (Some(120), true));
        // Still there a second and a half after the last change, gone past two.
        w.cx.executor().advance_clock(Duration::from_millis(1500));
        w.frames(1);
        assert_eq!(shown(&mut w).0, Some(120));
        w.cx.executor().advance_clock(Duration::from_millis(600));
        w.frames(1);
        assert_eq!(shown(&mut w), (None, false));
        // ⌘−, then ⌘0: 100 %, no «Ripristina», and gone two seconds later.
        w.keys("cmd--");
        assert_eq!(shown(&mut w), (Some(110), true));
        w.keys("cmd-0");
        assert_eq!(shown(&mut w), (Some(100), false));
        assert_eq!(w.shell.read_with(w.cx, |s, _| s.zoom), 0.);
        w.cx.executor().advance_clock(Duration::from_millis(2100));
        w.frames(1);
        assert_eq!(shown(&mut w).0, None);
        // «Ripristina» (the pill's own): back at 100 %, the readout saying so.
        w.keys("cmd--");
        assert_eq!(shown(&mut w), (Some(91), true));
        w.shell.update(w.cx, |s, cx| crate::app::actual_size(s, cx));
        w.frames(2);
        assert_eq!(shown(&mut w), (Some(100), false));
        // Under the pointer it stays past its two seconds, and goes two seconds after the pointer leaves.
        w.keys("cmd-=");
        w.shell.update(w.cx, |s, _| assert_eq!(s.find.zoom.hover(true), None));
        w.cx.executor().advance_clock(Duration::from_millis(3000));
        w.frames(1);
        assert_eq!(shown(&mut w), (Some(110), true));
        w.shell.update(w.cx, |s, cx| {
            let wait = s.find.zoom.hover(false).expect("a new wait");
            s.zoom_linger(wait, cx);
        });
        w.cx.executor().advance_clock(Duration::from_millis(1500));
        w.frames(1);
        assert_eq!(shown(&mut w).0, Some(110));
        w.cx.executor().advance_clock(Duration::from_millis(600));
        w.frames(1);
        assert_eq!(shown(&mut w).0, None);
        // Both pills at once: the readout stands clear of the search.
        w.keys("cmd-f");
        w.typed("roma");
        w.keys("cmd-=");
        let find = w.shell.read_with(w.cx, |s, _| s.find.drawn).expect("the search's pill is drawn");
        assert_eq!((find.x + find.w, find.y), (MAIN.x + MAIN.w - MARGIN, MAIN.y + TOP));
        assert!(shown(&mut w).0.is_some());
        app.quit();
    }
}
