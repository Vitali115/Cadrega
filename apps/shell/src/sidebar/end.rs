//! A Projects row's end as a system (r9-sidebar's fine-riga.css and fine-riga.ts): bookmark · pull
//! request · Computer · Orchestra · tail, left to right, 10 between two signs and from the title to the
//! first, 4 inside a sign; the last sign's ink on the row's right margin (the host's padding,
//! 11 from the card's edge). Every glyph is laid out at its ink, not its square, so a gap measured
//! from it is the gap the eye sees. The order, what the pointer changes and what gives way when
//! the title would be narrower than 96 are the shared rules' (cadrega_sidebar `projects_end`,
//! `PROJECTS_GIVE_WAY`); what each sign looks like and how wide it is, this file's.
use super::merged::Mark;
use super::style::metrics::end as m;
use super::{Event, Ink, Placed, probe};
use crate::kit::text::{Type, Typeset};
use crate::kit::{fonts::UiFont, icon};
use crate::shell::Shell;
use crate::tips::{Tip, tipped};
use cadrega_sidebar::{EndSign, EndSigns, GiveWay, Indicator, PROJECTS_GIVE_WAY, PullRequest, PullRequestVisual, projects_end, pull_request_visual};
use gpui::{AnyElement, ClickEvent, Context, FontFeatures, Hsla, InteractiveElement, IntoElement, ParentElement, StatefulInteractiveElement, Styled, WindowTextSystem, div, prelude::FluentBuilder, px};
use std::sync::Arc;

/// A glyph laid out at its ink: `viewbox` the file's square, `ink` the box its strokes fill in it
/// (x, y, w, h, strokes included, measured from the files as fine-riga.ts `INK` does), drawn
/// `height` tall. Its box is its ink; the file's square around it overflows, drawn where it was.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Glyph {
    pub path: &'static str,
    pub viewbox: f32,
    pub ink: [f32; 4],
}

impl Glyph {
    /// How wide it is at a height.
    pub fn width(&self, height: f32) -> f32 {
        self.ink[2] * height / self.ink[3]
    }

    pub fn at(&self, height: f32, color: Hsla) -> gpui::Div {
        self.drawn(height, icon(self.path).color(color))
    }

    /// `at` in the ink of the text where it is painted (a button's, its hover's included).
    pub fn inherited(&self, height: f32) -> gpui::Div {
        self.drawn(height, icon(self.path))
    }

    fn drawn(&self, height: f32, icon: crate::kit::assets::Icon) -> gpui::Div {
        let k = height / self.ink[3];
        div()
            .relative()
            .flex_none()
            .w(px(self.ink[2] * k))
            .h(px(height))
            .child(div().absolute().left(px(-self.ink[0] * k)).top(px(-self.ink[1] * k)).child(icon.size(px(self.viewbox * k))))
    }
}

/// The glyphs of a row's end, their ink in their files (assets/inline/pr, assets/icons).
pub mod glyphs {
    use super::Glyph;
    pub const PR: Glyph = Glyph { path: "inline/pr/open", viewbox: 24., ink: [3.27, 2.85, 17.46, 18.3] };
    pub const LAPTOP: Glyph = Glyph { path: "laptop", viewbox: 24., ink: [2.25, 3.25, 19.5, 17.5] };
    pub const DESKTOP: Glyph = Glyph { path: "desktop", viewbox: 24., ink: [2.25, 3.25, 19.5, 17.5] };
    pub const SERVER: Glyph = Glyph { path: "server", viewbox: 24., ink: [3.25, 3.25, 17.5, 17.5] };
    pub const CHEVRON: Glyph = Glyph { path: "sidebar/chevronRight", viewbox: 24., ink: [8., 4., 9., 16.] };
    /// The Orchestra mark's ink in its 24 grid (orchestra_mark.rs: a squircle from 2 to 22).
    pub const ORCHESTRA_INK: [f32; 4] = [2., 2., 20., 20.];
    /// A provider's mark's ink in its 24 grid (activity.ts: drawn from 1 to 23).
    pub const PROVIDER_INK: [f32; 4] = [1., 1., 22., 22.];
    /// «Per dopo»'s bookmark (SideIcon `later`): its file is its ink, 9 × 12. GPUI draws a
    /// file as wide as its box and centres it on the box, so the box is the file's width square
    /// (`viewbox` 9) and the drawing reaches 1.5 above it: its ink starts 1.5 higher.
    pub const BOOKMARK: Glyph = Glyph { path: "sidebar/later", viewbox: 9., ink: [0., -1.5, 9., 12.] };
}

/// How wide text is set, for what is decided before it is drawn (the giving way): the window's
/// own text system, as the sidebar's frame was laid out with it.
#[derive(Clone)]
pub struct Measure {
    pub system: Arc<WindowTextSystem>,
    pub font: UiFont,
}

/// `font-variant-numeric: tabular-nums`: every figure as wide as the others, so a number that
/// changes never moves what is beside it.
pub fn tabular() -> FontFeatures {
    FontFeatures(Arc::new(vec![("tnum".into(), 1)]))
}

impl Measure {
    pub fn width(&self, text: &str, kind: Type, figures: bool) -> f32 {
        if text.is_empty() {
            return 0.;
        }
        let mut f = gpui::font(self.font.family(kind.tracking));
        f.weight = kind.weight;
        f.fallbacks = self.font.fallbacks();
        if figures {
            f.features = tabular();
        }
        let run = gpui::TextRun { len: text.len(), font: f, color: Hsla::default(), background_color: None, underline: None, strikethrough: None };
        f32::from(self.system.shape_line(text.to_string().into(), px(kind.size), &[run], None).width)
    }
}

/// A row end's text: 13/19.
const TEXT: Type = Type::META;

/// The tail: a fork's age, or an original's family control («+N» at rest while its deck holds
/// forks, its count with the chevron under the pointer).
#[derive(Clone)]
pub enum Tail {
    Age(String),
    Family { forks: usize, plus: Option<usize>, open: bool, key: String, says: Event },
}

/// The inks of one row's end, by its level and state (toni.css: a fork's end is quieter).
#[derive(Clone, Copy)]
pub struct EndInk {
    /// Numbers and words.
    pub text: Hsla,
    /// A pull request's grey glyph (a merged one is purple whatever the level).
    pub glyph: Hsla,
    /// The tail at rest, and under the pointer.
    pub tail: Hsla,
    pub tail_hover: Hsla,
}

pub fn goal_width(time: &str, shown: Shown, measure: &Measure) -> f32 {
    14. + if shown.goal_time { m::GAP_IN + measure.width(time, TEXT, true) } else { 0. }
}

pub fn goal_sign(time: &str, shown: Shown, color: Hsla) -> gpui::Div {
    let mut sign = div().flex().flex_none().items_center().text_color(color).gap(px(m::GAP_IN))
        .child(icon("inline/command-goal").size(px(14.)).color(color))
        .when(shown.goal_time, |d| d.child(time.to_owned()));
    sign.text_style().get_or_insert_with(Default::default).font_features = Some(tabular());
    sign
}

/// What a row may carry at its end.
pub struct End<'a> {
    pub key: &'a str,
    /// Saved «Per dopo»: whether its reminder has come (the bookmark amber).
    pub later: Option<bool>,
    pub pull_request: Option<&'a PullRequest>,
    pub computer: Option<&'a Mark>,
    pub orchestra: Option<(Indicator, Option<String>)>,
    pub goal: Option<String>,
    pub tail: Option<Tail>,
    /// Pin and archive, when the row offers them and the pointer is on it.
    pub actions: Option<AnyElement>,
    pub hovered: bool,
    pub ink: EndInk,
}

/// How much of a pull request and Orchestra shows after `step` steps of giving way.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Shown {
    /// «Per dopo»'s bookmark: the first to give way.
    pub later: bool,
    pub pr_number: bool,
    pub orchestra_number: bool,
    pub goal_time: bool,
    pub goal: bool,
    pub pr: bool,
    /// Activity's time with its words («waiting for approval · 3m»), else its short form
    /// («approval · 3m», `GiveWay::TimeWords`).
    pub time_words: bool,
}

impl Shown {
    /// Projects' order of giving way, `step` steps in.
    pub fn after(step: usize) -> Self {
        Self::after_in(&PROJECTS_GIVE_WAY, step)
    }

    /// `order`'s first `step` signs given way (Projects' or Activity's).
    pub fn after_in(order: &[GiveWay], step: usize) -> Self {
        let gone = |w: GiveWay| order.iter().take(step).any(|g| *g == w);
        Shown { goal_time: !gone(GiveWay::GoalTime), goal: !gone(GiveWay::Goal), later: !gone(GiveWay::Later), pr_number: !gone(GiveWay::PullRequestNumber) && !gone(GiveWay::PullRequest), orchestra_number: !gone(GiveWay::OrchestraNumber), pr: !gone(GiveWay::PullRequest), time_words: !gone(GiveWay::TimeWords) }
    }
}

/// Activity's second line giving way (`ACTIVITY_GIVE_WAY`: Projects' three steps, the pull
/// request's number, Orchestra's, the whole pull request, then the time's words, its short form
/// drawn), while the project's name would be cut below the 45 % of the line
/// (`activity.NAME_MAX`) it may take; Orchestra's square never gives way, the time is never cut,
/// only the name shortens. A function of the width alone, as Projects' end at its 96: dragging
/// the sidebar's edge, a row changes once at each threshold and never goes back and forth.
/// `line`: the line's room; `name` its width; `time`: the time's width with its words and in its
/// short form; `signs(shown)`: the signs shown, each with the gap before it. The line's parts are
/// the name, the time, a filler and the signs, a gap between each: the time takes two.
pub fn activity_shown(line: f32, name: f32, time: [f32; 2], signs: impl Fn(Shown) -> f32) -> Shown {
    let order = &cadrega_sidebar::ACTIVITY_GIVE_WAY;
    let max = line * super::style::metrics::activity::NAME_MAX;
    let mut chosen = Shown::after_in(order, 0);
    for step in 0..=order.len() {
        chosen = Shown::after_in(order, step);
        let room = (line - activity_used(if chosen.time_words { time[0] } else { time[1] }, signs(chosen))).min(max);
        if name <= room || room >= max - 0.5 || step == order.len() {
            break;
        }
    }
    chosen
}

/// `text` as it fits `room` (its type `kind`): whole, or cut with an ellipsis (activity.css
/// `.act-pname`, `text-overflow: ellipsis`): the longest beginning that fits with «…» after it,
/// nothing when not even «…» does. Cut here, not by the text element: GPUI truncates only a text
/// whose first measure already knew its width.
pub fn ellipsized(text: &str, room: f32, kind: Type, measure: &Measure) -> String {
    if measure.width(text, kind, false) <= room + 0.01 {
        return text.to_string();
    }
    let ends: Vec<usize> = text.char_indices().map(|(i, _)| i).skip(1).collect();
    let fits = |n: usize| measure.width(&format!("{}…", &text[..ends[n]]), kind, false) <= room + 0.01;
    // The longest beginning (one character at least) that fits with the ellipsis.
    let (mut lo, mut hi) = (0usize, ends.len());
    if ends.is_empty() || !fits(0) {
        return if measure.width("…", kind, false) <= room + 0.01 { "…".into() } else { String::new() };
    }
    while hi - lo > 1 {
        let mid = (lo + hi) / 2;
        if fits(mid) { lo = mid } else { hi = mid }
    }
    format!("{}…", &text[..ends[lo]])
}

/// What of Activity's second line the time and the signs take, the name at nothing.
pub fn activity_used(time: f32, signs: f32) -> f32 {
    2. * m::GAP + time + signs
}

impl End<'_> {
    fn signs(&self) -> Vec<EndSign> {
        self.signs_at(self.hovered)
    }

    /// The signs as the end has them at rest (`hovered` false) or under the pointer.
    fn signs_at(&self, hovered: bool) -> Vec<EndSign> {
        let has = EndSigns { goal: self.goal.is_some(), later: self.later.is_some(), pull_request: self.pull_request.is_some(), computer: self.computer.is_some(), orchestra: self.orchestra.is_some(), tail: self.tail_shown() };
        projects_end(has, hovered && self.actions.is_some()).into_iter().filter(|s| *s != EndSign::Actions || self.actions.is_some()).collect()
    }

    /// An original's tail shows at rest only while its deck holds forks; under the pointer always.
    fn tail_shown(&self) -> bool {
        match &self.tail {
            Some(Tail::Family { plus, .. }) => self.hovered || plus.is_some(),
            Some(Tail::Age(_)) => true,
            None => false,
        }
    }

    fn tail_text(&self) -> String {
        match &self.tail {
            Some(Tail::Age(age)) => age.clone(),
            Some(Tail::Family { forks, plus, open, .. }) => match plus.filter(|_| !*open) {
                Some(n) => format!("+{n}"),
                None => forks.to_string(),
            },
            None => String::new(),
        }
    }

    fn width_at(&self, measure: &Measure, shown: Shown, hovered: bool) -> f32 {
        let widths: Vec<f32> = self
            .signs_at(hovered)
            .into_iter()
            .filter_map(|s| match s {
                EndSign::Later => self.later.filter(|_| shown.later).map(|_| later_width()),
                EndSign::PullRequest => {
                    let pr = self.pull_request?;
                    shown.pr.then(|| pr_width(pr, shown.pr_number, measure))
                }
                EndSign::Computer => self.computer.map(|c| computer_glyph(c).width(m::MAC_H) + c.initial.map_or(0., |_| m::GAP_IN + m::INITIAL)),
                EndSign::Actions => Some(m::ACTIONS),
                EndSign::Goal => self.goal.as_deref().filter(|_| shown.goal).map(|g| goal_width(g, shown, measure)),
                EndSign::Orchestra => self.orchestra.as_ref().map(|(o, _)| m::ORCH + if shown.orchestra_number { m::GAP_IN + measure.width(&o.number().to_string(), TEXT, true) } else { 0. }),
                EndSign::Tail => Some(measure.width(&self.tail_text(), TEXT, true) + if self.hovered && matches!(self.tail, Some(Tail::Family { .. })) { m::GAP_IN + glyphs::CHEVRON.width(m::CHEVRON_H) } else { 0. }),
            })
            .collect();
        if widths.is_empty() { 0. } else { widths.iter().sum::<f32>() + m::GAP * widths.len() as f32 }
    }

    /// The steps of giving way this row needs: none unless its title, `title` wide, would be cut
    /// and narrower than 96 in `room` (what the row has for its title and its end). Decided as
    /// the end is at rest, and kept under the pointer: the «⋯» takes the pull request's place,
    /// and the Computer, Orchestra and the tail stay where they are (the title gives the rest).
    pub fn give_way(&self, measure: &Measure, title: f32, room: f32) -> Shown {
        for step in 0..=PROJECTS_GIVE_WAY.len() {
            let shown = Shown::after(step);
            let left = room - self.width_at(measure, shown, false);
            if title <= left || left >= m::TITLE_MIN || step == PROJECTS_GIVE_WAY.len() {
                return shown;
            }
        }
        Shown::default()
    }

    /// The end, drawn: `None` when there is nothing to show (the title runs to the margin).
    pub fn draw(mut self, shown: Shown, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> Option<AnyElement> {
        let signs = self.signs();
        if signs.is_empty() {
            return None;
        }
        let t = &ink.t;
        let key = self.key.to_string();
        let mut row = div().flex().flex_none().items_center().gap(px(m::GAP)).ml(px(m::GAP)).h(px(super::style::metrics::ROW)).typeset(TEXT, t.font).text_color(self.ink.text);
        row.text_style().get_or_insert_with(Default::default).font_features = Some(tabular());
        let mut actions = self.actions.take();
        for sign in signs {
            row = match sign {
                EndSign::Later => match self.later.filter(|_| shown.later) {
                    Some(due) => row.child(later_sign(due, self.ink.text, &ink.k).relative().children(probe(placed_at, &format!("chat:{key}#later")))),
                    None => row,
                },
                EndSign::PullRequest => match self.pull_request.filter(|_| shown.pr) {
                    Some(pr) => row.child(pr_sign(pr, shown.pr_number, &self.ink, &ink.k).relative().children(probe(placed_at, &format!("chat:{key}#pr")))),
                    None => row,
                },
                EndSign::Computer => match self.computer {
                    Some(mark) => row.child(computer_sign(mark, &key, ink, placed_at, cx)),
                    None => row,
                },
                EndSign::Actions => match actions.take() {
                    // Its box is its glyphs' span: the buttons' air hangs over the gaps.
                    Some(a) => row.child(div().relative().flex_none().w(px(m::ACTIONS)).h(px(28.)).child(div().absolute().top_0().left(px(-m::ACTION_AIR)).child(a))),
                    None => row,
                },
                EndSign::Goal => match self.goal.as_deref().filter(|_| shown.goal) {
                    Some(g) => row.child(goal_sign(g, shown, self.ink.text).debug_selector({ let id = key.clone(); move || format!("goal-row-{id}") }).relative().children(probe(placed_at, &format!("chat:{key}#goal")))),
                    None => row,
                },
                EndSign::Orchestra => match self.orchestra.clone() {
                    Some((o, opens)) => {
                        let open = opens.as_ref().is_some_and(|local| ink.menu.as_deref() == Some(format!("{}{local}", super::orchestra::KEY).as_str()));
                        row.child(super::orchestra::indicator(&key, opens, o, open, shown.orchestra_number, self.ink.text, ink, placed_at, cx))
                    }
                    None => row,
                },
                EndSign::Tail => row.child(self.tail_sign(&key, ink, placed_at, cx)),
            };
        }
        Some(row.into_any_element())
    }

    fn tail_sign(&self, key: &str, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> AnyElement {
        let text = self.tail_text();
        match self.tail.clone() {
            Some(Tail::Family { open, key: family, says, plus, .. }) => {
                let rest = plus.is_some() && !open && !self.hovered;
                let color = if rest { self.ink.tail } else { self.ink.tail_hover };
                let hover = ink.t.side.fg;
                let turn = if open { std::f32::consts::FRAC_PI_2 } else { 0. };
                tipped(
                    div()
                        .id("family")
                        .relative()
                        .flex()
                        .flex_none()
                        .items_center()
                        .gap(px(m::GAP_IN))
                        .text_color(color)
                        .hover(move |s| s.text_color(hover))
                        .child(text)
                        .when(self.hovered, |d| d.child(chevron(turn, color)))
                        .children(probe(placed_at, &format!("chat:{key}#tail")))
                        .on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, _, cx| {
                            cx.stop_propagation();
                            shell.sidebar_event(says.clone(), cx);
                        })),
                    family,
                    Tip::new(if open { cadrega_i18n::t("shell.sidebar.hideForks") } else { cadrega_i18n::t("shell.sidebar.showForks") }).board(),
                    placed_at,
                    cx,
                )
                .into_any_element()
            }
            _ => div().relative().flex_none().text_color(self.ink.tail).child(text).children(probe(placed_at, &format!("chat:{key}#age"))).into_any_element(),
        }
    }
}

/// The chevron of a family's control, turned down as far as `turn` (0 right, π/2 down).
fn chevron(turn: f32, color: Hsla) -> impl IntoElement {
    let g = glyphs::CHEVRON;
    let k = m::CHEVRON_H / g.ink[3];
    div().relative().flex_none().w(px(g.width(m::CHEVRON_H))).h(px(m::CHEVRON_H)).child(
        div().absolute().left(px(-g.ink[0] * k)).top(px(-g.ink[1] * k)).child(
            gpui::svg().path(format!("icons/{}.svg", g.path)).size(px(g.viewbox * k)).flex_none().text_color(color).with_transformation(gpui::Transformation::rotate(gpui::radians(turn))),
        ),
    )
}

/// How wide «Per dopo»'s bookmark is at a row's end: its ink, `later::H` tall.
pub(super) fn later_width() -> f32 {
    glyphs::BOOKMARK.width(super::style::metrics::later::H)
}

/// A chat saved «Per dopo»: the bookmark at its ink, in the signs' `ink`, amber once its reminder
/// has come (`due`; sidebar.css `.fr-later`).
pub(super) fn later_sign(due: bool, ink: Hsla, k: &super::style::Marks) -> gpui::Div {
    glyphs::BOOKMARK.at(super::style::metrics::later::H, if due { k.amber } else { ink })
}

/// How wide a pull request's sign is: its glyph at its ink, and its number when shown.
pub(super) fn pr_width(pr: &PullRequest, number: bool, measure: &Measure) -> f32 {
    glyph_of(pr).width(m::PR_H) + if number { m::GAP_IN + measure.width(&format!("#{}", pr.number), TEXT, true) } else { 0. }
}

fn glyph_of(pr: &PullRequest) -> Glyph {
    // Match PullRequestGlyph's tight boxes, including the coloured checks layer.
    let ink = match pull_request_visual(pr) {
        PullRequestVisual::Open | PullRequestVisual::Merged => glyphs::PR.ink,
        PullRequestVisual::Draft => [3.35, 2.95, 17.3, 18.1],
        PullRequestVisual::Closed => [3.35, 2.75, 17.7, 18.3],
        _ => [3.35, 2.95, 17.65, 18.4],
    };
    Glyph { ink, ..glyphs::PR }
}

/// A pull request: its number, then its glyph at its ink, in its state's colour (merged purple,
/// closed red; the checks' dot over the glyph as the app draws it).
pub(super) fn pr_sign(pr: &PullRequest, number: bool, ink: &EndInk, k: &super::style::Marks) -> gpui::Div {
    let visual = pull_request_visual(pr);
    let (shape, color, dot) = super::rows::pr_look(visual, k);
    let glyph_ink = if color == k.pr_grey { ink.glyph } else { color };
    let number_ink = match visual {
        PullRequestVisual::Merged | PullRequestVisual::Closed => color,
        _ => ink.text,
    };
    let base = glyph_of(pr);
    let glyph = Glyph { path: shape, ..base };
    let check = Glyph { path: "inline/pr/check", ..base };
    div()
        .flex()
        .flex_none()
        .items_center()
        .gap(px(m::GAP_IN))
        .when(number, |d| d.child(div().text_color(number_ink).child(format!("#{}", pr.number))))
        .child(div().relative().child(glyph.at(m::PR_H, glyph_ink)).when_some(dot, |d, dot| d.child(div().absolute().top_0().left_0().child(check.at(m::PR_H, dot)))))
}

/// The Computer's glyph and initial as `computer_sign` draws them, with nothing to point at: what
/// a copy that takes no pointer draws (a Bot's row fading while the chrome moves, sidebar/bots.rs).
pub(super) fn computer_drawn(mark: &Mark, ink: &Ink) -> gpui::Div {
    let color = super::computer_mark::ink_of(mark.tone, ink);
    div()
        .relative()
        .flex()
        .flex_none()
        .items_center()
        .gap(px(m::GAP_IN))
        .text_color(color)
        .child(computer_glyph(mark).at(m::MAC_H, color))
        .when_some(mark.initial, |d, initial| d.child(div().w(px(m::INITIAL)).child(initial.to_string())))
}

fn computer_glyph(mark: &Mark) -> Glyph {
    use crate::broker::protocol::Machine;
    match mark.kind {
        Machine::Laptop => glyphs::LAPTOP,
        Machine::Desktop => glyphs::DESKTOP,
        Machine::Server => glyphs::SERVER,
    }
}

/// The Computer a chat lives on: its kind of Mac at its ink, 14 wide, its name's initial when
/// another is drawn the same; its tip and its press as computer_mark.rs has them.
pub(super) fn computer_sign(mark: &Mark, key: &str, ink: &Ink, placed_at: &Placed, cx: &mut Context<Shell>) -> AnyElement {
    tipped(
        computer_drawn(mark, ink)
            .id("computer")
            .when_some(mark.press.clone(), |d, press| {
                d.on_click(cx.listener(move |shell: &mut Shell, _: &ClickEvent, _, cx| {
                    cx.stop_propagation();
                    shell.sidebar_event(press.clone(), cx);
                }))
            }),
        format!("computer:{key}"),
        Tip::new(mark.tip.clone()).board(),
        placed_at,
        cx,
    )
    .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Activity's second line at every width of the sidebar (240–460), with the longest phrases
    /// the logic says (with their words and in their short forms), a four-figure pull request
    /// and a three-figure Orchestra: nothing passes the thread nor touches the time, Orchestra's
    /// square is always there and whole, the time is never cut. Widths measured in the window
    /// (sidebar-scene `stretta` and `activity`, 2×, 28 Nov): the phrases, `#1024` with its glyph
    /// 55, `108` with its square 38.
    #[test]
    fn activity_s_second_line_never_passes_its_thread() {
        use super::super::style::metrics::{TITLE_X, deck};
        const PHRASES: [(&str, f32, f32); 8] = [
            ("waiting for approval · 11mo", 169., 100.),
            ("12 answers needed · 11mo", 169., 119.),
            ("2 answers needed · 12m", 153., 103.),
            ("waiting for approval · 3m", 152., 84.),
            ("ended 11mo ago", 105., 105.),
            ("failed 11mo ago", 100., 100.),
            ("99h 59m 59s", 84., 84.),
            ("11mo ago", 63., 63.),
        ];
        let (pr_whole, pr_glyph, orch_whole) = (55., glyphs::PR.width(m::PR_H), 38.);
        let bookmark = later_width();
        let signs = |s: Shown| (if s.later { m::GAP + bookmark } else { 0. }) + (if s.pr { m::GAP + if s.pr_number { pr_whole } else { pr_glyph } } else { 0. }) + m::GAP + if s.orchestra_number { orch_whole } else { m::ORCH };
        let mut least = f32::MAX;
        for w in (240..=460).step_by(5) {
            let line = w as f32 - 2. * super::super::style::metrics::SIDE - TITLE_X - deck::MARGIN;
            for (phrase, words, short) in PHRASES {
                for name in [0., 40., 300.] {
                    let shown = activity_shown(line, name, [words, short], signs);
                    // The square never gives way: `signs` always counts it, `Shown` cannot drop it;
                    // the time is drawn whole (flex-none), in the form `shown` says.
                    let used = activity_used(if shown.time_words { words } else { short }, signs(shown));
                    assert!(used <= line + 0.01, "{w} pt, {phrase:?}, name {name}: {used} of {line}");
                    if w == 240 && name == 300. {
                        least = least.min(line - used);
                    }
                }
            }
        }
        // At 240 pt, every step taken (a long name), the line is 172: «12 answers · 11mo» with
        // its square takes 161.
        assert!(least >= 11. - 0.01, "{least}");
    }

    #[test]
    fn narrow_goal_gives_up_the_timer_before_the_target() {
        let signs = |s: Shown| 22. + if !s.goal { 0. } else if s.goal_time { 72. } else { 24. };
        let wide = activity_shown(380., 160., [60.; 2], signs);
        assert!(wide.goal && wide.goal_time);
        let small = activity_shown(240., 160., [60.; 2], signs);
        assert!(small.goal && !small.goal_time);
        assert!(!activity_shown(160., 160., [60.; 2], signs).goal);
    }

    #[test]
    fn a_glyph_is_as_wide_as_its_ink_at_its_height() {
        // fine-riga.css: the pull request 13 tall, the Computer 14 wide, the chevron 10 tall.
        assert!((glyphs::PR.width(m::PR_H) - 12.40).abs() < 0.01);
        assert!((glyphs::LAPTOP.width(m::MAC_H) - 14.).abs() < 0.01);
        assert!((glyphs::CHEVRON.width(m::CHEVRON_H) - 5.625).abs() < 0.01);
        // The bookmark: 9 × 12 at its ink (--sb-later-h).
        assert!((later_width() - 9.).abs() < 0.01);
    }

    #[test]
    fn giving_way_takes_the_bookmark_then_the_pull_requests_number_then_orchestras_then_the_pull_request() {
        let all = Shown { goal_time: true, goal: true, later: true, pr_number: true, orchestra_number: true, pr: true, time_words: true };
        assert_eq!(Shown::after(0), all);
        assert_eq!(Shown::after(1), Shown { later: false, ..all });
        assert_eq!(Shown::after(2), Shown { later: false, pr_number: false, ..all });
        assert_eq!(Shown::after(3), Shown { later: false, pr_number: false, orchestra_number: false, ..all });
        assert_eq!(Shown::after(4), Shown { goal_time: true, goal: true, later: false, pr_number: false, orchestra_number: false, pr: false, time_words: true });
        // Activity's last step: the time's words.
        assert_eq!(Shown::after_in(&cadrega_sidebar::ACTIVITY_GIVE_WAY, 5), Shown { goal_time: true, goal: true, later: false, pr_number: false, orchestra_number: false, pr: false, time_words: false });
    }
}
