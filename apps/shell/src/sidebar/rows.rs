//! A group and its rows, as SidebarGroups.tsx and `threadRow` in Sidebar.tsx draw them, over the
//! list of every Computer (merged.rs): what each row and group offers is merged.rs's to decide
//! (`row_offers`, `group_offers`), this draws exactly that.
use super::cards::Card;
use super::merged::{self, Item, Mark, RowOffers, Source};
use super::style::{Marks, metrics as m};
use super::{Ink, Placed, element_id, event, lead, placed, probe};
use crate::front::ChatKey;
use crate::kit::elements::{ButtonKind, IconButton, paint_shape, paint_surface};
use crate::kit::theme::Surface;
use crate::kit::icon;
use crate::kit::fade::{Fade, Hover, Scroll, faded_moving};
use crate::kit::text::{Type, Typeset};
use crate::shell::Shell;
use crate::tips::{Tip, tipped};
use cadrega_core_client::{Conversation, SidebarState};
use cadrega_sidebar::{PullRequestVisual, Row, RowStatus, Still, Tone, family_of, row};
use gpui::{
    AnyElement, ClickEvent, Context, Hsla, InteractiveElement, IntoElement, ParentElement, StatefulInteractiveElement, Styled, canvas, div, linear_color_stop, linear_gradient,
    prelude::FluentBuilder, px,
};

/// What every row and group of one frame is drawn with: the Computers (`sources`, their marks by
/// source, none in «Per computer»), the chat in front, the clock, this Mac's arrangement.
pub struct Ctx<'s, 'a> {
    pub relations:&'s crate::launcher::Relations,
    pub sources: &'s [Source<'a>],
    pub marks: &'s [Option<Mark>],
    pub front: Option<&'s ChatKey>,
    pub now: f64,
    pub local: &'s SidebarState,
    /// The chats «Per dopo» keeps while the person is on them (`Sidebar::later_held`): the third
    /// view's rows whose entries left the document.
    pub kept: &'s [cadrega_sidebar::LaterKept],
}

/// A row as the list has it: the crate's row, and whose chat it is.
pub struct Whose<'m> {
    pub key: ChatKey,
    pub offers: RowOffers,
    owner: Option<super::menu::OwnerRow>,
    pub mark: Option<&'m Mark>,
    /// Its Computer can be read: else it is drawn muted, and is no button.
    pub open: bool,
    /// Archiving it takes the chat in front away (the new chat's page comes, as Codex does).
    pub leaves_front: bool,
    /// Saved «Per dopo» (this Mac's chats only): whether its reminder has come.
    pub later: Option<bool>,
}

/// What a row's «⋯» and its right click open (the chat's menu, `Shell::open_row_menu`): this
/// Mac's chat by its key, with what archiving it takes (a folded family's every chat) and whether
/// that takes the chat in front away; a paired Computer's row with its owner's entries.
#[derive(Clone)]
pub(crate) struct RowMenu {
    pub key: ChatKey,
    pub archive: Vec<cadrega_sidebar::SidebarOp>,
    pub leaves_front: bool,
    pub owner: Option<super::menu::OwnerRow>,
}

impl Whose<'_> {
    /// The row's menu, when it has one: this Mac's chats always, a paired Computer's row while its
    /// owner can be written to. None: no «⋯», no right click.
    pub(crate) fn menu(&self) -> Option<RowMenu> {
        (self.offers.local.is_some() || self.owner.is_some()).then(|| RowMenu { key: self.key.clone(), archive: self.offers.archive.clone(), leaves_front: self.leaves_front, owner: self.owner.clone() })
    }
}

/// The key a row's menu opens by and is anchored at (its «⋯», `row_menu_button`).
pub(crate) fn row_menu_key(id: &str) -> String {
    format!("row-menu:{id}")
}

impl Ctx<'_, '_> {
    /// Whose `item` is: its key, what it offers, its Computer's mark. `with`, the forks a folded
    /// family's original archives with it.
    pub fn whose(&self, item: Item, r: &Row, with: &[&Conversation]) -> Option<Whose<'_>> {
        let source = &self.sources[item.on];
        let key = source.key(item.chat)?;
        let family = r.family.map(|f| (family_of(item.chat), f.open));
        let offers = merged::row_offers(&key, source.open, r.pinned, with, family);
        let front = |id: &str| self.front.is_some_and(|k| k.computer() == &source.computer && k.id() == id);
        let leaves_front = r.active || with.iter().any(|f| front(&f.id));
        let later = super::later::offered().then(|| cadrega_sidebar::later_of(&source.state, &item.chat.id)).flatten().map(|l| cadrega_sidebar::later_due(l, self.now));
        Some(Whose { key, offers, owner: source.entry.and_then(|e| super::menu::OwnerRow::from(e, item.chat)), mark: self.marks.get(item.on).and_then(Option::as_ref), open: source.open, leaves_front, later })
    }

    /// The crate's row of `item`, with its own Computer's arrangement.
    pub fn row<'x>(&'x self, item: Item<'x>, variant: cadrega_sidebar::Variant) -> Row<'x> {
        made_row();
        row(item.chat, variant, &self.sources[item.on].rows(self.now))
    }
}

#[cfg(test)]
thread_local! {
    /// The rows made on this thread (the tests: none is made for a line out of sight).
    static ROWS_MADE: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// A row of a chat is made (its state, age, pull request, Orchestra badge): counted in the tests.
fn made_row() {
    #[cfg(test)]
    ROWS_MADE.set(ROWS_MADE.get() + 1);
}

/// Rows one under the other, 1 px apart.
pub fn list<'a>(rows: impl Iterator<Item = (Row<'a>, Whose<'a>)>, ink: &Ink, placed: &Placed, cx: &mut Context<Shell>) -> gpui::Div {
    let mut out = Vec::new();
    for (r, who) in rows {
        out.push(ink.edge(project_row(r, &who, Level::Solo, None, ink, placed, cx)));
    }
    div().flex().flex_col().gap(px(1.)).children(out)
}

/// A gradient from clear to `to`, left to right, solid from `at`.
fn fade_to(to: Hsla, at: f32) -> gpui::Background {
    linear_gradient(90., linear_color_stop(to.opacity(0.), 0.), linear_color_stop(to, at))
}

/// What an Activity row's second line says after the provider's mark: the project's name, or in
/// «Per dopo» the person's note (`note`: it may take the line's room, sidebar.css
/// `.sb-act-project.is-note`), the time as its group says it, and whether the chat wears «Per
/// dopo»'s bookmark (whether its reminder has come).
pub struct Second {
    pub name: String,
    pub note: bool,
    pub time: cadrega_sidebar::ActivityTime,
    pub later: Option<bool>,
}

/// A row of Activity (r9-sidebar's activity.ts), the one row of a status, date or provider group:
/// 56 tall, two lines. The first: its state above in the state column (17 from the list), only
/// when it has one; its title from 37; at its end, on the list's thread (11), the Computer it lives
/// on, or with the pointer pin and archive. The second: in the state column always its provider's
/// mark, neutral, beside the project's name (37), then its time as its group says it; at its end
/// «Per dopo»'s bookmark, its pull request, then Orchestra, always last (`second`). The chat in
/// front is the list's only card: the original's card of Projects, 4 wider than the list on both
/// sides. A row on its way to another
/// group (`moving`, the moment its move began) is lifted into a card for its trip (flip.rs).
#[allow(clippy::too_many_arguments)]
pub fn activity_row(r: Row, who: &Whose, second: Second, moving: Option<std::time::Instant>, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> AnyElement {
    use super::end::{EndInk, Measure, Shown, glyphs};
    use super::motion::{self, times};
    use super::style::metrics::{activity as am, deck as dm, end as em};
    let (t, k) = (&ink.t, &ink.k);
    let tones = t.deck;
    let c = r.chat;
    let id = who.key.text();
    let key = format!("chat:{id}");
    let offers = &who.offers;
    let menu = who.menu();
    let hovered = who.open && ink.pointer.as_deref() == Some(key.as_str());
    // The «⋯» under the pointer, and while its menu is open.
    let menu_open = ink.menu.as_deref() == Some(row_menu_key(&id).as_str());
    let shows_menu = menu.is_some() && (hovered || menu_open);
    let active = r.active;
    // The card comes in 120 ms when its chat is opened; the old one loses its ground at once.
    let card_key = format!("card:{key}");
    let card = if active {
        motion::value(&card_key, 1., 1., times::CARD).0
    } else {
        // Known at rest, so that opened it comes in; the card it was loses its ground at once.
        if motion::drawn(&card_key).is_none_or(|(v, _)| v > 0.) {
            motion::jump(&card_key, 0.);
        }
        0.
    };
    // On its trip to another group: lifted into a card (the fork's tone).
    let lifted = moving.map_or(0., |at| super::flip::lift(std::time::Instant::now().saturating_duration_since(at)));
    let ground = if active { if hovered { tones.top_hover } else { tones.top } } else if hovered { ink.hovered } else { ink.card };
    // What the title's end fades into: what is drawn under it now, the card coming in or the
    // lifted card's tone over the list's ground (else a square shows at the title's end).
    let title_ground = if active && card < 1. {
        ink.card.blend(ground.opacity(ground.a * card))
    } else if lifted > 0. && !active {
        ground.blend(tones.fork.opacity(tones.fork.a * lifted))
    } else {
        ground
    };
    let title_ink = if active { tones.ink_top } else if hovered { t.side.fg } else { t.side.label };
    let title_ink = if who.open { title_ink } else { title_ink.opacity(super::computer_mark::LOOK.away_row) };
    let glass = t.glass.sidebar.is_some();
    let scroll = || Some(Scroll { key: key.clone(), narrower: 0., lead: false });
    let title = div().relative().flex_1().min_w_0().ml(px(8.)).overflow_hidden().whitespace_nowrap().line_height(px(22.)).text_color(title_ink).children(probe(placed_at, &format!("{key}#title")));
    let title = if glass {
        title.child(faded_moving(c.title.clone().into(), Some(title_ink), Type::ROW, t.font, Fade { gone: 0., over: 24. }, None, scroll(), true, ground))
    } else {
        title.child(faded_moving(c.title.clone().into(), Some(title_ink), Type::ROW, t.font, Fade { gone: 0., over: 24. }, None, scroll(), false, title_ground)).child(div().absolute().top_0().bottom_0().right_0().w(px(24.)).bg(fade_to(title_ground, 1.)))
    };
    let Second { name, note, time, later } = second;
    let goal = goal_time(c, ink.now, cx);
    let has = cadrega_sidebar::EndSigns { goal: goal.is_some(), later: later.is_some(), pull_request: r.pull_request.is_some(), computer: who.mark.is_some(), orchestra: r.orchestra.is_some(), tail: false };
    let (first, second_end) = cadrega_sidebar::activity_ends(has, shows_menu);
    let end_ink = EndInk { text: tones.ink_time, glyph: k.pr_grey, tail: tones.ink_time, tail_hover: tones.ink_time };
    // The first line's end: the Computer, or with the pointer the actions.
    let mut first_end = div().flex().flex_none().items_center().gap(px(em::GAP)).typeset(Type::META, t.font);
    for sign in &first {
        first_end = match sign {
            cadrega_sidebar::EndSign::Actions => match menu.clone() {
                Some(menu) => first_end.child(div().relative().flex_none().w(px(em::ACTIONS)).h(px(28.)).child(div().absolute().top_0().left(px(-em::ACTION_AIR)).child(row_menu_button(&id, menu, ink, placed_at, cx)))),
                None => first_end,
            },
            cadrega_sidebar::EndSign::Computer => match who.mark {
                Some(mark) => first_end.child(super::end::computer_sign(mark, &id, ink, placed_at, cx)),
                None => first_end,
            },
            _ => first_end,
        };
    }
    // The second line gives way as Projects' end does (`end::activity_shown`): the pull request's
    // number, then Orchestra's, then the whole pull request; Orchestra's square never.
    let line = ink.list_w - m::TITLE_X - dm::MARGIN;
    let project = name.as_str();
    // The project's name: as wide as it is or as the line leaves it, at most 45 % of the line;
    // cut, it ends in an ellipsis (activity.css `.act-pname`, `end::ellipsized`).
    let (shown, project_drawn) = ink.measure.as_ref().map_or((Shown::after_in(&cadrega_sidebar::ACTIVITY_GIVE_WAY, 0), project.to_string()), |measure: &Measure| {
        let signs = |shown: Shown| -> f32 {
            let bookmark = later.filter(|_| shown.later).map_or(0., |_| em::GAP + super::end::later_width());
            let pr = r.pull_request.filter(|_| shown.pr).map_or(0., |pr| em::GAP + super::end::pr_width(pr, shown.pr_number, measure));
            let orch = r.orchestra.map_or(0., |o| em::GAP + em::ORCH + if shown.orchestra_number { em::GAP_IN + measure.width(&o.number().to_string(), Type::META, true) } else { 0. });
            bookmark + pr + orch + goal.as_deref().filter(|_| shown.goal).map_or(0., |g| em::GAP + super::end::goal_width(g, shown, measure))
        };
        let time_w = [measure.width(&time.text, Type::META, true), measure.width(&time.short, Type::META, true)];
        let name = measure.width(project, Type::META, false);
        let shown = super::end::activity_shown(line, name, time_w, signs);
        let used = super::end::activity_used(if shown.time_words { time_w[0] } else { time_w[1] }, signs(shown));
        // A note takes the line's room; the signs gave way while it would be cut below the name's share.
        (shown, super::end::ellipsized(project, (line - used).clamp(0., if note { line } else { line * am::NAME_MAX }), Type::META, measure))
    });
    // The time in tabular figures: a number that changes moves nothing beside it.
    let mut when = div().relative().flex_none().text_color(if time.amber { k.amber } else { tones.ink_time }).child(if shown.time_words { time.text.clone() } else { time.short.clone() }).children(probe(placed_at, &format!("{key}#time")));
    when.text_style().get_or_insert_with(Default::default).font_features = Some(super::end::tabular());
    let two = div().absolute().left(px(m::TITLE_X)).right(px(dm::MARGIN)).top(px(am::TWO)).h(px(am::TWO_H)).flex().items_center().gap(px(em::GAP)).overflow_hidden().whitespace_nowrap().typeset(Type::META, t.font)
        .child(div().relative().flex_initial().min_w_0().overflow_hidden().whitespace_nowrap().text_color(tones.ink_project).child(project_drawn).children(probe(placed_at, &format!("{key}#project"))))
        .child(when)
        .child(div().flex_1())
        .children(second_end.iter().filter_map(|sign| match sign {
            cadrega_sidebar::EndSign::Later => later.filter(|_| shown.later).map(|due| super::end::later_sign(due, end_ink.text, k).relative().children(probe(placed_at, &format!("{key}#later"))).into_any_element()),
            cadrega_sidebar::EndSign::PullRequest => r.pull_request.filter(|_| shown.pr).map(|pr| super::end::pr_sign(pr, shown.pr_number, &end_ink, k).relative().children(probe(placed_at, &format!("{key}#pr"))).into_any_element()),
            cadrega_sidebar::EndSign::Goal => goal.as_deref().filter(|_| shown.goal).map(|g| super::end::goal_sign(g, shown, tones.ink_time).debug_selector({ let id = id.clone(); move || format!("goal-row-{id}") }).relative().children(probe(placed_at, &format!("{key}#goal"))).into_any_element()),
            cadrega_sidebar::EndSign::Orchestra => r.orchestra.map(|o| {
                let open = offers.local.as_ref().is_some_and(|local| ink.menu.as_deref() == Some(format!("{}{local}", super::orchestra::KEY).as_str()));
                super::orchestra::indicator(&id, offers.local.clone(), o, open, shown.orchestra_number, tones.ink_time, ink, placed_at, cx)
            }),
            _ => None,
        }));
    // The phrase changes at `time.next`: the window wakes then, only while this row is seen; a
    // phrase that changes no more (a «Per dopo» row taken while in front) wakes nothing.
    let (next, now) = (time.next, ink.now);
    let shell = cx.entity_id();
    let clock = canvas(|_, _, _| (), move |bounds, _, window, cx| if next.is_finite() && dots_seen(bounds, window.content_mask().bounds) { wake_at(next, now, shell, cx) }).absolute().size_full();
    // The state column: above, the state when there is one (born or leaving where it lives);
    // below, always, the provider's mark.
    let status = lead_status(&key, r.status.clone());
    let provider = {
        let g = glyphs::PROVIDER_INK;
        let kk = am::PROVIDER / g[3];
        div().absolute().left(px(dm::PAD)).top(px(am::TWO)).w(px(m::LEAD)).h(px(am::TWO_H)).flex().items_center().justify_center().child(
            div().relative().size(px(am::PROVIDER)).child(div().absolute().left(px(-g[0] * kk)).top(px(-g[1] * kk)).child(super::marks::mark(&format!("{:?}", r.provider).to_lowercase(), tones.ink_time, 24. * kk))).children(probe(placed_at, &format!("{key}#provider"))),
        )
    };
    let first_line = div()
        .relative()
        .flex()
        .items_center()
        .w_full()
        .h(px(22.))
        .mt(px(am::TOP))
        .pl(px(dm::PAD))
        .pr(px(dm::MARGIN))
        .typeset(Type::ROW, t.font)
        .child(div().mr(px(3.)).child(lead(div().flex().items_center().justify_center()
            // The mark leaving, under the one born in its place.
            .when_some(status.leaving, |d, (s, alpha)| d.child(div().absolute().inset_0().flex().items_center().justify_center().opacity(alpha).child(status_glyph(&s, k))))
            .when_some(status.now, |d, (s, alpha, scale)| d.child(div().opacity(alpha).child(status_glyph_at(&s, k, scale))))).relative().children(probe(placed_at, &format!("{key}#lead")))))
        .child(title)
        .when(!first.is_empty(), |d| d.child(first_end.ml(px(em::GAP))));
    // Its ground: the card (overhanging the list by 4 on both sides, coming in as it is opened),
    // a row lit under the pointer, or lifted on its way.
    let (corners, hover, light, fork) = (t.corners, t.side.hover, if hovered { tones.top_light_hover } else { tones.top_light }, tones.fork);
    let chosen = (card > 0.).then(|| Surface { fill: crate::kit::css::Paint::Solid(Hsla::transparent_black()), rim: None, border: None, edge: None, shadows: t.selected_row.shadows.iter().filter(|s| s.inset).cloned().collect(), radius: dm::RADIUS });
    let surface = canvas(|_, _, _| (), move |b, _, window, _| {
        if lifted > 0. {
            paint_shape(b, corners, dm::RADIUS, fork.opacity(fork.a * lifted), window);
        }
        if card > 0. {
            let card_b = gpui::Bounds::new(gpui::point(b.origin.x - px(dm::OVERHANG), b.origin.y), gpui::size(b.size.width + px(2. * dm::OVERHANG), b.size.height));
            paint_shape(card_b, corners, dm::RADIUS, ground.opacity(ground.a * card), window);
            let line = gpui::Bounds::new(gpui::point(card_b.origin.x + px(dm::LIGHT_IN), card_b.origin.y), gpui::size(card_b.size.width - px(2. * dm::LIGHT_IN), px(dm::LINE)));
            window.paint_quad(gpui::fill(line, light.opacity(light.a * card)));
            if let Some(chosen) = &chosen {
                paint_surface(card_b, chosen, corners, window);
            }
        } else if hovered {
            paint_shape(b, corners, dm::RADIUS, hover, window);
        }
    })
    .absolute()
    .inset_0();
    let hover_key = key.clone();
    let card_offer = offers.local.clone();
    let drag = who.open.then(|| (who.key.clone(), c.title.clone()));
    // Where the row is drawn, for the checks and the screen reader: the card's box when it is one.
    let place = div().absolute().top_0().bottom_0().left(px(if active { -dm::OVERHANG } else { 0. })).right(px(if active { -dm::OVERHANG } else { 0. })).child(placed(placed_at, &key));
    // Under Reduce Motion a row that changed group fades in where it goes (150).
    let quiet = super::flip::quiet(&key, moving.is_some());
    let row = div()
        .id(element_id("chat-row", &id))
        .relative()
        .w_full()
        .h(px(am::ROW))
        .when(quiet < 1., |d| d.opacity(quiet))
        .child(surface)
        .child(clock)
        // A right click: the chat's menu, as its «⋯» opens it.
        .when_some(who.menu(), |d, menu| {
            let (open, row) = (row_menu_key(&id), key.clone());
            d.on_mouse_down(gpui::MouseButton::Right, cx.listener(move |shell: &mut Shell, _, window, cx| {
                cx.stop_propagation();
                shell.open_row_menu(&open, &row, &menu, window, cx);
            }))
        })
        .when_some(drag, |d, (drag_id, drag_title)| {
            d.on_mouse_down(gpui::MouseButton::Left, cx.listener(move |shell: &mut Shell, e: &gpui::MouseDownEvent, _, _| shell.press_chat(&drag_id, &drag_title, e.position)))
        })
        .when(who.open, |d| {
            d.on_hover(cx.listener(move |shell: &mut Shell, hovered: &bool, window, cx| {
                super::marquee::hover(&hover_key, *hovered);
                super::deck::point_at(shell, &hover_key, *hovered);
                cx.notify();
                if let Some(local) = card_offer.clone() {
                    shell.hover_card(Card::Chat(local), *hovered, window, cx)
                }
            }))
        })
        .child(first_line)
        .child(provider)
        .child(two)
        .when_some(offers.select.clone(), |d, select| d.on_click(event(cx, select)))
        .child(place);
    // A card on its trip is drawn over the rows it passes.
    if lifted > 0. { gpui::deferred(row).with_priority(1).into_any_element() } else { row.into_any_element() }
}

/// A group a move emptied, drawn while it goes (flip.rs `groups`): its header as Activity draws
/// it, at `share` of its height and opacity, and the gap beside it closing with it (above it when
/// it is the last, else below), so that taking it away at zero moves nothing.
pub(super) fn going_group(going: &super::flip::Going, share: f32, last: bool, ink: &Ink) -> gpui::Div {
    let t = &ink.t;
    let header = div()
        .flex()
        .items_center()
        .w_full()
        .min_w_0()
        .h(px(m::ROW))
        .pl(px(m::TITLE_X))
        .pr(px(super::style::metrics::deck::MARGIN))
        .text_color(t.side.muted)
        .typeset(Type::SECTION, t.font)
        .child(div().flex_1().min_w_0().truncate().child(going.label.clone()));
    let close = -m::GROUPS_GAP * (1. - share);
    div()
        .flex_none()
        .h(px(m::ROW * share))
        .overflow_hidden()
        .opacity(share)
        .map(|d| if last { d.mt(px(close)) } else { d.mb(px(close)) })
        .child(ink.edge(header))
}

/// Richiede input counts in amber, in the one list and in each Computer's part of «Per
/// computer» alike: by the view group's id (its key there is `{pin}/group/…`); so does «Per
/// dopo»'s «Ora».
pub(super) fn amber_count(group: &merged::Group) -> bool {
    group.id == "status:attention" || group.id == cadrega_sidebar::LaterGroupId::Due.id()
}

/// An Activity row in its group: its time as the group says it (`activity_time`, with what its
/// Computer says of its open approvals), and its place moving when it changed group (flip.rs).
#[allow(clippy::too_many_arguments)]
fn activity_line(r: Row, who: &Whose, item: Item, group: &str, x: &Ctx, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> AnyElement {
    // A row of «Per dopo»'s groups says its note and its reminder (later.rs); any other, its
    // project and its group's time, with the bookmark when the chat is saved.
    let second = super::later::second(group, item, r.project, x).unwrap_or_else(|| {
        let source = &x.sources[item.on];
        let status = cadrega_sidebar::sidebar_status(item.chat, &source.attention, source.held);
        let time = cadrega_sidebar::activity_time(item.chat, status, source.asked.get(item.chat.id.as_str()), x.now);
        Second { name: r.project.to_string(), note: false, time, later: who.later }
    });
    let key = format!("chat:{}", who.key.text());
    let moving = super::flip::moved(&key, group);
    let moved = moving.is_some() && moving == super::flip::event();
    super::flip::flip(key, moved, activity_row(r, who, second, moving, ink, placed_at, cx)).into_any_element()
}

thread_local! {
    /// The window's next wake for a phrase of Activity, and the timer that brings it.
    static CLOCK: std::cell::RefCell<Option<(std::time::Instant, gpui::Task<()>)>> = const { std::cell::RefCell::new(None) };
    /// Each Activity row's state as last drawn, and one leaving with when it began to.
    static MARKS: std::cell::RefCell<std::collections::HashMap<String, (Option<RowStatus>, Option<(RowStatus, std::time::Instant)>)>> = std::cell::RefCell::new(std::collections::HashMap::new());
}

fn goal_time(chat: &Conversation, now: f64, cx: &mut Context<Shell>) -> Option<String> {
    let goal = chat.goal.as_ref().filter(|g| crate::goal::visible(g))?;
    let (time, next) = crate::goal::clock(goal, now);
    if let Some(next) = next {
        wake_at(next, now, cx.entity_id(), cx);
    }
    Some(time)
}

/// The window wakes at `next` (the sidebar's clock, read as `now` when the row was built) to say
/// a phrase again: once, at the earliest phrase that changes among the rows painted where they
/// are seen; none while none is painted (Projects, a window out of sight draws nothing). Never a
/// frame loop: a timer, the window drawn again when it fires.
pub(super) fn wake_at(next: f64, now: f64, shell: gpui::EntityId, cx: &mut gpui::App) {
    // A phrase's next change comes from the chat's dates, a paired Computer's too: bounded.
    let Some(wait) = crate::refresh::wait_ms(next - now) else { return };
    let due = std::time::Instant::now() + wait;
    CLOCK.with(|slot| {
        let mut slot = slot.borrow_mut();
        if slot.as_ref().is_some_and(|(at, _)| *at > std::time::Instant::now() && *at <= due) {
            return;
        }
        // The shell drawn again, not the whole window: the other views keep what they cached
        // (measured in the fixture, where there are none, both cost the same: 2.2 ms a frame).
        let task = cx.spawn(async move |cx| {
            cx.background_executor().timer(wait).await;
            let _ = cx.update(|cx| cx.notify(shell));
        });
        // The timer it replaces, if any, is dropped with its task: one wake at a time.
        *slot = Some((due, task));
    });
}

/// Leaving Activity, its phrases' wake goes with it (none comes later, an hour later either).
pub(super) fn clock_off() {
    CLOCK.with(|slot| slot.borrow_mut().take());
}

/// The scale a state mark is born at (activity.ts `born`: scale 0.6 → 1).
const BORN_FROM: f32 = 0.6;

/// A row's state mark as drawn now: the one it has (its opacity, its scale) and one leaving
/// (its opacity). A mark that comes is born where it lives (opacity 0 → 1 and scale 0.6 → 1 in
/// 180 ms, after 60), one that goes leaves (opacity 1 → 0 in 150); one that changes kind does
/// both at once. Under Reduce Motion both are fades of 150 (activity.ts, «quiet»). The same kind
/// of mark staying (a run resting or resuming, another run of the chat, the same ending) is
/// neither born nor leaves: it is drawn as it is now.
struct Lead {
    now: Option<(RowStatus, f32, f32)>,
    leaving: Option<(RowStatus, f32)>,
}

/// What a mark is drawn as: the run's dots, an ending's still dots, or a dot of a tone.
fn mark_kind(s: &RowStatus) -> (u8, Option<cadrega_sidebar::Still>, Option<cadrega_sidebar::Tone>) {
    if s.run_id.is_some() {
        (0, None, None)
    } else if let Some(still) = s.still {
        (1, Some(still), Some(s.tone))
    } else {
        (2, None, Some(s.tone))
    }
}

/// The rows no longer listed forget their marks (flip.rs `scan`).
pub(super) fn forget_marks(listed: &std::collections::HashSet<&str>) {
    MARKS.with(|m| m.borrow_mut().retain(|k, _| listed.contains(k.as_str())));
}

fn lead_status(key: &str, status: Option<RowStatus>) -> Lead {
    use super::motion::{self, times};
    use std::time::Duration;
    let now = std::time::Instant::now();
    let reduced = crate::motion::reduced_cached();
    let (born_key, leave_key) = (format!("mark:{key}"), format!("leave:{key}"));
    // Let go by the held chats once the opening rested: its mark changes once it is lifted, with
    // the gap (activity.ts `paintColumn(x, T.lift + T.gap)`).
    let after = if !reduced && super::flip::is_released(key) { times::LIFT + times::GAP } else { Duration::ZERO };
    MARKS.with(|m| {
        let mut m = m.borrow_mut();
        let entry = m.entry(key.to_string()).or_insert_with(|| (status.clone(), None));
        let changed = entry.0.as_ref().map(mark_kind) != status.as_ref().map(mark_kind);
        if changed {
            if let Some(old) = entry.0.take() {
                entry.1 = Some((old, now));
                if reduced {
                    motion::start_quiet(&leave_key, 1., 0., Duration::ZERO, times::QUIET);
                } else {
                    motion::start(&leave_key, 1., 0., after, times::LEAVE);
                }
            }
            if status.is_some() {
                if reduced {
                    motion::start_quiet(&born_key, 0., 1., Duration::ZERO, times::QUIET);
                } else {
                    motion::start(&born_key, 0., 1., after + times::BORN_DELAY, times::BORN);
                }
            }
        }
        entry.0 = status.clone();
        let born = motion::drawn(&born_key).map_or(1., |(v, _)| v);
        let current = status.map(|s| (s, born, if reduced { 1. } else { BORN_FROM + (1. - BORN_FROM) * born }));
        // Long enough for a leave that waited for the lift (its opacity says the rest).
        let gone = if reduced { times::QUIET } else { times::LIFT + times::GAP + times::LEAVE };
        let leaving = match &entry.1 {
            Some((old, at)) if now.saturating_duration_since(*at) < gone => Some((old.clone(), motion::drawn(&leave_key).map_or(0., |(v, _)| v))),
            _ => None,
        };
        if leaving.is_none() {
            entry.1 = None;
        }
        Lead { now: current, leaving }
    })
}

/// A row's place in Projects (r9-sidebar's levels): a lone chat on the list's geometry, a
/// family's original on its card over the list, a fork on a card of the deck under it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    Solo,
    Original,
    Fork,
}

/// A row of Projects, Pinned or Recents (r9-sidebar's `row` with fine-riga's end): its state
/// column (the mark's axis at 17 from the list), its title from 37, its end on the list's right
/// thread (11). `tail`: a fork's age or an original's family control. What it offers with the
/// pointer is merged.rs's (`who.offers`): pin and archive take the place of its pull request and
/// Computer, its Orchestra and tail stay. An original paints its card (its tone and its 1 px of
/// light on top, stopping before the corners' curve); a fork's card is the deck's to paint
/// (deck.rs), the tucked part with it.
pub fn project_row(r: Row, who: &Whose, level: Level, tail: Option<super::end::Tail>, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> AnyElement {
    use super::end::{End, EndInk};
    use super::style::metrics::deck as dm;
    let (t, k) = (&ink.t, &ink.k);
    let tones = t.deck;
    let c = r.chat;
    let id = who.key.text();
    let key = format!("chat:{id}");
    let offers = &who.offers;
    let menu = who.menu();
    let hovered = who.open && ink.pointer.as_deref() == Some(key.as_str());
    let menu_open = ink.menu.as_deref() == Some(row_menu_key(&id).as_str());
    let active = r.active;
    // The ground under the title, which its end fades into, and the title's ink, by level.
    let folded = r.family.is_some_and(|family| !family.open);
    let (ground, title_ink) = match level {
        Level::Solo => (if active { ink.selected } else if hovered { ink.hovered } else { ink.card }, if active || hovered { t.side.fg } else { t.side.label }),
        Level::Original => (if active { tones.top_sel } else if hovered { tones.top_hover } else if folded { tones.fork_hover } else { tones.top }, tones.ink_top),
        Level::Fork => (
            if active { tones.fork_sel } else if hovered { tones.fork_hover } else { tones.fork },
            if active { tones.ink_fork_sel } else if hovered { tones.ink_fork_hover } else { tones.ink_fork },
        ),
    };
    let title_ink = if who.open { title_ink } else { title_ink.opacity(super::computer_mark::LOOK.away_row) };
    let end_ink = match level {
        Level::Fork => EndInk { text: if active { t.side.muted } else { tones.ink_fork_end }, glyph: tones.ink_fork_end, tail: if active { t.side.muted } else { tones.ink_fork_age }, tail_hover: if active { t.side.muted } else { tones.ink_fork_age } },
        _ => EndInk { text: t.side.muted, glyph: k.pr_grey, tail: tones.ink_count, tail_hover: t.side.muted },
    };
    // On glass there is no one colour to fade into: the title fades itself (kit/fade.rs).
    let glass = t.glass.sidebar.is_some();
    // A long title scrolls to its tail under the pointer (MarqueeText), in the box its end leaves.
    let scroll = || Some(Scroll { key: key.clone(), narrower: 0., lead: false });
    let title = div().relative().flex_1().min_w_0().ml(px(8.)).overflow_hidden().whitespace_nowrap().line_height(px(22.)).text_color(title_ink).children(probe(placed_at, &format!("{key}#title")));
    let title = if glass {
        title.child(faded_moving(c.title.clone().into(), Some(title_ink), Type::ROW, t.font, Fade { gone: 0., over: 24. }, None, scroll(), true, ground))
    } else {
        title.child(faded_moving(c.title.clone().into(), Some(title_ink), Type::ROW, t.font, Fade { gone: 0., over: 24. }, None, scroll(), false, ground)).child(div().absolute().top_0().bottom_0().right_0().w(px(24.)).bg(fade_to(ground, 1.)))
    };
    // The «⋯» under the pointer, and while its menu is open (the end lays out as hovered then).
    let shows_menu = menu.is_some() && (hovered || menu_open);
    let actions = menu.filter(|_| shows_menu).map(|menu| row_menu_button(&id, menu, ink, placed_at, cx));
    let orchestra = r.orchestra.map(|o| (o, offers.local.clone()));
    let end = End { goal: goal_time(c, ink.now, cx), key: &id, later: who.later, pull_request: r.pull_request, computer: who.mark, orchestra, tail, actions, hovered: hovered || shows_menu, ink: end_ink };
    // What the row has for its title and its end: the list's width (the original's card is as
    // much wider as its insides are further in), less its paddings and its state column.
    let (pad, margin) = (dm::PAD, dm::MARGIN);
    // The suffix (a chat's project in Pinned, up to 110) takes its part before the end gives way.
    let suffix_w = r.suffix.as_ref().zip(ink.measure.as_ref()).map_or(0., |(s, measure)| super::style::metrics::end::GAP + measure.width(&s.to_string(), Type::META, false).min(110.));
    let room = ink.list_w - pad - margin - (m::LEAD + 3. + 8.) - suffix_w;
    let shown = match &ink.measure {
        Some(measure) => end.give_way(measure, measure.width(&c.title, Type::ROW, false), room),
        None => super::end::Shown::after(0),
    };
    let end = end.draw(shown, ink, placed_at, cx);
    let suffix = r.suffix.map(|suffix| div().relative().flex_none().max_w(px(110.)).ml(px(super::style::metrics::end::GAP)).truncate().typeset(Type::META, t.font).text_color(k.suffix).child(suffix.to_string()).children(probe(placed_at, &format!("{key}#suffix"))));
    let status = r.status.clone();
    let inset = if level == Level::Original { dm::OVERHANG } else { 0. };
    let content = div()
        .relative()
        .flex()
        .items_center()
        .w_full()
        .h(px(m::ROW))
        .pl(px(pad + inset))
        .pr(px(margin + inset))
        .typeset(Type::ROW, t.font)
        .when(r.leading, |d| d.child(div().mr(px(3.)).child(lead(div().flex().items_center().justify_center().when_some(status, |d, s| d.child(status_glyph(&s, k)))).relative().children(probe(placed_at, &format!("{key}#lead"))))))
        .child(title)
        .children(suffix)
        .children(end);
    // Its ground: a lone row lit or chosen; an original's card. A fork's is the deck's.
    let surface: Option<AnyElement> = match level {
        Level::Solo if active || hovered => {
            let chosen = Surface { radius: dm::RADIUS, ..t.selected_row.clone() };
            let (corners, hover) = (t.corners, t.side.hover);
            Some(canvas(|_, _, _| (), move |b, _, window, _| if active { paint_surface(b, &chosen, corners, window) } else { paint_shape(b, corners, dm::RADIUS, hover, window) }).absolute().inset_0().into_any_element())
        }
        Level::Original => {
            let light = if hovered { tones.top_light_hover } else if folded && !active { tones.lip[0] } else { tones.top_light };
            // The style's own light on a chosen row (Fumé's, where a style gives one), kept as
            // it is over the card, inside its shape.
            let chosen = active.then(|| Surface { fill: crate::kit::css::Paint::Solid(Hsla::transparent_black()), rim: None, border: None, edge: None, shadows: t.selected_row.shadows.iter().filter(|s| s.inset).cloned().collect(), radius: dm::RADIUS });
            let corners = t.corners;
            Some(
                canvas(|_, _, _| (), move |b, _, window, _| {
                    paint_shape(b, corners, dm::RADIUS, ground, window);
                    let line = gpui::Bounds::new(gpui::point(b.origin.x + px(dm::LIGHT_IN), b.origin.y), gpui::size(b.size.width - px(2. * dm::LIGHT_IN), px(dm::LINE)));
                    window.paint_quad(gpui::fill(line, light));
                    if let Some(chosen) = &chosen {
                        paint_surface(b, chosen, corners, window);
                    }
                })
                .absolute()
                .inset_0()
                .into_any_element(),
            )
        }
        _ => None,
    };
    let hover_key = key.clone();
    let card = offers.local.clone();
    let drag = who.open.then(|| (who.key.clone(), c.title.clone()));
    div()
        .id(element_id("chat-row", &id))
        .relative()
        .w_full()
        .h(px(m::ROW))
        .text_color(title_ink)
        .when_some(surface, |d, s| d.child(s))
        // A right click: the chat's menu, as its «⋯» opens it.
        .when_some(who.menu(), |d, menu| {
            let (open, row) = (row_menu_key(&id), key.clone());
            d.on_mouse_down(gpui::MouseButton::Right, cx.listener(move |shell: &mut Shell, _, window, cx| {
                cx.stop_propagation();
                shell.open_row_menu(&open, &row, &menu, window, cx);
            }))
        })
        // Dragged, a chat of this Mac's carries itself, which a composer attaches (dnd.rs).
        .when_some(drag, |d, (drag_id, drag_title)| {
            d.on_mouse_down(gpui::MouseButton::Left, cx.listener(move |shell: &mut Shell, e: &gpui::MouseDownEvent, _, _| shell.press_chat(&drag_id, &drag_title, e.position)))
        })
        .when(who.open, |d| {
            d.on_hover(cx.listener(move |shell: &mut Shell, hovered: &bool, window, cx| {
                super::marquee::hover(&hover_key, *hovered);
                super::deck::point_at(shell, &hover_key, *hovered);
                cx.notify();
                // A card reads this Mac's core: a chat of this Mac's only.
                if let Some(local) = card.clone() {
                    shell.hover_card(Card::Chat(local), *hovered, window, cx)
                }
            }))
        })
        .child(content)
        .when_some(offers.select.clone(), |d, select| d.on_click(event(cx, select)))
        .child(placed(placed_at, &key))
        .into_any_element()
}

/// Pin and archive, the row's two buttons under the pointer (28 each, 2 apart).
/// A row's «⋯» (the projects' own: the same glyph, size, kind and tip), opening the chat's menu
/// beside it; lit while that menu is open.
fn row_menu_button(id: &str, menu: RowMenu, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> AnyElement {
    let t = &ink.t;
    let key = row_menu_key(id);
    let open = ink.menu.as_deref() == Some(key.as_str());
    let (anchor, row) = (key.clone(), format!("chat:{id}"));
    tipped(
        div().id(element_id("row-more", id)).relative().child(placed(placed_at, &key)).child(IconButton::new("more", "inline/cc/dots", ButtonKind::Sidebar, t).open(open).glyph(17.).on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, window, cx| {
            cx.stop_propagation();
            shell.open_row_menu(&anchor, &row, &menu, window, cx);
        }))),
        format!("more:{key}"),
        Tip::new(cadrega_i18n::t("shell.sidebar.more")).board(),
        placed_at,
        cx,
    )
    .into_any_element()
}

/// A family's key in the window, by its first chat: the chat's own key's text (a bare id for this
/// Mac's, as it always was).
pub fn family_key(key: &ChatKey, c: &Conversation) -> String {
    ChatKey::new(key.computer().clone(), family_of(c)).map_or_else(|| family_of(c).to_string(), |k| k.text())
}

/// The glyph's shape, its colour and its checks' dot.
pub fn pr_look(visual: PullRequestVisual, k: &Marks) -> (&'static str, Hsla, Option<Hsla>) {
    match visual {
        PullRequestVisual::Open => ("inline/pr/open", k.pr_grey, None),
        PullRequestVisual::Draft => ("inline/pr/draft", k.pr_grey, None),
        PullRequestVisual::Merged => ("inline/pr/merged", k.pr_purple, None),
        PullRequestVisual::Closed => ("inline/pr/closed", k.pr_red, None),
        PullRequestVisual::Ready | PullRequestVisual::Successful => ("inline/pr/dot", k.pr_grey, Some(k.pr_green)),
        PullRequestVisual::InProgress => ("inline/pr/dot", k.pr_grey, Some(k.pr_yellow)),
        PullRequestVisual::Failing => ("inline/pr/dot", k.pr_grey, Some(k.pr_red)),
    }
}

/// A pull request's glyph in its square, the checks' dot over it (the hover card's).
pub fn pr_glyph(shape: &'static str, color: Hsla, dot: Option<Hsla>, size: f32) -> gpui::Div {
    div()
        .relative()
        .flex_none()
        .size(px(size))
        .child(icon(shape).size(px(size)).color(color))
        .when_some(dot, |d, dot| d.child(div().absolute().top_0().left_0().child(icon("inline/pr/check").size(px(size)).color(dot))))
}

/// What a row leads with: a run's dots, a square standing still, or a dot.
pub fn status_glyph(status: &RowStatus, k: &Marks) -> AnyElement {
    status_glyph_at(status, k, 1.)
}

/// The same at `scale` of its size, about its centre (a state being born grows from 0.6): its
/// box shrinks with it, and the column centring it keeps its axis.
pub fn status_glyph_at(status: &RowStatus, k: &Marks, scale: f32) -> AnyElement {
    if let Some(run) = &status.run_id {
        return run_dots_at(run, status.resting, k, scale);
    }
    if let Some(still) = status.still {
        let color = match (still, status.tone) {
            (_, Tone::Red) => k.still_red,
            (Still::Stopped, _) => k.still_stopped,
            _ => k.still,
        };
        return dots(|i| still.dots().contains(&(i as u8)).then_some((color, 1.)), scale).into_any_element();
    }
    let color = match status.tone {
        Tone::Amber => k.amber,
        Tone::Red => k.red,
        _ => k.dot,
    };
    div().size(px(7. * scale)).rounded_full().bg(color).into_any_element()
}

/// Nine dots in a square, 2.5 px each on a 5 px step: the indicator's frame.
fn dots(lit: impl Fn(usize) -> Option<(Hsla, f32)>, scale: f32) -> impl IntoElement {
    // 2.5 px dots on a 5 px step, at `scale`.
    let (dot, step) = (2.5 * scale, 5. * scale);
    div().relative().size(px(2. * step + dot)).children((0..9).filter_map(move |i| {
        let (color, opacity) = lit(i)?;
        Some(div().absolute().left(px((i % 3) as f32 * step)).top(px((i / 3) as f32 * step)).size(px(dot)).rounded_full().bg(color).opacity(opacity))
    }))
}

thread_local! {
    /// Whether a frame painted a run's dots where they show, which then move on
    /// (`take_dots_drawn`).
    static DOTS_DRAWN: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    /// A frame for the dots is asked already (`DOTS_EVERY`, sidebar/mod.rs).
    static DOTS_WAITING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Whether a frame painted any run's dots where they show since last asked: only dots in
/// sight ask for frames.
pub fn take_dots_drawn() -> bool {
    DOTS_DRAWN.with(|d| d.replace(false))
}

/// Whether a frame for the dots is asked already, and its being asked or come.
pub fn dots_waiting() -> bool {
    DOTS_WAITING.with(|w| w.get())
}
pub fn set_dots_waiting(waiting: bool) {
    DOTS_WAITING.with(|w| w.set(waiting));
}

/// Whether dots painted at `bounds` show inside the clip `mask` that holds them (the window's
/// content mask as they are painted: every `overflow_hidden` round them, in the window's points).
pub fn dots_seen(bounds: gpui::Bounds<gpui::Pixels>, mask: gpui::Bounds<gpui::Pixels>) -> bool {
    let seen = bounds.intersect(&mask);
    seen.size.width > px(0.) && seen.size.height > px(0.)
}

/// Dots being painted at `bounds` inside the clip `mask`: if any of them shows, they move on
/// (`DOTS_DRAWN`). True when a frame must be asked for now: the first dots seen with none asked
/// for them yet, so their beat starts without waiting for something else to be drawn. Seen again
/// before anyone took them, they ask for nothing: no frame calls the next.
pub fn dots_painted(bounds: gpui::Bounds<gpui::Pixels>, mask: gpui::Bounds<gpui::Pixels>) -> bool {
    if !dots_seen(bounds, mask) {
        return false;
    }
    let before = DOTS_DRAWN.with(|d| d.replace(true));
    !before && !dots_waiting()
}

pub(super) fn run_dots_painted(resting: bool, bounds: gpui::Bounds<gpui::Pixels>, mask: gpui::Bounds<gpui::Pixels>) -> bool {
    !resting && dots_painted(bounds, mask)
}

/// A running turn: the nine dots lit by the run's own pattern (runPatterns.ts), different from
/// every other chat running at the time, from the top of its cycle (`run_patterns`). They ask
/// for frames where they are painted, not where they are built: inside the clip holding them
/// (`dots_painted`), so dots built for a row or a tab cut off by its list or its strip ask for
/// none, whoever built them.
pub fn run_dots(run: &str, resting: bool, k: &Marks) -> AnyElement {
    run_dots_at(run, resting, k, 1.)
}

/// `run_dots` at `size` of their frame, about its centre.
pub fn run_dots_at(run: &str, resting: bool, k: &Marks, size: f32) -> AnyElement {
    let (dot, step) = (2.5 * size, 5. * size);
    let lit = super::run_patterns::dots(run, resting);
    let color = k.run;
    div()
        .relative()
        .size(px(2. * step + dot))
        .children(lit.into_iter().enumerate().filter(|(_, (o, _))| *o > 0.).map(move |(i, (opacity, scale))| {
            let side = dot * scale;
            let at = |n: usize| n as f32 * step + (dot - side) / 2.;
            div().absolute().left(px(at(i % 3))).top(px(at(i / 3))).size(px(side)).rounded_full().bg(color).opacity(opacity)
        }))
        .child(
            gpui::canvas(
                |_, _, _| (),
                move |bounds, _, window, _| {
                    if run_dots_painted(resting, bounds, window.content_mask().bounds) {
                        window.request_animation_frame();
                    }
                },
            )
            .absolute()
            .size_full(),
        )
        .into_any_element()
}

/// A group: its header (a folder, Recents, or a status, date or provider), then its rows.
/// `menu` is the key of the row menu open, if any. `seen`: in a long list, what is in sight and
/// where the group's rows begin now: a run of rows out of sight is a spacer as tall (each row
/// `shape.row_height`, a 1 px gap in), which records where each of them would be (for the screen
/// reader, cards and menus). What the header offers is merged.rs's `group_offers`: a folder of
/// this Mac's its tools, card and drag; a paired Computer's folder its mark, its drag, and folds
/// kept by this window.
#[allow(clippy::too_many_arguments)]
pub fn group(group: &merged::Group, shape: merged::Shape, x: &Ctx, menu: Option<&str>, mark: Option<super::project_drag::Mark>, seen: Option<(super::View, f32)>, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> gpui::Div {
    let (t, k) = (&ink.t, &ink.k);
    let folder = group.cwd.clone();
    let expanded = shape.expanded;
    let id = group.key.clone();
    let offers = merged::group_offers(group, x.sources, expanded);
    let toggle = offers.fold.clone();
    let header_key = format!("group:{id}");
    let menu_key = format!("project-menu:{id}");
    // Opening and closing, it moves (folds.rs).
    let fold = super::folds::fold(&id, expanded);
    let open = menu == Some(menu_key.as_str());
    let (hover, fg) = (t.side.hover, t.side.fg);
    // A paired Computer's folder: its Computer's mark at its end, as its rows carry it.
    let computer = group.on.filter(|_| folder.is_some()).and_then(|on| x.marks.get(on)).and_then(Option::as_ref).map(|m| super::computer_mark::mark(m, &id, ink, placed_at, cx));
    let relation = group.on.and_then(|on| x.relations.heading(&x.sources[on].computer, group.cwd.as_deref()?));
    let mut head = div()
        .id(element_id("group", &id))
        .flex()
        .items_center()
        .w_full()
        .min_w_0()
        .h(px(m::ROW))
        .px(px(8.))
        .rounded(px(8.))
        // A folder's header is also the handle that puts it in order (project_drag.rs); a
        // drag's end is no click.
        .on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, _, cx| {
            if !shell.project_click_after_drag() {
                shell.sidebar_event(toggle.clone(), cx);
            }
        }))
        .when_some(offers.drag.clone(), |d, folder| {
            d.on_mouse_down(gpui::MouseButton::Left, cx.listener(move |shell: &mut Shell, e: &gpui::MouseDownEvent, _, _| shell.press_project(&folder.key, f32::from(e.position.y))))
        });
    // On glass the folder's name gives way to its tools by fading itself (kit/fade.rs). A long
    // one scrolls to its tail under the pointer (MarqueeText), in a box 64 narrower then
    // (`padding-right: 72px`, not 8), its lead fading in as it goes.
    let glass = t.glass.sidebar.is_some();
    // A paired Computer's folder: its «⋯» and its new chat under the pointer as this Mac's have,
    // to the left of its Computer's mark, which stays where it is.
    let mark_w = group.on.filter(|_| folder.is_some()).and_then(|on| x.marks.get(on)).and_then(Option::as_ref).map(super::computer_mark::width);
    let remote = folder.clone().filter(|_| offers.local.is_none()).zip(group.on.and_then(|on| x.sources[on].pin().cloned()));
    let tooled = offers.local.is_some() || remote.is_some();
    // Where the tools end: on the header's padding, or left of the mark by the signs' gap.
    let tools_right = match (remote.is_some(), mark_w) {
        (true, Some(w)) => 8. + w + super::style::metrics::end::GAP - super::style::metrics::end::ACTION_AIR,
        _ => 4.,
    };
    let marquee_key = format!("project:{id}");
    let scroll = || Some(Scroll { key: marquee_key.clone(), narrower: 64., lead: true });
    let folder_label = |label: String| -> gpui::AnyElement {
        if glass && tooled {
            let hover = Hover { key: header_key.clone(), fade: Fade { gone: 72., over: 18. }, placed: placed_at.clone(), held: open };
            div().flex_1().min_w_0().overflow_hidden().child(faded_moving(label.into(), None, Type::ROW, t.font, Fade { gone: 0., over: 0.01 }, Some(hover), scroll(), true, ink.hovered)).into_any_element()
        } else {
            div().flex_1().min_w_0().overflow_hidden().whitespace_nowrap().child(faded_moving(label.into(), None, Type::ROW, t.font, Fade { gone: 0., over: 0.01 }, None, scroll(), false, ink.hovered)).into_any_element()
        }
    };
    // A folder of a Computer that cannot be read now is drawn muted, as its rows.
    let away = group.on.is_some_and(|on| !x.sources[on].open);
    let label_ink = if away { t.side.label.opacity(super::computer_mark::LOOK.away_row) } else { t.side.label };
    head = match &folder {
        Some(_) => head
            .gap(px(11.))
            .text_color(label_ink)
            .when(open, |d| d.bg(hover).text_color(fg))
            .group_hover("sb-group", move |s| s.bg(hover).text_color(fg))
            .child(lead(icon(if expanded { "sidebar/folderOpen" } else { "sidebar/folderClosed" }).size(px(18.))))
            .child(folder_label(group.label.clone()))
            .when_some(relation, |d, (source, label)| {
                let key=format!("related:{id}"); let anchor=key.clone();
                d.child(div().id(element_id("related", &header_key)).relative().min_w_0().truncate().typeset(Type::META,t.font).text_color(t.side.muted).cursor_pointer().child(label)
                    .child(placed(placed_at,&key)).on_click(cx.listener(move |shell:&mut Shell,_:&ClickEvent,window,cx| {
                        cx.stop_propagation(); shell.project_counterparts(&anchor,&source,window,cx);
                    })))
            })
            .when(group.on.and_then(|on| x.sources[on].entry).and_then(|e| e.projects.as_ref()).and_then(|p| p.find(&group.id)).is_some_and(|p| p.pinned), |d| d.child(icon("sidebar/pin").size(px(12.)))),
        // Activity's header (activity.css `.act-head`): its name on the titles' column, how many
        // on the thread only while it is closed (fading, amber for Richiede input), its chevron in
        // the state column under the pointer or while it is closed.
        None => {
            let count = super::motion::value(&format!("count:{id}"), if expanded { 0. } else { 1. }, 1., super::motion::times::COUNT).0;
            let count_ink = if amber_count(group) { k.amber } else { t.side.section };
            let shown_count = super::shown_count(&id, shape.count);
            head.pl(px(m::TITLE_X))
                .pr(px(super::style::metrics::deck::MARGIN))
                .relative()
                .text_color(t.side.muted)
                .typeset(Type::SECTION, t.font)
                .group_hover("sb-group", move |s| s.bg(hover).text_color(fg))
                .child(
                    div().absolute().left(px(super::style::metrics::deck::PAD)).top_0().bottom_0().w(px(m::LEAD)).flex().items_center().justify_center().when(expanded, |d| d.invisible().group_hover("sb-group", |s| s.visible())).child(chevron(fold.turn, t.side.muted)),
                )
                .child(div().flex_1().min_w_0().truncate().child(group.label.clone()))
                .when(count > 0., |d| {
                    let mut n = div().relative().flex_none().ml(px(super::style::metrics::end::GAP)).typeset(Type::META, t.font).text_color(count_ink).opacity(count).child(shown_count.to_string()).children(probe(placed_at, &format!("{header_key}#count")));
                    n.text_style().get_or_insert_with(Default::default).font_features = Some(super::end::tabular());
                    d.child(n)
                })
        }
    };
    head = head
        .when(folder.is_some() && x.local.view.metadata, |d| {
            d.child(div().ml_auto().pl(px(6.)).typeset(Type::META, t.font).text_color(t.side.section).when(tooled, |d| d.group_hover("sb-group", |s| s.invisible())).child(group.members().count().to_string()))
        })
        .when_some(shape.running.filter(|_| !expanded && folder.is_some()), |d, (run, resting)| d.child(div().w(px(18.)).flex().justify_center().when(tooled, |d| d.group_hover("sb-group", |s| s.invisible())).child(run_dots(run, resting, k))))
        .when_some(computer, |d, computer| d.child(div().flex_none().when(!x.local.view.metadata, |d| d.ml_auto()).ml(px(6.)).child(computer)));

    // A folder's "⋯" and New chat of this Mac's; Recents' New chat.
    let toggle_remote = offers.fold.clone();
    let tools = (offers.local.is_some() || offers.new_chat.is_some() || remote.is_some()).then(|| {
        div()
            .absolute()
            .right(px(tools_right))
            .top_0()
            .h(px(m::ROW))
            .flex()
            .items_center()
            .gap(px(8.))
            .when(!open, |d| d.invisible().group_hover("sb-group", |s| s.visible()))
            .when_some(remote.clone(), |d, (_, pin)| {
                let (key, fold, new_chat) = (menu_key.clone(), toggle_remote.clone(), offers.new_chat.clone());
                d.child(tipped(div().id(element_id("more", &header_key)).relative().child(placed(placed_at, &menu_key)).child(IconButton::new("more", "inline/cc/dots", ButtonKind::Sidebar, t).open(open).glyph(17.).on_click(
                    cx.listener(move |shell: &mut Shell, _: &ClickEvent, window, cx| {
                        cx.stop_propagation();
                        shell.open_remote_project_menu(&key, &pin, new_chat.clone(), fold.clone(), expanded, window, cx);
                    }),
                )), format!("more:{id}"), Tip::new(cadrega_i18n::t("shell.sidebar.more")).board(), placed_at, cx))
            })
            .when_some(offers.local.clone(), |d, cwd| {
                let key = menu_key.clone();
                d.child(tipped(div().id(element_id("more", &header_key)).relative().child(placed(placed_at, &menu_key)).child(IconButton::new("more", "inline/cc/dots", ButtonKind::Sidebar, t).open(open).glyph(17.).on_click(
                    cx.listener(move |shell: &mut Shell, _: &ClickEvent, window, cx| {
                        cx.stop_propagation();
                        shell.open_project_menu(&key, &cwd, window, cx);
                    }),
                )), format!("more:{id}"), Tip::new(cadrega_i18n::t("shell.sidebar.more")).board(), placed_at, cx))
            })
            .when_some(offers.new_chat.clone(), |d,new| d.child(super::launch_button(new,format!("new:{id}"),t,placed_at,cx)))
    });

    // A folder's name gives way to its tools under the pointer (`padding-right: 72px`): drawn
    // over, as a hover cannot narrow a layout.
    let lit = ink.hovered;
    let gone = (tooled && !glass).then(|| {
        // A paired Computer's folder keeps its mark in sight: the fade ends left of it.
        let right = if remote.is_some() { mark_w.map_or(0., |w| w + 8.) } else { 0. };
        div().absolute().top_0().right(px(right)).w(px(90.)).h(px(m::ROW)).when(right == 0., |d| d.rounded_r(px(8.))).when(!open, |d| d.invisible()).group_hover("sb-group", |s| s.visible()).bg(fade_to(lit, 18. / 90.))
    });
    let card = offers.local.clone().filter(|_| folder.is_some());
    let header = div()
        .id(element_id("group-box", &id))
        .relative()
        .group("sb-group")
        .child(head)
        .when_some(gone, |d, gone| d.child(gone))
        .when_some(tools, |d, tools| d.child(tools))
        .when(folder.is_some(), |d| {
            let key = format!("project:{id}");
            d.on_hover(cx.listener(move |shell: &mut Shell, hovered: &bool, window, cx| {
                super::marquee::hover(&key, *hovered);
                cx.notify();
                // A project's card reads this Mac's core: a folder of this Mac's only.
                if let Some(cwd) = card.clone() {
                    shell.hover_card(Card::Project(cwd), *hovered, window, cx)
                }
            }))
        })
        .child(placed(placed_at, &header_key));

    let variant = shape.variant;
    let (more, less, empty) = (shape.show_more, shape.show_less, group.chats.is_empty());
    let mut shown = Vec::new();
    let mut shown_rows = shape.shown.len();
    // How tall its lines are, their gaps in (a row, a deck), for its box while it folds.
    let mut lines_h = 0.;
    if expanded || fold.moving {
        let mut built = 0;
        // A run of lines out of sight: a spacer as tall, which records where each of its rows
        // would be (for the screen reader, cards and menus).
        let mut run: Vec<(String, f32)> = Vec::new();
        let mut run_h = 0.;
        let row_h = row_height(shape.variant);
        let spacer = |run: &mut Vec<(String, f32)>, run_h: &mut f32| {
            let keys: Vec<(String, f32)> = std::mem::take(run);
            let (height, map) = (std::mem::take(run_h), placed_at.clone());
            div().flex_none().h(px(height - 1.)).child(
                gpui::canvas(
                    move |b, _, _| {
                        let mut map = map.borrow_mut();
                        for (key, y) in &keys {
                            map.insert(key.clone(), gpui::Bounds::new(gpui::point(b.origin.x, b.origin.y + px(*y)), gpui::size(b.size.width, px(row_h))));
                        }
                    },
                    |_, _, _, _| {},
                )
                .size_full(),
            ).into_any_element()
        };
        let mut y = 0.;
        let mut i = 0;
        for line in lines(group, &shape, x) {
            let height = line.height(row_h);
            let out_of_sight = seen.is_some_and(|(v, top)| top + y + height < v.top - super::OVERSCAN || top + y > v.bottom + super::OVERSCAN);
            let keys = line.keys(x);
            i += keys.len();
            if out_of_sight {
                let at = run_h;
                run.extend(keys.into_iter().map(|(k, dy)| (k, at + dy)));
                run_h += height + 1.;
                y += height + 1.;
                continue;
            }
            y += height + 1.;
            if !run.is_empty() {
                shown.push(spacer(&mut run, &mut run_h));
            }
            // Only now, in sight, is its row made (its state, its age, its pull request, its
            // Orchestra badge): a long list made every row's to draw the few in sight.
            match line {
                Line::Row { item } => {
                    let row = x.row(item, shape.variant);
                    let Some(who) = x.whose(item, &row, &[]) else { continue };
                    shown.push(ink.edge(if shape.variant == cadrega_sidebar::Variant::Grouped { activity_line(row, &who, item, &group.key, x, ink, placed_at, cx) } else { project_row(row, &who, Level::Solo, None, ink, placed_at, cx) }));
                    built += 1;
                }
                Line::Family(f) => {
                    built += 1 + f.forks.len();
                    if let Some(family) = family_of_line(f, shape.variant, x, ink, placed_at, cx) {
                        shown.push(ink.edge(family));
                    }
                }
            }
        }
        if !run.is_empty() {
            shown.push(spacer(&mut run, &mut run_h));
        }
        shown_rows = i;
        lines_h = y;
        super::timing::built(std::time::Duration::ZERO, built);
    }
    // Folded, a group still shows the chat in front, alone under its header: wherever the
    // moveset brings the person, the sidebar shows where they are (docs/shell.md).
    let lone = (!expanded && !fold.moving)
        .then(|| group.members().find(|i| x.front.is_some_and(|key| merged::is_key(x.sources, *i, key))))
        .flatten()
        .and_then(|item| {
            let r = x.row(item, variant);
            let who = x.whose(item, &r, &[])?;
            let row = if variant == cadrega_sidebar::Variant::Grouped { activity_line(r, &who, item, &group.key, x, ink, placed_at, cx) } else { project_row(r, &who, Level::Solo, None, ink, placed_at, cx) };
            Some(div().pt(px(1.)).flex().flex_col().child(ink.edge(row)).into_any_element())
        });
    let body = (expanded || fold.moving).then(|| {
        let (page_id, less_id) = (id.clone(), id.clone());
        let more_button = |name: &'static str, wide: bool| {
            div().id(element_id(name, &header_key))
                .debug_selector(|| format!("{name}:{header_key}"))
                .h(px(m::ROW)).flex().items_center().px(px(8.)).rounded(px(8.)).text_color(k.more).hover(|s| s.text_color(fg)).when(wide, |d| d.flex_1().pl(px(37.)))
        };
        div()
            .pt(px(1.))
            .flex()
            .flex_col()
            .gap(px(1.))
            .children(shown)
            .when(empty, |d| d.child(ink.edge(div().pl(px(if variant == cadrega_sidebar::Variant::Nested { 37. } else { 7. })).pr(px(8.)).line_height(px(m::ROW)).text_color(t.side.section).child(cadrega_i18n::t("shell.sidebar.noChats")))))
            .when(more || less, |d| {
                let grouped = variant == cadrega_sidebar::Variant::Grouped;
                let more_key = format!("more:{header_key}");
                let line = ink.edge(
                    div()
                        .flex()
                        .items_center()
                        .gap(px(4.))
                        .w_full()
                        .when(more, |d| {
                            // In Activity the number left changes when the moved rows land.
                            let left = group.chats.len().saturating_sub(shape.shown.len());
                            let left = if grouped { super::shown_count(&more_key, left) } else { left };
                            d.child(more_button("show-more", true).child(div().flex_1().child(cadrega_i18n::t("shell.sidebar.showMore"))).when(grouped, |d| d.pr(px(super::style::metrics::deck::MARGIN)).child(div().typeset(Type::META, t.font).text_color(t.side.section).child(left.to_string()))).on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, _, cx| {
                                shell.sidebar.page(&page_id, 1);
                                cx.notify();
                            })))
                        })
                        .when(less, |d| {
                            d.child(more_button("show-less", !more).child(cadrega_i18n::t("shell.sidebar.showLess")).on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, _, cx| {
                                shell.sidebar.page(&less_id, -1);
                                cx.notify();
                            })))
                        }),
                );
                // In Activity it travels with the rows (else it is drawn where it goes at once,
                // over the rows still on their way).
                if grouped { d.child(super::flip::flip(more_key, false, line)) } else { d.child(line) }
            })
    });
    // While it moves, a box as tall as the part of its rows shown (`.sb-disclosure`), faded,
    // the rows in it faded too and 4 px up for what is left (`.sb-disclosure-content`).
    let body = body.map(|body| -> AnyElement {
        if !fold.moving {
            return body.into_any_element();
        }
        let extra = usize::from(empty) + usize::from(more || less);
        let height = 1. + lines_h + extra as f32 * (m::ROW + 1.) - if shown_rows + extra > 0 { 1. } else { 0. };
        let open = fold.open;
        // `.sb-disclosure`'s 1 px above its rows stays; the rows' share of their height moves.
        let shown_height = 1. + (height - 1.) * open;
        if let Some(since) = fold.since {
            crate::motion::dump("fold", since, shown_height);
        }
        div().h(px(shown_height)).overflow_hidden().opacity(fold.fade).child(div().relative().top(px(-4. * (1. - open))).opacity(fold.fade).child(body)).into_any_element()
    });
    // Coming back after a chat entered it again as it went (flip.rs `groups`): from where it is
    // drawn, its header and the gap above it opening again.
    let back = if variant == cadrega_sidebar::Variant::Grouped { super::flip::header(&id) } else { 1. };
    let header = if back < 1. { div().h(px(m::ROW * back)).overflow_hidden().opacity(back).child(header).into_any_element() } else { header.into_any_element() };
    let header = if variant == cadrega_sidebar::Variant::Grouped { super::flip::flip(header_key.clone(), false, header).into_any_element() } else { header };
    let whole = div()
        .relative()
        .when(back < 1., |d| d.mt(px(-m::GROUPS_GAP * (1. - back))))
        .child(ink.edge(header))
        .when_some(body.or(lone), |d, b| d.child(b))
        .when(folder.is_some(), |d| d.child(placed(placed_at, &format!("project-box:{id}"))));
    // While a folder is dragged: it follows the pointer at 0.8 over the others, and a line
    // marks where it lands.
    match mark {
        Some(super::project_drag::Mark::Moving(dy)) => div().child(gpui::deferred(whole.top(px(dy)).opacity(0.8)).with_priority(1)),
        Some(line) => whole.child(super::project_drag::line(line, ink)),
        None => whole,
    }
}

/// A row's height without its gap: Activity's two lines, or one.
fn row_height(variant: cadrega_sidebar::Variant) -> f32 {
    if variant == cadrega_sidebar::Variant::Grouped { super::style::metrics::activity::ROW } else { m::ROW }
}

/// A line of a group's rows: a chat's, or a fork family's deck. What places it (its height, its
/// rows' keys) is known of every line; its rows themselves are made only for a line in sight
/// (`group`), so a line kept out of sight costs no row.
enum Line<'a> {
    Row { item: Item<'a> },
    Family(FamilyLine<'a>),
}

/// A family as its deck shows it: its original, every fork with whether it is out of the deck
/// (cadrega_sidebar `deck`), how many edges and where they hang.
struct FamilyLine<'a> {
    item: Item<'a>,
    /// Its forks' chats, in the family's order.
    chats: Vec<&'a Conversation>,
    /// Whether its forks show under it (`family_open`).
    open: bool,
    /// The fork in the deck its original leads with (cadrega_sidebar `Deck::lends`).
    lends: Option<&'a Conversation>,
    forks: Vec<(Item<'a>, bool)>,
    edges: usize,
    under_fork: bool,
    plus: Option<usize>,
}

impl Line<'_> {
    /// Its height at rest (a list draws only what is in view while nothing moves).
    fn height(&self, row_height: f32) -> f32 {
        match self {
            Line::Row { .. } => row_height,
            Line::Family(f) => {
                let out: Vec<f32> = f.forks.iter().filter(|(_, out)| *out).map(|_| 1.).collect();
                super::deck::height(&out, f.edges as f32)
            }
        }
    }

    /// The keys of its rows in sight, and where each is from the line's top.
    fn keys(&self, x: &Ctx) -> Vec<(String, f32)> {
        let key = |item: &Item| x.sources[item.on].key(item.chat).map(|k| format!("chat:{}", k.text()));
        match self {
            Line::Row { item, .. } => key(item).into_iter().map(|k| (k, 0.)).collect(),
            Line::Family(f) => {
                let mut out: Vec<(String, f32)> = key(&f.item).into_iter().map(|k| (k, super::style::metrics::deck::ABOVE)).collect();
                let mut y = super::style::metrics::deck::ABOVE + m::ROW;
                for (item, shown) in &f.forks {
                    if *shown {
                        out.extend(key(item).map(|k| (k, y)));
                        y += m::ROW;
                    }
                }
                out
            }
        }
    }
}

/// A group's rows, line by line: each chat shown; a family's original with its deck (its forks
/// out, the rest as edges). Each row is made with its own Computer's arrangement.
fn lines<'a>(group: &merged::Group<'a>, shape: &merged::Shape<'a>, x: &'a Ctx) -> Vec<Line<'a>> {
    let mut out = Vec::new();
    for &item in &shape.shown {
        let c = item.chat;
        let Some(forks) = group.forks_of(item) else {
            out.push(Line::Row { item });
            continue;
        };
        let rows = x.sources[item.on].rows(x.now);
        let chats: Vec<&'a Conversation> = forks.iter().map(|f| f.chat).collect();
        // The deck places the line (which forks are out, its edges); its rows wait for sight.
        let (open, deck) = family_deck(c, &chats, &rows);
        out.push(Line::Family(FamilyLine {
            item,
            open,
            lends: deck.lends,
            forks: forks.iter().map(|f| (*f, open)).collect(),
            chats,
            edges: deck.edges,
            under_fork: deck.under_fork,
            plus: deck.plus,
        }));
    }
    out
}

/// A family's deck: whether its forks show under its original, which are out, how many stay in,
/// its edges, and the fork in the deck that the original leads with.
fn family_deck<'a>(c: &'a Conversation, forks: &[&'a Conversation], rows: &cadrega_sidebar::RowContext<'a, dyn cadrega_sidebar::Holds + 'a>) -> (bool, cadrega_sidebar::Deck<'a>) {
    let open = cadrega_sidebar::family_open(rows.state, c);
    (open, cadrega_sidebar::deck(c, forks, open, rows.selected, rows.attention, rows.held))
}

/// A family's original as its deck shows it: its own row, with its forks' count and the state of
/// the fork in the deck it leads with (`lends`).
fn family_head_row<'a>(c: &'a Conversation, forks: &[&Conversation], open: bool, lends: Option<&'a Conversation>, variant: cadrega_sidebar::Variant, rows: &cadrega_sidebar::RowContext<'a, dyn cadrega_sidebar::Holds + 'a>) -> Row<'a> {
    made_row();
    let mut head = row(c, variant, rows);
    head.family = Some(cadrega_sidebar::Family { forks: forks.len(), open });
    head.active |= !open && forks.iter().any(|f| f.id == rows.selected);
    if let Some(f) = lends {
        head.status = cadrega_sidebar::row_status(f, cadrega_sidebar::own_status(f, rows.attention, rows.held));
        head.leading = true;
    }
    head
}

/// A family's original as its deck shows it, and the deck: which forks are out, how many stay in,
/// its edges, and the state of a fork in the deck that the original leads with.
pub(super) fn family_head<'a>(c: &'a Conversation, forks: &[&'a Conversation], variant: cadrega_sidebar::Variant, rows: &cadrega_sidebar::RowContext<'a, dyn cadrega_sidebar::Holds + 'a>) -> (Row<'a>, cadrega_sidebar::Deck<'a>) {
    let (open, deck) = family_deck(c, forks, rows);
    (family_head_row(c, forks, open, deck.lends, variant, rows), deck)
}

/// A family's deck, drawn: its original's card and row, each fork's, the edges. Its rows are made
/// here, for a line in sight.
fn family_of_line<'a>(f: FamilyLine<'a>, variant: cadrega_sidebar::Variant, x: &'a Ctx, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> Option<AnyElement> {
    use super::end::Tail;
    let FamilyLine { item, chats, open, lends, forks, edges, under_fork, plus } = f;
    let rows = x.sources[item.on].rows(x.now);
    let head = family_head_row(item.chat, &chats, open, lends, variant, &rows);
    // The forks a folded family's original archives with it.
    let with = if open { Vec::new() } else { chats };
    let forks: Vec<(Row, Item, bool)> = forks
        .into_iter()
        .map(|(f, out)| {
            made_row();
            (row(f.chat, variant, &rows), f, out)
        })
        .collect();
    let who = x.whose(item, &head, &with)?;
    let family = family_key(&who.key, item.chat);
    let open = head.family.is_some_and(|f| f.open);
    let toggle = who.offers.family.clone();
    let tail = toggle.clone().map(|says| Tail::Family { forks: forks.len(), plus, open, key: format!("family:{family}"), says });
    // The Computer is said once, on the original; a fork says its own only on another Computer.
    let pin = |i: &Item| x.sources[i.on].pin().map(|p| p.as_str().to_string());
    let head_pin = pin(&item);
    let head_el = project_row(head, &who, Level::Original, tail, ink, placed_at, cx);
    let forks = forks
        .into_iter()
        .filter_map(|(r, fork, out)| {
            let mut who = x.whose(fork, &r, &[])?;
            if !cadrega_sidebar::fork_shows_computer(pin(&fork).as_deref(), head_pin.as_deref()) {
                who.mark = None;
            }
            let key = format!("chat:{}", who.key.text());
            let hovered = who.open && ink.pointer.as_deref() == Some(key.as_str());
            let (active, id) = (r.active, fork.chat.id.clone());
            let age = r.age.clone();
            Some(super::deck::Fork { id, hovered, active, out, row: project_row(r, &who, Level::Fork, Some(Tail::Age(age)), ink, placed_at, cx) })
        })
        .collect();
    Some(super::deck::family(super::deck::Family { key: family, head: head_el, forks, edges, under_fork, toggle }, ink, cx))
}

/// A group's chevron, turned down as far as it is open (`.sb-group-chevron`, 0 to 1).
fn chevron(turn: f32, color: Hsla) -> impl IntoElement {
    let angle = std::f32::consts::FRAC_PI_2 * turn;
    gpui::svg()
        .path("icons/sidebar/chevronRight.svg")
        .size(px(12.))
        .flex_none()
        .text_color(color)
        .with_transformation(gpui::Transformation::rotate(gpui::radians(angle)))
}

#[cfg(test)]
mod sight_tests {
    //! A long list is placed whole (every line's height and its rows' keys, for the spacers that
    //! stand for the lines out of sight) and its rows are made only for the lines in sight.
    use super::*;
    use crate::computers_view::ComputersView;
    use crate::model::Model;
    use serde_json::json;

    fn chat(id: &str, t: f64, more: serde_json::Value) -> Conversation {
        let mut v = json!({ "id": id, "title": id, "cwd": "/p/a", "provider": "codex", "state": "idle", "updatedAt": t });
        v.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn goal_rows_in_activity_and_projects_keep_the_badge_on_open_goals_only() {
        for group in ["project", "status"] {
            let mut app = gpui::TestAppContext::single();
            app.update(crate::app::init_test);
            let chats: Vec<_> = ["active", "paused", "complete", "plan"].into_iter().map(|id| {
                let mut row = json!({"id":id, "title":id, "cwd":"/p", "provider":"codex",
                    "state":"completed", "updatedAt":1000, "outcome":1, "seen":1});
                if id != "plan" {
                    row["goal"] = json!({"objective":"Ship", "status":id, "createdAt":100, "updatedAt":1000, "timeUsedSeconds":72});
                }
                row
            }).collect();
            let fixture = json!({
                "bootstrap": { "conversations": chats, "approvals": [], "providers": [], "defaultCwd": "/p" },
                "sidebar": { "view": { "groupBy": group, "byComputer": false }, "width": 400 }
            });
            let (shell, cx) = app.add_window_view(|_, cx| {
                let mut shell = Shell::new(crate::helper::Helper::none().0, cx);
                shell.load_fixture(serde_json::from_value(fixture).unwrap());
                shell
            });
            cx.simulate_resize(gpui::size(px(1300.), px(1100.)));
            cx.run_until_parked();
            for (id, selector) in [("active", "goal-row-active"), ("paused", "goal-row-paused"),
                ("complete", "goal-row-complete"), ("plan", "goal-row-plan")] {
                cx.read(|app| assert!(shell.read(app).sidebar.placed.borrow().contains_key(&format!("chat:{id}")), "{group} {id}"));
                let badge = cx.debug_bounds(selector);
                assert_eq!(badge.is_some(), matches!(id, "active" | "paused"), "{group} {id}");
                if let Some(badge) = badge { assert!(badge.size.width > px(20.)); }
            }
        }
    }

    #[test]
    fn second_project_pages_independently_of_the_first() {
        let mut app = gpui::TestAppContext::single();
        app.update(crate::app::init_test);
        let chats: Vec<_> = (1..=2).flat_map(|project| (1..=6).map(move |n| {
            let id = format!("p{project}-{n}");
            json!({ "id": id, "title": id, "cwd": format!("/p{project}"), "provider": "codex",
                "state": "completed", "updatedAt": 1000 - 10 * project - n, "outcome": 1, "seen": 1 })
        })).collect();
        let fixture = json!({
            "bootstrap": { "conversations": chats, "approvals": [], "providers": [], "defaultCwd": "/p1" },
            "sidebar": { "view": { "groupBy": "project", "byComputer": false }, "width": 400 }
        });
        let (shell, cx) = app.add_window_view(|_, cx| {
            let mut shell = Shell::new(crate::helper::Helper::none().0, cx);
            shell.load_fixture(serde_json::from_value(fixture).unwrap());
            shell
        });
        cx.simulate_resize(gpui::size(px(1300.), px(1100.)));
        cx.run_until_parked();
        let check = |cx: &mut gpui::VisualTestContext, expanded: bool| {
            cx.update(|_, app| {
                let sidebar = &shell.read(app).sidebar;
                assert_eq!(sidebar.pages.get("/p1"), None);
                assert_eq!(sidebar.pages.get("/p2").copied().unwrap_or_default(), usize::from(expanded));
                let rows = sidebar.placed.borrow();
                assert!(rows.contains_key("chat:p1-5") && rows.contains_key("chat:p2-5"));
                assert!(!rows.contains_key("chat:p1-6"));
                assert_eq!(rows.contains_key("chat:p2-6"), expanded);
            });
        };
        check(cx, false);
        assert!(cx.debug_bounds("show-less:group:/p2").is_none());
        let first = cx.debug_bounds("show-more:group:/p1").unwrap();
        let second = cx.debug_bounds("show-more:group:/p2").unwrap();
        assert!(first.bottom() < second.top());
        cx.simulate_mouse_move(second.center(), None, Default::default());
        cx.simulate_click(second.center(), Default::default());
        cx.run_until_parked();
        check(cx, true);
        assert!(cx.debug_bounds("show-less:group:/p1").is_none());
        let less = cx.debug_bounds("show-less:group:/p2").unwrap();
        cx.simulate_mouse_move(less.center(), None, Default::default());
        cx.simulate_click(less.center(), Default::default());
        cx.run_until_parked();
        check(cx, false);
    }

    #[test]
    fn a_long_list_places_every_line_and_makes_no_row_for_one_out_of_sight() {
        let mut model = Model::new("http://127.0.0.1:1", "t").unwrap();
        let mut chats: Vec<Conversation> = (0..300).map(|i| chat(&format!("c{i}"), 1000. - i as f64, json!({}))).collect();
        // A family: its forks under «c3», one of them at work inside the deck.
        chats.push(chat("f1", 500., json!({ "forkOf": "c3", "forkRoot": "c3", "runId": "go", "state": "running" })));
        chats.push(chat("f2", 499., json!({ "forkOf": "c3", "forkRoot": "c3" })));
        model.state.conversations = chats;
        let state = SidebarState::default();
        let (view, families, relations) = (ComputersView::default(), std::collections::HashMap::new(), crate::launcher::Relations::default());
        let f = super::super::Frame {
            conversations: &model.state.conversations,
            approvals: &[],
            held: &cadrega_sidebar::NothingHeld,
            held_there: &merged::NONE_HELD_THERE,
            pull_requests: &model.pull_requests,
            selected: "",
            front: None,
            entries: &[],
            now: 2_000.,
            directory: "",
            view: &view,
            families: &families,
            this_mac: "",
            this_kind: None,
            kept: &[],
        };
        let sources = f.sources(&state);
        let list = merged::list(&sources, &[0], f.now, &[]);
        let group = &list.groups[0];
        let shape = merged::shape(group, &sources, &state, None, 0, true, false);
        let x = Ctx { relations: &relations, sources: &sources, marks: &[], front: None, now: f.now, local: &state, kept: &[] };
        ROWS_MADE.set(0);
        let lines = lines(group, &shape, &x);
        assert_eq!(lines.len(), 300);
        assert_eq!(ROWS_MADE.get(), 0, "placing the lines makes no row");
        // Every line is placed: a chat's at a row's height, the family as tall as its deck.
        let row_h = row_height(shape.variant);
        let family = lines.iter().find_map(|l| match l {
            Line::Family(f) => Some(f),
            Line::Row { .. } => None,
        });
        let family = family.expect("the family's line");
        assert_eq!(family.item.chat.id, "c3");
        assert_eq!(family.forks.iter().map(|(i, out)| (i.chat.id.as_str(), *out)).collect::<Vec<_>>(), [("f1", false), ("f2", false)]);
        let heights: Vec<f32> = lines.iter().map(|l| l.height(row_h)).collect();
        assert_eq!(heights.iter().filter(|h| **h == row_h).count(), 299);
        assert_eq!(lines.iter().map(|l| l.keys(&x).len()).sum::<usize>(), 300);
        // The rows of the few in sight are the crate's rows, made then.
        let (head, deck) = family_head(family.item.chat, &family.chats, shape.variant, &x.sources[0].rows(x.now));
        ROWS_MADE.set(0);
        let made = family_head_row(family.item.chat, &family.chats, family.open, family.lends, shape.variant, &x.sources[0].rows(x.now));
        assert_eq!(made, head);
        assert_eq!((deck.out.len(), deck.plus), (0, Some(2)));
        assert_eq!(head.status.and_then(|s| s.run_id), Some("go".into()));
        let Line::Row { item } = &lines[0] else { panic!("a chat's line") };
        assert_eq!(x.row(*item, shape.variant), row(item.chat, shape.variant, &x.sources[0].rows(x.now)));
        assert_eq!(ROWS_MADE.get(), 2);
        ROWS_MADE.set(0);
    }
}

#[cfg(test)]
mod dots_tests {
    use super::*;
    use gpui::{Bounds, point, size};

    /// Closed, «Per dopo»'s «Ora» counts in amber as Richiede input does; its other groups do not.
    #[test]
    fn the_count_of_ora_is_amber() {
        let group = |id: &str| merged::Group { key: id.into(), id: id.into(), on: None, label: id.into(), cwd: None, chats: Vec::new(), forks: std::collections::HashMap::new() };
        assert!(amber_count(&group("later:due")) && amber_count(&group("status:attention")));
        assert!(!amber_count(&group("later:saved")) && !amber_count(&group("later:coming")) && !amber_count(&group("status:done")));
    }

    /// The reader's seventh finding: the same kind of mark staying is neither born nor leaves.
    #[test]
    fn a_mark_of_the_same_kind_does_not_blink() {
        use cadrega_sidebar::{Still, Tone};
        let run = |id: &str, resting| Some(RowStatus { label: "In corso", tone: Tone::Sky, run_id: Some(id.into()), resting, still: None });
        let key = "chat:blink";
        assert!(lead_status(key, run("r1", false)).now.is_some());
        // Another run, resting, resuming: the same dots, no birth, nothing leaving.
        for status in [run("r2", false), run("r2", true), run("r2", false)] {
            let lead = lead_status(key, status);
            assert!(lead.leaving.is_none());
            assert!(super::super::motion::drawn(&format!("mark:{key}")).is_none(), "born again");
            assert_eq!(lead.now.map(|(_, alpha, scale)| (alpha, scale)), Some((1., 1.)));
        }
        // An ending: another kind, born while the run's dots leave.
        let done = Some(RowStatus { label: "Completata", tone: Tone::Muted, run_id: None, resting: false, still: Some(Still::Done) });
        let lead = lead_status(key, done);
        assert!(lead.leaving.is_some());
        assert!(super::super::motion::drawn(&format!("mark:{key}")).is_some_and(|(_, moving)| moving));
    }

    fn rect(x: f32, w: f32) -> Bounds<gpui::Pixels> {
        Bounds { origin: point(px(x), px(12.)), size: size(px(w), px(12.5)) }
    }

    #[test]
    fn dots_built_ask_for_nothing_until_painted_in_sight() {
        let _ = take_dots_drawn();
        // Built for a row or a tab: no frame asked, whatever becomes of them.
        let _ = run_dots("run", false, &Marks::dark());
        assert!(!take_dots_drawn());
        let view = rect(0., 300.);
        // Painted wholly outside the clip: nothing.
        assert!(!dots_painted(rect(-26., 12.5), view));
        assert!(!dots_painted(rect(300., 12.5), view));
        assert!(!take_dots_drawn());
        // A pixel of them in sight: they move on.
        assert!(dots_painted(rect(-12., 12.5), view));
        assert!(take_dots_drawn());
    }

    #[test]
    fn the_first_dots_seen_ask_one_frame_and_never_call_the_next_themselves() {
        let _ = take_dots_drawn();
        set_dots_waiting(false);
        let view = rect(0., 300.);
        // The first seen, with nothing asked for them yet: a frame now, so their beat starts.
        assert!(dots_painted(rect(10., 12.5), view));
        // Others in the same frame, and the next frames while nobody takes them: nothing more.
        assert!(!dots_painted(rect(40., 12.5), view));
        assert!(!dots_painted(rect(10., 12.5), view));
        // Taken, and a frame asked for their beat (`DOTS_EVERY`): painted again, no frame now.
        assert!(take_dots_drawn());
        set_dots_waiting(true);
        assert!(!dots_painted(rect(10., 12.5), view));
        assert!(take_dots_drawn());
        set_dots_waiting(false);
    }
}
