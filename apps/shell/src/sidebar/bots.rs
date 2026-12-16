//! The Bots in the sidebar, when they live there (BotSidebar.tsx): one section, this Mac's Bots
//! and every paired Computer's together, the pinned ones as tiles, the others as rows, each drawn
//! the same whichever its Computer (`Listed`, `Names`); and a Bot's face, which the rail and the
//! cards draw too.
use super::cards::Card;
use super::merged::Source;
use super::style::metrics as m;
use super::{Event, Ink, Placed, element_id, event, placed};
use crate::broker::model::ComputerEntry;
use crate::front::ChatKey;
use crate::kit::css::Mode;
use crate::kit::elements::{ButtonKind, IconButton, row_lit};
use crate::kit::faces;
use crate::kit::text::{Type, Typeset};
use crate::model::Model;
use crate::shell::Shell;
use crate::tips::{Tip, tipped};
use cadrega_core_client::{BotsPlace, Conversation};
use cadrega_sidebar::{SidebarOp, bot_status, ordered_bots};
use gpui::{ClickEvent, Context, Hsla, InteractiveElement, IntoElement, MouseButton, ParentElement, StatefulInteractiveElement, Styled, div, prelude::FluentBuilder, px};

/// A Bot's face at `size`: at rest the engine's rest frame where it has one at that size, else
/// its still (kit/faces.rs `rest`), so a face that never moves looks as one back at rest does. A
/// group's is Grok Bot's cluster
/// (GroupAvatar.tsx): the person first, then its Bots, four at most, later discs over earlier
/// ones, each earlier one cut round the later ones (`faces::group`).
/// `live` names the face's place where the app lets it move (the rail, a row, a tile) and
/// whether the pointer over its row turns it: there it is the engine's while it moves.
pub fn face(c: &Conversation, all: &[Conversation], size: f32, mode: Mode, live: Option<(String, bool)>) -> gpui::Div {
    if let Some(group) = &c.group {
        return group_face(group, all, size, size, mode, true);
    }
    let (shape, color) = c.bot.as_ref().map_or(("hex", "blue"), |b| (faces::shape(&b.shape), faces::color(&b.color)));
    let drawn = live.map(|(key, follows)| faces::Drawn { key, conversation: c.id.clone(), size, follows });
    div().flex_none().size(px(size)).child(match drawn {
        Some(drawn) => faces::live(drawn, shape, color, mode),
        None => faces::rest(shape, color, mode, size),
    })
}

/// A Bot's face on its way between two places (chrome_motion.rs), `size` across now, between
/// the faces of sizes `ends` (the smallest and the largest on the way). The rest is drawn for
/// its size (an Orbital's eyes larger on a small body, a stroke kept), so neither end's picture
/// scaled is the other's: both are shown, each scaled to `size`, the larger over the smaller as
/// much as `size` has come to it (`crossing`), so the flight leaves on the pixels of the face it
/// leaves and lands on those of the face it lands on. A group's picture is the same at any size,
/// drawn once at the larger end and scaled. `takeoff`: the frame the face showed as it took off
/// in the middle of a clip, and how much of it still shows (1 at first): over the rests, which
/// come in under it as it goes (`under`), so the first frame in flight is the frame last seen.
pub fn flying(c: &Conversation, all: &[Conversation], size: f32, ends: [f32; 2], mode: Mode, takeoff: Option<(&faces::Held, f32)>) -> gpui::Div {
    let [small, large] = ends;
    if let Some(group) = &c.group {
        return group_face(group, all, size, large, mode, false);
    }
    let (shape, color) = c.bot.as_ref().map_or(("hex", "blue"), |b| (faces::shape(&b.shape), faces::color(&b.color)));
    let frame = takeoff.filter(|(_, left)| *left > 0.);
    let rests = frame.map_or(1., |(_, left)| under(left));
    let [lower, upper] = crossing(size, ends).map(|o| o * rests);
    let layer = |drawn: f32, opacity: f32| (opacity > 0.).then(|| div().absolute().inset_0().opacity(opacity).child(faces::rest_scaled(shape, color, mode, size, drawn)));
    div()
        .relative()
        .flex_none()
        .size(px(size))
        .children(layer(small, lower))
        .children(layer(large, upper))
        .children(frame.map(|(shown, left)| div().absolute().inset_0().opacity(left).child(faces::held_scaled(shown, size))))
}

/// How much of what is under a picture going (`over` of it still there) shows: all of it until
/// the picture over it is a quarter gone, then less as it goes, so the face is never seen
/// through while the two cross (two pictures each half there would be).
fn under(over: f32) -> f32 {
    ((1. - over) / (1. - UNDER_HOLDS)).min(1.)
}

/// How much of each end's picture a face `size` across between `ends` shows: the larger one's
/// over the smaller as far as the size has come from the smaller end to the larger; the smaller,
/// under it, whole until the larger is three quarters there and gone with it, so the face is
/// never seen through while the two cross (two pictures each half there would be).
fn crossing(size: f32, [small, large]: [f32; 2]) -> [f32; 2] {
    if large - small < 0.01 {
        return [0., 1.];
    }
    let over = ((size - small) / (large - small)).clamp(0., 1.);
    [under(over), over]
}

/// How far the larger picture comes over the smaller before the smaller starts to go.
const UNDER_HOLDS: f32 = 0.75;

/// A group's face `size` across, its picture drawn `drawn` across. The person's initials are
/// «EV» on a disc of 28 or more, «E» on a smaller one; `settled`: one or the other, as a face at
/// rest has them; on the way, the two cross over a few points round 28 as the disc grows or
/// shrinks, so neither comes or goes in a frame.
fn group_face(group: &cadrega_core_client::BotGroup, all: &[Conversation], size: f32, drawn: f32, mode: Mode, settled: bool) -> gpui::Div {
    let bots: Vec<&Conversation> = group.members.iter().filter_map(|id| all.iter().find(|x| x.id == *id)).filter(|m| m.bot.is_some() && m.group.is_none()).collect();
    let count = (bots.len() + 1).min(4);
    let discs = cluster(count, size);
    let members: Vec<(&str, &str)> = bots.iter().take(count - 1).filter_map(|m| m.bot.as_ref()).map(|b| (faces::shape(&b.shape), faces::color(&b.color))).collect();
    let person = discs[0];
    let light = mode == Mode::Light;
    let both = initials(person.2, settled);
    // On the way the size moves every frame: a quarter of a point is as fine as text is drawn,
    // and keeps the sizes its letters are drawn at few.
    let text = person.2 * 14. / 36.;
    let text = if settled { (text * 100.).round() / 100. } else { (text * 4.).round() / 4. };
    let ink = if light { gpui::rgb(0x1c1c1c) } else { gpui::rgb(0xdedede) };
    // The person's initials under the picture, which cuts the discs as the app's mark does.
    let me = |initials: &'static str, opacity: f32| {
        (opacity > 0.).then(|| {
            div()
                .absolute()
                .left(px(person.0))
                .top(px(person.1))
                .size(px(person.2))
                .flex()
                .items_center()
                .justify_center()
                .text_size(px(text))
                .font_weight(gpui::FontWeight(600.))
                .text_color(gpui::Hsla { a: 0.66 * opacity, ..gpui::Hsla::from(ink) })
                .child(initials)
        })
    };
    let picture = faces::group(&members, drawn, mode, &cluster(count, drawn));
    div()
        .relative()
        .flex_none()
        .size(px(size))
        .children(me("EV", both))
        .children(me("E", 1. - both))
        .children(picture.map(|image| gpui::img(gpui::ImageSource::Render(image)).absolute().left_0().top_0().size(px(size))))
}

/// How much of «EV» a group's person shows on a disc `across` points wide (the rest is «E»):
/// `settled`, all from 28 and none under, as a face at rest; on the way none under 24, all from
/// 32, a smoothstep between.
fn initials(across: f32, settled: bool) -> f32 {
    let u = ((across - INITIALS_TURN) / INITIALS_CROSSING + 0.5).clamp(0., 1.);
    let mix = u * u * (3. - 2. * u);
    if settled { mix.round() } else { mix }
}

/// The disc across which the person's initials turn from «E» to «EV», and the points over which
/// they cross on the way (no face at rest is drawn between 24 and 32: the rail's and a row's 36
/// and a tile's 60 give discs of 20, 24, 33⅓, 36 or 40).
const INITIALS_TURN: f32 = 28.;
const INITIALS_CROSSING: f32 = 8.;

/// GroupAvatar.tsx's `layout`: one, two, three or four discs in a square of `f`, as (x, y, d).
fn cluster(count: usize, f: f32) -> Vec<(f32, f32, f32)> {
    match count {
        0 | 1 => vec![(0., 0., f)],
        2 => {
            let d = 2. * f / 3.;
            vec![(0., 0., d), (f / 3., f / 3., d)]
        }
        3 => {
            let (d, r) = (5. * f / 9., 4. * f / 9.);
            vec![(r / 2., 0., d), (0., r, d), (r, r, d)]
        }
        _ => {
            let (d, r) = (5. * f / 9., 4. * f / 9.);
            vec![(0., 0., d), (r, 0., d), (0., r, d), (r, r, d)]
        }
    }
}

pub fn name(c: &Conversation) -> String {
    c.bot.as_ref().map(|b| b.name.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| c.title.clone())
}

/// A Bot as the sidebar and the rail list it, whichever its Computer: its chat by its whole key,
/// so the same id on two Computers is two Bots (`Names`).
#[derive(Clone)]
pub(crate) struct Listed<'a> {
    pub key: ChatKey,
    pub chat: &'a Conversation,
    /// Its Computer as the broker says it; none for this Mac's.
    pub entry: Option<&'a ComputerEntry>,
    /// Pinned where it lives: in this Mac's arrangement, or as its owner publishes it (the same
    /// pin on every Mac: a paired Bot is pinned and unpinned by asking its owner).
    pub pinned: bool,
    /// What its Computer says of it now. Not: the last reading kept, dimmed, «Ultima lettura»,
    /// nothing to press.
    pub confirmed: bool,
}

impl Listed<'_> {
    /// Its name, and for a Bot not this Mac's its Computer's: what the rail's "⋯", the cards and a
    /// screen reader say.
    pub fn label(&self) -> String {
        let bot = name(self.chat);
        match self.entry {
            Some(entry) => format!("{bot} · {}", entry.name),
            None => bot,
        }
    }

    pub fn open(&self) -> Event {
        match self.key.here_id() {
            Some(id) => Event::Select(id.to_owned()),
            None => Event::SelectPaired(self.key.clone()),
        }
    }

    /// What its row's second line says: what it last said (as its own Computer's rows tell), or
    /// for a Bot not said now its last reading.
    pub fn status(&self, model: Option<&Model>) -> String {
        match self.entry {
            None => model.map(|m| m.bot_status(self.chat)).unwrap_or_default(),
            Some(entry) if self.confirmed => bot_status(self.chat, &entry.rows),
            Some(_) => cadrega_i18n::t("shell.sidebar.lastRead").into(),
        }
    }

    /// At work, as its Computer says it now.
    pub fn running(&self) -> bool {
        self.confirmed && self.chat.run_id.as_deref().is_some_and(|r| !r.is_empty())
    }

    /// It said something since the person last read it, and it is not the Bot in front.
    pub fn unread(&self, active: bool) -> bool {
        self.confirmed && !active && self.chat.unseen()
    }

    /// Who its menu and its pin ask: none while its Computer has not said it now.
    pub(crate) fn owner(&self) -> Option<Owner> {
        match self.entry {
            None => Some(Owner::Here(self.chat.id.clone())),
            Some(entry) => super::menu::OwnerRow::from(entry, self.chat).filter(|_| self.confirmed).map(|row| Owner::There(self.key.clone(), row)),
        }
    }
}

/// Who a Bot's menu and pin ask, owned for its listeners: this Mac's core for its own Bot, the
/// owner of a paired one (its row's menu, `menu::OwnerRow`, the one «Fissa» of every Mac).
#[derive(Clone)]
pub(crate) enum Owner {
    Here(String),
    There(ChatKey, super::menu::OwnerRow),
}

impl Owner {
    /// Its menu beside the element placed under `anchor` (its "⋯", its row, its tile), by that key.
    pub(crate) fn menu(&self, anchor: &str, shell: &mut Shell, window: &mut gpui::Window, cx: &mut Context<Shell>) {
        match self {
            Owner::Here(id) => shell.open_bot_menu_at(id, anchor, window, cx),
            Owner::There(key, row) => {
                let menu = super::rows::RowMenu { key: key.clone(), archive: vec![], leaves_front: false, owner: Some(row.clone()) };
                shell.open_row_menu(anchor, anchor, &menu, window, cx);
            }
        }
    }

    /// The pin under the pointer on its row (a row is a Bot not pinned): what its menu's «Fissa» does.
    pub(crate) fn pin(&self, shell: &mut Shell, cx: &mut Context<Shell>) {
        match self {
            Owner::Here(id) => shell.sidebar_event(Event::Arrange(SidebarOp::PinChat { id: id.clone(), pinned: true }), cx),
            Owner::There(_, row) => row.toggle_pin(shell, cx),
        }
    }
}

/// How a Bot is drawn in the sidebar: its tile among the pinned, or its row.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Shape {
    Tile,
    Row,
}

/// Every name a Bot's drawing in the sidebar goes by, made here alone from its whole key and its
/// role: the place its card and its menu hang from (`placed`), its elements' ids (steady from
/// frame to frame, which the pointer's hover holds by), its "⋯", its card and its live face's
/// place. This Mac's Bot's names are its bare id's, as they always were.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Names {
    pub card: Card,
    /// `rail:<key>` for a tile, `bot:<key>` for a row: the card's anchor (`Card::key`).
    pub anchor: String,
    pub element: String,
    /// Its menu's button on a row («⋯»), its whole tile on a tile: where its menu opens from a
    /// screen reader too, placed with or without the pointer on it.
    pub more: String,
    /// Its pin on a row, placed with or without the pointer on it.
    pub pin: String,
    /// Its live face's key (`tile:<id>`, `row:<id>`): a Bot of this Mac's only.
    pub face: Option<String>,
}

impl Names {
    pub fn of(key: &ChatKey, role: Shape) -> Names {
        let text = key.text();
        let card = match role {
            Shape::Tile => Card::Tile(text.clone()),
            Shape::Row => Card::Bot(text.clone()),
        };
        let (element, face) = match role {
            Shape::Tile => ("tile", "tile"),
            Shape::Row => ("bot-row", "row"),
        };
        Names { anchor: card.key(), card, element: format!("{element}:{text}"), more: format!("bot-more:{text}"), pin: format!("bot-pin:{text}"), face: key.here_id().map(|id| format!("{face}:{id}")) }
    }
}

/// The Bots listed, pinned ones and others: what the sidebar draws as tiles and rows, the rail
/// as one run.
#[derive(Default)]
pub(crate) struct Section<'a> {
    pub tiles: Vec<Listed<'a>>,
    pub rows: Vec<Listed<'a>>,
}

impl<'a> Section<'a> {
    pub fn is_empty(&self) -> bool {
        self.tiles.is_empty() && self.rows.is_empty()
    }

    /// One run, as the rail shows them and a screen reader reads them: the tiles, then the rows.
    pub fn run(self) -> Vec<Listed<'a>> {
        self.tiles.into_iter().chain(self.rows).collect()
    }
}

/// The Bots of this Mac (`here`: its chats and its pins, when it is listed) and of each paired
/// Computer, in one section: the tiles are this Mac's in its order (`ordered_bots`), then each
/// paired Computer's in the order given, each in its catalogue's; the rows the same. Nothing is
/// sorted across Computers: a row does not move when another Computer's catalogue arrives.
pub(crate) fn listed<'a>(here: Option<(&'a [Conversation], &[String])>, paired: impl IntoIterator<Item = &'a ComputerEntry>) -> Section<'a> {
    let mut section = Section::default();
    if let Some((chats, pinned)) = here {
        let (tiles, rows) = ordered_bots(chats, pinned);
        let own = |chat: &'a Conversation, pinned: bool| Some(Listed { key: ChatKey::here(&chat.id)?, chat, entry: None, pinned, confirmed: true });
        section.tiles.extend(tiles.into_iter().filter_map(|c| own(c, true)));
        section.rows.extend(rows.into_iter().filter_map(|c| own(c, false)));
    }
    for entry in paired {
        for bot in paired_bots(entry) {
            if bot.pinned { section.tiles.push(bot) } else { section.rows.push(bot) }
        }
    }
    section
}

/// The Bots the rail and the sidebar list with these Computers paired, under this window's
/// presentation of them (merged.rs `here_shown`, `shown_entries`: the sources the list has).
pub(crate) fn shown<'a>(chats: &'a [Conversation], pinned: &[String], entries: &'a [ComputerEntry], view: &crate::computers_view::ComputersView) -> Section<'a> {
    listed(super::merged::here_shown(entries, view).then_some((chats, pinned)), super::merged::shown_entries(entries, view))
}

/// The Bots of the list's sources: all of them in the one list, one Computer's in its part of
/// «Per computer».
pub(crate) fn of_sources<'s, 'a: 's>(sources: impl IntoIterator<Item = &'s Source<'a>>) -> Section<'a> {
    let sources: Vec<&Source<'a>> = sources.into_iter().collect();
    let here = sources.iter().find(|s| s.computer.is_here()).map(|s| (s.conversations, s.state.pinned.clone()));
    listed(here.as_ref().map(|(chats, pinned)| (*chats, pinned.as_slice())), sources.iter().filter_map(|s| s.entry))
}

/// A paired Computer's Bots: the rows of its catalogue that are Bots, in its order, said now
/// while it is readable and reachable; then those it said before and has not said again (kept,
/// newest first, until its catalogue is whole: broker/model.rs `unconfirmed_bots`).
fn paired_bots(entry: &ComputerEntry) -> Vec<Listed<'_>> {
    let home = crate::front::Computer::Paired(entry.pin.clone());
    let live = crate::paired::readable(entry).is_some() && entry.status.reach.state == crate::broker::protocol::ReachState::Reachable;
    let listed = entry.rows.iter().filter(|c| c.bot.is_some()).map(|c| (c, entry.pinned.contains(&c.id), live));
    let mut saved: Vec<_> = entry.unconfirmed_bots.values().map(|(c, pinned)| (c, *pinned, false)).collect();
    saved.sort_by(|(a, ..), (b, ..)| b.updated_at.total_cmp(&a.updated_at).then_with(|| a.id.cmp(&b.id)));
    listed.chain(saved).filter_map(|(chat, pinned, confirmed)| Some(Listed { key: ChatKey::new(home.clone(), &chat.id)?, chat, entry: Some(entry), pinned, confirmed })).collect()
}

/// Paired Computer faces use the published shape and colour. Neither a remote avatar id
/// nor a colliding chat id selects a file or a live face from the local helper. At rest as this
/// Mac's are (`faces::rest`): beside them in the one section, the same body and eyes.
pub(crate) fn paired_face(c: &Conversation, size: f32, mode: Mode) -> gpui::AnyElement {
    let profile = c.bot.as_ref();
    faces::rest(faces::shape(profile.map_or("", |b| &b.shape)), faces::color(profile.map_or("", |b| &b.color)), mode, size)
}

/// A listed Bot's face at `size` in its place: this Mac's moves there (`names.face`) when
/// `faces` says it is seen and `live` that it may (not in a copy that takes nothing, as the list
/// a slide takes away), and that place is recorded for the chrome's flight either way; hidden
/// (`faces` false: in flight, or a copy not seen) or not live it is at rest, asking the engine
/// for nothing. A paired Bot's is its published look at rest, which never flies.
fn listed_face(bot: &Listed, names: &Names, all: &[Conversation], size: f32, faces: bool, live: bool, mode: Mode, placed_at: &Placed) -> gpui::Div {
    match &names.face {
        Some(key) => div()
            .relative()
            .flex_none()
            .size(px(size))
            .child(placed(placed_at, &format!("face:{key}")))
            .child(face(bot.chat, all, size, mode, (faces && live).then(|| (key.clone(), true))).when(!faces, |d| d.invisible())),
        None => div().relative().flex_none().size(px(size)).child(paired_face(bot.chat, size, mode)),
    }
}

/// What the section's «+» makes a Bot on.
#[derive(Clone)]
pub(crate) enum Plus {
    /// The one section: here, or with paired Computers that make Bots the choice of where
    /// (`Shell::new_bot`).
    Anywhere,
    /// This Mac's part of «Per computer»: here.
    Here,
    /// A paired Computer's part of «Per computer»: there, its name in the tip; no «←».
    There(crate::front::Computer, String),
}

/// The key the «+»'s menu opens by and hangs from.
pub(crate) const NEW_BOT: &str = "bots-new";

/// What a section is drawn with besides its Bots.
pub(crate) struct Look<'a> {
    pub plus: Plus,
    /// The chat in front (`ChatKey::text`, "" for none): its Bot is lit.
    pub front: &'a str,
    /// The paired Computers, for the glyph of a Bot not this Mac's on its row (none in «Per
    /// computer», where its part says the Computer).
    pub computers: Option<&'a [ComputerEntry]>,
    /// This Mac's faces seen (false: the section laid out hidden while the chrome moves, or the
    /// copy that fades meanwhile, its faces in flight).
    pub faces: bool,
    /// A copy that takes no pointer, laid out as the section is: the one that fades on its own
    /// while the chrome moves (chrome_motion.rs, chrome.css `.cc-motion-labels`), and the section
    /// laid out hidden meanwhile. Nothing in it lights, listens, answers or shows its tip, its
    /// rows' actions are not there, and the pointer reaches what is under it.
    pub inert: bool,
    /// «Crea il tuo primo Bot» in place of the Bots (`invites`).
    pub invite: bool,
}

/// Whether a section invites to make the first Bot: only when there is no Bot at all, on this
/// Mac (`chats`) or on any paired Computer (`entries`), whatever the filter, the hidden
/// Computers or «Per computer» show; and never in a paired Computer's part, whose «+» is there.
/// An empty part of this Mac beside Bots elsewhere shows nothing: its header's «+» makes one.
pub(crate) fn invites(plus: &Plus, chats: &[Conversation], entries: &[ComputerEntry]) -> bool {
    !matches!(plus, Plus::There(..)) && listed(Some((chats, &[])), entries).is_empty()
}

/// The invitation brightens while its row is hovered, reversing from its current opacity.
#[derive(Default)]
pub(super) struct InviteFade {
    over: bool,
    start: Option<(std::time::Instant, f32)>,
}

impl InviteFade {
    pub(super) fn opacity(&mut self, over: bool, window: &mut gpui::Window) -> f32 {
        let now = std::time::Instant::now();
        let target = if self.over { 0.82 } else { 0.46 };
        let mut opacity = target;
        if let Some((at, from)) = self.start {
            let progress = now.duration_since(at).as_secs_f32() / 0.15;
            if progress < 1. {
                opacity = from + (target - from) * crate::motion::smooth(progress);
            } else {
                self.start = None;
            }
        }
        if over != self.over {
            self.over = over;
            if crate::motion::reduced() {
                self.start = None;
                return if over { 0.82 } else { 0.46 };
            }
            self.start = Some((now, opacity));
        }
        if self.start.is_some() {
            window.request_animation_frame();
        }
        opacity
    }
}

/// The section: "Bot" with its tools, the tiles, the rows; or the invitation to make one when
/// there is no Bot at all (not in a paired Computer's part of «Per computer»).
pub(crate) fn section(bots: &Section, look: Look, model: Option<&Model>, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> gpui::AnyElement {
    let t = &ink.t;
    let all = model.map(|m| m.state.conversations.as_slice()).unwrap_or_default();
    let header = div()
        .flex()
        .items_center()
        .justify_between()
        .pr(px(6.))
        .child(div().h(px(m::SECTION)).px(px(7.)).flex().items_center().text_color(t.side.section).typeset(Type::SECTION, t.font).child("Bot"))
        .child(tools(&look.plus, look.inert, ink, placed_at, cx));
    let seen = |at: Option<f64>| crate::seen::last_seen(at, ink.now);
    let mark = |bot: &Listed| Some(super::merged::mark(bot.entry?, look.computers?, &seen));
    let mut tile_elements = Vec::new();
    for bot in &bots.tiles {
        tile_elements.push(ink.edge(tile(bot, all, &look, ink, placed_at, cx)));
    }
    let mut row_elements = Vec::new();
    for bot in &bots.rows {
        row_elements.push(ink.edge(row(bot, all, bot.status(model), mark(bot).as_ref(), &look, ink, placed_at, cx)));
    }
    let invite = look.invite;
    div()
        .relative()
        .mb(px(m::GROUPS_GAP))
        .child(ink.edge(header))
        .when(!tile_elements.is_empty(), |d| {
            d.child(div().flex().flex_wrap().justify_center().gap_x(px(4.)).gap_y(px(12.)).pt(px(6.)).pb(px(12.)).children(tile_elements))
        })
        .child(div().flex().flex_col().gap(px(1.)).children(row_elements))
        .when(invite, |d| {
            let cube = div()
                .flex_none()
                .size(px(m::BOT_FACE))
                .flex()
                .items_center()
                .justify_center()
                .text_color(t.side.fg.opacity(ink.invite_opacity))
                .child(crate::kit::icon("inline/bot-empty").size(px(m::BOT_FACE)));
            let label = div()
                .flex_1()
                .min_w_0()
                .truncate()
                .typeset(Type::ROW.line(20.), t.font)
                .text_color(t.side.label)
                .child(cadrega_i18n::t("shell.sidebar.createYourFirstBot"));
            d.child(ink.edge(
                row_lit("bots-first", t, false, !look.inert)
                    .h(px(m::BOT_ROW))
                    .gap(px(10.))
                    .pl(px(6.))
                    .pr(px(8.))
                    .child(cube)
                    .child(label)
                    .when(!look.inert, |d| {
                        d.child(placed(placed_at, "bots-first"))
                            .on_click(event(cx, Event::Overlay(serde_json::json!({ "kind": "bot.create" }))))
                    }),
            ))
        })
        .into_any_element()
}

/// The header's tools: «←», which moves the Bots to the rail, and «+» (`Plus`); as they rest in
/// the copy that takes no pointer.
fn tools(plus: &Plus, inert: bool, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> gpui::Div {
    let t = &ink.t;
    let left = !matches!(plus, Plus::There(..));
    if inert {
        let still = |glyph: &'static str, size: f32| div().flex_none().w(px(32.)).h(px(30.)).flex().items_center().justify_center().text_color(t.side.icon).child(crate::kit::icon(glyph).size(px(size)));
        return div().flex().items_center().gap(px(2.)).when(left, |d| d.child(still("inline/cc/left", 17.))).child(still("sidebar/plus", 18.));
    }
    let tool = |id: &'static str, glyph: &'static str, size: f32| IconButton::new(id, glyph, ButtonKind::Sidebar, t).size(32.).height(30.).glyph(size);
    let (key, tip, button) = match plus {
        Plus::There(computer, name) => {
            let key = format!("bot-new:{}", computer.pin().map_or("", |p| p.as_str()));
            (key, cadrega_i18n::tf("shell.sidebar.newBotOn", &[("name", &(name).to_string())]), tool("new-bot", "sidebar/plus", 18.).on_click(event(cx, Event::NewBot(computer.clone()))))
        }
        Plus::Here => (NEW_BOT.to_string(), cadrega_i18n::t("shell.sidebar.newBot").into(), tool("bots-new", "sidebar/plus", 18.).on_click(event(cx, Event::Overlay(serde_json::json!({ "kind": "bot.create" }))))),
        Plus::Anywhere => {
            let open = ink.menu.as_deref() == Some(NEW_BOT);
            let button = tool("bots-new", "sidebar/plus", 18.).open(open).on_click(cx.listener(|shell: &mut Shell, _: &ClickEvent, window, cx| {
                cx.stop_propagation();
                shell.new_bot(window, cx);
            }));
            (NEW_BOT.to_string(), cadrega_i18n::t("shell.sidebar.newBot").into(), button)
        }
    };
    div()
        .flex()
        .items_center()
        .gap(px(2.))
        .when(left, |d| {
            d.child(tipped(
                div().id("tip-bots-left").relative().child(placed(placed_at, "bots-left")).child(tool("bots-left", "inline/cc/left", 17.).on_click(event(cx, Event::Arrange(SidebarOp::SetBots { bots: BotsPlace::Rail })))),
                "bots-left",
                Tip::new(cadrega_i18n::t("shell.sidebar.moveBotsToTheLeft")).board(),
                placed_at,
                cx,
            ))
        })
        .child(tipped(div().id(element_id("tip", &key)).relative().child(placed(placed_at, &key)).child(button), key.clone(), Tip::new(tip).board(), placed_at, cx))
}

/// A line of a Bot's row: cut with an ellipsis over one colour (the fade is drawn over it),
/// fading itself on glass, where it gives way to the pin under the pointer as the mask does.
fn words(text: String, color: gpui::Hsla, kind: crate::kit::text::Type, key: &str, glass: bool, t: &crate::kit::Theme, placed_at: &Placed) -> gpui::AnyElement {
    use crate::kit::fade::{Fade, Hover, faded};
    use crate::kit::text::Typeset;
    if !glass {
        return div().truncate().typeset(kind, t.font).text_color(color).child(text).into_any_element();
    }
    let hover = Hover { key: key.to_string(), fade: Fade { gone: 74., over: 18. }, placed: placed_at.clone(), held: false };
    div().min_w_0().overflow_hidden().child(faded(text.into(), Some(color), kind, t.font, Fade { gone: 0., over: 0.01 }, Some(hover))).into_any_element()
}

/// A Bot's name line, with its Computer's glyph right after it when paired. Over glass `words`
/// paints a zero-width `canvas().w_full()`, so the name's flex item is bounded by its measured
/// width instead of collapsing to 0 px beside the glyph (or pushing the glyph to the row's end).
#[allow(clippy::too_many_arguments)]
fn name_with_mark(
    bot_name: String,
    kind: crate::kit::text::Type,
    key: &str,
    glass: bool,
    glyph: Option<gpui::AnyElement>,
    measure: Option<&super::end::Measure>,
    t: &crate::kit::Theme,
    placed_at: &Placed,
) -> gpui::AnyElement {
    let name_line = words(bot_name.clone(), t.side.label, kind, key, glass, t, placed_at);
    match glyph {
        Some(glyph) => {
            let name_box = if glass {
                div()
                    .flex_1()
                    .min_w_0()
                    .when_some(measure, |d, measure| d.max_w(px(measure.width(&bot_name, kind, false).ceil() + 1.)))
                    .child(name_line)
            } else {
                div().min_w_0().child(name_line)
            };
            div().flex().items_center().min_w_0().gap(px(m::BOT_COMPUTER_GAP)).child(name_box).child(glyph).into_any_element()
        }
        None => name_line,
    }
}

/// A Bot's row, whichever its Computer: its face, its name (and the glyph of its Computer when
/// that is not this Mac) over what it last said, a dot for what is unread; under the pointer its
/// "⋯" and its pin. A Bot its Computer has not said now is dimmed, and nothing in it answers but
/// its card.
#[allow(clippy::too_many_arguments)]
fn row(bot: &Listed, all: &[Conversation], status: String, mark: Option<&super::merged::Mark>, look: &Look, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> gpui::AnyElement {
    let (t, k) = (&ink.t, &ink.k);
    let names = Names::of(&bot.key, Shape::Row);
    let text = bot.key.text();
    let active = text == look.front;
    let behind = if active { ink.selected } else { ink.hovered };
    let glass = t.glass.sidebar.is_some();
    let owner = if look.inert { None } else { bot.owner() };
    let more_open = ink.menu.as_deref() == Some(names.more.as_str());
    // The Computer's glyph right after the name, the name cut before it.
    let glyph = mark.map(|mark| if look.inert { super::end::computer_drawn(mark, ink).into_any_element() } else { super::end::computer_sign(mark, &names.anchor, ink, placed_at, cx) });
    let name_line = name_with_mark(name(bot.chat), crate::kit::text::Type::ROW.line(20.), &names.anchor, glass, glyph, ink.measure.as_ref(), t, placed_at);
    let words_of = div()
        .flex_1()
        .min_w_0()
        .flex()
        .flex_col()
        .gap(px(1.))
        .child(name_line)
        .when(!status.is_empty(), |d| d.child(words(status.clone(), t.side.muted, super::style::kind(13., 17., 400., crate::kit::fonts::Tracking::Normal), &names.anchor, glass, t, placed_at)));
    let the_face = listed_face(bot, &names, all, m::BOT_FACE, look.faces, !look.inert, t.mode, placed_at).when(bot.running(), |d| d.child(live_dot(8., 1., behind, ink)));
    let unread = bot.unread(active).then(|| div().flex_none().h_full().pt(px(11.)).child(div().size(px(7.)).rounded_full().bg(k.unread)));
    let lit = row_lit(element_id("bot", &text), t, active, bot.confirmed && !look.inert).h(px(m::BOT_ROW)).gap(px(10.)).pl(px(6.)).child(the_face).child(words_of);
    let body = div().id(gpui::ElementId::Name(names.element.clone().into())).relative().group("sb-row").when(!bot.confirmed, |d| d.opacity(m::BOT_UNCONFIRMED));
    if look.inert {
        // As it rests: no pointer on it, so no actions and its dot shown.
        return body.child(lit.children(unread)).into_any_element();
    }
    // The face turns to the pointer over the row (BotSidebar's `hover={rowRef}`).
    let (card, moved, left) = (names.card.clone(), names.face.clone(), names.face.clone());
    let open = bot.open();
    let (drag_key, drag_title) = (bot.key.clone(), name(bot.chat));
    let anchor = names.anchor.clone();
    body.on_hover(cx.listener(move |shell: &mut Shell, hovered: &bool, window, cx| {
        if let Some(left) = left.as_deref().filter(|_| !*hovered) {
            shell.face_pointer(left, None, cx);
        }
        shell.hover_card(card.clone(), *hovered, window, cx)
    }))
    .when_some(moved, |d, moved| d.on_mouse_move(cx.listener(move |shell: &mut Shell, e: &gpui::MouseMoveEvent, _, cx| shell.face_pointer(&moved, Some(e.position), cx))))
    .child(
        lit.children(unread.map(|d| d.when(owner.is_some(), |d| d.group_hover("sb-row", |s| s.invisible()))))
            .when(bot.confirmed, |d| {
                d.on_click(event(cx, open))
                    .on_mouse_down(MouseButton::Left, cx.listener(move |shell: &mut Shell, e: &gpui::MouseDownEvent, _, _| shell.press_chat(&drag_key, &drag_title, e.position)))
            })
            .when_some(owner.clone(), |d, owner| d.on_mouse_down(MouseButton::Right, right_click(owner, anchor, cx))),
    )
    .when_some(owner, |d, owner| {
        // Its words give way to the pin under the pointer (chrome.css's mask on `.sb-bot-text`):
        // over one colour a fade drawn over them, on glass their own (`words`).
        d.when(!glass, |d| d.child(
            div()
                .absolute()
                .right_0()
                .top_0()
                .w(px(92.))
                .h(px(m::BOT_ROW))
                .rounded_r(px(8.))
                .invisible()
                .group_hover("sb-row", |s| s.visible())
                .bg(gpui::linear_gradient(90., gpui::linear_color_stop(behind.opacity(0.), 0.), gpui::linear_color_stop(behind, 18. / 92.))),
        ))
        .child(actions(owner, &names, more_open, ink, placed_at, cx))
    })
    .child(placed(placed_at, &names.anchor))
    .into_any_element()
}

/// A row's "⋯" and pin, shown with the pointer on the row and while its menu is open.
fn actions(owner: Owner, names: &Names, more_open: bool, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> gpui::Div {
    let t = &ink.t;
    let (more_owner, more_key) = (owner.clone(), names.more.clone());
    div()
        .absolute()
        .right(px(4.))
        .top_0()
        .h(px(m::BOT_ROW))
        .flex()
        .items_center()
        .gap(px(2.))
        .when(!more_open, |d| d.invisible().group_hover("sb-row", |s| s.visible()))
        .child(tipped(
            div().id("bot-more").relative().child(placed(placed_at, &names.more)).child(
                IconButton::new("bot-more", "inline/cc/dots", ButtonKind::Sidebar, t).glyph(17.).open(more_open).on_click(cx.listener(
                    move |shell: &mut Shell, _: &ClickEvent, window, cx| {
                        cx.stop_propagation();
                        more_owner.menu(&more_key, shell, window, cx);
                    },
                )),
            ),
            names.more.clone(),
            Tip::new(cadrega_i18n::t("shell.sidebar.more")).board(),
            placed_at,
            cx,
        ))
        .child(tipped(
            div().id("pin").relative().child(placed(placed_at, &names.pin)).child(IconButton::new("pin", "sidebar/pin", ButtonKind::Sidebar, t).glyph(17.).on_click(cx.listener(
                move |shell: &mut Shell, _: &ClickEvent, _, cx| {
                    cx.stop_propagation();
                    owner.pin(shell, cx);
                },
            ))),
            names.pin.clone(),
            Tip::new(cadrega_i18n::t("shell.sidebar.pin")).board(),
            placed_at,
            cx,
        ))
}

/// A pinned Bot, whichever its Computer: its 60 px face over its name.
fn tile(bot: &Listed, all: &[Conversation], look: &Look, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> gpui::AnyElement {
    let (t, k) = (&ink.t, &ink.k);
    let names = Names::of(&bot.key, Shape::Tile);
    let active = bot.key.text() == look.front;
    let behind = if active { ink.selected } else { ink.hovered };
    let (hover, fg) = (t.side.hover, t.side.fg);
    let lit = bot.confirmed && !look.inert;
    let owner = if look.inert { None } else { bot.owner() };
    // The face turns to the pointer over the tile (BotSidebar's `hover={tile}`).
    let (card, moved, left) = (names.card.clone(), names.face.clone(), names.face.clone());
    let open = bot.open();
    let (drag_key, drag_title) = (bot.key.clone(), name(bot.chat));
    let anchor = names.anchor.clone();
    let label = super::style::kind(14., 18., 400., crate::kit::fonts::Tracking::Normal);
    div()
        .id(gpui::ElementId::Name(names.element.clone().into()))
        .relative()
        .flex()
        .flex_col()
        .items_center()
        .gap(px(6.))
        .min_w(px(m::TILE_NARROWEST))
        .max_w(px(m::TILE_WIDEST))
        .pt(px(6.))
        .px(px(m::TILE_SIDE))
        .pb(px(4.))
        .rounded(px(10.))
        .text_color(if active { fg } else { t.side.idle })
        .when(!bot.confirmed, |d| d.opacity(m::BOT_UNCONFIRMED))
        .when(active, |d| d.bg(ink.selected))
        .when(!active && lit, |d| d.hover(move |s| s.bg(hover).text_color(fg)))
        .when(!look.inert, |d| {
            d.on_hover(cx.listener(move |shell: &mut Shell, hovered: &bool, window, cx| {
                if let Some(left) = left.as_deref().filter(|_| !*hovered) {
                    shell.face_pointer(left, None, cx);
                }
                shell.hover_card(card.clone(), *hovered, window, cx)
            }))
            .when_some(moved, |d, moved| d.on_mouse_move(cx.listener(move |shell: &mut Shell, e: &gpui::MouseMoveEvent, _, cx| shell.face_pointer(&moved, Some(e.position), cx))))
        })
        .child(listed_face(bot, &names, all, m::TILE_FACE, look.faces, !look.inert, t.mode, placed_at).when(bot.running(), |d| d.child(live_dot(9., 2., behind, ink))))
        .when(bot.unread(active), |d| d.child(div().absolute().top(px(6.)).right(px(8.)).size(px(7.)).rounded_full().bg(k.unread)))
        .child(div().whitespace_nowrap().typeset(label, t.font).child(super::style::cut_to(cx, &name(bot.chat), label, t.font, m::TILE_WIDEST - 2. * m::TILE_SIDE)))
        .child(placed(placed_at, &names.anchor))
        .when(owner.is_some(), |d| d.child(placed(placed_at, &names.more)))
        .when(lit, |d| {
            d.on_click(event(cx, open))
                .on_mouse_down(MouseButton::Left, cx.listener(move |shell: &mut Shell, e: &gpui::MouseDownEvent, _, _| shell.press_chat(&drag_key, &drag_title, e.position)))
        })
        .when_some(owner, |d, owner| d.on_mouse_down(MouseButton::Right, right_click(owner, anchor, cx)))
        .into_any_element()
}

/// A right click on a Bot, its tile or its row: its menu beside it, as its "⋯" opens it
/// (BotSidebar's `onContextMenu`), so a pinned one can be unpinned.
fn right_click(owner: Owner, anchor: String, cx: &mut Context<Shell>) -> impl Fn(&gpui::MouseDownEvent, &mut gpui::Window, &mut gpui::App) + 'static {
    cx.listener(move |shell: &mut Shell, _: &gpui::MouseDownEvent, window, cx| {
        cx.stop_propagation();
        owner.menu(&anchor, shell, window, cx);
    })
}

/// The «+»'s menu when paired Computers make Bots (`homes`: each with its name, its kind of Mac
/// and whether it can be asked now; `here`, this Mac's kind): this Mac, then each of them, one
/// that cannot be asked now listed and disabled, as the other menus list what cannot be done
/// now. None without them: the «+» opens this Mac's form at once.
pub(crate) fn new_bot_entries(here: crate::broker::protocol::Machine, homes: &[(crate::front::Computer, String, crate::broker::protocol::Machine, bool)]) -> Option<Vec<super::menu::Entry>> {
    use super::computer_mark::glyph;
    use super::menu::Item;
    if homes.is_empty() {
        return None;
    }
    let mut entries = vec![Item::new(cadrega_i18n::t("shell.sidebar.onThisMac")).glyph(glyph(here)).says(Event::Overlay(serde_json::json!({ "kind": "bot.create" }))).entry()];
    for (computer, name, kind, ready) in homes {
        let item = if *ready { Item::new(cadrega_i18n::tf("shell.sidebar.onComputer", &[("name", &(name).to_string())])).says(Event::NewBot(computer.clone())) } else { Item::new(cadrega_i18n::tf("shell.sidebar.onUnavailable", &[("name", &(name).to_string())])).disabled() };
        entries.push(item.glyph(glyph(*kind)).entry());
    }
    Some(entries)
}

impl Shell {
    /// The one section's «+»: this Mac's form, or with paired Computers that make Bots the menu of
    /// where, read from what can be asked as the person presses (`Shell::bot_homes`).
    pub(crate) fn new_bot(&mut self, window: &mut gpui::Window, cx: &mut Context<Self>) {
        let here = super::merged::kind_of(self.model.as_ref().and_then(|m| m.state.machine.as_deref()).and_then(super::machine));
        let homes: Vec<_> = self.bot_homes().into_iter().map(|(e, ready)| (crate::front::Computer::Paired(e.pin.clone()), e.name.clone(), super::merged::kind_of(e.machine), ready)).collect();
        match new_bot_entries(here, &homes) {
            Some(entries) => self.open_menu(NEW_BOT, entries, super::menu::Side::Below, window, cx),
            None => self.sidebar_event(Event::Overlay(serde_json::json!({ "kind": "bot.create" })), cx),
        }
    }
}


/// A Bot's "⋯" and right click (BotSidebar's `botMenuItems`, Grok Bot's): Fissa, Segna come
/// letto or non letto; Rinomina; Copia ID conversazione; Elimina, not while it works.
pub(crate) fn bot_menu(c: &Conversation, pinned: bool) -> Vec<super::menu::Entry> {
    use super::menu::{Entry, Item};
    let id = c.id.clone();
    let mut entries = vec![Item::new(if pinned { cadrega_i18n::t("shell.sidebar.unpin") } else { cadrega_i18n::t("shell.sidebar.pin") }).glyph("pin").says(Event::Arrange(SidebarOp::PinChat { id: id.clone(), pinned: !pinned })).entry()];
    if c.preview.is_some() {
        let unread = c.unseen();
        let through = c.outcome;
        let read = crate::front::ChatKey::here(&id);
        entries.push(
            Item::new(if unread { cadrega_i18n::t("shell.sidebar.markAsRead") } else { cadrega_i18n::t("shell.sidebar.markAsUnread") })
                .glyph(if unread { "check" } else { "bell" })
                .on(move |shell, _, cx| {
                    if let Some(read) = &read && shell.mark_read(read, unread.then_some(through), cx) {
                        shell.reads.remember(read.clone(), through);
                    }
                })
                .entry(),
        );
    }
    entries.push(Entry::Separator);
    entries.push(Item::new(if c.group.is_some() { cadrega_i18n::t("shell.sidebar.renameChat") } else { cadrega_i18n::t("shell.sidebar.renameBot") }).glyph("edit").says(Event::Overlay(serde_json::json!({ "kind": "bot.rename", "args": { "conversationId": id } }))).entry());
    entries.push(Entry::Separator);
    let copy = id.clone();
    entries.push(Item::new(cadrega_i18n::t("shell.sidebar.copyConversationID")).glyph("copy").on(move |_, _, cx| cx.write_to_clipboard(gpui::ClipboardItem::new_string(copy.clone()))).entry());
    entries.push(Entry::Separator);
    let delete = Item::new(cadrega_i18n::t("common.delete")).glyph("trash");
    let running = c.run_id.as_deref().is_some_and(|r| !r.is_empty());
    entries.push(if running { delete.disabled() } else { delete.says(Event::Overlay(serde_json::json!({ "kind": "bot.delete", "args": { "conversationId": id } }))) }.entry());
    entries
}

impl Shell {
    /// A Bot's "⋯" on its row: its menu beside it, or closed if it is the one open.
    pub(crate) fn open_bot_menu(&mut self, id: &str, window: &mut gpui::Window, cx: &mut Context<Self>) {
        self.open_bot_menu_at(id, &format!("bot-more:{id}"), window, cx);
    }

    /// A Bot's menu beside the element placed under `key` (its "⋯", its tile, its row).
    pub(crate) fn open_bot_menu_at(&mut self, id: &str, key: &str, window: &mut gpui::Window, cx: &mut Context<Self>) {
        let Some(c) = self.model.as_ref().and_then(|m| m.state.conversation(id)).cloned() else { return };
        let pinned = self.model.as_ref().and_then(|m| m.sidebar.as_ref()).is_some_and(|s| s.pinned.contains(&c.id));
        self.open_menu(key, bot_menu(&c, pinned), super::menu::Side::Right, window, cx);
    }

    /// Read, or not read yet, as the person says (`conversation.read`).
    /// A chat of this Mac read or unread, in its core: the id only `ChatKey::here_id` gives, so a
    /// paired Computer's chat is never marked here.
    pub(crate) fn mark_read(&mut self, key: &crate::front::ChatKey, through: Option<u64>, cx: &mut Context<Self>) -> bool {
        let Some(id) = key.here_id() else { return false };
        let Some(model) = self.core.as_ref().and(self.model.as_ref()) else { return false };
        let read = match through {
            Some(n) => model.client.conversation_read_through(id, n),
            None => model.client.conversation_mark_unread(id),
        };
        cx.spawn(async move |_, _| {
            if let Err(error) = read.await { eprintln!("core: conversation.read: {error}"); }
        }).detach();
        true
    }
}

/// The green dot of a Bot at work, cut out of what is behind it.
pub fn live_dot(size: f32, inset: f32, behind: Hsla, ink: &Ink) -> impl IntoElement {
    div()
        .absolute()
        .right(px(inset - 2.))
        .bottom(px(inset - 2.))
        .size(px(size + 4.))
        .rounded_full()
        .bg(behind)
        .flex()
        .items_center()
        .justify_center()
        .child(div().size(px(size)).rounded_full().bg(ink.k.live))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::broker::Computers;
    use crate::broker::protocol::{FromBroker, Machine};
    use crate::front::{Computer, Pin};
    use serde_json::{Value, json};

    pub(crate) fn pin(c: char) -> Pin {
        Pin::new(&c.to_string().repeat(43)).unwrap()
    }

    /// A Bot's row as a core or a catalogue says it; `pinned`, as its owner's catalogue publishes it.
    pub(crate) fn bot(id: &str, name: &str, updated: f64, pinned: bool) -> Value {
        let mut row = json!({ "id": id, "title": name, "cwd": "/w", "provider": "codex", "state": "idle", "updatedAt": updated, "waiting": false,
            "bot": { "name": name, "label": "", "shape": "blob", "color": "green" } });
        // A catalogue says a pin by presence (catalog.ts).
        if pinned {
            row["pinned"] = json!(true);
        }
        row
    }

    pub(crate) fn local(rows: &[Value]) -> Vec<Conversation> {
        rows.iter().map(|r| serde_json::from_value(r.clone()).unwrap()).collect()
    }

    /// Paired Computers as the broker says them: each its letter, its name, whether it is reached
    /// now (its catalogue live then, else as last read, unreadable), its catalogue's rows; then the
    /// Bots each has withdrawn from a later cut of it without accounting for all its Bots (kept as
    /// last read: broker/model.rs `unconfirmed_bots`).
    pub(crate) fn computers(all: &[(char, &str, bool, Vec<Value>)], withdrawn: &[(char, &str)]) -> Computers {
        let generation = json!({ "start": "00112233aabbccdd", "n": 1 });
        let list: Vec<Value> = all.iter().map(|(c, name, reached, _)| json!({ "computer": pin(*c).as_str(), "name": name, "incarnation": "1:2:3", "machine": "desktop",
            "status": { "reach": { "state": if *reached { "reachable" } else { "unreachable" } }, "access": { "state": "ok" }, "version": { "state": "same", "here": "1" } } })).collect();
        let mut lines = vec![json!({ "type": "computers", "list": list })];
        for (c, _, reached, rows) in all {
            lines.push(json!({ "type": "catalog", "computer": pin(*c).as_str(), "incarnation": "1:2:3", "generation": generation, "live": reached, "total": rows.len(), "rows": rows }));
        }
        for (c, id) in withdrawn {
            lines.push(json!({ "type": "rows", "computer": pin(*c).as_str(), "incarnation": "1:2:3", "generation": generation, "upsert": [], "remove": [id], "total": 0 }));
        }
        let mut computers = Computers::default();
        for line in lines {
            computers.apply(1, FromBroker::parse(&line.to_string()).unwrap_or_else(|| panic!("{line}")));
        }
        computers
    }

    fn texts(bots: &[Listed]) -> Vec<String> {
        bots.iter().map(|b| b.key.text()).collect()
    }

    fn there(c: char, id: &str) -> String {
        format!("{}/chat/{id}", pin(c))
    }

    #[test]
    fn one_section_holds_this_macs_tiles_then_each_computers_and_the_rows_the_same() {
        let here = local(&[bot("l1", "Uno", 3., false), bot("l2", "Due", 2., false), bot("l3", "Tre", 1., false)]);
        let k = computers(&[
            ('A', "Studio", true, vec![bot("a1", "Studio uno", 9., true), bot("a2", "Studio due", 8., false)]),
            ('B', "Mini", true, vec![bot("b1", "Mini uno", 7., false), bot("b2", "Mini due", 6., true)]),
        ], &[]);
        let pinned = vec!["l1".to_string(), "l2".to_string()];
        let entries: Vec<&ComputerEntry> = k.entries().iter().collect();
        let section = listed(Some((here.as_slice(), pinned.as_slice())), entries.iter().copied());
        // This Mac's pins most recent last, as ordered_bots has them; then each Computer's in its
        // catalogue's order: nothing re-sorted across Computers.
        assert_eq!(texts(&section.tiles), ["l2".to_string(), "l1".into(), there('A', "a1"), there('B', "b2")]);
        assert_eq!(texts(&section.rows), ["l3".to_string(), there('A', "a2"), there('B', "b1")]);
        // A newer Bot on a Computer listed later moves nothing before it.
        let k = computers(&[('A', "Studio", true, vec![bot("a2", "Studio due", 8., false)]), ('B', "Mini", true, vec![bot("b1", "Mini uno", 99., false)])], &[]);
        let section = listed(Some((here.as_slice(), pinned.as_slice())), k.entries());
        assert_eq!(texts(&section.rows), ["l3".to_string(), there('A', "a2"), there('B', "b1")]);
        // The rail reads one run: every tile, then every row.
        assert_eq!(texts(&listed(Some((here.as_slice(), pinned.as_slice())), k.entries()).run()), ["l2".to_string(), "l1".into(), "l3".into(), there('A', "a2"), there('B', "b1")]);
    }

    #[test]
    fn without_a_paired_computer_the_section_is_this_macs_as_it_was() {
        let here = local(&[bot("l1", "Uno", 3., false), bot("l2", "Due", 2., false)]);
        let pinned = vec!["l2".to_string()];
        let (tiles, rows) = ordered_bots(&here, &pinned);
        let section = shown(&here, &pinned, &[], &crate::computers_view::ComputersView::default());
        assert_eq!(texts(&section.tiles), tiles.iter().map(|c| c.id.clone()).collect::<Vec<_>>());
        assert_eq!(texts(&section.rows), rows.iter().map(|c| c.id.clone()).collect::<Vec<_>>());
        assert!(section.tiles.iter().chain(&section.rows).all(|b| b.entry.is_none() && b.confirmed && b.open() == Event::Select(b.chat.id.clone())));
        // Its names are the bare ids' they always were: the cards, the anchors, the scenes read them.
        let names = Names::of(&section.rows[0].key, Shape::Row);
        assert_eq!((names.anchor.as_str(), names.element.as_str(), names.more.as_str(), names.face.as_deref()), ("bot:l1", "bot-row:l1", "bot-more:l1", Some("row:l1")));
        assert_eq!(names.card, Card::Bot("l1".into()));
        let names = Names::of(&section.tiles[0].key, Shape::Tile);
        assert_eq!((names.anchor.as_str(), names.element.as_str(), names.face.as_deref()), ("rail:l2", "tile:l2", Some("tile:l2")));
        assert_eq!(names.card, Card::Tile("l2".into()));
        assert!(listed(None, Vec::<&ComputerEntry>::new()).is_empty());
    }

    #[test]
    fn one_id_on_two_computers_is_two_bots_each_named_by_its_computer() {
        let here = local(&[bot("same", "Qui", 3., false)]);
        let k = computers(&[('A', "Studio", true, vec![bot("same", "Studio", 2., false)]), ('B', "Mini", true, vec![bot("same", "Mini", 1., true)])], &[]);
        let section = listed(Some((here.as_slice(), &[][..])), k.entries());
        let all: Vec<&Listed> = section.tiles.iter().chain(&section.rows).collect();
        assert_eq!(all.len(), 3);
        let names: Vec<Names> = all.iter().map(|b| Names::of(&b.key, if b.pinned { Shape::Tile } else { Shape::Row })).collect();
        for (i, a) in names.iter().enumerate() {
            for b in &names[i + 1..] {
                assert!(a.anchor != b.anchor && a.element != b.element && a.more != b.more && a.card != b.card, "{a:?} {b:?}");
            }
        }
        // Only this Mac's Bot has a live face: a paired one keeps its still.
        assert_eq!(names.iter().map(|n| n.face.clone()).collect::<Vec<_>>(), [None, Some("row:same".to_string()), None]);
        assert_eq!(all.iter().map(|b| b.label()).collect::<Vec<_>>(), ["Mini · Mini", "Qui", "Studio · Studio"]);
        assert_eq!(all[0].open(), Event::SelectPaired(ChatKey::new(Computer::Paired(pin('B')), "same").unwrap()));
    }

    #[test]
    fn a_bot_its_computer_has_not_said_now_is_its_last_reading_dimmed_with_nothing_to_ask() {
        let mut working = bot("w", "Al lavoro", 5., false);
        working["state"] = json!("running");
        working["runId"] = json!("run-w");
        working["outcome"] = json!(2);
        working["seen"] = json!(1);
        let k = computers(&[('A', "Studio", false, vec![working.clone()])], &[]);
        let section = listed(None, k.entries());
        let away = &section.rows[0];
        assert!(!away.confirmed && away.status(None) == "Ultima lettura" && !away.running() && !away.unread(false) && away.owner().is_none());
        // Its Computer's glyph beside its name still looks at that Computer now, as the glyph of
        // every chat row of an unreadable Computer does (merged.rs `mark`: the one rule for both).
        let mark = super::super::merged::mark(&k.entries()[0], k.entries(), &|_| String::new());
        assert_eq!(mark.press, Some(Event::Try(pin('A'))));
        let k = computers(&[('A', "Studio", true, vec![working])], &[]);
        let section = listed(None, k.entries());
        let live = &section.rows[0];
        assert!(live.confirmed && live.running() && live.unread(false) && !live.unread(true) && live.owner().is_some());
        // Withdrawn from a cut that does not account for every Bot: kept after the catalogue's
        // rows, as last read, its owner's pin with it.
        let k = computers(&[('A', "Studio", true, vec![bot("kept", "Tenuto", 4., true), bot("row", "Riga", 3., false)])], &[('A', "kept")]);
        let section = listed(None, k.entries());
        assert_eq!(texts(&section.tiles), [there('A', "kept")]);
        assert!(!section.tiles[0].confirmed && section.tiles[0].status(None) == "Ultima lettura");
        assert!(section.rows[0].confirmed);
    }

    #[test]
    fn only_a_face_of_this_mac_that_is_seen_asks_the_faces_engine_once() {
        let here = local(&[bot("same", "Qui", 3., false)]);
        let k = computers(&[('A', "Studio", true, vec![bot("same", "Studio", 2., false)])], &[]);
        let section = listed(Some((here.as_slice(), &[][..])), k.entries());
        let placed = Placed::default();
        let draw = |seen: bool| {
            let _ = faces::take_drawn();
            for bot in &section.rows {
                drop(listed_face(bot, &Names::of(&bot.key, Shape::Row), &here, m::BOT_FACE, seen, seen, Mode::Dark, &placed));
            }
            faces::take_drawn().into_iter().map(|d| (d.key, d.conversation)).collect::<Vec<_>>()
        };
        // Hidden (in flight, or a copy not seen): none asked for, though its place is still recorded.
        assert!(draw(false).is_empty());
        // Seen: this Mac's, once; the paired Bot with the same id never.
        assert_eq!(draw(true), [("row:same".to_string(), "same".to_string())]);
    }

    #[test]
    fn the_first_bot_is_invited_only_when_there_is_no_bot_here_or_on_any_computer() {
        use crate::computers_view::{ComputersView, Filter};
        let none = local(&[]);
        let mini = Plus::There(Computer::Paired(pin('A')), "Mac-mini".into());
        let k = computers(&[('A', "Mac-mini", true, vec![bot("a1", "Segretario2", 1., false)])], &[]);
        // «Per computer», this Mac's part empty and the mini's with one Bot: neither part invites
        // (this Mac's shows nothing; its header's «+» makes one).
        assert!(!invites(&Plus::Here, &none, k.entries()) && !invites(&mini, &none, k.entries()));
        // The one list filtered to this Mac: its section is empty, and still no invitation.
        let here_only = ComputersView { filter: Filter::Here, ..Default::default() };
        assert!(shown(&none, &[], k.entries(), &here_only).is_empty());
        assert!(!invites(&Plus::Anywhere, &none, k.entries()));
        // A Bot of this Mac alone, beside an empty Computer: none either.
        let empty = computers(&[('A', "Mac-mini", true, vec![])], &[]);
        assert!(!invites(&Plus::Anywhere, &local(&[bot("l1", "Uno", 1., false)]), empty.entries()));
        // No Bot anywhere: the one list and this Mac's part invite, a paired Computer's part never.
        assert!(invites(&Plus::Anywhere, &none, empty.entries()) && invites(&Plus::Here, &none, empty.entries()));
        assert!(!invites(&mini, &none, empty.entries()));
    }

    #[test]
    fn the_plus_offers_this_mac_then_each_computer_one_not_reachable_listed_disabled() {
        assert!(new_bot_entries(Machine::Laptop, &[]).is_none(), "no paired Computer that makes Bots: the «+» opens this Mac's form");
        let homes = [(Computer::Paired(pin('A')), "Studio".to_string(), Machine::Desktop, true), (Computer::Paired(pin('B')), "Mini".to_string(), Machine::Server, false)];
        let entries = new_bot_entries(Machine::Laptop, &homes).unwrap();
        let said: Vec<(String, Option<String>, bool, bool)> = entries.iter().map(|e| match e {
            super::super::menu::Entry::Item(i) => (i.label.to_string(), i.glyph.as_ref().map(|g| g.to_string()), i.disabled, i.action.is_some()),
            super::super::menu::Entry::Separator => panic!("no separator"),
        }).collect();
        assert_eq!(said, [
            ("Su questo Mac".to_string(), Some("laptop".to_string()), false, true),
            ("Su Studio".to_string(), Some("desktop".to_string()), false, true),
            ("Su Mini · non raggiungibile ora".to_string(), Some("server".to_string()), true, false),
        ]);
    }

    #[test]
    fn a_group_at_rest_says_ev_from_a_disc_of_28_and_on_the_way_crosses_over() {
        // At rest, «EV» from 28 on, «E» under, as ever.
        for across in [12., 20., 24., 27.9] {
            assert_eq!(initials(across, true), 0., "{across}");
        }
        for across in [28., 28.1, 30., 33.3, 36., 40., 60.] {
            assert_eq!(initials(across, true), 1., "{across}");
        }
        // Every disc a face rests on is wholly one or the other on the way too: the hand-over
        // to the face at rest changes nothing.
        for (count, size) in [(1, 36.), (1, 60.), (2, 36.), (2, 60.), (3, 36.), (3, 60.), (4, 36.), (4, 60.)] {
            let across = cluster(count, size)[0].2;
            assert_eq!(initials(across, false), initials(across, true), "{count} {size}");
        }
        // On the way the two cross by small steps, never all at once: a tile's group shrinking to
        // the rail at 120 frames a second changes the mix by under a sixth a frame.
        assert!((initials(28., false) - 0.5).abs() < 1e-6 && initials(26., false) > 0. && initials(26., false) < 0.5);
        let mut last = initials(cluster(3, 60.)[0].2, false);
        for k in 1..=36 {
            let size = 60. - 24. * crate::chrome_motion::smooth(k as f32 / 36.);
            let mix = initials(cluster(3, size)[0].2, false);
            assert!((mix - last).abs() < 1. / 6., "{size}: {last} → {mix}");
            last = mix;
        }
        assert_eq!(last, 0.);
    }

    #[test]
    fn the_larger_ends_picture_comes_over_the_smaller_as_the_size_comes_to_it() {
        assert_eq!(crossing(36., [36., 60.]), [1., 0.]);
        assert_eq!(crossing(60., [36., 60.]), [0., 1.]);
        assert_eq!(crossing(48., [36., 60.]), [1., 0.5], "the smaller whole under it until three quarters");
        assert_eq!(crossing(42., [42., 42.]), [0., 1.], "one face: one picture");
        // Continuous all the way: no step a frame bigger than the size's own.
        let mut last = crossing(36., [36., 60.]);
        for k in 1..=240 {
            let now = crossing(36. + 24. * k as f32 / 240., [36., 60.]);
            assert!((now[0] - last[0]).abs() <= 4. / 240. + 1e-5 && (now[1] - last[1]).abs() <= 1. / 240. + 1e-5, "{k}: {last:?} → {now:?}");
            last = now;
        }
    }

    /// A face in flight leaves on the very picture of the face it leaves and lands on that of the
    /// face it lands on, laid the same way: the hand-over to the face at rest changes no pixel. On
    /// the way it shows both ends' rests, each scaled to its size now, never registering a live face.
    #[test]
    fn a_flying_face_leaves_and_lands_on_the_rest_pictures() {
        use gpui::{Render, TestAppContext, Window};
        struct Host {
            bot: Conversation,
            size: f32,
            flying: bool,
        }
        impl Render for Host {
            fn render(&mut self, _: &mut Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
                let face = if self.flying { flying(&self.bot, &[], self.size, [m::BOT_FACE, m::TILE_FACE], Mode::Dark, None) } else { face(&self.bot, &[], self.size, Mode::Dark, None) };
                div().child(face)
            }
        }
        let chat = |shape: &str| {
            let mut row = bot("b", "Segretario", 1., false);
            row["bot"]["shape"] = json!(shape);
            row["bot"]["color"] = json!("blue");
            serde_json::from_value::<Conversation>(row).unwrap()
        };
        let mut app = TestAppContext::single();
        app.update(crate::app::init_test);
        let handle = app.add_window(|_, _| Host { bot: chat("blob"), size: m::BOT_FACE, flying: false });
        let mut paint = |shape: &str, size: f32, flying: bool| {
            faces::PAINTED.with(|p| p.borrow_mut().clear());
            let _ = faces::take_drawn();
            handle
                .update(&mut app, |host, window, _| {
                    *host = Host { bot: chat(shape), size, flying };
                    window.refresh();
                })
                .unwrap();
            app.simulate_display_frame(handle.into());
            app.run_until_parked();
            assert!(faces::take_drawn().is_empty(), "{shape}: no live face asked for");
            faces::PAINTED.with(|p| p.borrow_mut().drain(..).map(|(image, b, at)| (image, at.origin - b.origin, at.size)).collect::<Vec<_>>())
        };
        for shape in ["squint", "claude-code", "wedge", "blob"] {
            let (small, large) = (paint(shape, m::BOT_FACE, false), paint(shape, m::TILE_FACE, false));
            assert!(small.len() == 1 && large.len() == 1 && small[0].0 != large[0].0, "{shape}: a rest of its own at each size");
            assert_eq!(paint(shape, m::BOT_FACE, true), small, "{shape}: it leaves the row and lands in the rail on the 36's rest");
            assert_eq!(paint(shape, m::TILE_FACE, true), large, "{shape}: it leaves the tile and lands there on the 60's rest");
            let between = paint(shape, 48., true);
            assert_eq!(between.iter().map(|p| p.0).collect::<Vec<_>>(), [small[0].0, large[0].0], "{shape}: both rests on the way, the larger over");
            // Each scaled to the size now: the 36's grown, the 60's shrunk, both a canvas as wide.
            let (grown, shrunk) = (f32::from(between[0].2.width), f32::from(between[1].2.width));
            assert!((grown - shrunk).abs() <= 1., "{shape}: {grown} {shrunk}");
            assert!(grown > f32::from(small[0].2.width) && shrunk < f32::from(large[0].2.width), "{shape}");
        }
        app.quit();
    }

    /// A Bot taken off in the middle of a clip: its first frame in flight paints the frame last
    /// seen where it was, as that place painted it (one picture, laid the same way), and the
    /// rests take over as it goes; the frame taken is no longer a live one to forget.
    #[test]
    fn a_face_taking_off_mid_clip_leaves_on_the_frame_last_seen() {
        use gpui::{Render, TestAppContext, Window};
        enum Show {
            Live,
            Flying(f32),
        }
        struct Host {
            bot: Conversation,
            frame: faces::Held,
            show: Show,
        }
        impl Render for Host {
            fn render(&mut self, _: &mut Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
                let face = match self.show {
                    Show::Live => face(&self.bot, &[], m::BOT_FACE, Mode::Dark, Some(("row:b".into(), true))),
                    Show::Flying(left) => flying(&self.bot, &[], m::BOT_FACE, [m::BOT_FACE, m::TILE_FACE], Mode::Dark, Some((&self.frame, left))),
                };
                div().child(face)
            }
        }
        let mut row = bot("b", "Segretario", 1., false);
        row["bot"]["shape"] = json!("squint");
        let chat: Conversation = serde_json::from_value(row).unwrap();
        // A frame no rest looks like: a square of red on the engine's canvas.
        let canvas = 55.2;
        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 10 10"><rect x="2" y="2" width="6" height="6" fill="red"/></svg>"#;
        let held = faces::Held { key: format!("{}b", faces::FLIGHT), canvas, size: m::BOT_FACE };
        let mut app = TestAppContext::single();
        app.update(crate::app::init_test);
        let handle = app.add_window(|_, _| Host { bot: chat.clone(), frame: held.clone(), show: Show::Live });
        let mut paint = |show: Show| {
            faces::PAINTED.with(|p| p.borrow_mut().clear());
            handle
                .update(&mut app, |host, window, _| {
                    host.show = show;
                    window.refresh();
                })
                .unwrap();
            app.simulate_display_frame(handle.into());
            app.run_until_parked();
            let _ = faces::take_drawn();
            faces::PAINTED.with(|p| p.borrow_mut().drain(..).map(|(image, b, at)| (image, at.origin - b.origin, at.size)).collect::<Vec<_>>())
        };
        assert!(!faces::set_live("row:b", Some((svg.to_string(), canvas))));
        let live = paint(Show::Live);
        assert_eq!(live.len(), 1, "the row paints the live frame");
        // Held for the flight: under its flight's key, which the window does not forget.
        assert_eq!(faces::hold_live("row:b", &held.key), Some(canvas));
        faces::forget_live(&|key| key.starts_with(faces::FLIGHT));
        assert_eq!(paint(Show::Flying(1.)), live, "its first frame in flight is the frame last seen, the same picture laid as it was");
        let half = paint(Show::Flying(0.5));
        assert_eq!(half.len(), 2, "going: the 36's rest under it, whole");
        assert_eq!(half[1], live[0], "and the frame over it, where it was");
        assert!(paint(Show::Flying(0.)).iter().all(|p| p.0 != live[0].0), "gone: the rests alone");
        // Dropped by the flight: let go as a live frame is.
        assert!(faces::set_live(&held.key, None));
        app.quit();
    }

    /// A paired Computer's Bot at rest beside this Mac's in the one section: at each size with a
    /// rest (a row's, a tile's, the rail's square, a card's) the same picture as this Mac's Bot of
    /// the same shape, colour and theme, laid the same way in its box, never the still (fitted
    /// into its box, an Orbital's eyes drawn for 96). The window draws both, side by side.
    #[test]
    fn a_paired_bots_face_at_rest_is_this_macs_rest() {
        use crate::sidebar::style::rail as r;
        use gpui::{Render, TestAppContext, Window};
        struct Host {
            here: Conversation,
            there: Conversation,
            size: f32,
            mode: Mode,
        }
        impl Render for Host {
            fn render(&mut self, _: &mut Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
                div().flex().gap(px(10.)).child(face(&self.here, &[], self.size, self.mode, None)).child(div().child(paired_face(&self.there, self.size, self.mode)))
            }
        }
        let chat = |id: &str, shape: &str, color: &str| {
            let mut row = bot(id, "Segretario", 1., false);
            row["bot"]["shape"] = json!(shape);
            row["bot"]["color"] = json!(color);
            serde_json::from_value::<Conversation>(row).unwrap()
        };
        let mut app = TestAppContext::single();
        app.update(crate::app::init_test);
        let handle = app.add_window(|_, _| Host { here: chat("here", "blob", "blue"), there: chat("there", "blob", "blue"), size: m::BOT_FACE, mode: Mode::Dark });
        for shape in ["squint", "claude-code", "wedge", "blob"] {
            for color in ["blue", "original"] {
                for mode in [Mode::Dark, Mode::Light] {
                    for size in [m::BOT_FACE, m::TILE_FACE, r::FACE_SIZE, 18.] {
                        faces::PAINTED.with(|p| p.borrow_mut().clear());
                        handle
                            .update(&mut app, |host, window, _| {
                                *host = Host { here: chat("here", shape, color), there: chat("there", shape, color), size, mode };
                                window.refresh();
                            })
                            .unwrap();
                        app.simulate_display_frame(handle.into());
                        app.run_until_parked();
                        let painted = faces::PAINTED.with(|p| p.borrow_mut().drain(..).collect::<Vec<_>>());
                        let case = format!("{shape} {color} {mode:?} at {size}");
                        assert_eq!(painted.len(), 2, "{case}: both at rest on a rest picture");
                        let ((here, box_here, at_here), (there, box_there, at_there)) = (painted[0], painted[1]);
                        assert_eq!(here, there, "{case}: one picture");
                        assert_eq!((at_here.origin - box_here.origin, at_here.size), (at_there.origin - box_there.origin, at_there.size), "{case}: laid alike");
                    }
                }
            }
        }
        app.quit();
    }

    /// A paired Bot's name beside its Computer's glyph inside a `flex_1()` column must never
    /// collapse to `"…"` (or `0 px` on glass): short names render whole right before the glyph,
    /// long names truncate cleanly before it without pushing the glyph past the row's right edge,
    /// and multi-run `StyledText` keeps all runs intact across Taffy's layout passes.
    #[test]
    fn remote_bot_name_beside_computer_glyph_renders_full_when_short_and_truncates_when_long() {
        use gpui::{Bounds, Pixels, Render, StyledText, TestAppContext, TextLayout, TextRun, Window, font};
        use std::cell::RefCell;
        use std::rc::Rc;

        #[derive(Clone, Copy)]
        enum ModeKind {
            Nested,
            Direct,
            FlexInitial,
        }

        struct Probe {
            text: String,
            row_w: f32,
            mode: ModeKind,
            multi_run: bool,
            layout: Rc<RefCell<Option<TextLayout>>>,
            child_bounds: Rc<RefCell<Vec<Bounds<Pixels>>>>,
        }
        impl Render for Probe {
            fn render(&mut self, _: &mut Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
                let ui = crate::kit::fonts::UiFont::default();
                let kind = Type::ROW.line(20.);
                let mut st = StyledText::new(self.text.clone());
                if self.multi_run && self.text.len() > 2 {
                    let mid = self.text.char_indices().nth(2).map_or(1, |(i, _)| i);
                    let f = font(ui.family(kind.tracking));
                    let run = |len| TextRun { len, font: f.clone(), color: gpui::white(), background_color: None, underline: None, strikethrough: None };
                    st = st.with_runs(vec![run(mid), run(self.text.len() - mid)]);
                }
                *self.layout.borrow_mut() = Some(st.layout().clone());
                let name_el = div().truncate().typeset(kind, ui).child(st);
                let name_child = match self.mode {
                    ModeKind::Nested => div().min_w_0().child(name_el),
                    ModeKind::Direct => name_el.min_w_0(),
                    ModeKind::FlexInitial => name_el.flex_initial().min_w_0(),
                };
                let glyph = div().flex_none().w(px(14.)).h(px(14.));
                let bounds_slot = self.child_bounds.clone();
                let name_line = div()
                    .flex()
                    .items_center()
                    .min_w_0()
                    .gap(px(m::BOT_COMPUTER_GAP))
                    .on_children_prepainted(move |b, _, _| {
                        *bounds_slot.borrow_mut() = b;
                    })
                    .child(name_child)
                    .child(glyph);
                let words_of = div().flex_1().min_w_0().flex().flex_col().gap(px(1.)).child(name_line);
                div()
                    .w(px(self.row_w))
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .pl(px(6.))
                    .pr(px(8.))
                    .child(div().flex_none().size(px(m::BOT_FACE)))
                    .child(words_of)
            }
        }

        let mut app = TestAppContext::single();
        app.update(crate::app::init_test);

        for (text, mode, multi_run) in [
            ("Il Bro", ModeKind::Nested, false),
            ("Il Bro", ModeKind::Direct, false),
            ("Il Bro", ModeKind::FlexInitial, false),
            ("Il Bro", ModeKind::Nested, true),
            ("Segretario", ModeKind::Nested, false),
            ("Mac-mini", ModeKind::FlexInitial, false),
            ("Bot", ModeKind::Nested, false),
        ] {
            let layout = Rc::new(RefCell::new(None));
            let child_bounds = Rc::new(RefCell::new(Vec::new()));
            let handle = app.add_window(|_, _| Probe {
                text: text.to_string(),
                row_w: 240.,
                mode,
                multi_run,
                layout: layout.clone(),
                child_bounds: child_bounds.clone(),
            });
            app.simulate_display_frame(handle.into());
            app.run_until_parked();
            let tl = layout.borrow().clone().unwrap();
            let bounds = child_bounds.borrow().clone();
            assert_eq!(tl.text(), text, "short label {text:?} must render whole, not collapsed to ellipsis");
            assert_eq!(bounds.len(), 2);
            let name_right = f32::from(bounds[0].origin.x + bounds[0].size.width);
            let glyph_left = f32::from(bounds[1].origin.x);
            let glyph_right = f32::from(bounds[1].origin.x + bounds[1].size.width);
            assert!((glyph_left - (name_right + m::BOT_COMPUTER_GAP)).abs() < 1., "glyph sits right after {text:?}: {bounds:?}");
            assert!(glyph_right <= 232.5, "glyph stays inside row bounds for {text:?}: {bounds:?}");
        }

        // Long name must truncate cleanly with "…" right before the glyph, filling the row without overflow.
        let long = "Un Bot Remoto Con Nome Veramente Lunghissimo";
        let layout = Rc::new(RefCell::new(None));
        let child_bounds = Rc::new(RefCell::new(Vec::new()));
        let handle = app.add_window(|_, _| Probe {
            text: long.to_string(),
            row_w: 240.,
            mode: ModeKind::Nested,
            multi_run: false,
            layout: layout.clone(),
            child_bounds: child_bounds.clone(),
        });
        app.simulate_display_frame(handle.into());
        app.run_until_parked();
        let tl = layout.borrow().clone().unwrap();
        let painted = tl.text();
        let bounds = child_bounds.borrow().clone();
        assert!(painted.ends_with('…') && painted.len() > "…".len() && painted.len() < long.len(), "expected clean truncation, got {painted:?}");
        let glyph_right = f32::from(bounds[1].origin.x + bounds[1].size.width);
        assert!((glyph_right - 232.).abs() < 1., "glyph sits flush at the row's right inner edge: {bounds:?}");

        // Glass mode: `name_with_mark` must size short names to their natural width beside the glyph
        // (never collapsing `canvas().w_full()` to 0 px) and clamp long names before the glyph.
        struct GlassProbe {
            text: String,
            row_w: f32,
            placed_at: Placed,
        }
        impl Render for GlassProbe {
            fn render(&mut self, window: &mut Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
                let t = crate::kit::Theme::flat_dark();
                let measure = crate::sidebar::end::Measure { system: window.text_system().clone(), font: t.font };
                let glyph = div().relative().flex_none().w(px(14.)).h(px(14.)).child(placed(&self.placed_at, "glyph")).into_any_element();
                let line = name_with_mark(self.text.clone(), Type::ROW.line(20.), "bot:test", true, Some(glyph), Some(&measure), &t, &self.placed_at);
                let words_of = div().flex_1().min_w_0().flex().flex_col().child(line);
                div()
                    .w(px(self.row_w))
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .pl(px(6.))
                    .pr(px(8.))
                    .child(div().flex_none().size(px(m::BOT_FACE)))
                    .child(words_of)
            }
        }

        let short_placed = Placed::default();
        let handle = app.add_window(|_, _| GlassProbe { text: "Il Bro".into(), row_w: 240., placed_at: short_placed.clone() });
        app.simulate_display_frame(handle.into());
        app.run_until_parked();
        let short_glyph = *short_placed.borrow().get("glyph").expect("glass short glyph placed");
        let short_glyph_left = f32::from(short_glyph.origin.x);
        assert!(short_glyph_left > 52. + 30. && short_glyph_left < 200., "glass short name must have natural width beside glyph, got glyph x={short_glyph_left}");

        let long_placed = Placed::default();
        let handle = app.add_window(|_, _| GlassProbe { text: long.into(), row_w: 240., placed_at: long_placed.clone() });
        app.simulate_display_frame(handle.into());
        app.run_until_parked();
        let long_glyph = *long_placed.borrow().get("glyph").expect("glass long glyph placed");
        let long_glyph_right = f32::from(long_glyph.origin.x + long_glyph.size.width);
        assert!((long_glyph_right - 232.).abs() < 1., "glass long name must clamp before glyph without overflowing row, got right={long_glyph_right}");

        app.quit();
    }
}
