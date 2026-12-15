//! **API changes since the list started on it** (newest first):
//! - 2026-11-09: thumbnails on the lines (the native list's, marked): a record's line and a
//!   closed group's title show the pictures they returned at their right, the last three and
//!   "+N". `Extra.thumbs` holds them shrunk, with when each came (it rises in from then);
//!   `out.thumbs` lists those a row draws and has not. `HitKind::Thumb` presses as
//!   `Action::OpenPictures` (the viewer among the records' pictures).
//! - 2026-11-03 (last): a part's history pages in Compatta's details. `Extra.history` holds
//!   the pages read, `RowState.reading` what the row asked for; `Action::ReadHistory` asks
//!   the caller to read one (`HitKind::History`); "Back to latest" is the row's own.
//! - 2026-11-03 (later still): pictures in cards and details, a Bot's message in a run.
//!   `Extra` has `pictures` (decoded, by attachment id) and `chats` (`conversations.list`'s
//!   entries kept whole, by id: a Bot's name and look); `out.wanted` lists the pictures a row
//!   draws and `pictures` has not (the caller reads them, then lays the row out again).
//!   `Action::OpenPicture(id)`, `HitKind::Picture` and `HitKind::Url` (a details' address,
//!   pressed as `Action::Link`) are new.
//! - 2026-11-03 (later): the live row of a run waiting for its agents ends with the wait
//!   (`WaitTasks`), and `Piece::Actions` holds the line of what is still at work (below).
//!   `Action::OpenAgents` (the Subagenti panel on its list) and `HitKind::Agents` are new;
//!   `Execution` reads `startedAt`, `tokens` and `provider` (cadrega-transcript, marked).
//! - 2026-11-03: `Data` has `extra: &Extra`, what the rows read besides the records: the
//!   turns' diffs (`diffs`, the timeline window's WorkspaceDiff by run, kept whole) and their
//!   files (`summaries`, `review.summary`'s ReviewSummary by run, absent while asked for),
//!   for the card of a turn's files; `Extra::none()` when the list has none yet (no card is
//!   drawn). `Piece::Actions` now also holds that card above the actions and, on the latest
//!   turn, the line of the agents still at work under them (`AgentsStatusRow`): its height
//!   is the piece's. `Action::OpenReview { run, path }` is new (the Revisione tab on the
//!   turn, at a file); `HitKind` has `Region`, `Review` and `Page` (`press` does what they
//!   do). `RowState` has `pages`.
//! - 2026-11-03: `Moment` has `focus: Option<usize>`, the hit with the keyboard (None when
//!   nothing in the row has it): its ring is painted and what its `:focus-visible` shows.
//!   `out.focus_order()` gives the row's focusable hits in Tab's order; Return and Space are
//!   a `press` of the focused hit. `out.focused(h)` is the row as the page's probe sees it
//!   with that focus (for a geometry); nothing else changed.
//!
//! The work log's rows of the timeline, drawn natively as the web draws them: stage 6.3b of
//! docs/shell.md ("The timeline: the work log, native"). A row of `cadrega-transcript`
//! (`transcript_rows`) and the chat's disclosures in; out, everything that row draws, laid
//! out at a width with its height, what the pointer does over it, and its text joined to
//! the prototype's selection model.
//!
//! **For the list** (the timeline's virtual list and its data, `codex/ccui-tl-list`):
//!
//! ```ignore
//! let look = WorkLook::new(mode, &style, Some(&appearance), timeline_icons);
//! // Per row, kept by the list under the row's id: what its components keep between frames.
//! let state: &mut RowState = states.entry(row.id().to_owned()).or_default();
//! let out = lay_out(&row, place, &Data { items, turns, executions }, settings, &look,
//!                   disclosures.chat(Some(chat)), state, &mut shaper, row_width, now_ms);
//! // out.height: the row's height; out.animating: ask for another frame (and lay out again).
//! paint(&out, &look, &Moment { origin, hover, row_hover, t: now_ms - state.born.unwrap(),
//!                              frozen: false, selected: &|text, len| …, highlight }, window, cx);
//! // The pointer: hit_at gives the hit under it (a hand when `out.hits[h].hand`); a press:
//! match press(&out, h, disclosures.chat(Some(chat)), state) { Some(Action::Relayout) => …,
//!     Some(Action::OpenAgent(id)) => …, Some(Action::CopyAnswer(ids)) => …, … }
//! // A link under the pointer: link_at(&out, x, y) → LinkTarget, routed as MarkdownContent routes.
//! // Selection: out.texts are TextBox<Glyphs> in reading order, as the prototype's Laid keeps
//! // them; `as_laid(&out)` gives the prototype's Laid for select.rs's hit testing and copy.
//! ```
//!
//! `row_width` is the chat column's row (`style::row_width`: the column less both gutters, at most `TIMELINE_WIDTH`);
//! a row's own insets (16px) are inside. `now_ms` is the wall clock (Date.now): the run's
//! clocks, the six-second header, what is fresh, and the motion read it. Nothing here
//! touches the clipboard or the network: copies and the Subagenti panel are the caller's.
//!
//! - `look`: colours and surfaces through the style and the colour theme;
//! - `out`: what a laid out row is; `rows`: the rows themselves; `paint`: painting;
//! - `glyph`, `avatar`: the run glyph and the agents' marks, ported;
//! - `geometry`, `corpus`: the corpus's geometry and pictures, for the judge.
pub mod avatar;
pub mod cards;
pub mod corpus;
pub mod geometry;
pub mod glyph;
pub mod look;
pub mod numeric;
pub mod tint;
pub mod out;
pub mod paint;
pub mod rows;
pub mod view;

pub use look::WorkLook;
pub use out::{HitKind, Out};
pub use paint::{Moment, paint};
pub use rows::{Data, Extra, Piece, RowState, Settings};

use crate::timeline::links::{LinkTarget, route};
use crate::timeline::shaper::GpuiShaper;
use cadrega_transcript::TranscriptRow;
use cadrega_transcript::disclosure::{Disclosures, RowPlace};

/// Lays a row out at `width` at the moment `now` (ms).
#[allow(clippy::too_many_arguments)]
pub fn lay_out(row: &TranscriptRow, place: Option<RowPlace>, data: &Data, settings: Settings, look: &WorkLook, disclosures: &mut Disclosures, state: &mut RowState, shaper: &mut GpuiShaper, width: f32, now: f64) -> Out {
    let mut cx = rows::Cx { shaper, look, data, settings, disclosures, state, now, out: Out::new(width), in_list: false };
    let h = rows::row(&mut cx, row, place);
    let mut out = cx.out;
    out.height = h;
    out
}

/// Lays a piece of a work row out at `width` at the moment `now` (ms): for a list that places
/// a row's pieces apart, its answers its own (the native list, marked).
#[allow(clippy::too_many_arguments)]
pub fn lay_out_piece(row: &cadrega_transcript::WorkRow, place: RowPlace, piece: &Piece, data: &Data, settings: Settings, look: &WorkLook, disclosures: &mut Disclosures, state: &mut RowState, shaper: &mut GpuiShaper, width: f32, now: f64) -> Out {
    let mut cx = rows::Cx { shaper, look, data, settings, disclosures, state, now, out: Out::new(width), in_list: false };
    let h = rows::piece(&mut cx, row, place, piece);
    let mut out = cx.out;
    out.height = h;
    out
}

/// Whether a row keeps moving when nothing changes: a shimmer, a spinner, the run's glyph
/// (painted from the row's clock), for a list that asks for frames only while one is in view.
pub fn endless(out: &Out) -> bool {
    out.ops.iter().any(|op| match &op.paint {
        out::Paint::Text { shimmers, .. } => !shimmers.is_empty(),
        out::Paint::Spinner { moving, .. } => *moving,
        out::Paint::Mark { live, .. } | out::Paint::Process { live, .. } => *live,
        _ => false,
    })
}

#[test]
fn the_last_running_step_of_a_finished_plan_has_no_frame_deadline() {
    let mark = |live| {
        let mut out = Out::new(300.);
        out.plan_spinner(out::rect(0., 0., 14., 14.), gpui::black(), gpui::white(), live);
        let visible = matches!(out.ops[0].paint, out::Paint::Spinner { .. });
        (visible, endless(&out), out.ambient, out.paint_beat)
    };
    // Turning, it is drawn at the ambient beat and never laid out again for it; settled, neither.
    assert_eq!(mark(true), (true, true, None, Some(out::AMBIENT_MS)));
    assert_eq!(mark(false), (true, false, None, None));
}

/// Live subagents' and processes' marks, the wait's shimmer and a turning plan spinner move only
/// as they are painted (paint.rs, from the row's clock): their rows ask the list for frames at
/// their beat (`paint_beat`, and endless) and for no layout at it (`ambient`, which the list makes
/// `relay_at`, the only beat that lays a row out again, stays empty: native.rs
/// `a_painted_beat_wakes_the_window_and_lays_nothing_out_again` counts the layouts).
#[test]
fn live_marks_and_spinners_ask_for_frames_and_never_for_a_layout() {
    let subagent = serde_json::json!({ "id": "s", "kind": "agent", "name": "s", "status": "running", "startSeq": 1, "provider": "claude" });
    let process = serde_json::json!({ "id": "p", "kind": "task", "name": "p", "status": "running", "startSeq": 2, "taskType": "local_bash" });
    let wait = rows::paint_tick_tests::waited(&[subagent, process], false, false);
    assert!(wait.ops.iter().any(|op| matches!(op.paint, out::Paint::Mark { live: true, .. })), "a live subagent's mark");
    assert!(wait.ops.iter().any(|op| matches!(op.paint, out::Paint::Process { live: true, .. })), "a live process's mark");
    assert!(endless(&wait));
    assert_eq!((wait.ambient, wait.paint_beat), (None, Some(out::AMBIENT_MS)));
    let mut plan = Out::new(300.);
    plan.plan_spinner(out::rect(0., 0., 14., 14.), gpui::black(), gpui::white(), true);
    assert!(endless(&plan));
    assert_eq!((plan.ambient, plan.paint_beat), (None, Some(out::AMBIENT_MS)));
}

/// What a press asks of whoever holds the timeline.
#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    /// The row changed (a disclosure, a part, a plan card): lay it out again.
    Relayout,
    /// The agent, in the Subagenti panel.
    OpenAgent(String),
    /// The Subagenti panel on its list (`showExecution(null)`): what is at work, all of it.
    OpenAgents,
    /// A chat this chat's agent started (docs/orchestra.md): opened beside, or in front.
    OpenChat(String),
    /// A record's picture in the image viewer (`openImage`), among the record's: its attachment.
    OpenPicture(String),
    /// A line's thumbnail in the image viewer, among the pictures of these records in order.
    OpenPictures { id: String, items: Vec<String> },
    /// Read a page of a part's history (`history.show { conversationId, itemId, partId,
    /// offset }`) into `Extra.history` under `<item>:<part>`, then lay the row out again; the
    /// row shows "Loading…" until it is there (an `{ error }` there is said under the part).
    ReadHistory { conversation: String, item: String, part: String, offset: usize },
    /// Copy these answers' whole text (TurnActions's `fullText`).
    CopyAnswer(Vec<String>),
    CopyPlan(String),
    /// Fork the turn of this run (ForkTurnAction).
    Fork(String),
    /// The turn of this run made a chapter, or taken out (timeline/chapters.rs).
    Chapter(String),
    Link(LinkTarget),
    /// The Revisione tab on this run's changes (`workspaceStore.openReview({ scope: "turn",
    /// runId, path })`), at a file when there is one: the diff card's band, «Controllo», a row.
    OpenReview { run: String, path: Option<String> },
    /// A card's menu (cards.rs), opened by a right click (hit `hit` of the row names the card):
    /// the card's record and whether it is extended.
    CardMenu { item: String, open: bool, hit: usize },
    /// A card's head, «Il resto è nella chat» under it, or VoiceOver's «Vai a …» on it: its peer,
    /// as the menu's «Vai alla chat» opens it.
    CardGo { item: String, peer: String },
    /// «Copia il messaggio» of a card's menu, from VoiceOver: the text the card draws, as stored.
    CopyCard(String),
    /// The plan's arrow: the plan docked in this chat's Riepilogo.
    DockPlan,
    /// Voce & Chiamate 3.5: a call's card opened in place for the first time: read its
    /// transcript (`voice.call.get { callId }`) into `Extra.calls`, then lay the row out again;
    /// the card says «Carico trascrizione…» until it is there.
    ReadCall(String),
}

/// The topmost hit at (x, y) in the row's coordinates: what a press there, or the pointer over
/// it, means. A scroller's own area is not one: it is made after what it scrolls and lies over
/// all of it, so taken as the topmost it kept every press from the records, the links and the
/// text inside (a long group's records could not be opened). The wheel finds it by `scrollers_at`.
/// Nor is a card's menu's box (the card's, to anchor the menu): it is opened by name.
pub fn hit_at(out: &Out, x: f32, y: f32) -> Option<usize> {
    let inside = |r: &crate::timeline::layout::Rect| x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
    out.hits.iter().enumerate().rev().find(|(_, h)| !matches!(h.kind, HitKind::Scroll(_) | HitKind::CardMenu { .. }) && inside(&h.rect) && h.clip.as_ref().is_none_or(inside)).map(|(i, _)| i)
}

/// The scrollers under (x, y), the innermost first: each is made after what it holds, so an
/// output inside a group's list comes before the list.
pub fn scrollers_at(out: &Out, x: f32, y: f32) -> Vec<usize> {
    let inside = |r: &crate::timeline::layout::Rect| x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
    out.hits.iter().enumerate().filter(|(_, h)| matches!(h.kind, HitKind::Scroll(_)) && inside(&h.rect) && h.clip.as_ref().is_none_or(inside)).map(|(i, _)| i).collect()
}

/// The fingers over the scrollers under (x, y): the innermost that can still move that way
/// takes them, as the page's nested scrolling does. False when none can: the timeline scrolls.
pub fn wheel_at(out: &Out, x: f32, y: f32, dy: f32, state: &mut RowState) -> bool {
    scrollers_at(out, x, y).into_iter().any(|h| scroll(out, h, dy, state))
}

/// A press on hit `h`: disclosures and the row's own state change here; the rest is asked.
pub fn press(out: &Out, h: usize, disclosures: &mut Disclosures, state: &mut RowState) -> Option<Action> {
    match &out.hits.get(h)?.kind {
        HitKind::Toggle { key, aliases, open } => {
            disclosures.toggle(key, aliases, *open);
            Some(Action::Relayout)
        }
        HitKind::Agent(id) => Some(Action::OpenAgent(id.clone())),
        HitKind::Chat(id) => Some(Action::OpenChat(id.clone())),
        HitKind::Agents => Some(Action::OpenAgents),
        HitKind::Picture(id) => Some(Action::OpenPicture(id.clone())),
        HitKind::Thumb { id, items } => Some(Action::OpenPictures { id: id.clone(), items: items.clone() }),
        HitKind::Url(url) => Some(Action::Link(route(url))),
        HitKind::History { conversation, item, part, offset } => {
            let key = format!("{item}:{part}");
            match offset {
                Some(o) => {
                    state.reading.insert(key, *o);
                    Some(Action::ReadHistory { conversation: conversation.clone(), item: item.clone(), part: part.clone(), offset: *o })
                }
                None => {
                    state.reading.remove(&key);
                    Some(Action::Relayout)
                }
            }
        }
        HitKind::CopyAnswer(ids) => Some(Action::CopyAnswer(ids.clone())),
        HitKind::Fork(run) => Some(Action::Fork(run.clone())),
        HitKind::Chapter(run) => Some(Action::Chapter(run.clone())),
        HitKind::CopyPlan(text) => Some(Action::CopyPlan(text.clone())),
        HitKind::PlanExpand(key) | HitKind::Local(key) => {
            let default = key.starts_with("part:") && !key.contains(":input") && !key.contains(":metadata");
            let now = *state.local.get(key).unwrap_or(&default);
            state.local.insert(key.clone(), !now);
            Some(Action::Relayout)
        }
        HitKind::Review { run, path } => Some(Action::OpenReview { run: run.clone(), path: path.clone() }),
        HitKind::Page { key, offset } => {
            state.pages.insert(key.clone(), *offset);
            Some(Action::Relayout)
        }
        HitKind::Card { item, open, .. } => {
            disclosures.toggle(&format!("card:{item}"), &[], *open);
            Some(Action::Relayout)
        }
        HitKind::CardMenu { item, open } => Some(Action::CardMenu { item: item.clone(), open: *open, hit: h }),
        HitKind::CardGo { item, peer } | HitKind::CardAction { item, go: Some(peer), .. } => Some(Action::CardGo { item: item.clone(), peer: peer.clone() }),
        HitKind::CardAction { item, go: None, .. } => Some(Action::CopyCard(item.clone())),
        // A head opens its one chat; with several here, the card's menu at the head; with none, nothing.
        HitKind::CardHead { item, peers, open, .. } => match peers.as_slice() {
            [] => None,
            [peer] => Some(Action::CardGo { item: item.clone(), peer: peer.clone() }),
            _ => Some(Action::CardMenu { item: item.clone(), open: *open, hit: h }),
        },
        HitKind::PlanDock => Some(Action::DockPlan),
        // A call's row opens its card in place (the first time, its transcript is read); its
        // head or its × close it again, to the one line.
        HitKind::Call { call, open, asked } => {
            let now = disclosures.toggle(&rows::call_key(call), &[], *open);
            Some(if now && !asked { Action::ReadCall(call.clone()) } else { Action::Relayout })
        }
        HitKind::Scroll(_) | HitKind::Region(_) | HitKind::PlanZone => None,
    }
}

/// A wheel over a scroller of the row (a group's list, an output): true when it took it. At
/// its end that way it does not, and what holds it scrolls instead.
pub fn scroll(out: &Out, h: usize, dy: f32, state: &mut RowState) -> bool {
    let Some(HitKind::Scroll(key)) = out.hits.get(h).map(|h| &h.kind) else { return false };
    // How far it can go, as it was last laid out (`rows::scroller`).
    let reach = state.reach.get(key).copied().unwrap_or(f32::MAX);
    let at = state.scroll.get(key).copied().unwrap_or(0.).clamp(0., reach);
    if (dy > 0. && at >= reach - 0.5) || (dy < 0. && at <= 0.5) || dy == 0. {
        return false;
    }
    let to = (at + dy).clamp(0., reach);
    state.scroll.insert(key.clone(), to);
    // TranscriptFlow's `Output`: scrolled up it stops following its last line, and within 40px
    // of its end it follows again (once false, this never came back).
    state.follow.insert(key.clone(), reach - to < 40.);
    true
}

/// The link under (x, y), routed as MarkdownContent routes it.
pub fn link_at(out: &Out, x: f32, y: f32) -> Option<LinkTarget> {
    link_href(&out.texts, x, y).map(route)
}

/// The address of the link painted at (x, y): only where it is painted, inside its text's clip
/// (a card's glimpse cut at its sheet hides the rest of its links: a press there is what is drawn
/// there, the card or the one below it).
pub fn link_href<G>(texts: &[crate::timeline::layout::TextBox<G>], x: f32, y: f32) -> Option<&str> {
    for t in texts {
        let p = &t.para;
        if x < t.x || y < t.y || y >= t.y + p.height {
            continue;
        }
        if t.clip.as_ref().is_some_and(|c| x < c.x || x >= c.x + c.w || y < c.y || y >= c.y + c.h) {
            continue;
        }
        for line in &p.lines {
            if y < t.y + line.top || y >= t.y + line.top + line.height {
                continue;
            }
            for frag in &line.frags {
                let fx = t.x + line.x + frag.x;
                if x >= fx && x < fx + frag.width {
                    let style = &p.styles[p.items[frag.item].style];
                    let link = style.mark.link? as usize;
                    return p.links.get(link).map(String::as_str);
                }
            }
        }
    }
    None
}

/// The row's text as the prototype's `Laid`, for its selection and copy (select.rs).
pub fn as_laid(out: &Out) -> crate::timeline::layout::Laid<crate::timeline::shaper::Glyphs> {
    crate::timeline::layout::Laid { width: out.width, height: out.height, texts: out.texts.clone(), decos: Vec::new(), boxes: Vec::new(), bubble: None, margins: (0., 0.) }
}

/// A row as a GPUI element of its laid out size, painted at its moment (`t`: ms since the
/// row was first drawn): for a list that places rows as elements. Its pointer and its
/// selection are the list's (`hit_at`, `press`, `as_laid`); a list that paints its rows in
/// one canvas calls `paint` instead.
pub fn element(out: std::rc::Rc<Out>, look: std::rc::Rc<WorkLook>, hover: Option<usize>, row_hover: bool, was: paint::Hover, t: f64) -> impl gpui::IntoElement {
    use gpui::Styled;
    let (w, h) = (out.width, out.height);
    gpui::canvas(
        |_, _, _| {},
        move |bounds, _, window, cx| {
            let none = |_: usize, _: usize| None;
            let m = Moment { origin: bounds.origin, hover, row_hover, was, focus: None, held: None, t, marks_t: t, frozen: false, selected: &none, highlight: gpui::transparent_black(), found: None };
            paint(&out, &look, &m, window, cx);
        },
    )
    .w(gpui::px(w))
    .h(gpui::px(h))
}

#[cfg(test)]
mod link_tests {
    use crate::timeline::layout::{Rect, Role, TextBox};
    use crate::timeline::text::tests::Fixed;
    use crate::timeline::text::*;

    /// "[go](https://a.b)" laid out at (x, y) by the test shaper (10 px a character, 30 a line).
    fn linked(x: f32, y: f32, clip: Option<Rect>) -> TextBox<()> {
        let doc = crate::timeline::markdown::parse("[go](https://a.b) and more words");
        let crate::timeline::markdown::Block::Paragraph(inline) = &doc.blocks[0] else { panic!("a paragraph") };
        let style = |mark| Style { mono: false, weight: 400, italic: false, size: 18., line_height: 30., color: gpui::black(), underline: false, strike: false, boxed: None, mark, face: None };
        let styles: Vec<Style> = inline.runs.iter().map(|r| style(r.mark)).collect();
        let map: Vec<usize> = (0..styles.len()).collect();
        let block = BlockText { strut: FontSpec { face: Face::Inter, weight: 400, italic: false }, size: 18., line_height: 30., tracking: 0., wrap: Wrap::Normal, align: TextAlign::Left, scale: 2. };
        let items = itemize(&mut Fixed, inline, &styles, &map, &block);
        let mut para = lay_out(&inline.text, styles, items, &block, Some(400.), (14., 4.));
        para.links = inline.links.iter().map(|l| l.href.clone()).collect();
        TextBox { x, y, width: 400., para, role: Role::Paragraph, tag: "p", path: String::new(), clip }
    }

    #[test]
    fn a_link_is_pressed_only_where_it_is_painted() {
        // Unclipped: "go" is the first 20 px of the line.
        assert_eq!(super::link_href(&[linked(0., 0., None)], 5., 10.), Some("https://a.b"));
        // A card's glimpse clipped at its sheet, the link below the cut: the press is not the link's.
        let cut = Rect { x: 0., y: 0., w: 400., h: 0. };
        assert_eq!(super::link_href(&[linked(0., 0., Some(cut))], 5., 10.), None);
        // The same link inside its clip still opens.
        let shown = Rect { x: 0., y: 0., w: 400., h: 30. };
        assert_eq!(super::link_href(&[linked(0., 0., Some(shown))], 5., 10.), Some("https://a.b"));
    }
}
