//! The tray's popovers drawn (tray.rs has what they are): each a card of the menus' sheet, a
//! search line over a list that scrolls inside its bounds, and a foot that never scrolls away.
use super::tray::{self, BranchFoot, BranchMenuState, MachineMenuState, MoreMenuState, MoreRow, ProjectMenuState, ProjectTarget};
use super::{PickerCommit, PickerState, PickerView, clipped, popover_surface, text};
use crate::kit::Theme;
use crate::kit::assets::icon;
use crate::kit::elements::surface;
use gpui::{AnyElement, App, Context, Div, InteractiveElement, IntoElement, ParentElement, SharedString, Stateful, StatefulInteractiveElement, Styled, Window, div, prelude::FluentBuilder, px};

/// The pointer over row `i` moves the highlight there.
fn hover(i: usize, cx: &mut Context<PickerView>) -> impl Fn(&bool, &mut Window, &mut App) + 'static {
    cx.listener(move |this: &mut PickerView, hovered: &bool, _, cx| {
        if *hovered {
            this.hover_row(i, cx)
        }
    })
}

/// A rule between a card's parts (`tray::RULE` with its room).
fn rule(theme: &Theme) -> Div {
    div().flex_none().mx(px(6.)).my(px(4.)).h(px(1.)).bg(theme.divider.color)
}

/// A row of a list or of a foot: its icon, then what it says.
fn row(id: impl Into<gpui::ElementId>, lit: bool, theme: &Theme) -> Stateful<Div> {
    div()
        .id(id)
        .flex()
        .flex_none()
        .items_center()
        .gap(px(10.))
        .h(px(tray::ROW))
        .px(px(10.))
        .rounded(px(9.))
        .cursor_pointer()
        .when(lit, |d| d.bg(theme.composer.menu_row_hover))
}

/// A card's search line: what is typed and its caret, or the words that say what it searches.
/// The keyboard is the card's while it is open, so the caret is always there.
fn search_line(glyph: Option<&'static str>, words: SharedString, query: &str, theme: &Theme) -> Div {
    let ink = &theme.composer;
    let typed = !query.is_empty();
    let caret = div().flex_none().w(px(1.5)).h(px(18.)).rounded(px(1.)).bg(ink.caret);
    let shown = if typed { text(theme.font, 15., 20., 400., ink.menu_text).child(SharedString::from(query.to_string())) } else { text(theme.font, 15., 20., 400., ink.menu_heading).child(words) };
    div()
        .flex()
        .flex_none()
        .items_center()
        .gap(px(10.))
        .h(px(tray::SEARCH))
        .px(px(10.))
        .children(glyph.map(|g| div().flex_none().child(icon(g).size(px(16.)).color(ink.menu_heading))))
        .child(
            div()
                .flex()
                .flex_1()
                .min_w_0()
                .items_center()
                .gap(px(1.))
                .overflow_hidden()
                // Typed: the caret after the words. Empty: before the words that stand for them.
                .when(!typed, |d| d.child(caret))
                .child(shown.whitespace_nowrap().when(!typed, |d| d.min_w_0().truncate()))
                .when(typed, |d| d.child(div().flex_none().w(px(1.5)).h(px(18.)).rounded(px(1.)).bg(ink.caret))),
        )
}

/// A muted line of words in a list's place: nothing found, nothing to show.
fn empty(words: &'static str, theme: &Theme) -> Div {
    text(theme.font, 14., 20., 400., theme.composer.menu_heading).flex_none().h(px(tray::ROW)).px(px(10.)).flex().items_center().child(words)
}

/// The switch of «Nuovo worktree»: a pill, its knob at the right when on.
fn switch(on: bool, theme: &Theme) -> Div {
    let ink = &theme.composer;
    let knob_on: gpui::Hsla = if ink.light { gpui::white() } else { gpui::rgb(0x1b1b1b).into() };
    div()
        .flex_none()
        .w(px(34.))
        .h(px(20.))
        .rounded(px(10.))
        .px(px(3.))
        .flex()
        .items_center()
        .when(on, |d| d.justify_end().bg(ink.menu_text))
        .when(!on, |d| d.bg(ink.menu_text.opacity(0.16)))
        .child(div().size(px(14.)).rounded(px(7.)).bg(if on { knob_on } else { ink.menu_text.opacity(0.92) }))
}

impl PickerView {
    /// The card's sheet round `body`, at the tray's radius.
    fn tray_card(&self, id: &'static str, body: Div) -> AnyElement {
        let sheet = popover_surface(self.theme.menu_sheet.clone(), Some(tray::RADIUS));
        surface(&sheet, self.theme.corners).id(id).debug_selector(move || id.into()).w_full().h_full().child(clipped(sheet.radius).child(body.size_full().flex().flex_col().p(px(tray::PAD)))).into_any_element()
    }

    /// «Lavora in»: this Mac and the paired Computers offered, the one in use checked.
    pub(super) fn machine_card(&mut self, s: MachineMenuState, cx: &mut Context<Self>) -> AnyElement {
        let theme = self.theme.clone();
        let ink = &theme.composer;
        let head = if s.query.is_empty() {
            text(theme.font, 14., 20., 400., ink.menu_heading).flex_none().h(px(tray::HEADING)).px(px(10.)).flex().items_center().child(MachineMenuState::heading_label())
        } else {
            search_line(Some("search"), MachineMenuState::heading_label().into(), &s.query, &theme).h(px(tray::HEADING))
        };
        let mut list = div().id("tm-list").flex_1().min_h(px(0.)).max_h(px(tray::MACHINES_MAX)).overflow_y_scroll().track_scroll(&self.scroll).flex().flex_col();
        let rows = s.rows();
        if rows.is_empty() {
            list = list.child(empty(MachineMenuState::empty_label(), &theme));
        }
        for (i, machine) in rows.iter().enumerate() {
            list = list.child(
                row(("tm-row", i), s.highlight == Some(i), &theme)
                    .debug_selector(move || format!("tm-row-{i}"))
                    .on_hover(hover(i, cx))
                    .child(div().flex_none().child(icon(if machine.pin.is_none() { "inline/ctx/local" } else { "desktop" }).size(px(16.)).color(ink.menu_text)))
                    .child(text(theme.font, 15., 20., 400., ink.menu_text).flex_1().min_w_0().truncate().child(SharedString::from(machine.name.clone())))
                    .children(machine.checked.then(|| div().flex_none().child(icon("check").size(px(14.)).color(ink.menu_text))))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let PickerState::Machine(m) = &this.state {
                            let o = m.choose(i).map(PickerCommit::Tray);
                            this.emit(o, cx);
                        }
                    })),
            );
        }
        self.tray_card("tm-card", div().child(head).child(list))
    }

    /// «Cerca progetti»: the search, the projects (the pinned first), and the foot that stays.
    pub(super) fn project_card(&mut self, s: ProjectMenuState, cx: &mut Context<Self>) -> AnyElement {
        let theme = self.theme.clone();
        let ink = &theme.composer;
        let muted = ink.menu_heading;
        let rows = s.rows();
        let mut list = div().id("tp-list").debug_selector(|| "tp-list".into()).flex_1().min_h(px(0.)).max_h(px(tray::PROJECTS_MAX)).overflow_y_scroll().track_scroll(&self.scroll).flex().flex_col();
        if rows.is_empty() {
            list = list.child(empty(ProjectMenuState::empty_label(), &theme).debug_selector(|| "tp-empty".into()));
        }
        for (i, at) in rows.iter().enumerate() {
            let project = &s.all[*at];
            let chosen = s.current.as_deref() == Some(project.cwd.as_str());
            let mark = if chosen {
                Some(icon("check").size(px(14.)).color(ink.menu_text))
            } else if project.pinned {
                Some(icon("sidebar/pinFilled").size(px(12.)).color(muted.opacity(0.8)))
            } else {
                None
            };
            list = list.child(
                row(("tp-row", i), s.highlight == Some(i), &theme)
                    .debug_selector(move || format!("tp-row-{i}"))
                    .on_hover(hover(i, cx))
                    .child(div().flex_none().child(icon(if chosen { "sidebar/folderOpen" } else { "sidebar/folderClosed" }).size(px(16.)).color(ink.menu_text)))
                    // The name whole while it fits; its place gives way first.
                    .child(text(theme.font, 15., 20., 400., ink.menu_text).flex_shrink().min_w(px(40.)).truncate().child(SharedString::from(project.name.clone())))
                    .child(text(theme.font, 13., 20., 400., muted).flex_1().min_w_0().truncate().child(SharedString::from(project.place.clone())))
                    .children(mark.map(|m| div().flex_none().child(m)))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let PickerState::Project(p) = &this.state {
                            let o = p.choose(i).map(PickerCommit::Tray);
                            this.emit(o, cx);
                        }
                    })),
            );
        }
        let mut foot = div().flex().flex_none().flex_col();
        for (n, target) in s.foot().into_iter().enumerate() {
            let i = rows.len() + n;
            let (id, glyph, words, checked) = match target {
                ProjectTarget::New => ("tp-new", "plus", ProjectMenuState::new_label(), false),
                _ => ("tp-projectless", "close", ProjectMenuState::projectless_label(), s.projectless),
            };
            foot = foot.child(
                row(id, s.highlight == Some(i), &theme)
                    .debug_selector(move || id.into())
                    .on_hover(hover(i, cx))
                    .child(div().flex_none().child(icon(glyph).size(px(16.)).color(muted)))
                    .child(text(theme.font, 15., 20., 400., ink.menu_text).flex_1().min_w_0().truncate().child(words))
                    .children(checked.then(|| div().flex_none().child(icon("check").size(px(14.)).color(ink.menu_text))))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let PickerState::Project(p) = &this.state {
                            let o = p.choose(i).map(PickerCommit::Tray);
                            this.emit(o, cx);
                        }
                    })),
            );
        }
        let body = div().child(search_line(Some("search"), ProjectMenuState::search_label().into(), &s.query, &theme).debug_selector(|| "tp-search".into())).child(rule(&theme)).child(list).child(rule(&theme)).child(foot);
        self.tray_card("tp-card", body)
    }

    /// «Impostazioni aggiuntive»: the worktree's switch and the branch, or why there is neither.
    pub(super) fn more_card(&mut self, s: MoreMenuState, cx: &mut Context<Self>) -> AnyElement {
        let theme = self.theme.clone();
        let ink = &theme.composer;
        let muted = ink.menu_heading;
        let kbd = self.keyboard_focus;
        let heading = text(theme.font, 14., 20., 400., muted).flex_none().h(px(tray::HEADING)).px(px(10.)).flex().items_center().child(MoreMenuState::heading_label());
        let mut body = div().child(heading);
        if let Some(why) = s.refusal() {
            // No repository: nothing to switch on, no branches to list.
            body = body.child(text(theme.font, 14., 20., 400., muted).debug_selector(|| "tmore-refusal".into()).flex_none().h(px(tray::ROW)).px(px(10.)).flex().items_center().child(why));
            return self.tray_card("tmore-card", body);
        }
        let usable = s.usable();
        let lit = |r: MoreRow| usable && (s.focus == Some(r) || (r == MoreRow::Branch && s.branches_open));
        let worktree = row("tmore-worktree", lit(MoreRow::Worktree), &theme)
            .debug_selector(|| "tmore-worktree".into())
            .opacity(if usable { 1. } else { 0.5 })
            .when(kbd && s.focus == Some(MoreRow::Worktree), |d| d.border_1().border_color(ink.menu_text.opacity(0.28)))
            .on_hover(cx.listener(|this, hovered: &bool, _, cx| {
                if let PickerState::More(more) = &mut this.state
                    && *hovered
                    && more.focus != Some(MoreRow::Worktree)
                {
                    more.focus = Some(MoreRow::Worktree);
                    cx.notify();
                }
            }))
            .child(div().flex_none().child(icon("fork").size(px(17.)).color(ink.menu_text)))
            .child(text(theme.font, 15., 20., 400., ink.menu_text).flex_1().min_w_0().truncate().child(MoreMenuState::worktree_label()))
            .child(switch(s.worktree, &theme).debug_selector(|| "tmore-switch".into()))
            .on_click(cx.listener(|this, _, _, cx| {
                if let PickerState::More(more) = &mut this.state {
                    let o = more.toggle().map(PickerCommit::Tray);
                    this.emit(o, cx);
                }
            }));
        let preview = s.branch().map(str::to_string).unwrap_or_else(|| if usable { "—".into() } else { "…".into() });
        let branch = row("tmore-branch", lit(MoreRow::Branch), &theme)
            .debug_selector(|| "tmore-branch".into())
            .opacity(if usable { 1. } else { 0.5 })
            .when(kbd && s.focus == Some(MoreRow::Branch), |d| d.border_1().border_color(ink.menu_text.opacity(0.28)))
            .on_hover(cx.listener(|this, hovered: &bool, _, cx| this.branch_hover(*hovered, cx)))
            .child(div().flex_none().child(icon("inline/ctx/branch").size(px(17.)).color(ink.menu_text)))
            .child(text(theme.font, 15., 20., 400., ink.menu_text).flex_none().child(MoreMenuState::branch_label()))
            // `direction: rtl` is not GPUI's: the preview keeps its start and is cut at its end.
            .child(div().flex_1().min_w_0().flex().justify_end().child(text(theme.font, 15., 20., 400., muted).min_w_0().truncate().child(SharedString::from(preview))))
            .child(div().flex_none().child(icon("chevronRight").size(px(12.)).color(muted)))
            .on_click(cx.listener(|this, _, _, cx| {
                this.dwell = None;
                if let PickerState::More(more) = &mut this.state {
                    let o = more.branches().map(PickerCommit::Tray);
                    this.emit(o, cx);
                }
            }));
        body = body.child(worktree);
        if s.worktree {
            // Under the switch's words: armed, nothing made yet.
            body = body.child(text(theme.font, 13., tray::NOTE_LINE, 400., muted).debug_selector(|| "tmore-hint".into()).flex_none().pl(px(37.)).pr(px(10.)).pb(px(3.)).truncate().child(MoreMenuState::worktree_hint_label()));
        }
        self.tray_card("tmore-card", body.child(branch))
    }

    /// The pointer came onto «Branch», or left it: resting there opens its list.
    pub(crate) fn branch_hover(&mut self, hovered: bool, cx: &mut Context<Self>) {
        let PickerState::More(more) = &mut self.state else { return };
        if !hovered {
            self.dwell = None;
            return;
        }
        if more.focus != Some(MoreRow::Branch) {
            more.focus = Some(MoreRow::Branch);
            cx.notify();
        }
        if more.branches_open || !more.usable() {
            return;
        }
        self.dwell = Some(cx.spawn(async move |this, cx| {
            cx.background_executor().timer(std::time::Duration::from_millis(tray::BRANCHES_DWELL_MS)).await;
            let _ = this.update(cx, |this, cx| {
                this.dwell = None;
                if let PickerState::More(more) = &mut this.state
                    && !more.branches_open
                {
                    let o = more.branches().map(PickerCommit::Tray);
                    this.emit(o, cx);
                }
            });
        }));
    }

    /// The project's branches: the search, «Rami», the list in its bounds, what Git refused,
    /// and the foot (a new branch, or what a choice means with a worktree armed).
    pub(super) fn branches_card(&mut self, s: BranchMenuState, cx: &mut Context<Self>) -> AnyElement {
        let theme = self.theme.clone();
        let ink = &theme.composer;
        let muted = ink.menu_heading;
        let rows = s.rows();
        let checked = s.checked().map(str::to_string);
        let mut list = div().id("tb-list").debug_selector(|| "tb-list".into()).flex_1().min_h(px(0.)).max_h(px(tray::BRANCHES_MAX)).overflow_y_scroll().track_scroll(&self.scroll).flex().flex_col();
        if rows.is_empty() {
            list = list.child(empty(BranchMenuState::empty_label(), &theme).debug_selector(|| "tb-empty".into()));
        }
        for (i, name) in rows.iter().enumerate() {
            let dirty = s.dirty_words(name);
            let words = div()
                .flex_1()
                .min_w_0()
                .flex()
                .flex_col()
                .child(text(theme.font, 15., 20., 400., ink.menu_text).truncate().child(SharedString::from(name.to_string())))
                .children(dirty.map(|d| text(theme.font, 13., 18., 400., muted).truncate().child(SharedString::from(d))));
            list = list.child(
                row(("tb-row", i), s.highlight == Some(i), &theme)
                    .debug_selector(move || format!("tb-row-{i}"))
                    .h(px(s.row_height(name)))
                    .opacity(if s.busy { 0.6 } else { 1. })
                    .on_hover(hover(i, cx))
                    .child(div().flex_none().child(icon("inline/ctx/branch").size(px(16.)).color(ink.menu_text)))
                    .child(words)
                    .children((checked.as_deref() == Some(*name)).then(|| div().flex_none().child(icon("check").size(px(14.)).color(ink.menu_text))))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let PickerState::Branches(b) = &mut this.state {
                            let o = b.activate(i).map(PickerCommit::Tray);
                            this.emit(o, cx);
                        }
                    })),
            );
        }
        let foot_at = rows.len();
        let foot = match s.foot() {
            BranchFoot::Hint(words) => text(theme.font, 13.5, 20., 400., muted).debug_selector(|| "tb-hint".into()).flex_none().h(px(tray::ROW)).px(px(10.)).flex().items_center().child(div().min_w_0().truncate().child(words)).into_any_element(),
            _ => row("tb-foot", s.highlight == Some(foot_at), &theme)
                .debug_selector(|| "tb-foot".into())
                .opacity(if s.busy { 0.6 } else { 1. })
                .on_hover(hover(foot_at, cx))
                .child(div().flex_none().child(icon("plus").size(px(16.)).color(muted)))
                .child(text(theme.font, 15., 20., 400., ink.menu_text).flex_1().min_w_0().truncate().child(SharedString::from(s.foot_label())))
                .on_click(cx.listener(move |this, _, _, cx| {
                    if let PickerState::Branches(b) = &mut this.state {
                        let o = b.activate(foot_at).map(PickerCommit::Tray);
                        this.emit(o, cx);
                    }
                }))
                .into_any_element(),
        };
        let error = s.error.clone().map(|e| text(theme.font, 13., tray::NOTE_LINE, 400., ink.failure).debug_selector(|| "tb-error".into()).flex_none().px(px(10.)).pt(px(8.)).child(SharedString::from(e)));
        let body = div()
            .child(search_line(Some(if s.creating { "plus" } else { "search" }), s.search_words().into(), &s.query, &theme).debug_selector(|| "tb-search".into()))
            .child(text(theme.font, 14., 20., 400., muted).flex_none().h(px(tray::HEADING)).px(px(10.)).flex().items_center().child(BranchMenuState::heading_label()))
            .child(list)
            .children(error)
            .child(rule(&theme))
            .child(foot);
        self.tray_card("tb-card", body)
    }
}
